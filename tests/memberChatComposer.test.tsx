import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { AuthError, type PickedAttachment } from '../src/auth';
import * as picker from '../src/attachmentSelection';
import * as api from '../src/memberChat';
import { MemberChatComposer } from '../src/MemberChatComposer';
import { MemberChatScreen, type MemberChatContext } from '../src/MemberChatScreen';
import type { WorkspaceConnection } from '../src/workspaces';

const initialAppState = AppState.currentState;
beforeEach(() => {
  AppState.currentState = 'active';
});
afterEach(() => {
  jest.restoreAllMocks();
  AppState.currentState = initialAppState;
});
const sample = (name: string): PickedAttachment => ({ id: name, name, mime: 'text/plain', size: 8 });
function scope(): MemberChatContext {
  const saved = new Map<string, string>();
  const unused = async (): Promise<never> => {
    throw new Error('Unexpected request');
  };
  const connection: WorkspaceConnection = {
    request: unused,
    downloadAttachment: unused,
    downloadAttachmentFile: unused,
    uploadMemberRoomFile: unused,
    authenticateSocket() {},
  };
  return {
    origin: 'https://spring.example',
    connection,
    userId: 'alice',
    workspace: { id: 'w', slug: 'spring' },
    storageFor: (key) => ({
      read: async () => saved.get(key) ?? null,
      write: async (value) => {
        saved.set(key, value);
      },
    }),
  };
}
function fileReceipt(f: PickedAttachment): api.MemberFile {
  return {
    id: 'uploaded-' + f.id,
    workspaceId: 'w',
    roomId: 'r',
    uploaderId: 'alice',
    messageId: null,
    name: f.name,
    mime: f.mime,
    size: f.size,
  };
}
function message(input: api.RoomSubmission): api.MemberMessage {
  return {
    id: 'posted',
    workspaceId: 'w',
    roomId: 'r',
    senderId: 'alice',
    createdAt: '2026-12-02T12:00:00Z',
    submissionId: input.submissionId,
    content: input.content,
    attachments: [],
  };
}

test('a two-file-only message retries just the interrupted file with its original identifier', async () => {
  const first = sample('笔记.txt'),
    second = sample('名单.txt');
  jest.spyOn(picker, 'pickAttachments').mockResolvedValue([first, second]);
  const discard = jest.spyOn(picker, 'discardAttachment').mockImplementation(() => {});
  const upload = jest
    .spyOn(api, 'uploadRoomFile')
    .mockResolvedValueOnce(fileReceipt(first))
    .mockRejectedValueOnce(new AuthError('network'))
    .mockResolvedValueOnce(fileReceipt(second));
  const post = jest.spyOn(api, 'postRoomMessage').mockImplementation(async (_s, _r, input) => message(input));
  const afterSent = jest.fn();
  const context = scope();
  const app = render(
    <MemberChatComposer scope={context} roomId="r" canSend denied={() => {}} afterSent={afterSent} />,
  );
  await waitFor(() => expect(app.getByRole('button', { name: '展开聊天工具' })).toBeEnabled());
  fireEvent.press(app.getByRole('button', { name: '展开聊天工具' }));
  fireEvent.press(app.getByRole('button', { name: '选择成员聊天附件' }));
  await app.findByText(first.name);
  fireEvent.press(app.getByRole('button', { name: '发送成员消息' }));
  await app.findByText(/附件尚未全部发送/);
  expect(post).not.toHaveBeenCalled();
  fireEvent.press(app.getByRole('button', { name: '发送成员消息' }));
  await app.findByText('消息已发送。');
  expect(upload.mock.calls.map((call) => call[2].name)).toEqual([first.name, second.name, second.name]);
  expect(upload.mock.calls[2][3]).toBe(upload.mock.calls[1][3]);
  expect(post.mock.calls[0][2]).toEqual({
    submissionId: expect.any(String),
    content: '',
    attachmentIds: ['uploaded-' + first.name, 'uploaded-' + second.name],
  });
  expect(discard).toHaveBeenCalledTimes(2);
  expect(afterSent).toHaveBeenCalledTimes(1);
});

