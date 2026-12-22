import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  DEFAULT_GREEN_FLAIR_TEMPLATE_ID,
  DEFAULT_ORANGE_FLAIR_TEMPLATE_ID,
  DEFAULT_RED_FLAIR_TEMPLATE_ID,
} from '../core/constants';
import {
  calendarDelta,
  computeFlair,
  queueAllFlairs,
  queueStaleFlairs,
  updateFlair,
} from '../core/flair';
import {runFlairSweepTick, runQueueTick} from '../core/scheduler';
import {makeServices} from './fakes';

describe('calendarDelta', () => {
  it('handles exact month boundaries and end-of-month clamping like dateutil.relativedelta', () => {
    // Jan 31 10:00 -> Feb 28 10:00 (non-leap year): 1 completed month
    const jan31 = Date.UTC(2026, 0, 31, 10, 0, 0);
    const feb28SameTime = Date.UTC(2026, 1, 28, 10, 0, 0);
    const feb28Earlier = Date.UTC(2026, 1, 28, 9, 59, 59);
    assert.deepEqual(calendarDelta(jan31, feb28SameTime), {
      years: 0,
      months: 1,
      totalMonths: 1,
    });
    assert.deepEqual(calendarDelta(jan31, feb28Earlier), {
      years: 0,
      months: 0,
      totalMonths: 0,
    });

    // 1 year and 6 months
    const start = Date.UTC(2024, 0, 15, 12, 0, 0);
    const after18m = Date.UTC(2025, 6, 15, 12, 0, 0);
    assert.deepEqual(calendarDelta(start, after18m), {
      years: 1,
      months: 6,
      totalMonths: 18,
    });

    // Future start date clamps to 0
    assert.deepEqual(calendarDelta(after18m, start), {
      years: 0,
      months: 0,
      totalMonths: 0,
    });
  });
});

