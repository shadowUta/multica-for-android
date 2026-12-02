import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { AuthError } from '../src/auth';
import { MemberChatAttachment } from '../src/MemberChatAttachment';
import type { MemberFile } from '../src/memberChat';
import type { WorkspaceConnection } from '../src/workspaces';

const id = (n: number) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [ws, user, room, message, fileId] = Array.from({ length: 5 }, (_, i) => id(i + 1));
const file: MemberFile = {
  workspaceId: ws,
  uploaderId: user,
  roomId: room,
  messageId: message,
  id: fileId,
  name: 'notes.txt',
  mime: 'text/plain',
  size: 8,
};
function fixture(mime = file.mime) {
  let allowed = true;
  const verify = jest.fn<WorkspaceConnection['request']>(async (path) => {
    if (!allowed) throw new AuthError('missing');
    expect(path).toBe('/api/member-chat/rooms/' + room + '/files/' + fileId);
    return {
      id: fileId,
      workspace_id: ws,
      uploader_id: user,
      room_id: room,
      message_id: message,
      content_type: mime,
      filename: file.name,
      size_bytes: file.size,
    };
  });
  const staged = {
    open: jest.fn(),
    discard: jest.fn(),
    saveAs: jest.fn(async (_mime: string, check: () => Promise<void>) => {
      await check();
      return true;
    }),
  };
  const bytes = jest.fn<WorkspaceConnection['downloadAttachment']>(async () =>
    new TextEncoder().encode('room txt'),
  );
  const stage = jest.fn<WorkspaceConnection['downloadAttachmentFile']>(async () => staged);
  const scope = {
    workspace: { id: ws, slug: 'team' },
    userId: user,
    connection: {
      request: verify,
      downloadAttachment: bytes,
      downloadAttachmentFile: stage,
      authenticateSocket() {},
    },
  };
  const lost = jest.fn();
  const draw = (disabled = false) => (
    <MemberChatAttachment
      file={{ ...file, mime }}
      scope={scope}
      roomId={room}
      messageId={message}
      onAccessLost={lost}
      disabled={disabled}
    />
  );
  return {
    view: render(draw()),
    draw,
    bytes,
    stage,
    staged,
    verify,
    lost,
    revoke: () => {
      allowed = false;
    },
  };
}

test('an open member preview rechecks access and removes its content on revocation', async () => {
  jest.useFakeTimers();
  const original = AppState.currentState;
  AppState.currentState = 'active';
  try {
    const { view, bytes, verify, lost, revoke } = fixture();
    fireEvent.press(view.getByRole('button', { name: '打开附件 notes.txt' }));
    await view.findByText('room txt');
    expect(bytes).toHaveBeenCalledWith('team', fileId, 8, expect.anything(), room);
    expect(verify).toHaveBeenCalledTimes(2);
    revoke();
    await act(async () => jest.advanceTimersByTime(5_000));
    await waitFor(() => expect(view.queryByText('room txt')).toBeNull());
    expect(lost).toHaveBeenCalledTimes(1);
    expect(bytes).toHaveBeenCalledTimes(1);
  } finally {
    AppState.currentState = original;
    jest.useRealTimers();
  }
});
test('unsupported private files have no external viewer grant; a user-chosen copy rechecks before export', async () => {
  const { view, staged, stage, verify, revoke } = fixture('application/octet-stream');
  fireEvent.press(view.getByRole('button', { name: '打开附件 notes.txt' }));
  await view.findByText('此文件无法在聊天室内预览。可下载到所选位置。');
  expect(staged.open).not.toHaveBeenCalled();
  expect(staged.discard).toHaveBeenCalledTimes(1);
  expect(stage).toHaveBeenCalledWith('team', fileId, 'notes.txt', 8, expect.anything(), room);
  staged.saveAs.mockImplementationOnce(async (_mime, check) => {
    revoke();
    await check();
    return true;
  });
  fireEvent.press(view.getByRole('button', { name: '下载附件 notes.txt' }));
  await view.findByText('当前账号无权打开，或资源已移除。');
  expect(view.queryByText('已保存到所选位置。')).toBeNull();
  expect(verify).toHaveBeenCalledTimes(5);
  expect(staged.discard).toHaveBeenCalledTimes(2);
});
