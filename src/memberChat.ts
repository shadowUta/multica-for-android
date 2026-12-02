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
function requireUniqueIds(ids: string[]) {
  if (new Set(ids).size !== ids.length) throw new AuthError('protocol');
}

function person(row: Record<string, unknown>): MemberPerson {
  const id = uuid(row.user_id);
  if (typeof row.name !== 'string') throw new AuthError('protocol');
  return { id, name: row.name.trim() || id };
}

function parseRoom(scope: MemberChatScope, raw: unknown, expected?: string): MemberRoom {
  const row = object(raw);
  const id = uuid(row.id);
  if (
    row.workspace_id !== scope.workspace.id ||
    (expected && expected !== id) ||
    (row.kind !== 'direct' && row.kind !== 'group') ||
    typeof row.title !== 'string'
  ) {
    throw new AuthError('protocol');
  }
  const members = rows(row.members).map(person);
  requireUniqueIds(members.map((m) => m.id));
  if (!members.some((m) => m.id === scope.userId)) throw new AuthError('forbidden');
  const ownerId = row.owner_id === null ? null : uuid(row.owner_id);
  if (
    (row.kind === 'direct' && (members.length > 2 || ownerId !== null)) ||
    (row.kind === 'group' && !members.some((m) => m.id === ownerId))
  ) {
    throw new AuthError('protocol');
  }
  return {
    id,
    workspaceId: scope.workspace.id,
    kind: row.kind,
    title: row.title,
    ownerId,
    members,
    updatedAt: requiredString(row.updated_at),
  };
}

export async function listMemberPeople(scope: MemberChatScope) {
  const data = object(await scope.connection.request(root + '/members', 'GET', scope.workspace.slug));
  const people = rows(data.members).map(person);
  requireUniqueIds(people.map((p) => p.id));
  return people.filter((p) => p.id !== scope.userId);
}

export async function listMemberRooms(scope: MemberChatScope) {
  const data = object(await scope.connection.request(root + '/rooms', 'GET', scope.workspace.slug));
  const rooms = rows(data.rooms).map((row) => parseRoom(scope, row));
  requireUniqueIds(rooms.map((row) => row.id));
  return rooms;
}

export async function readMemberRoom(scope: MemberChatScope, roomId: string) {
  return parseRoom(
    scope,
    await scope.connection.request(roomPath(roomId), 'GET', scope.workspace.slug),
    roomId,
  );
}

