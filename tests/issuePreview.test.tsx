import { afterEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import type { ComponentProps } from 'react';
import { AppState, Keyboard, Modal } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthError, makeApi, type Transport } from '../src/auth';
import { workspaceCommentSubmit } from '../src/commentDelivery';
import { IssueScreen } from '../src/IssueScreen';
import type { WorkspaceConnection } from '../src/workspaces';

const olderReplyId = '12345678-0000-4000-8000-00000000000f';
const olderReplyCreatedAt = '2026-11-26T08:00:00Z';
const laterReplyCursor = '2026-11-26T08:00:00.123457Z';
const laterReplyId = '12345678-0000-4000-8000-000000000010';
const firstReplyPage = '/api/issues/issue/comments?thread=' + olderReplyId + '&tail=20&before=' +
  encodeURIComponent('2026-11-26T08:00:01.000Z') + '&before_id=00000000-0000-0000-0000-000000000000&summary=true';
const parentPath = '/api/issues/issue/comments?thread=parent&tail=0&summary=true';

function setup(role = 'member', delivery?: 'synthetic' | 'readonly' | 'local' | 'workspace', legacy?: { content: string; parentId: string | null }, savedJournal?: string) {
  const local = delivery === 'local';
  const origin = delivery === 'workspace' ? 'https://workspace.example.test' :
    local ? 'https://127.0.0.1:19893' : 'https://127.0.0.1:19483';
  if (local) process.env.EXPO_PUBLIC_AETHERA93_LOCAL_COMMENTS = '1';
  const scopeKey = 'test-comment-journal';
  const legacyKey = '12345678-0000-4000-8000-000000000070';
  const workspace = { id: local ? '93000000-0000-4000-8000-000000000001' : delivery ? '12345678-0000-4000-8000-000000000040' : 'workspace', slug: 'fixture', name: 'Fixture' };
  let journal = savedJournal ?? (legacy ? JSON.stringify({ ...legacy, scope: scopeKey, key: legacyKey }) : 'null');
  const sendGate: { beforeResponse?: () => Promise<void> } = {};
  const writes: { content: string; parentId: string | null; key: string }[] = [];
  const issue = {
    id: local ? '93000000-0000-4000-8000-000000000002' : 'issue', identifier: 'TEST-5', title: 'Fixture issue', status: 'todo', revision: 3,
    project_id: 'project', workspace_id: workspace.id, assignee_id: null, assignee_type: null,
  };
  const handoff = {
    handoff: true, handler_type: 'agent', handler_id: 'reviewer', from_status: 'todo', to_status: 'review',
    previous_runs: [],
  };
  const service = { role, offline: false, parentDeleted: false, parentOutsidePage: false, parentText: 'Selected discussion' };
  const parentRow = () => ({
    id: 'parent', issue_id: issue.id, content: service.parentText,
    author_id: 'author', author_type: 'member', deleted_at: service.parentDeleted ? '2026-11-26T11:00:00Z' : null,
  });
  const olderReply = { ...parentRow(), id: olderReplyId, parent_id: 'parent',
    content: 'Older nested reply', created_at: olderReplyCreatedAt };
  const outcomes = {
    comment: async () => ({ agents: [{ id: 'reviewer', name: 'Review agent' }] }),
    handoff: async () => handoff,
    thread: async (anchor: string, _path?: string, _headers?: Parameters<WorkspaceConnection['request']>[4]): Promise<unknown> =>
      anchor === olderReplyId ? [parentRow(), olderReply] : [parentRow()],
  };
  const request = jest.fn<WorkspaceConnection['request']>(async (path, _method, _slug, _body, headers) => {
    if (service.offline) throw new AuthError('network');
    if (path.includes('/comments/idempotent')) throw new AuthError('missing', {
      status: 404, body: { error: 'no comment has been posted with this Idempotency-Key' },
    });
    if (path === `/api/workspaces/${workspace.id}/members`) return [
      { user_id: 'viewer', workspace_id: workspace.id, role: service.role },
      { user_id: 'author', workspace_id: workspace.id, role: 'member', name: 'Fixture author' },
    ];
    if (path === '/api/issues/' + issue.id) return { ...issue };
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs')) return [];
    if (path.includes('/comments?thread=')) return outcomes.thread(path.split('thread=')[1].split('&')[0], path, headers);
    if (path.includes('/comments?recent=10')) return [
      ...(service.parentOutsidePage ? [] : [parentRow(), olderReply]),
      { id: 'other', issue_id: issue.id, content: 'Other discussion', author_id: 'author', author_type: 'member' },
      { id: 'deleted', issue_id: issue.id, content: '', deleted_at: '2026-11-26T11:00:00Z' },
    ];
    if (path === '/api/issue-statuses') return { statuses: [{ key: 'review', name: '独立复核' }] };
    if (path.endsWith('/workflow-handoff?status=review')) return outcomes.handoff();
    if (path.endsWith('/comments/trigger-preview')) return outcomes.comment();
    if (path === '/api/issues/preview-trigger') return { total_count: 1, triggers: [{ issue_id: issue.id, agent_id: 'new-handler' }] };
    throw new Error(path);
  });
  const connection = { request, downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: jest.fn() };
  const props: ComponentProps<typeof IssueScreen> = {
    workspace, connection, userId: 'viewer', issueId: issue.id, projectId: 'project', runId: '',
    onRun: jest.fn(), invalidation: 0, dispatchStorage: { read: async () => null, write: async () => {} },
    storageKey: 'fixture', devicesFresh: true, setDispatching: jest.fn(),
    openCommentStorage: delivery ? () => ({
      origin, key: scopeKey, storage: { read: async () => journal, write: async (value: string) => { journal = value; } },
      submit: delivery === 'workspace' ? workspaceCommentSubmit(connection, workspace, issue.id) : delivery === 'synthetic' ? async (draft, key) => {
        writes.push({ ...draft, key });
        await sendGate.beforeResponse?.();
        issue.revision++;
        return { id: 'saved', issue_id: issue.id, author_id: 'viewer', author_type: 'member',
          content: draft.content, parent_id: draft.parentId, type: 'comment' };
      } : undefined,
    }) : undefined,
    onInvalidate: () => rerender(),
    devices: { agents: [{ id: 'reviewer', name: 'Review agent', runtimeId: '', callable: false }], runtimes: [] },
  };
  const view = () => <SafeAreaProvider initialMetrics={{
    frame: { x: 0, y: 0, width: 390, height: 780 }, insets: { top: 0, bottom: 0, left: 0, right: 0 },
  }}>
    <IssueScreen {...props} />
  </SafeAreaProvider>;
  const app = render(view());
  function rerender(overrides?: Partial<typeof props>) {
    Object.assign(props, { invalidation: props.invalidation + 1 }, overrides);
    app.rerender(view());
  }
  async function press(name: string) {
    const button = await app.findByRole('button', { name });
    await act(async () => { fireEvent.press(button); });
  }
  return { app, request, outcomes, handoff, issue, press, service, rerender, workspace, connection, parentRow,
    writes, sendGate, commentOpener: delivery && delivery !== 'readonly' ? '写评论' : '预览评论',
    snapshot: () => journal, journal: () => JSON.parse(journal)?.attempts ?? JSON.parse(journal), legacyKey };
}

