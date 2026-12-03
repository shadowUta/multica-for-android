import { AuthError, object } from './auth.ts';
import {
  assertWorkspace, requiredString, rows, textField, type Workspace, type WorkspaceConnection,
} from './workspaces.ts';

export type Issue = {
  id: string;
  projectId?: string;
  identifier: string;
  title: string;
  description?: string;
  status: string;
  priority?: string;
  statusName: string;
  revision?: number;
  creatorType?: string;
  creatorId?: string;
  assigneeId: string;
  assigneeType: string;
  assignmentKnown: boolean;
};

export type Run = {
  id: string;
  agentId: string;
  runtimeId: string;
  status: string;
  startedAt: string;
  createdAt: string;
  completedAt: string;
  result: string;
  error: string;
  reason: string;
  originatorId: string;
  retryOf: string;
  rerunOf?: string;
  directAssignment: boolean;
};

export const issuePageSize = 30;

export type IssueStatus = { key: string; name: string };

export async function listIssueStatuses(connection: WorkspaceConnection, workspace: Workspace): Promise<IssueStatus[]> {
  const result = object(await connection.request('/api/issue-statuses', 'GET', workspace.slug));
  return rows(result.statuses).map((row) => {
    if (row.workspace_id !== undefined) assertWorkspace(row, workspace);
    return { key: requiredString(row.key), name: requiredString(row.name) };
  });
}

export function readIssue(row: Record<string, unknown>, workspace: Workspace): Issue {
  assertWorkspace(row, workspace);
  return {
    id: requiredString(row.id),
    projectId: textField(row.project_id) || undefined,
    identifier: requiredString(row.identifier),
    title: requiredString(row.title),
    description: textField(row.description),
    status: requiredString(row.status),
    ...(typeof row.priority === 'string' && { priority: row.priority }),
    statusName: textField(row.status_name),
    ...(typeof row.creator_type === 'string' && { creatorType: row.creator_type }),
    ...(typeof row.creator_id === 'string' && { creatorId: row.creator_id }),
    revision: typeof row.revision === 'number' && Number.isSafeInteger(row.revision) && row.revision >= 1
      ? row.revision : undefined,
    assigneeId: textField(row.assignee_id),
    assigneeType: textField(row.assignee_type),
    assignmentKnown: (row.assignee_id === null || typeof row.assignee_id === 'string') &&
      (row.assignee_type === null || typeof row.assignee_type === 'string'),
  };
}

export function issuePath(issueId: string) {
  // Every resource ID in these paths originates from a scoped server response.
  if (!/^[a-zA-Z0-9_-]+$/.test(issueId)) throw new AuthError('protocol');
  return '/api/issues/' + issueId;
}

export async function listIssues(
  connection: WorkspaceConnection, workspace: Workspace, query: string, page: number, status = '', projectId = '',
) {
  const search = query ? '&q=' + encodeURIComponent(query) : '';
  const filter = status ? '&statuses=' + encodeURIComponent(status) : '';
  const project = projectId ? '&project_id=' + encodeURIComponent(projectId) : '';
  const data = object(await connection.request(
    `/api/issues?limit=${issuePageSize}&offset=${page * issuePageSize}${search}${filter}${project}`, 'GET', workspace.slug,
  ));
  if (typeof data.total !== 'number' || !Number.isSafeInteger(data.total) || data.total < 0) {
    throw new AuthError('protocol');
  }
  const issues = rows(data.issues).map((row) => readIssue(row, workspace));
  if (issues.some((issue) => (status && issue.status !== status) || (projectId && issue.projectId !== projectId))) {
    throw new AuthError('protocol');
  }
  return { total: data.total, issues };
}

export async function getIssue(connection: WorkspaceConnection, workspace: Workspace, issueId: string, projectId?: string | null) {
  const issue = readIssue(object(await connection.request(issuePath(issueId), 'GET', workspace.slug)), workspace);
  if (issue.id !== issueId) throw new AuthError('protocol');
  if ((projectId || projectId === null) && (issue.projectId ?? null) !== projectId) throw new AuthError('missing');
  return issue;
}

