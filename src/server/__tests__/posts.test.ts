import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {handleNewPost, reprocessPost} from '../core/posts';
import {runPendingTick} from '../core/scheduler';
import {makeServices} from './fakes';

describe('[selling] post handling and vouch thread creation', () => {
  it('creates a vouch thread, notifies mods & user, sets initial flair, and stickies a locked summary', async () => {
    const createdAtMs = Date.UTC(2026, 5, 1, 12, 0, 0);
    const {s, reddit} = makeServices({nowMs: createdAtMs + 5_000});
    const post = reddit.addPost({
      id: 't3_sell1',
      title: '[SELLING] Challenger NA/EUW Duo Boost',
      authorName: 'NewBooster',
      createdAtMs,
    });

    const outcome = await handleNewPost(s, {
      id: post.id,
      title: post.title,
      authorName: post.authorName,
      createdAtMs: post.createdAtMs,
    });
    assert.equal(outcome, 'processed');

    // Created vouch thread and indexed it in Redis
    assert.equal(reddit.submittedThreads.length, 1);
    assert.equal(
      reddit.submittedThreads[0]?.title,
      'Vouch Thread for u/newbooster',
    );
    assert.equal(
      reddit.submittedThreads[0]?.text,
      'Please use this thread to vouch for u/newbooster',
    );
    const booster = await s.db.getBooster('newbooster');
    assert.equal(booster?.vouchId, 'vt1');
    assert.equal(booster?.createdAt, Math.floor(createdAtMs / 1000));
    assert.equal(await s.db.getVouchThreadOwner('vt1'), 'newbooster');

    // Modmail notification + welcome PM
    assert.equal(reddit.modNotifications.length, 1);
    assert.equal(
      reddit.modNotifications[0]?.subject,
      'New Vouch Thread Created',
    );
    assert.ok(reddit.modNotifications[0]?.body.includes('https://redd.it/vt1'));

    assert.equal(reddit.privateMessages.length, 1);
    assert.equal(reddit.privateMessages[0]?.to, 'newbooster');
    assert.equal(
      reddit.privateMessages[0]?.subject,
      'A Vouch Thread Has Been Created For You!',
    );
    assert.ok(
      reddit.privateMessages[0]?.text.includes(
        'https://www.reddit.com/r/Lolboosting/comments/vt1',
      ),
    );
    assert.ok(reddit.privateMessages[0]?.text.includes('to=u%2FUltraVouchBot'));
    assert.ok(reddit.privateMessages[0]?.text.endsWith('Happy Boosting!'));

    // Initial NEW BOOSTER flair applied
    assert.equal(reddit.flairUpdates.length, 1);
    assert.equal(reddit.flairUpdates[0]?.username, 'newbooster');
    assert.equal(reddit.flairUpdates[0]?.text, 'NEW BOOSTER');

    // Stickied & locked summary comment on the [selling] post
    assert.equal(reddit.replies.length, 1);
    assert.equal(reddit.replies[0]?.parentId, 't3_sell1');
    assert.equal(reddit.replies[0]?.sticky, true);
    assert.equal(reddit.replies[0]?.lock, true);
    assert.ok(reddit.replies[0]?.text.includes('u/newbooster has 0 vouches.'));
    assert.ok(
      reddit.replies[0]?.text.includes(
        'View their vouch thread [here](https://redd.it/vt1).',
      ),
    );
    assert.ok(
      reddit.replies[0]?.text.endsWith(
        'View their vouch thread [here](https://redd.it/vt1).',
      ),
    );

    // Reprocessing the same post is idempotent
    assert.equal(await reprocessPost(s, 't3_sell1'), 'already-handled');
    assert.equal(reddit.replies.length, 1);
    assert.equal(reddit.submittedThreads.length, 1);
  });

  it('reuses existing vouch thread and includes up to 5 most recent valid vouches in summary', async () => {
    const {s, reddit} = makeServices();
    await s.db.saveBooster('veteran', {
      vouchId: 'oldvt',
      createdAt: Date.UTC(2025, 0, 1) / 1000,
      vouchCount: 0,
      flair: '1 year - 6 Vouches',
    });

    // Record 6 vouches; #5 has a deleted comment and #6 has >80 chars, newlines, and brackets.
    for (let i = 1; i <= 6; i++) {
      const cid = `c${i}`;
      await s.db.recordVouch(
        'veteran',
        `buyer${i}`,
        cid,
        1_700_000_000_000 + i * 1000,
      );
      if (i === 5) {
        reddit.addComment({
          id: cid,
          postId: 'oldvt',
          authorName: '[deleted]',
          deleted: true,
          body: '[deleted]',
        });
      } else if (i === 6) {
        reddit.addComment({
          id: cid,
          postId: 'oldvt',
          authorName: 'Buyer6',
          body: '[NA] Amazing booster\nvery fast and super communicative throughout the entire Diamond promo series!',
        });
      } else {
        reddit.addComment({
          id: cid,
          postId: 'oldvt',
          authorName: `Buyer${i}`,
          body: `Great boost #${i}`,
        });
      }
    }

    const post = reddit.addPost({
      id: 't3_sell2',
      title: '[Selling] Masters Coaching',
      authorName: 'veteran',
    });
    assert.equal(
      await handleNewPost(s, {
        id: post.id,
        title: post.title,
        authorName: post.authorName,
        createdAtMs: post.createdAtMs,
      }),
      'processed',
    );

    assert.equal(reddit.submittedThreads.length, 0);
    assert.equal(reddit.replies.length, 1);
    const body = reddit.replies[0]?.text ?? '';
    assert.ok(body.includes('u/veteran has 6 vouches.'));
    assert.ok(body.includes('Below is a sample of their most recent vouches:'));
    // Most recent (Buyer6) appears first, brackets escaped, newline stripped, truncated at 80 chars.
    const buyer6Idx = body.indexOf('u/Buyer6 - \\[NA\\] Amazing booster');
    const buyer4Idx = body.indexOf('u/Buyer4 - Great boost #4');
    assert.ok(buyer6Idx > 0 && buyer4Idx > buyer6Idx);
    assert.ok(
      body.includes('...](/r/lolboosting/comments/oldvt/vouch_thread/c6/)'),
    );
    // Deleted comment (#5) and 6th-oldest (#1) are excluded from the 5-item sample.
    assert.ok(!body.includes('Buyer5'));
    assert.ok(!body.includes('Buyer1'));
  });

  it('ignores non-selling posts and skips posts removed during the processing delay', async () => {
    const {s, reddit, advanceMs} = makeServices({
      config: {processingDelaySeconds: 10},
    });

    const nonSelling = reddit.addPost({
      id: 't3_chat1',
      title: '[LF] Looking for duo',
      authorName: 'user1',
    });
    assert.equal(
      await handleNewPost(s, {
        id: nonSelling.id,
        title: nonSelling.title,
        authorName: nonSelling.authorName,
        createdAtMs: nonSelling.createdAtMs,
      }),
      'ignored',
    );

    const selling = reddit.addPost({
      id: 't3_spam1',
      title: '[Selling] Cheap boosts',
      authorName: 'spammer',
    });
    let scheduledAt: number | undefined;
    assert.equal(
      await handleNewPost(
        s,
        {
          id: selling.id,
          title: selling.title,
          authorName: selling.authorName,
          createdAtMs: selling.createdAtMs,
        },
        {
          schedulePending: async (ms) => {
            scheduledAt = ms;
          },
        },
      ),
      'queued',
    );
    assert.equal(scheduledAt, s.now() + 10_000);

    // AutoModerator removes the post 3 seconds later.
    selling.removed = true;
    advanceMs(11_000);
    await runPendingTick(s);
    assert.equal(reddit.submittedThreads.length, 0);
    assert.equal(reddit.replies.length, 0);

    // Moderator later approves the post -> reprocessPost handles it cleanly!
    selling.removed = false;
    assert.equal(await reprocessPost(s, selling.id), 'processed');
    assert.equal(reddit.submittedThreads.length, 1);
    assert.equal(reddit.replies.length, 1);
  });
});