const initialAppState = AppState.currentState;
afterEach(() => {
  delete process.env.EXPO_PUBLIC_AETHERA93_LOCAL_COMMENTS;
  delete process.env.EXPO_PUBLIC_LOCAL_TRANSITIONS;
  AppState.currentState = initialAppState;
  jest.useRealTimers();
});

function statusFixture() {
  AppState.currentState = 'active';
  process.env.EXPO_PUBLIC_LOCAL_TRANSITIONS = '1';
  const state = {
    stored: null as string | null, revision: 3, status: 'todo', version: 1, dropResponse: false,
    receipt: undefined as Record<string, unknown> | undefined,
    requests: [] as string[],
  };
  let sequence = 0;
  function open() {
    const ui = setup('member', 'local');
    const { connection, workspace, issue, request } = ui;
    const read = request.getMockImplementation()!;
    const base = `/v1/workspaces/${workspace.id}/issues/${issue.id}/transitions/`;
    let operation = '';
    let version = 0;
    const sync = () => Object.assign(issue, { status: state.status, revision: state.revision });
    sync();
    request.mockImplementation(async (...args) => {
      const [path, method, , body] = args;
      if (!path.startsWith(base)) {
        if (path === '/api/issues/' + issue.id) sync();
        return read(...args);
      }
      const action = path.slice(base.length);
      state.requests.push(method + ' ' + action);
      if (action === 'preview') {
        operation = '12345678-0000-4000-8000-' + String(++sequence).padStart(12, '0');
        version = state.version;
        expect(body).toEqual({ kind: 'transition', target: 'review' });
        return { operation, preview: { workspace: workspace.id, issue: issue.id, revision: state.revision,
          from: state.status, workflow_version: version, handler: 'reviewer', queue: ['reviewer'], draft: body } };
      }
      if (action === 'confirm/' + operation) {
        expect(JSON.parse(state.stored!)).toMatchObject({ operation, revision: state.revision, workflowVersion: version });
        if (version !== state.version) throw new AuthError('conflict', { status: 409, body: { error: 'preview_changed' } });
        state.receipt = { kind: 'transition', operation, actor: 'viewer', workspace: workspace.id, issue: issue.id,
          revision: ++state.revision, from: state.status, status: 'review', workflow_version: version, handler: 'reviewer', queue: ['reviewer'] };
        state.status = 'review';
        if (state.dropResponse) throw new AuthError('network');
        return state.receipt;
      }
      if (action === 'receipt/' + state.receipt?.operation) return state.receipt;
      throw new Error(path);
    });
    const statusDelivery = { origin: 'https://127.0.0.1:19893', connection, workspace, userId: 'viewer', issueId: issue.id,
      key: 'status-journal', storage: { read: async () => state.stored, write: async (value: string) => { state.stored = value; } } };
    ui.rerender({ statusDelivery });
    return ui;
  }
  return { state, open };
}

async function previewTransition(ui: ReturnType<typeof setup>) {
  await ui.press('更改议题状态');
  await ui.press('独立复核');
  await ui.press('查看预览');
  await ui.app.findByText('状态变更 待办 → 独立复核');
}

test('the status entry shows both versions and queue effects and requires fresh confirmation when the workflow changes', async () => {
  const fixture = statusFixture();
  const { state } = fixture;
  const ui = fixture.open();
  await previewTransition(ui);
  expect(ui.app.getByText('议题修订 3 · 工作流版本 1')).toBeVisible();
  expect(ui.app.getByText('变更后负责人 Review agent')).toBeVisible();
  expect(ui.app.getByText('预计排队运行 Review agent')).toBeVisible();
  expect(state.requests).toEqual(['POST preview']);
  state.version++;
  await ui.press('确认更改状态');
  await ui.app.findByText('议题或工作流已变化，或预览已过期。请重新查看预览。');
  expect(ui.app.queryByRole('button', { name: '确认更改状态' })).toBeNull();
  expect(state.status).toBe('todo');
  await ui.press('查看预览');
  expect(await ui.app.findByText('议题修订 3 · 工作流版本 2')).toBeVisible();
  const confirm = ui.app.getByRole('button', { name: '确认更改状态' });
  await act(async () => { fireEvent.press(confirm); fireEvent.press(confirm); });
  await ui.app.findByText('服务已确认状态变更。');
  expect(state.requests.map(path => path.split('/')[0])).toEqual(['POST preview', 'POST confirm', 'POST preview', 'POST confirm']);
  expect(JSON.parse(state.stored!)).toBeNull();
  await ui.press('关闭预览');
  expect(await ui.app.findByText('议题状态 review')).toBeVisible();
});

