import { expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { AuthError } from '../src/auth';
import { NewChat } from '../src/NewChat';
import type { WorkspaceConnection } from '../src/workspaces';

const workspace = { id: 'a0000000-1111-2222-3333-444444444444', slug: 'ordinary' };
const agentId = 'b0000000-1111-2222-3333-444444444444';
const sessionId = 'c0000000-1111-2222-3333-444444444444';

function setup(drop: boolean) {
  let saved: string | null = null;
  const onCreated = jest.fn();
  const refresh = jest.fn(async () => ({ data: [] }));
  const request = jest.fn<WorkspaceConnection['request']>(async (url, method, slug, body) => {
    expect(slug).toBe(workspace.slug);
    if (url.endsWith('/members')) return [{ workspace_id: workspace.id, user_id: 'alice', role: 'member' }];
    if (url === '/api/agents') return [
      { id: agentId, name: '小夏', workspace_id: workspace.id, owner_id: 'alice' },
      { id: 'hidden', name: '私有', workspace_id: workspace.id, owner_id: 'bob', permission_mode: 'private' },
    ];
    expect([url, method, body]).toEqual(['/api/chat/sessions', 'POST', { agent_id: agentId }]);
    expect(JSON.parse(saved!)).toEqual({ agentId });
    if (drop) throw new AuthError('network');
    return { id: sessionId, agent_id: agentId, workspace_id: workspace.id, creator_id: 'alice',
      updated_at: '2026-12-01T00:00:00Z', unread_count: 0, status: 'active' };
  });
  const storage = { read: async () => saved, write: async (value: string) => { saved = value; } };
  const unused = async (): Promise<never> => { throw new Error('Unexpected attachment access'); };
  const connection: WorkspaceConnection = { request, downloadAttachment: unused, downloadAttachmentFile: unused, authenticateSocket() {} };
  const element = <NewChat connection={connection} workspace={workspace} userId="alice"
    storage={storage} onCreated={onCreated} refresh={refresh} disabled={false} />;
  return { app: render(element), element, onCreated, request, refresh };
}

test('opens the newly created agent conversation in an ordinary workspace', async () => {
  const { app, onCreated, request } = setup(false);
  await waitFor(() => expect(app.getByRole('button', { name: '新建会话' })).toBeEnabled());
  fireEvent.press(app.getByRole('button', { name: '新建会话' }));
  fireEvent.press(await app.findByRole('button', { name: '与小夏聊天' }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sessionId));
  expect(app.queryByRole('button', { name: '与私有聊天' })).toBeNull();
  expect(request.mock.calls.filter(args => args[1] === 'POST')).toHaveLength(1);
});

test('an uncertain create survives reopening and checks the directory without repeating the write', async () => {
  const { app, element, request, refresh } = setup(true);
  await waitFor(() => expect(app.getByRole('button', { name: '新建会话' })).toBeEnabled());
  fireEvent.press(app.getByRole('button', { name: '新建会话' }));
  fireEvent.press(await app.findByRole('button', { name: '与小夏聊天' }));
  await app.findByRole('button', { name: '刷新并核对会话' });
  app.unmount();
  const reopened = render(element);
  fireEvent.press(await reopened.findByRole('button', { name: '刷新并核对会话' }));
  fireEvent.press(await reopened.findByRole('button', { name: '已核对，结束本次创建记录' }));
  await reopened.findByRole('button', { name: '新建会话' });
  expect(refresh).toHaveBeenCalled();
  expect(request.mock.calls.filter(args => args[1] === 'POST')).toHaveLength(1);
});
