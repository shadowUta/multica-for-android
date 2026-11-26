import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { BackHandler } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthError } from '../src/auth';
import { IssueScreen } from '../src/IssueScreen';
import { WorkspaceScreen } from '../src/WorkspaceScreen';
import type { WorkspaceConnection } from '../src/workspaces';

const workspace = { id: 'ws', name: 'Fixture workspace', slug: 'fixture' };
const projects = ['a', 'b'].map((id) => ({
  id, workspace_id: workspace.id, title: 'Shared title', visibility: id === 'a' ? 'private' : 'public',
}));
function issue(id: string, projectId: string) {
  return {
    id, project_id: projectId, workspace_id: workspace.id, identifier: 'DEMO-' + id,
    title: projectId + ' issue', description: 'Readable body', status: 'todo', revision: 1,
    assignee_id: null, assignee_type: null,
  };
}
const storage = { read: async () => null, write: async () => {} };

test('project pages and issue filters use server scope, ignoring an earlier project response', async () => {
  let finishA: ((value: unknown) => void) | undefined;
  let revoked = false;
  let wrongProject = false;
  const request = jest.fn<WorkspaceConnection['request']>(async (path) => {
    if (path === '/api/workspaces') return [workspace];
    if (path === '/api/runtimes' || path === '/api/agents') return [];
    if (path === '/api/issue-statuses') return { statuses: [] };
    if (path.startsWith('/api/projects?')) {
      return path.endsWith('offset=0')
        ? { projects: projects.slice(0, 1), total: 2, has_more: true }
        : { projects: projects.slice(1), total: 2, has_more: false };
    }
    if (path === '/api/projects/a') return projects[0];
    if (path === '/api/projects/b') {
      if (revoked) throw new AuthError('missing');
      return projects[1];
    }
    if (path.startsWith('/api/issues?')) {
      if (path.endsWith('project_id=a')) return new Promise((resolve) => { finishA = resolve; });
      if (!path.endsWith('project_id=b')) throw new Error(path);
      return { issues: [issue('2', wrongProject ? 'a' : 'b')], total: 1 };
    }
    if (path === '/api/issues/2') return issue('2', 'b');
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs') || path.includes('/comments?')) return [];
    throw new Error(path);
  });
  const app = render(<SafeAreaProvider initialMetrics={{
    frame: { x: 0, y: 0, width: 390, height: 780 }, insets: { top: 0, bottom: 0, left: 0, right: 0 },
  }}>
    <WorkspaceScreen connection={{ request, authenticateSocket: jest.fn() }}
      userId="member" origin="https://example.test" storageFor={() => storage} onClose={jest.fn()} />
  </SafeAreaProvider>);
  async function press(name: string) {
    const button = await app.findByRole('button', { name });
    await act(async () => { fireEvent.press(button); });
  }
  await press(workspace.name);
  await press('打开导航');
  await press('项目');
  await press('Shared title · 私有项目 · a');
  await app.findByLabelText('搜索议题');
  expect(finishA).toBeDefined();
  await press('打开导航');
  await press('项目');
  await press('下一页项目');
  expect(request.mock.calls.some(([path]) => path === '/api/projects?limit=30&offset=1')).toBe(true);
  await press('Shared title · 项目 · b');
  await app.findByRole('button', { name: 'DEMO-2 · b issue · 待办' });
  await act(async () => { finishA?.({ issues: [issue('1', 'a')], total: 1 }); });
  expect(app.queryByText('a issue')).toBeNull();
  expect(app.queryByRole('button', { name: '新建议题' })).toBeNull();

  await press('状态 · 全部状态');
  await press('待办');
  fireEvent.changeText(app.getByLabelText('搜索议题'), 'b issue');
  await press('搜索');
  await press('DEMO-2 · b issue · 待办');
  await app.findByText('Readable body');
  await press('返回议题列表');
  expect(app.getByLabelText('搜索议题')).toHaveDisplayValue('b issue');
  expect(app.getByRole('button', { name: '状态 · 待办' })).toBeEnabled();
  expect(request.mock.calls.some(([path]) =>
    path === '/api/issues?limit=30&offset=0&q=b%20issue&statuses=todo&project_id=b')).toBe(true);

  wrongProject = true;
  await press('刷新');
  await app.findByText('无法读取数据，请检查服务或稍后重试。');
  expect(app.queryByText('a issue')).toBeNull();
  expect(app.queryByText('b issue')).toBeNull();
  revoked = true;
  await press('刷新项目');
  await app.findByText('当前账号无权访问，或资源已移除。');
  expect(app.queryByLabelText('搜索议题')).toBeNull();
  expect(app.getByRole('button', { name: '全部议题' })).toBeEnabled();
});

