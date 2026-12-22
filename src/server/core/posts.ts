/**
 * `[selling]` post handling, vouch thread creation, and stickied summary comments
 * (lol_boosting.py `make_vouch_thread`, `post_summary`, and the `new_posts` loop).
 */

import {keys} from '../db/keys';
import type {BoosterRecord} from '../db/vouchDb';
import {
  AUTOMODERATOR,
  PROCESSED_TTL_SECONDS,
  RETRY_DELAY_MS,
  SELLING_TAG,
  SUMMARY_SAMPLE_SIZE,
} from './constants';
import {updateFlair} from './flair';
import {LOCKED, withLock} from './locks';
import type {PostInfo, Services} from './services';
import type {VouchSample} from './text';
import {
  bareId,
  formatVouchSummary,
  postFullname,
  vouchThreadCreatedModmailText,
  vouchThreadInitialBody,
  vouchThreadTitle,
  welcomeMessageText,
} from './text';
import {errorMessage} from './util';

export interface PostTriggerRef {
  id: string;
  title: string;
  authorName: string;
  createdAtMs: number;
}

export type PostProcessOutcome =
  | 'processed'
  | 'queued'
  | 'already-handled'
  | 'ignored'
  | 'removed'
  | 'missing'
  | 'other-subreddit'
  | 'locked';

const POST_LOCK_TTL_MS = 25_000;
const THREAD_LOCK_TTL_MS = 25_000;

function isIgnoredAuthor(s: Services, authorName: string): boolean {
  const author = authorName.toLowerCase();
  return (
    !author ||
    author === '[deleted]' ||
    author === AUTOMODERATOR ||
    author === s.appUsername
  );
}

function isSellingTitle(title: string): boolean {
  return title.toLowerCase().includes(SELLING_TAG);
}

/**
 * Entry point for `onPostCreate`. Defers processing by `processingDelaySeconds`
 * (when > 0) so AutoModerator and spam filters can remove invalid posts first.
 */
export async function handleNewPost(
  s: Services,
  ref: PostTriggerRef,
  options: {schedulePending?: (runAtMs: number) => Promise<void>} = {},
): Promise<PostProcessOutcome> {
  if (!isSellingTitle(ref.title) || isIgnoredAuthor(s, ref.authorName)) {
    return 'ignored';
  }
  const postId = bareId(ref.id);
  const delayMs = s.config.processingDelaySeconds * 1000;
  if (delayMs > 0) {
    const dueAtMs = s.now() + delayMs;
    await s.db.enqueuePendingPost(postId, dueAtMs);
    if (options.schedulePending) {
      await options.schedulePending(dueAtMs);
    }
    return 'queued';
  }
  try {
    return await processPostById(s, postId);
  } catch (error) {
    s.log.error(
      `Failed to process post ${postId}; retrying later: ${errorMessage(error)}`,
    );
    await s.db.enqueuePendingPost(postId, s.now() + RETRY_DELAY_MS);
    return 'queued';
  }
}

/** Processes a post taken from the pending queue. Throws on transient failure so caller can re-queue. */
export async function processPendingPost(
  s: Services,
  barePostId: string,
): Promise<PostProcessOutcome> {
  return processPostById(s, bareId(barePostId));
}

/** Mod menu / mod-approval entry point: handles a `[selling]` post right away if not already done. */
export async function reprocessPost(
  s: Services,
  postId: string,
): Promise<PostProcessOutcome> {
  const bare = bareId(postId);
  if (!bare) {
    return 'missing';
  }
  return processPostById(s, bare);
}

async function processPostById(
  s: Services,
  barePostId: string,
): Promise<PostProcessOutcome> {
  const post = await s.reddit.getPost(postFullname(barePostId));
  if (!post) {
    return 'missing';
  }
  if (post.subredditName && post.subredditName.toLowerCase() !== s.currentSub) {
    return 'other-subreddit';
  }
  if (!isSellingTitle(post.title) || isIgnoredAuthor(s, post.authorName)) {
    return 'ignored';
  }
  if (post.deleted || post.removed || post.spam) {
    return 'removed';
  }
  return processSellingPost(s, post);
}

