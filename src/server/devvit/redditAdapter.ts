/**
 * RedditPort implementation backed by `@devvit/web/server`'s `reddit` client.
 *
 * This is the only module that calls `reddit.*`. All Devvit model instances are
 * mapped to plain data objects here so the business logic stays testable under Node.
 */

import {reddit} from '@devvit/web/server';

import type {
  CommentInfo,
  InboxMessage,
  PostInfo,
  RedditPort,
  SetFlairInput,
} from '../core/services';
import {consoleLogger} from '../core/services';
import {commentFullname, postFullname} from '../core/text';
import {errorMessage} from '../core/util';

type DevvitComment = Awaited<ReturnType<typeof reddit.getCommentById>>;
type DevvitPost = Awaited<ReturnType<typeof reddit.getPostById>>;
type DevvitMessage = Awaited<
  ReturnType<Awaited<ReturnType<typeof reddit.getMessages>>['all']>
>[number];
type CommentId = Parameters<typeof reddit.getCommentById>[0];
type PostId = Parameters<typeof reddit.getPostById>[0];
type ThingId = Parameters<typeof reddit.submitComment>[0]['id'];
type SubredditId = Parameters<
  typeof reddit.modMail.createModNotification
>[0]['subredditId'];

function isNotFound(error: unknown): boolean {
  return /not.?found|404|PAGE_NOT_FOUND|does ?n[o']t exist/i.test(
    errorMessage(error),
  );
}

function toPostInfo(post: DevvitPost): PostInfo {
  const authorName = post.authorName || '[deleted]';
  const removedBy = (post.removedByCategory ?? '').toLowerCase();
  const deleted =
    authorName === '[deleted]' ||
    removedBy === 'deleted' ||
    removedBy === 'author';
  return {
    id: post.id,
    title: post.title ?? '',
    body: post.body ?? '',
    authorName,
    createdAtMs: post.createdAt.getTime(),
    removed: post.removed || (removedBy !== '' && !deleted),
    spam: post.spam,
    deleted,
    subredditName: post.subredditName ?? '',
  };
}

function toCommentInfo(comment: DevvitComment): CommentInfo {
  const authorName = comment.authorName || '[deleted]';
  return {
    id: comment.id,
    parentId: comment.parentId,
    postId: comment.postId,
    authorName,
    body: comment.body ?? '',
    permalink: comment.permalink ?? '',
    createdAtMs: comment.createdAt.getTime(),
    removed: comment.removed,
    spam: comment.spam,
    deleted: authorName === '[deleted]',
    subredditName: comment.subredditName ?? '',
  };
}

function messageAuthor(message: DevvitMessage): string {
  const from = message.from;
  return from.type === 'user' ? from.username.toLowerCase() : '';
}

export class DevvitRedditPort implements RedditPort {
  async getAppUsername(): Promise<string> {
    const user = await reddit.getAppUser();
    if (!user) {
      throw new Error('getAppUser() returned no user');
    }
    return user.username;
  }

  async getCurrentUsername(): Promise<string | undefined> {
    try {
      return (await reddit.getCurrentUsername())?.toLowerCase();
    } catch {
      return undefined;
    }
  }

  async getModerators(subredditName: string): Promise<string[]> {
    const mods = await reddit
      .getModerators({subredditName, limit: 1000, pageSize: 100})
      .all();
    return mods.map((user) => user.username.toLowerCase());
  }

  async isBanned(subredditName: string, username: string): Promise<boolean> {
    const target = username.toLowerCase();
    const bans = await reddit
      .getBannedUsers({
        subredditName,
        username: target,
        limit: 10,
        pageSize: 10,
      })
      .all();
    return bans.some((user) => user.username.toLowerCase() === target);
  }

  async getPost(id: string): Promise<PostInfo | undefined> {
    try {
      return toPostInfo(await reddit.getPostById(postFullname(id) as PostId));
    } catch (error) {
      if (isNotFound(error)) {
        return undefined;
      }
      throw error;
    }
  }

