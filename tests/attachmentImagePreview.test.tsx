import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Dimensions, Image } from 'react-native';
import { AttachmentActions } from '../src/AttachmentActions';
import type { WorkspaceConnection } from '../src/workspaces';

function example(mime: string, size = 640) {
  const file = { id: 'image', name: '图像', mime, size };
  const staged = { localUri: 'file:///private/image', open: jest.fn(), discard: jest.fn() };
  const connection: WorkspaceConnection = {
    request: async () => { throw Error('unexpected'); }, authenticateSocket: () => {},
    downloadAttachment: async () => { throw Error('unexpected'); },
    downloadAttachmentFile: async () => staged,
  };
  const app = render(<AttachmentActions file={file} connection={connection}
    workspace={{ id: 'workspace', slug: 'test' }} verify={async () => {}} />);
  fireEvent.press(app.getByLabelText('打开附件 图像'));
  return { app, staged };
}

test('a live font-scale update gives the filename full width even when window metrics stay unchanged', () => {
  const oldWindow = Dimensions.get('window'), oldScreen = Dimensions.get('screen');
  const frame = { width: 410, height: 800, scale: 2, fontScale: 1 };
  const card = (fontScale: number) => <AttachmentActions fontScale={fontScale}
    file={{ id: 'file', name: 'notes.txt', mime: 'text/plain; charset=utf-8', size: 47 }}
    connection={{ request: async () => [], authenticateSocket: () => {}, downloadAttachment: async () => new Uint8Array(),
      downloadAttachmentFile: async () => { throw new Error('unexpected'); } }}
    workspace={{ id: 'w', slug: 'w' }} verify={async () => {}} />;
  try {
    act(() => Dimensions.set({ window: frame, screen: frame }));
    const app = render(card(1));
    expect(app.getByLabelText('打开附件 notes.txt')).not.toHaveStyle({ alignSelf: 'stretch' });
    app.rerender(card(2));
    expect(app.getByLabelText('打开附件 notes.txt')).toHaveStyle({ alignSelf: 'stretch' });
    expect(app.getByText('文本 · 47 B')).toBeTruthy();
    app.unmount();
  } finally {
    act(() => Dimensions.set({ window: oldWindow, screen: oldScreen }));
  }
});

test.each(['image/png', 'image/jpeg'])('%s previews from private storage, follows rotation and discards once on close', async mime => {
  const probe = jest.spyOn(Image, 'getSize').mockImplementation(async () => ({ width: 400, height: 600 }));
  const oldWindow = Dimensions.get('window');
  const oldScreen = Dimensions.get('screen');
  try {
    const { app, staged } = example(mime);
    const image = await app.findByLabelText('图像');
    expect(image.props.source).toEqual({ uri: staged.localUri });
    expect(image.props.resizeMode).toBe('contain');
    expect(image.props.resizeMethod).toBe('resize');
    for (const [width, height] of [[360, 800], [800, 360]]) {
      act(() => Dimensions.set({ window: { ...oldWindow, width, height }, screen: { ...oldScreen, width, height } }));
      expect(app.getByTestId('attachment-media-viewport')).toHaveStyle({ flex: 1 });
      expect(app.getByLabelText('图像')).toHaveStyle({ width: '100%', flex: 1 });
    }
    expect(staged.open).not.toHaveBeenCalled();
    expect(staged.discard).not.toHaveBeenCalled();
    fireEvent.press(app.getByRole('button', { name: '关闭附件预览' }));
    expect(app.queryByLabelText('图像')).toBeNull();
    app.unmount();
    expect(staged.discard).toHaveBeenCalledTimes(1);
  } finally {
    act(() => Dimensions.set({ window: oldWindow, screen: oldScreen }));
    probe.mockRestore();
  }
});

test.each([
  { bytes: 15, width: 5000, height: 5000, readSize: true },
  { bytes: 16 * 1024 * 1024 + 1, width: 40, height: 50, readSize: false },
])('oversized image opens in the Android viewer ($bytes bytes, $width × $height)', async ({ bytes, width, height, readSize }) => {
  const probe = jest.spyOn(Image, 'getSize').mockImplementation(async () => ({ width, height }));
  try {
    const { app, staged } = example('image/png', bytes);
    await waitFor(() => expect(staged.open).toHaveBeenCalledWith('image/png'));
    expect(probe).toHaveBeenCalledTimes(Number(readSize));
    expect(app.queryByRole('button', { name: '关闭附件预览' })).toBeNull();
    expect(staged.discard).not.toHaveBeenCalled();
  } finally {
    probe.mockRestore();
  }
});

test('a failed pixel decode releases the stage and reports the download option', async () => {
  const probe = jest.spyOn(Image, 'getSize').mockImplementation(async () => ({ width: 12, height: 12 }));
  try {
    const { app, staged } = example('image/jpeg');
    fireEvent(await app.findByLabelText('图像'), 'error', { nativeEvent: { error: 'decode failed' } });
    expect(app.getByText('图片无法解码。可下载文件后查看。')).toBeTruthy();
    expect(staged.discard).toHaveBeenCalledTimes(1);
    expect(app.queryByRole('button', { name: '关闭附件预览' })).toBeNull();
  } finally {
    probe.mockRestore();
  }
});
