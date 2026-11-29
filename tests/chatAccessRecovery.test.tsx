import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AuthError } from '../src/auth';
import { WorkspaceChatAccess } from '../src/chatAccess';
import { ChatScreen } from '../src/PersonalScreens';
import type { WorkspaceConnection } from '../src/workspaces';

test('an explicit denial during recovery hides a late success until a new authorized read', async () => {
  const origin = 'https://127.0.0.1:19485';
  const workspace = { id: '42202611-2700-4000-8000-000000000042', slug: 'alpha' };
  const userId = 'member';
  const sessionId = 'ad129459-5c5e-45c4-9c3a-d11296bf32c5';
  const path = `/api/chat/sessions/${sessionId}`;
  const title = 'Synthetic session title';
  const content = 'Synthetic transcript';
  const stamp = '2026-11-27T00:00:00Z';
  const session = { id: sessionId, title, creator_id: userId, workspace_id: workspace.id, status: 'active',
    unread_count: 3, updated_at: stamp };
  const page = { limit: 20, has_more: false, messages: [{ id: 'm1', chat_session_id: sessionId,
    role: 'assistant', content, created_at: stamp }] };
  const revoked = new AuthError('forbidden');
  const access = new WorkspaceChatAccess();
  access.deny(sessionId, 'forbidden'); // The original send observed a first revocation.
  process.env.EXPO_PUBLIC_AETHERA42_CHAT_ORIGIN = origin;
  process.env.EXPO_PUBLIC_AETHERA42_CHAT_WORKSPACE = workspace.id;
  let denied = false;
  let hold = true;
  let directoryReads = 0;
  let releaseDirectory: (() => void) | undefined;
  let releaseRecovery: (() => void) | undefined;
  let freshDenials = 0;
  const request = jest.fn<WorkspaceConnection['request']>(async (route) => {
    if (route === '/api/chat/sessions') {
      directoryReads++;
      if (!hold) return [session];
      // The catalog can list a row which must be separately reverified.
      return new Promise(resolve => { releaseDirectory = () => resolve([session]); });
    }
    if (denied) {
      freshDenials++;
      throw revoked;
    }
    if (route.startsWith(`${path}/messages/page?`)) return page;
    if (route === path) return hold ? new Promise(resolve => { releaseRecovery = () => resolve(session); }) : session;
    throw new Error(route);
  });
  const connection = { request, authenticateSocket: jest.fn(), downloadAttachment: async () => new Uint8Array(),
    downloadAttachmentFile: async () => { throw new Error('unexpected download'); } };
  const props = { connection, access, workspace, origin, userId, invalidation: 0, fontScale: 1, onOpen: jest.fn(),
    storageFor: () => ({ read: async () => null, write: async () => {} }) };
  const app = render(<ChatScreen {...props} sessionId={sessionId} />);
  await app.findByText('当前账号无权访问，或资源已移除。');
  await waitFor(() => { expect(releaseRecovery).toBeDefined(); expect(releaseDirectory).toBeDefined(); });
  // Deliver a newer 403 from the directory's independent permission read first.
  denied = true;
  await act(async () => { releaseDirectory?.(); });
  await waitFor(() => expect(freshDenials).toBe(1));
  await act(async () => { releaseRecovery?.(); });
  expect(app.queryByText(title)).toBeNull();
  expect(app.queryByText(content)).toBeNull();
  expect(app.queryByLabelText('聊天消息')).toBeNull();
  expect(app.queryByRole('button', { name: '发送消息' })).toBeNull();

  app.rerender(<ChatScreen {...props} sessionId="" />);
  expect(app.queryByText(title)).toBeNull();
  expect(app.queryByText(/未读 3 条/)).toBeNull();
  expect(directoryReads).toBe(1);

  hold = false;
  const refresh = () => fireEvent.press(app.getByRole('button', { name: '刷新会话' }));
  await act(async () => { refresh(); });
  expect(freshDenials).toBe(2);
  expect(directoryReads).toBe(2);
  expect(app.queryByText(title)).toBeNull();

  denied = false;
  await act(async () => { refresh(); });
  await app.findByText(title);
  expect(app.getByText(/未读 3 条/)).toBeOnTheScreen();
  expect(directoryReads).toBe(3);
  await act(async () => { fireEvent.press(app.getByText(title)); });
  expect(props.onOpen).toHaveBeenCalledWith(sessionId);
  app.rerender(<ChatScreen {...props} sessionId={sessionId} />);
  await app.findByText(content);
  await app.findByLabelText('聊天消息');
});
