/**
 * In-memory fakes for Redis (`KV`) and Reddit (`RedditPort`) used by unit tests.
 */

import type {AppConfig} from '../core/config';
import {parseAppConfig} from '../core/config';
import type {
  CommentInfo,
  InboxMessage,
  Logger,
  PostInfo,
  RedditPort,
  Services,
  SetFlairInput,
} from '../core/services';
import {bareId, commentFullname, postFullname} from '../core/text';
import type {
  KV,
  KVRangeOptions,
  KVSetOptions,
  KVSortedSetMember,
} from '../db/kv';
import {VouchDb} from '../db/vouchDb';

interface StoredValue {
  value: string;
  expiresAtMs?: number;
}

export class MemoryKV implements KV {
  private readonly strings = new Map<string, StoredValue>();
  private readonly hashes = new Map<string, Map<string, string>>();
  private readonly zsets = new Map<string, Map<string, number>>();

  constructor(private readonly now: () => number) {}

  private isExpired(entry: StoredValue | undefined): boolean {
    return Boolean(
      entry?.expiresAtMs !== undefined && entry.expiresAtMs <= this.now(),
    );
  }

  async get(key: string): Promise<string | undefined> {
    const entry = this.strings.get(key);
    if (!entry || this.isExpired(entry)) {
      this.strings.delete(key);
      return undefined;
    }
    return entry.value;
  }

  async set(
    key: string,
    value: string,
    options?: KVSetOptions,
  ): Promise<string | undefined> {
    const existing = this.strings.get(key);
    if (options?.nx && existing && !this.isExpired(existing)) {
      return undefined;
    }
    this.strings.set(key, {
      value,
      ...(options?.expiration
        ? {expiresAtMs: options.expiration.getTime()}
        : {}),
    });
    return 'OK';
  }

  async del(...keys: string[]): Promise<number> {
    let count = 0;
    for (const key of keys) {
      if (
        this.strings.delete(key) ||
        this.hashes.delete(key) ||
        this.zsets.delete(key)
      ) {
        count += 1;
      }
    }
    return count;
  }

  async hGet(key: string, field: string): Promise<string | undefined> {
    return this.hashes.get(key)?.get(field);
  }

  async hMGet(
    key: string,
    fields: string[],
  ): Promise<Array<string | null | undefined>> {
    const map = this.hashes.get(key);
    return fields.map((field) => (map?.has(field) ? map.get(field) : null));
  }

  async hSet(
    key: string,
    fieldValues: Record<string, string>,
  ): Promise<number> {
    let map = this.hashes.get(key);
    if (!map) {
      map = new Map();
      this.hashes.set(key, map);
    }
    let added = 0;
    for (const [field, value] of Object.entries(fieldValues)) {
      if (!map.has(field)) {
        added += 1;
      }
      map.set(field, value);
    }
    return added;
  }

  async hSetNX(key: string, field: string, value: string): Promise<number> {
    let map = this.hashes.get(key);
    if (!map) {
      map = new Map();
      this.hashes.set(key, map);
    }
    if (map.has(field)) {
      return 0;
    }
    map.set(field, value);
    return 1;
  }

  async hGetAll(key: string): Promise<Record<string, string>> {
    const map = this.hashes.get(key);
    if (!map) {
      return {};
    }
    return Object.fromEntries(map.entries());
  }

  async hDel(key: string, fields: string[]): Promise<number> {
    const map = this.hashes.get(key);
    if (!map) {
      return 0;
    }
    let removed = 0;
    for (const field of fields) {
      if (map.delete(field)) {
        removed += 1;
      }
    }
    return removed;
  }

  async hLen(key: string): Promise<number> {
    return this.hashes.get(key)?.size ?? 0;
  }

  async zAdd(key: string, ...members: KVSortedSetMember[]): Promise<number> {
    let zset = this.zsets.get(key);
    if (!zset) {
      zset = new Map();
      this.zsets.set(key, zset);
    }
    let added = 0;
    for (const {member, score} of members) {
      if (!zset.has(member)) {
        added += 1;
      }
      zset.set(member, score);
    }
    return added;
  }

