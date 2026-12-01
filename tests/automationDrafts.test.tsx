import { expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { WorkspaceAutomations } from '../src/WorkspaceAutomations';
import { AuthError } from '../src/auth';
import type { WorkspaceConnection } from '../src/workspaces';

function scenario() {
  const values = new Map<string,string>();
  const storageFor = (key:string) => ({read:async()=>values.get(key) ?? null,write:async(value:string)=>{values.set(key,value);}});
  const state = {version:'first',title:'Daily',description:'Original',reject:true};
  let creation: Promise<void> | undefined;
  const root = '/api/autopilots';
  const request = jest.fn<WorkspaceConnection['request']>(async (path,method,slug,body) => {
    const row = {id:'daily',workspace_id:slug,title:state.title,description:state.description,updated_at:state.version,
      can_write:true,status:'active',execution_mode:'run_only'};
    if (path===root && method==='GET') return {autopilots:[row]};
    if (path===root+'/daily' && method==='GET') return {autopilot:row,triggers:[]};
    if (path.includes('/runs?')) return {runs:[],total:0};
    if (state.reject) throw new AuthError('request');
    if (path===root && method==='POST') {
      await creation;
      return {...row,...body,id:'created'};
    }
    if (path===root+'/daily' && method==='PATCH') {
      Object.assign(state,body); state.version='saved'; return {...row,...body,updated_at:'saved'};
    }
    if (path===root+'/daily/triggers' && method==='POST') return {id:'cron-id',autopilot_id:'daily',kind:'schedule'};
    throw Error(path);
  });
  const connection: WorkspaceConnection = {request, authenticateSocket(){},downloadAttachment:async()=>new Uint8Array(),
    downloadAttachmentFile:async()=>{throw Error();}};
  function open(userId='alice',origin='https://service.test',workspace='team') {
    const view=render(<WorkspaceAutomations storageFor={storageFor} connection={connection} workspace={{id:workspace,slug:workspace}}
      userId={userId} origin={origin} invalidation={0} agents={[{id:'agent',name:'Agent',callable:true,runtimeId:'runtime'}]} />);
    const press=async(name:string)=>fireEvent.press(await view.findByRole('button',{name}));
    const field=async(label:string)=>{
      await waitFor(()=>expect(view.getByLabelText(label).props.editable).toBe(true));
      return view.getByLabelText(label);
    };
    const enter=async(name:string,value:string)=>fireEvent.changeText(await field(name),value);
    const detail=async()=>fireEvent.press(await view.findByText(state.title));
    return {view,press,field,enter,detail};
  }
  return {state,open,values,request,waitForCreate:(delay:Promise<void>)=>{creation=delay;}};
}

test('new automation retains rejected title, instructions, agent and mode only at the original account, workspace and origin',async()=>{
  const {open,request}=scenario();
  let page=open();
  await page.press('新建自动化');
  await page.enter('规则名称','Tomorrow');
  await page.enter('执行说明','Hours of planning');
  await page.press('创建议题'); await page.press('Agent');
  await page.press('创建规则');
  await page.view.findByText('服务未接受这些内容，请检查后重试。');
  expect((await page.field('执行说明')).props.value).toBe('Hours of planning');
  page.view.unmount();
  for (const [user,host,work] of [['bob','https://service.test','team'],['alice','https://other.test','team'],['alice','https://service.test','other']]) {
    page=open(user,host,work); await page.press('新建自动化');
    expect((await page.field('规则名称')).props.value).toBe(''); page.view.unmount();
  }
  page=open(); await page.press('新建自动化');
  expect((await page.field('规则名称')).props.value).toBe('Tomorrow');
  expect((await page.field('执行说明')).props.value).toBe('Hours of planning');
  expect(request.mock.calls.filter(([,method])=>method==='POST')).toHaveLength(1);
  await page.press('创建规则');
  await waitFor(()=>expect(request.mock.calls.filter(([,method])=>method==='POST')).toHaveLength(2));
  expect(request.mock.calls.filter(([,method])=>method==='POST').at(-1)?.[3]).toEqual({title:'Tomorrow',description:'Hours of planning',
    execution_mode:'create_issue',assignee_type:'agent',assignee_id:'agent'});
});

test('a delayed receipt from a closed page does not erase a newer draft or submit it',async()=>{
  const {open,values,request,state,waitForCreate}=scenario();
  let release = ()=>{};
  waitForCreate(new Promise<void>(done=>{release=done;}));
  state.reject=false;
  let page=open(); await page.press('新建自动化');
  await page.enter('规则名称','First'); await page.press('Agent'); await page.press('创建规则');
  await waitFor(()=>expect(request.mock.calls.filter(([,method])=>method==='POST')).toHaveLength(1));
  page.view.unmount();
  page=open(); await page.press('新建自动化');
  expect((await page.field('规则名称')).props.value).toBe('First');
  await page.enter('规则名称','Newer edit');
  await waitFor(()=>expect([...values.values()].some(v=>v.includes('Newer edit'))).toBe(true));
  release();
  page.view.unmount();
  page=open(); await page.press('新建自动化');
  expect((await page.field('规则名称')).props.value).toBe('Newer edit');
  expect(request.mock.calls.filter(([,method])=>method==='POST')).toHaveLength(1);
});

test('rule edit and Cron remain independent through rejection, navigation, conflict and confirmed save',async()=>{
  const {open,request,state}=scenario();
  let page=open(); await page.detail(); await page.press('编辑规则');
  await page.enter('规则名称','Edited'); await page.enter('执行说明','Personal draft');
  await page.press('确认操作'); await page.view.findByText('服务未接受这些内容，请检查后重试。');
  expect((await page.field('执行说明')).props.value).toBe('Personal draft');
  await page.press('添加定时触发器'); await page.enter('Cron 表达式','5 4 * * *'); await page.enter('时区','Asia/Singapore');
  await page.press('确认操作');
  await waitFor(()=>expect(request.mock.calls.filter(([path])=>path.endsWith('/triggers'))).toHaveLength(1));
  expect((await page.field('时区')).props.value).toBe('Asia/Singapore');
  page.view.unmount();
  state.version='someone-edited'; state.title='Server change'; state.reject=false;
  page=open(); await page.detail(); await page.press('编辑规则');
  expect((await page.field('规则名称')).props.value).toBe('Edited');
  await page.press('确认操作');
  expect(request.mock.calls.filter(([,method])=>method==='PATCH')).toHaveLength(1);
  await page.press('已核对最新规则，保留我的修改'); await page.press('确认操作');
  await page.view.findByText('规则已更新。');
  expect(state.title).toBe('Edited');
  await page.press('添加定时触发器');
  expect((await page.field('Cron 表达式')).props.value).toBe('5 4 * * *');
  await page.press('确认操作'); await page.view.findByText('定时触发器已创建。');
  page.view.unmount();
  page=open(); await page.detail(); await page.press('添加定时触发器');
  expect((await page.field('Cron 表达式')).props.value).toBe('');
  expect((await page.field('时区')).props.value).toBe('UTC');
});