export async function createMemberRoom(
  scope: MemberChatScope,
  input: { kind: 'direct' | 'group'; title?: string; memberIds: string[]; submissionId: string },
) {
  const { kind } = input;
  const ids = input.memberIds.map(uuid);
  const title = input.title?.trim() ?? '';
  requireUniqueIds(ids);
  if (ids.includes(scope.userId)) throw new AuthError('request');
  if (kind === 'direct') {
    if (ids.length !== 1 || title) throw new AuthError('request');
  } else if (
    kind !== 'group' ||
    !ids.length ||
    ids.length > 63 ||
    !title ||
    Array.from(title).length > 100
  ) {
    throw new AuthError('request');
  }
  const room = parseRoom(
    scope,
    await scope.connection.request(root + '/rooms', 'POST', scope.workspace.slug, {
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

export async function addRoomMember(scope: MemberChatScope, roomId: string, userId: string) {
  const room = parseRoom(
    scope,
    await scope.connection.request(roomPath(roomId) + '/members', 'POST', scope.workspace.slug, {
      user_id: uuid(userId),
    }),
    roomId,
  );
  if (room.kind !== 'group' || !room.members.some((m) => m.id === userId))
    throw new AuthError('protocol');
  return room;
}

export async function removeRoomMember(scope: MemberChatScope, roomId: string, userId: string) {
  if (userId === scope.userId) throw new AuthError('request');
  const room = parseRoom(
    scope,
    await scope.connection.request(
      roomPath(roomId) + '/members/' + uuid(userId),
      'DELETE',
      scope.workspace.slug,
    ),
    roomId,
  );
  if (room.kind !== 'group' || room.members.some((m) => m.id === userId))
    throw new AuthError('protocol');
  return room;
}

export async function leaveMemberRoom(scope: MemberChatScope, roomId: string) {
  const response = await scope.connection.request(
    roomPath(roomId) + '/leave',
    'POST',
    scope.workspace.slug,
  );
  if (response !== null) throw new AuthError('protocol');
}

function parseFile(scope: MemberChatScope, roomId: string, raw: unknown): MemberFile {
  const row = object(raw);
  if (
    row.workspace_id !== scope.workspace.id ||
    row.room_id !== roomId ||
    typeof row.size_bytes !== 'number' ||
    !Number.isSafeInteger(row.size_bytes) ||
    row.size_bytes < 0 ||
    row.size_bytes > memberChatFileLimit
  ) {
    throw new AuthError('protocol');
  }
  return {
    id: uuid(row.id),
    workspaceId: scope.workspace.id,
    roomId,
    uploaderId: uuid(row.uploader_id),
    name: requiredString(row.filename),
    mime: requiredString(row.content_type),
    size: row.size_bytes,
    messageId: row.message_id === null ? null : uuid(row.message_id),
  };
}

function parseMessage(scope: MemberChatScope, roomId: string, raw: unknown): MemberMessage {
  const row = object(raw);
  const id = uuid(row.id);
  const senderId = uuid(row.sender_id);
  if (
    row.workspace_id !== scope.workspace.id ||
    row.room_id !== roomId ||
    typeof row.content !== 'string'
  )
    throw new AuthError('protocol');
  const attachments = rows(row.attachments).map((file) => parseFile(scope, roomId, file));
  requireUniqueIds(attachments.map((f) => f.id));
  if (attachments.some((f) => f.messageId !== id || f.uploaderId !== senderId))
    throw new AuthError('protocol');
  return {
    id,
    workspaceId: scope.workspace.id,
    roomId,
    senderId,
    submissionId: uuid(row.submission_id),
    createdAt: requiredString(row.created_at),
    content: row.content,
    attachments,
  };
}

export async function listRoomMessages(scope: MemberChatScope, roomId: string, before?: string) {
  const data = object(
    await scope.connection.request(
      roomPath(roomId) + '/messages?limit=50' + (before ? '&before=' + encodeURIComponent(before) : ''),
      'GET',
      scope.workspace.slug,
    ),
  );
  const messages = rows(data.messages).map((m) => parseMessage(scope, roomId, m));
  requireUniqueIds(messages.map((m) => m.id));
  const nextCursor = data.next_cursor === null ? null : requiredString(data.next_cursor);
  if (nextCursor && nextCursor === before) throw new AuthError('protocol');
  return { messages, nextCursor };
}

async function readFile(scope: MemberChatScope, roomId: string, fileId: string) {
  const file = parseFile(
    scope,
    roomId,
    await scope.connection.request(
      roomPath(roomId) + '/files/' + uuid(fileId),
      'GET',
      scope.workspace.slug,
    ),
  );
  if (file.id !== fileId) throw new AuthError('protocol');
  return file;
}

export async function verifyRoomFile(
  scope: MemberChatScope,
  roomId: string,
  messageId: string,
  file: MemberFile,
) {
  if (
    file.roomId !== roomId ||
    file.workspaceId !== scope.workspace.id ||
    !messageId ||
    file.messageId !== messageId
  ) {
    throw new AuthError('protocol');
  }
  const current = await readFile(scope, roomId, file.id);
  if (
    current.messageId !== messageId ||
    current.uploaderId !== file.uploaderId ||
    current.size !== file.size ||
    current.name !== file.name ||
    current.mime !== file.mime
  ) {
    throw new AuthError('protocol');
  }
}

export async function uploadRoomFile(
  scope: MemberChatScope,
  roomId: string,
  file: PickedAttachment,
  operation: string,
  signal = new AbortController().signal,
) {
  if (!scope.connection.uploadMemberRoomFile || signal.aborted) throw new AuthError('request');
  uuid(operation);
  const room = await readMemberRoom(scope, roomId);
  if (room.kind === 'direct' && room.members.length !== 2) throw new AuthError('conflict');
  if (signal.aborted) throw new AuthError('sessionChange');
  const saved = parseFile(
    scope,
    roomId,
    await scope.connection.uploadMemberRoomFile(scope.workspace.slug, roomId, file, operation, signal),
  );
  if (signal.aborted) throw new AuthError('sessionChange');
  if (
    saved.messageId !== null ||
    saved.uploaderId !== scope.userId ||
    saved.name !== file.name ||
    saved.size !== file.size
  ) {
    throw new AuthError('protocol');
  }
  return saved;
}

function submission(input: RoomSubmission) {
  const ids = input.attachmentIds.map(uuid);
  requireUniqueIds(ids);
  if (
    ids.length > memberChatMaxFiles ||
    (!input.content.trim() && !ids.length) ||
    Array.from(input.content).length > memberChatTextLimit ||
    input.content.includes('\0')
  ) {
    throw new AuthError('request');
  }
  return { submission_id: uuid(input.submissionId), content: input.content, attachment_ids: ids };
}

function receipt(scope: MemberChatScope, roomId: string, input: RoomSubmission, raw: unknown) {
  const message = parseMessage(scope, roomId, raw);
  if (
    message.submissionId !== input.submissionId ||
    message.senderId !== scope.userId ||
    message.content !== input.content ||
    message.attachments.length !== input.attachmentIds.length ||
    message.attachments.some((file, index) => file.id !== input.attachmentIds[index])
  ) {
    throw new AuthError('protocol');
  }
  return message;
}

export async function postRoomMessage(
  scope: MemberChatScope,
  roomId: string,
  input: RoomSubmission,
  isCurrent = () => true,
) {
  const body = submission(input);
  const room = await readMemberRoom(scope, roomId);
  if (room.kind === 'direct' && room.members.length !== 2) throw new AuthError('conflict');
  if (!isCurrent()) throw new AuthError('sessionChange');
  return receipt(
    scope,
    roomId,
    input,
    await scope.connection.request(roomPath(roomId) + '/messages', 'POST', scope.workspace.slug, body),
  );
}

export async function readRoomReceipt(scope: MemberChatScope, roomId: string, input: RoomSubmission) {
  submission(input);
  try {
    const raw = await scope.connection.request(
      roomPath(roomId) + '/submissions/' + uuid(input.submissionId),
      'GET',
      scope.workspace.slug,
    );
    return receipt(scope, roomId, input, raw);
  } catch (e) {
    if (!(e instanceof AuthError) || e.kind !== 'missing') throw e;
    const detail = e.http?.body;
    if (
      !detail ||
      typeof detail !== 'object' ||
      !('error' in detail) ||
      detail.error !== 'submission not found'
    )
      throw e;
    await readMemberRoom(scope, roomId);
    return null;
  }
}