test('a guest can read and page discussions while run access is denied', async () => {
  let finishRuns: (() => void) | undefined;
  let commentsDenied = false;
  const request = jest.fn<WorkspaceConnection['request']>(async (path, _method, _slug, _body, headers) => {
    if (path === '/api/issues/1') return issue('1', 'a');
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs')) return new Promise((_, reject) => {
      finishRuns = () => reject(new AuthError('forbidden'));
    });
    if (path.includes('/comments?')) {
      if (commentsDenied) throw new AuthError('forbidden');
      if (path.includes('before_id=root')) {
        return [{ id: 'old', issue_id: '1', content: 'Older discussion' }];
      }
      headers?.({ get: (name) => name.endsWith('-Id') ? 'root' : '2026-11-26T10:00:00Z' });
      return [
        { id: 'root', issue_id: '1', content: '', deleted_at: '2026-11-26T10:00:00Z' },
        { id: 'reply', issue_id: '1', content: 'Visible reply', parent_id: 'root' },
      ];
    }
    throw new Error(path);
  });
  const app = render(<IssueScreen workspace={workspace} connection={{ request, authenticateSocket: jest.fn() }}
    userId="guest" issueId="1" projectId="a" runId="" onRun={jest.fn()} invalidation={0}
    dispatchStorage={storage} storageKey="fixture" devicesFresh={true} setDispatching={jest.fn()} onInvalidate={jest.fn()} />);
  await app.findByText('Visible reply');
  expect(app.getByText('Readable body')).toBeVisible();
  expect(app.getByText('已删除的评论')).toBeVisible();
  await act(async () => { finishRuns?.(); });
  await app.findByText('当前账号无权访问，或资源已移除。');
  expect(app.queryByText('暂无运行记录。')).toBeNull();
  expect(app.queryByRole('button', { name: '确认并派发' })).toBeNull();
  fireEvent.press(app.getByRole('button', { name: '更早的讨论' }));
  await app.findByText('Older discussion');
  expect(app.queryByText('Visible reply')).toBeNull();
  commentsDenied = true;
  fireEvent.press(app.getByRole('button', { name: '刷新讨论' }));
  await waitFor(() => expect(app.getAllByText('当前账号无权访问，或资源已移除。')).toHaveLength(2));
  expect(app.queryByText('Older discussion')).toBeNull();
  expect(app.queryByText('暂无评论。')).toBeNull();
  expect(request.mock.calls.filter(([, method]) => method === 'PUT' || method === 'POST')).toHaveLength(0);
});

test.each([false, true])('a move suppresses fresh discussion and run data with run detail open=%s', async (runOpen) => {
  let moved = false;
  let releaseIssue: ((value: ReturnType<typeof issue>) => void) | undefined;
  const runId = 'original-run';
  const request = jest.fn<WorkspaceConnection['request']>(async (path) => {
    if (path === '/api/issues/1') {
      if (moved) return new Promise((resolve) => { releaseIssue = resolve; });
      return issue('1', 'a');
    }
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs')) return [{
      id: moved && !runOpen ? 'moved-run' : runId, issue_id: '1', workspace_id: workspace.id, status: 'completed',
    }];
    if (path.includes('/comments?')) return [{ id: 'root', issue_id: '1', content: moved ? 'B comment' : 'A comment' }];
    if (path.endsWith('/messages')) return [{
      seq: 1, task_id: runId, issue_id: '1', type: 'text', content: moved ? 'B output' : 'A output',
    }];
    throw new Error(path);
  });
  const props = {
    workspace, connection: { request, authenticateSocket: jest.fn() }, userId: 'member', issueId: '1',
    projectId: 'a', runId: runOpen ? runId : '', onRun: jest.fn(), dispatchStorage: storage, storageKey: 'fixture',
    devicesFresh: true, setDispatching: jest.fn(), onInvalidate: jest.fn(),
  };
  const app = render(<IssueScreen {...props} invalidation={0} />);
  await app.findByText(runOpen ? 'A output' : 'A comment');
  const oldRun = runOpen ? undefined : await app.findByRole('button', { name: '成功 · original-run' });
  await app.findByRole('button', { name: '刷新' });
  request.mockClear();
  moved = true;
  await act(async () => {
    app.rerender(<IssueScreen {...props} invalidation={1} />);
    if (oldRun) fireEvent.press(oldRun);
  });
  await waitFor(() => {
    expect(releaseIssue).toBeDefined();
    expect(request.mock.calls.some(([path]) => path.endsWith('/task-runs'))).toBe(true);
    expect(request.mock.calls.some(([path]) => runOpen ? path.endsWith('/messages') : path.includes('/comments?')))
      .toBe(true);
  });
  expect(app.queryByText(runOpen ? 'B output' : 'B comment')).toBeNull();
  expect(app.queryByRole('button', { name: '成功 · moved-run' })).toBeNull();
  expect(props.onRun).not.toHaveBeenCalled();
  await act(async () => {
    const first = releaseIssue;
    releaseIssue = undefined;
    first?.(issue('1', 'b'));
  });
  await app.findByText('当前账号无权访问，或资源已移除。');
  expect(app.queryByText(runOpen ? 'A output' : 'A comment')).toBeNull();
  expect(app.queryByText(runOpen ? 'B output' : 'B comment')).toBeNull();
  expect(app.queryByText('Readable body')).toBeNull();
  expect(app.queryByRole('button', { name: '成功 · original-run' })).toBeNull();
  expect(props.onRun).not.toHaveBeenCalled();
  expect(request.mock.calls.every(([, method]) => method === 'GET')).toBe(true);
  if (releaseIssue) await act(async () => { releaseIssue?.(issue('1', 'b')); });
});

