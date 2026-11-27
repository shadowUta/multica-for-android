import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import type { ComponentProps } from 'react';
import { View } from 'react-native';
import { AuthError } from '../src/auth';
import { TeamScreen, type TeamPage } from '../src/TeamScreen';
import type { WorkspaceConnection } from '../src/workspaces';

const workspace = { id: 'ws-1', slug: 'team', name: 'Team' };
const otherWorkspace = { id: 'ws-2', slug: 'other', name: 'Other team' };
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
  workspace_id: workspace.id, agent_id: agent.id, status: 'running', result: 'Protected result' });
const getMessage = (issueId: string, content: string) => ({
  issue_id: issueId, task_id: 'run-' + issueId, seq: 1, type: 'text', content,
});

function openRun(issueId: string): TeamPage {
  return { kind: 'run', scope, target: { id: getRun(issueId).id, issueId } };
}

function program(respond: (id: string) => unknown) {
  let revoked = false;
  let agentGate: Promise<void> | undefined;
  const request = jest.fn<WorkspaceConnection['request']>(async (path, _, slug) => {
    const workspaceId = slug === otherWorkspace.slug ? otherWorkspace.id : workspace.id;
    if (path === '/api/agents/agent-1') {
      await agentGate;
      if (revoked) throw new AuthError('forbidden');
      return { ...agent, workspace_id: workspaceId };
    }
    const match = /^\/api\/issues\/(issue-[ab])(?:\/(active-task|task-runs))?$/.exec(path);
    if (match) {
      const [, id, endpoint] = match;
      if (endpoint === 'active-task') return { tasks: [] };
      if (endpoint === 'task-runs') return [{ ...getRun(id), workspace_id: workspaceId }];
      return { ...getIssue(id), workspace_id: workspaceId };
    }
    const message = /^\/api\/tasks\/run-(issue-[ab])\/messages$/.exec(path);
    if (message) return respond(message[1]);
    throw new Error('Unexpected request ' + path);
  });
  const connection = { request } as WorkspaceConnection;
  const props = { workspace, userId, connection, invalidation: 0, catalog, open: () => {}, changePage: () => {} };
  return {
    view: (page: TeamPage, overrides?: Partial<ComponentProps<typeof TeamScreen>>) =>
      <View><TeamScreen page={page} {...props} {...overrides} /></View>,
    request, revoke: () => { revoked = true; },
    waitForAgent: (gate: Promise<void>) => { agentGate = gate; },
  };
}

test('a prior task response cannot publish messages or close the newly opened task', async () => {
  let releaseOld!: (messages: unknown) => void;
  const done = new Promise((resolve) => { releaseOld = resolve; });
  const server = program((id) => {
    if (id === 'issue-b') return [getMessage(id, 'Current task message')];
    return done;
  });
  const screen = render(server.view(openRun('issue-a')));
  await waitFor(() => expect(server.request).toHaveBeenCalledWith(
    '/api/tasks/run-issue-a/messages', 'GET', workspace.slug,
  ));
  expect(screen.queryByText('Protected result')).toBeNull();
  screen.rerender(server.view(openRun('issue-b')));
  expect(await screen.findByText('Current task message')).toBeOnTheScreen();
  await act(async () => { releaseOld([getMessage('issue-a', 'Prior task message')]); });
  expect(screen.queryByText('Prior task message')).not.toBeOnTheScreen();
  expect(screen.getByText('Current task message')).toBeOnTheScreen();
});

