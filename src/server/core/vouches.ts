/**
 * Vouch comment processing, manual vouch removal, and booster lookup
 * (lol_boosting.py `new_comments` loop).
 */

import {AUTOMODERATOR, RETRY_DELAY_MS} from './constants';
import {computeFlair, updateFlair} from './flair';
import type {CommentInfo, Services} from './services';
import {bareId, commentFullname, vouchCountedReplyText} from './text';
import {errorMessage} from './util';

export interface CommentTriggerRef {
  id: string;
  parentId: string;
  postId: string;
  authorName: string;
  createdAtMs: number;
}

export type CommentProcessOutcome =
  | 'counted'
  | 'queued'
  | 'duplicate'
  | 'ignored'
  | 'removed'
  | 'missing'
  | 'other-subreddit';

function isIgnoredCommenter(s: Services, authorName: string): boolean {
  const author = authorName.toLowerCase();
  return (
    !author ||
    author === '[deleted]' ||
    author === AUTOMODERATOR ||
    author === s.appUsername
  );
}

function isTopLevel(parentId: string): boolean {
  return parentId.startsWith('t3_');
}

/**
 * Entry point for `onCommentCreate`.
 * Quickly exits for non-top-level comments and comments not on a tracked vouch thread.
 */
export async function handleNewComment(
  s: Services,
  ref: CommentTriggerRef,
  options: {schedulePending?: (runAtMs: number) => Promise<void>} = {},
): Promise<CommentProcessOutcome> {
  if (!isTopLevel(ref.parentId) || isIgnoredCommenter(s, ref.authorName)) {
    return 'ignored';
  }
  const owner = await s.db.getVouchThreadOwner(bareId(ref.postId));
  if (!owner) {
    return 'ignored';
  }
  // Boosters cannot vouch for themselves.
  if (ref.authorName.toLowerCase() === owner) {
    return 'ignored';
  }
  const commentId = bareId(ref.id);
  const delayMs = s.config.processingDelaySeconds * 1000;
  if (delayMs > 0) {
    const dueAtMs = s.now() + delayMs;
    await s.db.enqueuePendingComment(commentId, dueAtMs);
    if (options.schedulePending) {
      await options.schedulePending(dueAtMs);
    }
    return 'queued';
  }
  try {
    return await processCommentById(s, commentId);
  } catch (error) {
    s.log.error(
      `Failed to process vouch comment ${commentId}; retrying later: ${errorMessage(error)}`,
    );
    await s.db.enqueuePendingComment(commentId, s.now() + RETRY_DELAY_MS);
    return 'queued';
  }
}

/** Processes a vouch comment taken from the pending queue. Throws on transient failure. */
export async function processPendingComment(
  s: Services,
  bareCommentId: string,
): Promise<CommentProcessOutcome> {
  return processCommentById(s, bareId(bareCommentId));
}

/** Mod menu / mod-approval entry point: counts a missed vouch comment immediately if valid. */
export async function reprocessComment(
  s: Services,
  commentId: string,
): Promise<CommentProcessOutcome> {
  const bare = bareId(commentId);
  if (!bare) {
    return 'missing';
  }
  return processCommentById(s, bare);
}

async function processCommentById(
  s: Services,
  bareCommentId: string,
): Promise<CommentProcessOutcome> {
  const comment = await s.reddit.getComment(commentFullname(bareCommentId));
  if (!comment) {
    return 'missing';
  }
  if (
    comment.subredditName &&
    comment.subredditName.toLowerCase() !== s.currentSub
  ) {
    return 'other-subreddit';
  }
  return processVouchComment(s, comment);
}

async function processVouchComment(
  s: Services,
  comment: CommentInfo,
): Promise<CommentProcessOutcome> {
  if (
    !isTopLevel(comment.parentId) ||
    isIgnoredCommenter(s, comment.authorName)
  ) {
    return 'ignored';
  }
  const owner = await s.db.getVouchThreadOwner(bareId(comment.postId));
  if (!owner) {
    return 'ignored';
  }
  const commenter = comment.authorName.toLowerCase();
  if (commenter === owner) {
    return 'ignored';
  }
  if (comment.deleted || comment.removed || comment.spam) {
    return 'removed';
  }

  const commentId = bareId(comment.id);
  const {added} = await s.db.recordVouch(
    owner,
    commenter,
    commentId,
    comment.createdAtMs || s.now(),
  );
  if (!added) {
    return 'duplicate';
  }

  try {
    await s.reddit.reply(commentFullname(commentId), vouchCountedReplyText());
  } catch (error) {
    s.log.warn(
      `Vouch recorded for u/${owner} from u/${commenter}, but reply failed: ${errorMessage(error)}`,
    );
  }

  await updateFlair(s, owner);
  return 'counted';
}

/** Removes a single vouch from a booster and immediately recalculates their flair. */
export async function removeBoosterVouch(
  s: Services,
  booster: string,
  voucher: string,
): Promise<{
  status: 'booster-missing' | 'vouch-missing' | 'removed';
  totalCount?: number;
  flairText?: string;
}> {
  const owner = booster.toLowerCase();
  const from = voucher.toLowerCase();
  const record = await s.db.getBooster(owner);
  if (!record) {
    return {status: 'booster-missing'};
  }
  const {removed, totalCount} = await s.db.removeVouch(owner, from);
  if (!removed) {
    return {status: 'vouch-missing', totalCount};
  }
  const flairResult = await updateFlair(s, owner, {force: true});
  return {status: 'removed', totalCount, flairText: flairResult.text};
}

/** Builds a human-readable summary of a booster's Redis data for the mod lookup form. */
export async function formatBoosterLookup(
  s: Services,
  username: string,
): Promise<string | undefined> {
  const user = username.toLowerCase();
  const record = await s.db.getBooster(user);
  if (!record) {
    return undefined;
  }
  const [totalCount, recent] = await Promise.all([
    s.db.getVouchCount(user),
    s.db.getRecentVouches(user, 20),
  ]);
  const computed = computeFlair(
    s.config,
    {vouchCount: totalCount, createdAtSec: record.createdAt},
    s.now(),
  );
  const activeSince =
    record.createdAt > 0
      ? new Date(record.createdAt * 1000).toISOString().slice(0, 10)
      : 'Unknown';

  const lines = [
    `Booster: u/${user}`,
    `Vouch thread: ${record.vouchId ? `https://redd.it/${record.vouchId}` : '(none)'}`,
    `Active since: ${activeSince} (${computed.months} completed months)`,
    `Total vouches: ${totalCount}`,
    `Saved flair: ${record.flair || '(none)'}`,
    `Computed flair: ${computed.text}`,
  ];
  if (recent.length > 0) {
    lines.push(
      '',
      `Recent vouchers (${recent.length} of ${totalCount}, newest first):`,
    );
    for (const entry of recent) {
      const link = entry.commentId
        ? `https://www.reddit.com/r/${s.currentSubDisplay}/comments/${record.vouchId || '-'}/-/${entry.commentId}`
        : '(legacy, no comment ID)';
      lines.push(`- u/${entry.voucher}: ${link}`);
    }
  } else {
    lines.push('', 'No vouches recorded yet.');
  }
  return lines.join('\n');
}
