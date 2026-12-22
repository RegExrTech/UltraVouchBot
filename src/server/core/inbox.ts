/**
 * Private message polling to update a booster's vouch thread body
 * (lol_boosting.py `get_messages` and the bottom inbox loop).
 *
 * Devvit has no trigger for incoming private messages, so a per-minute scheduler
 * task polls the app account's unread inbox.
 */

import {keys} from '../db/keys';
import {IGNORE_MESSAGES_FROM, PROCESSED_TTL_SECONDS} from './constants';
import {acquireLock, setOnce} from './locks';
import type {InboxMessage, Services} from './services';
import {
  mergeVouchThreadBody,
  noVouchThreadPmText,
  postFullname,
  vouchThreadUpdatedModmailText,
  vouchThreadUpdatedPmText,
} from './text';
import {errorMessage} from './util';

const INBOX_POLL_INTERVAL_MS = 50_000;
const INBOX_PAGE_SIZE = 100;
const INBOX_MAX_PAGES = 5;

/** Reddit sends moderator invites from a user account, so they look like private messages. */
const MODERATOR_INVITE_PATTERN = /invited to become a moderator/i;

/** Polls unread private messages until empty or `deadlineMs`. Returns how many were handled. */
export async function pollInbox(
  s: Services,
  deadlineMs: number,
): Promise<number> {
  if (!(await acquireLock(s.kv, 'inbox', INBOX_POLL_INTERVAL_MS, s.now()))) {
    return 0;
  }
  let handled = 0;
  for (let page = 0; page < INBOX_MAX_PAGES && s.now() < deadlineMs; page++) {
    let messages: InboxMessage[];
    try {
      messages = await s.reddit.getUnreadMessages(INBOX_PAGE_SIZE);
    } catch (error) {
      s.log.error(
        `Failed to read unread inbox messages: ${errorMessage(error)}`,
      );
      break;
    }
    for (const message of messages) {
      if (s.now() > deadlineMs) {
        break;
      }
      try {
        await handleInboxMessage(s, message);
        handled += 1;
      } catch (error) {
        s.log.error(
          `Failed to handle message ${message.id}: ${errorMessage(error)}`,
        );
      }
    }
    if (messages.length < INBOX_PAGE_SIZE) {
      break;
    }
  }
  return handled;
}

async function markRead(s: Services, message: InboxMessage): Promise<void> {
  try {
    await message.markRead();
  } catch (error) {
    s.log.warn(
      `Unable to mark message ${message.id} as read: ${errorMessage(error)}`,
    );
  }
}

export async function handleInboxMessage(
  s: Services,
  message: InboxMessage,
): Promise<void> {
  // Ignore comment replies, username mentions, subreddit messages, and self messages.
  if (
    !message.isPrivateMessage ||
    !message.author ||
    message.author === s.appUsername
  ) {
    await markRead(s, message);
    return;
  }

  // Claim at-most-once before acting so a markRead failure never processes a DM twice.
  const claimed = await setOnce(
    s.kv,
    keys.processedMessage(message.id),
    s.now(),
    PROCESSED_TTL_SECONDS,
  );
  await markRead(s, message);
  if (!claimed) {
    return;
  }

  const author = message.author.toLowerCase();
  const body = message.body;
  if (
    IGNORE_MESSAGES_FROM.has(author) ||
    MODERATOR_INVITE_PATTERN.test(body)
  ) {
    return;
  }

  // Ignore banned users (matches lol_boosting.py).
  let banned = false;
  try {
    banned = await s.reddit.isBanned(s.currentSub, author);
  } catch (error) {
    s.log.warn(
      `Unable to verify ban status for u/${author} before updating their vouch thread; skipping: ${errorMessage(error)}`,
    );
    return;
  }
  if (banned) {
    s.log.info(
      `Banned user u/${author} attempted to update their vouch thread text; ignoring.`,
    );
    return;
  }

  // Ignore users not tracked as boosters.
  const booster = await s.db.getBooster(author);
  if (!booster) {
    return;
  }

  if (!booster.vouchId) {
    try {
      await s.reddit.sendPrivateMessage({
        to: author,
        subject: 'Vouch Thread Update',
        text: noVouchThreadPmText(),
      });
    } catch (error) {
      s.log.warn(
        `Unable to reply to u/${author} about missing vouch thread: ${errorMessage(error)}`,
      );
    }
    return;
  }

  const vouchId = booster.vouchId;
  let updated = false;
  try {
    const post = await s.reddit.getPost(postFullname(vouchId));
    if (!post) {
      throw new Error(`Vouch thread ${vouchId} not found`);
    }
    const newBody = mergeVouchThreadBody(post.body, body);
    await s.reddit.editPostBody(postFullname(vouchId), newBody);
    updated = true;
  } catch (error) {
    s.log.error(
      `Unable to update vouch thread ${vouchId} for u/${author}: ${errorMessage(error)}`,
    );
  }

  if (!updated) {
    return;
  }

  try {
    await s.reddit.sendPrivateMessage({
      to: author,
      subject: 'Vouch Thread Updated',
      text: vouchThreadUpdatedPmText(vouchId),
    });
  } catch (error) {
    s.log.warn(
      `Unable to send confirmation PM to u/${author} after updating vouch thread: ${errorMessage(error)}`,
    );
  }

  try {
    await s.reddit.sendModNotification({
      subredditName: s.currentSub,
      subredditId: s.currentSubId,
      subject: 'Vouch Thread Text Has Been Updated',
      body: vouchThreadUpdatedModmailText(author, vouchId, body),
    });
  } catch (error) {
    s.log.warn(
      `Unable to send modmail after updating u/${author}'s vouch thread: ${errorMessage(error)}`,
    );
  }
}
