/**
 * Subreddit configuration parsed from Devvit settings (`devvit.json`).
 *
 * Every setting name declared in `SUBREDDIT_SETTING` must match `settings.subreddit`
 * in `devvit.json`.
 */

import {
  DEFAULT_GREEN_FLAIR_TEMPLATE_ID,
  DEFAULT_NEW_USER_FLAIR,
  DEFAULT_ORANGE_FLAIR_TEMPLATE_ID,
  DEFAULT_PROCESSING_DELAY_SECONDS,
  DEFAULT_RED_FLAIR_TEMPLATE_ID,
  DEFAULT_RULES_URL,
  MAX_PROCESSING_DELAY_SECONDS,
} from './constants';

export const SUBREDDIT_SETTING = {
  newUserFlair: 'newUserFlair',
  redFlairTemplateId: 'redFlairTemplateId',
  orangeFlairTemplateId: 'orangeFlairTemplateId',
  greenFlairTemplateId: 'greenFlairTemplateId',
  rulesUrl: 'rulesUrl',
  processingDelaySeconds: 'processingDelaySeconds',
} as const;

export type SettingsValues = Record<string, unknown>;

export interface AppConfig {
  newUserFlair: string;
  redFlairTemplateId: string;
  orangeFlairTemplateId: string;
  greenFlairTemplateId: string;
  rulesUrl: string;
  processingDelaySeconds: number;
}

function readString(
  values: SettingsValues,
  key: string,
  fallback: string,
): string {
  const raw = values[key];
  if (typeof raw !== 'string') {
    return fallback;
  }
  return raw.trim();
}

function readNonEmptyString(
  values: SettingsValues,
  key: string,
  fallback: string,
): string {
  const value = readString(values, key, fallback);
  return value || fallback;
}

function readDelaySeconds(
  values: SettingsValues,
  key: string,
  fallback: number,
): number {
  const raw = values[key];
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    return fallback;
  }
  return Math.min(MAX_PROCESSING_DELAY_SECONDS, Math.floor(n));
}

export function parseAppConfig(values: SettingsValues): AppConfig {
  return {
    newUserFlair: readNonEmptyString(
      values,
      SUBREDDIT_SETTING.newUserFlair,
      DEFAULT_NEW_USER_FLAIR,
    ),
    redFlairTemplateId: readString(
      values,
      SUBREDDIT_SETTING.redFlairTemplateId,
      DEFAULT_RED_FLAIR_TEMPLATE_ID,
    ),
    orangeFlairTemplateId: readString(
      values,
      SUBREDDIT_SETTING.orangeFlairTemplateId,
      DEFAULT_ORANGE_FLAIR_TEMPLATE_ID,
    ),
    greenFlairTemplateId: readString(
      values,
      SUBREDDIT_SETTING.greenFlairTemplateId,
      DEFAULT_GREEN_FLAIR_TEMPLATE_ID,
    ),
    rulesUrl: readString(values, SUBREDDIT_SETTING.rulesUrl, DEFAULT_RULES_URL),
    processingDelaySeconds: readDelaySeconds(
      values,
      SUBREDDIT_SETTING.processingDelaySeconds,
      DEFAULT_PROCESSING_DELAY_SECONDS,
    ),
  };
}

/** Validates the `processingDelaySeconds` setting on save. Returns an error message or undefined. */
export function validateDelaySetting(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
    return 'Must be a whole number 0 or greater.';
  }
  if (n > MAX_PROCESSING_DELAY_SECONDS) {
    return `Must be at most ${MAX_PROCESSING_DELAY_SECONDS} seconds.`;
  }
  return undefined;
}

/** Validates the `rulesUrl` setting on save. Blank is allowed (omits the rules line). */
export function validateUrlSetting(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!/^https?:\/\/\S+$/i.test(trimmed)) {
    return 'Must start with https:// or http:// (or leave blank to omit).';
  }
  return undefined;
}
