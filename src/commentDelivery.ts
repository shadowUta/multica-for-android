import { AuthError, object } from './auth.ts';
import { allowsCommentReceipts } from './commentDeployment.ts';
import { issuePath } from './issues.ts';
import type { SessionStorage } from './session.ts';
import { readPreviewMember } from './workflowPreviews.ts';
import { requiredString, type Workspace, type WorkspaceConnection } from './workspaces.ts';

type Draft = { content: string; parentId: string | null };
export type CommentAttempt = Draft & { scope: string; key: string };

export type CommentDelivery = {
  origin: string;
  workspace: Workspace;
  connection: WorkspaceConnection;
  userId: string;
  issueId: string;
  issueProjectId: string | null;
  key: string;
  storage: SessionStorage;
  // Only a service that enforces membership on the write itself may supply this.
  submit?: (draft: Draft, key: string) => Promise<unknown>;
};

const inFlight = new Set<string>();
const validKey = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const absentReceipt = 'no comment has been posted with this Idempotency-Key';

function receiptPath(scope: CommentDelivery, parentId: Draft['parentId']) {
  return issuePath(scope.issueId) + '/comments/idempotent' +
    (parentId === null ? '' : '?parent_id=' + encodeURIComponent(parentId));
}

function assertAllowed(scope: CommentDelivery) {
  if (!allowsCommentReceipts(scope.origin, scope.workspace.id)) throw new AuthError('forbidden');
}

function validDraft(draft: Draft) {
  return typeof draft.content === 'string' && !!draft.content.trim() &&
    draft.content.length <= 8000 && !draft.content.includes('\0') &&
    (draft.parentId === null || (typeof draft.parentId === 'string' && /^[A-Za-z0-9_-]+$/.test(draft.parentId)));
}

export function sameCommentDraft(left: Draft, right: Draft) {
  return left.content === right.content && left.parentId === right.parentId;
}

async function save(scope: CommentDelivery, attempts: CommentAttempt[]) {
  try {
    await scope.storage.write(JSON.stringify(attempts.length ? attempts : null));
  } catch {
    throw new AuthError('storage');
  }
}

async function locked<T>(scope: CommentDelivery, operation: () => Promise<T>) {
  assertAllowed(scope);
  if (inFlight.has(scope.key)) throw new AuthError('conflict');
  inFlight.add(scope.key);
  try {
    return await operation();
  } finally {
    inFlight.delete(scope.key);
  }
}

export async function readCommentAttempts(scope: CommentDelivery): Promise<CommentAttempt[]> {
  assertAllowed(scope);
  try {
    const stored = await scope.storage.read();
    const value: unknown = stored === null ? null : JSON.parse(stored);
    if (value === null) return [];
    // 0.4.17 stored one unconfirmed operation per issue.
    const entries = Array.isArray(value) ? value : [value];
    const keys = new Set<string>();
    return entries.map((entry: unknown) => {
      const item = object(entry);
      const attempt = { scope: item.scope, key: item.key, content: item.content, parentId: item.parentId } as CommentAttempt;
      if (attempt.scope !== scope.key || typeof attempt.key !== 'string' ||
          !validKey.test(attempt.key) || keys.has(attempt.key) || !validDraft(attempt)) throw new AuthError('storage');
      keys.add(attempt.key);
      return attempt;
    });
  } catch {
    throw new AuthError('storage');
  }
}

export async function verifyCommentMember(scope: CommentDelivery) {
  const { role } = await readPreviewMember(scope.connection, scope.workspace, scope.userId);
  if (role !== 'owner' && role !== 'admin' && role !== 'member') throw new AuthError('forbidden');
}

function readReceipt(response: unknown, scope: CommentDelivery, attempt: CommentAttempt) {
  const row = object(response);
  if (row.issue_id !== scope.issueId || row.author_type !== 'member' || row.author_id !== scope.userId ||
      row.parent_id !== attempt.parentId || row.content !== attempt.content || row.type !== 'comment' ||
      row.deleted_at || (row.workspace_id !== undefined && row.workspace_id !== scope.workspace.id)) {
    throw new AuthError('protocol');
  }
  return requiredString(row.id);
}

function verifiedOutcome(scope: CommentDelivery, attempt: CommentAttempt, id: string) {
  return {
    id,
    acknowledge: () => locked(scope, async () => {
      const attempts = await readCommentAttempts(scope);
      const remaining = attempts.filter((entry) => entry.key !== attempt.key);
      if (remaining.length !== attempts.length) await save(scope, remaining);
    }),
  };
}

export function sendComment(
  scope: CommentDelivery, draft: Draft, makeKey: () => string, prepare: () => Promise<void>, current: () => boolean,
) {
  return locked(scope, async () => {
    const submit = scope.submit;
    if (!submit) throw new AuthError('forbidden');
    const attempts = await readCommentAttempts(scope);
    if (attempts.some((entry) => sameCommentDraft(entry, draft))) return { kind: 'pending' } as const;
    if (!validDraft(draft)) throw new AuthError('request');
    await prepare();
    if (!current()) throw new AuthError('sessionChange');
    const attempt = { content: draft.content, parentId: draft.parentId, scope: scope.key, key: makeKey() };
    if (!validKey.test(attempt.key) || attempts.some((entry) => entry.key === attempt.key)) throw new AuthError('protocol');
    try {
      await scope.connection.request(receiptPath(scope, attempt.parentId), 'GET',
        scope.workspace.slug, undefined, undefined, attempt.key);
      throw new AuthError('protocol');
    } catch (error) {
      if (!(error instanceof AuthError) || error.kind !== 'missing' ||
          object(error.http?.body).error !== absentReceipt) throw error;
    }
    if (!current()) throw new AuthError('sessionChange');
    await save(scope, [...attempts, attempt]);
    if (!current()) {
      await save(scope, attempts);
      throw new AuthError('sessionChange');
    }

    try {
      const response = await submit({ content: attempt.content, parentId: attempt.parentId }, attempt.key);
      const id = readReceipt(response, scope, attempt);
      // Keep the operation until its view has reconciled the draft. A closed
      // view or killed process can still recover it through the original key.
      return { kind: 'sent', ...verifiedOutcome(scope, attempt, id) } as const;
    } catch {
      return { kind: 'pending' } as const;
    }
  });
}

export function recoverComment(
  scope: CommentDelivery, key: string, verifyIssue: () => Promise<void>, current: () => boolean,
) {
  return locked(scope, async () => {
    const attempt = (await readCommentAttempts(scope)).find((entry) => entry.key === key);
    if (!attempt) return undefined;
    await verifyCommentMember(scope);
    await verifyIssue();
    if (!current()) throw new AuthError('sessionChange');
    let replayed = false;
    const response = await scope.connection.request(receiptPath(scope, attempt.parentId), 'GET',
      scope.workspace.slug, undefined, (headers) => { replayed = headers?.get('Idempotent-Replayed') === 'true'; }, attempt.key);
    if (!replayed) throw new AuthError('protocol');
    const id = readReceipt(response, scope, attempt);
    await verifyIssue();
    if (!current()) throw new AuthError('sessionChange');
    return verifiedOutcome(scope, attempt, id);
  });
}