test('Android back restores the project directory page and switching workspaces resets it', async () => {
  const second = { id: 'ws-2', name: 'Second workspace', slug: 'second' };
  const request = jest.fn<WorkspaceConnection['request']>(async (path, _method, slug) => {
    if (path === '/api/workspaces') return [workspace, second];
    if (path === '/api/runtimes' || path === '/api/agents') return [];
    if (path === '/api/issue-statuses') return { statuses: [] };
    if (path.startsWith('/api/issues?')) return { issues: [], total: 0 };
    if (path === '/api/projects/b') return projects[1];
    if (path === '/api/projects?limit=30&offset=0' && slug === second.slug) {
      return { projects: [{ ...projects[0], id: 'other', workspace_id: second.id }], total: 1, has_more: false };
    }
    if (path === '/api/projects?limit=30&offset=0') return { projects: [projects[0]], total: 2, has_more: true };
    if (path === '/api/projects?limit=30&offset=1') return { projects: [projects[1]], total: 2, has_more: false };
    throw new Error(path);
  });
  const back = jest.spyOn(BackHandler, 'addEventListener');
  try {
    const app = render(<SafeAreaProvider initialMetrics={{
      frame: { x: 0, y: 0, width: 390, height: 780 }, insets: { top: 0, bottom: 0, left: 0, right: 0 },
    }}>
      <WorkspaceScreen connection={{ request, authenticateSocket: jest.fn() }}
        userId="member" origin="https://example.test" storageFor={() => storage} onClose={jest.fn()} />
    </SafeAreaProvider>);
    async function press(name: string) {
      const button = await app.findByRole('button', { name });
      await act(async () => { fireEvent.press(button); });
    }
    await press(workspace.name);
    await press('打开导航');
    await press('项目');
    await press('下一页项目');
    await press('Shared title · 项目 · b');
    await app.findByLabelText('搜索议题');
    request.mockClear();
    const listener = back.mock.calls.at(-1)?.[1];
    const event = {} as Parameters<NonNullable<typeof listener>>[0];
    await act(async () => { expect(listener?.(event)).toBe(true); });
    await app.findByRole('button', { name: 'Shared title · 项目 · b' });
    expect(request.mock.calls.filter(([path]) => path.startsWith('/api/projects?')).map(([path]) => path))
      .toEqual(['/api/projects?limit=30&offset=1']);
    await press('打开导航');
    await press('切换工作区');
    await press(second.name);
    await press('打开导航');
    await press('项目');
    await app.findByRole('button', { name: 'Shared title · 私有项目 · other' });
    await press('打开导航');
    await press('切换工作区');
    await press(workspace.name);
    await press('打开导航');
    await press('项目');
    await app.findByRole('button', { name: 'Shared title · 私有项目 · a' });
    expect(app.queryByRole('button', { name: 'Shared title · 项目 · b' })).toBeNull();
  } finally {
    back.mockRestore();
  }
});
