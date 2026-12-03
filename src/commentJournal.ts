import { AuthError, httpsOrigin, object } from './auth.ts';
import { allowsLocalCommentContract, operationId } from './commentDeployment.ts';
import type { CommentDelivery } from './commentDelivery.ts';

export type Draft = { content: string; parentId: string | null; steerTaskIds?:string[] };
export type SavedCommentDraft = Draft & { version: string };
export type CommentAttempt = Draft & {
  scope: string; key: string; previewRevision?: number; draftVersion?: string; denied?: true;
};
type Journal = { attempts: CommentAttempt[]; drafts: SavedCommentDraft[] };

export function usesLocalContract(scope?: CommentDelivery) {
  return !!scope && allowsLocalCommentContract(scope.origin, scope.workspace.id, scope.issueId);
}

export function assertAllowed(scope: CommentDelivery) {
  if (httpsOrigin(scope.origin) !== scope.origin || !scope.key ||
      ![scope.userId, scope.issueId, scope.workspace.id, scope.workspace.slug].every((id) => /^[A-Za-z0-9_-]+$/.test(id))) {
    throw new AuthError('forbidden');
  }
}

function validEditorText(draft: Draft) {
  return typeof draft.content === 'string' && draft.content.length <= 8000 && !draft.content.includes('\0') &&
    (draft.parentId === null || (typeof draft.parentId === 'string' && /^[A-Za-z0-9_-]+$/.test(draft.parentId)));
}

export function validDraft(draft: Draft) {
  return validEditorText(draft) && !!draft.content.trim();
}

export function sameCommentDraft(left: Draft, right: Draft) {
  return left.content === right.content && left.parentId === right.parentId;
}

function readAttempt(scope: CommentDelivery, value: unknown): CommentAttempt {
  const item = object(value);
  const attempt = { scope: item.scope, key: item.key, content: item.content, parentId: item.parentId } as CommentAttempt;
  if(item.steerTaskIds!==undefined){
    if(usesLocalContract(scope) || !Array.isArray(item.steerTaskIds) || !item.steerTaskIds.every(id=>typeof id==='string'&&/^[A-Za-z0-9_-]+$/.test(id)))throw new AuthError('storage');
    attempt.steerTaskIds=item.steerTaskIds;
  }
  if (item.scope !== scope.key || typeof item.key !== 'string' || !operationId.test(item.key) || !validDraft(attempt)) {
    throw new AuthError('storage');
  }
  if (usesLocalContract(scope)) {
    if (!Number.isSafeInteger(item.previewRevision) || Number(item.previewRevision) < 0) throw new AuthError('storage');
    attempt.previewRevision = Number(item.previewRevision);
    if (item.denied !== undefined) {
      if (item.denied !== true) throw new AuthError('storage');
      attempt.denied = true;
    }
  } else if (item.previewRevision !== undefined || item.denied !== undefined) {
    throw new AuthError('storage');
  }
  if (item.draftVersion !== undefined) {
    if (typeof item.draftVersion !== 'string' || !operationId.test(item.draftVersion)) throw new AuthError('storage');
    attempt.draftVersion = item.draftVersion;
  }
  return attempt;
}

function readDraft(value: unknown): SavedCommentDraft {
  const item = object(value);
  const draft = { content: item.content, parentId: item.parentId, version: item.version } as SavedCommentDraft;
  if (!validEditorText(draft) || typeof draft.version !== 'string' || !operationId.test(draft.version)) {
    throw new AuthError('storage');
  }
  return draft;
}

async function load(scope: CommentDelivery): Promise<Journal> {
  try {
    const stored = await scope.storage.read();
    const value: unknown = stored === null ? null : JSON.parse(stored);
    if (value === null) return { attempts: [], drafts: [] };
    const journal = !Array.isArray(value) ? object(value) : undefined;
    const local = usesLocalContract(scope);
    const hasDrafts = journal && 'drafts' in journal;
    if (hasDrafts && (journal.scope !== scope.key || !Array.isArray(journal.drafts) ||
        !Array.isArray(journal.attempts))) throw new AuthError('storage');
    // Older releases stored an array of attempts, or a single attempt in 0.4.17.
    const rows: unknown[] = hasDrafts ? journal.attempts as unknown[] : Array.isArray(value) ? value : [value];
    const attempts = rows.map((row) => readAttempt(scope, row));
    if (new Set(attempts.map((a) => a.key)).size !== attempts.length) throw new AuthError('storage');
    const drafts = new Map<string | null, SavedCommentDraft>();
    if (hasDrafts) {
      for (const row of journal.drafts as unknown[]) {
        const draft = readDraft(row);
        if (drafts.has(draft.parentId)) throw new AuthError('storage');
        drafts.set(draft.parentId, draft);
      }
    } else if (local) {
      // The most recent attempt for each editor is its only surviving draft on upgrade.
      for (const { parentId, content, key } of attempts) drafts.set(parentId, { parentId, content, version: key });
    }
    return { attempts, drafts: [...drafts.values()] };
  } catch {
    throw new AuthError('storage');
  }
}

// Serialize only local storage operations. An edit can be saved during a network request.
const changes = new Map<string, Promise<void>>();
function change(scope: CommentDelivery, edit: (journal: Journal) => void) {
  assertAllowed(scope);
  const write = (changes.get(scope.key) ?? Promise.resolve()).then(async () => {
    const journal = await load(scope);
    edit(journal);
    const value = journal.drafts.length || (usesLocalContract(scope) && journal.attempts.length)
      ? { scope: scope.key, ...journal } : journal.attempts.length ? journal.attempts : null;
    try {
      await scope.storage.write(JSON.stringify(value));
    } catch {
      throw new AuthError('storage');
    }
  });
  const settled = write.catch(() => {});
  changes.set(scope.key, settled);
  return write.finally(() => { if (changes.get(scope.key) === settled) changes.delete(scope.key); });
}

export async function readCommentAttempts(scope: CommentDelivery) {
  assertAllowed(scope);
  await changes.get(scope.key);
  return (await load(scope)).attempts;
}

export async function readCommentDraft(scope: CommentDelivery, parentId: string | null) {
  assertAllowed(scope);
  await changes.get(scope.key);
  return (await load(scope)).drafts.find((draft) => draft.parentId === parentId);
}

export async function saveCommentDraft(scope: CommentDelivery, draft: SavedCommentDraft) {
  readDraft(draft);
  return change(scope, (journal) => {
    journal.drafts = journal.drafts.filter((entry) => entry.parentId !== draft.parentId);
    if (draft.content) journal.drafts.push(draft);
  });
}

export function replaceCommentAttempts(scope: CommentDelivery, attempts: CommentAttempt[],
  options: { sending?: CommentAttempt; acknowledged?: CommentAttempt } = {}) {
  return change(scope, (journal) => {
    journal.attempts = attempts;
    const { sending, acknowledged } = options;
    if (sending && (sending.draftVersion || usesLocalContract(scope))) {
      const draft = journal.drafts.find((entry) => entry.parentId === sending.parentId);
      const version = sending.draftVersion ?? sending.key;
      if (draft && (!sameCommentDraft(draft, sending) || draft.version !== version)) throw new AuthError('conflict');
      if (!draft) {
        if (version !== sending.key) throw new AuthError('conflict');
        journal.drafts.push({ content: sending.content, parentId: sending.parentId, version });
      }
    }
    if (acknowledged) {
      journal.drafts = journal.drafts.filter((entry) => !sameCommentDraft(entry, acknowledged) ||
        entry.version !== (acknowledged.draftVersion ?? acknowledged.key));
    }
  });
}
