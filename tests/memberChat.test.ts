import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError, makeApi, type AttachmentFileTransport } from '../src/auth.ts';
import {
  addRoomMember,
  createMemberRoom,
  leaveMemberRoom,
  listMemberPeople,
  listMemberRooms,
  listRoomMessages,
  postRoomMessage,
  readRoomReceipt,
  removeRoomMember,
  uploadRoomFile,
  verifyRoomFile,
  type MemberChatScope,
} from '../src/memberChat.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const id = (n: number) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [ws, alice, bob, roomId, submissionId, fileId, messageId, uploadKey] = Array.from(
  { length: 8 },
  (_, i) => id(i + 1),
);
const workspace = { id: ws, slug: 'team' },
  origin = 'https://workspace.example.test',
  base = '/api/member-chat/rooms/' + roomId;
const room = {
  id: roomId,
  workspace_id: ws,
  kind: 'group',
  title: 'Planning',
  owner_id: alice,
  updated_at: 'now',
  members: [
    { user_id: alice, name: 'Alice' },
    { user_id: bob, name: 'Bob' },
  ],
};
const file = {
  id: fileId,
  workspace_id: ws,
  room_id: roomId,
  uploader_id: alice,
  message_id: messageId,
  filename: 'notes.txt',
  content_type: 'text/plain',
  size_bytes: 3,
};
const msg = {
  id: messageId,
  workspace_id: ws,
  room_id: roomId,
  sender_id: alice,
  submission_id: submissionId,
  content: 'Caption',
  created_at: 'now',
  attachments: [file],
};
const input = { submissionId, content: msg.content, attachmentIds: [fileId] };
function setup(request: WorkspaceConnection['request']): MemberChatScope {
  return {
    workspace,
    userId: alice,
    connection: {
      request,
      authenticateSocket() {},
      downloadAttachment: async () => {
        throw Error('unexpected');
      },
      downloadAttachmentFile: async () => {
        throw Error('unexpected');
      },
    },
  };
}
test('membership is derived from authenticated room responses and distinct member routes', async () => {
  const calls: { path: string; method: string; body?: object }[] = [];
  const s = setup(async (path, method, slug, body) => {
    assert.equal(slug, 'team');
    calls.push({ path, method: method!, body });
    if (path.endsWith('/leave')) return null;
    if (path === '/api/member-chat/members') return { members: room.members };
    if (path === '/api/member-chat/rooms' && method === 'GET') return { rooms: [room] };
    if (method === 'DELETE') return { ...room, members: [room.members[0]] };
    return room;
  });
  assert.deepEqual(await listMemberPeople(s), [{ id: bob, name: 'Bob' }]);
  assert.equal((await listMemberRooms(s))[0].ownerId, alice);
  assert.equal(
    (await createMemberRoom(s, { kind: 'group', title: 'Planning', memberIds: [bob], submissionId })).id,
    roomId,
  );
  await addRoomMember(s, roomId, bob);
  await removeRoomMember(s, roomId, bob);
  await leaveMemberRoom(s, roomId);
  assert.equal(
    calls.every((c) => c.path.startsWith('/api/member-chat/')),
    true,
  );
  assert.deepEqual(calls.find((c) => c.path.endsWith('/rooms') && c.method === 'POST')?.body, {
    kind: 'group',
    title: 'Planning',
    member_ids: [bob],
    submission_id: submissionId,
  });
  await assert.rejects(
    listMemberRooms(setup(async () => ({ rooms: [{ ...room, members: [room.members[1]] }] }))),
    { kind: 'forbidden' },
  );
  await assert.rejects(removeRoomMember(s, roomId, alice), { kind: 'request' });
});
test('ambiguous messages recover through an actor-scoped GET and verify the original text and file binding', async () => {
  let posts = 0,
    phase = 'send',
    authorized = true;
  const s = setup(async (path, method, slug, body) => {
    assert.equal(slug, 'team');
    if (path === base) {
      if (!authorized) throw new AuthError('missing');
      return room;
    }
    if (path === base + '/messages' && method === 'POST') {
      posts++;
      assert.deepEqual(body, {
        submission_id: submissionId,
        content: 'Caption',
        attachment_ids: [fileId],
      });
      if (phase === 'send') throw new AuthError('network');
      return msg;
    }
    assert.equal(path, base + '/submissions/' + submissionId);
    assert.equal(method, 'GET');
    if (phase === 'absent')
      throw new AuthError('missing', { status: 404, body: { error: 'submission not found' } });
    return msg;
  });
  await assert.rejects(postRoomMessage(s, roomId, input), { kind: 'network' });
  phase = 'absent';
  assert.equal(await readRoomReceipt(s, roomId, input), null);
  authorized = false;
  await assert.rejects(readRoomReceipt(s, roomId, input), { kind: 'missing' });
  authorized = true;
  phase = 'accepted';
  assert.equal((await readRoomReceipt(s, roomId, input))?.id, messageId);
  assert.equal(posts, 1);
  for (const wrong of [
    { ...msg, room_id: id(9) },
    { ...msg, submission_id: id(9) },
    { ...msg, sender_id: bob },
    { ...msg, content: 'other' },
    { ...msg, attachments: [] },
    { ...msg, attachments: [{ ...file, room_id: id(9) }] },
    { ...msg, attachments: [{ ...file, message_id: id(9) }] },
  ]) {
    await assert.rejects(
      readRoomReceipt(
        setup(async () => wrong),
        roomId,
        input,
      ),
      { kind: 'protocol' },
    );
  }
  await assert.rejects(
    postRoomMessage(s, roomId, input, () => false),
    { kind: 'sessionChange' },
  );
  assert.equal(posts, 1);
  const secondFile = { ...file, id: id(19) };
  const ordered = { ...input, attachmentIds: [file.id, secondFile.id] };
  const reordered = setup(async () => ({ ...msg, attachments: [secondFile, file] }));
  await assert.rejects(readRoomReceipt(reordered, roomId, ordered), { kind: 'protocol' });
});
test('file upload retries keep their operation and only accept the unbound original file in its own room', async () => {
  const picked = { id: 'local', name: 'notes.txt', mime: 'text/plain', size: 3 },
    seen: string[] = [];
  const s = setup(async (path) => {
    assert.equal(path, base);
    return room;
  });
  s.connection.uploadMemberRoomFile = async (slug, room, keyFile, key) => {
    assert.equal(slug, 'team');
    assert.equal(room, roomId);
    assert.deepEqual(keyFile, picked);
    seen.push(key);
    if (seen.length === 1) throw new AuthError('network');
    return { ...file, message_id: null };
  };
  await assert.rejects(uploadRoomFile(s, roomId, picked, uploadKey), { kind: 'network' });
  const staged = await uploadRoomFile(s, roomId, picked, uploadKey);
  assert.equal(staged.messageId, null);
  assert.deepEqual(seen, [uploadKey, uploadKey]);
  s.connection.uploadMemberRoomFile = async () => ({ ...file, room_id: id(9), message_id: null });
  await assert.rejects(uploadRoomFile(s, roomId, picked, uploadKey), { kind: 'protocol' });
  const bound = { ...staged, messageId };
  await verifyRoomFile(
    setup(async (path) => {
      assert.equal(path, base + '/files/' + fileId);
      return file;
    }),
    roomId,
    messageId,
    bound,
  );
  await assert.rejects(
    verifyRoomFile(
      setup(async () => ({ ...file, message_id: null })),
      roomId,
      messageId,
      bound,
    ),
    { kind: 'protocol' },
  );
});
test('history pagination stays in its room and rejects foreign bindings', async () => {
  const read = await listRoomMessages(
    setup(async (path) => {
      assert.equal(path, base + '/messages?limit=50&before=53');
      return { messages: [msg], next_cursor: '7' };
    }),
    roomId,
    '53',
  );
  assert.equal(read.nextCursor, '7');
  assert.equal(read.messages[0].attachments[0].messageId, messageId);
  await assert.rejects(
    listRoomMessages(
      setup(async () => ({ messages: [{ ...msg, room_id: id(99) }], next_cursor: null })),
      roomId,
    ),
    { kind: 'protocol' },
  );
});
test('member file preview, staged download and multipart upload stay on the authenticated room endpoint', async () => {
  const calls: string[] = [];
  const assertHeaders = (url: string, headers: Record<string, string>, expected: string) => {
    calls.push(url);
    assert.equal(url, origin + base + expected);
    assert.equal(headers.Authorization, 'Bearer demo');
    assert.equal(headers['X-Workspace-Slug'], 'team');
  };
  const stream: AttachmentFileTransport = async (url, { headers }) => {
    assertHeaders(url, headers, '/files/' + fileId + '/download');
    return {
      status: 302,
      headers: { get: () => origin + '/api/attachments/' + fileId + '/download' },
      save: async () => {
        throw Error('unexpected');
      },
      close() {},
    };
  };
  const api = makeApi(
    async (url, { headers }) => {
      assertHeaders(url, headers, '/files/' + fileId + '/download');
      return {
        status: 307,
        ok: false,
        text: async () => '',
        headers: { get: () => origin + '/api/attachments/' + fileId + '/download' },
      };
    },
    '0.4.47',
    stream,
    async (url, { headers, target }) => {
      assertHeaders(url, headers, '/files');
      assert.equal(headers['Idempotency-Key'], uploadKey);
      assert.deepEqual(target, { memberRoomId: roomId });
      return { status: 201, body: file };
    },
  );
  const sig = new AbortController().signal;
  await assert.rejects(
    api.downloadAttachment(origin, 'demo', 'team', fileId, 3, () => {}, sig, roomId),
    { kind: 'redirect' },
  );
  await assert.rejects(
    api.downloadAttachmentFile(origin, 'demo', 'team', fileId, 'notes.txt', 3, () => {}, sig, roomId),
    { kind: 'redirect' },
  );
  await api.uploadMemberRoomFile(
    origin,
    'demo',
    'team',
    roomId,
    { id: 'picked', name: 'notes.txt', mime: 'text/plain', size: 3 },
    uploadKey,
    sig,
  );
  await assert.rejects(
    api.downloadAttachment(origin, 'demo', 'team', fileId, 3, () => {}, sig, ''),
    { kind: 'protocol' },
  );
  await assert.rejects(api.workspaceRequest(origin, '', '/api/member-chat/rooms', 'GET', 'team'), {
    kind: 'forbidden',
  });
  assert.equal(calls.length, 3);
});
