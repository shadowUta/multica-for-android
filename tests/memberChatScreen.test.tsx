import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { createRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { AuthError } from '../src/auth';
import * as api from '../src/memberChat';
import { MemberChatScreen, type MemberChatNavigation } from '../src/MemberChatScreen';
import type { WorkspaceConnection } from '../src/workspaces';

const initialAppState = AppState.currentState;
beforeEach(() => {
  AppState.currentState = 'active';
});
afterEach(() => {
  jest.restoreAllMocks();
  AppState.currentState = initialAppState;
});
const alice = { id: 'alice', name: '林杉' },
  bob = { id: 'bob', name: '王澄' },
  chen = { id: 'chen', name: '陈静' };
const room: api.MemberRoom = {
  id: 'room',
  workspaceId: 'workspace',
  kind: 'group',
  ownerId: 'alice',
  title: '春季读书会',
  members: [alice, bob],
  updatedAt: '2026-12-01T05:16:00Z',
};
const oldMessage: api.MemberMessage = {
  id: 'msg-1',
  workspaceId: 'workspace',
  roomId: 'room',
  senderId: bob.id,
  submissionId: 'sub',
  createdAt: room.updatedAt,
  content: '借阅表已更新',
  attachments: [],
};
function base() {
  const values = new Map<string, string>();
  const unused = async (): Promise<never> => {
    throw new Error('Unexpected request');
  };
  const connection: WorkspaceConnection = {
    request: unused,
    downloadAttachment: unused,
    downloadAttachmentFile: unused,
    authenticateSocket() {},
  };
  return {
    origin: 'https://workspace.example',
    userId: alice.id,
    connection,
    workspace: { id: 'workspace', slug: 'spring' },
    fontScale: 2,
    invalidation: 0,
    onOpen: jest.fn<(id: string) => void>(),
    conversationId: '',
    storageFor: (key: string) => ({
      read: async () => values.get(key) ?? null,
      write: async (v: string) => {
        values.set(key, v);
      },
    }),
  };
}

test('an older service can be rechecked without exposing creation actions', async () => {
  const rooms = jest
    .spyOn(api, 'listMemberRooms')
    .mockRejectedValueOnce(new AuthError('missing'))
    .mockResolvedValue([room]);
  const props = base();
  const view = render(<MemberChatScreen {...props} />);
  await view.findByText(/此服务尚未提供成员私信与群聊/);
  expect(view.queryByRole('button', { name: '发起私信' })).toBeNull();
  fireEvent.press(view.getByRole('button', { name: '重新检查成员聊天' }));
  fireEvent.press(await view.findByText(room.title));
  expect(props.onOpen).toHaveBeenCalledWith(room.id);
  expect(rooms).toHaveBeenCalledTimes(2);
});

test('a direct conversation selects only one other member, groups name and select several, uncertain creation keeps its key', async () => {
  jest.spyOn(api, 'listMemberRooms').mockResolvedValue([]);
  jest.spyOn(api, 'listMemberPeople').mockResolvedValue([alice, bob, chen]);
  const create = jest
    .spyOn(api, 'createMemberRoom')
    .mockRejectedValueOnce(new AuthError('network'))
    .mockResolvedValue(room);
  const ref = createRef<MemberChatNavigation>();
  const props = base();
  const view = render(<MemberChatScreen {...props} ref={ref} />);
  fireEvent.press(await view.findByRole('button', { name: '发起私信' }));
  const candidate = await view.findByRole('radio', { name: bob.name });
  expect(view.queryByRole('radio', { name: alice.name })).toBeNull();
  fireEvent.press(candidate);
  fireEvent.press(view.getByRole('radio', { name: chen.name }));
  expect(view.getByRole('radio', { name: bob.name })).not.toBeChecked();
  expect(view.getByRole('radio', { name: chen.name })).toBeChecked();
  act(() => {
    expect(ref.current!.back()).toBe(true);
  });
  fireEvent.press(await view.findByRole('button', { name: '新建群聊' }));
  await view.findByRole('checkbox', { name: bob.name });
  fireEvent.changeText(view.getByLabelText('群聊名称'), room.title);
  fireEvent.press(view.getByRole('checkbox', { name: bob.name }));
  fireEvent.press(view.getByRole('checkbox', { name: chen.name }));
  fireEvent.press(view.getByRole('button', { name: '创建群聊' }));
  await view.findByRole('button', { name: '核对上次创建' });
  view.unmount();
  const reopened = render(<MemberChatScreen {...props} />);
  fireEvent.press(await reopened.findByRole('button', { name: '新建群聊' }));
  await waitFor(() => expect(reopened.getByRole('button', { name: '核对上次创建' })).toBeEnabled());
  fireEvent.press(reopened.getByRole('button', { name: '核对上次创建' }));
  await waitFor(() => expect(props.onOpen).toHaveBeenCalledWith(room.id));
  const input = create.mock.calls[0][1];
  expect(input).toEqual({
    kind: 'group',
    title: room.title,
    memberIds: [bob.id, chen.id],
    submissionId: expect.any(String),
  });
  expect(create.mock.calls[1][1]).toEqual(input);
});

test('conversation search finds authorized groups by a member name and clears the filter', async () => {
  const other = { ...room, id: 'other', title: '旅行计划', members: [alice, chen] };
  jest.spyOn(api, 'listMemberRooms').mockResolvedValue([room, other]);
  const view = render(<MemberChatScreen {...base()} />);
  const search = await view.findByLabelText('搜索成员或群名');
  fireEvent.changeText(search, chen.name);
  expect(view.getByText(other.title)).toBeTruthy();
  expect(view.queryByText(room.title)).toBeNull();
  fireEvent.changeText(search, '无匹配的名称');
  expect(view.getByText('没有匹配的会话。')).toBeTruthy();
  fireEvent.changeText(search, '');
  expect(view.getByText(room.title)).toBeTruthy();
});

test('group owner can add and remove upon confirmation; ordinary members can leave', async () => {
  let current = { ...room };
  const read = jest.spyOn(api, 'readMemberRoom').mockImplementation(async () => current);
  jest.spyOn(api, 'listRoomMessages').mockResolvedValue({ messages: [], nextCursor: null });
  jest.spyOn(api, 'listMemberPeople').mockResolvedValue([alice, bob, chen]);
  const add = jest
    .spyOn(api, 'addRoomMember')
    .mockImplementation(async () => (current = { ...current, members: [...current.members, chen] }));
  const remove = jest
    .spyOn(api, 'removeRoomMember')
    .mockImplementation(async () => (current = { ...current, members: [alice, bob] }));
  const leave = jest.spyOn(api, 'leaveMemberRoom').mockResolvedValue(undefined);
  const props = { ...base(), conversationId: room.id };
  const view = render(<MemberChatScreen {...props} />);
  fireEvent.press(await view.findByRole('button', { name: '查看群成员' }));
  fireEvent.press(view.getByRole('button', { name: '添加群成员' }));
  fireEvent.press(await view.findByRole('radio', { name: chen.name }));
  expect(add).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.press(view.getByRole('button', { name: '确认添加成员' }));
  });
  fireEvent.press(await view.findByRole('button', { name: '移除' + chen.name }));
  await act(async () => {
    fireEvent.press(view.getByRole('button', { name: '确认移除成员' }));
  });
  expect(view.getByText('群成员 · 2 人')).toBeOnTheScreen();
  expect(view.queryByText(chen.name)).toBeNull();
  expect(add).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledTimes(1);
  let finishOwnerRead!: (room: api.MemberRoom) => void;
  const ownerRead = new Promise<api.MemberRoom>(resolve => { finishOwnerRead = resolve; });
  const readsBeforeChange = read.mock.calls.length;
  read.mockReturnValueOnce(ownerRead);
  await act(async () => {
    view.rerender(<MemberChatScreen {...props} invalidation={1} />);
  });
  expect(read).toHaveBeenCalledTimes(readsBeforeChange + 1);
  await act(async () => {
    current = { ...current, ownerId: bob.id };
    finishOwnerRead(current);
  });
  expect(view.queryByRole('button', { name: '添加群成员' })).toBeNull();
  expect(view.queryByRole('button', { name: '移除' + bob.name })).toBeNull();
  fireEvent.press(view.getByRole('button', { name: '退出群聊' }));
  expect(leave).not.toHaveBeenCalled();
  fireEvent.press(view.getByRole('button', { name: '确认退出群聊' }));
  await waitFor(() => expect(props.onOpen).toHaveBeenCalledWith(''));
});