test('a cold status screen reconciles a lost confirm response using only the original receipt', async () => {
  const fixture = statusFixture();
  const { state } = fixture;
  state.dropResponse = true;
  let ui = fixture.open();
  await previewTransition(ui);
  await ui.press('确认更改状态');
  await ui.app.findByText('状态变更结果待核对。请按原操作查询回执。');
  const operation = JSON.parse(state.stored!).operation;
  ui.app.unmount();
  ui = fixture.open();
  await ui.press('更改议题状态');
  await ui.app.findByText('服务已确认状态变更。');
  expect(state.requests).toEqual(['POST preview', 'POST confirm/' + operation, 'GET receipt/' + operation]);
  expect(JSON.parse(state.stored!)).toBeNull();
});

test('an updated issue or revoked membership invalidates the displayed status confirmation', async () => {
  const { state, open } = statusFixture();
  const ui = open();
  await previewTransition(ui);
  state.revision++;
  await act(async () => ui.rerender());
  await ui.app.findByText('议题已更新，请重新查看预览。');
  expect(ui.app.queryByRole('button', { name: '确认更改状态' })).toBeNull();
  await ui.press('查看预览');
  await ui.app.findByText('议题修订 4 · 工作流版本 1');
  ui.service.role = 'guest';
  await act(async () => ui.rerender());
  await waitFor(() => expect(ui.app.queryByRole('button', { name: '确认更改状态' })).toBeNull());
  await ui.press('关闭预览');
  await ui.press('更改议题状态');
  expect(await ui.app.findByRole('button', { name: '刷新状态变更权限' })).toBeVisible();
  expect(ui.app.queryByRole('button', { name: '查看预览' })).toBeNull();
  expect(state.requests).toEqual(['POST preview', 'POST preview']);
});

test('a denied receipt hides stored transition details while a new membership check is outstanding', async () => {
  const { open, state } = statusFixture();
  state.dropResponse = true;
  const ui = open();
  await previewTransition(ui);
  await ui.press('确认更改状态');
  await ui.app.findByText('状态变更结果待核对。请按原操作查询回执。');
  const read = ui.request.getMockImplementation()!;
  let denied = false;
  let finishCheck: (() => void) | undefined;
  ui.request.mockImplementation(async (...args) => {
    if (args[0].includes('/transitions/receipt/')) {
      denied = true;
      throw new AuthError('forbidden');
    }
    if (denied && args[0].endsWith('/members')) await new Promise<void>(resolve => { finishCheck = resolve; });
    return read(...args);
  });
  await ui.press('核对状态变更回执');
  await ui.press('刷新状态变更权限');
  await waitFor(() => expect(finishCheck).toBeDefined());
  expect(ui.app.queryByText('变更后负责人 Review agent')).toBeNull();
  expect(ui.app.queryByText('预计排队运行 Review agent')).toBeNull();
  expect(ui.app.queryByRole('button', { name: '查看预览' })).toBeNull();
  expect(JSON.parse(state.stored!)).toMatchObject({ target: 'review' });
  ui.service.role = 'guest';
  await act(async () => finishCheck?.());
});

async function draftPreview(ui: ReturnType<typeof setup>, text: string, open = true) {
  if (open) await ui.press(ui.commentOpener);
  fireEvent.changeText(await ui.app.findByLabelText('评论内容'), text);
  await ui.press('查看预览');
  await ui.app.findByText('可能唤起的智能体');
}

test.each([
  ['formatted discussion', '## 交付记录\n\n> **关注** [验收](https://example.test/private) 与 `buildId`。\n\n- ![*图示*](diagram.png)',
    '交付记录 关注 验收 与 buildId。 图示'],
  ['overflow in quoted tables', [
    '> | A | B |', '> | --- | --- |', '> | first | second | **extra** [link][id] | `a\\|b` |',
    '> | third | fourth | another cell |',
    '', '[id]: https://example.test/path',
  ].join('\n'), 'A B first second extra link a|b third fourth another cell'],
])('reply preview reads %s as text and keeps the selected author and parent', async (_name, source, summary) => {
  const { app, press, rerender, service, request } = setup();
  service.parentText = source;
  await act(async () => rerender());
  await press('预览回复 · ' + summary);
  expect(await app.findByText('回复给 Fixture author')).toBeVisible();
  expect(app.getByText(summary)).toBeVisible();
  fireEvent.changeText(app.getByLabelText('评论内容'), 'Keep the parent');
  await press('查看预览');
  await app.findByText('Review agent');
  expect(request.mock.calls).toEqual(expect.arrayContaining([
    expect.arrayContaining(['/api/issues/issue/comments/trigger-preview', 'POST', expect.anything(),
      expect.objectContaining({ content: 'Keep the parent', parent_id: 'parent' })]),
  ]));
});

test('long discussion actions wrap together and issue actions retain their own scope', async () => {
  const { app, press, rerender, service } = setup();
  service.parentText = Array.from({ length: 20 }, (_, i) => `Discussion paragraph ${i}`).join('\n\n');
  const resources = { open: false, disabled: false, toggle: jest.fn(), onIssue: jest.fn() };
  await act(async () => rerender({ resources }));
  const replyLabel = '预览回复 · ' + service.parentText.replace(/\s+/g, ' ').slice(0, 80).trimEnd() + '…';
  const reply = await app.findByLabelText(replyLabel);
  const footer = app.getAllByTestId('reading-actions').find(row => within(row).queryByLabelText(replyLabel));
  expect(footer).toBeDefined();
  expect(footer!).toHaveStyle({ flexDirection: 'row', flexWrap: 'wrap' });
  expect(within(footer!).getAllByRole('button')).toEqual([within(footer!).getByLabelText('展开全文 · 评论'), reply]);
  fireEvent.press(within(footer!).getByLabelText('展开全文 · 评论'));
  expect(within(footer!).getByRole('button', { name: '收起 · 评论', expanded: true })).toBeVisible();
  expect(app.getByText('Discussion paragraph 19')).toBeVisible();
  fireEvent.press(within(footer!).getByLabelText('收起 · 评论'));
  expect(app.queryByText('Discussion paragraph 19')).toBeNull();
  const group = app.getByTestId('issue-actions');
  expect(group).toHaveStyle({ flexDirection: 'row', flexWrap: 'wrap' });
  expect(within(group).getAllByRole('button').map(button => button.props.accessibilityLabel))
    .toEqual(['更改议题状态', '附件与关联']);
  await press('附件与关联');
  expect(resources.toggle).toHaveBeenCalledTimes(1);
  await act(async () => rerender({ resources: { ...resources, disabled: true } }));
  expect(within(group).getByLabelText('附件与关联')).toBeDisabled();
  expect(within(group).getByLabelText('更改议题状态')).toBeEnabled();
  await act(async () => rerender({ resources: undefined }));
  expect(within(group).getAllByRole('button')).toHaveLength(1);
  await act(async () => rerender({ projectError: 'forbidden' }));
  expect(app.queryByTestId('issue-actions')).toBeNull();
  expect(app.queryByLabelText(replyLabel)).toBeNull();
});

