import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {pollInbox} from '../core/inbox';
import {makeServices} from './fakes';

describe('inbox vouch thread text updates', () => {
  it('updates a booster vouch thread body, preserves header across edits, replies, and notifies mods', async () => {
    const {s, reddit, advanceMs} = makeServices();
    await s.db.saveBooster('alice', {
      vouchId: 'vt1',
      createdAt: Date.UTC(2026, 0, 1) / 1000,
      vouchCount: 2,
      flair: '',
    });
    reddit.addPost({
      id: 't3_vt1',
      title: 'Vouch Thread for u/alice',
      body: 'Please use this thread to vouch for u/alice',
      authorName: 'UltraVouchBot',
    });

    // First update
    reddit.addUnreadMessage({
      id: 't4_m1',
      author: 'Alice',
      body: '**Discord:** alice#1234',
    });
    const handled1 = await pollInbox(s, s.now() + 10_000);
    assert.equal(handled1, 1);
    assert.equal(
      reddit.posts.get('t3_vt1')?.body,
      'Please use this thread to vouch for u/alice\n\n---\n\n**Discord:** alice#1234',
    );
    assert.equal(reddit.privateMessages.length, 1);
    assert.equal(reddit.privateMessages[0]?.to, 'alice');
    assert.equal(
      reddit.privateMessages[0]?.text,
      "I've successfully updated your post. Please [view it here](https://redd.it/vt1). Thank you!",
    );
    assert.equal(reddit.modNotifications.length, 1);
    assert.equal(
      reddit.modNotifications[0]?.subject,
      'Vouch Thread Text Has Been Updated',
    );
    assert.ok(
      reddit.modNotifications[0]?.body.includes('**Discord:** alice#1234'),
    );

    // Second update replaces previous user text instead of appending another divider
    advanceMs(60_000);
    reddit.addUnreadMessage({
      id: 't4_m2',
      author: 'alice',
      body: '**Discord:** alice_new',
    });
    const handled2 = await pollInbox(s, s.now() + 10_000);
    assert.equal(handled2, 1);
    assert.equal(
      reddit.posts.get('t3_vt1')?.body,
      'Please use this thread to vouch for u/alice\n\n---\n\n**Discord:** alice_new',
    );
  });

  it('ignores banned users, unknown users, non-PMs, system/bot messages, and prevents double processing', async () => {
    const {s, reddit, advanceMs} = makeServices();
    reddit.bannedUsers.add('banneduser');
    await s.db.saveBooster('banneduser', {
      vouchId: 'vt_ban',
      createdAt: 1000,
      vouchCount: 0,
      flair: '',
    });
    reddit.addPost({
      id: 't3_vt_ban',
      body: 'header',
      authorName: 'UltraVouchBot',
    });

    await s.db.saveBooster('nothread', {
      vouchId: '',
      createdAt: 1000,
      vouchCount: 0,
      flair: '',
    });

    reddit.addUnreadMessage({
      id: 't1_reply',
      author: 'alice',
      body: 'comment reply',
      isPrivateMessage: false,
    });
    reddit.addUnreadMessage({
      id: 't4_banned',
      author: 'banneduser',
      body: 'sneaky edit',
    });
    reddit.addUnreadMessage({
      id: 't4_unknown',
      author: 'stranger',
      body: 'hello',
    });
    reddit.addUnreadMessage({
      id: 't4_sys',
      author: 'reddit',
      body: 'system notice',
    });
    reddit.addUnreadMessage({
      id: 't4_invite',
      author: 'somemod',
      body: 'You are invited to become a moderator!',
    });
    // Booster with empty vouchId receives the "no vouch thread" message; markRead fails to verify dedup.
    reddit.addUnreadMessage({
      id: 't4_nothread',
      author: 'nothread',
      body: 'update me',
      failMarkRead: true,
    });

    await pollInbox(s, s.now() + 10_000);
    assert.equal(reddit.editedPosts.length, 0);
    assert.equal(reddit.privateMessages.length, 1);
    assert.equal(reddit.privateMessages[0]?.to, 'nothread');
    assert.ok(
      reddit.privateMessages[0]?.text.includes(
        'do not currently have a vouch thread',
      ),
    );

    // Next poll sees t4_nothread still unread (markRead failed) but setOnce prevents replying twice.
    advanceMs(60_000);
    await pollInbox(s, s.now() + 10_000);
    assert.equal(reddit.privateMessages.length, 1);
  });
});
