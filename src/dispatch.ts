import { AuthError, object } from './auth.ts';
import { getIssue, issuePath, loadIssueRuns, type Issue, type Run } from './issues.ts';
import type { SessionStorage } from './session.ts';
import { loadDevices, readAgent, rows, textField, type Workspace, type WorkspaceConnection } from './workspaces.ts';

type Outcome = 'unconfirmed' | 'queued' | 'coalesced' | 'deferred' | 'blocked' | 'rejected' | 'closed';
export type DispatchTarget = { agentId: string; runtimeId: string };
type Attempt = DispatchTarget & { revision: number };
export type Intent = Attempt & {
  before: string[];
  outcome: Outcome;
  reason: string;
  previous?: Attempt[];
};

const outcomes: readonly Outcome[] = ['unconfirmed', 'queued', 'coalesced', 'deferred', 'blocked', 'rejected', 'closed'];
const verifiedRejections = [
  'agent_archived', 'agent_missing', 'agent_forbidden', 'project_access_blocked',
  'issue_revision_conflict', 'issue_missing', 'authentication_required',
] as const;
type Rejection = (typeof verifiedRejections)[number];
const submitting = new Set<string>();

export function dispatchKey(origin: string, userId: string, workspaceId: string, issueId: string) {
  const scope = JSON.stringify([origin, userId, workspaceId, issueId]);
  const encoded = Array.from(scope, (character) => character.codePointAt(0)!.toString(16).padStart(6, '0')).join('');
  return 'multica.preview.dispatch.v1.' + encoded;
}

function readAttempt(row: Record<string, unknown>): Attempt {
  if (typeof row.agentId !== 'string' || !row.agentId || typeof row.runtimeId !== 'string' ||
      !row.runtimeId || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) ||
      row.revision < 1) throw new Error('Invalid saved dispatch attempt');
  return { agentId: row.agentId, runtimeId: row.runtimeId, revision: row.revision };
}

export async function readIntent(storage: SessionStorage): Promise<Intent | undefined> {
  try {
    const value = await storage.read();
    if (value === null) return undefined;
    const row = object(JSON.parse(value));
    const attempt = readAttempt(row);
    if (!Array.isArray(row.before) ||
        !row.before.every((id) => typeof id === 'string') || !outcomes.includes(row.outcome as Outcome) ||
        typeof row.reason !== 'string' ||
        (row.previous !== undefined && !Array.isArray(row.previous))) throw new Error('Invalid saved dispatch');
    const previous = Array.isArray(row.previous) ? row.previous.map((entry) => readAttempt(object(entry))) : [];
    let earlierRevision = 0;
    for (const entry of previous) {
      if (entry.revision <= earlierRevision || entry.revision >= attempt.revision) {
        throw new Error('Invalid saved dispatch history');
      }
      earlierRevision = entry.revision;
    }
    // 0.2.0 recorded refusals using HTTP status alone. Those receipts lack the
    // evidence now required to clear an ambiguous write.
    const legacyRejection = row.outcome === 'rejected' && !verifiedRejections.includes(row.reason as Rejection);
    return {
      ...attempt, ...(previous.length ? { previous } : {}),
      before: row.before, outcome: legacyRejection ? 'unconfirmed' : row.outcome as Outcome,
      reason: legacyRejection ? '' : row.reason,
    };
  } catch {
    throw new AuthError('storage');
  }
}

export function unassigned(issue: Issue) {
  return issue.assignmentKnown && !issue.assigneeId && !issue.assigneeType && issue.revision !== undefined;
}

type IssueEvidence = Awaited<ReturnType<typeof loadIssueRuns>>;

export function dispatchRecovery(intent: Intent, { issue, active, runs }: IssueEvidence) {
  if ((intent.outcome !== 'unconfirmed' && intent.outcome !== 'closed') ||
      !unassigned(issue) || issue.revision === undefined || active.length > 0) return undefined;
  // The active endpoint may return an empty list on a lookup failure. Require
  // the full history to agree and contain all the previously visible runs.
  const before = new Set(intent.before);
  if (runs.length !== before.size || runs.some((run) =>
    !before.has(run.id) || !['completed', 'failed', 'cancelled'].includes(run.status))) return undefined;
  if (issue.revision === intent.revision && intent.outcome === 'unconfirmed') return 'needsNewRevision';
  if (issue.revision > intent.revision) return intent.outcome === 'closed' ? 'resume' : 'finish';
  return undefined;
}