  async zRange(
    key: string,
    start: number | string,
    stop: number | string,
    options?: KVRangeOptions,
  ): Promise<KVSortedSetMember[]> {
    const zset = this.zsets.get(key);
    if (!zset) {
      return [];
    }
    const sorted = [...zset.entries()]
      .map(([member, score]) => ({member, score}))
      .sort((a, b) =>
        a.score !== b.score
          ? a.score - b.score
          : a.member.localeCompare(b.member),
      );

    const by = options?.by ?? 'rank';
    const reverse = Boolean(options?.reverse);

    let items: KVSortedSetMember[];
    if (by === 'score') {
      const min = Number(start);
      const max = Number(stop);
      items = sorted.filter(
        (entry) => entry.score >= min && entry.score <= max,
      );
      if (reverse) {
        items.reverse();
      }
    } else {
      const ordered = reverse ? [...sorted].reverse() : sorted;
      const len = ordered.length;
      const rawStart = Number(start);
      const rawStop = Number(stop);
      const from = Math.max(0, rawStart < 0 ? len + rawStart : rawStart);
      const to = Math.min(len - 1, rawStop < 0 ? len + rawStop : rawStop);
      items = from > to ? [] : ordered.slice(from, to + 1);
    }

    if (options?.limit) {
      const {offset, count} = options.limit;
      return items.slice(offset, offset + count);
    }
    return items;
  }

  async zRem(key: string, members: string[]): Promise<number> {
    const zset = this.zsets.get(key);
    if (!zset) {
      return 0;
    }
    let removed = 0;
    for (const member of members) {
      if (zset.delete(member)) {
        removed += 1;
      }
    }
    return removed;
  }

  async zCard(key: string): Promise<number> {
    return this.zsets.get(key)?.size ?? 0;
  }
}

export interface RecordedReply {
  parentId: string;
  text: string;
  sticky: boolean;
  lock: boolean;
}

export interface RecordedPm {
  to: string;
  subject: string;
  text: string;
}

export interface RecordedModNotification {
  subredditName: string;
  subredditId: string;
  subject: string;
  body: string;
}

export class FakeRedditPort implements RedditPort {
  appUsername = 'UltraVouchBot';
  currentUsername: string | undefined = 'regexr';
  moderators = new Set<string>(['regexr']);
  bannedUsers = new Set<string>();
  flairTemplates = new Set<string>([
    '07b72d5c-b266-11ed-bc49-ca2cccd57c28',
    'adbbb02a-b468-11ed-9e7a-66f6f4430880',
    '18231e44-b266-11ed-b38b-2a1f447d4819',
  ]);

  posts = new Map<string, PostInfo>();
  comments = new Map<string, CommentInfo>();
  wikiPages = new Map<string, string>();
  unreadMessages: Array<InboxMessage & {read: boolean}> = [];

  submittedThreads: Array<{
    id: string;
    subredditName: string;
    title: string;
    text: string;
  }> = [];
  editedPosts: Array<{postId: string; text: string}> = [];
  replies: RecordedReply[] = [];
  flairUpdates: SetFlairInput[] = [];
  privateMessages: RecordedPm[] = [];
  modNotifications: RecordedModNotification[] = [];

  failIsBanned = false;
  failSetFlair = false;
  failWikiPages = new Set<string>();
  private nextThreadSeq = 1;

  addPost(post: Partial<PostInfo> & {id: string}): PostInfo {
    const id = postFullname(post.id);
    const full: PostInfo = {
      id,
      title: post.title ?? '',
      body: post.body ?? '',
      authorName: post.authorName ?? 'booster1',
      createdAtMs: post.createdAtMs ?? 1_700_000_000_000,
      removed: post.removed ?? false,
      spam: post.spam ?? false,
      deleted: post.deleted ?? false,
      subredditName: post.subredditName ?? 'lolboosting',
    };
    this.posts.set(id, full);
    return full;
  }

  addComment(
    comment: Partial<CommentInfo> & {id: string; postId: string},
  ): CommentInfo {
    const id = commentFullname(comment.id);
    const postId = postFullname(comment.postId);
    const full: CommentInfo = {
      id,
      parentId: comment.parentId ?? postId,
      postId,
      authorName: comment.authorName ?? 'customer1',
      body: comment.body ?? 'Fast and friendly boost!',
      permalink:
        comment.permalink ??
        `/r/lolboosting/comments/${bareId(postId)}/vouch_thread/${bareId(id)}/`,
      createdAtMs: comment.createdAtMs ?? 1_700_000_000_000,
      removed: comment.removed ?? false,
      spam: comment.spam ?? false,
      deleted: comment.deleted ?? false,
      subredditName: comment.subredditName ?? 'lolboosting',
    };
    this.comments.set(id, full);
    return full;
  }