describe('computeFlair', () => {
  it('returns NEW BOOSTER with red template during the first month', () => {
    const {s} = makeServices({nowMs: Date.UTC(2026, 0, 20, 12, 0, 0)});
    const createdAtSec = Date.UTC(2026, 0, 1, 12, 0, 0) / 1000;
    const flair = computeFlair(
      s.config,
      {vouchCount: 25, createdAtSec},
      s.now(),
    );
    assert.equal(flair.text, 'NEW BOOSTER');
    assert.equal(flair.templateId, DEFAULT_RED_FLAIR_TEMPLATE_ID);
  });

  it('formats singular/plural vouches, months, and half-year steps accurately', () => {
    const now = Date.UTC(2026, 6, 15, 12, 0, 0);
    const {s} = makeServices({nowMs: now});

    // 1 month, 1 vouch
    const m1 = computeFlair(
      s.config,
      {vouchCount: 1, createdAtSec: Date.UTC(2026, 5, 15, 12, 0, 0) / 1000},
      now,
    );
    assert.equal(m1.text, '1 months - 1 Vouch');
    assert.equal(m1.templateId, DEFAULT_RED_FLAIR_TEMPLATE_ID);

    // 11 months, 0 vouches
    const m11 = computeFlair(
      s.config,
      {vouchCount: 0, createdAtSec: Date.UTC(2025, 7, 15, 12, 0, 0) / 1000},
      now,
    );
    assert.equal(m11.text, '11 months - 0 Vouches');

    // 12 months -> "1 year"
    const y1 = computeFlair(
      s.config,
      {vouchCount: 8, createdAtSec: Date.UTC(2025, 6, 15, 12, 0, 0) / 1000},
      now,
    );
    assert.equal(y1.text, '1 year - 8 Vouches');
    assert.equal(y1.templateId, DEFAULT_ORANGE_FLAIR_TEMPLATE_ID);

    // 17 months -> still "1 year"
    const m17 = computeFlair(
      s.config,
      {vouchCount: 16, createdAtSec: Date.UTC(2025, 1, 15, 12, 0, 0) / 1000},
      now,
    );
    assert.equal(m17.text, '1 year - 16 Vouches');
    assert.equal(m17.templateId, DEFAULT_GREEN_FLAIR_TEMPLATE_ID);

    // 18 months -> "1.5 years"
    const m18 = computeFlair(
      s.config,
      {vouchCount: 16, createdAtSec: Date.UTC(2025, 0, 15, 12, 0, 0) / 1000},
      now,
    );
    assert.equal(m18.text, '1.5 years - 16 Vouches');

    // 24 months -> "2 years", 30 months -> "2.5 years"
    const y2 = computeFlair(
      s.config,
      {vouchCount: 2, createdAtSec: Date.UTC(2024, 6, 15, 12, 0, 0) / 1000},
      now,
    );
    assert.equal(y2.text, '2 years - 2 Vouches');
    const y25 = computeFlair(
      s.config,
      {vouchCount: 2, createdAtSec: Date.UTC(2024, 0, 15, 12, 0, 0) / 1000},
      now,
    );
    assert.equal(y25.text, '2.5 years - 2 Vouches');
  });

  it('requires BOTH age and vouch count thresholds to reach orange and green tiers', () => {
    const now = Date.UTC(2026, 6, 15, 12, 0, 0);
    const {s} = makeServices({nowMs: now});
    const monthsAgo = (m: number) => Date.UTC(2026, 6 - m, 15, 12, 0, 0) / 1000;

    // 2 months + 20 vouches -> Red (months < 3)
    assert.equal(
      computeFlair(s.config, {vouchCount: 20, createdAtSec: monthsAgo(2)}, now)
        .templateId,
      DEFAULT_RED_FLAIR_TEMPLATE_ID,
    );
    // 10 months + 7 vouches -> Red (vouches < 8)
    assert.equal(
      computeFlair(s.config, {vouchCount: 7, createdAtSec: monthsAgo(10)}, now)
        .templateId,
      DEFAULT_RED_FLAIR_TEMPLATE_ID,
    );
    // 3 months + 8 vouches -> Orange
    assert.equal(
      computeFlair(s.config, {vouchCount: 8, createdAtSec: monthsAgo(3)}, now)
        .templateId,
      DEFAULT_ORANGE_FLAIR_TEMPLATE_ID,
    );
    // 5 months + 20 vouches -> Orange (months < 6)
    assert.equal(
      computeFlair(s.config, {vouchCount: 20, createdAtSec: monthsAgo(5)}, now)
        .templateId,
      DEFAULT_ORANGE_FLAIR_TEMPLATE_ID,
    );
    // 8 months + 15 vouches -> Orange (vouches < 16)
    assert.equal(
      computeFlair(s.config, {vouchCount: 15, createdAtSec: monthsAgo(8)}, now)
        .templateId,
      DEFAULT_ORANGE_FLAIR_TEMPLATE_ID,
    );
    // 6 months + 16 vouches -> Green
    assert.equal(
      computeFlair(s.config, {vouchCount: 16, createdAtSec: monthsAgo(6)}, now)
        .templateId,
      DEFAULT_GREEN_FLAIR_TEMPLATE_ID,
    );
  });
});

