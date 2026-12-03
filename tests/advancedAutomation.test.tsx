import {afterEach,expect,test} from '@jest/globals';
import {act,fireEvent,render} from '@testing-library/react-native';
import {AppState} from 'react-native';
import {AdvancedAutomation,SystemWakeupSettings} from '../src/AdvancedAutomation';
import type {AdminScope} from '../src/administrationApi';
const old=AppState.currentState;afterEach(()=>{AppState.currentState=old;});
test('webhook address appears only on demand, rotation requires confirmation and revocation removes the secret field',async()=>{
  AppState.currentState='active';
  let stamp=1,writable=true,token='synthetic_one',writes=0;
  const raw=()=>({id:'t',autopilot_id:'a',kind:'webhook',provider:'github',enabled:true,updated_at:String(stamp),label:'事件入口',webhook_token:token});
  const scope={userId:'u',workspace:{id:'w',slug:'wa',name:'w'},connection:{request:async(path:string,method:string)=>{
    if(method==='POST'){expect(path).toBe('/api/autopilots/a/triggers/t/rotate-webhook-token');writes++;stamp++;token='synthetic_two';return raw();}
    return {autopilot:{workspace_id:'w',id:'a',title:'QA',updated_at:'x',can_write:writable},triggers:[raw()]};
  }} as AdminScope['connection']};
  const view=(i:number)=><AdvancedAutomation scope={scope} origin="https://test.invalid" id="a" invalidation={i} onDelete={()=>{}}/>;
  const app=render(view(0));const press=async(name:string)=>{const b=await app.findByRole('button',{name});await act(async()=>fireEvent.press(b));};
  await app.findByText('事件入口 · 已启用');expect(app.queryByText(/synthetic_one/)).toBeNull();
  await press('查看 Webhook 地址');await app.findByText(/synthetic_one/);
  await press('轮换地址');expect(writes).toBe(0);await press('确认轮换地址');await app.findByText('已从服务核对触发器变更。');
  expect(app.queryByText(/synthetic_one/)).toBeNull();await press('查看 Webhook 地址');await app.findByText(/synthetic_two/);
  await press('设置签名密钥');const field=await app.findByLabelText('新的签名密钥');expect(field.props.secureTextEntry).toBe(true);
  writable=false;app.rerender(view(1));await app.findByText('事件入口 · 已启用');expect(app.queryByLabelText('新的签名密钥')).toBeNull();expect(app.queryByText('查看 Webhook 地址')).toBeNull();
});
test('system defaults show customized issue count to members while preserving admin-only edits',async()=>{
  AppState.currentState='active';
  const scope={userId:'u',workspace:{id:'w',slug:'wa',name:'w'},connection:{request:async(p:string)=>p.endsWith('/members')?
    [{id:'m',user_id:'u',workspace_id:'w',role:'member'}]:[{rule:'child_done',enabled:true,instruction:'',builtin_instruction:'验收指令',customized:3}]} as AdminScope['connection']};
  const app=render(<SystemWakeupSettings scope={scope} invalidation={0}/>);
  await app.findByText('已启用 · 3 个议题已单独配置');await app.findByText('验收指令');expect(app.queryByText('编辑默认唤醒')).toBeNull();
});
