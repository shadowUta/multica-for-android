import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { WorkspaceChatAccess } from '../src/chatAccess';
import { ChatScreen } from '../src/PersonalScreens';
import type { WorkspaceConnection } from '../src/workspaces';

test('paging history keeps the composer and draft outside the transcript and returns to the authorized latest page', async () => {
  const origin = 'https://127.0.0.1:19485';
  const workspace = { id: '42202611-2700-4000-8000-000000000042', slug: 'alpha' };
  const userId = 'member';
  const sessionId = 'ad129459-5c5e-45c4-9c3a-d11296bf32c5';
  const stamp = '2026-11-29T12:00:00Z';
  const session = { id: sessionId, title: '展览筹备', status: 'active', updated_at: stamp, unread_count: 0,
    workspace_id: workspace.id, creator_id: userId };
  const path = '/api/chat/sessions/' + sessionId;
  const message = (i: number) => ({ id: 'm' + i, chat_session_id: sessionId,
    role: 'assistant', content: '展签 ' + i, created_at: stamp });
  const request = jest.fn<WorkspaceConnection['request']>(async (route) => {
    if (route === '/api/chat/sessions') return [session];
    if (route === path) return session;
    if (route.includes('before_id=m1')) return { messages: [message(0)], limit: 20, has_more: false };
    if (route.startsWith(path + '/messages/page?')) return { messages: Array.from({ length: 20 }, (_, i) => message(i + 1)),
      limit: 20, has_more: true, next_cursor: { id: 'm1', created_at: stamp } };
    throw new Error(route);
  });
  process.env.EXPO_PUBLIC_AETHERA42_CHAT_ORIGIN = origin;
  process.env.EXPO_PUBLIC_AETHERA42_CHAT_WORKSPACE = workspace.id;
  const app = render(<ChatScreen connection={{ request, authenticateSocket: jest.fn(),
    downloadAttachment: jest.fn<WorkspaceConnection['downloadAttachment']>(),
    downloadAttachmentFile: jest.fn<WorkspaceConnection['downloadAttachmentFile']>() }}
    workspace={workspace} origin={origin} userId={userId} sessionId={sessionId} fontScale={1}
    storageFor={() => ({ read: async () => null, write: async () => {} })}
    invalidation={0} onOpen={jest.fn()} access={new WorkspaceChatAccess()} />);
  const input = await app.findByLabelText('聊天消息');
  expect(within(app.getByTestId('issue-detail-pane')).queryByLabelText('聊天消息')).toBeNull();
  fireEvent.changeText(input, '待补充');
  async function press(name: string) {
    const button = app.getByRole('button', { name });
    await act(async () => fireEvent.press(button));
  }
  await press('更早的消息');
  await app.findByText('展签 0');
  expect(app.getByLabelText('聊天消息').props.value).toBe('待补充');
  await press('回到最新');
  await waitFor(() => expect(app.getByText('展签 20')).toBeOnTheScreen());
  expect(app.queryByText('展签 0')).toBeNull();
  expect(app.getByLabelText('聊天消息').props.value).toBe('待补充');
  expect(request.mock.calls.some(([, method]) => method === 'POST')).toBe(false);
});

