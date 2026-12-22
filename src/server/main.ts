/**
 * UltraVouchBot on Devvit: server entry point.
 *
 * Every endpoint declared in devvit.json is handled here:
 *
 *   triggers   POST /internal/triggers/on-post-create     new [selling] posts (vouch thread + summary comment)
 *              POST /internal/triggers/on-comment-create  new top-level vouch comments on vouch threads
 *              POST /internal/triggers/on-mod-action      handles [selling] posts or vouch comments approved from modqueue
 *   scheduler  POST /internal/scheduler/process-queues    every minute: pending posts/comments, wiki import, flair queue
 *              POST /internal/scheduler/poll-inbox        every minute: DMs updating vouch thread text
 *              POST /internal/scheduler/refresh-flairs    every 6 hours: age-based flair refresh sweep
 *              POST /internal/scheduler/process-pending   one-shot job fired right after processingDelaySeconds
 *              POST /internal/scheduler/wiki-import       extra runs while a legacy wiki import is active
 *   settings   POST /internal/settings/validate/*         subreddit settings validation on save
 *   menu/form  POST /internal/menu/*, /internal/form/*    moderator tools & one-time legacy wiki migration
 *
 * Business logic lives in ./core and ./db and never imports @devvit/web directly.
 */

import {createServer, getServerPort, scheduler} from '@devvit/web/server';
import type {SettingsValidationResponse, UiResponse} from '@devvit/web/shared';
import type {Request, Response} from 'express';
import express from 'express';

import {validateDelaySetting, validateUrlSetting} from './core/config';
import {WORK_BUDGET_MS} from './core/constants';
import {
  queueAllFlairs,
  updateFlair,
  validateFlairTemplateSetting,
} from './core/flair';
import type {PostProcessOutcome, PostTriggerRef} from './core/posts';
import {handleNewPost, reprocessPost} from './core/posts';
import {
  runFlairSweepTick,
  runInboxTick,
  runPendingTick,
  runQueueTick,
} from './core/scheduler';
import type {Services} from './core/services';
import {consoleLogger} from './core/services';
import {commentFullname, normalizeUsername, postFullname} from './core/text';
import {errorMessage, truncate} from './core/util';
import type {CommentProcessOutcome, CommentTriggerRef} from './core/vouches';
import {
  formatBoosterLookup,
  handleNewComment,
  removeBoosterVouch,
  reprocessComment,
} from './core/vouches';
import {
  describeWikiImport,
  getWikiImportState,
  runWikiImportStep,
  startWikiImport,
} from './core/wikiImport';
import {buildServices} from './devvit/services';

const app = express();
app.use(express.json({limit: '2mb'}));

type Json = Record<string, unknown>;

function asObject(value: unknown): Json {
  return value && typeof value === 'object' ? (value as Json) : {};
}

function asText(value: unknown): string {
  return typeof value === 'string'
    ? value
    : value === undefined || value === null
      ? ''
      : String(value);
}