function readableResult(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && !Array.isArray(value)) {
    const row = object(value);
    const summary = textField(row.summary) || textField(row.text) || textField(row.output);
    if (summary) return summary;
  }
  return JSON.stringify(value);
}

function readRun(row: Record<string, unknown>, workspace: Workspace, issueId: string): Run {
  assertWorkspace(row, workspace);
  if (row.issue_id !== issueId || row.restricted === true) throw new AuthError('protocol');
  const attribution = row.attribution ? object(row.attribution) : {};
  const originator = attribution.originator ? object(attribution.originator) : {};
  const evidence = attribution.evidence ? object(attribution.evidence) : {};
  return {
    id: requiredString(row.id),
    agentId: textField(row.agent_id),
    runtimeId: textField(row.runtime_id),
    status: requiredString(row.status),
    createdAt: textField(row.created_at),
    startedAt: textField(row.started_at),
    completedAt: textField(row.completed_at),
    result: readableResult(row.result),
    error: textField(row.error),
    reason: textField(row.failure_reason),
    originatorId: textField(originator.id),
    retryOf: textField(attribution.retry_of_task_id),
    ...(typeof attribution.rerun_of_task_id === 'string' && { rerunOf: attribution.rerun_of_task_id }),
    directAssignment: attribution.source === 'direct_human' && attribution.precise === true &&
      evidence.kind === 'issue_assignment' && evidence.ref_id === issueId &&
      !attribution.retry_of_task_id && !attribution.rerun_of_task_id &&
      !attribution.delegated_from_task_id && !row.trigger_comment_id,
  };
}

export async function readIssueRuns(connection: WorkspaceConnection, workspace: Workspace, issueId: string) {
  const path = issuePath(issueId);
  const [activeResponse, historyResponse] = await Promise.all([
    connection.request(path + '/active-task', 'GET', workspace.slug),
    connection.request(path + '/task-runs', 'GET', workspace.slug),
  ]);
  const active = rows(object(activeResponse).tasks).map((row) => readRun(row, workspace, issueId));
  const history = rows(historyResponse).map((row) => readRun(row, workspace, issueId));
  const runs = new Map([...active, ...history].map((run) => [run.id, run]));
  return { active, runs: [...runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
}

export async function loadIssueRuns(
  connection: WorkspaceConnection, workspace: Workspace, issueId: string, projectId = '',
) {
  const issue = await getIssue(connection, workspace, issueId, projectId);
  return { issue, ...await readIssueRuns(connection, workspace, issueId) };
}

export async function loadRunMessages(
  connection: WorkspaceConnection, workspace: Workspace, issueId: string, runId: string,
) {
  if (!/^[a-zA-Z0-9_-]+$/.test(runId)) throw new AuthError('protocol');
  const response = await connection.request(`/api/tasks/${runId}/messages`, 'GET', workspace.slug);
  const messages = new Map<number, string>();
  for (const row of rows(response)) {
    if (row.issue_id !== issueId || row.task_id !== runId ||
        (row.workspace_id !== undefined && row.workspace_id !== workspace.id) ||
        typeof row.seq !== 'number' || !Number.isSafeInteger(row.seq) || row.seq < 0) throw new AuthError('protocol');
    const text = textField(row.content);
    const tool = textField(row.tool).slice(0, 200);
    const content = row.type === 'text' ? text : row.type === 'error' && text.trim() ? '执行错误 · ' + text :
      row.type === 'tool_use' && tool.trim() ? '调用工具 · ' + tool : '';
    if (!content.trim()) continue;
    const existing = messages.get(row.seq);
    if (existing !== undefined && existing !== content) throw new AuthError('protocol');
    messages.set(row.seq, content);
  }
  return [...messages.entries()].sort(([a], [b]) => a - b);
}
