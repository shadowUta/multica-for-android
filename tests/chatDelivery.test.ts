import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { AuthError } from '../src/auth.ts';
import { ChatFileAccessUnconfirmed, displayChatBody, makeChatDelivery, messageWithFile, messageWithFiles } from '../src/chatDelivery.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const origin = 'https://workspace.example.invalid';
const workspace = { id: '42202611-2700-4000-8000-000000000042', slug: 'workspace' };
const sessionId = '10000000-0000-4000-8000-000000000001';
const first = '20000000-0000-4000-8000-000000000002';
const second = '30000000-0000-4000-8000-000000000003';
const scope = { origin, workspace, sessionId, userId: 'member' };
const active = () => true;

test('receipt recovery clears only the original draft version before dropping its durable send record',async()=>{
  const server=testDelivery();
  const original={...submission('Original text'),draftVersion:second};
  const retired:string[]=[];
  const clear=async(version:string)=>{
    assert.equal((await server.make().load())[0].draftVersion,second);
    retired.push(version);
  };
  server.setAnswer(fail(lost));
  assert.equal(await server.make().submit({...original,clearDraft:clear}),'pending');
  assert.deepEqual(retired,[]);
  assert.ok(![...server.saved.values()].some(v=>v.includes('Original text')));
  server.setAnswer(fail(absent));
  assert.equal(await server.make().reconcile(first,active,original.fingerprint,clear),'receiptMissing');
  assert.deepEqual(retired,[second]);
  assert.equal(await server.make().retry(first,'Changed text',original.fingerprint,active,clear),'retryMismatch');
  server.setAnswer(fail(found));
  assert.equal(await server.make().reconcile(first,active,original.fingerprint,clear),'sent');
  assert.deepEqual(retired,[second,second]);
  assert.deepEqual(await server.make().load(),[]);
  assert.deepEqual(server.posted,[{content:'Original text',submission_id:first},{content:'',submission_id:first},{content:'',submission_id:first}]);
});

test('chat uploads recheck this session’s file-access capability before transferring bytes', async () => {
  let access: string | null = null, sends = 0;
  const connection: WorkspaceConnection = {
    authenticateSocket: () => {},
    downloadAttachment: async () => { throw Error('unexpected download'); },
    downloadAttachmentFile: async () => { throw Error('unexpected download'); },
    request: async (_path, _method, _slug, _body, readHeaders) => {
      readHeaders?.({ get: name => name === 'X-Multica-Chat-File-Access' ? access : null });
      return { id: sessionId, creator_id: 'member', workspace_id: workspace.id, status: 'active', updated_at: 'now', unread_count: 0 };
    },
    canUploadAttachment: () => true,
    uploadAttachment: async (_workspace, _target, file) => { sends++; return file; },
  };
  const delivery = makeChatDelivery({ ...scope, connection, storageFor: () => ({ read: async () => null, write: async () => {} }) });
  const file = { id: 'local', mime: 'text/plain', size: 12, name: 'shared.txt' };
  const signal = new AbortController().signal;
  await assert.rejects(delivery.upload(file, signal, active), ChatFileAccessUnconfirmed);
  assert.equal(sends, 0);
  await delivery.upload(file, signal, active, true);
  access = 'session-v1';
  await delivery.upload(file, signal, active);
  assert.equal(sends, 2);
  access = null;
  await assert.rejects(delivery.upload(file, signal, active), ChatFileAccessUnconfirmed);
  assert.equal(sends, 2);
});
const accepted = { message_id: second, task_id: sessionId, supports_queue: true, queued: false };
const absent = new AuthError('request', { status: 400, body: { error: 'content is required' } });
const found = new AuthError('conflict', {
  status: 409, body: { error: 'submission_id was already accepted with a different payload' },
});
const invokeDenied = new AuthError('forbidden', {
  status: 403, body: { error: 'invocation denied', reason_code: 'invocation_not_allowed' },
});
const viewDenied = new AuthError('forbidden', { status: 403, body: { error: 'you do not have access to this agent' } });
const lost = new AuthError('network');
const fail = (error: AuthError) => () => { throw error; };

function testDelivery() {
  const saved = new Map<string, string>();
  const posted: object[] = [];
  const denied: string[] = [];
  let writeFails = false;
  let fileMessages: object[] = [];
  let answer: () => unknown = () => accepted;
  const connection = {
    request: async (_path, method, slug, body) => {
      assert.equal(slug, workspace.slug);
      if (method === 'GET' && _path.includes('/messages/page?')) return { messages: fileMessages, limit: 20, has_more: false };
      if (method === 'GET') return {
        id: sessionId, workspace_id: workspace.id, creator_id: 'member', status: 'active',
        title: 'Synthetic', updated_at: '2026-11-27T00:00:00Z', unread_count: 0,
      };
      assert.ok(body && 'submission_id' in body);
      assert.ok([...saved.values()].some((item) => item.includes(String(body.submission_id))));
      posted.push(body);
      return answer();
    },
    canUploadAttachment: () => true,
    uploadAttachment: async () => { throw new Error('Only pre-uploaded file IDs expected'); },
    downloadAttachment: async () => { throw new Error('Unexpected download'); },
    downloadAttachmentFile: async () => { throw new Error('Unexpected download'); },
    authenticateSocket: () => {},
  } satisfies WorkspaceConnection;
  const make = (override: Partial<typeof scope> = {}) => makeChatDelivery({
    ...scope, ...override, connection,
    onViewDenied: (kind) => denied.push(kind),
    storageFor: (key) => ({
      read: async () => saved.get(key) ?? null,
      write: async (value) => { if (writeFails) throw new Error('secure storage'); saved.set(key, value); },
    }),
  });
  return { make, saved, posted, denied, setAnswer: (next: typeof answer) => { answer = next; },
    setFileMessages: (messages: object[]) => { fileMessages = messages; },
    failWrite: () => { writeFails = true; } };
}

