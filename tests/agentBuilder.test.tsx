import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { AgentSettingsScreen } from '../src/AgentSettingsScreen';
import { AuthError } from '../src/auth';
import { emptyBuilderDraft, type BuilderDraft } from '../src/agentBuilderProtocol';
import type { WorkspaceConnection } from '../src/workspaces';

const original = AppState.currentState;
beforeEach(() => { AppState.currentState = 'active'; });
afterEach(() => { AppState.currentState = original; });

const workspace = { id: '11111111-1111-4111-8111-111111111111', slug: 'qa', name: '团队' };
const room = '22222222-2222-4222-8222-222222222222';
const task = '33333333-3333-4333-8333-333333333333';
const message = '44444444-4444-4444-8444-444444444444';
const chat = '/api/chat/sessions/' + room;
const studio = '/api/agent-builder/sessions';
type Wire = Record<string, unknown>;
function fixture() {
  const memory = new Map<string, string>();
  const turns: Wire[] = [];
  const requests: { path: string; method: string; body?: Wire }[] = [];
  const state = {
    archived: false, lost: false, role: 'member', runtime: 'rt', online: true,
    draft: null as BuilderDraft | null, agent: null as Wire | null,
  };
  const rt = { id: 'rt', workspace_id: workspace.id, name: '本机', status: 'online',
    provider: 'codex', visibility: 'private', owner_id: 'alice', runtime_mode: 'local' };
  const connection = { request: async (path: string, method: string, slug: string, body?: Wire) => {
    expect(slug).toBe(workspace.slug);
    requests.push({ path, method, body });
    if (path.endsWith('/members')) return [
      { workspace_id: workspace.id, user_id: 'alice', name: 'Alice', role: state.role },
      { workspace_id: workspace.id, user_id: 'bob', name: 'Bob', role: 'member' },
    ];
    if (path === '/api/runtimes') return [
      { ...rt, status: state.online ? 'online' : 'offline' },
      { ...rt, id: 'other', name: '备用' }, { ...rt, id: 'private', owner_id: 'bob' },
      { ...rt, id: 'offline', name: '离线', status: 'offline' },
      { ...rt, id: 'cloud', name: '云端', runtime_mode: 'cloud' },
    ];
    if (path.endsWith('/models')) return { runtime_id: path.split('/')[3], id: 'job', status: 'completed', supported: true, models: [] };
    if (path === '/api/skills') return [{ workspace_id: workspace.id, id: 'writer', name: '排版', description: '排版说明' }];
    if (path === studio && method === 'POST') {
      state.runtime = String(body?.runtime_id);
      return { session_id: room, builder_agent_id: 'carrier', runtime_id: state.runtime };
    }
    if (path === studio) return { sessions: state.draft && !state.archived ?
      [{ session_id: room, title: '创建助手', runtime_id: state.runtime, draft: state.draft }] : [] };
    if (path === studio + '/' + room + '/draft') {
      state.draft = body?.draft as BuilderDraft;
      return {};
    }
    if (path === studio + '/' + room + '/runtime') {
      state.runtime = String(body?.runtime_id);
      return { runtime_id: state.runtime };
    }
    if (path === chat) return { id: room, workspace_id: workspace.id, creator_id: 'alice',
      status: 'active', updated_at: 'now', unread_count: 0, title: '创建助手' };
    if (path === chat + '/pending-task') return {};
    if (path === chat + '/messages' && method === 'GET') return turns;
    if (path === chat + '/messages' && method === 'POST') {
      if (!body?.content) throw new AuthError('conflict', {
        status: 409, body: { error: 'submission_id was already accepted with a different payload' },
      });
      turns.push({ chat_session_id: room, id: message, role: 'user', content: body.content });
      const proposal = { name: '周报助手', description: '生成周报', instructions: '列出本周进展',
        skill_ids: ['writer', 'unknown'], permission_scope: 'members', member_ids: ['bob', 'unknown'],
        conversation_starters: [{ label: '开始', prompt: '汇总本周进展' }] };
      turns.push({ chat_session_id: room, id: 'reply', role: 'assistant',
        content: '这是一份建议。<agent_draft>' + JSON.stringify(proposal) + '</agent_draft>' });
      if (state.lost) throw new AuthError('network');
      return { task_id: task, message_id: message, supports_queue: true, queued: false };
    }
    if (path === chat + '/archive') {
      expect(body).toEqual({ archived: true });
      state.archived = true;
      return {};
    }
    if (path === '/api/agents' && method === 'POST') {
      state.agent = { ...body, workspace_id: workspace.id, id: 'created-agent', owner_id: 'alice',
        updated_at: 'now', visibility: 'workspace', avatar_url: 'emoji:🌞', skills: [{ id: 'writer' }] };
      return state.agent;
    }
    if (path === '/api/agents') return state.agent ? [state.agent] : [];
    if (path === '/api/agents/created-agent') return state.agent;
    throw new Error(method + ' ' + path);
  } } as WorkspaceConnection;
  const props = { scope: { workspace, connection, userId: 'alice' }, origin: 'https://local.invalid',
    storageFor: (key: string) => ({
      read: async () => memory.get(key) ?? null,
      write: async (entry: string) => { memory.set(key, entry); },
    }), invalidation: 0, refreshCatalog: jest.fn(async () => ({ data: { agents: [], runtimes: [] } })),
    onCreated: jest.fn<(id: string) => void>() };
  const start = async () => {
    const app = render(<AgentSettingsScreen {...props} />);
    await waitFor(() => expect(app.getByRole('button', { name: '使用 AI 创建助手' })).toBeEnabled());
    fireEvent.changeText(app.getByLabelText('智能体名称'), '初稿');
    fireEvent.press(app.getByRole('button', { name: '使用 AI 创建助手' }));
    fireEvent.press(await app.findByRole('button', { name: '本机 · codex' }));
    expect(app.queryByRole('button', { name: '云端 · codex' })).toBeNull();
    expect(app.queryByRole('button', { name: '离线 · codex' })).toBeNull();
    fireEvent.press(app.getByRole('button', { name: '开始创建会话' }));
    await waitFor(() => expect(app.getByLabelText('描述智能体的用途或修改要求')).toBeEnabled());
    expect(state.draft?.name).toBe('初稿');
    return app;
  };
  return { start, state, requests, props };
}

