import { expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { IssueAttachmentUpload } from '../src/IssueAttachmentUpload';
import { AuthError } from '../src/auth';
import { pickAttachments, discardAttachment } from '../src/attachmentSelection';
import type { WorkspaceConnection } from '../src/workspaces';

jest.mock('../src/attachmentSelection', () => ({ pickAttachments: jest.fn(), discardAttachment: jest.fn() }));

test('a partially uploaded issue batch retains unattempted files and never repeats verified uploads', async () => {
  const files = ['a', 'b', 'c'].map(id => ({ id, name: id + '.txt', size: 12, mime: 'text/plain' }));
  jest.mocked(pickAttachments).mockResolvedValueOnce(files);
  const upload = jest.fn<NonNullable<WorkspaceConnection['uploadAttachment']>>(async (_workspace, _target, file) => {
    if (file.id === 'b') throw new AuthError('network');
    return { ...file, id: 'stored-' + file.id };
  });
  const unused = async (): Promise<never> => { throw new Error('Unexpected download'); };
  const connection: WorkspaceConnection = { request: async () => [{ workspace_id: 'w', user_id: 'alice', role: 'member' }],
    uploadAttachment: upload, authenticateSocket() {}, downloadAttachment: unused, downloadAttachmentFile: unused };
  const app = render(<IssueAttachmentUpload workspace={{ id: 'w', slug: 'ordinary', name: '工作区' }} connection={connection}
    issueId="issue" identifier="I-1" userId="alice" verify={async () => {}} refresh={async () => []} disabled={false} />);
  fireEvent.press(await app.findByText('选择附件'));
  fireEvent.press(await app.findByText('确认发送附件'));
  await app.findByText(/b.txt 的发送结果待核对/);
  fireEvent.press(app.getByText('确认发送附件'));
  await app.findByText('附件已发送。');
  expect(upload.mock.calls.map(([, , file]) => file.id)).toEqual(['a', 'b', 'c']);
});

test('selecting a document only stages it and a successful upload survives a failed list refresh', async () => {
  const workspace = { id: 'w', slug: 'lab', name: '工作区' };
  const file = { id: 'stage', name: '记录.txt', size: 12, mime: 'text/plain' };
  jest.mocked(pickAttachments).mockResolvedValue([file]);
  const upload = jest.fn<NonNullable<WorkspaceConnection['uploadAttachment']>>(async () => ({ ...file, id: 'stored' }));
  const connection: WorkspaceConnection = { request: async () => [{ user_id: 'alice', workspace_id: 'w', role: 'member' }],
    uploadAttachment: upload, authenticateSocket: jest.fn(), downloadAttachment: jest.fn<WorkspaceConnection['downloadAttachment']>(),
    downloadAttachmentFile: jest.fn<WorkspaceConnection['downloadAttachmentFile']>() };
  const app = render(<IssueAttachmentUpload workspace={workspace} connection={connection} issueId="issue" identifier="LAB-1"
    userId="alice" verify={async () => {}} refresh={async () => { throw new Error('offline'); }} disabled={false} />);
  fireEvent.press(await app.findByText('选择附件'));
  await app.findByText('发送到 LAB-1 · 记录.txt（12 B）');
  expect(upload).not.toHaveBeenCalled();
  const submit = app.getByText('确认发送附件');
  fireEvent.press(submit);
  fireEvent.press(submit);
  await app.findByText('附件已发送。');
  expect(upload).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(discardAttachment).toHaveBeenCalledWith(file));
});