test.each(['', 'A later draft'])('background acknowledgement reconciles the submitted draft and preserves %j', async (later) => {
  AppState.currentState = 'active';
  const ui = setup('member', 'synthetic');
  let resolveSend!: () => void;
  ui.sendGate.beforeResponse = () => new Promise<void>((resolve) => { resolveSend = resolve; });
  await draftPreview(ui, 'Original confirmed comment');
  await ui.press('确认发送');
  await waitFor(() => expect(ui.writes).toHaveLength(1));
  expect(ui.journal()[0]).toMatchObject(ui.writes[0]);

  AppState.currentState = 'background';
  if (later) act(() => ui.app.getByLabelText('评论内容').props.onChangeText(later));
  await act(async () => { resolveSend(); });
  AppState.currentState = 'active';
  await act(async () => ui.rerender());

  expect(ui.app.getByLabelText('评论内容').props.value).toBe(later);
  expect(ui.app.queryByRole('button', { name: '确认发送' })).toBeNull();
  await waitFor(() => expect(ui.journal()).toEqual(later ? [] : null));
  if (later) expect(JSON.parse(ui.snapshot()).drafts).toEqual([expect.objectContaining({ content: later, parentId: null })]);
  expect(ui.writes).toHaveLength(1);
});

test('an expired legacy record blocks its exact draft and a different draft gets fresh confirmation', async () => {
  AppState.currentState = 'active';
  const legacy = { content: 'Old unresolved comment', parentId: null };
  const ui = setup('member', 'synthetic', legacy);
  await ui.press('核对评论回执');
  await ui.app.findByText('服务没有可读回执，可能已过期。发送结果仍无法确认。');
  await draftPreview(ui, legacy.content);
  expect(ui.app.queryByRole('button', { name: '确认发送' })).toBeNull();
  await ui.app.findByText('同一正文和父评论已有待核对记录。可在讨论中查询回执。');
  await draftPreview(ui, 'Independent new comment', false);
  await ui.press('确认发送');
  await waitFor(() => expect(ui.writes).toHaveLength(1));
  expect(ui.writes[0]).toMatchObject({ content: 'Independent new comment', parentId: null });
  expect(ui.writes[0].key).not.toBe(ui.legacyKey);
  await waitFor(() => expect(ui.journal()).toEqual([{ ...legacy, scope: 'test-comment-journal', key: ui.legacyKey }]));
});

test('the bound receipt-only deployment previews a fresh draft without exposing confirmation', async () => {
  const ui = setup('member', 'readonly', { content: 'Old reply', parentId: 'parent' });
  await draftPreview(ui, 'Different body');
  await ui.app.findByText('当前服务提交时无法保证成员权限。可查询已有发送记录的回执。');
  expect(ui.app.queryByRole('button', { name: '确认发送' })).toBeNull();
  expect(ui.writes).toHaveLength(0);
  expect(ui.journal()).toMatchObject({ key: ui.legacyKey, parentId: 'parent' });
});

test.each([null, olderReplyId])('ordinary workspace sends a reviewed comment to its exact direct parent %s', async (parent) => {
  AppState.currentState = 'active';
  const ui = setup('member', 'workspace');
  const read = ui.request.getMockImplementation()!;
  ui.request.mockImplementation(async (...args) => {
    const [path, method, slug, body, , key] = args;
    if (path === '/api/issues/issue/comments' && method === 'POST') {
      expect(slug).toBe('fixture');
      expect(key).toMatch(/^[0-9a-f-]{36}$/);
      expect(body).toEqual({ content: 'Reviewed text', parent_id: parent });
      return { id: 'saved', issue_id: 'issue', workspace_id: ui.workspace.id, author_id: 'viewer',
        author_type: 'member', type: 'comment', parent_id: parent, content: 'Reviewed text' };
    }
    return read(...args);
  });
  if (parent) await ui.press('回复 · Older nested reply');
  await draftPreview(ui, 'Reviewed text', !parent);
  await ui.press('确认发送');
  await ui.app.findAllByText('已核对服务端评论。');
  expect(ui.request.mock.calls.filter(([path]) => path.endsWith('/comments'))).toHaveLength(1);
  expect(ui.journal()).toBeNull();
});

test('ordinary workspace rechecks a role downgrade before sending and retains the original draft', async () => {
  AppState.currentState = 'active';
  const ui = setup('member', 'workspace');
  await draftPreview(ui, 'Keep my draft');
  ui.service.role = 'guest';
  await ui.press('确认发送');
  await ui.app.findByText('访客可阅读获分享项目的讨论，此账号无法使用预览。');
  expect(ui.request.mock.calls.filter(([path]) => path.endsWith('/comments'))).toHaveLength(0);
  expect(JSON.parse(ui.snapshot()).drafts).toEqual([expect.objectContaining({ content: 'Keep my draft', parentId: null })]);
});

test('an edited direct parent at the same issue revision requires another review', async () => {
  AppState.currentState = 'active';
  const ui = setup('member', 'workspace');
  await ui.press('回复 · Selected discussion');
  await draftPreview(ui, 'Referring to the old wording', false);
  ui.service.parentText = 'Updated discussion text';
  await ui.press('确认发送');
  await ui.app.findByText('发送前核对未通过。议题已更新，请核对后重新预览。');
  expect(ui.request.mock.calls.filter(([path]) => path.endsWith('/comments'))).toHaveLength(0);
  expect(ui.app.getByLabelText('评论内容')).toHaveDisplayValue('Referring to the old wording');
});

