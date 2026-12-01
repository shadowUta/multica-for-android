import { expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { AttachmentActions } from '../src/AttachmentActions';
import { AuthError, type DocumentPage, type StagedAttachment } from '../src/auth';
import type { WorkspaceConnection } from '../src/workspaces';

function show(name: string, mime: string, pages: DocumentPage[]) {
  let permitted = true;
  const staged: StagedAttachment = { open: jest.fn(), discard: jest.fn(),
    documentPage: jest.fn(async (_format, index: number) => pages[index]) };
  const unused = async (): Promise<never> => { throw new Error('Unexpected read'); };
  const connection: WorkspaceConnection = { request: unused, authenticateSocket() {},
    downloadAttachment: unused, downloadAttachmentFile: async () => staged };
  const app = render(<AttachmentActions file={{ id: 'file', name, mime, size: 3000 }} connection={connection}
    workspace={{ slug: 'test', id: 'workspace' }} verify={async () => { if (!permitted) throw new AuthError('forbidden'); }} />);
  fireEvent.press(app.getByLabelText('打开附件 ' + name));
  return { app, staged, deny: () => { permitted = false; } };
}

test('a PDF opens in the app, can switch to selectable text, and discards the document after revocation', async () => {
  const { app, staged, deny } = show('报告.pdf', 'application/pdf', [
    { title: '', total: 2, image: 'data:image/jpeg;base64,/9j/', ratio: .75, text: '第一页正文' },
    { title: '', total: 2, image: 'data:image/jpeg;base64,/9j/', ratio: .75, text: '第二页正文' },
  ]);
  await app.findByLabelText('PDF 第 1 页');
  fireEvent.press(app.getByText('阅读本页文字'));
  await app.findByText('第一页正文');
  fireEvent.press(app.getByText('下一页'));
  await app.findByText('第二页正文');
  deny();
  fireEvent.press(app.getByText('上一页'));
  await waitFor(() => expect(app.queryByText('第二页正文')).toBeNull());
  expect(staged.discard).toHaveBeenCalled();
  expect(staged.open).not.toHaveBeenCalled();
});

test('a spreadsheet shows sheet names and cell text in the app even when served with a generic MIME type', async () => {
  const { app, staged } = show('预算.xlsx', 'application/octet-stream', [
    { title: '采购', text: 'A1  样品    B1  32', total: 1 },
  ]);
  await app.findByText('A1  样品    B1  32');
  expect(app.getByText(/采购 · 第 1/)).toBeVisible();
  expect(staged.documentPage).toHaveBeenCalledWith('xlsx', 0);
});
