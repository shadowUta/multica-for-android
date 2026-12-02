import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { WorkspaceChatAccess } from '../src/chatAccess';
import { AuthError } from '../src/auth';
import { ChatScreen, InboxScreen } from '../src/PersonalScreens';
import { WorkspaceScreen } from '../src/WorkspaceScreen';
import * as notifications from '../src/WorkspaceNotifications';
import type { WorkspaceConnection } from '../src/workspaces';

const workspace = { id: 'alpha', slug: 'alpha', name: 'Alpha' };
const userId = 'member';
const when = '2026-11-27T00:00:00Z';
const sessions = [
  { id: 's1', title: 'Private session', unread_count: 7 },
  { id: 's2', title: 'Other session', unread_count: 0 },
].map((row) => ({ ...row, workspace_id: workspace.id, creator_id: userId, updated_at: when }));

function connection(request: WorkspaceConnection['request']): WorkspaceConnection {
  return {
    request, authenticateSocket: jest.fn(), downloadAttachment: async () => new Uint8Array(),
    downloadAttachmentFile: async () => { throw new Error('Unexpected download'); },
  };
}

test('tapping a system inbox notification while reading an issue from the inbox returns to the notification list', async () => {
  let openInbox: (() => void) | undefined;
  const hook = jest.spyOn(notifications, 'useWorkspaceNotifications').mockImplementation((_connection, _origin, _workspace, _userId, open) => {
    openInbox = open;
    return { available: false, enabled: false, busy: false, notice: '', settings: false, toggle: async () => {} };
  });
  const notice = { workspace_id: workspace.id, recipient_id: userId, recipient_type: 'member', id: 'notification', title: 'Follow up',
    issue_id: 'issue', issue_identifier: 'TEAM-1', read: false, archived: false, created_at: when };
  const request: WorkspaceConnection['request'] = async path => {
    if (path === '/api/workspaces') return [workspace];
    if (path === '/api/inbox') return [notice];
    if (path === '/api/inbox/unread-count') return { count: 1 };
    if (path === '/api/issues/issue') throw new AuthError('missing');
    return [];
  };
  try {
    const app = render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 800 },
      insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
      <WorkspaceScreen connection={connection(request)} userId={userId} origin="https://example.test"
        storageFor={() => ({ read: async () => null, write: async () => {} })} />
    </SafeAreaProvider>);
    await app.findByText(workspace.name);
    for (const item of ['打开导航', '收件箱', 'Follow up']) {
      const target = item === 'Follow up' ? await app.findByText(item) : await app.findByRole('button', { name: item });
      await act(async () => fireEvent.press(target));
    }
    await app.findByRole('button', { name: '返回收件箱' });
    await act(async () => openInbox?.());
    await app.findByText('Follow up');
    expect(app.queryByRole('button', { name: '返回收件箱' })).toBeNull();
    app.unmount();
  } finally { hook.mockRestore(); }
});

test('a denied chat is hidden through a late directory 200, a 503, and a directory-only recovery', async () => {
  let allowed = false;
  let mode = 'normal';
  let release: ((value: unknown) => void) | undefined;
  const request = jest.fn<WorkspaceConnection['request']>(async (path) => {
    if (path === '/api/chat/sessions') {
      if (mode === 'hold') return new Promise((resolve) => { release = resolve; });
      if (mode === 'offline') throw new AuthError('server');
      return sessions;
    }
    if (path.includes('/messages/page')) {
      if (!allowed) throw new AuthError('forbidden');
      return { messages: [], limit: 20, has_more: false };
    }
    if (path === '/api/chat/sessions/s1') return sessions[0];
    throw new Error(path);
  });
  const props = { connection: connection(request), workspace, userId, fontScale: 1, onOpen: jest.fn(), access: new WorkspaceChatAccess() };
  const app = render(<ChatScreen {...props} invalidation={0} sessionId="" />);
  await app.findByText('Private session');
  mode = 'hold';
  app.rerender(<ChatScreen {...props} invalidation={1} sessionId="s1" />);
  await app.findByRole('alert');
  await waitFor(() => expect(release).toBeDefined());
  mode = 'offline';
  app.rerender(<ChatScreen {...props} invalidation={1} sessionId="" />);
  expect(app.queryByText('Private session')).toBeNull();
  await act(async () => release?.(sessions));
  await app.findByRole('alert');
  expect(app.queryByText('Private session')).toBeNull();
  expect(app.queryByText(/未读 7 条/)).toBeNull();
  expect(app.getByText('Other session')).toBeTruthy();

  await waitFor(() => expect(app.getByRole('button', { name: '刷新会话' })).toBeEnabled());
  mode = 'normal';
  await act(async () => { fireEvent.press(app.getByRole('button', { name: '刷新会话' })); });
  await waitFor(() => expect(app.queryByRole('alert')).toBeNull());
  expect(app.queryByText('Private session')).toBeNull();
  allowed = true;
  await act(async () => { fireEvent.press(app.getByRole('button', { name: '刷新会话' })); });
  await app.findByText('Private session');
  expect(app.getByText(/未读 7 条/)).toBeTruthy();
});

