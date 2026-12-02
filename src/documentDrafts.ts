import { AuthError, object } from './auth.ts';
import { dispatchKey } from './dispatch.ts';
import type { DocumentBody } from './documents.ts';
import type { SessionStorage } from './session.ts';

export type BodyDraft = { base: DocumentBody; title: string; content: string };
export type ReplacementDraft = { kind: 'replace'; original: string; replacement: string; all: boolean };
type Record = { kind: 'createTitle'; title: string; pending?: boolean } | ReplacementDraft | { kind: 'body'; draft: BodyDraft; merge?: BodyDraft };
type Pending = { value: Record | null; flushing: Promise<void> };
const writes = new Map<string, Pending>();

function bodyDraft(value: unknown, docId: string): BodyDraft {
  const row = object(value);
  const base = object(row.base);
  if (base.id !== docId || typeof base.revision !== 'number' || !Number.isSafeInteger(base.revision) || base.revision <= 0 ||
      typeof base.title !== 'string' || typeof base.content !== 'string' ||
      (base.folder !== null && typeof base.folder !== 'string') || typeof row.title !== 'string' ||
      typeof row.content !== 'string') throw new AuthError('storage');
  return { base: { id: docId, revision: base.revision, title: base.title, content: base.content, folder: base.folder },
    title: row.title, content: row.content };
}

export function documentDrafts(storageFor: (key: string) => SessionStorage, origin: string, user: string, workspace: string, docId: string) {
  const key = 'docs.' + dispatchKey(origin, user, workspace, docId);
  const storage = storageFor(key);
  return {
    async read(): Promise<Record | null> {
      try {
        await writes.get(key)?.flushing;
        const raw = await storage.read();
        if (raw === null) return null;
        const decoded: unknown = JSON.parse(raw);
        if (decoded === null) return null;
        const row = object(decoded);
        if (row.kind === 'createTitle' && typeof row.title === 'string') {
          if (row.pending !== undefined && typeof row.pending !== 'boolean') throw new AuthError('storage');
          return { kind: 'createTitle', title: row.title, ...(row.pending === true && { pending: true }) };
        }
        if (row.kind === 'body') return { kind: 'body', draft: bodyDraft(row.draft, docId),
          ...(row.merge !== undefined && { merge: bodyDraft(row.merge, docId) }) };
        if (row.kind === 'replace' && typeof row.original === 'string' && typeof row.replacement === 'string' && typeof row.all === 'boolean') {
          return { kind: 'replace', original: row.original, replacement: row.replacement, all: row.all };
        }
        throw new Error();
      } catch { throw new AuthError('storage'); }
    },
    write(value: Record | null): Promise<void> {
      const pending = writes.get(key);
      if (pending) { pending.value = value; return pending.flushing; }
      const next = { value, flushing: Promise.resolve() };
      writes.set(key, next);
      next.flushing = Promise.resolve().then(async () => {
        try {
          let snapshot;
          do {
            snapshot = next.value;
            await storage.write(JSON.stringify(snapshot));
          } while (snapshot !== next.value);
        } catch { throw new AuthError('storage'); }
        finally { writes.delete(key); }
      });
      return next.flushing;
    },
  };
}
export type DocJournal = ReturnType<typeof documentDrafts>;
