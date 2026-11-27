import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError } from '../src/auth.ts';
import { makeChatDelivery } from '../src/chatDelivery.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const origin = 'https://127.0.0.1:19485';
const workspace = { id: '42202611-2700-4000-8000-000000000042', slug: 'workspace' };
const sessionId = '10000000-0000-4000-8000-000000000001';
const submitId = '20000000-0000-4000-8000-000000000002';
const alternateId = '30000000-0000-4000-8000-000000000003';
const scope = { origin, workspace, sessionId, userId: 'member' };
const active = () => true;
const conflict = 'submission_id was already accepted with a different payload';

function testDelivery() {
  process.env.EXPO_PUBLIC_AETHERA42_CHAT_ORIGIN = origin;
  process.env.EXPO_PUBLIC_AETHERA42_CHAT_WORKSPACE = workspace.id;
  const saved = new Map<string, string>();
  const posted: object[] = [];
  let writeFails = false;
  let answer: () => unknown = () => ({
    message_id: alternateId, task_id: sessionId, supports_queue: true, queued: false,
  });
  const connection = {
    request: async (_path, method, slug, body) => {
      assert.equal(slug, workspace.slug);
      if (method === 'GET') return {
        id: sessionId, workspace_id: workspace.id, creator_id: 'member', status: 'active',
        title: 'Synthetic', updated_at: '2026-11-27T00:00:00Z', unread_count: 0,
      };
      assert.ok([...saved.values()].some((item) => item.includes(submitId)));
      assert.ok(body);
      posted.push(body);
      return answer();
    },
  } satisfies Pick<WorkspaceConnection, 'request'>;
  const make = (override: Partial<typeof scope> = {}) => makeChatDelivery({
    ...scope, ...override, connection: connection as WorkspaceConnection,
    storageFor: (key) => ({
      read: async () => saved.get(key) ?? null,
      write: async (value) => { if (writeFails) throw new Error('secure storage'); saved.set(key, value); },
    }),
  });
  return { make, saved, posted, setAnswer: (next: typeof answer) => { answer = next; },
    failWrite: () => { writeFails = true; } };
}

test('writes the original scope and ID before posting once and never stores plaintext', async () => {
  const { make, setAnswer, posted, saved } = testDelivery();
  setAnswer(() => { throw new AuthError('network'); });
  const delivery = make();
  const send = delivery.submit('original text', () => submitId, active);
  assert.equal(await make().submit('double tap', () => alternateId, active), 'pending');
  assert.equal(await send, 'pending');
  assert.deepEqual(posted, [{ content: 'original text', submission_id: submitId }]);
  assert.ok(![...saved.values()].some((item) => item.includes('original text')));
  assert.equal(await make().load(), submitId);
  assert.equal(await make({ userId: 'guest' }).load(), null);
  assert.equal(await make({ sessionId: alternateId }).load(), null);
  await assert.rejects(make({ workspace: { ...workspace, id: alternateId } }).load(), new AuthError('forbidden'));
});

test('reopens the original ID and probes with no text even after denial and an absent receipt', async () => {
  const { make, setAnswer, posted } = testDelivery();
  setAnswer(() => { throw new AuthError('network'); });
  assert.equal(await make().submit('original text', () => submitId, active), 'pending');
  setAnswer(() => { throw new AuthError('request', { status: 400, body: { error: 'content is required' } }); });
  assert.equal(await make().reconcile(active), 'receiptMissing');
  assert.equal(await make().submit('must not resend', () => alternateId, active), 'pending');
  setAnswer(() => { throw new AuthError('forbidden'); });
  assert.equal(await make().reconcile(active), 'receiptDenied');
  assert.equal(await make().load(), submitId);
  setAnswer(() => { throw new AuthError('conflict', { status: 409, body: { error: conflict } }); });
  assert.equal(await make().reconcile(active), 'sent');
  assert.equal(await make().load(), null);
  assert.deepEqual(posted, [
    { content: 'original text', submission_id: submitId },
    ...Array.from({ length: 3 }, () => ({ content: '', submission_id: submitId })),
  ]);
});

test('handles online acceptance, explicit refusal and local preconditions', async () => {
  const { make, setAnswer, posted, failWrite } = testDelivery();
  assert.equal(await make().submit('text', () => submitId, active), 'sent');
  assert.equal(await make().load(), null);
  setAnswer(() => {
    throw new AuthError('forbidden', { status: 403, body: { error: 'invocation denied', reason_code: 'invocation_not_allowed' } });
  });
  assert.equal(await make().submit('text', () => submitId, active), 'rejected');
  assert.equal(await make().load(), null);
  assert.equal(await make().submit('text', () => submitId, () => false), 'ready');
  failWrite();
  await assert.rejects(make().submit('text', () => submitId, active), new AuthError('storage'));
  assert.equal(posted.length, 2);
});
