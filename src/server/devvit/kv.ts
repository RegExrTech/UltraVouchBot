/**
 * Installation-scoped Devvit Redis client.
 *
 * UltraVouchBot does not share data across subreddit installations, so it uses
 * Devvit's default per-installation `redis` client (never `redis.global`).
 */

import {redis} from '@devvit/web/server';

import type {KV} from '../db/kv';

export function createKV(): KV {
  // Typed assignment ensures any signature drift in @devvit/redis fails `npm run check`.
  const client: KV = redis;
  return client;
}
