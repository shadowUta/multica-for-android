import { AuthError, object } from './auth.ts';
import { allowsLocalStatusContract, localStatusPath, operationId } from './commentDeployment.ts';
import type { Issue } from './issues.ts';
import type { SessionStorage } from './session.ts';
import { readPreviewMember } from './workflowPreviews.ts';
import { requiredString, type Workspace, type WorkspaceConnection } from './workspaces.ts';

export type StatusDelivery = {
  origin: string;
  workspace: Workspace;
  connection: WorkspaceConnection;
  userId: string;
  issueId: string;
  key: string;
  storage: SessionStorage;
};

export type StatusPreview = {
  scope: string;
  operation: string;
  from: string;
  target: string;
  revision: number;
  workflowVersion: number;
  handler: string | null;
  queue: string[];
};

export type StatusOutcome =
  | { kind: 'sent'; preview: StatusPreview }
  | { kind: 'pending'; preview: StatusPreview }
  | { kind: 'none' };

type Binding = Pick<StatusDelivery, 'origin' | 'workspace' | 'issueId'>;

export function localStatusEnabled(scope?: Binding) {
  return !!scope && allowsLocalStatusContract(scope.origin, scope.workspace.id, scope.issueId);
}

function scopeId(scope: StatusDelivery) {
  if (!localStatusEnabled(scope) || !scope.userId || !scope.key) throw new AuthError('forbidden');
  return JSON.stringify([scope.origin, scope.userId, scope.workspace.id, scope.issueId, scope.key]);
}

function positiveInteger(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new AuthError('protocol');
  return value;
}

function validatedPlan(scope: StatusDelivery, row: Record<string, unknown>): StatusPreview {
  if (row.scope !== scopeId(scope) || typeof row.operation !== 'string' || !operationId.test(row.operation) ||
      row.from === row.target || !Array.isArray(row.queue)) throw new AuthError('protocol');
  const handler = row.handler === null ? null : requiredString(row.handler);
  const queue = row.queue.map(requiredString);
  // The lab edge schedules at most its selected handler.
  if (queue.length > 1 || (queue.length && queue[0] !== handler)) throw new AuthError('protocol');
  return { scope: row.scope, operation: row.operation, from: requiredString(row.from),
    target: requiredString(row.target), revision: positiveInteger(row.revision),
    workflowVersion: positiveInteger(row.workflowVersion), handler, queue };
}

export async function readPendingStatus(scope: StatusDelivery): Promise<StatusPreview | null> {
  scopeId(scope);
  try {
    const stored = await scope.storage.read();
    if (stored === null || stored === 'null') return null;
    return validatedPlan(scope, object(JSON.parse(stored)));
  } catch {
    throw new AuthError('storage');
  }
}

async function storePending(scope: StatusDelivery, plan: StatusPreview | null) {
  try {
    await scope.storage.write(JSON.stringify(plan));
  } catch {
    throw new AuthError('storage');
  }
}

async function requireMember(scope: StatusDelivery) {
  const { role } = await readPreviewMember(scope.connection, scope.workspace, scope.userId);
  if (!['owner', 'admin', 'member'].includes(role)) throw new AuthError('forbidden');
}

export async function previewLocalStatus(scope: StatusDelivery, issue: Pick<Issue, 'id' | 'status' | 'revision'>, target: string) {
  const identity = scopeId(scope);
  if (issue.id !== scope.issueId || !target.trim() || target === issue.status) throw new AuthError('request');
  positiveInteger(issue.revision);
  if (await readPendingStatus(scope)) throw new AuthError('conflict');
  await requireMember(scope);
  const reply = object(await scope.connection.request(localStatusPath + '/preview', 'POST', scope.workspace.slug,
    { kind: 'transition', target }));
  const snapshot = object(reply.preview);
  const draft = object(snapshot.draft);
  if (snapshot.issue !== issue.id || snapshot.workspace !== scope.workspace.id || snapshot.revision !== issue.revision ||
      snapshot.from !== issue.status || draft.kind !== 'transition' || draft.target !== target) {
    throw new AuthError('protocol');
  }
  return validatedPlan(scope, { scope: identity, operation: reply.operation, from: snapshot.from, target,
    revision: snapshot.revision, workflowVersion: snapshot.workflow_version, handler: snapshot.handler, queue: snapshot.queue });
}

const inFlight = new Set<string>();

async function withOperation(scope: StatusDelivery, execute: () => Promise<StatusOutcome>) {
  const id = scopeId(scope);
  if (inFlight.has(id)) throw new AuthError('conflict');
  inFlight.add(id);
  try {
    return await execute();
  } finally {
    inFlight.delete(id);
  }
}

function checkCurrent(current: () => boolean) {
  if (!current()) throw new AuthError('sessionChange');
}

function httpReason(error: unknown, status: number) {
  if (!(error instanceof AuthError) || error.http?.status !== status) return undefined;
  const body = error.http.body;
  return body && typeof body === 'object' && 'error' in body ? body.error : undefined;
}

async function receive(scope: StatusDelivery, plan: StatusPreview, action: 'confirm' | 'receipt') {
  const reply = object(await scope.connection.request(localStatusPath + '/' + action + '/' + plan.operation,
    action === 'confirm' ? 'POST' : 'GET', scope.workspace.slug));
  if (reply.kind !== 'transition' || reply.operation !== plan.operation || reply.actor !== scope.userId ||
      reply.workspace !== scope.workspace.id || reply.issue !== scope.issueId || reply.revision !== plan.revision + 1 ||
      reply.from !== plan.from || reply.workflow_version !== plan.workflowVersion || reply.status !== plan.target ||
      reply.handler !== plan.handler || !Array.isArray(reply.queue) || reply.queue.length !== plan.queue.length ||
      !reply.queue.every((id, index) => id === plan.queue[index])) throw new AuthError('protocol');
}

async function resolveOperation(scope: StatusDelivery, preview: StatusPreview, action: 'confirm' | 'receipt',
  current: () => boolean): Promise<StatusOutcome> {
  try {
    await receive(scope, preview, action);
  } catch (error) {
    const stale = httpReason(error, 409);
    if (stale === 'preview_expired' || stale === 'preview_changed' ||
        (action === 'confirm' && httpReason(error, 403) === 'member_required')) {
      // The lab checks for a committed receipt before returning a stale-plan response.
      await storePending(scope, null);
      throw error;
    }
    if (action === 'confirm' || httpReason(error, 404) === 'no_receipt') {
      return { kind: 'pending', preview };
    }
    throw error;
  }
  checkCurrent(current);
  await storePending(scope, null);
  return { kind: 'sent', preview };
}

export function confirmLocalStatus(scope: StatusDelivery, preview: StatusPreview, current: () => boolean) {
  return withOperation(scope, async () => {
    const plan = validatedPlan(scope, preview);
    const pending = await readPendingStatus(scope);
    if (pending) return { kind: 'pending', preview: pending };
    await requireMember(scope);
    checkCurrent(current);
    await storePending(scope, plan);
    if (!current()) {
      await storePending(scope, null);
      throw new AuthError('sessionChange');
    }
    return resolveOperation(scope, plan, 'confirm', current);
  });
}

export function recoverLocalStatus(scope: StatusDelivery, current: () => boolean) {
  return withOperation(scope, async () => {
    const pending = await readPendingStatus(scope);
    if (!pending) return { kind: 'none' };
    await requireMember(scope);
    checkCurrent(current);
    return resolveOperation(scope, pending, 'receipt', current);
  });
}
