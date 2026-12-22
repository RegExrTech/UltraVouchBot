/**
 * Builds the per-request `Services` bundle from the Devvit runtime context.
 */

import {context, reddit, settings} from '@devvit/web/server';

import type {SettingsValues} from '../core/config';
import {parseAppConfig} from '../core/config';
import type {RedditPort, Services} from '../core/services';
import {consoleLogger} from '../core/services';
import {errorMessage} from '../core/util';
import {VouchDb} from '../db/vouchDb';
import {createKV} from './kv';
import {DevvitRedditPort} from './redditAdapter';

let appUsernameDisplayMemo: string | undefined;

async function resolveAppUsernameDisplay(port: RedditPort): Promise<string> {
  if (!appUsernameDisplayMemo) {
    try {
      appUsernameDisplayMemo = await port.getAppUsername();
    } catch (error) {
      consoleLogger.warn(
        `getAppUser failed, falling back to appSlug: ${errorMessage(error)}`,
      );
      return context.appSlug;
    }
  }
  return appUsernameDisplayMemo;
}

async function resolveSubreddit(
  hint?: string,
): Promise<{name: string; display: string; id: string}> {
  let display = context.subredditName || hint || '';
  let id: string = context.subredditId || '';
  if (!display || !id) {
    const subreddit = await reddit.getCurrentSubreddit();
    display = display || subreddit.name;
    id = id || subreddit.id;
  }
  return {name: display.toLowerCase(), display, id};
}

async function readSettings(): Promise<SettingsValues> {
  try {
    return (await settings.getAll()) ?? {};
  } catch (error) {
    consoleLogger.error(
      `Unable to read settings, using defaults: ${errorMessage(error)}`,
    );
    return {};
  }
}

export async function buildServices(subredditHint?: string): Promise<Services> {
  const kv = createKV();
  const port = new DevvitRedditPort();
  const [rawSettings, subreddit, appUsernameDisplay] = await Promise.all([
    readSettings(),
    resolveSubreddit(subredditHint),
    resolveAppUsernameDisplay(port),
  ]);
  return {
    reddit: port,
    kv,
    db: new VouchDb(kv),
    config: parseAppConfig(rawSettings),
    currentSub: subreddit.name,
    currentSubDisplay: subreddit.display,
    currentSubId: subreddit.id,
    appUsername: appUsernameDisplay.toLowerCase(),
    appUsernameDisplay,
    now: () => Date.now(),
    log: consoleLogger,
  };
}
