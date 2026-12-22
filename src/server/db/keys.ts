/**
 * All Redis keys used by UltraVouchBot.
 *
 * Keys are installation-scoped (Devvit automatically isolates each subreddit's
 * Redis keyspace), so no subreddit prefix is needed.
 */

const PREFIX = 'v1';

export const keys = {
  /** Hash: lowercase booster username -> JSON BoosterRecord. */
  boosters: (): string => `${PREFIX}:boosters`,

  /** Hash: bare vouch thread post ID -> lowercase booster username. */
  vouchThreads: (): string => `${PREFIX}:vouch_threads`,

  /** Hash: lowercase voucher username -> bare comment ID (or "" for legacy entries without an ID). */
  vouches: (booster: string): string =>
    `${PREFIX}:vouches:${booster.toLowerCase()}`,

  /** Sorted set: lowercase voucher username -> timestamp ms (or monotonic import index). */
  vouchOrder: (booster: string): string =>
    `${PREFIX}:vouch_order:${booster.toLowerCase()}`,

  /** Sorted set: bare post ID -> due time in epoch ms. */
  pendingPosts: (): string => `${PREFIX}:pending:posts`,

  /** Sorted set: bare comment ID -> due time in epoch ms. */
  pendingComments: (): string => `${PREFIX}:pending:comments`,

  /** Sorted set: lowercase booster username -> queued time in epoch ms (score >= 0: normal; negative: force). */
  flairSweepQueue: (): string => `${PREFIX}:flair_sweep:queue`,

  /** String with TTL: idempotency guard for a processed [selling] post. */
  processedPost: (barePostId: string): string =>
    `${PREFIX}:done:post:${barePostId}`,

  /** String with TTL: idempotency guard for a processed inbox message. */
  processedMessage: (messageId: string): string =>
    `${PREFIX}:done:msg:${messageId}`,

  /** String with TTL: distributed lock token. */
  lock: (name: string): string => `${PREFIX}:lock:${name}`,

  /** String with TTL: JSON array of this subreddit's user flair template IDs. */
  flairTemplatesCache: (): string => `${PREFIX}:cache:flair_templates`,

  /** String: JSON WikiImportState for the one-time legacy wiki migration. */
  wikiImportState: (): string => `${PREFIX}:wiki_import:state`,

  /** Sorted set: lowercase booster usernames whose vouchers/<user> page still needs importing. */
  wikiImportPending: (): string => `${PREFIX}:wiki_import:pending`,
} as const;
