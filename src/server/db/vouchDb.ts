/**
 * Redis-backed storage for boosters, vouch threads, vouches, and work queues.
 *
 * Replaces the legacy `vouch_bot_config` and `vouchers/<username>` wiki pages.
 */

import {parseJson} from '../core/util';
import {keys} from './keys';
import type {KV} from './kv';

export interface BoosterRecord {
  /** Bare base36 post ID of the booster's vouch thread (e.g. "abc123"), or "" if none yet. */
  vouchId: string;
  /** Unix timestamp in seconds when the booster's vouch thread was first created (for age flair). */
  createdAt: number;
  /** Cached count of vouches (kept in sync with `v1:vouches:<user>` for fast flair sweeps). */
  vouchCount: number;
  /** Last applied flair text (e.g. "NEW BOOSTER" or "3 months - 10 Vouches"). */
  flair: string;
  /** Last applied flair template ID, if any. */
  flairTemplateId?: string;
}

export interface VouchEntry {
  voucher: string;
  commentId: string;
}

export class VouchDb {
  constructor(private readonly kv: KV) {}

  // ------------------------------------------------------------------- boosters

  async getBooster(username: string): Promise<BoosterRecord | undefined> {
    const raw = await this.kv.hGet(keys.boosters(), username.toLowerCase());
    return parseJson<BoosterRecord>(raw);
  }

  async getAllBoosters(): Promise<Map<string, BoosterRecord>> {
    const raw = await this.kv.hGetAll(keys.boosters());
    const result = new Map<string, BoosterRecord>();
    for (const [username, json] of Object.entries(raw)) {
      const record = parseJson<BoosterRecord>(json);
      if (record) {
        result.set(username.toLowerCase(), record);
      }
    }
    return result;
  }

  async saveBooster(username: string, record: BoosterRecord): Promise<void> {
    const user = username.toLowerCase();
    await this.kv.hSet(keys.boosters(), {[user]: JSON.stringify(record)});
    if (record.vouchId) {
      await this.kv.hSet(keys.vouchThreads(), {[record.vouchId]: user});
    }
  }

  /** Looks up which booster owns a vouch thread by its bare post ID. */
  async getVouchThreadOwner(barePostId: string): Promise<string | undefined> {
    if (!barePostId) {
      return undefined;
    }
    return (await this.kv.hGet(keys.vouchThreads(), barePostId))?.toLowerCase();
  }

  // -------------------------------------------------------------------- vouches

  /**
   * Records a vouch atomically. Returns `true` if the vouch is new, or `false` if
   * `voucher` had already vouched for `booster`.
   */
  async recordVouch(
    booster: string,
    voucher: string,
    bareCommentId: string,
    timestampMs: number,
  ): Promise<{added: boolean; totalCount: number}> {
    const owner = booster.toLowerCase();
    const from = voucher.toLowerCase();
    const inserted = await this.kv.hSetNX(
      keys.vouches(owner),
      from,
      bareCommentId,
    );
    const totalCount = await this.kv.hLen(keys.vouches(owner));
    if (inserted !== 1) {
      return {added: false, totalCount};
    }
    await this.kv.zAdd(keys.vouchOrder(owner), {
      member: from,
      score: timestampMs,
    });
    await this.syncVouchCount(owner, totalCount);
    return {added: true, totalCount};
  }

  /**
   * Removes a recorded vouch. Returns `true` if a vouch existed and was removed.
   */
  async removeVouch(
    booster: string,
    voucher: string,
  ): Promise<{removed: boolean; totalCount: number}> {
    const owner = booster.toLowerCase();
    const from = voucher.toLowerCase();
    const deleted = await this.kv.hDel(keys.vouches(owner), [from]);
    await this.kv.zRem(keys.vouchOrder(owner), [from]);
    const totalCount = await this.kv.hLen(keys.vouches(owner));
    if (deleted > 0) {
      await this.syncVouchCount(owner, totalCount);
    }
    return {removed: deleted > 0, totalCount};
  }