test('a read-only reply keeps its exact draft and parent for explicit preview after a revision conflict', async () => {
  const { app, issue, outcomes, press, request, workspace } = setup('member', 'readonly');
  const content = 'Keep my reply to this discussion.';
  const preview = ['/api/issues/issue/comments/trigger-preview', 'POST', workspace.slug, { content, parent_id: 'parent' }];
  const original = outcomes.comment;
  outcomes.comment = jest.fn<typeof original>(original).mockImplementationOnce(async () => {
    issue.revision++;
    return original();
  });
  await press('预览回复 · Selected discussion');
  fireEvent.changeText(await app.findByLabelText('评论内容'), content);
  await press('查看预览');
  expect(await app.findByText('议题已更新，请核对后重新预览。')).toBeVisible();
  expect(app.getByLabelText('评论内容')).toHaveDisplayValue(content);
  expect(app.queryByRole('button', { name: '确认发送' })).toBeNull();
  expect(request.mock.calls.filter(([, method = 'GET']) => method !== 'GET')).toEqual([preview]);

  await press('查看预览');
  expect(await app.findByText('可能唤起的智能体')).toBeVisible();
  expect(app.getByLabelText('评论内容')).toHaveDisplayValue(content);
  expect(request.mock.calls.filter(([, method = 'GET']) => method !== 'GET')).toEqual([preview, preview]);
});

test('HTTP 426 from read-only reply preview retains the draft without attempting a comment write', async () => {
  const { app, press, request, workspace } = setup('member', 'readonly');
  const content = 'Keep the reply after the upgrade notice.';
  const path = '/api/issues/issue/comments/trigger-preview';
  const origin = 'https://fixture.example.test';
  const transport = jest.fn<Transport>().mockResolvedValue({
    status: 426, ok: false, text: async () => '{"error":"upgrade_required"}',
  });
  const api = makeApi(transport, '0.4.49');
  const fixtureRead = request.getMockImplementation()!;
  request.mockImplementation((path, method = 'GET', ...options) => method === 'GET'
    ? fixtureRead(path, method, ...options)
    : api.workspaceRequest(origin, 'fixture-session', path, method, ...options));

  await press('预览回复 · Selected discussion');
  fireEvent.changeText(await app.findByLabelText('评论内容'), content);
  await press('查看预览');
  expect(await app.findByText('服务拒绝了这个目标。请检查工作流或父评论是否仍可用。')).toBeVisible();
  expect(app.getByLabelText('评论内容')).toHaveDisplayValue(content);
  expect(app.queryByRole('button', { name: '确认发送' })).toBeNull();
  expect(request.mock.calls.filter(([, method = 'GET']) => method !== 'GET')).toEqual([
    [path, 'POST', workspace.slug, { content, parent_id: 'parent' }],
  ]);
  expect(transport.mock.calls.map(([url, options]) => [url, options.method])).toEqual([[origin + path, 'POST']]);
});

test('a workflow change at the same issue revision cannot combine a handoff with an independent trigger preview', async () => {
  const { app, request, press, outcomes, handoff, issue } = setup();
  outcomes.handoff = jest.fn<typeof outcomes.handoff>().mockResolvedValueOnce(handoff)
    .mockResolvedValue({ ...handoff, handler_id: 'new-handler' });
  await press('更改议题状态');
  await press('独立复核');
  await press('查看预览');
  await app.findByText('接手者 Review agent');
  expect(app.getByText('目标状态 独立复核')).toBeVisible();
  expect(app.getByText('当前服务未在同一工作流快照中返回运行信息，预计运行暂不可用。')).toBeVisible();
  expect(app.queryByText(/预计启动|预计不会启动|new-handler/)).toBeNull();
  await press('查看预览');
  await app.findByText('接手者 new-handler');
  expect(issue.revision).toBe(3);
  expect(app.queryByText('接手者 Review agent')).toBeNull();
  expect(app.queryByText(/预计启动|预计不会启动/)).toBeNull();
  expect(request.mock.calls.filter(([, method]) => method === 'POST' || method === 'PUT')).toHaveLength(0);
  await press('关闭预览');
  expect(app.queryByText('接手者 new-handler')).toBeNull();
});

test('cross-project movement during handoff discards the result', async () => {
  const { app, request, issue, outcomes, handoff, press } = setup();
  let release: (value: typeof handoff) => void = () => {};
  outcomes.handoff = () => new Promise((resolve) => { release = resolve; });
  await press('更改议题状态');
  await press('独立复核');
  await press('查看预览');
  issue.project_id = 'other-project';
  await act(async () => { release(handoff); });
  expect(app.queryByText('接手者 Review agent')).toBeNull();
  expect(request.mock.calls.filter(([, method]) => method === 'POST' || method === 'PUT')).toHaveLength(0);
});

test('reply preview freezes the selected parent and rechecks a disconnected preview without sending', async () => {
  const { app, request, outcomes, press } = setup();
  outcomes.comment = jest.fn<typeof outcomes.comment>()
    .mockRejectedValueOnce(new AuthError('network'))
    .mockResolvedValue({ agents: [{ id: 'reviewer', name: 'Review agent' }] });
  await press('预览回复 · Selected discussion');
  await app.findByText('回复给 Fixture author');
  fireEvent.changeText(app.getByLabelText('评论内容'), 'Fixture reply');
  await press('查看预览');
  await app.findByText('手机无法连接服务。恢复网络后可重新预览。');
  await press('查看预览');
  await app.findByText('Review agent');
  const preview = ['/api/issues/issue/comments/trigger-preview', 'POST', 'fixture', {
    content: 'Fixture reply', parent_id: 'parent',
  }];
  expect(request.mock.calls.filter(([, method]) => method === 'POST' || method === 'PUT')).toEqual([preview, preview]);
});

