import { AuthError, object } from './auth.ts';
import { dispatchKey } from './dispatch.ts';
import { readChatSession } from './personal.ts';
import type { SessionStorage } from './session.ts';
import type { WorkspaceConnection, WorkspaceScope } from './workspaces.ts';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const receiptExists = 'submission_id was already accepted with a different payload';
const inFlight = new Set<string>();
export const chatMessageLimit = 8_000;

export function allowsChatDelivery(origin: string, workspaceId: string) {
  // A default APK has no approved write target.
  return /^https:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && uuid.test(workspaceId) &&
    origin === process.env.EXPO_PUBLIC_AETHERA42_CHAT_ORIGIN &&
    workspaceId === process.env.EXPO_PUBLIC_AETHERA42_CHAT_WORKSPACE;
}

type ChatScope = {
  origin: string;
  workspace: WorkspaceScope;
  userId: string;
  sessionId: string;
  connection: WorkspaceConnection;
  storageFor: (key: string) => SessionStorage;
};
export type ChatDeliveryResult = 'ready' | 'pending' | 'sent' | 'rejected' | 'receiptMissing' | 'receiptDenied';

export function makeChatDelivery({ origin, workspace, userId, sessionId, connection, storageFor }: ChatScope) {
  const key = 'chat.' + dispatchKey(origin, userId, workspace.id, sessionId);
  const storage = storageFor(key);
  const path = '/api/chat/sessions/' + sessionId + '/messages';

  function assertAllowed() {
    if (!allowsChatDelivery(origin, workspace.id) || !uuid.test(sessionId)) throw new AuthError('forbidden');
  }

  async function load() {
    assertAllowed();
    try {
      const raw = await storage.read();
      const value: unknown = raw === null ? null : JSON.parse(raw);
      if (value === null) return null;
      const row = object(value);
      if (row.scope === key && typeof row.id === 'string' && uuid.test(row.id)) return row.id;
    } catch {
      // Fail closed if the existing submission cannot be read.
    }
    throw new AuthError('storage');
  }

  async function save(id: string | null) {
    try {
      await storage.write(JSON.stringify(id === null ? null : { scope: key, id }));
    } catch {
      throw new AuthError('storage');
    }
  }

  async function locked(operation: () => Promise<ChatDeliveryResult>): Promise<ChatDeliveryResult> {
    assertAllowed();
    if (inFlight.has(key)) return 'pending';
    inFlight.add(key);
    try {
      return await operation();
    } finally {
      inFlight.delete(key);
    }
  }

  async function submit(content: string, createId: () => string, isCurrent: () => boolean) {
    return locked(async () => {
      if (await load()) return 'pending';
      if (!content.trim() || content.length > chatMessageLimit || content.includes('\0')) throw new AuthError('request');
      const session = await readChatSession(connection, workspace, userId, sessionId);
      if (!session.active) return 'rejected';
      if (!isCurrent()) return 'ready';
      const id = createId();
      if (!uuid.test(id)) throw new AuthError('storage');
      await save(id);
      if (!isCurrent()) {
        await save(null);
        return 'ready';
      }
      try {
        const receipt = object(await connection.request(path, 'POST', workspace.slug, { content, submission_id: id }));
        if (typeof receipt.message_id !== 'string' || !uuid.test(receipt.message_id) ||
            typeof receipt.task_id !== 'string' || !uuid.test(receipt.task_id) ||
            receipt.supports_queue !== true || typeof receipt.queued !== 'boolean') return 'pending';
      } catch (cause) {
        if (!chatSendRejected(cause)) return 'pending';
        await save(null);
        return 'rejected';
      }
      await save(null);
      return 'sent';
    });
  }

  async function reconcile(isCurrent: () => boolean) {
    return locked(async () => {
      const id = await load();
      if (!id) return 'ready';
      if (!isCurrent()) return 'pending';
      try {
        // The fixed server checks the authorized receipt before rejecting
        // empty content. This probe cannot enqueue a turn if the key is absent.
        await connection.request(path, 'POST', workspace.slug, { content: '', submission_id: id });
      } catch (cause) {
        const error = chatError(cause);
        if (error?.status === 409 && error.message === receiptExists) {
          await save(null);
          return 'sent';
        }
        if (error?.status === 400 && error.message === 'content is required') return 'receiptMissing';
        if (cause instanceof AuthError && ['signedOut', 'forbidden', 'missing'].includes(cause.kind)) return 'receiptDenied';
      }
      return 'pending';
    });
  }

  return { load, submit, reconcile };
}

function chatError(cause: unknown) {
  if (!(cause instanceof AuthError) || !cause.http) return undefined;
  const { status, body } = cause.http;
  if (!body || typeof body !== 'object' || !('error' in body) || typeof body.error !== 'string') return undefined;
  const reason = 'reason_code' in body ? body.reason_code : undefined;
  return { status, message: body.error, reason };
}

function chatSendRejected(cause: unknown) {
  const error = chatError(cause);
  if (!error) return false;
  const { status, message, reason } = error;
  return status === 401 || status === 403 || status === 404 ||
    (status === 400 && ['chat session is archived', 'content is required'].includes(message)) ||
    (status === 409 && (['chat session is archived', 'chat agent is archived', 'chat agent has no runtime'].includes(message) ||
      typeof reason === 'string'));
}
