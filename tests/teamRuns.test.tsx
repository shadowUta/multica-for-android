import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react-native';
import { View } from 'react-native';
import { AuthError } from '../src/auth';
import { TeamScreen, type TeamPage } from '../src/TeamScreen';
import type { WorkspaceConnection } from '../src/workspaces';

const workspace = { id: 'ws-1', slug: 'team', name: 'Team' };
const userId = 'member-1';
const scope = { agentId: 'agent-1' };
const agent = { id: scope.agentId, name: 'Runner', workspace_id: workspace.id, runtime_bound: false };
const catalog = {
  data: { agents: [{ id: agent.id, name: agent.name, runtimeId: '', callable: false }], runtimes: [] },
  loading: false, updated: 1, error: undefined,
  refresh: async () => undefined, getCurrent: () => ({ epoch: 0 }), revoke: () => {},
};
const getIssue = (id: string) => ({ id, workspace_id: workspace.id, project_id: 'project-1', title: id,
  identifier: id, status: 'in_progress' });
const getRun = (issueId: string) => ({ id: 'run-' + issueId, issue_id: issueId,
  workspace_id: workspace.id, agent_id: agent.id, status: 'running' });
const getMessage = (issueId: string, content: string) => ({
  issue_id: issueId, task_id: 'run-' + issueId, seq: 1, type: 'text', content,
});

function openRun(issueId: string): TeamPage {
  return { kind: 'run', scope, target: { id: getRun(issueId).id, issueId } };
}

function program(respond: (id: string) => unknown) {
  let revoked = false;
  const request = jest.fn<WorkspaceConnection['request']>(async (path) => {
    if (path === '/api/agents/agent-1') {
      if (revoked) throw new AuthError('forbidden');
      return agent;
    }
    const match = /^\/api\/issues\/(issue-[ab])(?:\/(active-task|task-runs))?$/.exec(path);
    if (match) {
      const [, id, endpoint] = match;
      if (endpoint === 'active-task') return { tasks: [] };
      if (endpoint === 'task-runs') return [getRun(id)];
      return getIssue(id);
    }
    const message = /^\/api\/tasks\/run-(issue-[ab])\/messages$/.exec(path);
    if (message) return respond(message[1]);
    throw new Error('Unexpected request ' + path);
  });
  const connection = { request } as WorkspaceConnection;
  const props = { workspace, userId, connection, invalidation: 0, catalog, open: () => {}, changePage: () => {} };
  return { view: (page: TeamPage) => <View><TeamScreen key={page.kind === 'run' ? page.target.id : page.kind}
    page={page} {...props} /></View>, request, revoke: () => { revoked = true; } };
}

test('a prior task response cannot publish messages or close the newly opened task', async () => {
  let releaseOld!: (messages: unknown) => void;
  const done = new Promise((resolve) => { releaseOld = resolve; });
  let observed!: () => void;
  const oldRequested = new Promise<void>((resolve) => { observed = resolve; });
  const server = program((id) => {
    if (id === 'issue-b') return [getMessage(id, 'Current task message')];
    observed();
    return done;
  });
  const screen = render(server.view(openRun('issue-a')));
  await screen.findByText('运行状态 · 运行中');
  await oldRequested;
  screen.rerender(server.view(openRun('issue-b')));
  expect(await screen.findByText('Current task message')).toBeOnTheScreen();
  await act(async () => { releaseOld([getMessage('issue-a', 'Prior task message')]); });
  expect(screen.queryByText('Prior task message')).not.toBeOnTheScreen();
  expect(screen.getByText('Current task message')).toBeOnTheScreen();
});

test('revocation during a refresh clears already-visible output and discards the arriving response', async () => {
  let messageCount = 0;
  let release!: (messages: unknown) => void;
  const response = new Promise((resolve) => { release = resolve; });
  let observed!: () => void;
  const pending = new Promise<void>((resolve) => { observed = resolve; });
  const server = program((id) => {
    if (++messageCount === 1) return [getMessage(id, 'Previously visible message')];
    observed();
    return response;
  });
  const screen = render(server.view(openRun('issue-a')));
  expect(await screen.findByText('Previously visible message')).toBeOnTheScreen();
  fireEvent.press(screen.getByRole('button', { name: '刷新输出' }));
  await pending;
  server.revoke();
  await act(async () => { release([getMessage('issue-a', 'Late revoked message')]); });
  expect(await screen.findByText('当前账号无权访问，或资源已移除。')).toBeOnTheScreen();
  expect(screen.queryByText('Previously visible message')).not.toBeOnTheScreen();
  expect(screen.queryByText('Late revoked message')).not.toBeOnTheScreen();
});

test('a directory-only guest agent identity never opens the history or transcript routes', async () => {
  const server = program(() => []);
  server.revoke();
  const screen = render(server.view({ kind: 'agent', scope, cursors: [''] }));
  expect(await screen.findByText('当前账号无权访问，或资源已移除。')).toBeOnTheScreen();
  expect(server.request.mock.calls.map(([path]) => path)).toEqual(['/api/agents/agent-1']);
});