test('a root draft survives an outage and page rollover when the scoped thread response omits workspace_id', async () => {
  jest.useFakeTimers();
  AppState.currentState = 'active';
  const { app, request, press, service } = setup();
  await press('预览回复 · Selected discussion');
  const input = await app.findByLabelText('评论内容');
  fireEvent.changeText(input, 'Keep this scoped reply');
  const start = request.mock.calls.length;
  service.offline = true;
  await act(async () => { jest.advanceTimersByTime(60_000); });
  await app.findByText('暂时无法核对访问权限。草稿已暂存，恢复后可继续预览。');
  expect(app.queryByLabelText('评论内容')).toBeNull();
  expect(app.queryByText('回复给 Fixture author')).toBeNull();
  expect(app.queryByRole('button', { name: '查看预览' })).toBeNull();
  const outage = request.mock.calls.slice(start);
  expect(outage.some(([path]) => path === '/api/issues/issue')).toBe(true);
  expect(outage.some(([path]) => path.endsWith('/members'))).toBe(true);
  expect(outage.some(([path]) => path.includes('/comments?'))).toBe(true);
  expect(outage.every(([, method]) => method === 'GET')).toBe(true);
  service.parentOutsidePage = true;
  service.offline = false;
  await press('重新核对访问');
  expect(await app.findByLabelText('评论内容')).toHaveDisplayValue('Keep this scoped reply');
  expect(request.mock.calls.map(([path, method, slug]) => [path, method, slug])).toContainEqual([parentPath, 'GET', 'fixture']);
  await press('查看预览');
  await app.findByText('Review agent');
  expect(request.mock.calls.filter(([, method]) => method === 'POST' || method === 'PUT')).toEqual([
    ['/api/issues/issue/comments/trigger-preview', 'POST', 'fixture', { content: 'Keep this scoped reply', parent_id: 'parent' }],
  ]);
});

test('an older reply is verified through same-second thread pages without workspace_id', async () => {
  const { app, request, press, service, rerender, outcomes, parentRow } = setup();
  const thread = outcomes.thread;
  outcomes.thread = async (anchor, path, headers) => {
    if (path === firstReplyPage) {
      headers?.({ get: (key) => key === 'X-Multica-Next-Before' ? laterReplyCursor : laterReplyId });
      return [parentRow(), { ...parentRow(), id: laterReplyId, parent_id: 'parent', created_at: olderReplyCreatedAt }];
    }
    return thread(anchor);
  };
  await press('预览回复 · Older nested reply');
  fireEvent.changeText(await app.findByLabelText('评论内容'), 'Reply to the nested comment');
  service.parentOutsidePage = true;
  await act(async () => rerender());
  const lookup = '/api/issues/issue/comments?thread=' + olderReplyId + '&tail=20&before=' +
    encodeURIComponent(laterReplyCursor) + '&before_id=' + laterReplyId + '&summary=true';
  await waitFor(() => expect(request.mock.calls.some(([path, method, slug]) =>
    path === lookup && method === 'GET' && slug === 'fixture')).toBe(true));
  expect(await app.findByLabelText('评论内容')).toHaveDisplayValue('Reply to the nested comment');
  await press('查看预览');
  await app.findByText('Review agent');
  expect(request.mock.calls.filter(([, method]) => method !== 'GET')).toEqual([
    ['/api/issues/issue/comments/trigger-preview', 'POST', 'fixture', {
      content: 'Reply to the nested comment', parent_id: olderReplyId,
    }],
  ]);
});

test.each(['unclassified 404', 'wrong issue', 'wrong workspace', 'only the thread root'] as const)(
  'an inconclusive parent check (%s) pauses and retains the draft until the exact reply is verified',
  async (failure) => {
    const { app, press, service, outcomes, rerender, parentRow, request } = setup();
    const thread = outcomes.thread;
    await press('预览回复 · Older nested reply');
    fireEvent.changeText(await app.findByLabelText('评论内容'), 'Retain until verified');
    service.parentOutsidePage = true;
    outcomes.thread = async (anchor) => {
      if (failure === 'unclassified 404') throw new AuthError('missing', { status: 404, body: { error: 'not found' } });
      if (failure === 'wrong issue') return [{ ...parentRow(), id: anchor, issue_id: 'foreign' }];
      if (failure === 'wrong workspace') return [{ ...parentRow(), id: anchor, workspace_id: 'foreign' }];
      return [parentRow()];
    };
    await act(async () => rerender());
    await app.findByRole('button', { name: '重新核对访问' });
    expect(app.queryByLabelText('评论内容')).toBeNull();
    expect(app.queryByRole('button', { name: '查看预览' })).toBeNull();
    outcomes.thread = thread;
    await press('重新核对访问');
    expect(await app.findByLabelText('评论内容')).toHaveDisplayValue('Retain until verified');
    expect(request.mock.calls.every(([, method]) => method === 'GET')).toBe(true);
  },
);

test.each(['deleted row', 'confirmed 404', '403'] as const)(
  'a definitive parent check (%s) clears the draft even while the parent is off-page', async (failure) => {
    const { app, press, service, outcomes, rerender, request, parentRow } = setup();
    const thread = outcomes.thread;
    await press('预览回复 · Selected discussion');
    fireEvent.changeText(await app.findByLabelText('评论内容'), 'Clear this draft');
    service.parentOutsidePage = true;
    outcomes.thread = async () => {
      if (failure === '403') throw new AuthError('forbidden');
      if (failure === 'confirmed 404') throw new AuthError('missing', {
        status: 404, body: { error: 'thread anchor not found in this issue' },
      });
      return [{ ...parentRow(), deleted_at: '2026-11-27T11:00:00Z' }];
    };
    await act(async () => rerender());
    await app.findByRole('button', { name: '刷新预览权限' });
    expect(app.queryByLabelText('评论内容')).toBeNull();
    outcomes.thread = thread;
    await press('刷新预览权限');
    expect(await app.findByLabelText('评论内容')).toHaveDisplayValue('');
    expect(request.mock.calls.every(([, method]) => method === 'GET')).toBe(true);
  },
);