test('an uncertain post is read-only after reopening and explicit retry reuses its original ID and contents', async () => {
  const post = jest
    .spyOn(api, 'postRoomMessage')
    .mockRejectedValueOnce(new AuthError('network'))
    .mockImplementationOnce(async (_s, _r, input) => message(input));
  const read = jest.spyOn(api, 'readRoomReceipt').mockResolvedValue(null);
  const context = scope();
  const view = <MemberChatComposer scope={context} roomId="r" canSend denied={() => {}} afterSent={() => {}} />;
  const first = render(view);
  await waitFor(() => expect(first.getByLabelText('成员聊天消息')).toBeEnabled());
  fireEvent.changeText(first.getByLabelText('成员聊天消息'), '约好周三再聊。');
  fireEvent.press(first.getByRole('button', { name: '发送成员消息' }));
  await first.findByText('发送结果待核对。');
  first.unmount();
  const reopened = render(view);
  await reopened.findByRole('button', { name: '重试原消息' });
  expect(read).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
  fireEvent.press(reopened.getByRole('button', { name: '重试原消息' }));
  await reopened.findByText('消息已发送。');
  expect(post.mock.calls[0][2]).toEqual(post.mock.calls[1][2]);
  expect(post.mock.calls[1][2].content).toBe('约好周三再聊。');
});

test('a completed file upload survives temporary read failure without reposting bytes', async () => {
  const f = sample('排班.txt');
  jest.spyOn(picker, 'pickAttachments').mockResolvedValue([f]);
  jest.spyOn(picker, 'discardAttachment').mockImplementation(() => {});
  let complete!: () => void;
  const upload = jest.spyOn(api, 'uploadRoomFile').mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = () => resolve(fileReceipt(f));
      }),
  );
  const post = jest.spyOn(api, 'postRoomMessage').mockImplementation(async (_s, _r, input) => message(input));
  const context = scope();
  const renderComposer = (canSend: boolean) => (
    <MemberChatComposer scope={context} roomId="r" canSend={canSend} denied={() => {}} afterSent={() => {}} />
  );
  const app = render(renderComposer(true));
  await waitFor(() => expect(app.getByRole('button', { name: '展开聊天工具' })).toBeEnabled());
  fireEvent.press(app.getByRole('button', { name: '展开聊天工具' }));
  fireEvent.press(app.getByRole('button', { name: '选择成员聊天附件' }));
  await app.findByText(f.name);
  fireEvent.press(app.getByRole('button', { name: '发送成员消息' }));
  await waitFor(() => expect(upload).toHaveBeenCalled());
  app.rerender(renderComposer(false));
  await act(async () => complete());
  expect(post).not.toHaveBeenCalled();
  app.rerender(renderComposer(true));
  await waitFor(() => expect(app.getByRole('button', { name: '发送成员消息' })).toBeEnabled());
  fireEvent.press(app.getByRole('button', { name: '发送成员消息' }));
  await app.findByText('消息已发送。');
  expect(upload).toHaveBeenCalledTimes(1);
});

