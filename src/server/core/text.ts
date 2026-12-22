/**
 * Text formatting, ID normalization, message templates, and legacy wiki parsers.
 *
 * Message wording and summary formatting preserve lol_boosting.py behavior.
 */

import type {BoosterRecord, VouchEntry} from '../db/vouchDb';
import {
  SUMMARY_BODY_MAX_CHARS,
  VOUCH_THREAD_DIVIDER,
} from './constants';

/** Strips a Reddit thing prefix (e.g. "t3_abc123" -> "abc123"). */
export function bareId(id: string): string {
  return id.trim().replace(/^t\d+_/i, '');
}

export function postFullname(id: string): string {
  const bare = bareId(id);
  return bare ? `t3_${bare}` : '';
}

export function commentFullname(id: string): string {
  const bare = bareId(id);
  return bare ? `t1_${bare}` : '';
}

/** Normalizes a username input (optional u/ or /u/ prefix) to lowercase, or undefined if invalid. */
export function normalizeUsername(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const cleaned = raw
    .trim()
    .replace(/^\/?u\//i, '')
    .trim();
  if (!cleaned || !/^[a-z0-9_-]{1,30}$/i.test(cleaned)) {
    return undefined;
  }
  return cleaned.toLowerCase();
}

export function vouchThreadTitle(username: string): string {
  return `Vouch Thread for u/${username}`;
}

export function vouchThreadInitialBody(username: string): string {
  return `Please use this thread to vouch for u/${username}`;
}

export function welcomeMessageText(input: {
  subredditDisplayName: string;
  appUsernameDisplay: string;
  vouchId: string;
  rulesUrl: string;
}): string {
  const {subredditDisplayName, appUsernameDisplay, vouchId, rulesUrl} = input;
  const composeTo = encodeURIComponent(`u/${appUsernameDisplay}`);
  const updateLink =
    `https://www.reddit.com/message/compose/?to=${composeTo}` +
    '&subject=Vouch%20Thread%20Update' +
    '&message=**Booster%20Name%2FGroup%20Name%3A**%20%0A%0A' +
    '**Discord%20Username%3A**%20%0A%0A' +
    '**Discord%20Server%20URL%3A**%20%0A%0A' +
    '**Skype%20Username%3A**%20%0A%0A' +
    '**Website%3A**%20%0A%0A' +
    '**Servers%3A**%20';

  const paragraphs = [
    `Welcome to /r/${subredditDisplayName}!`,
    `The link to your personal vouch thread is here - https://www.reddit.com/r/${subredditDisplayName}/comments/${vouchId} - Make sure it's included in **EVERY ADVERTISEMENT**.`,
  ];
  if (rulesUrl) {
    paragraphs.push(
      `The rules of the subreddit can be found here: ${rulesUrl}`,
    );
  }
  paragraphs.push(
    `To update your vouch post with your discord server address, discord username, company website, and additional information message me with [THIS LINK](${updateLink}) and I'll get it updated.`,
    `If you have any questions you can always [message moderators here](https://www.reddit.com/message/compose/?to=/r/${subredditDisplayName}).`,
    'Happy Boosting!',
  );
  return paragraphs.join('\n\n');
}

export function vouchThreadCreatedModmailText(
  username: string,
  vouchId: string,
): string {
  return `A new vouch thread has been created for u/${username}. Please [view it here](https://redd.it/${vouchId}). Thank you!`;
}

export function vouchCountedReplyText(): string {
  return 'Vouch counted!';
}

export function noVouchThreadPmText(): string {
  return 'Sorry, but you do not currently have a vouch thread. Please make a post to the sub and wait for your vouch thread to be created before attempting to update it. Thanks!';
}

export function vouchThreadUpdatedPmText(vouchId: string): string {
  return `I've successfully updated your post. Please [view it here](https://redd.it/${vouchId}). Thank you!`;
}

export function vouchThreadUpdatedModmailText(
  username: string,
  vouchId: string,
  body: string,
): string {
  return `Vouch thread text for u/${username} has been updated and [can be viewed here](https://redd.it/${vouchId}). See the changed contents below:\n\n---\n\n${body}`;
}

/** Replaces everything after the first `\n\n---\n\n` divider in a vouch thread body. */
export function mergeVouchThreadBody(
  currentBody: string,
  userProvidedBody: string,
): string {
  const header = currentBody.split(VOUCH_THREAD_DIVIDER)[0] ?? '';
  return `${header}${VOUCH_THREAD_DIVIDER}${userProvidedBody}`;
}

export interface VouchSample {
  authorName: string;
  body: string;
  permalink: string;
}

/**
 * Formats the stickied summary comment posted on `[selling]` threads
 * (lol_boosting.py `post_summary`).
 */
export function formatVouchSummary(input: {
  author: string;
  totalCount: number;
  vouchId: string;
  samples: readonly VouchSample[];
}): string {
  const {author, totalCount, vouchId, samples} = input;
  let content = `u/${author} has ${totalCount} vouches.\n\n`;
  if (vouchId) {
    content += `View their vouch thread [here](https://redd.it/${vouchId}).\n\n`;
  }
  let vouchText = '';
  for (const sample of samples) {
    const snippet =
      sample.body.length > SUMMARY_BODY_MAX_CHARS
        ? `${sample.body.slice(0, SUMMARY_BODY_MAX_CHARS)}...`
        : sample.body;
    // Strip line breaks (matching lol_boosting.py) and escape brackets so link text stays valid Markdown.
    const label = `u/${sample.authorName} - ${snippet}`
      .replace(/[\r\n]+/g, '')
      .replace(/([[\]])/g, '\\$1');
    vouchText += `* [${label}](${sample.permalink})\n\n`;
  }
  if (vouchText) {
    content += `Below is a sample of their most recent vouches:\n\n${vouchText}`;
  }
  return content.trim();
}

// --------------------------------------------------------- legacy wiki parsers

export interface LegacyBoosterRow {
  username: string;
  record: BoosterRecord;
}

/**
 * Parses the legacy `wiki/vouch_bot_config` format:
 *   last_checked_post_time:<float>
 *   last_checked_comment_time:<float>
 *   <username>:<vouch_count>:<vouch_id>:<account_creation_date>:<flair>
 */
export function parseLegacyConfigWiki(content: string): LegacyBoosterRow[] {
  const normalized = content.replace(/\r/g, '');
  const blocks = normalized
    .split('\n\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const rows: LegacyBoosterRow[] = [];
  for (const line of blocks) {
    if (
      line.startsWith('last_checked_post_time:') ||
      line.startsWith('last_checked_comment_time:')
    ) {
      continue;
    }
    const parts = line.split(':');
    if (parts.length < 5) {
      continue;
    }
    const username = normalizeUsername(parts[0]);
    if (!username) {
      continue;
    }
    const vouchCount = Number.parseInt(parts[1] ?? '0', 10);
    const vouchId = bareId(parts[2] ?? '');
    const createdAt = Number.parseFloat(parts[3] ?? '0');
    const flair = parts.slice(4).join(':').trim();
    rows.push({
      username,
      record: {
        vouchId,
        createdAt: Number.isFinite(createdAt) ? createdAt : 0,
        vouchCount:
          Number.isFinite(vouchCount) && vouchCount >= 0 ? vouchCount : 0,
        flair,
      },
    });
  }
  return rows;
}

/**
 * Parses a legacy `wiki/vouchers/<username>` page (`voucher:comment_id` blocks
 * separated by `\n\n`), returning unique vouchers in oldest-to-newest order.
 */
export function parseLegacyVouchersWiki(content: string): VouchEntry[] {
  const normalized = content.replace(/\r/g, '');
  const blocks = normalized
    .split('\n\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const seen = new Map<string, string>();
  for (const block of blocks) {
    const colon = block.indexOf(':');
    const rawVoucher = colon === -1 ? block : block.slice(0, colon);
    const rawId = colon === -1 ? '' : block.slice(colon + 1);
    const voucher = normalizeUsername(rawVoucher);
    if (!voucher) {
      continue;
    }
    const commentId = bareId(rawId);
    // Keep the most recent entry if a voucher somehow appeared twice.
    seen.delete(voucher);
    seen.set(voucher, commentId);
  }
  return [...seen.entries()].map(([voucher, commentId]) => ({
    voucher,
    commentId,
  }));
}
