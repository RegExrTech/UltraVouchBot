/**
 * The subset of Devvit's installation-scoped Redis client used by UltraVouchBot.
 *
 * In production this is backed by Devvit's default `redis` client (per-subreddit,
 * no global Redis needed). Unit tests use an in-memory implementation of the same
 * interface.
 */

export interface KVSetOptions {
  /** Only set the key if it does not already exist. */
  nx?: boolean;
  /** Absolute expiration time. */
  expiration?: Date;
}

export interface KVSortedSetMember {
  member: string;
  score: number;
}

export interface KVRangeOptions {
  by: 'score' | 'lex' | 'rank';
  reverse?: boolean;
  limit?: {offset: number; count: number};
}

export interface KV {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string, options?: KVSetOptions): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;

  hGet(key: string, field: string): Promise<string | undefined>;
  hMGet(
    key: string,
    fields: string[],
  ): Promise<Array<string | null | undefined>>;
  hSet(key: string, fieldValues: Record<string, string>): Promise<number>;
  /** Sets the field only if it does not exist. Returns 1 if it was set. */
  hSetNX(key: string, field: string, value: string): Promise<number>;
  hGetAll(key: string): Promise<Record<string, string>>;
  hDel(key: string, fields: string[]): Promise<number>;
  hLen(key: string): Promise<number>;

  zAdd(key: string, ...members: KVSortedSetMember[]): Promise<number>;
  zRange(
    key: string,
    start: number | string,
    stop: number | string,
    options?: KVRangeOptions,
  ): Promise<KVSortedSetMember[]>;
  zRem(key: string, members: string[]): Promise<number>;
  zCard(key: string): Promise<number>;
}
