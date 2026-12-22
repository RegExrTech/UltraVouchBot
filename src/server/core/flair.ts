/**
 * Flair text, tier template calculation, and periodic age-based flair refreshes
 * (lol_boosting.py `get_flair_string`, `get_flair_template`, `update_flair`).
 */

import {keys} from '../db/keys';
import type {AppConfig} from './config';
import {FLAIR_TEMPLATES_CACHE_SECONDS} from './constants';
import type {Services} from './services';
import {errorMessage, parseJson} from './util';

export interface CalendarDelta {
  years: number;
  months: number;
  totalMonths: number;
}

/**
 * Calendar difference in completed years and months between `fromMs` and `toMs` (UTC),
 * matching Python `dateutil.relativedelta(to, from)`.
 */
export function calendarDelta(fromMs: number, toMs: number): CalendarDelta {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) {
    return {years: 0, months: 0, totalMonths: 0};
  }
  const from = new Date(fromMs);
  const to = new Date(toMs);

  let totalMonths =
    (to.getUTCFullYear() - from.getUTCFullYear()) * 12 +
    (to.getUTCMonth() - from.getUTCMonth());

  // Advance `from` by `totalMonths` calendar months (clamping end-of-month dates like Jan 31 -> Feb 28).
  const rawMonth = from.getUTCMonth() + totalMonths;
  const targetYear = from.getUTCFullYear() + Math.floor(rawMonth / 12);
  const targetMonth = ((rawMonth % 12) + 12) % 12;
  const daysInTargetMonth = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  const clampedDay = Math.min(from.getUTCDate(), daysInTargetMonth);
  const anchorMs = Date.UTC(
    targetYear,
    targetMonth,
    clampedDay,
    from.getUTCHours(),
    from.getUTCMinutes(),
    from.getUTCSeconds(),
    from.getUTCMilliseconds(),
  );

  if (anchorMs > toMs) {
    totalMonths -= 1;
  }
  if (totalMonths < 0) {
    totalMonths = 0;
  }
  return {
    years: Math.floor(totalMonths / 12),
    months: totalMonths % 12,
    totalMonths,
  };
}

export interface ComputedFlair {
  text: string;
  templateId: string;
  vouchCount: number;
  months: number;
}

/**
 * Picks the red/orange/green flair template based on both active months and vouch count.
 * Both thresholds must be met to advance a tier:
 *   - Red:    < 3 months OR < 8 vouches
 *   - Orange: >= 3 months AND >= 8 vouches (until green)
 *   - Green:  >= 6 months AND >= 16 vouches
 */
export function pickFlairTemplateId(
  config: AppConfig,
  accountMonths: number,
  vouchCount: number,
): string {
  const tiers = [
    config.redFlairTemplateId,
    config.orangeFlairTemplateId,
    config.greenFlairTemplateId,
  ];
  const countTier = vouchCount < 8 ? 0 : vouchCount < 16 ? 1 : 2;
  const monthTier = accountMonths < 3 ? 0 : accountMonths < 6 ? 1 : 2;
  return tiers[Math.min(monthTier, countTier)] ?? '';
}

/**
 * Pure flair calculation matching lol_boosting.py `get_flair_string` + `get_flair_template`.
 *
 * `createdAtSec` is when the booster's vouch thread was first created (not Reddit account cake day).
 */
export function computeFlair(
  config: AppConfig,
  input: {vouchCount: number; createdAtSec: number},
  nowMs: number,
): ComputedFlair {
  const {vouchCount, createdAtSec} = input;
  if (!createdAtSec || createdAtSec <= 0) {
    return {
      text: config.newUserFlair,
      templateId: config.redFlairTemplateId,
      vouchCount: 0,
      months: 0,
    };
  }
  const delta = calendarDelta(createdAtSec * 1000, nowMs);
  if (delta.totalMonths < 1) {
    return {
      text: config.newUserFlair,
      templateId: config.redFlairTemplateId,
      vouchCount: 0,
      months: 0,
    };
  }
  let timeString: string;
  if (delta.totalMonths < 12) {
    // Kept as "${months} months" (even for 1) to match legacy lol_boosting.py formatting.
    timeString = `${delta.totalMonths} months`;
  } else {
    const half = delta.months < 6 ? '' : '.5';
    timeString =
      delta.years === 1 && !half ? '1 year' : `${delta.years}${half} years`;
  }
  const vouchLabel = vouchCount === 1 ? '1 Vouch' : `${vouchCount} Vouches`;
  const text = `${timeString} - ${vouchLabel}`;
  const templateId = pickFlairTemplateId(config, delta.totalMonths, vouchCount);
  return {text, templateId, vouchCount, months: delta.totalMonths};
}

async function fetchFlairTemplateIds(s: Services): Promise<string[]> {
  const ids = await s.reddit.getUserFlairTemplateIds(s.currentSub);
  await s.kv.set(keys.flairTemplatesCache(), JSON.stringify(ids), {
    expiration: new Date(s.now() + FLAIR_TEMPLATES_CACHE_SECONDS * 1000),
  });
  return ids;
}

/**
 * Checks whether `templateId` exists on this subreddit. Defaults to true if Reddit
 * cannot be queried so a transient error never drops template styling.
 */