export function dispatchAttempts({ agentId, runtimeId, revision, previous }: Intent): Attempt[] {
  return [...(previous ?? []), { agentId, runtimeId, revision }];
}

export function matchingRun(intent: Intent, issue: Issue, runs: Run[], userId: string) {
  if (issue.assigneeType !== 'agent' || issue.revision === undefined) return undefined;
  const revision = issue.revision;
  const candidates = runs.filter((run) => !intent.before.includes(run.id) && !run.retryOf);
  if (candidates.length !== 1) return undefined;
  const [run] = candidates;
  if (run.agentId !== issue.assigneeId || !run.directAssignment || run.originatorId !== userId) return undefined;
  const attempts = intent.outcome === 'queued' || intent.outcome === 'unconfirmed' || intent.outcome === 'closed'
    ? dispatchAttempts(intent) : intent.previous ?? [];
  const runtimeIds = new Set(attempts.filter((attempt) => attempt.agentId === run.agentId &&
    attempt.revision < revision).map((attempt) => attempt.runtimeId));
  if (!runtimeIds.size) return undefined;
  return { run, selectedRuntimeId: runtimeIds.size === 1 ? [...runtimeIds][0] : undefined };
}

export class DispatchError extends Error {
  readonly kind: 'busy' | 'offline' | 'binding' | 'issueChanged' | 'preflight' | 'unresolved';

  constructor(kind: DispatchError['kind']) {
    super(kind);
    this.kind = kind;
  }
}

type DispatchScope = {
  connection: WorkspaceConnection;
  workspace: Workspace;
  issue: Issue;
  key: string;
  storage: SessionStorage;
  foreground: () => boolean;
};

type DispatchOptions = DispatchScope & { userId: string; target: DispatchTarget };

async function saveIntent(storage: SessionStorage, intent: Intent) {
  try {
    await storage.write(JSON.stringify(intent));
  } catch {
    throw new AuthError('storage');
  }
}

async function withDispatchLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  if (submitting.has(key)) throw new DispatchError('busy');
  submitting.add(key);
  try {
    return await action();
  } finally {
    submitting.delete(key);
  }
}

export async function closeDispatchAttempt({
  connection, workspace, issue, key, storage, foreground, expected,
}: DispatchScope & { expected: Intent }) {
  return withDispatchLock(key, async () => {
    if (!foreground()) throw new DispatchError('offline');
    const intent = await readIntent(storage);
    if (!intent || intent.outcome !== 'unconfirmed' || intent.revision !== expected.revision ||
        intent.agentId !== expected.agentId || intent.runtimeId !== expected.runtimeId) {
      throw new DispatchError('unresolved');
    }
    const evidence = await loadIssueRuns(connection, workspace, issue.id, issue.projectId);
    const latest = await getIssue(connection, workspace, issue.id, issue.projectId);
    if (latest.revision !== issue.revision || evidence.issue.revision !== latest.revision ||
        dispatchRecovery(intent, { ...evidence, issue: latest }) !== 'finish') {
      throw new DispatchError('unresolved');
    }
    if (!foreground()) throw new DispatchError('offline');
    // Retain the pre-dispatch history so a new conflicting run also blocks the
    // next confirmation, even if it becomes visible after closing this attempt.
    await saveIntent(storage, { ...intent, outcome: 'closed', reason: '' });
  });
}

function preWriteRejection(error: unknown, issueId: string, revision: number): Rejection | undefined {
  if (!(error instanceof AuthError) || !error.http) return undefined;
  const { status, body } = error.http;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const payload = object(body);
  // UpdateIssue returns these assignee errors before the issue transaction.
  // Match the documented status and exact JSON values, not arbitrary error text.
  if (status === 400 && payload.error === 'cannot assign to archived agent') return 'agent_archived';
  if (status === 400 && payload.error === 'assignee_id does not refer to an agent of this workspace') return 'agent_missing';
  if (status === 403) {
    if (payload.error === 'you do not have permission to assign work to this agent') return 'agent_forbidden';
    if (payload.reason_code === 'project_access_blocked' &&
        payload.error === "the agent's owner is not a member of this private project") return 'project_access_blocked';
  }
  if (status === 409 && payload.code === 'revision_conflict' && payload.resource_type === 'issue' &&
      payload.resource_id === issueId && payload.expected_revision === revision &&
      typeof payload.actual_revision === 'number' && Number.isSafeInteger(payload.actual_revision) &&
      payload.actual_revision > 0 && payload.actual_revision !== revision) return 'issue_revision_conflict';
  if (status === 404 && payload.error === 'issue not found') return 'issue_missing';
  if (status === 401 && (payload.error === 'invalid token' || payload.error === 'invalid claims' ||
      payload.error === 'missing authorization' || payload.error === 'user not authenticated')) return 'authentication_required';
  return undefined;
}