test.each(['forbidden', 'missing'] as const)(
  'a %s output stays hidden through metadata refresh and until the output and post-read scope both succeed',
  async (kind) => {
    let mode: 'success' | 'deny' | 'pending' = 'success';
    let finishOutput: ((denied: boolean) => void) | undefined;
    const server = program((id) => {
      if (mode === 'deny') throw new AuthError(kind);
      const reply = [getMessage(id, mode === 'success' ? 'Initially authorized' : 'Newly authorized')];
      if (mode === 'success') return reply;
      return new Promise((resolve, reject) => {
        finishOutput = (denied) => denied ? reject(new AuthError(kind)) : resolve(reply);
      });
    });
    const page = openRun('issue-a');
    const screen = render(server.view(page));
    await screen.findByText('Initially authorized');
    expect(screen.getByText('Protected result')).toBeVisible();
    mode = 'deny';
    fireEvent.press(screen.getByRole('button', { name: '刷新输出' }));
    await screen.findByText('当前账号无权访问，或资源已移除。');
    const expectHidden = () => {
      for (const content of ['issue-a', '运行状态 · 运行中', 'Run ID run-issue-a',
        'Protected result', 'Initially authorized', 'Newly authorized']) {
        expect(screen.queryByText(content)).toBeNull();
      }
    };
    expectHidden();

    mode = 'pending';
    fireEvent.press(await screen.findByRole('button', { name: '刷新运行详情' }));
    await waitFor(() => expect(finishOutput).toBeDefined());
    expectHidden();
    await act(async () => {
      finishOutput?.(true);
      finishOutput = undefined;
    });
    await screen.findByText('当前账号无权访问，或资源已移除。');
    expectHidden();

    screen.rerender(server.view(page, { invalidation: 1 }));
    await waitFor(() => expect(finishOutput).toBeDefined());
    expectHidden();
    let releaseScope!: () => void;
    server.waitForAgent(new Promise((resolve) => { releaseScope = resolve; }));
    await act(async () => { finishOutput?.(false); });
    expectHidden();
    await act(async () => { releaseScope(); });
    expect(await screen.findByText('Newly authorized')).toBeVisible();
    expect(screen.getByText('Protected result')).toBeVisible();
  },
);

function fortyMessages(id: string) {
  return Array.from({ length: 40 }, (_, index) =>
    ({ ...getMessage(id, 'History ' + (index + 1)), seq: index + 1 }));
}

async function expandHistory(screen: ReturnType<typeof render>) {
  await screen.findByText('已显示 30 / 40 条消息');
  fireEvent.press(screen.getByRole('button', { name: '更早的消息' }));
  expect(screen.getByText('已显示 40 / 40 条消息')).toBeVisible();
}

test('keeps the expanded history through a directory 503 and clears it on confirmed catalog revocation', async () => {
  const page = openRun('issue-a');
  const server = program(fortyMessages);
  const screen = render(server.view(page));
  await expandHistory(screen);
  screen.rerender(server.view(page, { catalog: { ...catalog, error: 'server' } }));
  expect(screen.queryByText('History 1')).toBeNull();
  expect(screen.queryByText('Protected result')).toBeNull();
  screen.rerender(server.view(page));
  expect(await screen.findByText('已显示 40 / 40 条消息')).toBeVisible();
  expect(screen.getByText('History 1')).toBeVisible();
  screen.rerender(server.view(page, { catalog: { ...catalog, data: undefined, error: 'forbidden' } }));
  expect(screen.queryByText('History 1')).toBeNull();
  screen.rerender(server.view(page));
  expect(await screen.findByText('已显示 30 / 40 条消息')).toBeVisible();
  expect(screen.queryByText('History 1')).toBeNull();
});

test.each(['task', 'account', 'workspace'] as const)('switching %s starts with a fresh history window', async (scope) => {
  const server = program(fortyMessages);
  const page = openRun('issue-a');
  const screen = render(server.view(page));
  await expandHistory(screen);
  screen.rerender(server.view(scope === 'task' ? openRun('issue-b') : page, {
    userId: scope === 'account' ? 'member-2' : userId, workspace: scope === 'workspace' ? otherWorkspace : workspace,
  }));
  expect(await screen.findByText('已显示 30 / 40 条消息')).toBeVisible();
  expect(screen.queryByText('History 1')).toBeNull();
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
