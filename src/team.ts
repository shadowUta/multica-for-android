import { AuthError, object } from './auth.ts';
import { getIssue, readIssueRuns } from './issues.ts';
import {
  assertWorkspace, readAgent, readRuntime, requiredString, rows, textField,
  type Workspace, type WorkspaceConnection,
} from './workspaces.ts';

export type TeamAgentScope = { agentId: string; runtimeId?: string };
export type TeamRunTarget = { id: string; issueId: string; projectId?: string };

function agentPath(id: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new AuthError('protocol');
  return '/api/agents/' + id;
}

export async function getTeamAgent(
  connection: WorkspaceConnection, workspace: Workspace, userId: string, scope: TeamAgentScope,
) {
  const row = object(await connection.request(agentPath(scope.agentId), 'GET', workspace.slug));
  assertWorkspace(row, workspace);
  const agent = readAgent(row, workspace, userId);
  if (agent.id !== scope.agentId) throw new AuthError('protocol');
  if (scope.runtimeId) {
    const runtimeRows = rows(await connection.request('/api/runtimes', 'GET', workspace.slug));
    const runtime = runtimeRows.map((item) => readRuntime(item, workspace, userId))
      .find((item) => item.id === scope.runtimeId);
    if (!runtime?.selectable || agent.runtimeId !== scope.runtimeId) throw new AuthError('missing');
  }
  return agent;
}

export async function listTeamAgentRuns(
  connection: WorkspaceConnection, workspace: Workspace, scope: TeamAgentScope, before: string,
) {
  let nextCursor = '';
  const page = '?limit=30' + (before ? '&before=' + encodeURIComponent(before) : '');
  const response = await connection.request(agentPath(scope.agentId) + '/tasks' + page, 'GET',
    workspace.slug, undefined, (headers) => { nextCursor = headers?.get('X-Agent-Tasks-Next-Cursor') ?? ''; });
  if (nextCursor && (nextCursor === before || nextCursor.length > 512)) throw new AuthError('protocol');
  const runs = new Map<string, TeamRunTarget & { status: string; createdAt: string; identifier: string }>();
  for (const row of rows(response)) {
    assertWorkspace(row, workspace);
    if (row.agent_id !== scope.agentId) throw new AuthError('protocol');
    const issueId = textField(row.issue_id);
    if (row.restricted === true || !issueId || (scope.runtimeId && row.runtime_id !== scope.runtimeId)) continue;
    const id = requiredString(row.id);
    if (runs.has(id)) throw new AuthError('protocol');
    runs.set(id, {
      id, issueId, projectId: textField(row.project_id) || undefined,
      status: requiredString(row.status), createdAt: textField(row.created_at), identifier: textField(row.issue_identifier),
    });
  }
  return { runs: [...runs.values()], nextCursor };
}

export async function loadTeamRun(
  connection: WorkspaceConnection, workspace: Workspace, userId: string, scope: TeamAgentScope,
  target: TeamRunTarget, expectedProject?: string | null,
) {
  await getTeamAgent(connection, workspace, userId, scope);
  const issue = await getIssue(connection, workspace, target.issueId,
    expectedProject === undefined ? target.projectId : expectedProject);
  const { runs } = await readIssueRuns(connection, workspace, issue.id);
  const run = runs.find((entry) => entry.id === target.id && entry.agentId === scope.agentId &&
    (!scope.runtimeId || entry.runtimeId === scope.runtimeId));
  if (!run) throw new AuthError('missing');
  await Promise.all([
    getIssue(connection, workspace, issue.id, issue.projectId ?? null),
    getTeamAgent(connection, workspace, userId, scope),
  ]);
  return { issue, runs: [run] };
}
