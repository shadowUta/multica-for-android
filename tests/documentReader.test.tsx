import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AttachmentActions } from '../src/AttachmentActions';
import { AuthError, type DocumentPage, type StagedAttachment } from '../src/auth';
import type { WorkspaceConnection } from '../src/workspaces';

function show(name: string, mime: string, pages: DocumentPage[]) {
  let verify = async () => {};
  const staged: StagedAttachment = { open: jest.fn(), discard: jest.fn(),
    documentPage: jest.fn(async (_format, index: number) => pages[index]) };
  const unused = async (): Promise<never> => { throw new Error('Unexpected read'); };
  const connection: WorkspaceConnection = { request: unused, authenticateSocket() {},
    downloadAttachment: unused, downloadAttachmentFile: async () => staged };
  const app = render(<AttachmentActions file={{ id: 'file', name, mime, size: 3000 }} connection={connection}
    workspace={{ slug: 'test', id: 'workspace' }} verify={() => verify()} />);
  fireEvent.press(app.getByLabelText('打开附件 ' + name));
  return { app, staged, setVerify: (next:()=>Promise<void>) => { verify = next; } };
}

test('a PDF opens in the app, can switch to selectable text, and discards the document after revocation', async () => {
  const { app, staged, setVerify } = show('报告.pdf', 'application/pdf', [
    { title: '', total: 2, image: 'data:image/jpeg;base64,/9j/', ratio: .75, text: '第一页正文' },
    { title: '', total: 2, image: 'data:image/jpeg;base64,/9j/', ratio: .75, text: '第二页正文' },
  ]);
  await app.findByLabelText('PDF 第 1 页');
  fireEvent.press(app.getByText('阅读本页文字'));
  await app.findByText('第一页正文');
  fireEvent.press(app.getByText('下一页'));
  await app.findByText('第二页正文');
  let rejectRead!: (cause:Error)=>void;
  setVerify(()=>new Promise<void>((_,reject)=>{rejectRead=reject;}));
  const previous=app.getByRole('button',{name:'上一页'});
  expect(previous).toBeEnabled();
  await act(async()=>{fireEvent.press(previous);});
  expect(app.queryByText('第二页正文')).toBeNull();
  expect(app.queryByText('第一页正文')).toBeNull();
  expect(staged.documentPage).toHaveBeenCalledTimes(2);
  await act(async()=>rejectRead(new AuthError('forbidden')));
  await waitFor(() => expect(staged.discard).toHaveBeenCalled());
  expect(app.queryByRole('button',{name:'关闭附件预览'})).toBeNull();
  expect(staged.open).not.toHaveBeenCalled();
});

test('a permission loss after decoding also discards the PDF without displaying the decoded page',async()=>{
  const {app,staged,setVerify}=show('双页.pdf','application/pdf',[
    {title:'',total:2,text:'起始页'}, {title:'',total:2,text:'未获准显示的目标页'},
  ]);
  await app.findByText('起始页');
  let check=0;
  let deny!: (reason:Error)=>void;
  setVerify(async()=>{if (++check===2) await new Promise<void>((_,reject)=>{deny=reject;});});
  await act(async()=>{fireEvent.press(app.getByRole('button',{name:'下一页'}));});
  expect(staged.documentPage).toHaveBeenCalledWith('pdf',1);
  expect(app.queryByText('起始页')).toBeNull();
  expect(app.queryByText('未获准显示的目标页')).toBeNull();
  await act(async()=>deny(new AuthError('missing')));
  expect(staged.discard).toHaveBeenCalled();
  expect(app.queryByText('未获准显示的目标页')).toBeNull();
});

test('a spreadsheet shows sheet names and cell text in the app even when served with a generic MIME type', async () => {
  const { app, staged } = show('预算.xlsx', 'application/octet-stream', [
    { title: '采购', text: 'A1  样品    B1  32', total: 1 },
  ]);
  await app.findByText('A1  样品    B1  32');
  expect(app.getByText(/采购 · 第 1/)).toBeVisible();
  expect(staged.documentPage).toHaveBeenCalledWith('xlsx', 0);
});
