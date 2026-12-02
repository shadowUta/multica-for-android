import { expect, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { AuthError } from '../src/auth';
import { WorkspaceDocuments } from '../src/WorkspaceDocuments';
import type { WorkspaceConnection } from '../src/workspaces';

test('the file browser shows a scoped path and requires a separate confirmation for deleting a document or empty folder', async () => {
  const prev = AppState.currentState;
  AppState.currentState = 'active';
  const common = { workspace_id: 'space', created_by_type: 'member', created_by_id: 'u', updated_at: '2026-12-02T09:30:00Z' };
  let folders = [{ ...common, id: 'guides', parent_id: null, title: 'Guides' }];
  let docs = [{ ...common, id: 'notes', folder_id: 'guides', title: 'Notes', revision: 7 }];
  const writes: string[] = [];
  const props = {
    workspace: { name: 'W', slug: 'w', id: 'space' }, origin: 'https://fixture.test', userId: 'u', invalidation: 0,
    connection: { request: async (path: string, method: string) => {
      if (path.endsWith('/members')) return [{ workspace_id: 'space', user_id: 'u', role: 'member' }];
      if (method === 'GET' && path === '/api/docs') return { folders, docs };
      if (method === 'DELETE') {
        writes.push(path);
        if (path === '/api/docs/notes') docs = [];
        else if (path === '/api/doc-folders/guides') folders = [];
        return null;
      }
      throw new Error(path);
    } } as WorkspaceConnection,
  };
  const view = render(<WorkspaceDocuments {...props} />);
  const tap = async (label: string) => {
    const control = await view.findByRole('button', { name: label });
    await act(async () => fireEvent.press(control));
  };
  try {
    await view.findByRole('button', { name: /文件夹，Guides，1 项/ });
    await tap('管理文件夹「Guides」');
    expect(await view.findByRole('button', { name: '删除文件夹' })).toBeDisabled();
    await tap('返回目录');
    fireEvent.press(await view.findByText('Guides'));
    await view.findByRole('button', { name: '转到工作区文档' });
    await view.findByRole('button', { name: /文档，Notes，修订 7/ });
    await tap('管理文档「Notes」');
    await tap('删除文档');
    expect(writes).toEqual([]);
    expect(view.getByText(/全部历史版本/)).toBeVisible();
    await tap('确认删除文档');
    await view.findByText('此目录为空。');
    await tap('转到工作区文档');
    await tap('管理文件夹「Guides」');
    await tap('删除文件夹'); await tap('确认删除文件夹');
    await view.findByText('此目录为空。');
    expect(writes).toEqual(['/api/docs/notes', '/api/doc-folders/guides']);
  } finally { view.unmount(); AppState.currentState = prev; }
});

test('a lost create response survives reopening without posting the same folder again', async () => {
  const prev = AppState.currentState;
  AppState.currentState = 'active';
  const saved = new Map<string, string>();
  let posts = 0;
  const folder = { id: 'new', parent_id: null, workspace_id: 'space', title: 'Drafts' };
  const props = {
    workspace: { name: 'W', slug: 'w', id: 'space' }, origin: 'https://fixture.test', userId: 'u', invalidation: 0,
    storageFor: (key: string) => ({ read: async () => saved.get(key) ?? null, write: async (value: string) => { saved.set(key, value); } }),
    connection: { request: async (path: string, method: string) => {
      if (path.endsWith('/members')) return [{ workspace_id: 'space', user_id: 'u', role: 'member' }];
      if (method === 'POST' && path === '/api/doc-folders') { posts++; throw new AuthError('network'); }
      return { folders: posts ? [folder] : [], docs: [] };
    } } as WorkspaceConnection,
  };
  let view = render(<WorkspaceDocuments {...props} />);
  try {
    fireEvent.press(await view.findByText('新建文件夹'));
    await waitFor(() => expect(view.getByLabelText('文档或文件夹名称')).toHaveProp('editable', true));
    fireEvent.changeText(view.getByLabelText('文档或文件夹名称'), 'Drafts');
    fireEvent.press(view.getByText('确认创建'));
    await view.findByText(/当前目录有 1 个同名项目/);
    view.unmount();
    view = render(<WorkspaceDocuments {...props} />);
    fireEvent.press(await view.findByText('新建文件夹'));
    fireEvent.press(await view.findByText('刷新目录核对'));
    await view.findByText(/当前目录有 1 个同名项目/);
    expect(view.queryByText('确认创建')).toBeNull();
    expect(posts).toBe(1);
  } finally { view.unmount(); AppState.currentState = prev; }
});

test('a newer revision retires an open delete confirmation and a read-only member cannot open file writes', async () => {
  let revision = 2;
  let role = 'admin';
  const writes: string[] = [];
  const connection = { request: async (path: string, method: string) => {
    if (method !== 'GET') { writes.push(method); throw new Error('Unexpected write'); }
    if (path.endsWith('/members')) return [{ workspace_id: 'space', user_id: 'u', role }];
    const row = { workspace_id: 'space', id: 'doc', folder_id: null, title: 'Review notes', revision, content: 'Review body' };
    return path === '/api/docs' ? { docs: [row], folders: [] } : row;
  } } as WorkspaceConnection;
  const props = { workspace: { id: 'space', slug: 'w', name: 'W' }, origin: 'https://fixture.test', userId: 'u', connection };
  const view = render(<WorkspaceDocuments {...props} invalidation={0} />);
  fireEvent.press(await view.findByLabelText('管理文档「Review notes」'));
  fireEvent.press(await view.findByText('删除文档'));
  await view.findByText('确认删除文档');
  revision++;
  view.rerender(<WorkspaceDocuments {...props} invalidation={1} />);
  await view.findByText('目录已更新，请重新选择要操作的项目。');
  expect(view.queryByText('确认删除文档')).toBeNull();
  role = 'guest';
  view.rerender(<WorkspaceDocuments {...props} invalidation={2} />);
  await waitFor(() => expect(view.queryByText('新建文档')).toBeNull());
  expect(view.queryByLabelText('管理文档「Review notes」')).toBeNull();
  fireEvent.press(view.getByText('Review notes'));
  await view.findByText('只读 · 修订 3');
  expect(view.queryByText('编辑文档')).toBeNull();
  expect(writes).toEqual([]);
});

test('a conflicting save preserves local text while integrating the latest scoped revision', async () => {
  const prev = AppState.currentState;
  AppState.currentState = 'active';
  let row = { workspace_id: 'space', id: 'doc', folder_id: 'folder', title: 'Notes', content: 'Base', revision: 3 };
  const puts: object[] = [];
  const connection = { request: async (path: string, method?: string, _slug?: string, body?: { base_revision?: number; content?: string }) => {
    if (path.endsWith('/members')) return [{ workspace_id: 'space', user_id: 'u', role: 'member' }];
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
    fireEvent.press(await view.findByText('Folder'));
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
    if (path.endsWith('/members')) return ['u', 'other'].map(user_id => ({ workspace_id: 'space', user_id, role: 'member' }));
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

test('restores new document and folder titles by directory and account after sidebar unmount', async () => {
  const values = new Map<string, string>();
  const storageFor = (key: string) => ({ read: async () => values.get(key) ?? null, write: async (v: string) => { values.set(key, v); } });
  const folders = [{ id: 'parent', title: 'Parent', parent_id: null, workspace_id: 'space' }];
  const connection = { request: async (path: string) => path.endsWith('/members')
    ? ['u', 'other'].map(user_id => ({ workspace_id: 'space', user_id, role: 'member', name: user_id }))
    : { docs: [], folders } } as unknown as WorkspaceConnection;
  const props = { workspace: { name: 'W', id: 'space', slug: 'w' }, connection, origin: 'https://fixture.test', userId: 'u', invalidation: 0, storageFor };
  const enter = async (folder: boolean, kind: '文档' | '文件夹', userId = 'u') => {
    const v = render(<WorkspaceDocuments {...props} userId={userId} />);
    if (folder) fireEvent.press(await v.findByText('Parent'));
    fireEvent.press(await v.findByText('新建' + kind));
    await waitFor(() => expect(v.getByLabelText('文档或文件夹名称').props.editable).toBe(true));
    return v;
  };
  let v = await enter(true, '文档');
  fireEvent.changeText(v.getByLabelText('文档或文件夹名称'), 'Directory report'); v.unmount();
  v = await enter(true, '文件夹');
  expect(v.getByLabelText('文档或文件夹名称').props.value).toBe('');
  fireEvent.changeText(v.getByLabelText('文档或文件夹名称'), 'Directory folder'); v.unmount();
  for (const [parent, kind, user, title] of [
    [false, '文档', 'u', ''], [true, '文档', 'other', ''],
    [true, '文档', 'u', 'Directory report'], [true, '文件夹', 'u', 'Directory folder'],
  ] as const) {
    v = await enter(parent, kind, user);
    expect(v.getByLabelText('文档或文件夹名称').props.value).toBe(title); v.unmount();
  }
});
