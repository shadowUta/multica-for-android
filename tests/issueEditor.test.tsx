import { expect, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { AuthError } from '../src/auth';
import { IssueEditor } from '../src/IssueEditor';
import { readIssue } from '../src/issues';
import type { WorkspaceConnection } from '../src/workspaces';

const workspace = { id: 'ws', slug: 'fixture', name: 'Fixture' };
const initial = { id: 'i', workspace_id: 'ws', identifier: 'F-1', title: 'Original', description: 'Initial text',
  status: 'todo', revision: 4, priority: 'low', project_id: null, assignee_type: null, assignee_id: null };
const actor = 'user';
const longDraft = 'A paragraph of private work.\n'.repeat(700);

function fixture() {
  const state = { row: { ...initial }, role: 'member', denyIssue: false, conflict: false };
  const saved = new Map<string, string>();
  const puts: Record<string, unknown>[] = [];
  const storageFor = (key: string) => ({ read: async () => saved.get(key) ?? null,
    write: async (value: string) => { saved.set(key, value); } });
  const connection = { request: async (path: string, method: string, _slug: string, data?: Record<string, unknown>) => {
    if (path.endsWith('/members')) return [actor, 'other'].map(user_id => ({ user_id, workspace_id: 'ws', role: state.role }));
    if (path.startsWith('/api/projects?')) return { projects: [{ id: 'p', title: 'Pilot', workspace_id: 'ws' }], total: 1, has_more: false };
    if (path !== '/api/issues/i') throw Error(path);
    if (state.denyIssue) throw new AuthError('forbidden');
    if (method === 'PUT') {
      puts.push(data!);
      if (state.conflict) {
        state.conflict = false;
        state.row = { ...state.row, revision: 5, title: 'Remote title', description: 'Remote body' };
        throw new AuthError('conflict');
      }
      state.row = { ...state.row, ...data, revision: state.row.revision + 1 };
    }
    return state.row;
  } } as WorkspaceConnection;
  function props(userId = actor, origin = 'https://example.test', invalidation = 0) {
    return { issue: readIssue(state.row, workspace), scope: { workspace, userId, connection },
      draftStorage: { origin, storageFor }, invalidation, onRefresh: () => {}, onChanged: () => {} };
  }
  return { state, saved, puts, props };
}

test('a concurrent PUT keeps the full description and requires a new review against the latest revision', async () => {
  const previous = AppState.currentState;
  AppState.currentState = 'active';
  const f = fixture(), v = render(<IssueEditor {...f.props()} />);
  try {
    fireEvent.press(v.getByText('编辑议题'));
    fireEvent.changeText(await v.findByLabelText('编辑议题标题'), 'Mine');
    fireEvent.changeText(v.getByLabelText('编辑议题描述'), longDraft);
    fireEvent.press(v.getByText('优先级 · 低')); fireEvent.press(await v.findByText('高'));
    fireEvent.press(v.getByText('核对修改'));
    f.state.conflict = true;
    fireEvent.press(v.getByText('确认保存修改'));
    await v.findByText('核对并发修改');
    expect(v.getByText('Remote body')).toBeTruthy();
    expect(v.getByLabelText('编辑议题描述').props.value).toBe(longDraft);
    expect(f.puts.map(p => p.expected_revision)).toEqual([4]);
    fireEvent.press(v.getByText('采用服务端标题'));
    expect(v.getByLabelText('编辑议题标题').props.value).toBe('Remote title');
    fireEvent.changeText(v.getByLabelText('编辑议题描述'), 'Remote body\n' + longDraft);
    fireEvent.press(v.getByText('已核对，使用最新修订'));
    expect(f.puts).toHaveLength(1);
    fireEvent.press(v.getByText('确认保存修改'));
    await v.findByText('议题修改已保存。');
    expect(f.puts[1]).toEqual({ description: 'Remote body\n' + longDraft, description_base: 'Remote body',
      priority: 'high', expected_revision: 5 });
    expect(f.state.row.title).toBe('Remote title');
    expect([...f.saved.values()]).toEqual(['null']);
  } finally { v.unmount(); AppState.currentState = previous; }
});

test('sidebar remount restores only an authorized same-scope issue draft, including its selected attributes', async () => {
  const f = fixture();
  const open = (user = actor, origin = 'https://example.test') => {
    const view = render(<IssueEditor {...f.props(user, origin)} />);
    fireEvent.press(view.getByText('编辑议题')); return view;
  };
  let v = open();
  fireEvent.changeText(await v.findByLabelText('编辑议题标题'), 'Private title');
  fireEvent.changeText(v.getByLabelText('编辑议题描述'), longDraft);
  fireEvent.press(v.getByText('优先级 · 低')); fireEvent.press(await v.findByText('高'));
  fireEvent.press(v.getByText('项目 · 无项目')); fireEvent.press(await v.findByText('Pilot'));
  fireEvent.press(v.getByText('负责人 · 无指定负责人')); fireEvent.press(await v.findByText('other'));
  v.unmount();
  for (const [workspaceId, issueId] of [['other-space', 'i'], ['ws', 'other-issue']]) {
    const otherWorkspace = { ...workspace, id: workspaceId };
    const row = { ...initial, id: issueId, workspace_id: workspaceId, title: 'Clean issue' };
    const otherConnection = { request: async (path: string) => path.endsWith('/members')
      ? [{ user_id: actor, workspace_id: workspaceId, role: 'member' }] : row } as WorkspaceConnection;
    v = render(<IssueEditor {...f.props()} issue={readIssue(row, otherWorkspace)}
      scope={{ workspace: otherWorkspace, userId: actor, connection: otherConnection }} />);
    fireEvent.press(v.getByText('编辑议题'));
    expect((await v.findByLabelText('编辑议题标题')).props.value).toBe('Clean issue');
    expect(v.getByLabelText('编辑议题描述').props.value).toBe('Initial text');
    v.unmount();
  }
  v = open('other');
  expect((await v.findByLabelText('编辑议题描述')).props.value).toBe('Initial text');
  v.unmount();
  v = open(actor, 'https://another.test');
  expect((await v.findByLabelText('编辑议题标题')).props.value).toBe('Original');
  v.unmount();
  f.state.role = 'guest';
  v = open(); await v.findByText(/当前账号无权访问/);
  expect(v.queryByLabelText('编辑议题描述')).toBeNull();
  v.unmount();
  f.state.role = 'member'; f.state.denyIssue = true;
  v = open(); await v.findByText(/当前账号无权访问/); expect(v.queryByLabelText('编辑议题标题')).toBeNull(); v.unmount();
  f.state.denyIssue = false;
  f.state.row = { ...f.state.row, revision: 8, description: 'A later revision' };
  v = open(); await v.findByText('核对并发修改');
  expect(v.getByLabelText('编辑议题标题').props.value).toBe('Private title');
  expect(v.getByLabelText('编辑议题描述').props.value).toBe(longDraft);
  expect(v.getByText('优先级 · 高')).toBeTruthy();
  expect(v.getByText('项目 · Pilot')).toBeTruthy();
  expect(v.getByText('负责人 · other')).toBeTruthy();
  expect(f.puts).toHaveLength(0);
  f.state.role = 'guest';
  await act(async () => v.rerender(<IssueEditor {...f.props(actor, 'https://example.test', 1)} />));
  await waitFor(() => expect(v.queryByLabelText('编辑议题描述')).toBeNull());
  expect(v.queryByText('Private title')).toBeNull(); v.unmount();
});
