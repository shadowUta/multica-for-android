import { AuthError, object } from './auth.ts';
import { readIssueRuns, type Run } from './issues.ts';
import type { IssueWriteScope } from './issueMutations.ts';
import type { SessionStorage } from './session.ts';
import { readPreviewMember } from './workflowPreviews.ts';

export type RunCommand = 'cancel' | 'rerun';
export type RunCommandScope = IssueWriteScope & { issueId: string; runId: string; key: string; storage: SessionStorage };
type Attempt = { command: RunCommand; previous: string[]; receipt?: string };
export type RunCommandJournal = (issue: string, run: string) => Pick<RunCommandScope, 'key' | 'storage'>;
const cancellable = new Set(['queued', 'dispatched', 'running', 'waiting_local_directory', 'deferred']);
export function canCancelRun(status: string) { return cancellable.has(status); }
const locks = new Set<string>();
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id);

export async function readRunCommand(storage: SessionStorage): Promise<Attempt | null> {
  try {
    const saved = await storage.read();
    const value = saved && JSON.parse(saved);
    if (value === null) return null;
    if (!value || !['rerun', 'cancel'].includes(value.command) || !Array.isArray(value.previous) ||
        !value.previous.every(validId) || value.receipt !== undefined && !validId(value.receipt)) throw new Error();
    return value;
  } catch { throw new AuthError('storage'); }
}

async function store(storage: SessionStorage, value: Attempt | null) {
  try { await storage.write(JSON.stringify(value)); } catch { throw new AuthError('storage'); }
}

function related(scope: RunCommandScope, runs: Run[]) {
  return runs.filter((run) => run.rerunOf === scope.runId && run.originatorId === scope.userId);
}

export async function runCommand(scope: RunCommandScope, command: RunCommand | 'check' | 'close',
  verify: () => Promise<void>, current: () => boolean) {
  const { connection, workspace, userId, issueId, runId, key, storage } = scope;
  if (!validId(runId) || !validId(issueId)) throw new AuthError('protocol');
  if (locks.has(key)) throw new AuthError('conflict');
  locks.add(key);
  try {
    const attempt = await readRunCommand(storage);
    if (attempt || command === 'check' || command === 'close') {
      if (!attempt) return { pending: false };
      await verify();
      const { runs } = await readIssueRuns(connection, workspace, issueId);
      if (!current()) throw new AuthError('sessionChange');
      const matches = attempt.command === 'cancel' ? runs.filter((run) => run.id === runId && run.status === 'cancelled') :
        related(scope, runs).filter((run) => attempt.receipt ? run.id === attempt.receipt : !attempt.previous.includes(run.id));
      if (matches.length !== 1) {
        if (command !== 'close' || matches.length > 0 || attempt.receipt) return { pending: true, canClose: !attempt.receipt && !matches.length };
        await store(storage, null);
        return { pending: false };
      }
      await store(storage, null);
      return { pending: false, id: matches[0].id };
    }
    const member = await readPreviewMember(connection, workspace, userId);
    if (!['owner', 'admin', 'member'].includes(member.role)) throw new AuthError('forbidden');
    const before = await readIssueRuns(connection, workspace, issueId);
    const source = before.runs.find((run) => run.id === runId);
    if (!source || command === 'cancel' && !canCancelRun(source.status)) throw new AuthError('conflict');
    await verify();
    if (!current()) throw new AuthError('sessionChange');
    const record: Attempt = { command, previous: command === 'rerun' ? related(scope, before.runs).map((run) => run.id) : [] };
    await store(storage, record);
    if (!current()) { await store(storage, null); throw new AuthError('sessionChange'); }
    try {
      const row = object(await connection.request('/api/tasks/' + runId + '/' + command, 'POST', workspace.slug));
      if (row.workspace_id !== workspace.id || row.issue_id !== issueId || !validId(row.id) || row.agent_id !== source.agentId) {
        return { pending: true };
      }
      if (command === 'cancel' ? row.id !== runId || row.status !== 'cancelled' :
          row.id === runId || row.attribution == null || object(row.attribution).rerun_of_task_id !== runId) return { pending: true };
      record.receipt = row.id;
      await store(storage, record);
    } catch (error) {
      if (error instanceof AuthError && ['forbidden', 'missing', 'signedOut'].includes(error.kind)) {
        await store(storage, null);
        throw error;
      }
      if (error instanceof AuthError && error.kind === 'request' && error.http?.status === 400) {
        await store(storage, null);
        throw error;
      }
      return { pending: true };
    }
    if (!current()) throw new AuthError('sessionChange');
    await verify();
    const { runs } = await readIssueRuns(connection, workspace, issueId);
    if (!current()) throw new AuthError('sessionChange');
    const fresh = runs.find((run) => run.id === record.receipt && (command === 'cancel' ? run.status === 'cancelled' :
      run.rerunOf === runId));
    if (!fresh) return { pending: true };
    await store(storage, null);
    return { pending: false, id: fresh.id };
  } finally { locks.delete(key); }
}
