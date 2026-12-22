/**
 * Scheduled job runners:
 *   - `runPendingTick`: processes delayed `[selling]` posts and vouch comments.
 *   - `runQueueTick`: per-minute safety net for pending items, active wiki import, and flair sweep batches.
 *   - `runFlairSweepTick`: periodic age-based flair scan across all boosters in Redis.
 *   - `runInboxTick`: per-minute inbox poll for vouch thread text updates.
 */

import {RETRY_DELAY_MS, WORK_BUDGET_MS} from './constants';
import {queueStaleFlairs, updateFlair} from './flair';
import {pollInbox} from './inbox';
import {LOCKED, withLock} from './locks';
import {processPendingPost} from './posts';
import type {Services} from './services';
import {errorMessage} from './util';
import {processPendingComment} from './vouches';
import {runWikiImportStep} from './wikiImport';

const QUEUE_LOCK_TTL_MS = 25_000;
const PENDING_BATCH_SIZE = 25;
const FLAIR_BATCH_SIZE = 40;

export interface PendingTickSummary {
  posts: number;
  comments: number;
}

/** Drains due posts and comments from the pending queues within `deadlineMs`. */
export async function runPendingTick(
  s: Services,
  deadlineMs = s.now() + WORK_BUDGET_MS,
): Promise<PendingTickSummary> {
  const result = await withLock(
    s.kv,
    'pending_queues',
    {ttlMs: QUEUE_LOCK_TTL_MS, now: s.now},
    async () => {
      let posts = 0;
      let comments = 0;

      const duePosts = await s.db.takeDuePendingPosts(
        s.now(),
        PENDING_BATCH_SIZE,
      );
      for (let i = 0; i < duePosts.length; i++) {
        const postId = duePosts[i];
        if (!postId) {
          continue;
        }
        if (s.now() >= deadlineMs) {
          await s.db.enqueuePendingPost(postId, s.now());
          continue;
        }
        try {
          const outcome = await processPendingPost(s, postId);
          if (outcome === 'locked') {
            await s.db.enqueuePendingPost(postId, s.now() + 10_000);
          } else {
            posts += 1;
          }
        } catch (error) {
          s.log.error(
            `Pending post ${postId} failed; retrying later: ${errorMessage(error)}`,
          );
          await s.db.enqueuePendingPost(postId, s.now() + RETRY_DELAY_MS);
        }
      }

      const dueComments = await s.db.takeDuePendingComments(
        s.now(),
        PENDING_BATCH_SIZE,
      );
      for (let i = 0; i < dueComments.length; i++) {
        const commentId = dueComments[i];
        if (!commentId) {
          continue;
        }
        if (s.now() >= deadlineMs) {
          await s.db.enqueuePendingComment(commentId, s.now());
          continue;
        }
        try {
          await processPendingComment(s, commentId);
          comments += 1;
        } catch (error) {
          s.log.error(
            `Pending comment ${commentId} failed; retrying later: ${errorMessage(error)}`,
          );
          await s.db.enqueuePendingComment(commentId, s.now() + RETRY_DELAY_MS);
        }
      }

      return {posts, comments};
    },
  );

  return result === LOCKED ? {posts: 0, comments: 0} : result;
}

/** Drains queued flair updates within `deadlineMs`. */
export async function drainFlairQueue(
  s: Services,
  deadlineMs: number,
): Promise<number> {
  let updated = 0;
  while (s.now() < deadlineMs) {
    const batch = await s.db.takeFlairUpdates(FLAIR_BATCH_SIZE);
    if (batch.length === 0) {
      break;
    }
    for (let i = 0; i < batch.length; i++) {
      const entry = batch[i];
      if (!entry) {
        continue;
      }
      if (s.now() >= deadlineMs) {
        await s.db.enqueueFlairUpdates([entry.username], s.now(), entry.force);
        continue;
      }
      const res = await updateFlair(s, entry.username, {force: entry.force});
      if (res.status === 'updated') {
        updated += 1;
      }
    }
  }
  return updated;
}

export interface QueueTickSummary extends PendingTickSummary {
  flairsUpdated: number;
  importProcessed: number;
  importRunning: boolean;
}

/** Per-minute maintenance tick: pending posts/comments, active wiki import, and queued flair updates. */
export async function runQueueTick(s: Services): Promise<QueueTickSummary> {
  const deadlineMs = s.now() + WORK_BUDGET_MS;
  const pending = await runPendingTick(s, deadlineMs);

  let importProcessed = 0;
  let importRunning = false;
  if (s.now() < deadlineMs) {
    const step = await runWikiImportStep(s, deadlineMs);
    importProcessed = step.processed;
    importRunning = step.running;
  }

  let flairsUpdated = 0;
  if (s.now() < deadlineMs) {
    flairsUpdated = await drainFlairQueue(s, deadlineMs);
  }

  return {...pending, flairsUpdated, importProcessed, importRunning};
}

/** Periodic age-based flair sweep: queues any booster whose month threshold rolled over, then drains immediately. */
export async function runFlairSweepTick(
  s: Services,
): Promise<{queued: number; updated: number}> {
  const deadlineMs = s.now() + WORK_BUDGET_MS;
  const queued = await queueStaleFlairs(s);
  const updated =
    queued > 0 && s.now() < deadlineMs
      ? await drainFlairQueue(s, deadlineMs)
      : 0;
  return {queued, updated};
}

/** Per-minute inbox poll for vouch thread text update DMs. */
export async function runInboxTick(s: Services): Promise<number> {
  return pollInbox(s, s.now() + WORK_BUDGET_MS);
}