describe('updateFlair and periodic sweep', () => {
  it('skips redundant Reddit API calls when flair has not changed, unless forced', async () => {
    const now = Date.UTC(2026, 6, 15, 12, 0, 0);
    const {s, reddit} = makeServices({nowMs: now});
    await s.db.saveBooster('alice', {
      vouchId: 'vt1',
      createdAt: Date.UTC(2026, 2, 15, 12, 0, 0) / 1000, // 4 months ago
      vouchCount: 0,
      flair: '',
    });

    const first = await updateFlair(s, 'alice');
    assert.equal(first.status, 'updated');
    assert.equal(first.text, '4 months - 0 Vouches');
    assert.equal(reddit.flairUpdates.length, 1);

    const second = await updateFlair(s, 'alice');
    assert.equal(second.status, 'unchanged');
    assert.equal(reddit.flairUpdates.length, 1);

    const forced = await updateFlair(s, 'alice', {force: true});
    assert.equal(forced.status, 'updated');
    assert.equal(reddit.flairUpdates.length, 2);
  });

  it('skips setting flair on banned users while recording the computed text', async () => {
    const now = Date.UTC(2026, 6, 15, 12, 0, 0);
    const {s, reddit} = makeServices({nowMs: now});
    reddit.bannedUsers.add('bannedbooster');
    await s.db.saveBooster('bannedbooster', {
      vouchId: 'vt1',
      createdAt: Date.UTC(2026, 2, 15, 12, 0, 0) / 1000,
      vouchCount: 0,
      flair: '',
    });

    const res = await updateFlair(s, 'bannedbooster');
    assert.equal(res.status, 'banned');
    assert.equal(reddit.flairUpdates.length, 0);
    assert.equal(
      (await s.db.getBooster('bannedbooster'))?.flair,
      '4 months - 0 Vouches',
    );
  });

  it('falls back to plain-text flair when the configured template ID is missing on the subreddit', async () => {
    const now = Date.UTC(2026, 6, 15, 12, 0, 0);
    const {s, reddit} = makeServices({nowMs: now});
    reddit.flairTemplates.clear(); // Simulate a test subreddit without r/lolboosting's templates.
    await s.db.saveBooster('alice', {
      vouchId: 'vt1',
      createdAt: Date.UTC(2026, 6, 10, 12, 0, 0) / 1000,
      vouchCount: 0,
      flair: '',
    });

    const res = await updateFlair(s, 'alice');
    assert.equal(res.status, 'updated');
    assert.equal(res.templateId, '');
    assert.ok(res.note);
    assert.equal(reddit.flairUpdates.length, 1);
    assert.equal(reddit.flairUpdates[0]?.flairTemplateId, undefined);
    assert.equal(reddit.flairUpdates[0]?.text, 'NEW BOOSTER');
  });

  it('periodic sweep only updates boosters whose month rolled over, and refresh-all updates everyone', async () => {
    const {s, reddit, setNow} = makeServices({
      nowMs: Date.UTC(2026, 2, 15, 12, 0, 0),
    });
    await s.db.saveBooster('alice', {
      vouchId: 'vt1',
      createdAt: Date.UTC(2026, 1, 20, 12, 0, 0) / 1000,
      vouchCount: 0,
      flair: 'NEW BOOSTER',
      flairTemplateId: DEFAULT_RED_FLAIR_TEMPLATE_ID,
    });
    await s.db.saveBooster('bob', {
      vouchId: 'vt2',
      createdAt: Date.UTC(2026, 2, 10, 12, 0, 0) / 1000,
      vouchCount: 0,
      flair: 'NEW BOOSTER',
      flairTemplateId: DEFAULT_RED_FLAIR_TEMPLATE_ID,
    });

    // Advance to March 25: Alice crossed 1 month, Bob is still under 1 month.
    setNow(Date.UTC(2026, 2, 25, 12, 0, 0));
    const sweep = await runFlairSweepTick(s);
    assert.equal(sweep.queued, 1);
    assert.equal(sweep.updated, 1);
    assert.equal(reddit.flairUpdates.length, 1);
    assert.equal(reddit.flairUpdates[0]?.username, 'alice');
    assert.equal(reddit.flairUpdates[0]?.text, '1 months - 0 Vouches');

    // Second sweep at same time finds 0 stale boosters.
    assert.equal(await queueStaleFlairs(s), 0);

    // Refresh-all queues both boosters with force=true.
    assert.equal(await queueAllFlairs(s), 2);
    const tick = await runQueueTick(s);
    assert.equal(tick.flairsUpdated, 2);
    assert.equal(reddit.flairUpdates.length, 3);
  });
});
