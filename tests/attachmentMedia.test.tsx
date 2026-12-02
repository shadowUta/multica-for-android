import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { AttachmentActions } from '../src/AttachmentActions';
import { attachmentMediaKind } from '../src/attachmentMediaFormat';
import { AuthError, type StagedAttachment } from '../src/auth';
import type { WorkspaceConnection } from '../src/workspaces';

jest.mock('../src/AttachmentMedia', () => {
  const { View } = require('react-native') as typeof import('react-native');
  return {
    AttachmentMedia: (props: { kind: string; handle: string; onError: () => void }) =>
      <View testID={props.kind + '/' + props.handle} onTouchEnd={props.onError} />,
  };
});

test.each([
  ['portrait', 'image/jpeg', 'image'],
  ['two.GIF', 'application/octet-stream', 'image'],
  ['unlabelled.img', 'application/octet-stream', 'image'],
  ['frame.avif', '', 'image'],
  ['photo.WEBP', 'binary/octet-stream', 'image'],
  ['clip.MP4', 'application/octet-stream; charset=binary', 'video'],
  ['demo.bin', 'video/mp4', 'video'],
  ['clip.webm', '', 'video'],
  ['document.gif', 'application/pdf', undefined],
  ['instructions.mp4', 'text/plain', undefined],
  ['icon.svg', 'image/svg+xml', undefined],
])('recognizes media from %s and %s', (name, mime, kind) => {
  expect(attachmentMediaKind(String(name), String(mime))).toEqual(kind);
});

function fixture(name: string, room?: string, loading?: Promise<StagedAttachment>) {
  const file = { id: 'file', name, mime: 'application/octet-stream', size: 240 };
  const staged = { mediaHandle: 'private-stage', open: jest.fn(), discard: jest.fn(), saveAs: jest.fn(async () => true) };
  const fetch = jest.fn<WorkspaceConnection['downloadAttachmentFile']>(async () => loading ?? staged);
  const verify = jest.fn<() => Promise<void>>(async () => {});
  const lost = jest.fn();
  const connection: WorkspaceConnection = {
    request: async () => { throw Error('unexpected'); }, authenticateSocket() {},
    downloadAttachment: async () => { throw Error('unexpected'); },
    downloadAttachmentFile: fetch,
  };
  const app = render(<AttachmentActions file={file} connection={connection} workspace={{ slug: 'team', id: 'w' }}
    memberRoomId={room} verify={verify} onAccessLost={lost} />);
  const open = () => fireEvent.press(app.getByLabelText('打开附件 ' + name));
  return { app, staged, fetch, verify, lost, open };
}

test.each([['clip.MP4', 'video'], ['two.GIF', 'image'], ['photo.png', 'image']])(
  '%s opens inside the app, releases on close and can be reopened after decode failure', async (name, kind) => {
    const { app, staged, fetch, verify, open } = fixture(name);
    open();
    const player = await app.findByTestId(kind + '/private-stage');
    expect(fetch).toHaveBeenCalledWith('team', 'file', name, 240, expect.anything());
    expect(verify).toHaveBeenCalledTimes(2);
    fireEvent(player, 'touchEnd');
    expect(app.getByText('设备无法解码此媒体。可下载文件后查看。')).toBeTruthy();
    expect(staged.discard).toHaveBeenCalledTimes(1);
    open();
    await app.findByTestId(kind + '/private-stage');
    expect(app.getByTestId('attachment-media-viewport')).toHaveStyle({ flex: 1 });
    expect(app.getByRole('header', { name })).toBeTruthy();
    fireEvent.press(app.getByRole('button', { name: '关闭附件预览' }));
    expect(staged.discard).toHaveBeenCalledTimes(2);
    expect(staged.open).not.toHaveBeenCalled();
    expect(staged.saveAs).not.toHaveBeenCalled();
  },
);

test('revoking room membership during playback removes the player and its staged file', async () => {
  jest.useFakeTimers();
  const state = AppState.currentState;
  AppState.currentState = 'active';
  try {
    const { app, staged, fetch, verify, lost, open } = fixture('sample.mp4', 'room');
    open();
    await app.findByTestId('video/private-stage');
    expect(fetch).toHaveBeenCalledWith('team', 'file', 'sample.mp4', 240, expect.anything(), 'room');
    verify.mockRejectedValueOnce(new AuthError('forbidden'));
    await act(async () => jest.advanceTimersByTime(5000));
    expect(app.queryByTestId('video/private-stage')).toBeNull();
    expect(lost).toHaveBeenCalledTimes(1);
    expect(staged.discard).toHaveBeenCalledTimes(1);
  } finally {
    AppState.currentState = state;
    jest.useRealTimers();
  }
});

test('a cancelled preparation rejects a late transfer and disposes of its stage', async () => {
  let finish!: (stage: StagedAttachment) => void;
  const loading = new Promise<StagedAttachment>(resolve => { finish = resolve; });
  const { app, staged, fetch, open } = fixture('long.mp4', undefined, loading);
  open();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  expect(app.getByText('正在准备预览…')).toBeTruthy();
  fireEvent.press(app.getByText('取消预览'));
  await act(async () => finish(staged));
  expect(app.queryByTestId('video/private-stage')).toBeNull();
  expect(staged.discard).toHaveBeenCalledTimes(1);
});
