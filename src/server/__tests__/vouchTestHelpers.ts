import assert from 'node:assert/strict';

import type {Services} from '../core/services';
import {handleNewComment} from '../core/vouches';
import type {FakeRedditPort} from './fakes';

export async function countVouchAndAssert(
  s: Services,
  reddit: FakeRedditPort,
  vouchPostId: string,
  commentId: string,
  authorName: string,
): Promise<void> {
  const comment = reddit.addComment({
    id: commentId,
    postId: vouchPostId,
    authorName,
  });
  const outcome = await handleNewComment(s, {
    id: comment.id,
    parentId: comment.parentId,
    postId: comment.postId,
    authorName: comment.authorName,
    createdAtMs: comment.createdAtMs,
  });
  assert.equal(outcome, 'counted');
}
