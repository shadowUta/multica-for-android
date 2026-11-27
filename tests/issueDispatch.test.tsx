import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { IssueScreen } from '../src/IssueScreen';
import type { WorkspaceConnection } from '../src/workspaces';

test('confirmation stays actionable during a background detail read and does its own preflight', async () => {
  const workspace = { id: 'ws-1', slug: 'test-space', name: 'Test Space' };
  const issue = {
    id: 'issue-1', workspace_id: workspace.id, identifier: 'TEST-1', title: 'Fixture',
    status: 'todo', revision: 8, assignee_id: null, assignee_type: null,
  };
  const devices = {
    runtimes: [{ id: 'runtime-1', name: 'Desktop', selectable: true, status: 'online', lastSeen: '', device: '' }],
    agents: [{ id: 'agent-1', name: 'Runner', callable: true, runtimeId: 'runtime-1' }],
  };
  let finishRefresh: ((value: typeof issue) => void) | undefined;
  let issueReads = 0;
  const request = jest.fn<WorkspaceConnection['request']>(async (path, method) => {
    if (path === '/api/issues/issue-1' && method === 'GET') {
      issueReads++;
      if (issueReads === 2) return new Promise<typeof issue>((resolve) => { finishRefresh = resolve; });
      return issue;
    }
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs')) return [];
    // Reject the live preflight so there can be no assignment write.
    if (path === '/api/issues/preview-trigger') return { total_count: 0, triggers: [] };
    throw new Error('Unexpected request: ' + path);
  });
  const connection: WorkspaceConnection = { request, downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: jest.fn() };
  const props = {
    workspace, connection, userId: 'member-1', issueId: issue.id, runId: '', onRun: jest.fn(),
    dispatchStorage: { read: async () => null, write: jest.fn(async () => {}) },
    storageKey: 'test-dispatch', devices, devicesFresh: true, setDispatching: jest.fn(), onInvalidate: jest.fn(),
  };
  const currentState = AppState.currentState;
  AppState.currentState = 'active';
  const app = render(<IssueScreen {...props} invalidation={0} />);
  try {
    fireEvent.press(await app.findByRole('button', { name: 'Desktop · 在线' }));
    fireEvent.press(app.getByRole('button', { name: 'Runner' }));
    app.rerender(<IssueScreen {...props} invalidation={1} />);
    expect(finishRefresh).toBeDefined();
    expect(app.getByRole('button', { name: '正在刷新…' })).toBeDisabled();
    const confirm = app.getByRole('button', { name: '确认并派发' });
    expect(confirm).toBeEnabled();
    expect(request.mock.calls.filter(([, method]) => method === 'POST' || method === 'PUT')).toHaveLength(0);
    fireEvent.press(confirm);
    await app.findByText('服务端未确认会启动运行。请检查议题状态、阻塞项与调用权限。');
    expect(props.setDispatching.mock.calls).toEqual([[true]]);
    expect(request.mock.calls.filter(([, method]) => method === 'POST' || method === 'PUT')).toEqual([
      ['/api/issues/preview-trigger', 'POST', workspace.slug, {
        issue_ids: [issue.id], assignee_type: 'agent', assignee_id: 'agent-1',
      }],
    ]);
    await act(async () => { finishRefresh?.(issue); });
    expect(props.setDispatching.mock.calls).toEqual([[true], [false]]);
  } finally {
    await act(async () => { finishRefresh?.(issue); });
    app.unmount();
    AppState.currentState = currentState;
  }
});