test('account and conversation changes isolate unfinished text and release the previous picker handles', async () => {
  const context = scope();
  const room = (id: string, user: string): api.MemberRoom => ({
    id,
    workspaceId: 'w',
    title: '房间',
    kind: 'group',
    ownerId: user,
    members: [{ id: user, name: user }],
    updatedAt: '2026-12-02T12:00:00Z',
  });
  jest.spyOn(api, 'readMemberRoom').mockImplementation(async (s, id) => room(id, s.userId));
  jest.spyOn(api, 'listRoomMessages').mockResolvedValue({ messages: [], nextCursor: null });
  const f = sample('report.txt');
  jest.spyOn(picker, 'pickAttachments').mockResolvedValue([f]);
  const discard = jest.spyOn(picker, 'discardAttachment').mockImplementation(() => {});
  const screen = (userId: string, conversationId: string) => (
    <MemberChatScreen
      {...context}
      userId={userId}
      conversationId={conversationId}
      fontScale={2}
      invalidation={0}
      onOpen={() => {}}
    />
  );
  const app = render(screen('alice', 'r1'));
  await waitFor(() => expect(app.getByRole('button', { name: '展开聊天工具' })).toBeEnabled());
  fireEvent.press(app.getByRole('button', { name: '展开聊天工具' }));
  fireEvent.changeText(app.getByLabelText('成员聊天消息'), '林杉的私人草稿');
  fireEvent.press(app.getByRole('button', { name: '选择成员聊天附件' }));
  await app.findByText(f.name);
  app.rerender(screen('alice', 'r2'));
  await waitFor(() => expect(app.getByLabelText('成员聊天消息').props.value).toBe(''));
  expect(app.queryByText(f.name)).toBeNull();
  expect(discard).toHaveBeenCalledWith(f);
  app.rerender(screen('bob', 'r1'));
  await waitFor(() => expect(app.getByLabelText('成员聊天消息').props.value).toBe(''));
  expect(app.queryByText(f.name)).toBeNull();
  app.rerender(screen('alice', 'r1'));
  await app.findByText(f.name);
  expect(app.getByLabelText('成员聊天消息').props.value).toBe('林杉的私人草稿');
  expect(app.getByText('请重新选择文件')).toBeTruthy();
  expect(app.getByRole('button', { name: '发送成员消息' })).toBeDisabled();
});

test('the system file picker can return while private history is hidden, but sending waits for fresh authorization', async () => {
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
  const context = scope(),
    f = sample('公告.txt');
  const room: api.MemberRoom = {
    id: 'r',
    workspaceId: 'w',
    title: '成员群',
    kind: 'group',
    ownerId: 'alice',
    members: [{ id: 'alice', name: '林杉' }],
    updatedAt: '2026-12-02T12:00:00Z',
  };
  const read = jest.spyOn(api, 'readMemberRoom').mockResolvedValue(room);
  jest.spyOn(api, 'listRoomMessages').mockResolvedValue({ messages: [], nextCursor: null });
  let select!: (files: PickedAttachment[]) => void, authorize!: (room: api.MemberRoom) => void;
  jest.spyOn(picker, 'pickAttachments').mockImplementation(
    () =>
      new Promise((resolve) => {
        select = resolve;
      }),
  );
  const post = jest.spyOn(api, 'postRoomMessage').mockImplementation(async (_s, _r, input) => message(input));
  const upload = jest.spyOn(api, 'uploadRoomFile').mockResolvedValue(fileReceipt(f));
  const app = render(
    <MemberChatScreen {...context} conversationId="r" fontScale={2} invalidation={0} onOpen={() => {}} />,
  );
  await waitFor(() => expect(app.getByRole('button', { name: '展开聊天工具' })).toBeEnabled());
  fireEvent.press(app.getByRole('button', { name: '展开聊天工具' }));
  fireEvent.press(app.getByRole('button', { name: '选择成员聊天附件' }));
  transition('background');
  expect(app.queryByText(room.title)).toBeNull();
  expect(app.queryByRole('button', { name: '发送成员消息' })).toBeNull();
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        authorize = resolve;
      }),
  );
  transition('active');
  await act(async () => select([f]));
  expect(app.queryByText(f.name)).toBeNull();
  expect(upload).not.toHaveBeenCalled();
  await act(async () => authorize(room));
  await app.findByText(f.name);
  fireEvent.press(app.getByRole('button', { name: '发送成员消息' }));
  await app.findByText('消息已发送。');
  expect(post).toHaveBeenCalledTimes(1);
});