  addUnreadMessage(input: {
    id: string;
    author: string;
    body: string;
    isPrivateMessage?: boolean;
    createdAtMs?: number;
    failMarkRead?: boolean;
  }): void {
    const msg: InboxMessage & {read: boolean} = {
      id: input.id,
      author: input.author.toLowerCase(),
      body: input.body,
      isPrivateMessage: input.isPrivateMessage ?? input.id.startsWith('t4_'),
      createdAtMs: input.createdAtMs ?? 1_700_000_000_000,
      read: false,
      markRead: async () => {
        if (input.failMarkRead) {
          throw new Error('simulated markRead failure');
        }
        msg.read = true;
      },
    };
    this.unreadMessages.push(msg);
  }

  async getAppUsername(): Promise<string> {
    return this.appUsername;
  }

  async getCurrentUsername(): Promise<string | undefined> {
    return this.currentUsername;
  }

  async getModerators(): Promise<string[]> {
    return [...this.moderators];
  }

  async isBanned(_subredditName: string, username: string): Promise<boolean> {
    if (this.failIsBanned) {
      throw new Error('simulated isBanned failure');
    }
    return this.bannedUsers.has(username.toLowerCase());
  }

  async getPost(id: string): Promise<PostInfo | undefined> {
    return this.posts.get(postFullname(id));
  }

  async submitVouchThread(input: {
    subredditName: string;
    title: string;
    text: string;
  }): Promise<{id: string}> {
    const bare = `vt${this.nextThreadSeq++}`;
    const id = postFullname(bare);
    this.submittedThreads.push({id, ...input});
    this.addPost({
      id,
      title: input.title,
      body: input.text,
      authorName: this.appUsername,
      subredditName: input.subredditName,
    });
    return {id};
  }

  async editPostBody(postId: string, text: string): Promise<void> {
    const fullId = postFullname(postId);
    const existing = this.posts.get(fullId);
    if (!existing) {
      throw new Error(`Post ${fullId} not found`);
    }
    existing.body = text;
    this.editedPosts.push({postId: fullId, text});
  }

  async getComment(id: string): Promise<CommentInfo | undefined> {
    return this.comments.get(commentFullname(id));
  }

  async reply(
    parentId: string,
    text: string,
    options?: {sticky?: boolean; lock?: boolean},
  ): Promise<void> {
    this.replies.push({
      parentId,
      text,
      sticky: Boolean(options?.sticky),
      lock: Boolean(options?.lock),
    });
  }

  async setUserFlair(input: SetFlairInput): Promise<void> {
    if (this.failSetFlair) {
      throw new Error('simulated setUserFlair failure');
    }
    this.flairUpdates.push(input);
  }

  async getUserFlairTemplateIds(): Promise<string[]> {
    return [...this.flairTemplates];
  }

  async sendPrivateMessage(input: {
    to: string;
    subject: string;
    text: string;
  }): Promise<void> {
    this.privateMessages.push(input);
  }

  async sendModNotification(input: {
    subredditName: string;
    subredditId: string;
    subject: string;
    body: string;
  }): Promise<void> {
    this.modNotifications.push(input);
  }

  async getUnreadMessages(limit: number): Promise<InboxMessage[]> {
    return this.unreadMessages.filter((m) => !m.read).slice(0, limit);
  }

  async getWikiPage(
    _subredditName: string,
    page: string,
  ): Promise<string | undefined> {
    if (this.failWikiPages.has(page)) {
      throw new Error(`simulated wiki failure for ${page}`);
    }
    return this.wikiPages.get(page);
  }
}

export function silentLogger(): Logger & {messages: string[]} {
  const messages: string[] = [];
  return {
    messages,
    info: (m) => messages.push(`INFO: ${m}`),
    warn: (m) => messages.push(`WARN: ${m}`),
    error: (m) => messages.push(`ERROR: ${m}`),
  };
}

export function makeServices(
  options: {nowMs?: number; config?: Partial<AppConfig>} = {},
) {
  let currentNowMs = options.nowMs ?? Date.UTC(2026, 5, 15, 12, 0, 0);
  const now = () => currentNowMs;
  const kv = new MemoryKV(now);
  const reddit = new FakeRedditPort();
  const log = silentLogger();
  const config: AppConfig = {
    ...parseAppConfig({}),
    processingDelaySeconds: 0,
    ...options.config,
  };
  const s: Services = {
    reddit,
    kv,
    db: new VouchDb(kv),
    config,
    currentSub: 'lolboosting',
    currentSubDisplay: 'Lolboosting',
    currentSubId: 't5_lolboosting',
    appUsername: 'ultravouchbot',
    appUsernameDisplay: 'UltraVouchBot',
    now,
    log,
  };
  return {
    s,
    kv,
    reddit,
    log,
    setNow: (ms: number) => {
      currentNowMs = ms;
    },
    advanceMs: (ms: number) => {
      currentNowMs += ms;
    },
  };
}
