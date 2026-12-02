import { expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { createRef } from 'react';
import { SquadMembers } from '../src/SquadMembers';
import { WorkspaceCreateScreen } from '../src/WorkspaceCreateScreen';
import { WorkspaceManagementTiles } from '../src/WorkspaceAdministration';
import type { PanelHandle } from '../src/AdminForm';
import type { WorkspaceConnection } from '../src/workspaces';

function scope(request: WorkspaceConnection['request']) {
  const saved = new Map<string, string>();
  const connection: WorkspaceConnection = {
    request, authenticateSocket() {}, downloadAttachment: async () => new Uint8Array(),
    downloadAttachmentFile: async () => { throw new Error('unused'); },
  };
  return { workspace: { id: 'w', slug: 'team', name: 'Test' }, userId: 'alice', origin: 'https://test.example',
    connection, storageFor: (k: string) => ({ read: async () => saved.get(k) ?? null, write: async (v: string) => { saved.set(k,v); } }) };
}

test('workspace tools remain available without an active workspace role', () => {
  const switchWs = jest.fn(), addWs = jest.fn();
  const app = render(<WorkspaceManagementTiles onSwitchWorkspace={switchWs} onAddWorkspace={addWs} />);
  fireEvent.press(app.getByRole('button', { name: '切换工作区' }));
  fireEvent.press(app.getByRole('button', { name: '添加工作区' }));
  expect(switchWs).toHaveBeenCalledTimes(1);
  expect(addWs).toHaveBeenCalledTimes(1);
  expect(app.queryByRole('button', { name: '成员与角色' })).toBeNull();
});

test('workspace creation validates the slug and recovers a lost response with a directory read', async () => {
  const workspace = { id: 'new', name: '设计', slug: 'design-team' };
  const request = jest.fn<WorkspaceConnection['request']>(async (path, method) => {
    if (path === '/api/config') return {};
    if (method === 'POST') throw new TypeError('response lost');
    return [workspace];
  });
  const created = jest.fn();
  const app = render(<WorkspaceCreateScreen {...scope(request)} onCancel={() => {}} onCreated={created} />);
  const field = app.getByLabelText('工作区名称');
  await waitFor(() => expect(field.props.editable).toBe(true));
  fireEvent.changeText(field, '设计');
  fireEvent.changeText(app.getByLabelText('工作区地址标识'), 'bad slug');
  expect(app.getByRole('button', { name: '创建工作区' }).props.accessibilityState.disabled).toBe(true);
  fireEvent.changeText(app.getByLabelText('工作区地址标识'), 'Design-Team');
  fireEvent.press(app.getByRole('button', { name: '创建工作区' }));
  await waitFor(() => expect(created).toHaveBeenCalledWith(workspace));
  expect(request.mock.calls.filter(([,method]) => method === 'POST')).toEqual([
    ['/api/workspaces', 'POST', undefined, { name: '设计', slug: 'design-team' }],
  ]);
});

test('squad cards open individual roles, recheck edits and confirm removal', async () => {
  let role: string | undefined = '初审';
  const squadRow = { id: 's', workspace_id: 'w', name: '设计小队', creator_id: 'alice', leader_id: 'agent' };
  const request = jest.fn<WorkspaceConnection['request']>(async (path, method, _, data) => {
    if (path === '/api/workspaces/w/members') return [{ id:'a', workspace_id:'w', user_id:'alice', role:'owner', name:'Alice' }];
    if (path === '/api/squads/s') return squadRow;
    if (method === 'PATCH') { role=(data as {role:string}).role; return {}; }
    if (method === 'DELETE') { role=undefined; return null; }
    return [{ squad_id:'s', member_type:'agent', member_id:'agent', role:'协调' },
      ...(role === undefined ? [] : [{ squad_id:'s', member_type:'member', member_id:'bob', role }])];
  });
  const people = [{type:'agent' as const,id:'agent',name:'主理人'}, {type:'member' as const,id:'bob',name:'小林'}];
  const app = render(<SquadMembers {...scope(request)} role="owner" invalidation={0} panelRef={createRef<PanelHandle>()}
    squad={{ id:'s', name:'设计小队', leader:'agent', creator:'alice', archived:false, description:'',content:'',mode:'',revision:undefined }}
    people={people} candidates={people} onDetail={() => {}} />);
  const press = async (name: string) => fireEvent.press(await app.findByRole('button',{name}));
  await press('主理人，负责人');
  expect(app.queryByRole('button',{name:'移出小队'})).toBeNull();
  await press('返回小队成员');
  await press('小林，成员');
  fireEvent.changeText(app.getByLabelText('成员分工'),'终审');
  await press('保存成员分工');
  await waitFor(() => expect(role).toBe('终审'));
  await press('小林，成员');
  await press('移出小队');
  expect(role).toBe('终审');
  await press('确认移出小队');
  await waitFor(() => expect(role).toBeUndefined());
  expect(request.mock.calls.filter(([,method]) => method === 'DELETE')).toHaveLength(1);
});
