import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react-native';
import { Keyboard, Modal } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthError } from '../src/auth';
import { IssueScreen } from '../src/IssueScreen';
import type { WorkspaceConnection } from '../src/workspaces';

function setup(role = 'member') {
  const workspace = { id: 'workspace', slug: 'fixture', name: 'Fixture' };
  const issue = {
    id: 'issue', identifier: 'TEST-5', title: 'Fixture issue', status: 'todo', revision: 3,
    project_id: 'project', workspace_id: workspace.id, assignee_id: null, assignee_type: null,
  };
  const handoff = {
    handoff: true, handler_type: 'agent', handler_id: 'reviewer', from_status: 'todo', to_status: 'review',
    previous_runs: [],
  };
  const outcomes = {
    comment: async () => ({ agents: [{ id: 'reviewer', name: 'Review agent' }] }),
    handoff: async () => handoff,
  };
  const request = jest.fn<WorkspaceConnection['request']>(async (path) => {
    if (path === '/api/workspaces/workspace/members') return [
      { user_id: 'viewer', workspace_id: workspace.id, role },
      { user_id: 'author', workspace_id: workspace.id, role: 'member', name: 'Fixture author' },
    ];
    if (path === '/api/issues/issue') return { ...issue };
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs')) return [];
    if (path.includes('/comments?')) return [
      { id: 'parent', issue_id: issue.id, content: 'Selected discussion', author_id: 'author', author_type: 'member' },
      { id: 'deleted', issue_id: issue.id, content: '', deleted_at: '2026-11-26T11:00:00Z' },
    ];
    if (path === '/api/issue-statuses') return { statuses: [{ key: 'review', name: '独立复核' }] };
    if (path.endsWith('/workflow-handoff?status=review')) return outcomes.handoff();
    if (path.endsWith('/comments/trigger-preview')) return outcomes.comment();
    if (path === '/api/issues/preview-trigger') return { total_count: 1, triggers: [{ issue_id: issue.id, agent_id: 'reviewer' }] };
    throw new Error(path);
  });
  const app = render(<SafeAreaProvider initialMetrics={{
    frame: { x: 0, y: 0, width: 390, height: 780 }, insets: { top: 0, bottom: 0, left: 0, right: 0 },
  }}>
    <IssueScreen workspace={workspace} connection={{ request, authenticateSocket: jest.fn() }}
      userId="viewer" issueId="issue" projectId="project" runId="" onRun={jest.fn()} invalidation={0}
      dispatchStorage={{ read: async () => null, write: async () => {} }} storageKey="fixture"
      devices={{ agents: [{ id: 'reviewer', name: 'Review agent', runtimeId: '', callable: false }], runtimes: [] }}
      devicesFresh={true} setDispatching={jest.fn()} onInvalidate={jest.fn()} />
  </SafeAreaProvider>);
  async function press(name: string) {
    const button = await app.findByRole('button', { name });
    await act(async () => { fireEvent.press(button); });
  }
  return { app, request, outcomes, handoff, issue, press };
}

test('a status preview uses the service catalog and reports handoff and run without updating the issue', async () => {
  const { app, request, press } = setup();
  await press('预览状态流转');
  await press('独立复核');
  await press('查看预览');
  await app.findByText('接手者 Review agent');
  expect(app.getByText('目标状态 独立复核')).toBeVisible();
  expect(app.getByText('预计启动 Review agent 的运行。')).toBeVisible();
  expect(request.mock.calls.filter(([, method]) => method === 'POST' || method === 'PUT')).toEqual([
    ['/api/issues/preview-trigger', 'POST', 'fixture', { issue_ids: ['issue'], status: 'review' }],
  ]);
  await press('关闭预览');
  expect(app.queryByText('接手者 Review agent')).toBeNull();
});

test('cross-project movement during handoff discards the response before the run preview', async () => {
  const { app, request, issue, outcomes, handoff, press } = setup();
  let release: (value: typeof handoff) => void = () => {};
  outcomes.handoff = () => new Promise((resolve) => { release = resolve; });
  await press('预览状态流转');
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