test('a late thread reply cannot restore a closed draft or change the next preview parent', async () => {
  const { app, press, service, outcomes, rerender, parentRow, request } = setup();
  let deliver: (value: unknown) => void = () => {};
  const thread = jest.fn<typeof outcomes.thread>(() => new Promise((resolve) => { deliver = resolve; }));
  await press('预览回复 · Selected discussion');
  fireEvent.changeText(await app.findByLabelText('评论内容'), 'Old draft');
  service.parentOutsidePage = true;
  await act(async () => rerender());
  expect(await app.findByLabelText('评论内容')).toHaveDisplayValue('Old draft');
  await waitFor(() => expect(app.getByRole('button', { name: '查看预览' })).toBeEnabled());
  outcomes.thread = thread;
  await press('查看预览');
  await waitFor(() => expect(thread.mock.calls[0]?.[0]).toBe('parent'));
  await press('关闭预览');
  await press('预览回复 · Other discussion');
  const input = await app.findByLabelText('评论内容');
  expect(input).toHaveDisplayValue('');
  fireEvent.changeText(input, 'New draft');
  await act(async () => deliver([parentRow()]));
  expect(app.getByLabelText('评论内容')).toHaveDisplayValue('New draft');
  await press('查看预览');
  await app.findByText('Review agent');
  expect(request.mock.calls.filter(([, method]) => method !== 'GET')).toEqual([
    ['/api/issues/issue/comments/trigger-preview', 'POST', 'fixture', { content: 'New draft', parent_id: 'other' }],
  ]);
});

test('a role downgrade clears the suspended reply before access can be restored', async () => {
  const { app, press, service, rerender, request } = setup();
  await press('预览回复 · Selected discussion');
  fireEvent.changeText(await app.findByLabelText('评论内容'), 'Revoked draft');
  service.offline = true;
  await act(async () => rerender({ projectError: 'network' }));
  await app.findByRole('button', { name: '重新核对访问' });
  service.offline = false;
  service.role = 'guest';
  await act(async () => rerender({ projectError: undefined }));
  await app.findByText('访客可阅读获分享项目的讨论，此账号无法使用预览。');
  expect(app.queryByLabelText('评论内容')).toBeNull();
  service.role = 'member';
  await act(async () => rerender());
  expect(await app.findByLabelText('评论内容')).toHaveDisplayValue('');
  expect(request.mock.calls.every(([, method]) => method === 'GET')).toBe(true);
});

test('a deleted reply parent discards its draft and leaves another parent empty', async () => {
  const { app, press, service, rerender } = setup();
  await press('预览回复 · Selected discussion');
  fireEvent.changeText(await app.findByLabelText('评论内容'), 'First parent draft');
  service.parentDeleted = true;
  await act(async () => rerender());
  await waitFor(() => expect(app.queryByRole('button', { name: '关闭预览' })).toBeNull());
  await press('预览回复 · Other discussion');
  expect(await app.findByLabelText('评论内容')).toHaveDisplayValue('');
});

test.each(['service', 'viewer', 'workspace', 'issue'] as const)('switching %s removes the previous reply draft', async (boundary) => {
  const { app, press, rerender, workspace, connection } = setup();
  await press('预览回复 · Selected discussion');
  fireEvent.changeText(await app.findByLabelText('评论内容'), 'Previous scope draft');
  const next = {
    service: { connection: { ...connection } },
    viewer: { userId: 'other-viewer' },
    workspace: { workspace: { ...workspace, id: 'other-workspace' } },
    issue: { issueId: 'other-issue' },
  }[boundary];
  await act(async () => rerender(next));
  expect(app.queryByRole('button', { name: '关闭预览' })).toBeNull();
  await act(async () => rerender({ connection, workspace, issueId: 'issue', userId: 'viewer' }));
  await press('预览回复 · Selected discussion');
  expect(await app.findByLabelText('评论内容')).toHaveDisplayValue('');
});

test('a guest sees the preview limit while shared discussion stays readable', async () => {
  const { app, request, press } = setup('guest');
  await press('预览评论');
  await app.findByText('访客可阅读获分享项目的讨论，此账号无法使用预览。');
  expect(app.queryByLabelText('评论内容')).toBeNull();
  expect(request.mock.calls.filter(([, method]) => method === 'POST' || method === 'PUT')).toHaveLength(0);
  await press('关闭预览');
  expect(app.getByText('Selected discussion')).toBeVisible();
});

test('Android back dismisses the keyboard before closing a comment preview', async () => {
  const { app, press } = setup();
  await press('预览评论');
  const input = await app.findByLabelText('评论内容');
  fireEvent(input, 'focus');
  fireEvent.changeText(input, 'Keep this draft when hiding the keyboard');
  const visible = jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false);
  const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
  try {
    fireEvent(app.UNSAFE_getByType(Modal), 'requestClose');
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(app.getByLabelText('评论内容')).toHaveDisplayValue('Keep this draft when hiding the keyboard');
    fireEvent(input, 'blur');
    fireEvent(app.UNSAFE_getByType(Modal), 'requestClose');
    expect(app.queryByLabelText('评论内容')).toBeNull();
  } finally {
    visible.mockRestore();
    dismiss.mockRestore();
  }
});

