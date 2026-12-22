/**
 * One-time, resumable migration from the legacy wiki pages (`vouch_bot_config`
 * and `vouchers/<username>`) into installation-scoped Redis.
 *
 * Step 1 (`startWikiImport`) reads `vouch_bot_config` in one API call, writes
 * every booster record and vouch-thread reverse index to Redis, and queues all
 * booster usernames so their `vouchers/<username>` pages can be imported in
 * time-budgeted batches without hitting Devvit's request timeout.
 */

import {keys} from '../db/keys';
import type {BoosterRecord} from '../db/vouchDb';
import {LEGACY_CONFIG_WIKI, LEGACY_VOUCHERS_WIKI_PREFIX} from './constants';
import {LOCKED, withLock} from './locks';
import type {Services} from './services';
import {parseLegacyConfigWiki, parseLegacyVouchersWiki} from './text';
import {errorMessage, parseJson} from './util';

export interface WikiImportState {
  status: 'running' | 'done' | 'failed';
  startedBy: string;
  startedAtMs: number;
  finishedAtMs?: number;
  totalBoosters: number;
  processedBoosters: number;
  vouchesImported: number;
  missingPages: number;
  errors: number;
  lastError?: string;
}

const IMPORT_LOCK_TTL_MS = 25_000;
const BATCH_SIZE = 10;

export async function getWikiImportState(
  s: Services,
): Promise<WikiImportState | undefined> {
  return parseJson<WikiImportState>(await s.kv.get(keys.wikiImportState()));
}

async function saveWikiImportState(
  s: Services,
  state: WikiImportState,
): Promise<void> {
  await s.kv.set(keys.wikiImportState(), JSON.stringify(state));
}

export function describeWikiImport(state: WikiImportState | undefined): string {
  if (!state) {
    return 'No legacy wiki import has been run on this subreddit yet.';
  }
  const progress = `${state.processedBoosters}/${state.totalBoosters} boosters processed, ${state.vouchesImported} vouches imported`;
  if (state.status === 'running') {
    return `Import in progress (started by u/${state.startedBy}): ${progress}.`;
  }
  if (state.status === 'done') {
    const extra =
      state.errors > 0
        ? ` (${state.errors} errors; last: ${state.lastError ?? 'unknown'})`
        : '';
    return `Last import completed: ${progress}, ${state.missingPages} missing voucher pages${extra}.`;
  }
  return `Last import failed: ${state.lastError ?? 'unknown error'} (${progress}).`;
}

/**
 * Starts migrating `wiki/vouch_bot_config` and `wiki/vouchers/*` into Redis.
 *
 * By default, existing Redis booster fields are preserved when present; pass
 * `overwriteBoosters: true` to replace booster metadata with the wiki values
 * (recorded vouches in Redis are always merged without deleting newer vouches).
 */
export async function startWikiImport(
  s: Services,
  startedBy: string,
  options: {overwriteBoosters?: boolean} = {},
): Promise<{started: boolean; message: string}> {
  const existing = await getWikiImportState(s);
  if (existing?.status === 'running') {
    return {started: false, message: describeWikiImport(existing)};
  }

  const configContent = await s.reddit.getWikiPage(
    s.currentSub,
    LEGACY_CONFIG_WIKI,
  );
  if (configContent === undefined) {
    return {
      started: false,
      message: `No legacy wiki page found at r/${s.currentSubDisplay}/wiki/${LEGACY_CONFIG_WIKI}.`,
    };
  }

  const rows = parseLegacyConfigWiki(configContent);
  if (rows.length === 0) {
    return {
      started: false,
      message: `Found wiki/${LEGACY_CONFIG_WIKI}, but it had no booster entries to import.`,
    };
  }

  const existingBoosters = await s.db.getAllBoosters();
  const pendingMembers: Array<{member: string; score: number}> = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) {
      continue;
    }
    const current = existingBoosters.get(row.username);
    const merged: BoosterRecord =
      current && !options.overwriteBoosters
        ? {
            vouchId: current.vouchId || row.record.vouchId,
            createdAt:
              current.createdAt > 0 && row.record.createdAt > 0
                ? Math.min(current.createdAt, row.record.createdAt)
                : current.createdAt || row.record.createdAt,
            vouchCount: Math.max(current.vouchCount, row.record.vouchCount),
            flair: current.flair || row.record.flair,
            ...(current.flairTemplateId
              ? {flairTemplateId: current.flairTemplateId}
              : {}),
          }
        : row.record;

    await s.db.saveBooster(row.username, merged);
    pendingMembers.push({member: row.username, score: i + 1});
  }

  await s.kv.del(keys.wikiImportPending());
  if (pendingMembers.length > 0) {
    await s.kv.zAdd(keys.wikiImportPending(), ...pendingMembers);
  }

  const state: WikiImportState = {
    status: 'running',
    startedBy: startedBy.toLowerCase(),
    startedAtMs: s.now(),
    totalBoosters: rows.length,
    processedBoosters: 0,
    vouchesImported: 0,
    missingPages: 0,
    errors: 0,
  };
  await saveWikiImportState(s, state);
  return {
    started: true,
    message: `Imported ${rows.length} boosters from wiki/${LEGACY_CONFIG_WIKI}. Now importing their voucher history pages in the background; you'll get a PM when done.`,
  };
}