async function processSellingPost(
  s: Services,
  post: PostInfo,
): Promise<PostProcessOutcome> {
  const postId = bareId(post.id);
  const result = await withLock(
    s.kv,
    `post:${postId}`,
    {ttlMs: POST_LOCK_TTL_MS, now: s.now},
    async () => {
      if (await s.kv.get(keys.processedPost(postId))) {
        return 'already-handled' as const;
      }
      const author = post.authorName.toLowerCase();
      const booster = await ensureVouchThread(s, author, post.createdAtMs);
      const summaryText = await buildPostSummary(s, author, booster.vouchId);
      await s.reddit.reply(postFullname(postId), summaryText, {
        sticky: true,
        lock: true,
      });
      await s.kv.set(keys.processedPost(postId), '1', {
        expiration: new Date(s.now() + PROCESSED_TTL_SECONDS * 1000),
      });
      return 'processed' as const;
    },
  );
  return result === LOCKED ? 'locked' : result;
}

/**
 * Ensures `author` has a vouch thread recorded in Redis. Creates the thread, sends
 * modmail + welcome PM, and applies their initial flair if they don't have one yet.
 */
async function ensureVouchThread(
  s: Services,
  author: string,
  postCreatedAtMs: number,
): Promise<BoosterRecord> {
  const existing = await s.db.getBooster(author);
  if (existing?.vouchId) {
    return existing;
  }

  const created = await withLock(
    s.kv,
    `vouch_thread:${author}`,
    {ttlMs: THREAD_LOCK_TTL_MS, waitMs: 3_000, now: s.now},
    async () => {
      const current = await s.db.getBooster(author);
      if (current?.vouchId) {
        return {booster: current, createdNew: false};
      }
      const submitted = await s.reddit.submitVouchThread({
        subredditName: s.currentSub,
        title: vouchThreadTitle(author),
        text: vouchThreadInitialBody(author),
      });
      const vouchId = bareId(submitted.id);
      const vouchCount = await s.db.getVouchCount(author);
      const createdAt =
        current?.createdAt || Math.floor(postCreatedAtMs / 1000);
      const booster: BoosterRecord = {
        vouchId,
        createdAt,
        vouchCount,
        flair: current?.flair ?? '',
        ...(current?.flairTemplateId
          ? {flairTemplateId: current.flairTemplateId}
          : {}),
      };
      // Persist immediately before sending notifications so a partial failure never creates duplicate threads.
      await s.db.saveBooster(author, booster);
      return {booster, createdNew: true};
    },
  );

  if (created === LOCKED) {
    throw new Error(`Could not acquire vouch thread lock for u/${author}`);
  }

  if (created.createdNew) {
    const {vouchId} = created.booster;
    try {
      await s.reddit.sendModNotification({
        subredditName: s.currentSub,
        subredditId: s.currentSubId,
        subject: 'New Vouch Thread Created',
        body: vouchThreadCreatedModmailText(author, vouchId),
      });
    } catch (error) {
      s.log.warn(
        `Unable to send modmail after creating vouch thread for u/${author} (https://redd.it/${vouchId}): ${errorMessage(error)}`,
      );
    }

    try {
      await s.reddit.sendPrivateMessage({
        to: author,
        subject: 'A Vouch Thread Has Been Created For You!',
        text: welcomeMessageText({
          subredditDisplayName: s.currentSubDisplay,
          appUsernameDisplay: s.appUsernameDisplay,
          vouchId,
          rulesUrl: s.config.rulesUrl,
        }),
      });
    } catch (error) {
      s.log.warn(
        `Unable to send welcome PM after creating vouch thread for u/${author} (https://redd.it/${vouchId}): ${errorMessage(error)}`,
      );
    }

    // Apply initial "NEW BOOSTER" (or computed) flair right away, like lol_boosting.py's post-loop flair pass.
    await updateFlair(s, author);
  }

  return created.booster;
}

/** Loads the booster's vouch count and up to 5 most recent vouch comments for the summary comment. */
export async function buildPostSummary(
  s: Services,
  author: string,
  vouchId: string,
): Promise<string> {
  const [totalCount, recent] = await Promise.all([
    s.db.getVouchCount(author),
    s.db.getRecentVouches(author, SUMMARY_SAMPLE_SIZE),
  ]);

  const samples: VouchSample[] = [];
  for (const entry of recent) {
    if (!entry.commentId) {
      continue;
    }
    try {
      const comment = await s.reddit.getComment(entry.commentId);
      if (
        !comment ||
        !comment.authorName ||
        comment.authorName === '[deleted]' ||
        comment.deleted
      ) {
        continue;
      }
      samples.push({
        authorName: comment.authorName,
        body: comment.body,
        permalink: comment.permalink,
      });
    } catch (error) {
      s.log.warn(
        `Skipping vouch comment ${entry.commentId} in summary for u/${author}: ${errorMessage(error)}`,
      );
    }
  }

  return formatVouchSummary({author, totalCount, vouchId, samples});
}