test('carries the manual draft into a real builder transcript, resumes it and creates only the reviewed configuration', async () => {
  const f = fixture();
  const app = await f.start();
  fireEvent.changeText(app.getByLabelText('描述智能体的用途或修改要求'), '每周五汇总进展');
  fireEvent.press(app.getByRole('button', { name: '发送给创建助手' }));
  const apply = await app.findByRole('button', { name: '查看并采用助手提案' });
  await waitFor(() => expect(apply).toBeEnabled());
  expect(f.state.agent).toBeNull();
  const request = f.requests.find(r => r.path === chat + '/messages' && r.method === 'POST')!;
  expect(String(request.body?.content)).toContain('MULTICA_AGENT_BUILDER_INPUT\n');
  expect(String(request.body?.content)).toContain('每周五汇总进展');
  fireEvent.press(apply);
  expect(app.getByText('调用权限 · 指定成员')).toBeTruthy();
  expect(app.getByText('Bob')).toBeTruthy();
  expect(app.queryByText(/unknown/)).toBeNull();
  fireEvent.changeText(app.getByLabelText('工作指令'), '只列已完成事项。');
  fireEvent.press(app.getByRole('button', { name: '保存会话草稿' }));
  await app.findByText('会话配置已保存。');
  fireEvent.press(app.getByRole('button', { name: '返回创建会话列表' }));
  fireEvent.press(await app.findByRole('button', { name: '继续 · 周报助手' }));
  const review = await app.findByRole('button', { name: '审阅并创建智能体' });
  await waitFor(() => expect(review).toBeEnabled());
  fireEvent.press(review);
  expect(app.getByText('只列已完成事项。')).toBeTruthy();
  expect(f.state.agent).toBeNull();
  const confirm = app.getByRole('button', { name: '确认创建智能体' });
  fireEvent.press(confirm);
  fireEvent.press(confirm);
  await waitFor(() => expect(f.props.onCreated).toHaveBeenCalledWith('created-agent'));
  expect(f.state.archived).toBe(true);
  expect(f.requests.filter(r => r.path === '/api/agents' && r.method === 'POST')).toHaveLength(1);
  expect(f.state.agent).toMatchObject({ template: 'agent_builder', name: '周报助手', instructions: '只列已完成事项。',
    invocation_targets: [{ target_type: 'member', target_id: 'bob' }], skill_ids: ['writer'],
    conversation_starters: [{ label: '开始', prompt: '汇总本周进展' }] });
});

