import { expect, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { AuthError } from '../src/auth';
import { WorkspaceDocuments } from '../src/WorkspaceDocuments';
import type { WorkspaceConnection } from '../src/workspaces';

test('a conflicting save preserves local text while integrating the latest scoped revision', async () => {
  const prev = AppState.currentState;
  AppState.currentState = 'active';
  let row = { workspace_id: 'space', id: 'doc', folder_id: 'folder', title: 'Notes', content: 'Base', revision: 3 };
  const puts: object[] = [];
  const connection = { request: async (path: string, method?: string, _slug?: string, body?: { base_revision?: number; content?: string }) => {
    if (path === '/api/docs') return { folders: [{ id: 'folder', title: 'Folder', workspace_id: 'space', parent_id: null }], docs: [row] };
    if (path.endsWith('/collab-ticket')) return { enabled: false };
    if (path.endsWith('?flush=true')) return row;
    if (method === 'PATCH' && body) {
      puts.push(body);
      if (puts.length === 1) { row = { ...row, content: 'Remote', revision: 4 }; throw new AuthError('conflict'); }
      row = { ...row, content: body.content!, revision: 5 }; return row;
    }
    throw Error('unexpected path ' + path);
  } } as WorkspaceConnection;
  const view = render(<WorkspaceDocuments workspace={{ name: 'W', slug: 'w', id: 'space' }} connection={connection}
    origin="https://fixture.test" invalidation={0} userId="u" />);
  try {
    fireEvent.press(await view.findByText('文件夹 · Folder'));
    fireEvent.press(await view.findByText('Notes'));
    fireEvent.press(await view.findByText('编辑文档'));
    fireEvent.changeText(view.getByLabelText('文档正文'), 'Mine');
    fireEvent.press(view.getByText('保存文档'));
    await waitFor(() => expect(view.getByText('Mine')).toBeTruthy());
    expect(view.getByText('Remote')).toBeTruthy();
    fireEvent.press(view.getByText('对照并合并'));
    expect(view.getByLabelText('合并后的正文').props.value).toEqual('Remote');
    fireEvent.changeText(view.getByLabelText('合并后的正文'), 'Remote + Mine');
    fireEvent.press(view.getByText('采用已核对的合并稿'));
    await act(async () => { fireEvent.press(view.getByText('保存文档')); });
    expect(puts).toEqual([{ base_revision: 3, content: 'Mine' }, { base_revision: 4, content: 'Remote + Mine' }]);
  } finally { view.unmount(); AppState.currentState = prev; }
});

test('restores body and replacement drafts after reopening only for the authorized account and workspace', async () => {
  const workspace = { name: 'W', slug: 'w', id: 'space' };
  const row = { workspace_id: 'space', id: 'doc', folder_id: null, title: 'Report', content: 'Original', revision: 3 };
  const storage = new Map<string, string>();
  const storageFor = (key: string) => ({ read: async () => storage.get(key) ?? null, write: async (value: string) => { storage.set(key, value); } });
  let denied = false;
  const connection = { request: async (path: string) => {
    if (path === '/api/docs') return { folders: [], docs: [row] };
    if (path.endsWith('/collab-ticket')) return { enabled: false };
    if (denied) throw new AuthError('forbidden');
    return row;
  } } as WorkspaceConnection;
  const props = { workspace, connection, origin: 'https://fixture.test', invalidation: 0, userId: 'u', storageFor };
  async function open(userId = 'u') {
    const view = render(<WorkspaceDocuments {...props} userId={userId} />);
    fireEvent.press(await view.findByText('Report'));
    return view;
  }
  let view = await open();
  fireEvent.press(await view.findByText('编辑文档'));
  fireEvent.changeText(view.getByLabelText('文档正文'), 'Private local body');
  view.unmount();
  denied = true;
  view = await open();
  await view.findByText(/当前账号无权访问/);
  expect(view.queryByLabelText('文档正文')).toBeNull();
  expect(view.queryByText('Private local body')).toBeNull();
  view.unmount();
  denied = false;
  view = await open('other');
  fireEvent.press(await view.findByText('编辑文档'));
  expect(view.getByLabelText('文档正文').props.value).toBe('Original');
  view.unmount();
  view = await open();
  expect((await view.findByLabelText('文档正文')).props.value).toBe('Private local body');
  fireEvent.press(view.getByText('返回文档目录'));
  fireEvent.press(view.getByText('放弃修改并返回'));
  await view.findByText('工作区文档');
  fireEvent.press(view.getByText('Report'));
  fireEvent.press(await view.findByText('替换部分正文'));
  fireEvent.changeText(view.getByLabelText('查找原文'), 'Original');
  fireEvent.changeText(view.getByLabelText('替换为'), 'Private replacement');
  view.unmount();
  view = await open();
  expect((await view.findByLabelText('替换为')).props.value).toBe('Private replacement');
  expect(view.getByLabelText('查找原文').props.value).toBe('Original');
  view.unmount();
});