test('file-only sends require a nonempty safe Markdown reference and honor the actual bound IDs', async () => {
  const { make, setAnswer, posted } = testDelivery();
  const file = { id: second, name: 'report [final].txt' };
  const content = messageWithFile('', file);
  assert.equal(content, `[report \\[final\\].txt](/api/attachments/${second}/download)`);
  assert.equal(messageWithFile('  Delivery  ', file), 'Delivery\n\n' + content);
  const message = { role: 'user', kind: '', attachments: [file], content };
  assert.equal(displayChatBody(message), '');
  assert.equal(displayChatBody({ ...message, content: 'Delivery\n\n' + content }), 'Delivery');
  assert.equal(displayChatBody({ ...message, attachments: [] }), content);
  assert.equal(displayChatBody({ ...message, content: 'Read ' + content }), 'Read ' + content);
  setAnswer(() => ({ ...accepted, attachment_ids: [] }));
  assert.equal(await make().submit({ ...submission(content), attachmentIds: [second] }), 'attachmentsMissing');
  assert.deepEqual(posted, [{ content, submission_id: first, attachment_ids: [second] }]);
  assert.deepEqual(await make().load(), []);
});

test('after a lost attachment send, checks the original receipt and scoped message binding without resubmitting the body', async () => {
  const { make, setAnswer, setFileMessages, posted } = testDelivery();
  const file = { id: second, name: 'draft.md' };
  const content = messageWithFile('Review', file);
  const send = { ...submission(content), attachmentIds: [second] };
  setAnswer(fail(lost));
  assert.equal(await make().submit(send), 'pending');
  assert.deepEqual((await make().load())[0].attachmentIds, [second]);
  setAnswer(fail(found));
  setFileMessages([{ id: first, role: 'user', content, created_at: '2026-11-29T12:00:00Z', chat_session_id: sessionId,
    attachments: [{ id: second, workspace_id: workspace.id, chat_session_id: sessionId, chat_message_id: first,
      content_type: 'text/plain', filename: file.name, size_bytes: 8 }] }]);
  assert.equal(await make().reconcile(first, active, send.fingerprint), 'sent');
  assert.deepEqual(posted, [{ content, submission_id: first, attachment_ids: [second] }, { content: '', submission_id: first }]);
  assert.deepEqual(await make().load(), []);
});

test('explicit retry after absent receipt verifies the original caption and reuses the same submission and both uploaded files', async () => {
  const { make, posted, setAnswer } = testDelivery();
  const files = [{ id: sessionId, name: 'a.txt' }, { id: second, name: 'b.bin' }];
  const content = messageWithFiles('Pair', files);
  const ids = files.map(file => file.id);
  const original = { ...submission(content), attachmentIds: ids, attachmentNames: files.map(file => file.name) };
  setAnswer(fail(lost));
  assert.equal(await make().submit(original), 'pending');
  assert.equal(await make().retry(first, 'Pair', original.fingerprint, active), 'pending');
  setAnswer(fail(absent));
  assert.equal(await make().reconcile(first, active), 'receiptMissing');
  assert.equal(await make().retry(first, 'Other', original.fingerprint, active), 'retryMismatch');
  setAnswer(() => ({ ...accepted, attachment_ids: ids }));
  assert.equal(await make().retry(first, 'Pair', original.fingerprint, active), 'sent');
  assert.deepEqual(posted, [{ content, submission_id: first, attachment_ids: ids },
    { content: '', submission_id: first }, { content, submission_id: first, attachment_ids: ids }]);
  assert.deepEqual(await make().load(), []);
  assert.equal(displayChatBody({ role: 'user', kind: '', content, attachments: [...files].reverse() }), 'Pair');
});

function submission(content: string, id = first, newMessage = false, isCurrent = active) {
  return {
    content, newMessage, isCurrent, createId: () => id,
    fingerprint: async (attemptId: string, body: string) =>
      createHash('sha256').update(attemptId + ':' + body).digest('hex'),
  };
}

