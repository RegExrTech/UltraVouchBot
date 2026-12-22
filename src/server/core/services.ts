/**
 * Platform-independent interfaces for Reddit API access, logging, and request services.
 *
 * Keeping all business logic behind these interfaces lets the full test suite run
 * directly under Node without the Devvit runtime.
 */

import type {KV} from '../db/kv';
import type {VouchDb} from '../db/vouchDb';
import type {AppConfig} from './config';

export interface PostInfo {
  id: string;
  title: string;
  body: string;
  authorName: string;
  createdAtMs: number;
  removed: boolean;
  spam: boolean;
  deleted: boolean;
  subredditName: string;
}

export interface CommentInfo {
  id: string;
  parentId: string;
  postId: string;
  authorName: string;
  body: string;
  permalink: string;
  createdAtMs: number;
  removed: boolean;
  spam: boolean;
  deleted: boolean;
  subredditName: string;
}

export interface InboxMessage {
  id: string;
  author: string;
  body: string;
  isPrivateMessage: boolean;
  createdAtMs: number;
  markRead(): Promise<void>;
}

export interface SetFlairInput {
  subredditName: string;
  username: string;
  text: string;
  flairTemplateId?: string;
}

export interface RedditPort {
  getAppUsername(): Promise<string>;
  getCurrentUsername(): Promise<string | undefined>;
  getModerators(subredditName: string): Promise<string[]>;
  isBanned(subredditName: string, username: string): Promise<boolean>;

  getPost(id: string): Promise<PostInfo | undefined>;
  submitVouchThread(input: {
    subredditName: string;
    title: string;
    text: string;
  }): Promise<{id: string}>;
  editPostBody(postId: string, text: string): Promise<void>;

  getComment(id: string): Promise<CommentInfo | undefined>;
  reply(
    parentId: string,
    text: string,
    options?: {sticky?: boolean; lock?: boolean},
  ): Promise<void>;

  setUserFlair(input: SetFlairInput): Promise<void>;
  getUserFlairTemplateIds(subredditName: string): Promise<string[]>;

  sendPrivateMessage(input: {
    to: string;
    subject: string;
    text: string;
  }): Promise<void>;
  sendModNotification(input: {
    subredditName: string;
    subredditId: string;
    subject: string;
    body: string;
  }): Promise<void>;
  getUnreadMessages(limit: number): Promise<InboxMessage[]>;

  /** Read-only wiki access used solely by the one-time legacy wiki migration tool. */
  getWikiPage(subredditName: string, page: string): Promise<string | undefined>;
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export const consoleLogger: Logger = {
  info: (message) => console.log(`[ultravouchbot] ${message}`),
  warn: (message) => console.warn(`[ultravouchbot] ${message}`),
  error: (message) => console.error(`[ultravouchbot] ${message}`),
};

export interface Services {
  reddit: RedditPort;
  kv: KV;
  db: VouchDb;
  config: AppConfig;
  /** Lowercase subreddit name for comparisons and API calls. */
  currentSub: string;
  /** Original-cased subreddit name for display links (falls back to currentSub). */
  currentSubDisplay: string;
  /** Subreddit fullname (t5_...) for modmail notifications. */
  currentSubId: string;
  /** Lowercase app account username. */
  appUsername: string;
  /** Original-cased app account username for compose links. */
  appUsernameDisplay: string;
  now: () => number;
  log: Logger;
}