export async function dispatchIssue({
  connection, workspace, userId, issue, target, key, storage, foreground,
}: DispatchOptions) {
  return withDispatchLock(key, async () => {
    if (!foreground()) throw new DispatchError('offline');
    const prior = await readIntent(storage);
    const snapshot = await loadIssueRuns(connection, workspace, issue.id, issue.projectId);
    const closed = prior?.outcome === 'closed' ? prior : undefined;
    if (prior && prior.outcome !== 'rejected' && (!closed || dispatchRecovery(closed, snapshot) !== 'resume')) {
      throw new DispatchError('unresolved');
    }
    const revision = snapshot.issue.revision;
    if (!unassigned(snapshot.issue) || revision === undefined || revision !== issue.revision ||
        snapshot.active.length > 0) throw new DispatchError('issueChanged');

    const assignment = { assignee_type: 'agent', assignee_id: target.agentId };
    const preview = object(await connection.request('/api/issues/preview-trigger', 'POST', workspace.slug, {
      issue_ids: [issue.id], ...assignment,
    }));
    const triggers = rows(preview.triggers);
    if (preview.total_count !== 1 || triggers.length !== 1 ||
        triggers[0].issue_id !== issue.id || triggers[0].agent_id !== target.agentId) {
      throw new DispatchError('preflight');
    }

    // The issue revision protects the assignment, while the agent reread only narrows the binding race.
    const [devices, agentResponse, evidence] = await Promise.all([
      loadDevices(connection, workspace, userId),
      connection.request('/api/agents/' + encodeURIComponent(target.agentId), 'GET', workspace.slug),
      closed ? loadIssueRuns(connection, workspace, issue.id, issue.projectId) : Promise.resolve(undefined),
    ]);
    const runtime = devices.runtimes.find((item) => item.id === target.runtimeId);
    const agent = devices.agents.find((item) => item.id === target.agentId);
    const freshAgent = readAgent(object(agentResponse), workspace, userId);
    if (!runtime?.selectable || !agent?.callable || agent.runtimeId !== target.runtimeId ||
        freshAgent.id !== target.agentId || !freshAgent.callable || freshAgent.runtimeId !== target.runtimeId) {
      throw new DispatchError('binding');
    }
    if (runtime.status !== 'online') throw new DispatchError('offline');
    if (closed && (!evidence || evidence.issue.revision !== revision || dispatchRecovery(closed, evidence) !== 'resume')) {
      throw new DispatchError('unresolved');
    }
    const currentIssue = await getIssue(connection, workspace, issue.id, issue.projectId);
    if (!unassigned(currentIssue) || currentIssue.revision !== revision) throw new DispatchError('issueChanged');
    if (!foreground()) throw new DispatchError('offline');

    const intent: Intent = {
      ...target, before: snapshot.runs.map((run) => run.id), revision, outcome: 'unconfirmed', reason: '',
      ...(closed ? { previous: dispatchAttempts(closed) } : {}),
    };
    await saveIntent(storage, intent);
    if (!foreground()) throw new DispatchError('offline');

    let outcome = intent;
    try {
      const response = object(await connection.request(issuePath(issue.id), 'PUT', workspace.slug, {
        ...assignment, expected_revision: revision,
      }));
      if (response.workspace_id !== workspace.id || response.id !== issue.id ||
          response.assignee_type !== 'agent' || response.assignee_id !== target.agentId) {
        throw new AuthError('protocol');
      }
      if (response.run_outcome) {
        const reported = object(response.run_outcome);
        const status = reported.status as Outcome;
        if (reported.target_type === 'agent' && reported.target_id === target.agentId &&
            (status === 'queued' || status === 'coalesced' || status === 'deferred' || status === 'blocked')) {
          outcome = { ...intent, outcome: status, reason: textField(reported.reason_code) };
        }
      }
    } catch (error) {
      const reason = preWriteRejection(error, issue.id, revision);
      if (!reason) return intent;
      const refused: Intent = { ...intent, outcome: 'rejected', reason };
      // A refusal only describes this PUT. Keep the earlier attempts intact.
      await saveIntent(storage, closed ? { ...closed, reason } : refused);
      return refused;
    }
    if (outcome !== intent) await saveIntent(storage, outcome);
    return outcome;
  });
}