test.each([null, 'parent'])('local confirmation retains the exact draft after denial and accepts a fresh preview for %s', async (parent) => {
  AppState.currentState = 'active';
  const ui = setup('member', 'local');
  const { issue, workspace, request } = ui;
  const base = `/v1/workspaces/${workspace.id}/issues/${issue.id}`;
  const readRoute = request.getMockImplementation()!;
  let denied = true;
  const operations = ['12345678-0000-4000-8000-000000000001', '12345678-0000-4000-8000-000000000002'];
  const content = '  keep this draft  ';
  const opener = parent ? '回复 · Selected discussion' : '写评论';
  let previews = 0;
  request.mockImplementation(async (...args) => {
    const [path, method, , body] = args;
    if (path === base + '/preview') {
      expect(body).toEqual({ kind: 'comment', content, parent });
      return { operation: operations[previews++], preview: { workspace: workspace.id, issue: issue.id,
        revision: issue.revision, draft: body, queue: [] } };
    }
    if (path.startsWith(base + '/confirm/')) {
      expect(method).toBe('POST');
      expect(body).toBeUndefined();
      const operation = operations[previews - 1];
      expect(path).toBe(base + '/confirm/' + operation);
      expect(ui.journal()[0]).toMatchObject({ key: operation, content, parentId: parent });
      if (denied) throw new AuthError('forbidden', { status: 403, body: { error: 'member_required' } });
      return { id: 'stored', kind: 'comment', operation, actor: 'viewer', workspace: workspace.id, issue: issue.id,
        revision: issue.revision + 1, content, parent };
    }
    return readRoute(...args);
  });
  await ui.press(opener);
  fireEvent.changeText(await ui.app.findByLabelText('评论内容'), content);
  await ui.press('查看预览');
  await ui.press('确认发送');
  await ui.app.findByText('服务拒绝发送。当前账号没有评论权限，草稿已保留。');
  expect(ui.app.getByLabelText('评论内容').props.value).toBe(content);
  expect(ui.journal()).toMatchObject([{ key: operations[0], denied: true }]);
  ui.service.role = 'guest';
  await ui.press('关闭预览');
  await ui.press(opener);
  await ui.app.findByText('当前账号没有评论权限，草稿已保留。恢复权限后可重新预览。');
  expect(await ui.app.findByLabelText('评论内容')).toHaveDisplayValue(content);
  expect(ui.app.queryByRole('button', { name: '确认发送' })).toBeNull();
  denied = false;
  ui.service.role = 'member';
  await ui.press('重新核对权限');
  await ui.press('查看预览');
  await ui.press('确认发送');
  await waitFor(() => expect(ui.app.getByLabelText('评论内容').props.value).toBe(''));
  expect(previews).toBe(2);
  expect(ui.journal()).toBeNull();
});

test.each([
  [null, 'preview_expired'], ['parent', 'preview_expired'],
  [null, 'preview_changed'], ['parent', 'preview_changed'],
] satisfies [string | null, string][])('cold-started %s draft survives no receipt and needs a new confirmation after %s', async (parent, reason) => {
  AppState.currentState = 'active';
  const content = '  First line\n' + '原稿正文'.repeat(70) + '  ';
  const opener = parent ? '回复 · Selected discussion' : '写评论';
  const other = parent ? '写评论' : '回复 · Selected discussion';
  const oldKey = '12345678-0000-4000-8000-000000000001';
  const newKey = '12345678-0000-4000-8000-000000000002';
  let ui = setup('member', 'local');
  const base = `/v1/workspaces/${ui.workspace.id}/issues/${ui.issue.id}`;
  let previews = 0;
  let confirms = 0;
  const calls: [string, string | undefined, unknown][] = [];
  function connect() {
    const read = ui.request.getMockImplementation()!;
    ui.request.mockImplementation(async (...args) => {
      const [path, method, , body] = args;
      if (!path.startsWith(base)) return read(...args);
      calls.push([path.slice(base.length), method, body]);
      if (path === base + '/preview') {
        const operation = ++previews === 1 ? oldKey : newKey;
        return { operation, preview: { workspace: ui.workspace.id, issue: ui.issue.id,
          revision: ui.issue.revision, draft: body, queue: [] } };
      }
      if (path === base + '/receipt/' + oldKey) throw new AuthError('missing', { status: 404, body: { error: 'no_receipt' } });
      if (path === base + '/confirm/' + oldKey) {
        if (++confirms === 1) throw new AuthError('network');
        if (confirms === 2) throw new AuthError('forbidden', { status: 403, body: { error: 'member_required' } });
        throw new AuthError('conflict', { status: 409, body: { error: reason } });
      }
      if (path === base + '/confirm/' + newKey) return { operation: newKey, kind: 'comment', id: 'sent', content, parent,
        issue: ui.issue.id, workspace: ui.workspace.id, actor: 'viewer', revision: ui.issue.revision + 1 };
      throw new Error(path);
    });
  }
  connect();
  await ui.press(other);
  fireEvent.changeText(await ui.app.findByLabelText('评论内容'), 'Other editor');
  await ui.press('关闭预览');
  await ui.press(opener);
  expect(await ui.app.findByLabelText('评论内容')).toHaveDisplayValue('');
  fireEvent.changeText(ui.app.getByLabelText('评论内容'), content);
  await ui.press('查看预览');
  await ui.press('确认发送');
  await ui.app.findByText('发送结果待核对。请在讨论中查询回执。');

  const persisted = ui.snapshot();
  ui.app.unmount();
  ui = setup('member', 'local', undefined, persisted);
  connect();
  await ui.press('核对评论回执');
  await ui.press('再次确认原操作');
  expect(ui.journal()).toMatchObject([{ key: oldKey, content, parentId: parent }]);
  await ui.press(opener);
  expect(await ui.app.findByLabelText('评论内容')).toHaveDisplayValue(content);
  expect(ui.app.getByRole('button', { name: '查看预览' })).toBeDisabled();
  await ui.press('关闭预览');
  if (reason === 'preview_changed') ui.issue.revision++;
  await ui.press('再次确认原操作');
  await ui.app.findByText(reason === 'preview_changed' ? '议题已更新。可打开草稿重新预览，再确认发送。'
    : '原操作已过期。可打开草稿重新预览，再确认发送。');
  expect(ui.journal()).toEqual([]);
  await ui.press(opener);
  expect(await ui.app.findByLabelText('评论内容')).toHaveDisplayValue(content);
  await ui.press('查看预览');
  expect(calls.filter(([path]) => path.includes(newKey))).toEqual([]);
  await ui.press('确认发送');
  expect(await ui.app.findByLabelText('评论内容')).toHaveDisplayValue('');
  await ui.press('关闭预览');
  await ui.press(other);
  expect(await ui.app.findByLabelText('评论内容')).toHaveDisplayValue('Other editor');
  const preview = ['/preview', 'POST', { kind: 'comment', content, parent }];
  expect(calls).toEqual([preview, ['/confirm/' + oldKey, 'POST', undefined], ['/receipt/' + oldKey, 'GET', undefined],
    ['/confirm/' + oldKey, 'POST', undefined], ['/confirm/' + oldKey, 'POST', undefined], preview,
    ['/confirm/' + newKey, 'POST', undefined]]);
});