  async submitVouchThread(input: {
    subredditName: string;
    title: string;
    text: string;
  }): Promise<{id: string}> {
    const post = await reddit.submitPost({
      subredditName: input.subredditName,
      title: input.title,
      text: input.text,
      sendreplies: false,
      runAs: 'APP',
    });
    try {
      await post.approve();
    } catch (error) {
      consoleLogger.warn(
        `Unable to auto-approve vouch thread ${post.id}: ${errorMessage(error)}`,
      );
    }
    return {id: post.id};
  }

  async editPostBody(postId: string, text: string): Promise<void> {
    const post = await reddit.getPostById(postFullname(postId) as PostId);
    await post.edit({text});
  }

  async getComment(id: string): Promise<CommentInfo | undefined> {
    try {
      return toCommentInfo(
        await reddit.getCommentById(commentFullname(id) as CommentId),
      );
    } catch (error) {
      if (isNotFound(error)) {
        return undefined;
      }
      throw error;
    }
  }

  async reply(
    parentId: string,
    text: string,
    options?: {sticky?: boolean; lock?: boolean},
  ): Promise<void> {
    const comment = await reddit.submitComment({
      id: parentId as ThingId,
      text,
      runAs: 'APP',
    });
    if (options?.sticky) {
      try {
        await comment.distinguish(true);
      } catch (error) {
        consoleLogger.warn(
          `Unable to distinguish/sticky comment ${comment.id}: ${errorMessage(error)}`,
        );
      }
    }
    if (options?.lock) {
      try {
        await comment.lock();
      } catch (error) {
        consoleLogger.warn(
          `Unable to lock comment ${comment.id}: ${errorMessage(error)}`,
        );
      }
    }
  }

  async setUserFlair(input: SetFlairInput): Promise<void> {
    await reddit.setUserFlair({
      subredditName: input.subredditName,
      username: input.username,
      text: input.text,
      ...(input.flairTemplateId
        ? {flairTemplateId: input.flairTemplateId}
        : {}),
    });
  }

  async getUserFlairTemplateIds(subredditName: string): Promise<string[]> {
    const templates = await reddit.getUserFlairTemplates(subredditName);
    return templates.map((template) => template.id);
  }

  async sendPrivateMessage(input: {
    to: string;
    subject: string;
    text: string;
  }): Promise<void> {
    await reddit.sendPrivateMessage({
      to: input.to,
      subject: input.subject,
      text: input.text,
    });
  }

  async sendModNotification(input: {
    subredditName: string;
    subredditId: string;
    subject: string;
    body: string;
  }): Promise<void> {
    if (input.subredditId.startsWith('t5_')) {
      try {
        await reddit.modMail.createModNotification({
          subject: input.subject,
          bodyMarkdown: input.body,
          subredditId: input.subredditId as SubredditId,
        });
        return;
      } catch (error) {
        consoleLogger.warn(
          `createModNotification failed, falling back to PM: ${errorMessage(error)}`,
        );
      }
    }
    await reddit.sendPrivateMessage({
      to: `/r/${input.subredditName}`,
      subject: input.subject,
      text: input.body,
    });
  }

  async getUnreadMessages(limit: number): Promise<InboxMessage[]> {
    const listing = await reddit.getMessages({
      type: 'unread',
      limit,
      pageSize: limit,
    });
    const messages = await listing.get(limit);
    // Reddit lists newest first; process oldest first like lol_boosting.py.
    return messages.reverse().map((message) => ({
      id: message.id,
      author: messageAuthor(message),
      body: message.body ?? '',
      isPrivateMessage: message.id.startsWith('t4_'),
      createdAtMs: message.created.getTime(),
      markRead: () => message.markAsRead(),
    }));
  }

  async getWikiPage(
    subredditName: string,
    page: string,
  ): Promise<string | undefined> {
    try {
      return (await reddit.getWikiPage(subredditName, page)).content ?? '';
    } catch (error) {
      if (isNotFound(error)) {
        return undefined;
      }
      throw error;
    }
  }
}
