/**
 * Shared constants matching lol_boosting.py defaults and Devvit runtime limits.
 */

export const SELLING_TAG = '[selling]';

/** Divider separating the bot's vouch thread header from user-supplied profile text. */
export const VOUCH_THREAD_DIVIDER = '\n\n---\n\n';

export const SUMMARY_SAMPLE_SIZE = 5;
export const SUMMARY_BODY_MAX_CHARS = 80;

export const DEFAULT_NEW_USER_FLAIR = 'NEW BOOSTER';
export const DEFAULT_RED_FLAIR_TEMPLATE_ID =
  '07b72d5c-b266-11ed-bc49-ca2cccd57c28';
export const DEFAULT_ORANGE_FLAIR_TEMPLATE_ID =
  'adbbb02a-b468-11ed-9e7a-66f6f4430880';
export const DEFAULT_GREEN_FLAIR_TEMPLATE_ID =
  '18231e44-b266-11ed-b38b-2a1f447d4819';
export const DEFAULT_RULES_URL =
  'https://www.reddit.com/r/Lolboosting/wiki/submissionrules';
export const DEFAULT_PROCESSING_DELAY_SECONDS = 10;

export const MAX_PROCESSING_DELAY_SECONDS = 300;

/** Leave headroom inside Devvit's ~30s handler timeout. */
export const WORK_BUDGET_MS = 20_000;

/** Delay before retrying a post or comment whose processing hit a transient error. */
export const RETRY_DELAY_MS = 60_000;

/** Retention for processed post/message idempotency keys (30 days). */
export const PROCESSED_TTL_SECONDS = 30 * 24 * 60 * 60;

/** How long a subreddit's user flair template IDs are cached in Redis. */
export const FLAIR_TEMPLATES_CACHE_SECONDS = 10 * 60;

export const AUTOMODERATOR = 'automoderator';

/** System accounts whose private messages should never be treated as vouch thread updates. */
export const IGNORE_MESSAGES_FROM = new Set([
  'reddit',
  AUTOMODERATOR,
  'modnewsletter',
]);

export const LEGACY_CONFIG_WIKI = 'vouch_bot_config';
export const LEGACY_VOUCHERS_WIKI_PREFIX = 'vouchers/';