async function hasFlairTemplate(
  s: Services,
  templateId: string,
): Promise<boolean> {
  if (!templateId) {
    return false;
  }
  try {
    const cached = parseJson<string[]>(
      await s.kv.get(keys.flairTemplatesCache()),
    );
    const ids = cached ?? (await fetchFlairTemplateIds(s));
    return ids.includes(templateId);
  } catch (error) {
    s.log.warn(
      `Unable to list user flair templates on r/${s.currentSub}: ${errorMessage(error)}`,
    );
    return true;
  }
}

/** Settings page validator: checks that a configured flair template ID belongs to this subreddit. */
export async function validateFlairTemplateSetting(
  s: Services,
  rawValue: unknown,
): Promise<string | undefined> {
  if (typeof rawValue !== 'string' || !rawValue.trim()) {
    return undefined;
  }
  const templateId = rawValue.trim();
  try {
    const ids = await fetchFlairTemplateIds(s);
    if (!ids.includes(templateId)) {
      return `"${templateId}" is not one of r/${s.currentSubDisplay}'s user flair templates. Copy the template ID from Mod Tools > User flair, or leave blank for plain text.`;
    }
  } catch (error) {
    s.log.warn(
      `Skipping flair template validation on r/${s.currentSub}: ${errorMessage(error)}`,
    );
  }
  return undefined;
}

export interface FlairUpdateResult {
  status: 'missing' | 'unchanged' | 'banned' | 'updated' | 'error';
  text?: string;
  templateId?: string;
  note?: string;
  error?: string;
}

/**
 * Recalculates and applies a booster's flair if it changed (or if `force` is true).
 * Skips banned users and falls back to plain-text flair if the configured template ID
 * does not exist on the subreddit.
 */
export async function updateFlair(
  s: Services,
  username: string,
  options: {force?: boolean} = {},
): Promise<FlairUpdateResult> {
  const user = username.toLowerCase();
  const booster = await s.db.getBooster(user);
  if (!booster) {
    return {status: 'missing'};
  }
  const vouchCount = await s.db.getVouchCount(user);
  const desired = computeFlair(
    s.config,
    {vouchCount, createdAtSec: booster.createdAt},
    s.now(),
  );

  const templateMatches =
    !booster.flairTemplateId || booster.flairTemplateId === desired.templateId;
  if (
    !options.force &&
    booster.flair === desired.text &&
    templateMatches &&
    booster.vouchCount === vouchCount
  ) {
    return {
      status: 'unchanged',
      text: desired.text,
      templateId: desired.templateId,
    };
  }

  // End early if the user is banned on this subreddit (matches lol_boosting.py).
  let banned = false;
  try {
    banned = await s.reddit.isBanned(s.currentSub, user);
  } catch (error) {
    const reason = errorMessage(error);
    s.log.warn(
      `Unable to check ban status for u/${user} before updating flair: ${reason}`,
    );
    return {status: 'error', text: desired.text, error: reason};
  }
  if (banned) {
    await s.db.saveBooster(user, {
      ...booster,
      vouchCount,
      flair: desired.text,
      flairTemplateId: desired.templateId,
    });
    return {status: 'banned', text: desired.text};
  }

  let effectiveTemplateId = desired.templateId;
  let note: string | undefined;
  if (
    effectiveTemplateId &&
    !(await hasFlairTemplate(s, effectiveTemplateId))
  ) {
    s.log.warn(
      `Flair template "${effectiveTemplateId}" is not on r/${s.currentSub}; setting plain-text flair "${desired.text}" for u/${user}.`,
    );
    effectiveTemplateId = '';
    note =
      'Configured flair template was not found on this subreddit, so plain-text flair was applied.';
  }

  try {
    await s.reddit.setUserFlair({
      subredditName: s.currentSub,
      username: user,
      text: desired.text,
      ...(effectiveTemplateId ? {flairTemplateId: effectiveTemplateId} : {}),
    });
  } catch (error) {
    const reason = errorMessage(error);
    s.log.warn(
      `Unable to set flair "${desired.text}" (template ${effectiveTemplateId || 'none'}) for u/${user}: ${reason}`,
    );
    return {status: 'error', text: desired.text, error: reason};
  }

  await s.db.saveBooster(user, {
    ...booster,
    vouchCount,
    flair: desired.text,
    flairTemplateId: effectiveTemplateId,
  });
  return {
    status: 'updated',
    text: desired.text,
    templateId: effectiveTemplateId,
    ...(note ? {note} : {}),
  };
}

/**
 * Scans all boosters in Redis (1 hGetAll call) and queues only those whose computed
 * flair text or template changed since the last update.
 */
export async function queueStaleFlairs(s: Services): Promise<number> {
  const boosters = await s.db.getAllBoosters();
  const stale: string[] = [];
  const nowMs = s.now();
  for (const [username, record] of boosters.entries()) {
    const desired = computeFlair(
      s.config,
      {vouchCount: record.vouchCount, createdAtSec: record.createdAt},
      nowMs,
    );
    const templateChanged =
      Boolean(record.flairTemplateId) &&
      record.flairTemplateId !== desired.templateId;
    if (record.flair !== desired.text || templateChanged) {
      stale.push(username);
    }
  }
  await s.db.enqueueFlairUpdates(stale, nowMs, false);
  return stale.length;
}

/** Queues every tracked booster for a forced flair recalculation (mod menu action). */
export async function queueAllFlairs(s: Services): Promise<number> {
  const boosters = await s.db.getAllBoosters();
  const usernames = [...boosters.keys()];
  await s.db.enqueueFlairUpdates(usernames, s.now(), true);
  return usernames.length;
}
