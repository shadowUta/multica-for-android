import {afterEach,expect,test} from '@jest/globals';
import {act,fireEvent,render} from '@testing-library/react-native';
import {AppState} from 'react-native';
import type {AdminScope} from '../src/administrationApi';
import {WorkspaceRuntimeManagement} from '../src/WorkspaceRuntimeManagement';
const old=AppState.currentState;afterEach(()=>{AppState.currentState=old;});
test('native management keeps private diagnostics scoped and applies a changed name through readback',async()=>{
  AppState.currentState='active';
  let name='';const logs:string[]=[];
  const connection={request:async(path:string,method:string,_slug:string,body?:{custom_name?:string})=>{
    logs.push(method+' '+path);
    if(path.endsWith('/members'))return [{id:'m',workspace_id:'w',user_id:'me',role:'admin',name:'Admin'}];
    if(path.endsWith('/runtime-profiles'))return {runtime_profiles:[]};
    if(path==='/api/runtimes')return [{id:'r',workspace_id:'w',name:'Device',custom_name:name,device_info:'private-device',
      owner_id:'other',status:'online',visibility:'private',runtime_mode:'local',shared_with:[],metadata:{cli_version:'1.0.0'}}];
    if(path==='/api/runtimes/r' && method==='PATCH'){name=body?.custom_name ?? '';return {};}
    throw Error(path);
  }} as AdminScope['connection'];
  const app=render(<WorkspaceRuntimeManagement workspace={{id:'w',name:'W',slug:'wa'}} initialRuntimeId="r" userId="me"
    connection={connection} invalidation={0} onBack={()=>{}}/>);
  const press=async(n:string)=>{const btn=await app.findByRole('button',{name:n});await act(async()=>fireEvent.press(btn));};
  await app.findByText('设备所有者尚未向当前账号开放诊断数据。');
  expect(app.queryByText('private-device')).toBeNull();expect(app.queryByText('设备共享权限')).toBeNull();
  await press('名称与并发设置');await act(async()=>fireEvent.changeText(await app.findByLabelText('设备显示名称'),'新机器'));
  await press('保存设备设置');await app.findByText('新机器');expect(logs.some(p=>p.includes('rate-limits'))).toBe(false);
  expect(logs.filter(s=>s==='PATCH /api/runtimes/r')).toHaveLength(1);
});
