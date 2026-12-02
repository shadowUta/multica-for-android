import { jest, test, expect, beforeEach } from '@jest/globals';
import { requireNativeModule } from 'expo';
import { attachmentFileTransport } from '../src/attachmentFileTransport.android';
import { attachmentUploadTransport, pickAttachment } from '../src/attachmentSelection.android';
import { AuthError } from '../src/auth';

jest.mock('expo', () => ({ requireNativeModule: jest.fn() }));

const viewer = {
  begin: () => 'stage', response: async () => ({ status: 200 }), save: async () => true,
  close: jest.fn(), discard: jest.fn(), localUri: () => 'file:///private/stage/report.txt',
  beginExport: jest.fn(() => 'export'), cancelExport: jest.fn(), exportResult: jest.fn(async () => {}),
};
const docs = {
  beginPick: jest.fn(() => 'selection-job'),
  pick: jest.fn(async () => ({ id: 'picked', name: 'a', size: 0, mime: 'text/plain' })),
  cancelPick: jest.fn(), discard: jest.fn(),
  chooseDestination: jest.fn(async (): Promise<string | null> => 'content://docs/new'),
  beginUpload: jest.fn(() => 'call'), cancelUpload: jest.fn(),
  uploadResult: jest.fn(async () => ({ status: 200, text: '{"id":"attachment"}' })),
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(requireNativeModule).mockImplementation(<T,>(name: string) =>
    (name === 'MulticaAttachmentViewer' ? viewer : docs) as T);
});

test('leaving while the document provider is reading cancels and discards any late selection', async () => {
  const controller = new AbortController();
  docs.pick.mockImplementationOnce(async () => {
    controller.abort();
    return { id: 'late', name: 'sample', size: 0, mime: 'text/plain' };
  });
  await expect(pickAttachment(controller.signal)).rejects.toMatchObject({ kind: 'sessionChange' });
  expect(docs.cancelPick).toHaveBeenCalledWith('selection-job');
  expect(docs.discard).toHaveBeenCalledWith('late');
});

async function saved() {
  const response = await attachmentFileTransport('https://example.test/file', {
    headers: {}, signal: new AbortController().signal,
  });
  return response.save('report.txt', 8);
}

test('Save As verifies again after the system picker and copies only after that check', async () => {
  const stage = await saved();
  const verify = jest.fn(async () => { expect(docs.chooseDestination).toHaveBeenCalled(); });
  docs.chooseDestination.mockResolvedValueOnce(null);
  await expect(stage.saveAs!('text/plain', verify)).resolves.toBe(false);
  expect(verify).not.toHaveBeenCalled();
  await expect(stage.saveAs!('text/plain', async () => { throw new AuthError('forbidden'); }))
    .rejects.toMatchObject({ kind: 'forbidden' });
  expect(viewer.beginExport).not.toHaveBeenCalled();
  await expect(stage.saveAs!('text/plain', verify)).resolves.toBe(true);
  expect(viewer.beginExport).toHaveBeenCalledWith('stage', 'content://docs/new');
  expect(viewer.exportResult).toHaveBeenCalledTimes(1);
});

test('cancellation while the picker is open prevents writing to its returned document', async () => {
  const stage = await saved();
  const controller = new AbortController();
  docs.chooseDestination.mockImplementationOnce(async () => {
    controller.abort();
    return 'content://docs/new';
  });
  await expect(stage.saveAs!('image/png', async () => {}, controller.signal)).rejects.toMatchObject({ kind: 'sessionChange' });
  expect(viewer.beginExport).not.toHaveBeenCalled();
});

test('multipart sends the selected handle to one bound target and never resubmits an ambiguous reply', async () => {
  const options = { headers: { Authorization: 'Bearer synthetic' }, signal: new AbortController().signal,
    file: { id: 'selection', name: 'report.txt', mime: 'text/plain', size: 8 }, target: { chatSessionId: 'session' } };
  const url = 'https://127.0.0.1:19893/api/upload-file';
  expect(await attachmentUploadTransport(url, options)).toEqual({ status: 200, body: { id: 'attachment' } });
  expect(docs.beginUpload).toHaveBeenCalledWith(url, options.headers, 'selection', { chat_session_id: 'session' });
  docs.uploadResult.mockRejectedValueOnce(new Error('disconnected'));
  await expect(attachmentUploadTransport(url, { ...options, target: { issueId: 'issue' } })).rejects.toMatchObject({ kind: 'network' });
  expect(docs.beginUpload).toHaveBeenCalledWith(url, options.headers, 'selection', { issue_id: 'issue' });
  expect(docs.beginUpload).toHaveBeenCalledTimes(2);
});

test('member room multipart sends only the file and uses its dedicated operation key', async () => {
  const room='10000000-0000-4000-8000-000000000001';
  const key='20000000-0000-4000-8000-000000000001';
  const url='https://workspace.test/api/member-chat/rooms/'+room+'/files';
  const headers={Authorization:'Bearer fixture','X-Workspace-Slug':'team','Idempotency-Key':key};
  docs.uploadResult.mockResolvedValueOnce({status:201,text:'{"id":"saved"}'});
  const result=await attachmentUploadTransport(url,{headers,signal:new AbortController().signal,
    file:{id:'selected',name:'report.txt',size:3,mime:'text/plain'},target:{memberRoomId:room}});
  expect(result).toEqual({status:201,body:{id:'saved'}});
  expect(docs.beginUpload).toHaveBeenCalledWith(url,headers,'selected',{});
});
