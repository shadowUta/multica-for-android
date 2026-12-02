import { expect, jest, test } from '@jest/globals';
import { fireEvent, render } from '@testing-library/react-native';
import { useState } from 'react';
import { ProjectList, type ProjectFilter } from '../src/ProjectList';
import type { WorkspaceConnection } from '../src/workspaces';

test('archive and search combine on the server and clearing a query retains the active tab', async () => {
  const workspace = { id: 'space', name: 'Workspace', slug: 'work' };
  const request = jest.fn<WorkspaceConnection['request']>(async (path, method, slug) => {
    expect(method).toBe('GET');
    expect(slug).toBe(workspace.slug);
    const params = new URL(path, 'https://fixture.test').searchParams;
    const archived = params.get('archived') === 'only';
    const query = params.get('q');
    const title = archived ? 'A & B' : 'Current Project';
    const projects = query && !title.includes(query) ? [] : [{ id: 'p', workspace_id: 'space', title,
      archived_at: archived ? '2026-12-01' : null, visibility: 'workspace', status: 'planned' }];
    return { projects, total: projects.length, has_more: false };
  });
  const connection: WorkspaceConnection = { request, authenticateSocket() {}, downloadAttachment: async () => new Uint8Array(),
    downloadAttachmentFile: async () => { throw Error(); } };
  const select = jest.fn();
  function Directory() {
    const [filter, setFilter] = useState<ProjectFilter>({ query: '', archived: false });
    const [offsets, onPage] = useState([0]);
    return <ProjectList workspace={workspace} connection={connection} invalidation={0} onSelect={select}
      offsets={offsets} onPage={onPage} filter={filter} onFilter={setFilter} />;
  }
  const ui = render(<Directory />);
  await ui.findByText('Current Project');
  expect(ui.queryByRole('button', { name: '新建项目' })).toBeNull();
  fireEvent.press(ui.getByRole('tab', { name: '已归档' }));
  await ui.findByText('A & B');
  fireEvent.changeText(ui.getByLabelText('搜索项目名称'), 'missing &');
  fireEvent.press(ui.getByRole('button', { name: '执行项目搜索' }));
  await ui.findByText('没有匹配的项目，请调整搜索名称。');
  expect(request.mock.calls.at(-1)?.[0]).toBe('/api/projects?limit=30&offset=0&q=missing%20%26&archived=only');
  fireEvent.press(ui.getByRole('button', { name: '清除项目搜索' }));
  await ui.findByText('A & B');
  fireEvent.press(ui.getByRole('button', { name: 'A & B · 项目 · p' }));
  expect(select).toHaveBeenCalledWith('p');
});
