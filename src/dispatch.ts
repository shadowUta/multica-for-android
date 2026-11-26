import { AuthError, object } from './auth.ts';
import { getIssue, issuePath, loadIssueRuns, type Issue, type Run } from './issues.ts';
import type { SessionStorage } from './session.ts';
import { loadDevices, readAgent, rows, textField, type Workspace, type WorkspaceConnection } from './workspaces.ts';

type Outcome = 'unconfirmed' | 'queued' | 'coalesced' | 'deferred' | 'blocked' | 'rejected';
export type Intent = {
  agentId: string;
  runtimeId: string;
  revision: number;
  before: string[];
  outcome: Outcome;
  reason: string;
};
export type DispatchTarget = { agentId: string; runtimeId: string };

const outcomes: readonly Outcome[] = ['unconfirmed', 'queued', 'coalesced', 'deferred', 'blocked', 'rejected'];
const submitting = new Set<string>();

export function dispatchKey(origin: string, userId: string, workspaceId: string, issueId: string) {
  const scope = JSON.stringify([origin, userId, workspaceId, issueId]);
  const encoded = Array.from(scope, (character) => character.codePointAt(0)!.toString(16).padStart(6, '0')).join('');
  return 'multica.preview.dispatch.v1.' + encoded;
}

export async function readIntent(storage: SessionStorage): Promise<Intent | undefined> {
  try {
    const value = await storage.read();
    if (value === null) return undefined;
    const row = object(JSON.parse(value));
    if (typeof row.agentId !== 'string' || !row.agentId || typeof row.runtimeId !== 'string' ||
        !row.runtimeId || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) ||
        row.revision < 1 || !Array.isArray(row.before) ||
        !row.before.every((id) => typeof id === 'string') || !outcomes.includes(row.outcome as Outcome) ||
        typeof row.reason !== 'string') throw new Error('Invalid saved dispatch');
    return {
      agentId: row.agentId, runtimeId: row.runtimeId, revision: row.revision,
      before: row.before, outcome: row.outcome as Outcome, reason: row.reason,
    };
  } catch {
    throw new AuthError('storage');
  }
}

export function unassigned(issue: Issue) {
  return issue.assignmentKnown && !issue.assigneeId && !issue.assigneeType && issue.revision !== undefined;
}

export function canRetry(intent: Intent, issue: Issue, runs: Run[], active: Run[]) {
  return intent.outcome === 'unconfirmed' && unassigned(issue) && issue.revision === intent.revision &&
    active.length === 0 && runs.every((run) => intent.before.includes(run.id));
}

export function matchingRun(intent: Intent, issue: Issue, runs: Run[], userId: string) {
  if ((intent.outcome !== 'queued' && intent.outcome !== 'unconfirmed') ||
      issue.assigneeType !== 'agent' || issue.assigneeId !== intent.agentId ||
      issue.revision === undefined || issue.revision <= intent.revision) return undefined;
  const candidates = runs.filter((run) => !intent.before.includes(run.id) && !run.retryOf);
  if (candidates.length !== 1) return undefined;
  const [run] = candidates;
  if (run.agentId === intent.agentId && run.directAssignment && run.originatorId === userId) return run;
  return undefined;
}

export class DispatchError extends Error {
  readonly kind: 'busy' | 'offline' | 'binding' | 'issueChanged' | 'preflight' | 'unresolved';

  constructor(kind: DispatchError['kind']) {
    super(kind);
    this.kind = kind;
  }
}

type DispatchOptions = {
  connection: WorkspaceConnection;
  workspace: Workspace;
  userId: string;
  issue: Issue;
  target: DispatchTarget;
  key: string;
  storage: SessionStorage;
  retry: boolean;
  foreground: () => boolean;
};

async function saveIntent(storage: SessionStorage, intent: Intent) {
  try {
    await storage.write(JSON.stringify(intent));
  } catch {
    throw new AuthError('storage');
  }
}

export async function dispatchIssue({
  connection, workspace, userId, issue, target, key, storage, retry, foreground,
}: DispatchOptions) {
  if (submitting.has(key)) throw new DispatchError('busy');
  submitting.add(key);
  try {
    if (!foreground()) throw new DispatchError('offline');
    const prior = await readIntent(storage);
    const snapshot = await loadIssueRuns(connection, workspace, issue.id);
    if (prior && prior.outcome !== 'rejected' &&
        (!retry || !canRetry(prior, snapshot.issue, snapshot.runs, snapshot.active) ||
        prior.agentId !== target.agentId || prior.runtimeId !== target.runtimeId)) {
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
    const [devices, agentResponse, currentIssue] = await Promise.all([
      loadDevices(connection, workspace, userId),
      connection.request('/api/agents/' + encodeURIComponent(target.agentId), 'GET', workspace.slug),
      getIssue(connection, workspace, issue.id),
    ]);
    const runtime = devices.runtimes.find((item) => item.id === target.runtimeId);
    const agent = devices.agents.find((item) => item.id === target.agentId);
    const freshAgent = readAgent(object(agentResponse), workspace, userId);
    if (!runtime?.selectable || !agent?.callable || agent.runtimeId !== target.runtimeId ||
        freshAgent.id !== target.agentId || !freshAgent.callable || freshAgent.runtimeId !== target.runtimeId) {
      throw new DispatchError('binding');
    }
    if (runtime.status !== 'online') throw new DispatchError('offline');
    if (!unassigned(currentIssue) || currentIssue.revision !== revision) throw new DispatchError('issueChanged');
    if (!foreground()) throw new DispatchError('offline');

    const intent: Intent = prior?.outcome === 'unconfirmed' ? prior : {
      ...target, before: snapshot.runs.map((run) => run.id), revision, outcome: 'unconfirmed', reason: '',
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
      if (error instanceof AuthError &&
          (error.kind === 'forbidden' || error.kind === 'missing' || error.kind === 'conflict' ||
           error.kind === 'signedOut' || error.kind === 'rateLimit')) {
        if (prior?.outcome !== 'unconfirmed') {
          await saveIntent(storage, { ...intent, outcome: 'rejected', reason: error.kind });
        }
        throw error;
      }
      return intent;
    }
    if (outcome !== intent) await saveIntent(storage, outcome);
    return outcome;
  } finally {
    submitting.delete(key);
  }
}
