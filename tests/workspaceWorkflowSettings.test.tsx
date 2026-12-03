import {afterEach,expect,test} from '@jest/globals';
import {act,fireEvent,render} from '@testing-library/react-native';
import {AppState} from 'react-native';
import {WorkspaceWorkflowSettings} from '../src/WorkspaceWorkflowSettings';
import type {AdminScope} from '../src/administrationApi';

const prior=AppState.currentState;
afterEach(()=>{AppState.currentState=prior;});
test('configure labels from the management screen, require deletion confirmation and hide admin-only fields after role loss',async()=>{
  AppState.currentState='active';
  let role='owner';
  const rows:Record<string,unknown>[]=[];
  const workspace={id:'w',slug:'wa',name:'demo'};
  const request:AdminScope['connection']['request']=async(path,method,_slug,body)=>{
    if(path.endsWith('/members'))return [{id:'m',user_id:'u',workspace_id:'w',role,name:'成员'}];
    if(path.startsWith('/api/labels?'))return {labels:[...rows]};
    if(path.startsWith('/api/properties?'))return {properties:[]};
    if(path==='/api/labels' && method==='POST'){
      const row={...body,id:'x',workspace_id:'w',updated_at:'t'};rows.push(row);return row;
    }
    if(path==='/api/labels/x' && method==='DELETE'){rows.pop();return null;}
    throw Error(path);
  };
  const connection={request} as AdminScope['connection'];
  const view=(i:number)=><WorkspaceWorkflowSettings workspace={workspace} connection={connection} userId="u" invalidation={i} onBack={()=>{}}/>;
  const app=render(view(0));
  const press=async(name:string)=>{const el=await app.findByRole('button',{name});await act(async()=>fireEvent.press(el));};
  await press('新建议题标签');await act(async()=>fireEvent.changeText(await app.findByLabelText('名称'),'测试标签'));
  await press('保存');await app.findByText('测试标签');await press('删除测试标签');
  expect(rows.length).toBe(1);await press('取消');await app.findByText('测试标签');
  await press('删除测试标签');await press('确认删除');await app.findByText('此列表暂无项目。');
  await press('设置项目 · 议题标签');await act(async()=>fireEvent.press(await app.findByRole('radio',{name:'设置项目 · 自定义属性'})));
  await press('新建自定义属性');
  await app.findByLabelText('名称');role='member';app.rerender(view(1));
  await app.findByText('当前账号无法管理此项，或内容已移除。');expect(app.queryByLabelText('名称')).toBeNull();
});
