import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { WorkspaceMcpSettings } from '../src/WorkspaceMcpSettings';
import * as shared from '../src/workspaceMcpApi';
import * as agent from '../src/agentMcpApi';
import type { WorkspaceConnection } from '../src/workspaces';

jest.mock('../src/workspaceMcpApi', () => ({
  ...jest.requireActual<typeof import('../src/workspaceMcpApi')>('../src/workspaceMcpApi'),
  changeMcpLibrary: jest.fn(), readMcpDirectory: jest.fn(), changeMcpBinding: jest.fn(),
}));
jest.mock('../src/agentMcpApi', () => ({
  readAgentMcp: jest.fn(), readPrivateMcpConfig: jest.fn(), changePrivateMcp: jest.fn(), readRuntimeMcp: jest.fn(),
}));
const sharedServer = { id:'shared', name:'manuals', updated:'t1', transport:'http', count:0 };
const privateItem = { container:'mcpServers' as const, name:'owned', enabled:true, transport:'sse' };
const agentData = { name:'Helper', canEdit:true, own:[privateItem], updated:'t1', redacted:false, runtimeId:'r', bindings:[] };
const workspace = {id:'w',slug:'demo',name:'Demo'}, conn={} as WorkspaceConnection;
const state = AppState.currentState;
beforeEach(() => {
  AppState.currentState='active';
  jest.clearAllMocks();
  jest.mocked(shared.readMcpDirectory).mockResolvedValue({canManage:true, servers:[sharedServer], agents:[{id:'a',name:'Helper'}]});
  jest.mocked(shared.changeMcpLibrary).mockResolvedValue(undefined);
  jest.mocked(agent.readAgentMcp).mockResolvedValue(agentData);
  jest.mocked(agent.readPrivateMcpConfig).mockResolvedValue({type:'sse',url:'https://sample.invalid/private',headers:{Authorization:'synthetic'}});
});
afterEach(() => { AppState.currentState=state; });
function setup() {
  const back=jest.fn();
  const component = (userId:string,origin='https://test.invalid') => <WorkspaceMcpSettings workspace={workspace} connection={conn}
    userId={userId} origin={origin} onBack={back} invalidation={0} />;
  const view=render(component('alice'));
  const press=async (name:string) => { const button=await view.findByRole('button',{name}); await act(async()=>{fireEvent.press(button);}); };
  return {view,press,component};
}
test('writes a masked full workspace entry, keeping rename and deletion separate',async()=>{
  const {view,press}=setup();
  await press('添加工作区服务');
  fireEvent.changeText(view.getByLabelText('服务名称'),'notes');
  expect(view.getByLabelText('服务 URL').props.secureTextEntry).toBe(true);
  fireEvent.changeText(view.getByLabelText('服务 URL'),'https://sample.invalid/notes');
  fireEvent.changeText(view.getByLabelText('请求头（JSON 对象，可选）'),'{"Authorization":"test-value"}');
  await press('保存');
  expect(shared.changeMcpLibrary).toHaveBeenCalledWith(expect.anything(),{type:'create',name:'notes',
    config:{type:'http',url:'https://sample.invalid/notes',headers:{Authorization:'test-value'}}},expect.any(Function));
  await press('改名 manuals');
  expect(view.queryByLabelText('服务 URL')).toBeNull();
  fireEvent.changeText(view.getByLabelText('服务名称'),'documentation');
  await press('保存');
  expect(shared.changeMcpLibrary).toHaveBeenLastCalledWith(expect.anything(),{type:'rename',base:sharedServer,name:'documentation'},expect.any(Function));
  await press('删除 manuals');
  expect(shared.changeMcpLibrary).toHaveBeenCalledTimes(2);
  await press('确认删除服务');
  expect(shared.changeMcpLibrary).toHaveBeenCalledTimes(3);
});
test('private settings reveal only inside the authorized editor; switching account drops the editor and secrets',async()=>{
  const {view,press,component}=setup();
  await press('Helper');
  await view.findByText('owned');
  expect(agent.readPrivateMcpConfig).not.toHaveBeenCalled();
  await press('编辑专属配置 owned');
  const field=await view.findByLabelText('服务配置 JSON');
  expect(field.props.secureTextEntry).toBe(true);
  await press('显示配置内容');
  expect(view.getByLabelText('服务配置 JSON').props.secureTextEntry).toBe(false);
  jest.mocked(shared.readMcpDirectory).mockResolvedValue({canManage:false,servers:[sharedServer],agents:[{id:'a',name:'Helper'}]});
  jest.mocked(agent.readAgentMcp).mockResolvedValue({...agentData,canEdit:false,redacted:true,own:[]});
  view.rerender(component('bob','https://other.invalid'));
  await view.findByText('manuals');
  expect(view.queryByLabelText('服务配置 JSON')).toBeNull();
  expect(view.queryByRole('button',{name:'添加工作区服务'})).toBeNull();
  await press('Helper');
  await view.findByText('当前权限或工作区策略隐藏了专属配置。');
  await waitFor(()=>expect(view.queryByRole('button',{name:'关联 manuals'})).toBeNull());
});