test('writes the original scope and ID before posting once and never stores plaintext', async () => {
  const { make, setAnswer, posted, saved } = testDelivery();
  setAnswer(fail(lost));
  const delivery = make();
  const sending = delivery.submit(submission('original text'));
  assert.equal(await make().submit(submission('double tap', second)), 'pending');
  assert.equal(await sending, 'pending');
  assert.deepEqual(posted, [{ content: 'original text', submission_id: first }]);
  assert.ok(![...saved.values()].some((item) => item.includes('original text')));
  assert.deepEqual((await make().load()).map(({ id }) => id), [first]);
  assert.deepEqual(await make({ userId: 'guest' }).load(), []);
  assert.deepEqual(await make({ sessionId: second }).load(), []);
  assert.deepEqual(await make({ workspace: { ...workspace, id: second } }).load(), []);
  await assert.rejects(make({ workspace: { ...workspace, id: '../other' } }).load(), new AuthError('forbidden'));
});

test('persists the missing receipt and requires an explicit different draft with a new ID', async () => {
  const { make, setAnswer, posted } = testDelivery();
  setAnswer(fail(lost));
  assert.equal(await make().submit(submission('original text')), 'pending');
  assert.equal(await make().submit(submission('different text', second, true)), 'pending');
  setAnswer(fail(absent));
  assert.equal(await make().reconcile(first, active), 'receiptMissing');
  assert.equal((await make().load())[0].receiptMissing, true);
  assert.equal(await make().submit(submission('different text', second)), 'pending');
  assert.equal(await make().submit(submission('original text', second, true)), 'sameText');
  setAnswer(() => accepted);
  assert.equal(await make().submit(submission('different text', second, true)), 'sent');
  assert.deepEqual((await make().load()).map(({ id }) => id), [first]);
  setAnswer(fail(absent));
  assert.equal(await make().reconcile(first, active), 'receiptMissing');
  assert.deepEqual(posted, [
    { content: 'original text', submission_id: first },
    { content: '', submission_id: first },
    { content: 'different text', submission_id: second },
    { content: '', submission_id: first },
  ]);
});

test('keeps each missing or uncertain ID independently after a second dropped send', async () => {
  const { make, setAnswer, posted } = testDelivery();
  setAnswer(fail(lost));
  assert.equal(await make().submit(submission('original')), 'pending');
  setAnswer(fail(absent));
  await make().reconcile(first, active);
  setAnswer(fail(lost));
  assert.equal(await make().submit(submission('different', second, true)), 'pending');
  assert.deepEqual((await make().load()).map(({ id, receiptMissing }) => [id, receiptMissing]), [[first, true], [second, false]]);
  setAnswer(fail(found));
  assert.equal(await make().reconcile(second, active), 'sent');
  assert.deepEqual((await make().load()).map(({ id }) => id), [first]);
  assert.deepEqual(posted.at(-1), { content: '', submission_id: second });
});

test('blocks a new send until a legacy attempt has a confirmed receipt', async () => {
  const { make, setAnswer, saved, posted } = testDelivery();
  setAnswer(fail(lost));
  await make().submit(submission('original'));
  const key = [...saved.keys()][0];
  saved.set(key, JSON.stringify({ scope: key, id: first }));
  assert.deepEqual(await make().load(), [{ id: first, receiptMissing: false }]);
  setAnswer(fail(absent));
  assert.equal(await make().reconcile(first, active), 'receiptMissing');
  assert.deepEqual(posted.at(-1), { content: '', submission_id: first });
  assert.equal((await make().load())[0].id, first);
  assert.equal(await make().submit(submission('original', second, true)), 'legacyPending');
  assert.equal(await make().submit(submission('different', second, true)), 'legacyPending');
  assert.equal(posted.length, 2);
  setAnswer(fail(found));
  assert.equal(await make().reconcile(first, active), 'sent');
  assert.deepEqual(posted.at(-1), { content: '', submission_id: first });
  setAnswer(fail(lost));
  assert.equal(await make().submit(submission('different', second)), 'pending');
  assert.deepEqual(posted.at(-1), { content: 'different', submission_id: second });
});

test('distinguishes invocation denial from view loss and preserves unresolved probes', async () => {
  const { make, setAnswer, denied } = testDelivery();
  setAnswer(fail(invokeDenied));
  assert.equal(await make().submit(submission('text')), 'invocationDenied');
  assert.deepEqual(denied, []);
  setAnswer(fail(viewDenied));
  assert.equal(await make().submit(submission('text')), 'rejected');
  assert.deepEqual(denied, ['forbidden']);
  assert.deepEqual(await make().load(), []);
  setAnswer(fail(lost));
  await make().submit(submission('text'));
  setAnswer(fail(invokeDenied));
  assert.equal(await make().reconcile(first, active), 'receiptDenied');
  assert.deepEqual(denied, ['forbidden']);
  setAnswer(fail(new AuthError('missing')));
  assert.equal(await make().reconcile(first, active), 'receiptDenied');
  assert.deepEqual(denied, ['forbidden', 'missing']);
  assert.equal((await make().load())[0].id, first);
});

test('does not send if the view changes or the original ID cannot be saved', async () => {
  const { make, posted, failWrite } = testDelivery();
  assert.equal(await make().submit(submission('text', first, false, () => false)), 'ready');
  failWrite();
  await assert.rejects(make().submit(submission('text')), new AuthError('storage'));
  assert.equal(posted.length, 0);
});