  /**
   * Imports historical vouches for `booster` in oldest-to-newest order without
   * overwriting vouches already recorded in Redis.
   */
  async importVouches(
    booster: string,
    entries: readonly VouchEntry[],
  ): Promise<{added: number; totalCount: number}> {
    const owner = booster.toLowerCase();
    let added = 0;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry) {
        continue;
      }
      const from = entry.voucher.toLowerCase();
      if (!from) {
        continue;
      }
      const inserted = await this.kv.hSetNX(
        keys.vouches(owner),
        from,
        entry.commentId,
      );
      if (inserted === 1) {
        // Monotonic 1..N scores keep legacy order while staying below real epoch-ms timestamps.
        await this.kv.zAdd(keys.vouchOrder(owner), {
          member: from,
          score: i + 1,
        });
        added += 1;
      }
    }
    const totalCount = await this.kv.hLen(keys.vouches(owner));
    await this.syncVouchCount(owner, totalCount);
    return {added, totalCount};
  }

  async getVouchCount(booster: string): Promise<number> {
    return this.kv.hLen(keys.vouches(booster));
  }

  /** Returns up to `limit` most recent vouches for `booster`, newest first. */
  async getRecentVouches(
    booster: string,
    limit: number,
  ): Promise<VouchEntry[]> {
    if (limit <= 0) {
      return [];
    }
    const owner = booster.toLowerCase();
    const ordered = await this.kv.zRange(keys.vouchOrder(owner), 0, limit - 1, {
      by: 'rank',
      reverse: true,
    });
    if (ordered.length === 0) {
      return [];
    }
    const vouchers = ordered.map((item) => item.member);
    const commentIds = await this.kv.hMGet(keys.vouches(owner), vouchers);
    return vouchers.map((voucher, idx) => ({
      voucher,
      commentId: commentIds[idx] ?? '',
    }));
  }

  private async syncVouchCount(
    owner: string,
    totalCount: number,
  ): Promise<void> {
    const existing = await this.getBooster(owner);
    if (!existing) {
      return;
    }
    if (existing.vouchCount !== totalCount) {
      await this.saveBooster(owner, {...existing, vouchCount: totalCount});
    }
  }

  // --------------------------------------------------------------------- queues

  async enqueuePendingPost(barePostId: string, dueAtMs: number): Promise<void> {
    await this.kv.zAdd(keys.pendingPosts(), {
      member: barePostId,
      score: dueAtMs,
    });
  }

  async takeDuePendingPosts(nowMs: number, limit: number): Promise<string[]> {
    return this.takeDue(keys.pendingPosts(), nowMs, limit);
  }

  async enqueuePendingComment(
    bareCommentId: string,
    dueAtMs: number,
  ): Promise<void> {
    await this.kv.zAdd(keys.pendingComments(), {
      member: bareCommentId,
      score: dueAtMs,
    });
  }

  async takeDuePendingComments(
    nowMs: number,
    limit: number,
  ): Promise<string[]> {
    return this.takeDue(keys.pendingComments(), nowMs, limit);
  }

  /**
   * Queues boosters for a flair update. `force` entries are stored with a negative
   * score so the drainer knows to bypass the unchanged-flair skip.
   */
  async enqueueFlairUpdates(
    usernames: readonly string[],
    nowMs: number,
    force = false,
  ): Promise<void> {
    const score = force ? -nowMs : nowMs;
    const members = usernames.map((u) => ({member: u.toLowerCase(), score}));
    if (members.length > 0) {
      await this.kv.zAdd(keys.flairSweepQueue(), ...members);
    }
  }

  async takeFlairUpdates(
    limit: number,
  ): Promise<Array<{username: string; force: boolean}>> {
    const entries = await this.kv.zRange(keys.flairSweepQueue(), 0, limit - 1, {
      by: 'rank',
    });
    if (entries.length === 0) {
      return [];
    }
    await this.kv.zRem(
      keys.flairSweepQueue(),
      entries.map((e) => e.member),
    );
    return entries.map((e) => ({username: e.member, force: e.score < 0}));
  }

  private async takeDue(
    key: string,
    nowMs: number,
    limit: number,
  ): Promise<string[]> {
    const due = await this.kv.zRange(key, 0, nowMs, {
      by: 'score',
      limit: {offset: 0, count: limit},
    });
    if (due.length === 0) {
      return [];
    }
    const members = due.map((item) => item.member);
    await this.kv.zRem(key, members);
    return members;
  }
}