/**
 * Advances an active wiki import until `deadlineMs` or completion.
 * Returns whether the import is still running and how many booster pages were processed.
 */
export async function runWikiImportStep(
  s: Services,
  deadlineMs: number,
): Promise<{running: boolean; processed: number}> {
  const initial = await getWikiImportState(s);
  if (initial?.status !== 'running') {
    return {running: false, processed: 0};
  }

  const outcome = await withLock(
    s.kv,
    'wiki_import',
    {ttlMs: IMPORT_LOCK_TTL_MS, now: s.now},
    async () => {
      const state = await getWikiImportState(s);
      if (state?.status !== 'running') {
        return {running: false, processed: 0};
      }

      let processedThisRun = 0;
      while (s.now() < deadlineMs) {
        const batch = await s.kv.zRange(
          keys.wikiImportPending(),
          0,
          BATCH_SIZE - 1,
          {by: 'rank'},
        );
        if (batch.length === 0) {
          break;
        }

        for (const {member: username} of batch) {
          if (s.now() >= deadlineMs) {
            break;
          }
          await s.kv.zRem(keys.wikiImportPending(), [username]);
          try {
            const content = await s.reddit.getWikiPage(
              s.currentSub,
              `${LEGACY_VOUCHERS_WIKI_PREFIX}${username}`,
            );
            if (content === undefined) {
              state.missingPages += 1;
            } else {
              const entries = parseLegacyVouchersWiki(content);
              if (entries.length > 0) {
                const {added} = await s.db.importVouches(username, entries);
                state.vouchesImported += added;
              }
            }
          } catch (error) {
            state.errors += 1;
            state.lastError = `u/${username}: ${errorMessage(error)}`;
            s.log.warn(
              `Legacy wiki import failed for u/${username}: ${errorMessage(error)}`,
            );
          }
          state.processedBoosters += 1;
          processedThisRun += 1;
        }

        await saveWikiImportState(s, state);
      }

      const remaining = await s.kv.zCard(keys.wikiImportPending());
      if (remaining === 0) {
        state.status = 'done';
        state.finishedAtMs = s.now();
        await saveWikiImportState(s, state);
        await notifyImportComplete(s, state);
        return {running: false, processed: processedThisRun};
      }

      return {running: true, processed: processedThisRun};
    },
  );

  if (outcome === LOCKED) {
    return {running: true, processed: 0};
  }
  return outcome;
}

async function notifyImportComplete(
  s: Services,
  state: WikiImportState,
): Promise<void> {
  if (!state.startedBy) {
    return;
  }
  try {
    await s.reddit.sendPrivateMessage({
      to: state.startedBy,
      subject: `UltraVouchBot: legacy wiki import complete on r/${s.currentSubDisplay}`,
      text: `${describeWikiImport(state)}\n\nAll booster records, vouch threads, and voucher histories are now stored in Redis. UltraVouchBot no longer reads or writes wiki pages.`,
    });
  } catch (error) {
    s.log.warn(
      `Unable to PM u/${state.startedBy} that the wiki import finished: ${errorMessage(error)}`,
    );
  }
}