test('the workspace keeps a pending inbox mark across tabs and reconciles it with a fresh list and count', async () => {
  let committed = false;
  let countOffline = false;
  let lost: ((failure: AuthError) => void) | undefined;
  const request = jest.fn<WorkspaceConnection['request']>(async (path, method, slug) => {
    if (path === '/api/workspaces') return [workspace];
    expect(slug).toBe(workspace.slug);
    if (path === '/api/runtimes' || path === '/api/agents' || path === '/api/chat/sessions') return [];
    if (path === '/api/inbox') return [{
      id: 'n1', workspace_id: workspace.id, recipient_type: 'member', recipient_id: userId,
      title: 'Unique notice', created_at: when, read: committed, archived: false,
    }];
    if (path === '/api/inbox/unread-count') {
      if (countOffline) throw new AuthError('server');
      return { count: committed ? 0 : 1 };
    }
    if (method === 'POST' && path === '/api/inbox/n1/read') return new Promise((_, reject) => { lost = reject; });
    throw new Error(path);
  });
  const app = render(<SafeAreaProvider initialMetrics={{
    frame: { x: 0, y: 0, width: 390, height: 780 }, insets: { top: 0, bottom: 0, left: 0, right: 0 },
  }}>
    <WorkspaceScreen connection={connection(request)} userId={userId} origin="https://example.test"
      storageFor={() => ({ read: async () => null, write: async () => {} })} onClose={jest.fn()} />
  </SafeAreaProvider>);
  async function press(name: string) {
    const button = await app.findByRole('button', { name });
    await act(async () => { fireEvent.press(button); });
  }
  async function tab(name: string) {
    await press('打开导航');
    await press(name);
  }
  await app.findByText('Alpha');
  await tab('收件箱');
  await app.findByText('服务端未读 1 条');
  await act(async () => fireEvent.press(app.getByText('Unique notice')));
  await press('标记此通知为已读');
  await press('确认标记已读');
  await tab('智能体聊天');
  await app.findByText('当前账号暂无可见会话。');
  await tab('收件箱');
  await app.findByText('正在提交已读请求…');
  expect(app.queryByRole('button', { name: '标记此通知为已读' })).toBeNull();

  committed = true;
  countOffline = true;
  await act(async () => lost?.(new AuthError('network')));
  await app.findByText(/正在核对已读状态/);
  await app.findByRole('alert');
  expect(app.queryByText(/重新读取后已确认/)).toBeNull();
  countOffline = false;
  await press('刷新收件箱');
  await app.findByText('服务端未读 0 条');
  await app.findByText('重新读取后已确认这条通知为已读。');
  expect(request.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(1);
});

test('a second history 403 hides the row after an independent catalog recovery', async () => {
  let catalog = 'normal';
  let allowed = false;
  let pendingDirectory: ((value: unknown) => void) | undefined;
  let denialCount = 0;
  let ownershipChecks = 0;
  const request = jest.fn<WorkspaceConnection['request']>(async (path) => {
    if (path === '/api/chat/sessions') {
      if (catalog === 'hold') return new Promise((resolve) => { pendingDirectory = resolve; });
      if (catalog === 'offline') throw new AuthError('server');
      return sessions;
    }
    if (path.includes('/messages/page')) {
      if (!allowed) {
        denialCount++;
        throw new AuthError('forbidden');
      }
      return { messages: [], limit: 20, has_more: false };
    }
    if (path === '/api/chat/sessions/s1') {
      ownershipChecks++;
      return sessions[0];
    }
    throw new Error(path);
  });
  const props = { connection: connection(request), workspace, userId, fontScale: 1, onOpen: jest.fn(), access: new WorkspaceChatAccess() };
  const app = render(<ChatScreen {...props} invalidation={0} sessionId="" />);
  await app.findByText('Private session');

  catalog = 'hold';
  app.rerender(<ChatScreen {...props} invalidation={0} sessionId="s1" />);
  await app.findByRole('alert');
  await waitFor(() => expect(pendingDirectory).toBeDefined());
  catalog = 'normal';
  allowed = true;
  await act(async () => pendingDirectory?.(sessions));
  await waitFor(() => expect(ownershipChecks).toBe(1));
  expect(app.getByRole('alert')).toBeTruthy();

  catalog = 'offline';
  allowed = false;
  const previousDenials = denialCount;
  await act(async () => fireEvent.press(app.getByRole('button', { name: '刷新消息' })));
  await waitFor(() => expect(denialCount).toBe(previousDenials + 1));
  app.rerender(<ChatScreen {...props} invalidation={1} sessionId="" />);
  await app.findByRole('alert');
  expect(app.queryByText('Private session')).toBeNull();
  expect(app.queryByText(/未读 7 条/)).toBeNull();
  expect(app.getByText('Other session')).toBeTruthy();
});

test('rename preserves an in-flight mark and a later server unread clears its settled receipt', async () => {
  let serverRead = false;
  let countOffline = false;
  let dropReceipt: ((failure: AuthError) => void) | undefined;
  const request = jest.fn<WorkspaceConnection['request']>(async (path, method, slug) => {
    expect(slug).toBe(workspace.slug);
    if (path === '/api/inbox') return [{
      id: 'n1', workspace_id: workspace.id, recipient_type: 'member', recipient_id: userId,
      title: 'Unique notice', created_at: when, read: serverRead, archived: false,
    }];
    if (path === '/api/inbox/unread-count') {
      if (countOffline) throw new AuthError('server');
      return { count: serverRead ? 0 : 1 };
    }
    if (method === 'POST' && path === '/api/inbox/n1/read') {
      return new Promise((_, reject) => { dropReceipt = reject; });
    }
    throw new Error(path);
  });
  const props = { connection: connection(request), userId, fontScale: 1, onIssue: jest.fn(), visible: true };
  const app = render(<InboxScreen {...props} workspace={workspace} invalidation={0} />);
  async function press(name: string) {
    const button = await app.findByRole('button', { name });
    await act(async () => { fireEvent.press(button); });
  }
  const renamed = { ...workspace, name: 'Renamed workspace' };
  await app.findByText('服务端未读 1 条');
  await act(async () => fireEvent.press(app.getByText('Unique notice')));
  await press('标记此通知为已读');
  await press('确认标记已读');
  app.rerender(<InboxScreen {...props} workspace={renamed} invalidation={1} />);
  await app.findByText('正在提交已读请求…');
  expect(app.queryByRole('button', { name: '标记此通知为已读' })).toBeNull();

  serverRead = true;
  countOffline = true;
  await act(async () => dropReceipt?.(new AuthError('network')));
  await app.findByRole('alert');
  const renamedAgain = { ...renamed, name: 'Renamed again' };
  app.rerender(<InboxScreen {...props} workspace={renamedAgain} invalidation={1} />);
  await app.findByText(/正在核对已读状态/);
  expect(app.queryByText(/重新读取后已确认/)).toBeNull();
  countOffline = false;
  await press('刷新收件箱');
  await app.findByText('重新读取后已确认这条通知为已读。');
  await app.findByText('服务端未读 0 条');
  expect(request.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(1);

  serverRead = false;
  await press('刷新收件箱');
  await app.findByText('服务端未读 1 条');
  const mark = await app.findByRole('button', { name: '标记此通知为已读' });
  expect(mark).not.toBeDisabled();
  expect(app.queryByText(/重新读取后已确认/)).toBeNull();
  expect(request.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(1);
  await press('标记此通知为已读');
  await press('确认标记已读');
  expect(request.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(2);
  await act(async () => dropReceipt?.(new AuthError('network')));
});

test.each([
  ['a receipt that reports an update', 1],
  ['a receipt that reports the item was already read', 0],
  ['a lost receipt', undefined],
])('reconciles %s against an unread notification', async (_description, changed) => {
  const notice = {
    id: 'n1', workspace_id: workspace.id, recipient_type: 'member', recipient_id: userId,
    title: 'Unique notice', created_at: when, read: false, archived: false,
  };
  let serverRead = false;
  let listReads = 0;
  let posts = 0;
  const firstReceipt = Promise.withResolvers<unknown>();
  const oldList = Promise.withResolvers<unknown>();
  const firstCheck = Promise.withResolvers<unknown>();
  const request = jest.fn<WorkspaceConnection['request']>(async (path, method) => {
    if (path === '/api/inbox') {
      listReads++;
      if (listReads === 2) return oldList.promise;
      if (listReads === 3) return firstCheck.promise;
      return [{ ...notice, read: serverRead }];
    }
    if (path === '/api/inbox/unread-count') return { count: serverRead ? 0 : 1 };
    if (method === 'POST' && path === '/api/inbox/n1/read') {
      if (++posts === 1) return firstReceipt.promise;
      serverRead = true;
      return { ...notice, read: true, count: 1 };
    }
    throw new Error(path);
  });
  const app = render(<InboxScreen connection={connection(request)} workspace={workspace} userId={userId}
    fontScale={1} onIssue={jest.fn()} visible invalidation={0} />);
  const mark = '标记此通知为已读';
  const pending = /正在核对已读状态/;
  async function press(name: string) {
    const button = await app.findByRole('button', { name });
    await act(async () => fireEvent.press(button));
  }

  await app.findByText('服务端未读 1 条');
  await act(async () => fireEvent.press(app.getByText(notice.title)));
  await press(mark);
  await press('确认标记已读');
  await press('刷新收件箱');
  expect(listReads).toBe(2);
  await act(async () => {
    if (changed === undefined) {
      firstReceipt.reject(new AuthError('network'));
    } else {
      serverRead = true;
      firstReceipt.resolve({ ...notice, read: serverRead, count: changed });
    }
  });

  // The desktop can restore unread before the app starts its first check.
  serverRead = false;
  await act(async () => oldList.resolve([notice]));
  expect(listReads).toBe(3);
  expect(app.getByText(pending)).toBeTruthy();
  expect(app.queryByRole('button', { name: mark })).toBeNull();
  await act(async () => firstCheck.resolve([notice]));
  if (changed !== undefined) expect(app.getByRole('button', { name: mark })).toBeEnabled();
  await press('刷新收件箱');
  expect(app.getByText('服务端未读 1 条')).toBeTruthy();
  expect(app.getByText('未读')).toBeTruthy();
  expect(posts).toBe(1);

  if (changed === undefined) {
    expect(app.getByText(pending)).toBeTruthy();
    expect(app.queryByRole('button', { name: mark })).toBeNull();
    serverRead = true;
    await press('刷新收件箱');
    await app.findByText('重新读取后已确认这条通知为已读。');
    expect(posts).toBe(1);
  } else {
    expect(app.queryByText(pending)).toBeNull();
    expect(app.getByRole('button', { name: mark })).toBeEnabled();
    await press(mark);
    expect(posts).toBe(1);
    await press('确认标记已读');
    await app.findByText('服务端已确认，更新了 1 条通知。');
    expect(posts).toBe(2);
  }
  expect(app.getByText('服务端未读 0 条')).toBeTruthy();
  expect(app.getByText('已读')).toBeTruthy();
});

test('a late inbox receipt cannot reconcile a notification in the next account', async () => {
  const notice = {
    id: 'n1', workspace_id: workspace.id, recipient_type: 'member', recipient_id: userId,
    title: 'First account notice', created_at: when, read: false, archived: false,
  };
  const otherNotice = { ...notice, recipient_id: 'other-member', title: 'Second account notice' };
  const lateReceipt = Promise.withResolvers<unknown>();
  const oldRequest = jest.fn<WorkspaceConnection['request']>(async (path, method) => {
    if (path === '/api/inbox') return [notice];
    if (path === '/api/inbox/unread-count') return { count: 1 };
    if (method === 'POST' && path === '/api/inbox/n1/read') return lateReceipt.promise;
    throw new Error(path);
  });
  const newRequest = jest.fn<WorkspaceConnection['request']>(async (path) => {
    if (path === '/api/inbox') return [otherNotice];
    if (path === '/api/inbox/unread-count') return { count: 1 };
    throw new Error(path);
  });
  const props = { workspace, fontScale: 1, onIssue: jest.fn(), visible: true, invalidation: 0 };
  const app = render(<InboxScreen {...props} connection={connection(oldRequest)} userId={userId} />);
  const noticeTitle = await app.findByText(notice.title);
  await act(async () => fireEvent.press(noticeTitle));
  const mark = '标记此通知为已读';
  await act(async () => fireEvent.press(app.getByRole('button', { name: mark })));
  await act(async () => fireEvent.press(app.getByRole('button', { name: '确认标记已读' })));
  await app.findByText('正在提交已读请求…');

  app.rerender(<InboxScreen {...props} connection={connection(newRequest)} userId={otherNotice.recipient_id} />);
  await app.findByText(otherNotice.title);
  await act(async () => lateReceipt.resolve({ ...notice, read: true, count: 1 }));

  expect(app.queryByText(notice.title)).toBeNull();
  expect(app.queryByText(/已读请求|正在核对已读状态|服务端已确认/)).toBeNull();
  expect(app.getByText('服务端未读 1 条')).toBeTruthy();
  expect(oldRequest.mock.calls.map(([, method]) => method)).toEqual(['GET', 'GET', 'POST']);
  expect(newRequest.mock.calls.map(([, method]) => method)).toEqual(['GET', 'GET']);
});
