import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthError } from '../src/auth';
import { WorkspaceScreen } from '../src/WorkspaceScreen';
import type { WorkspaceConnection } from '../src/workspaces';

test('a denial from a previous workspace mount hides a stale read until a fresh read is authorized', async () => {
  const origin = 'https://127.0.0.1:19485';
  const alpha = { id: '42202611-2700-4000-8000-000000000042', slug: 'alpha', name: 'Alpha' };
  const beta = { id: '42202611-2700-4000-8000-000000000043', slug: 'beta', name: 'Beta' };
  const sessionId = 'ad129459-5c5e-45c4-9c3a-d11296bf32c5';
  const userId = 'member';
  const saved = new Map<string, string>();
  const storageFor = (key: string) => ({ read: async () => saved.get(key) ?? null,
    write: async (value: string) => { saved.set(key, value); } });
  process.env.EXPO_PUBLIC_AETHERA42_CHAT_ORIGIN = origin;
  process.env.EXPO_PUBLIC_AETHERA42_CHAT_WORKSPACE = alpha.id;
  const base = `/api/chat/sessions/${sessionId}`;
  const denied = new AuthError('forbidden', { status: 403, body: { error: 'you do not have access to this agent' } });
  const updated = '2026-11-27T00:00:00Z';
  const title = 'Synthetic conversation';
  const content = 'Previously visible synthetic message';
  const chat = { id: sessionId, title, workspace_id: alpha.id, creator_id: userId,
    updated_at: updated, unread_count: 0, status: 'active' };
  const page = { limit: 20, has_more: false, messages: [{ id: 'msg-1', chat_session_id: sessionId,
    role: 'assistant', content, created_at: updated }] };
  let revoked = false;
  let holdRead = false;
  let releaseRead: ((value: unknown) => void) | undefined;
  let rejectPost: ((error: AuthError) => void) | undefined;
  const request = jest.fn<WorkspaceConnection['request']>(async (route, method, slug) => {
    if (route === '/api/workspaces') return [alpha, beta];
    if (route === '/api/runtimes' || route === '/api/agents') return [];
    if (route === '/api/chat/sessions') return slug === alpha.slug && !revoked ? [chat] : [];
    if (route === `${base}/messages` && method === 'POST') {
      return new Promise((_, reject) => { rejectPost = reject; });
    }
    if (revoked) throw denied;
    if (route === base && holdRead) {
      holdRead = false;
      return new Promise(resolve => { releaseRead = resolve; });
    }
    if (route === base) return chat;
    if (route.startsWith(`${base}/messages/page?`)) return page;
    throw new Error(route);
  });
  const connection = { request, authenticateSocket: jest.fn(), downloadAttachment: async () => new Uint8Array(),
    downloadAttachmentFile: async () => { throw Error('unexpected attachment'); } };
  const app = render(<SafeAreaProvider initialMetrics={{
    frame: { x: 0, y: 0, width: 390, height: 780 }, insets: { top: 0, bottom: 0, left: 0, right: 0 },
  }}>
    <WorkspaceScreen connection={connection} userId={userId} origin={origin} storageFor={storageFor}
      navigation={{}} onClose={jest.fn()} />
  </SafeAreaProvider>);
  async function button(name: string) {
    const element = await app.findByRole('button', { name });
    await act(async () => { fireEvent.press(element); });
  }
  async function menu(name: string) {
    await button('打开导航');
    await button(name);
  }
  async function openChat() {
    await menu('智能体聊天');
    const row = await app.findByText(title);
    await act(async () => { fireEvent.press(row); });
  }

  await app.findByText('Alpha');
  await openChat();
  await app.findByText(content);
  const input = app.getByLabelText('聊天消息');
  await waitFor(() => expect(input.props.editable).toBe(true));
  fireEvent.changeText(input, 'Synthetic post awaiting response');
  await button('发送消息');
  await waitFor(() => expect(rejectPost).toBeDefined());

  await menu('工作区管理');
  await button('切换工作区');
  await button('Beta');
  await menu('工作区管理');
  await button('切换工作区');
  await button('Alpha');
  holdRead = true;
  await openChat();
  await waitFor(() => expect(releaseRead).toBeDefined());
  revoked = true;
  await act(async () => { rejectPost?.(denied); });
  await act(async () => { releaseRead?.(chat); });

  await app.findByText('当前账号无权访问，或资源已移除。');
  expect(app.queryByText(title)).toBeNull();
  expect(app.queryByText(content)).toBeNull();
  expect(app.queryByLabelText('聊天消息')).toBeNull();
  expect(app.queryByRole('button', { name: '发送消息' })).toBeNull();

  revoked = false;
  await button('刷新消息');
  await app.findByText(title);
  await app.findByText(content);
  await app.findByLabelText('聊天消息');
});
