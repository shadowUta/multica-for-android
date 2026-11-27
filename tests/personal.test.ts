import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError } from '../src/auth.ts';
import { listComments, locateDiscussionComment } from '../src/comments.ts';
import { listChatSessions, markNotificationRead, readChatPage, readInbox } from '../src/personal.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const workspace = { id: 'alpha', slug: 'team-alpha', name: 'Alpha' };
const user = 'current-user';
const when = '2026-11-27T00:00:00Z';
const notice = {
  id: 'notice', recipient_type: 'member', recipient_id: user, workspace_id: workspace.id, title: 'Notice',
  read: false, archived: false, issue_id: null, issue_project_id: null, details: null, created_at: when,
};
const session = {
  id: 'session', workspace_id: workspace.id, creator_id: user, title: 'Current history', unread_count: 0, updated_at: when,
};
function mock(request: WorkspaceConnection['request']): WorkspaceConnection {
  return {
    request, authenticateSocket: () => {},
    downloadAttachment: async () => { throw new Error('Unused'); },
    downloadAttachmentFile: async () => { throw new Error('Unused'); },
  };
}

test('inbox uses owner-scoped notifications, explicit receipts, and the independent server count', async () => {
  const methods: string[] = [];
  const connection = mock(async (path, method, slug) => {
    assert.equal(slug, workspace.slug);
    methods.push(method + ' ' + path);
    if (path.endsWith('/unread-count')) return { count: 33 };
    if (path.endsWith('/read')) return { ...notice, read: true, count: 1 };
    return [notice, { ...notice, id: 'issue-notice', issue_id: 'issue', details: { comment_id: 'reply' } }];
  });
  const inbox = await readInbox(connection, workspace, user);
  assert.equal(inbox.unread, 33);
  assert.equal(inbox.notifications[1].commentId, 'reply');
  await assert.rejects(markNotificationRead(connection, workspace, user, inbox.notifications[1]), { kind: 'protocol' });
  assert.equal(await markNotificationRead(connection, workspace, user, inbox.notifications[0]), 1);
  assert.deepEqual(methods, ['GET /api/inbox', 'GET /api/inbox/unread-count', 'POST /api/inbox/notice/read']);
  const foreign = mock(async (path) => path.endsWith('/unread-count') ? { count: 1 } : [{ ...notice, recipient_id: 'other' }]);
  await assert.rejects(readInbox(foreign, workspace, user), { kind: 'protocol' });
});

test('an inbox authorization failure takes priority over a concurrent retryable failure', async () => {
  const connection = mock(async (path) => {
    throw new AuthError(path.endsWith('/unread-count') ? 'forbidden' : 'network');
  });
  await assert.rejects(readInbox(connection, workspace, user), { kind: 'forbidden' });
});

test('chat keeps wire order and exact timestamp cursors and verifies session ownership before publication', async () => {
  let detail = session;
  const calls: string[] = [];
  const messages = Array.from({ length: 20 }, (_, index) => ({
    id: 'msg-' + (100 - index), chat_session_id: session.id, role: 'assistant', content: 'Message ' + index,
    created_at: when,
  }));
  const token = { id: messages[0].id, created_at: '2026-11-27T00:00:00.000123Z' };
  const connection = mock(async (path, method, slug) => {
    assert.equal(method, 'GET');
    assert.equal(slug, workspace.slug);
    calls.push(path);
    if (path === '/api/chat/sessions') return [session];
    if (!path.includes('/messages/page')) return detail;
    return path.includes('before_id=') ? { messages: [], limit: 20, has_more: false } :
      { messages, limit: 20, has_more: true, next_cursor: token };
  });
  assert.equal((await listChatSessions(connection, workspace, user))[0].id, session.id);
  const page = await readChatPage(connection, workspace, user, session.id);
  assert.deepEqual(page.messages.map((message) => message.id), messages.map((message) => message.id));
  await readChatPage(connection, workspace, user, session.id, page.next);
  assert.match(calls.at(-2) ?? '', /before_created_at=2026-11-27T00%3A00%3A00.000123Z&before_id=msg-100$/);
  detail = { ...session, creator_id: 'other' };
  await assert.rejects(readChatPage(connection, workspace, user, session.id), { kind: 'protocol' });
  messages[0].chat_session_id = 'other-session';
  await assert.rejects(readChatPage(connection, workspace, user, session.id), { kind: 'protocol' });
});

test('a notification opens the bounded thread projection, including replies with parents on earlier pages', async () => {
  const connection = mock(async (path, method, slug, _body, headers) => {
    assert.equal(path, '/api/issues/issue/comments?thread=reply&tail=19');
    assert.equal(method, 'GET');
    assert.equal(slug, workspace.slug);
    headers?.(new Headers({ 'X-Multica-Next-Before': when, 'X-Multica-Next-Before-Id': 'reply' }));
    return [
      { id: 'root', issue_id: 'issue', parent_id: null, content: 'Root' },
      { id: 'reply', issue_id: 'issue', parent_id: 'earlier-parent', content: 'Reply' },
    ];
  });
  const thread = await listComments(connection, workspace, 'issue', undefined, 'reply');
  assert.equal(thread.comments[1].content, 'Reply');
  assert.equal(thread.next?.id, 'reply');
});

test('an old linked reply is found through exact cursors, and deleted targets cannot publish their body', async () => {
  const before = '2026-11-27T00:00:00.000123Z';
  const paths: string[] = [];
  let deleted = false;
  const root = { id: 'root', issue_id: 'issue', content: 'Root' };
  const connection = mock(async (path, _method, _slug, _body, headers) => {
    paths.push(path);
    if (path.includes('before_id=newer')) {
      return [root, { ...root, id: 'target', parent_id: 'root', content: 'Old reply', deleted_at: deleted ? when : null }];
    }
    headers?.(new Headers({ 'X-Multica-Next-Before': before, 'X-Multica-Next-Before-Id': 'newer' }));
    return [root, { ...root, id: 'newer', parent_id: 'root' }];
  });
  const found = await locateDiscussionComment(connection, workspace, 'issue', 'target', [], () => {});
  assert.equal(found.comments[1].content, 'Old reply');
  assert.equal(found.lookupPath?.[0].before, before);
  assert.match(paths[1], /before=2026-11-27T00%3A00%3A00.000123Z&before_id=newer$/);
  deleted = true;
  await assert.rejects(locateDiscussionComment(connection, workspace, 'issue', 'target', [], () => {}), { kind: 'missing' });
});

test('thread lookup bounds continuation and stops reading after its scope changes', async () => {
  let calls = 0;
  const connection = mock(async (_path, _method, _slug, _body, headers) => {
    calls++;
    headers?.(new Headers({ 'X-Multica-Next-Before': when, 'X-Multica-Next-Before-Id': 'reply-' + calls }));
    return [{ id: 'root', issue_id: 'issue', content: 'Root' }];
  });
  const page = await locateDiscussionComment(connection, workspace, 'issue', 'target', [], () => {});
  assert.equal(page.lookupLimit, true);
  assert.equal(page.lookupPath?.length, calls - 1);
  assert.equal(calls, 12);
  calls = 0;
  await assert.rejects(locateDiscussionComment(connection, workspace, 'issue', 'target', [], () => {
    if (calls) throw new AuthError('sessionChange');
  }), { kind: 'sessionChange' });
  assert.equal(calls, 1);
});
