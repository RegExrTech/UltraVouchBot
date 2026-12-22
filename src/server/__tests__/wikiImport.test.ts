import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {parseLegacyConfigWiki, parseLegacyVouchersWiki} from '../core/text';
import {
  getWikiImportState,
  runWikiImportStep,
  startWikiImport,
} from '../core/wikiImport';
import {makeServices} from './fakes';

describe('legacy wiki parsers', () => {
  it('parses vouch_bot_config with CRLF and colons in flair text', () => {
    const content = [
      'last_checked_post_time:1700000100.5',
      'last_checked_comment_time:1700000200.25',
      'Alice:12:abc123:1680000000.0:1 year - 12 Vouches',
      'Bob:0:t3_def456:1690000000.0:Tier: NEW BOOSTER',
    ].join('\r\n\r\n');

    const rows = parseLegacyConfigWiki(content);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.username, 'alice');
    assert.deepEqual(rows[0]?.record, {
      vouchId: 'abc123',
      createdAt: 1680000000,
      vouchCount: 12,
      flair: '1 year - 12 Vouches',
    });
    assert.equal(rows[1]?.username, 'bob');
    assert.equal(rows[1]?.record.vouchId, 'def456');
    assert.equal(rows[1]?.record.flair, 'Tier: NEW BOOSTER');
  });

  it('parses vouchers/<user> preserving oldest-to-newest order and entries without IDs', () => {
    const content =
      'Buyer1:c1\n\nBuyer2:t1_c2\n\nLegacyUser\n\nBuyer1:c1_new\n\n';
    const entries = parseLegacyVouchersWiki(content);
    assert.deepEqual(entries, [
      {voucher: 'buyer2', commentId: 'c2'},
      {voucher: 'legacyuser', commentId: ''},
      {voucher: 'buyer1', commentId: 'c1_new'},
    ]);
  });
});

describe('legacy wiki migration into Redis', () => {
  it('migrates boosters, reverse index, and voucher histories incrementally and sends completion PM', async () => {
    const {s, reddit} = makeServices();
    reddit.wikiPages.set(
      'vouch_bot_config',
      [
        'last_checked_post_time:1700000100',
        'last_checked_comment_time:1700000200',
        'alice:2:vt_alice:1680000000:1 year - 2 Vouches',
        'bob:0:vt_bob:1690000000:NEW BOOSTER',
        'charlie:1:vt_charlie:1685000000:3 months - 1 Vouch',
      ].join('\n\n'),
    );
    reddit.wikiPages.set(
      'vouchers/alice',
      'oldest_buyer:c1\n\nnewest_buyer:c2',
    );
    // bob has no vouchers/bob wiki page (404 -> missingPages++)
    reddit.failWikiPages.add('vouchers/charlie'); // transient error -> errors++ without stalling

    const started = await startWikiImport(s, 'RegExr');
    assert.equal(started.started, true);

    // Reverse index is immediately populated right after startWikiImport!
    assert.equal(await s.db.getVouchThreadOwner('vt_alice'), 'alice');
    assert.equal(await s.db.getVouchThreadOwner('vt_bob'), 'bob');

    // Run import step to completion
    const step = await runWikiImportStep(s, s.now() + 10_000);
    assert.equal(step.running, false);
    assert.equal(step.processed, 3);

    const state = await getWikiImportState(s);
    assert.equal(state?.status, 'done');
    assert.equal(state?.totalBoosters, 3);
    assert.equal(state?.processedBoosters, 3);
    assert.equal(state?.vouchesImported, 2);
    assert.equal(state?.missingPages, 1);
    assert.equal(state?.errors, 1);

    // Verify newest-first order is preserved, and new live vouches sort ahead of imported vouches.
    assert.deepEqual(await s.db.getRecentVouches('alice', 5), [
      {voucher: 'newest_buyer', commentId: 'c2'},
      {voucher: 'oldest_buyer', commentId: 'c1'},
    ]);
    await s.db.recordVouch('alice', 'brand_new', 'c3', s.now());
    assert.deepEqual(await s.db.getRecentVouches('alice', 5), [
      {voucher: 'brand_new', commentId: 'c3'},
      {voucher: 'newest_buyer', commentId: 'c2'},
      {voucher: 'oldest_buyer', commentId: 'c1'},
    ]);

    // Starter received completion PM
    assert.equal(reddit.privateMessages.length, 1);
    assert.equal(reddit.privateMessages[0]?.to, 'regexr');
    assert.ok(
      reddit.privateMessages[0]?.text.includes('3/3 boosters processed'),
    );
  });

  it('merges without clobbering newer Redis data when overwriteBoosters is false', async () => {
    const {s, reddit} = makeServices();
    await s.db.saveBooster('alice', {
      vouchId: 'vt_new',
      createdAt: 1_700_000_000,
      vouchCount: 5,
      flair: '6 months - 5 Vouches',
    });
    reddit.wikiPages.set(
      'vouch_bot_config',
      'last_checked_post_time:0\n\nlast_checked_comment_time:0\n\nalice:2:vt_old:1680000000:NEW BOOSTER',
    );
    reddit.wikiPages.set('vouchers/alice', 'buyer1:c1');

    await startWikiImport(s, 'regexr', {overwriteBoosters: false});
    const merged = await s.db.getBooster('alice');
    assert.equal(merged?.vouchId, 'vt_new');
    assert.equal(merged?.createdAt, 1680000000); // kept earliest active-since date
    assert.equal(merged?.flair, '6 months - 5 Vouches');
  });
});
