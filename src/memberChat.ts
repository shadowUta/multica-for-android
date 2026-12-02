import { AuthError, attachmentSizeLimit, object, type PickedAttachment } from './auth.ts';
import { operationId } from './commentDeployment.ts';
import { requiredString, rows, type WorkspaceConnection, type WorkspaceScope } from './workspaces.ts';

export type MemberChatScope = {
  workspace: WorkspaceScope;
  connection: WorkspaceConnection;
  userId: string;
};
export type MemberPerson = { id: string; name: string };
export type MemberRoom = {
  id: string;
  workspaceId: string;
  kind: 'direct' | 'group';
  title: string;
  ownerId: string | null;
  members: MemberPerson[];
  updatedAt: string;
};
export type MemberFile = {
  id: string;
  workspaceId: string;
  roomId: string;
  uploaderId: string;
  name: string;
  mime: string;
  size: number;
  messageId: string | null;
};
export type MemberMessage = {
  id: string;
  workspaceId: string;
  roomId: string;
  senderId: string;
  submissionId: string;
  content: string;
  createdAt: string;
  attachments: MemberFile[];
};
export type RoomSubmission = { submissionId: string; content: string; attachmentIds: string[] };
export const memberChatFileLimit = attachmentSizeLimit;
export const memberChatMaxFiles = 16;
export const memberChatTextLimit = 16_000;
const root = '/api/member-chat';
function uuid(id: unknown) {
  if (typeof id !== 'string' || !operationId.test(id)) throw new AuthError('protocol');
  return id;
}
const roomPath = (id: string) => root + '/rooms/' + uuid(id);
function unique(ids: string[]) {
  if (new Set(ids).size !== ids.length) throw new AuthError('protocol');
}
function person(row: Record<string, unknown>): MemberPerson {
  return { id: uuid(row.user_id), name: requiredString(row.name) };
}
function parseRoom(s: MemberChatScope, raw: unknown, expected?: string): MemberRoom {
  const row = object(raw),
    id = uuid(row.id);
  if (
    row.workspace_id !== s.workspace.id ||
    (expected && expected !== id) ||
    (row.kind !== 'direct' && row.kind !== 'group') ||
    typeof row.title !== 'string'
  )
    throw new AuthError('protocol');
  const members = rows(row.members).map(person);
  unique(members.map((m) => m.id));
  if (!members.some((m) => m.id === s.userId)) throw new AuthError('forbidden');
  const ownerId = row.owner_id === null ? null : uuid(row.owner_id);
  if (
    (row.kind === 'direct' && (members.length > 2 || ownerId !== null)) ||
    (row.kind === 'group' && !members.some((m) => m.id === ownerId))
  )
    throw new AuthError('protocol');
  return {
    id,
    workspaceId: s.workspace.id,
    kind: row.kind,
    title: row.title,
    ownerId,
    members,
    updatedAt: requiredString(row.updated_at),
  };
}
export async function listMemberPeople(s: MemberChatScope) {
  const data = object(await s.connection.request(root + '/members', 'GET', s.workspace.slug));
  const people = rows(data.members).map(person);
  unique(people.map((p) => p.id));
  return people.filter((p) => p.id !== s.userId);
}
export async function listMemberRooms(s: MemberChatScope) {
  const data = object(await s.connection.request(root + '/rooms', 'GET', s.workspace.slug));
  const rooms = rows(data.rooms).map((r) => parseRoom(s, r));
  unique(rooms.map((r) => r.id));
  return rooms;
}
export async function readMemberRoom(s: MemberChatScope, roomId: string) {
  return parseRoom(s, await s.connection.request(roomPath(roomId), 'GET', s.workspace.slug), roomId);
}
export async function createMemberRoom(
  s: MemberChatScope,
  input: { kind: 'direct' | 'group'; title?: string; memberIds: string[]; submissionId: string },
) {
  const { kind } = input,
    ids = input.memberIds.map(uuid),
    title = input.title?.trim() ?? '';
  unique(ids);
  if (
    ids.includes(s.userId) ||
    (kind === 'direct'
      ? ids.length !== 1 || !!title
      : kind !== 'group' || !ids.length || ids.length > 63 || !title || Array.from(title).length > 100)
  )
    throw new AuthError('request');
  const room = parseRoom(
    s,
    await s.connection.request(root + '/rooms', 'POST', s.workspace.slug, {
      kind,
      ...(kind === 'group' ? { title } : {}),
      member_ids: ids,
      submission_id: uuid(input.submissionId),
    }),
  );
  if (room.kind !== kind || (kind === 'direct' && !room.members.some((m) => m.id === ids[0])))
    throw new AuthError('protocol');
  return room;
}
export async function addRoomMember(s: MemberChatScope, roomId: string, userId: string) {
  const room = parseRoom(
    s,
    await s.connection.request(roomPath(roomId) + '/members', 'POST', s.workspace.slug, {
      user_id: uuid(userId),
    }),
    roomId,
  );
  if (room.kind !== 'group' || !room.members.some((m) => m.id === userId))
    throw new AuthError('protocol');
  return room;
}
export async function removeRoomMember(s: MemberChatScope, roomId: string, userId: string) {
  if (userId === s.userId) throw new AuthError('request');
  const room = parseRoom(
    s,
    await s.connection.request(
      roomPath(roomId) + '/members/' + uuid(userId),
      'DELETE',
      s.workspace.slug,
    ),
    roomId,
  );
  if (room.kind !== 'group' || room.members.some((m) => m.id === userId))
    throw new AuthError('protocol');
  return room;
}
export async function leaveMemberRoom(s: MemberChatScope, roomId: string) {
  const response = await s.connection.request(roomPath(roomId) + '/leave', 'POST', s.workspace.slug);
  if (response !== null) throw new AuthError('protocol');
}
function parseFile(s: MemberChatScope, roomId: string, raw: unknown): MemberFile {
  const r = object(raw);
  if (
    r.workspace_id !== s.workspace.id ||
    r.room_id !== roomId ||
    typeof r.size_bytes !== 'number' ||
    !Number.isSafeInteger(r.size_bytes) ||
    r.size_bytes < 0 ||
    r.size_bytes > memberChatFileLimit
  )
    throw new AuthError('protocol');
  return {
    id: uuid(r.id),
    workspaceId: s.workspace.id,
    roomId,
    uploaderId: uuid(r.uploader_id),
    name: requiredString(r.filename),
    mime: requiredString(r.content_type),
    size: r.size_bytes,
    messageId: r.message_id === null ? null : uuid(r.message_id),
  };
}
function parseMessage(s: MemberChatScope, roomId: string, raw: unknown): MemberMessage {
  const r = object(raw),
    id = uuid(r.id),
    senderId = uuid(r.sender_id);
  if (r.workspace_id !== s.workspace.id || r.room_id !== roomId || typeof r.content !== 'string')
    throw new AuthError('protocol');
  const attachments = rows(r.attachments).map((file) => parseFile(s, roomId, file));
  unique(attachments.map((f) => f.id));
  if (attachments.some((f) => f.messageId !== id || f.uploaderId !== senderId))
    throw new AuthError('protocol');
  return {
    id,
    workspaceId: s.workspace.id,
    roomId,
    senderId,
    submissionId: uuid(r.submission_id),
    createdAt: requiredString(r.created_at),
    content: r.content,
    attachments,
  };
}
export async function listRoomMessages(s: MemberChatScope, roomId: string, before?: string) {
  const data = object(
    await s.connection.request(
      roomPath(roomId) + '/messages?limit=50' + (before ? '&before=' + encodeURIComponent(before) : ''),
      'GET',
      s.workspace.slug,
    ),
  );
  const messages = rows(data.messages).map((m) => parseMessage(s, roomId, m));
  unique(messages.map((m) => m.id));
  const nextCursor = data.next_cursor === null ? null : requiredString(data.next_cursor);
  if (nextCursor && nextCursor === before) throw new AuthError('protocol');
  return { messages, nextCursor };
}
async function readFile(s: MemberChatScope, roomId: string, fileId: string) {
  const file = parseFile(
    s,
    roomId,
    await s.connection.request(roomPath(roomId) + '/files/' + uuid(fileId), 'GET', s.workspace.slug),
  );
  if (file.id !== fileId) throw new AuthError('protocol');
  return file;
}
export async function verifyRoomFile(
  s: MemberChatScope,
  roomId: string,
  messageId: string,
  file: MemberFile,
) {
  if (
    file.roomId !== roomId ||
    file.workspaceId !== s.workspace.id ||
    !messageId ||
    file.messageId !== messageId
  )
    throw new AuthError('protocol');
  const current = await readFile(s, roomId, file.id);
  if (
    current.messageId !== messageId ||
    current.uploaderId !== file.uploaderId ||
    current.size !== file.size ||
    current.name !== file.name ||
    current.mime !== file.mime
  )
    throw new AuthError('protocol');
}
export async function uploadRoomFile(
  s: MemberChatScope,
  roomId: string,
  file: PickedAttachment,
  operation: string,
  signal = new AbortController().signal,
) {
  if (!s.connection.uploadMemberRoomFile || signal.aborted) throw new AuthError('request');
  uuid(operation);
  const room = await readMemberRoom(s, roomId);
  if (room.kind === 'direct' && room.members.length !== 2) throw new AuthError('conflict');
  if (signal.aborted) throw new AuthError('sessionChange');
  const saved = parseFile(
    s,
    roomId,
    await s.connection.uploadMemberRoomFile(s.workspace.slug, roomId, file, operation, signal),
  );
  if (signal.aborted) throw new AuthError('sessionChange');
  if (
    saved.messageId !== null ||
    saved.uploaderId !== s.userId ||
    saved.name !== file.name ||
    saved.size !== file.size
  )
    throw new AuthError('protocol');
  return saved;
}
function submission(input: RoomSubmission) {
  const ids = input.attachmentIds.map(uuid);
  unique(ids);
  if (
    ids.length > memberChatMaxFiles ||
    (!input.content.trim() && !ids.length) ||
    Array.from(input.content).length > memberChatTextLimit ||
    input.content.includes('\0')
  )
    throw new AuthError('request');
  return { submission_id: uuid(input.submissionId), content: input.content, attachment_ids: ids };
}
function receipt(s: MemberChatScope, roomId: string, input: RoomSubmission, raw: unknown) {
  const m = parseMessage(s, roomId, raw);
  if (
    m.submissionId !== input.submissionId ||
    m.senderId !== s.userId ||
    m.content !== input.content ||
    m.attachments.length !== input.attachmentIds.length ||
    m.attachments.some((f) => !input.attachmentIds.includes(f.id))
  )
    throw new AuthError('protocol');
  return m;
}
export async function postRoomMessage(
  s: MemberChatScope,
  roomId: string,
  input: RoomSubmission,
  isCurrent = () => true,
) {
  const body = submission(input);
  const room = await readMemberRoom(s, roomId);
  if (room.kind === 'direct' && room.members.length !== 2) throw new AuthError('conflict');
  if (!isCurrent()) throw new AuthError('sessionChange');
  return receipt(
    s,
    roomId,
    input,
    await s.connection.request(roomPath(roomId) + '/messages', 'POST', s.workspace.slug, body),
  );
}
export async function readRoomReceipt(s: MemberChatScope, roomId: string, input: RoomSubmission) {
  submission(input);
  try {
    const raw = await s.connection.request(
      roomPath(roomId) + '/submissions/' + uuid(input.submissionId),
      'GET',
      s.workspace.slug,
    );
    return receipt(s, roomId, input, raw);
  } catch (e) {
    if (
      !(e instanceof AuthError) ||
      e.kind !== 'missing' ||
      !e.http ||
      object(e.http.body).error !== 'submission not found'
    )
      throw e;
    await readMemberRoom(s, roomId);
    return null;
  }
}