test('room refresh receives new messages and removes history and composer after membership denial', async () => {
  const read = jest.spyOn(api, 'readMemberRoom').mockResolvedValue(room);
  const messages = jest
    .spyOn(api, 'listRoomMessages')
    .mockResolvedValueOnce({ messages: [], nextCursor: null })
    .mockResolvedValue({ messages: [oldMessage], nextCursor: null });
  const props = { ...base(), conversationId: room.id };
  const view = render(<MemberChatScreen {...props} />);
  await view.findByText('暂无消息。');
  fireEvent.press(view.getByRole('button', { name: '刷新聊天记录' }));
  await view.findByText(oldMessage.content);
  expect(messages).toHaveBeenCalledTimes(2);
  read.mockRejectedValue(new AuthError('forbidden'));
  view.rerender(<MemberChatScreen {...props} invalidation={1} />);
  await view.findByText(/当前账号无权访问/);
  expect(view.queryByText(oldMessage.content)).toBeNull();
  expect(view.queryByLabelText('成员聊天消息')).toBeNull();
});

test('network failure conceals group titles, members, history and an already open protected file', async () => {
  const file: api.MemberFile = {
    id: 'attached',
    name: 'notes.txt',
    mime: 'text/plain',
    size: 6,
    workspaceId: room.workspaceId,
    roomId: room.id,
    messageId: oldMessage.id,
    uploaderId: bob.id,
  };
  const read = jest.spyOn(api, 'readMemberRoom').mockResolvedValue(room);
  jest
    .spyOn(api, 'listRoomMessages')
    .mockResolvedValue({ messages: [{ ...oldMessage, attachments: [file] }], nextCursor: null });
  jest.spyOn(api, 'verifyRoomFile').mockResolvedValue(undefined);
  const props = { ...base(), conversationId: room.id };
  props.connection.downloadAttachment = async () => new Uint8Array([115, 101, 99, 114, 101, 116]);
  const app = render(<MemberChatScreen {...props} />);
  fireEvent.press(await app.findByRole('button', { name: '打开附件 notes.txt' }));
  await app.findByText('secret');
  read.mockRejectedValueOnce(new AuthError('network'));
  app.rerender(<MemberChatScreen {...props} invalidation={1} />);
  await app.findByText(/手机无法连接服务/);
  for (const value of [room.title, bob.name, oldMessage.content, 'secret', 'notes.txt'])
    expect(app.queryByText(value)).toBeNull();
  expect(app.queryByRole('button', { name: '关闭附件预览' })).toBeNull();
  fireEvent.press(app.getByRole('button', { name: '刷新聊天记录' }));
  fireEvent.press(await app.findByRole('button', { name: '打开附件 notes.txt' }));
  await app.findByText('secret');
  read.mockRejectedValue(new AuthError('forbidden'));
  app.rerender(<MemberChatScreen {...props} invalidation={2} />);
  await app.findByText(/当前账号无权访问/);
  expect(app.queryByText('secret')).toBeNull();
});