function asNumber(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function formValues(body: unknown): Json {
  const root = asObject(body);
  return root.values && typeof root.values === 'object'
    ? asObject(root.values)
    : root;
}

/** Registers a POST handler that always returns JSON and logs any unexpected failure. */
function post(
  path: string,
  handler: (req: Request) => Promise<Json | void>,
  fallback: Json,
): void {
  app.post(path, async (req: Request, res: Response) => {
    try {
      res.json((await handler(req)) ?? fallback);
    } catch (error) {
      consoleLogger.error(`${path} failed: ${errorMessage(error)}`);
      res.json(fallback);
    }
  });
}

function toast(text: string): UiResponse {
  return {showToast: truncate(text, 300)};
}

/** Registers a moderator menu/form endpoint with friendly error toasts. */
function ui(
  path: string,
  handler: (req: Request) => Promise<UiResponse>,
): void {
  app.post(path, async (req: Request, res: Response) => {
    consoleLogger.info(`${path} requested`);
    try {
      res.json(await handler(req));
    } catch (error) {
      const reason = errorMessage(error);
      consoleLogger.error(`${path} failed: ${reason}`);
      res.json(toast(`Something went wrong: ${reason}`));
    }
  });
}

const OK: Json = {status: 'ok'};

async function scheduleJob(
  name: 'process-pending' | 'wiki-import',
  runAtMs: number,
): Promise<void> {
  try {
    await scheduler.runJob({name, runAt: new Date(runAtMs)});
  } catch (error) {
    consoleLogger.warn(`Could not schedule ${name}: ${errorMessage(error)}`);
  }
}

// --------------------------------------------------------------------- triggers

function parsePostCreate(
  body: unknown,
): (PostTriggerRef & {subredditName: string}) | undefined {
  const root = asObject(body);
  const event = asObject(root.event ?? root);
  const postObj = asObject(event.post);
  const id = asText(postObj.id);
  if (!id) {
    return undefined;
  }
  return {
    id: postFullname(id),
    title: asText(postObj.title),
    authorName: asText(asObject(event.author).name),
    createdAtMs: asNumber(postObj.createdAt, Date.now()),
    subredditName: asText(asObject(event.subreddit).name),
  };
}

function parseCommentCreate(
  body: unknown,
): (CommentTriggerRef & {subredditName: string}) | undefined {
  const root = asObject(body);
  const event = asObject(root.event ?? root);
  const commentObj = asObject(event.comment);
  const id = asText(commentObj.id);
  if (!id) {
    return undefined;
  }
  return {
    id: commentFullname(id),
    parentId: asText(commentObj.parentId),
    postId: asText(commentObj.postId) || asText(asObject(event.post).id),
    authorName:
      asText(asObject(event.author).name) || asText(commentObj.author),
    createdAtMs: asNumber(commentObj.createdAt, Date.now()),
    subredditName: asText(asObject(event.subreddit).name),
  };
}

post(
  '/internal/triggers/on-post-create',
  async (req) => {
    const event = parsePostCreate(req.body);
    if (!event) {
      return;
    }
    const s = await buildServices(event.subredditName || undefined);
    let ref: PostTriggerRef = event;
    if (!ref.title || !ref.authorName) {
      const loaded = await s.reddit.getPost(event.id);
      if (!loaded) {
        return;
      }
      ref = loaded;
    }
    const outcome = await handleNewPost(s, ref, {
      schedulePending: (runAtMs) => scheduleJob('process-pending', runAtMs),
    });
    return {status: 'ok', outcome};
  },
  OK,
);

post(
  '/internal/triggers/on-comment-create',
  async (req) => {
    const event = parseCommentCreate(req.body);
    if (!event) {
      return;
    }
    const s = await buildServices(event.subredditName || undefined);
    let ref: CommentTriggerRef = event;
    if (!ref.authorName || !/^t[13]_/.test(ref.parentId) || !ref.postId) {
      const loaded = await s.reddit.getComment(event.id);
      if (!loaded) {
        return;
      }
      ref = loaded;
    }
    const outcome = await handleNewComment(s, ref, {
      schedulePending: (runAtMs) => scheduleJob('process-pending', runAtMs),
    });
    return {status: 'ok', outcome};
  },
  OK,
);

/**
 * If AutoModerator filtered a `[selling]` post or vouch comment and a moderator
 * later approves it, process it automatically (both handlers are idempotent).
 */
post(
  '/internal/triggers/on-mod-action',
  async (req) => {
    const root = asObject(req.body);
    const event = asObject(root.event ?? root);
    const action = asText(event.action).toLowerCase();
    const subredditName = asText(asObject(event.subreddit).name);

    if (action === 'approvelink') {
      const targetPost = asObject(event.targetPost);
      const id = asText(targetPost.id);
      const title = asText(targetPost.title);
      if (id && (!title || title.toLowerCase().includes('[selling]'))) {
        const s = await buildServices(subredditName || undefined);
        const outcome = await reprocessPost(s, id);
        return {status: 'ok', outcome};
      }
    } else if (action === 'approvecomment') {
      const targetComment = asObject(event.targetComment);
      const id = asText(targetComment.id);
      const parentId = asText(targetComment.parentId);
      if (id && (!parentId || parentId.startsWith('t3_'))) {
        const s = await buildServices(subredditName || undefined);
        const outcome = await reprocessComment(s, id);
        return {status: 'ok', outcome};
      }
    }
    return OK;
  },
  OK,
);

// -------------------------------------------------------------------- scheduler

post(
  '/internal/scheduler/process-queues',
  async () => {
    const s = await buildServices();
    const summary = await runQueueTick(s);
    if (summary.importRunning) {
      const next = Date.now() + 1000;
      await scheduleJob('wiki-import', next);
      await scheduleJob('wiki-import', next + WORK_BUDGET_MS);
    }
    return {status: 'ok', ...summary};
  },
  OK,
);

post(
  '/internal/scheduler/process-pending',
  async () => ({
    status: 'ok',
    ...(await runPendingTick(await buildServices())),
  }),
  OK,
);

post(
  '/internal/scheduler/poll-inbox',
  async () => ({
    status: 'ok',
    handled: await runInboxTick(await buildServices()),
  }),
  OK,
);

post(
  '/internal/scheduler/refresh-flairs',
  async () => ({
    status: 'ok',
    ...(await runFlairSweepTick(await buildServices())),
  }),
  OK,
);

post(
  '/internal/scheduler/wiki-import',
  async () => {
    const s = await buildServices();
    return {
      status: 'ok',
      ...(await runWikiImportStep(s, s.now() + WORK_BUDGET_MS)),
    };
  },
  OK,
);

// --------------------------------------------------------- settings validation

const SETTING_OK: Json = {success: true};

function settingValidationResponse(
  error: string | undefined,
): SettingsValidationResponse {
  return error ? {success: false, error} : {success: true};
}

post(
  '/internal/settings/validate/flair-template',
  async (req) =>
    settingValidationResponse(
      await validateFlairTemplateSetting(
        await buildServices(),
        asObject(req.body).value,
      ),
    ),
  SETTING_OK,
);

post(
  '/internal/settings/validate/url',
  async (req) =>
    settingValidationResponse(validateUrlSetting(asObject(req.body).value)),
  SETTING_OK,
);

post(
  '/internal/settings/validate/non-negative-number',
  async (req) =>
    settingValidationResponse(validateDelaySetting(asObject(req.body).value)),
  SETTING_OK,
);

// ------------------------------------------------------------ moderator checks

type ModCheck = {username: string} | {denied: UiResponse};

/** Defense in depth: menu items are moderator-only in devvit.json, but verify here too. */
async function checkModerator(s: Services): Promise<ModCheck> {
  const username = await s.reddit.getCurrentUsername();
  if (username) {
    const mods = await s.reddit.getModerators(s.currentSub);
    if (mods.includes(username)) {
      return {username};
    }
  }
  return {
    denied: toast(`Only moderators of r/${s.currentSubDisplay} can do that.`),
  };
}

// ------------------------------------------------- menu: look up a booster

ui('/internal/menu/lookup-booster', async () => {
  const s = await buildServices();
  const check = await checkModerator(s);
  if ('denied' in check) {
    return check.denied;
  }
  return {
    showForm: {
      name: 'lookupBoosterForm',
      form: {
        title: 'UltraVouchBot: look up a booster',
        description:
          "Inspect a booster's vouch thread, active-since date, vouch count, flair and recent vouchers stored in Redis.",
        acceptLabel: 'Look up',
        fields: [
          {
            type: 'string',
            name: 'username',
            label: 'Booster username',
            required: true,
          },
        ],
      },
    },
  };
});

ui('/internal/form/lookup-booster', async (req) => {
  const s = await buildServices();
  const check = await checkModerator(s);
  if ('denied' in check) {
    return check.denied;
  }
  const user = normalizeUsername(formValues(req.body).username);
  if (!user) {
    return toast('Please enter a valid Reddit username.');
  }
  const report = await formatBoosterLookup(s, user);
  if (!report) {
    return toast(
      `u/${user} is not tracked as a booster on r/${s.currentSubDisplay}.`,
    );
  }
  return {
    showForm: {
      name: 'boosterDetailsForm',
      form: {
        title: `Booster details: u/${user}`,
        description: 'Current data stored in Redis for this booster.',
        acceptLabel: 'Close',
        fields: [
          {
            type: 'paragraph',
            name: 'details',
            label: 'Booster info',
            defaultValue: truncate(report, 8000),
            lineHeight: Math.min(
              20,
              Math.max(8, report.split('\n').length + 2),
            ),
          },
        ],
      },
    },
  };
});

ui('/internal/form/booster-details', async () => ({}));

// ---------------------------------------------- menu: refresh a user's flair

ui('/internal/menu/refresh-flair', async () => {
  const s = await buildServices();
  const check = await checkModerator(s);
  if ('denied' in check) {
    return check.denied;
  }
  return {
    showForm: {
      name: 'refreshFlairForm',
      form: {
        title: "UltraVouchBot: refresh a user's flair",
        description:
          "Recalculates a booster's flair from their active-since date and Redis vouch count, and applies it right away.",
        acceptLabel: 'Refresh',
        fields: [
          {
            type: 'string',
            name: 'username',
            label: 'Booster username',
            required: true,
          },
        ],
      },
    },
  };
});

ui('/internal/form/refresh-flair', async (req) => {
  const s = await buildServices();
  const check = await checkModerator(s);
  if ('denied' in check) {
    return check.denied;
  }
  const user = normalizeUsername(formValues(req.body).username);
  if (!user) {
    return toast('Please enter a valid Reddit username.');
  }
  const result = await updateFlair(s, user, {force: true});
  switch (result.status) {
    case 'missing':
      return toast(`u/${user} is not tracked as a booster.`);
    case 'banned':
      return toast(
        `Skipped u/${user}: user is banned on r/${s.currentSubDisplay}.`,
      );
    case 'error':
      return toast(
        `Could not update flair for u/${user}: ${result.error ?? 'unknown error'}`,
      );
    case 'updated':
    case 'unchanged':
      return toast(
        `Updated u/${user}'s flair to "${result.text ?? ''}".${result.note ? ` ${result.note}` : ''}`,
      );
  }
});

// --------------------------------------------- menu: refresh everyone's flair

ui('/internal/menu/refresh-all-flairs', async () => {
  const s = await buildServices();
  const check = await checkModerator(s);
  if ('denied' in check) {
    return check.denied;
  }
  const count = await queueAllFlairs(s);
  if (count === 0) {
    return toast('No tracked boosters found.');
  }
  return toast(
    `Queued flair refreshes for ${count} booster${count === 1 ? '' : 's'}. They will update in batches over the next few minutes.`,
  );
});

// ------------------------------------------------------- menu: remove a vouch

ui('/internal/menu/remove-vouch', async () => {
  const s = await buildServices();
  const check = await checkModerator(s);
  if ('denied' in check) {
    return check.denied;
  }
  return {
    showForm: {
      name: 'removeVouchForm',
      form: {
        title: 'UltraVouchBot: remove a vouch',
        description:
          "Removes a voucher's recorded vouch from a booster in Redis and recalculates the booster's flair.",
        acceptLabel: 'Remove',
        fields: [
          {
            type: 'string',
            name: 'booster',
            label: 'Booster username',
            required: true,
          },
          {
            type: 'string',
            name: 'voucher',
            label: 'Voucher username to remove',
            required: true,
          },
        ],
      },
    },
  };
});

ui('/internal/form/remove-vouch', async (req) => {
  const s = await buildServices();
  const check = await checkModerator(s);
  if ('denied' in check) {
    return check.denied;
  }
  const values = formValues(req.body);
  const booster = normalizeUsername(values.booster);
  const voucher = normalizeUsername(values.voucher);
  if (!booster || !voucher) {
    return toast('Please enter valid usernames for both booster and voucher.');
  }
  const result = await removeBoosterVouch(s, booster, voucher);
  if (result.status === 'booster-missing') {
    return toast(`u/${booster} is not tracked as a booster.`);
  }
  if (result.status === 'vouch-missing') {
    return toast(
      `u/${voucher} does not have a recorded vouch for u/${booster}.`,
    );
  }
  return toast(
    `Removed u/${voucher}'s vouch from u/${booster} (now ${result.totalCount ?? 0} vouches; flair: "${result.flairText ?? ''}").`,
  );
});

// ------------------------------------------------ menu: import from legacy wiki

ui('/internal/menu/wiki-import', async () => {
  const s = await buildServices();
  const check = await checkModerator(s);
  if ('denied' in check) {
    return check.denied;
  }
  const statusText = describeWikiImport(await getWikiImportState(s));
  return {
    showForm: {
      name: 'wikiImportForm',
      form: {
        title: 'UltraVouchBot: import from legacy wiki',
        description: `${statusText} Reads wiki/vouch_bot_config and each booster's wiki/vouchers/<username> page into Redis so you can retire lol_boosting.py.`,
        acceptLabel: 'Start import',
        fields: [
          {
            type: 'boolean',
            name: 'overwriteBoosters',
            label:
              'Overwrite existing booster metadata in Redis with wiki values',
            helpText:
              'Leave off to safely merge without clobbering newer Redis data. Recorded vouches are always merged.',
            defaultValue: false,
          },
        ],
      },
    },
  };
});

ui('/internal/form/wiki-import', async (req) => {
  const s = await buildServices();
  const check = await checkModerator(s);
  if ('denied' in check) {
    return check.denied;
  }
  const overwriteBoosters = asBoolean(
    formValues(req.body).overwriteBoosters,
    false,
  );
  const result = await startWikiImport(s, check.username, {overwriteBoosters});
  if (result.started) {
    await scheduleJob('wiki-import', Date.now() + 1000);
  }
  return toast(result.message);
});

// -------------------------------------------- menu: process missed post/comment

const POST_OUTCOME_TOASTS: Record<PostProcessOutcome, string> = {
  processed:
    'Handled this [selling] post and posted the stickied vouch summary.',
  queued: 'Queued this post for processing.',
  'already-handled': 'UltraVouchBot has already handled this post.',
  ignored:
    'Nothing to do: this post does not have [selling] in its title (or is by a bot/deleted author).',
  removed: 'Skipped: this post is removed, deleted, or marked as spam.',
  missing: 'Could not load that post.',
  'other-subreddit': 'That post belongs to another subreddit.',
  locked: 'This post is already being processed; try again in a moment.',
};

ui('/internal/menu/process-post', async (req) => {
  const s = await buildServices();
  const check = await checkModerator(s);
  if ('denied' in check) {
    return check.denied;
  }
  const targetId = asText(asObject(req.body).targetId);
  const outcome = await reprocessPost(s, targetId);
  return toast(POST_OUTCOME_TOASTS[outcome]);
});

const COMMENT_OUTCOME_TOASTS: Record<CommentProcessOutcome, string> = {
  counted: 'Vouch counted and booster flair updated.',
  queued: 'Queued this comment for processing.',
  duplicate: 'This user has already vouched for this booster.',
  ignored:
    'Nothing to do: only top-level comments by another user on a tracked vouch thread count as vouches.',
  removed: 'Skipped: this comment is removed, deleted, or marked as spam.',
  missing: 'Could not load that comment.',
  'other-subreddit': 'That comment belongs to another subreddit.',
};

ui('/internal/menu/process-comment', async (req) => {
  const s = await buildServices();
  const check = await checkModerator(s);
  if ('denied' in check) {
    return check.denied;
  }
  const targetId = asText(asObject(req.body).targetId);
  const outcome = await reprocessComment(s, targetId);
  return toast(COMMENT_OUTCOME_TOASTS[outcome]);
});

// ----------------------------------------------------------------------- server

app.use((req: Request, res: Response) => {
  consoleLogger.error(
    `No route for ${req.method} ${req.path}. Is the installed build older than its devvit.json?`,
  );
  res.status(404).json({status: 'not found'});
});

const server = createServer(app);
server.on('error', (error: Error) =>
  consoleLogger.error(`server error: ${error.stack ?? error.message}`),
);
server.listen(getServerPort());