test('a lost reply can be reconciled after remount without issuing another generation', async () => {
  const f = fixture();
  f.state.lost = true;
  const app = await f.start();
  fireEvent.changeText(app.getByLabelText('描述智能体的用途或修改要求'), '只发送一次');
  fireEvent.press(app.getByRole('button', { name: '发送给创建助手' }));
  await app.findByRole('button', { name: '核对发送结果' });
  app.unmount();
  const reopened = render(<AgentSettingsScreen {...f.props} />);
  await waitFor(() => expect(reopened.getByRole('button', { name: '使用 AI 创建助手' })).toBeEnabled());
  fireEvent.press(reopened.getByRole('button', { name: '使用 AI 创建助手' }));
  fireEvent.press(await reopened.findByRole('button', { name: '继续 · 初稿' }));
  const reconcile = await reopened.findByRole('button', { name: '核对发送结果' });
  await waitFor(() => expect(reconcile).toBeEnabled());
  fireEvent.press(reconcile);
  await reopened.findByText('已核对发送回执。');
  const sends = f.requests.filter(r => r.path === chat + '/messages' && r.method === 'POST');
  expect(sends.map(r => !!r.body?.content)).toEqual([true, false]);
  expect(sends[0].body?.submission_id).toEqual(sends[1].body?.submission_id);
  expect(f.state.agent).toBeNull();
  f.state.role = 'guest';
  reopened.rerender(<AgentSettingsScreen {...f.props} invalidation={1} />);
  await reopened.findByText('当前工作区角色没有创建智能体的权限。');
  expect(reopened.queryByText('这是一份建议。')).toBeNull();
});

test('checks a live runtime and remote draft before sending and can rebind an offline device', async () => {
  const f = fixture();
  const app = await f.start();
  fireEvent.changeText(app.getByLabelText('描述智能体的用途或修改要求'), '沿用最新草稿');
  f.state.draft = { ...emptyBuilderDraft, instructions: '另一台设备刚更新。' };
  fireEvent.press(app.getByRole('button', { name: '发送给创建助手' }));
  await app.findByText('内容已经更新。请核对最新内容后再提交。');
  expect(f.requests.filter(r => r.method === 'POST' && r.path.endsWith('/messages'))).toHaveLength(0);
  f.state.online = false;
  app.rerender(<AgentSettingsScreen {...f.props} invalidation={1} />);
  await app.findByText('运行设备 · 当前设备离线或不可用');
  expect(app.getByRole('button', { name: '发送给创建助手' })).toBeDisabled();
  fireEvent.press(app.getByRole('button', { name: '更换运行设备' }));
  fireEvent.press(app.getByRole('button', { name: '备用 · codex' }));
  await app.findByText('已切换运行设备。');
  expect(f.state.runtime).toBe('other');
  expect(f.state.draft.instructions).toBe('另一台设备刚更新。');
});