test('foreground re-entry waits for a new authorized read before showing protected titles and member lists', async () => {
  const previous = AppState.currentState;
  AppState.currentState = 'active';
  const listeners = new Set<(state: AppStateStatus) => void>();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((type, callback) => {
    const listener = callback as (state: AppStateStatus) => void;
    if (type === 'change') listeners.add(listener);
    return {
      remove: () => {
        listeners.delete(listener);
      },
    };
  });
  const transition = (state: AppStateStatus) =>
    act(() => {
      AppState.currentState = state;
      listeners.forEach((fn) => fn(state));
    });
  const read = jest.spyOn(api, 'readMemberRoom').mockResolvedValue(room);
  jest.spyOn(api, 'listRoomMessages').mockResolvedValue({ messages: [oldMessage], nextCursor: null });
  const props = { ...base(), conversationId: room.id };
  const app = render(<MemberChatScreen {...props} />);
  try {
    fireEvent.press(await app.findByRole('button', { name: '查看群成员' }));
    await app.findByText(bob.name);
    let resolve!: (value: api.MemberRoom) => void;
    read.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    transition('background');
    expect(app.queryByText(bob.name)).toBeNull();
    transition('active');
    expect(app.queryByText(bob.name)).toBeNull();
    expect(app.queryByText(room.title)).toBeNull();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await act(async () => resolve(room));
    await app.findByText(bob.name);
  } finally {
    app.unmount();
    AppState.currentState = previous;
  }
});

test('a failed directory refresh hides room names while preserving the retry action', async () => {
  const list = jest
    .spyOn(api, 'listMemberRooms')
    .mockResolvedValueOnce([room])
    .mockRejectedValueOnce(new AuthError('server'))
    .mockResolvedValueOnce([room]);
  const props = base();
  const view = render(<MemberChatScreen {...props} />);
  await view.findByText(room.title);
  fireEvent.press(view.getByRole('button', { name: '刷新成员会话' }));
  await view.findByText(/无法读取数据/);
  expect(view.queryByText(room.title)).toBeNull();
  expect(view.queryByRole('button', { name: '新建群聊' })).toBeNull();
  fireEvent.press(view.getByRole('button', { name: '刷新成员会话' }));
  await view.findByText(room.title);
  expect(list).toHaveBeenCalledTimes(3);
});
