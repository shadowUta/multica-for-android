import {afterEach,expect,test} from '@jest/globals';
import {act,fireEvent,render,waitFor} from '@testing-library/react-native';
import {AppState} from 'react-native';
import {AgentManagementEntry} from '../src/AgentManagementPanel';
import type {ManagerScope} from '../src/agentManagementApi';
const old=AppState.currentState;afterEach(()=>{AppState.currentState=old;});
test('advanced settings request the environment only on demand and hide it when ownership is lost',async()=>{
  AppState.currentState='active';let owner='u',envReads=0;
  const s={workspace:{id:'w',slug:'demo'},userId:'u',connection:{request:async(p:string)=>{
    if(p.endsWith('/members'))return [{id:'m',user_id:'u',workspace_id:'w',name:'Alice',role:'member'}];
    if(p==='/api/runtimes')return [{id:'r',provider:'codex',workspace_id:'w'}];
    if(p==='/api/agents/a/env'){envReads++;return {agent_id:'a',custom_env:{EXAMPLE:'synthetic-secret'}};}
    return {id:'a',workspace_id:'w',owner_id:owner,name:'QA',permission_mode:'private',runtime_id:'r',custom_env_key_count:1};
  }} as ManagerScope['connection']};
  const draw=(invalidation:number)=><AgentManagementEntry scope={s} id="a" invalidation={invalidation} onChanged={async()=>{}}/>;
  const app=render(draw(0));const press=async(role:'button'|'radio',name:string)=>{const item=await app.findByRole(role,{name});await act(async()=>fireEvent.press(item));};
  await press('button','身份、授权与部署');await press('button','高级设置 · 身份与开场白');await press('radio','高级设置 · 环境变量');
  expect(envReads).toBe(0);await press('button','查看变量名称');await app.findByText('EXAMPLE');expect(envReads).toBe(1);expect(app.queryByText('synthetic-secret')).toBeNull();
  await press('button','EXAMPLE');expect(app.getByLabelText('替换变量值').props.secureTextEntry).toBe(true);
  owner='other';app.rerender(draw(1));await waitFor(()=>expect(app.queryByLabelText('替换变量值')).toBeNull());
  expect(app.queryByText('EXAMPLE')).toBeNull();
});
test('OpenClaw exposes a separate model override and does not populate the replacement credential',async()=>{
  AppState.currentState='active';const config={mode:'gateway',model_override:'provider/example',gateway:{token:'***'}};
  const s={workspace:{id:'w',slug:'demo'},userId:'u',connection:{request:async(p:string)=>{
    if(p.endsWith('/members'))return [{id:'m',user_id:'u',workspace_id:'w',role:'owner'}];
    if(p==='/api/runtimes')return [{id:'r',provider:'openclaw',workspace_id:'w'}];
    return {id:'a',workspace_id:'w',runtime_id:'r',owner_id:'u',name:'QA',permission_mode:'private',runtime_config:config,model:'persona-id'};
  }} as ManagerScope['connection']};
  const app=render(<AgentManagementEntry scope={s} id="a" invalidation={0} onChanged={async()=>{}}/>);
  const press=async(role:'button'|'radio',name:string)=>{const item=await app.findByRole(role,{name});await act(async()=>fireEvent.press(item));};
  await press('button','身份、授权与部署');await press('button','高级设置 · 身份与开场白');await press('radio','高级设置 · 运行配置');
  const input=await app.findByLabelText('底层模型覆盖');expect(input.props.value).toBe('provider/example');
  expect(app.getByLabelText('新的网关令牌').props.value).toBe('');expect(app.getByLabelText('新的网关令牌').props.secureTextEntry).toBe(true);
  expect(app.queryByText('***')).toBeNull();
});
