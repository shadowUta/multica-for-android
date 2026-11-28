import { Alert } from 'react-native';
import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { requireNativeModule } from 'expo';
import { makeApi } from '../src/auth';
import { attachmentFileTransport } from '../src/attachmentFileTransport.android';
import { IssueResources } from '../src/IssueResources';
import type { WorkspaceConnection } from '../src/workspaces';

jest.mock('expo', () => ({ requireNativeModule: jest.fn() }));
jest.mock('../src/attachmentFileTransport', () => jest.requireActual('../src/attachmentFileTransport.android'));

test.each([
  ['ERR_ATTACHMENT_DISK_SPACE', '手机存储空间不足，请释放空间后重试。', false],
  ['ERR_ATTACHMENT_DISK_SPACE_CAN_CLEAR', '手机存储空间不足，请释放空间后重试。', true],
  ['ERR_ATTACHMENT_CACHE_FULL', '附件缓存已满。可清理已打开的附件后重试。', true],
])('shows the native attachment error %s and opens the file after retry', async (code, message, canClear) => {
  const native = {
    begin: jest.fn<() => string>().mockReturnValueOnce('first').mockReturnValueOnce('retry'),
    response: jest.fn(async () => ({ status: 200 })),
    save: jest.fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(Object.assign(new Error('Native save failed'), { code }))
      .mockResolvedValueOnce(true),
    close: jest.fn(),
    discard: jest.fn(),
    open: jest.fn(),
    clearViewed: jest.fn(async () => {}),
  };
  jest.mocked(requireNativeModule).mockReturnValue(native);
  const api = makeApi(async () => { throw new Error('Unexpected network request'); }, 'test', attachmentFileTransport);
  const workspace = { id: 'ws', name: 'Fixture workspace', slug: 'fixture' };
  const issue = { id: '1', projectId: 'a', title: 'Issue', identifier: 'DEMO-1', status: 'todo', statusName: '',
    assigneeId: '', assigneeType: '', assignmentKnown: true };
  const file = { id: 'att', issue_id: issue.id, workspace_id: workspace.id, filename: 'fixture.dat',
    size_bytes: 8, content_type: 'application/octet-stream' };
  const connection: WorkspaceConnection = {
    request: async (path) => {
      if (path.endsWith('/attachments')) return [file];
      if (path.endsWith('/children')) return { issues: [] };
      if (path.endsWith('/duplicates')) return { duplicates: [], duplicate_of: null };
      throw new Error(path);
    },
    authenticateSocket: jest.fn(),
    downloadAttachment: jest.fn<WorkspaceConnection['downloadAttachment']>(),
    downloadAttachmentFile: (slug, id, name, size, signal) =>
      api.downloadAttachmentFile('https://fixture.example', 'fixture-token', slug, id, name, size, () => {}, signal),
  };
  const app = render(<IssueResources connection={connection} workspace={workspace} issue={issue} invalidation={0}
    disabled={false} refreshIssue={async () => issue} onIssue={jest.fn()} />);
  const button = { name: '打开附件 fixture.dat' };

  fireEvent.press(await app.findByRole('button', button));
  await app.findByText(message);
  expect(native.open).not.toHaveBeenCalled();
  expect(native.discard).toHaveBeenCalledWith('first');
  expect(native.close).toHaveBeenCalledWith('first');

  const clearButton = { name: '清理已打开的附件' };
  if (!canClear) expect(app.queryByRole('button', clearButton)).toBeNull();
  if (canClear) {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      fireEvent.press(app.getByRole('button', clearButton));
      expect(native.clearViewed).not.toHaveBeenCalled();
      await act(async () => {
        alert.mock.calls[0][2]?.find((entry) => entry.style === 'destructive')?.onPress?.();
      });
      await app.findByText('已清理已打开的附件，请重试。');
      expect(native.clearViewed).toHaveBeenCalledTimes(1);
    } finally {
      alert.mockRestore();
    }
  }

  fireEvent.press(app.getByRole('button', button));
  await waitFor(() => expect(native.open).toHaveBeenCalledWith('retry', file.content_type));
  expect(native.discard).toHaveBeenCalledTimes(1);
  expect(app.queryByText(message)).toBeNull();
});
