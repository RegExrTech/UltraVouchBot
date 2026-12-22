import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  DEFAULT_ORANGE_FLAIR_TEMPLATE_ID,
  DEFAULT_RED_FLAIR_TEMPLATE_ID,
} from '../core/constants';
import {runPendingTick} from '../core/scheduler';
import {
  formatBoosterLookup,
  handleNewComment,
  removeBoosterVouch,
} from '../core/vouches';
import {makeServices} from './fakes';
import {countVouchAndAssert} from './vouchTestHelpers';

describe('vouch comment tracking', () => {
  it('counts top-level vouches on a vouch thread, prevents duplicates, and upgrades flair tier', async () => {
    const now = Date.UTC(2026, 6, 15, 12, 0, 0);
    const {s, reddit} = makeServices({nowMs: now});
    // Booster has been active 4 months (eligible for orange once vouches reach 8).
    await s.db.saveBooster('booster1', {
      vouchId: 'vt1',
      createdAt: Date.UTC(2026, 2, 15, 12, 0, 0) / 1000,
      vouchCount: 0,
      flair: '4 months - 0 Vouches',
      flairTemplateId: DEFAULT_RED_FLAIR_TEMPLATE_ID,
    });

    // 7 distinct vouches -> stays Red
    for (let i = 1; i <= 7; i++) {
      await countVouchAndAssert(s, reddit, 'vt1', `c${i}`, `buyer${i}`);
    }
    assert.equal(reddit.flairUpdates.at(-1)?.text, '4 months - 7 Vouches');
    assert.equal(
      reddit.flairUpdates.at(-1)?.flairTemplateId,
      DEFAULT_RED_FLAIR_TEMPLATE_ID,
    );

    // Duplicate vouch from buyer1 is ignored
    const dup = reddit.addComment({
      id: 'c_dup',
      postId: 'vt1',
      authorName: 'Buyer1',
    });
    assert.equal(
      await handleNewComment(s, {
        id: dup.id,
        parentId: dup.parentId,
        postId: dup.postId,
        authorName: dup.authorName,
        createdAtMs: dup.createdAtMs,
      }),
      'duplicate',
    );
    assert.equal(await s.db.getVouchCount('booster1'), 7);

    // 8th vouch upgrades flair to Orange
    await countVouchAndAssert(s, reddit, 'vt1', 'c8', 'buyer8');
    assert.equal(reddit.flairUpdates.at(-1)?.text, '4 months - 8 Vouches');
    assert.equal(
      reddit.flairUpdates.at(-1)?.flairTemplateId,
      DEFAULT_ORANGE_FLAIR_TEMPLATE_ID,
    );
    assert.equal(reddit.replies.at(-1)?.text, 'Vouch counted!');
  });

  it('ignores replies, non-vouch threads, self-vouches, bot comments, and removed comments', async () => {
    const {s, reddit, advanceMs} = makeServices({
      config: {processingDelaySeconds: 10},
    });
    await s.db.saveBooster('booster1', {
      vouchId: 'vt1',
      createdAt: Date.UTC(2026, 0, 1) / 1000,
      vouchCount: 0,
      flair: '',
    });

    // Non-top-level reply
    const reply = reddit.addComment({
      id: 'c1',
      postId: 'vt1',
      parentId: 't1_parent',
      authorName: 'buyer1',
    });
    assert.equal(
      await handleNewComment(s, {
        id: reply.id,
        parentId: reply.parentId,
        postId: reply.postId,
        authorName: reply.authorName,
        createdAtMs: reply.createdAtMs,
      }),
      'ignored',
    );

    // Comment on an unrelated post
    const otherPost = reddit.addComment({
      id: 'c2',
      postId: 'not_vouch',
      authorName: 'buyer1',
    });
    assert.equal(
      await handleNewComment(s, {
        id: otherPost.id,
        parentId: otherPost.parentId,
        postId: otherPost.postId,
        authorName: otherPost.authorName,
        createdAtMs: otherPost.createdAtMs,
      }),
      'ignored',
    );

    // Self-vouch
    const self = reddit.addComment({
      id: 'c3',
      postId: 'vt1',
      authorName: 'Booster1',
    });
    assert.equal(
      await handleNewComment(s, {
        id: self.id,
        parentId: self.parentId,
        postId: self.postId,
        authorName: self.authorName,
        createdAtMs: self.createdAtMs,
      }),
      'ignored',
    );

    // App bot comment
    const bot = reddit.addComment({
      id: 'c4',
      postId: 'vt1',
      authorName: 'UltraVouchBot',
    });
    assert.equal(
      await handleNewComment(s, {
        id: bot.id,
        parentId: bot.parentId,
        postId: bot.postId,
        authorName: bot.authorName,
        createdAtMs: bot.createdAtMs,
      }),
      'ignored',
    );

    // Valid comment that gets removed during the 10s delay
    const removedSoon = reddit.addComment({
      id: 'c5',
      postId: 'vt1',
      authorName: 'spammer',
    });
    assert.equal(
      await handleNewComment(s, {
        id: removedSoon.id,
        parentId: removedSoon.parentId,
        postId: removedSoon.postId,
        authorName: removedSoon.authorName,
        createdAtMs: removedSoon.createdAtMs,
      }),
      'queued',
    );
    removedSoon.removed = true;
    advanceMs(11_000);
    await runPendingTick(s);

    assert.equal(await s.db.getVouchCount('booster1'), 0);
    assert.equal(reddit.replies.length, 0);
  });

  it('supports moderator vouch removal and booster lookup', async () => {
    const now = Date.UTC(2026, 6, 15, 12, 0, 0);
    const {s, reddit} = makeServices({nowMs: now});
    await s.db.saveBooster('booster1', {
      vouchId: 'vt1',
      createdAt: Date.UTC(2026, 2, 15, 12, 0, 0) / 1000,
      vouchCount: 0,
      flair: '',
    });
    await countVouchAndAssert(s, reddit, 'vt1', 'c1', 'buyer1');
    await countVouchAndAssert(s, reddit, 'vt1', 'c2', 'buyer2');

    const report = await formatBoosterLookup(s, 'booster1');
    assert.ok(report?.includes('Booster: u/booster1'));
    assert.ok(report?.includes('Total vouches: 2'));
    assert.ok(report?.includes('u/buyer2'));
    assert.ok(report?.includes('u/buyer1'));

    const removed = await removeBoosterVouch(s, 'booster1', 'buyer1');
    assert.equal(removed.status, 'removed');
    assert.equal(removed.totalCount, 1);
    assert.equal(removed.flairText, '4 months - 1 Vouch');
    assert.equal(await s.db.getVouchCount('booster1'), 1);

    assert.equal(
      (await removeBoosterVouch(s, 'booster1', 'buyer1')).status,
      'vouch-missing',
    );
    assert.equal(
      (await removeBoosterVouch(s, 'nobody', 'buyer1')).status,
      'booster-missing',
    );
  });
});
