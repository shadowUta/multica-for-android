import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthError } from '../src/auth';
import { IssueDeletionAction } from '../src/IssueDeletionAction';
import { readIssue } from '../src/issues';
import { WorkspaceScreen, type WorkspaceNavigation } from '../src/WorkspaceScreen';
import type { WorkspaceConnection } from '../src/workspaces';

test('lost receipts expose read-only verification and never send a second DELETE', async () => {
  const previous = AppState.currentState;
  AppState.currentState = 'active';
  const workspace = { id: 'w', slug: 'scope', name: 'Workspace' };
  const row = { id: 'issue', workspace_id: 'w', title: 'Temporary', identifier: 'W-2', revision: 1, status: 'todo' };
  const issue = readIssue(row, workspace);
  const onClosed = jest.fn();
  let deletes = 0;
  let readFailure: 'network' | 'missing' = 'network';
  const request: WorkspaceConnection['request'] = async (path, method) => {
    if (path.endsWith('/members')) return [{ workspace_id: 'w', user_id: 'user', role: 'owner' }];
    if (method === 'DELETE') { deletes++; throw new AuthError('network'); }
    if (deletes) throw new AuthError(readFailure);
    return row;
  };
  const app = render(<IssueDeletionAction connection={{ request } as WorkspaceConnection} workspace={workspace}
    userId="user" issueId={issue.id} issue={issue} invalidation={0} disabled={false} onBusy={() => {}}
    onChanged={() => {}} onClosed={onClosed} />);
  async function press(name: string) {
    const target = await app.findByRole('button', { name });
    await act(async () => { fireEvent.press(target); });
  }
  try {
    await press('删除议题');
    await press('确认永久删除');
    expect(await app.findByText('未收到删除回执，暂时无法核对。')).toBeVisible();
    expect(app.queryByRole('button', { name: '删除议题' })).toBeNull();
    await press('核对删除结果');
    expect(onClosed).not.toHaveBeenCalled();
    readFailure = 'missing';
    await press('核对删除结果');
    expect(onClosed).toHaveBeenCalledWith(issue.id, 'unavailable');
    expect(deletes).toBe(1);
  } finally {
    app.unmount();
    AppState.currentState = previous;
  }
});

test('permanent deletion requires a fresh explicit confirmation and returns from the detail to the refreshed list', async () => {
  const previous = AppState.currentState;
  AppState.currentState = 'active';
  const workspace = { id: 'w', name: 'Issue desk', slug: 'desk' };
  const issue = { id: 'own', workspace_id: 'w', creator_type: 'member', creator_id: 'author',
    identifier: 'DESK-1', title: 'Retired task', revision: 1, status: 'todo', assignee_id: null, assignee_type: null };
  const other = { ...issue, id: 'keep', title: 'Current task', identifier: 'DESK-2', creator_id: 'colleague' };
  let deleted = false;
  let deleteCount = 0;
  let listsSinceDelete = 0;
  const storage = { read: async () => null, write: async () => {} };
  const request: WorkspaceConnection['request'] = async (path, method, slug) => {
    if (path === '/api/workspaces') return [workspace];
    expect(slug).toBe(workspace.slug);
    if (path === '/api/workspaces/w/members') return [{ workspace_id: 'w', role: 'member', user_id: 'author' }];
    if (path === '/api/issue-statuses') return { statuses: [{ key: 'todo', name: '待办' }] };
    if (path.startsWith('/api/issues?')) {
      if (deleted) listsSinceDelete++;
      const issues = deleted ? [other] : [issue, other];
      return { issues, total: issues.length };
    }
    if (path === '/api/issues/own') {
      if (deleted) throw new AuthError('missing');
      if (method === 'DELETE') { deleted = true; deleteCount++; return null; }
      return { ...issue };
    }
    if (path.endsWith('/active-task')) return { tasks: [] };
    return [];
  };
  const navigation: WorkspaceNavigation = {};
  const app = render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 780 },
    insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
    <WorkspaceScreen connection={{ request, authenticateSocket: jest.fn(), downloadAttachment: async () => new Uint8Array(),
      downloadAttachmentFile: async () => { throw Error(); } }} origin="https://test.example" userId="author"
      storageFor={() => storage} onClose={() => {}} navigation={navigation} />
  </SafeAreaProvider>);
  async function press(name: string) {
    const button = await app.findByRole('button', { name });
    await act(async () => { fireEvent.press(button); });
  }
  try {
    await app.findByText(workspace.name);
    await press('打开导航');
    await press('议题');
    await press('DESK-1 · Retired task · 待办');
    await press('删除议题');
    expect(await app.findByText('DESK-1 · Retired task')).toBeVisible();
    await press('取消删除');
    expect(deleteCount).toBe(0);
    await press('删除议题');
    issue.revision++;
    await press('确认永久删除');
    await app.findByText('内容已经更新。请核对最新内容后再提交。');
    expect(deleteCount).toBe(0);
    await press('删除议题');
    await press('确认永久删除');
    await app.findByText('议题已永久删除。');
    await waitFor(() => expect(listsSinceDelete).toBeGreaterThan(0));
    expect(app.queryByRole('button', { name: 'DESK-1 · Retired task · 待办' })).toBeNull();
    expect(app.getByRole('button', { name: 'DESK-2 · Current task · 待办' })).toBeVisible();
    expect(navigation.detail?.issueId).toBe('');
    expect(deleteCount).toBe(1);
  } finally {
    app.unmount();
    AppState.currentState = previous;
  }
});
