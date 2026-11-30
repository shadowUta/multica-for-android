import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { AuthError } from '../src/auth';
import { WorkspaceChatAccess } from '../src/chatAccess';
import { ChatScreen } from '../src/PersonalScreens';
import type { WorkspaceConnection } from '../src/workspaces';

function setup(pending = false) {
  const origin = 'https://127.0.0.1:19485';
  const workspace = { id: '42202611-2700-4000-8000-000000000042', slug: 'alpha' };
  const userId = 'member';
  const sessionId = 'ad129459-5c5e-45c4-9c3a-d11296bf32c5';
  const attempt = '8dc14505-d52f-43db-b356-a7a81029fbd8';
  const stamp = '2026-11-29T12:00:00Z';
  const session = { id: sessionId, title: '展览筹备', status: 'active', updated_at: stamp, unread_count: 0,
    workspace_id: workspace.id, creator_id: userId };
  const path = '/api/chat/sessions/' + sessionId;
  const message = (i: number) => ({ id: 'm' + i, chat_session_id: sessionId,
    role: 'assistant', content: '展签 ' + i, created_at: stamp });
  let firstLatestMessage = 1;
  const request = jest.fn<WorkspaceConnection['request']>(async (route, method, _slug, body) => {
    if (route === '/api/chat/sessions') return [session];
    if (route === path) return session;
    if (route === path + '/messages' && method === 'POST') {
      expect(body).toEqual({ content: '', submission_id: attempt });
      throw new AuthError('conflict', {
        status: 409, body: { error: 'submission_id was already accepted with a different payload' },
      });
    }
    if (route.includes('before_id=m1')) return { messages: [message(0)], limit: 20, has_more: false };
    if (route.startsWith(path + '/messages/page?')) return { messages: Array.from({ length: 20 }, (_, i) => message(i + firstLatestMessage)),
      limit: 20, has_more: true, next_cursor: { id: 'm' + firstLatestMessage, created_at: stamp } };
    throw new Error(route);
  });
  process.env.EXPO_PUBLIC_AETHERA42_CHAT_ORIGIN = origin;
  process.env.EXPO_PUBLIC_AETHERA42_CHAT_WORKSPACE = workspace.id;
  let journal: string | null | undefined;
  const app = render(<ChatScreen connection={{ request, authenticateSocket: jest.fn(),
    downloadAttachment: jest.fn<WorkspaceConnection['downloadAttachment']>(),
    downloadAttachmentFile: jest.fn<WorkspaceConnection['downloadAttachmentFile']>() }}
    workspace={workspace} origin={origin} userId={userId} sessionId={sessionId} fontScale={1}
    storageFor={(scope) => ({
      read: async () => journal ?? (pending ? JSON.stringify({ scope, id: attempt }) : null),
      write: async (value) => { journal = value; },
    })}
    invalidation={0} onOpen={jest.fn()} access={new WorkspaceChatAccess()} />);
  async function press(name: string) {
    const button = app.getByRole('button', { name });
    await act(async () => fireEvent.press(button));
  }
  function latestReads() {
    return request.mock.calls.filter(([route]) => route.startsWith(path + '/messages/page?') && !route.includes('before_id=')).length;
  }
  return { app, press, request, latestReads, advanceLatestPage: () => { firstLatestMessage++; } };
}

test('returning to the latest page fetches new messages and preserves the draft across pagination', async () => {
  const { app, press, request, latestReads, advanceLatestPage } = setup();
  const input = await app.findByLabelText('聊天消息');
  expect(within(app.getByTestId('issue-detail-pane')).queryByLabelText('聊天消息')).toBeNull();
  fireEvent.changeText(input, '待补充');
  await press('更早的消息');
  await app.findByText('展签 0');
  expect(app.getByLabelText('聊天消息').props.value).toBe('待补充');
  const readsBeforeLatest = latestReads();
  advanceLatestPage();
  await press('回到最新');
  await waitFor(() => expect(app.getByText('展签 21')).toBeOnTheScreen());
  expect(latestReads()).toBe(readsBeforeLatest + 1);
  expect(app.queryByText('展签 0')).toBeNull();
  expect(app.getByLabelText('聊天消息').props.value).toBe('待补充');
  expect(request.mock.calls.some(([, method]) => method === 'POST')).toBe(false);
});

test('confirming an older send refreshes the latest data without leaving the history page', async () => {
  const { app, press, request, latestReads } = setup(true);
  await app.findByText('展签 20');
  await press('更早的消息');
  await app.findByText('展签 0');
  await app.findByRole('button', { name: '核对发送结果' });
  const readsBeforeReceipt = latestReads();

  await press('核对发送结果');
  await app.findByText('消息已发送。');

  expect(latestReads()).toBe(readsBeforeReceipt + 1);
  expect(request.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(1);
  expect(app.getByText('展签 0')).toBeOnTheScreen();
  expect(app.queryByText('展签 20')).toBeNull();
});
