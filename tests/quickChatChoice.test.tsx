import {expect,jest,test} from '@jest/globals';
import {fireEvent,render,waitFor} from '@testing-library/react-native';
import {QuickChatChoice} from '../src/QuickChatChoice';
import type {WorkspaceConnection} from '../src/workspaces';
test('a stale personal default falls back to the last callable agent and a new choice is saved locally',async()=>{
  let raw=JSON.stringify({agent:'no-longer-shared'});
  const storage={read:async()=>raw,write:async(s:string)=>{raw=s;}},start=jest.fn();
  const connection={request:async(path:string)=>path.endsWith('/members')?[{workspace_id:'space',user_id:'me',role:'member'}]:
    ['Alpha','Beta'].map(name=>({id:name,name,workspace_id:'space',owner_id:'me'}))} as WorkspaceConnection;
  const view=render(<QuickChatChoice workspace={{id:'space',slug:'qa'}} userId="me" connection={connection} storage={storage}
    start={start} last="Beta" disabled={false}/>);
  fireEvent.press(await view.findByRole('button',{name:'问 Beta'}));
  expect(start).toHaveBeenCalledWith(expect.objectContaining({id:'Beta',callable:true}));
  fireEvent.press(view.getByText('快捷聊天设置'));
  fireEvent.press(view.getByText('快捷聊天对象 · 上次聊天的智能体'));
  fireEvent.press(view.getByText('Alpha'));
  await waitFor(()=>expect(JSON.parse(raw)).toEqual({agent:'Alpha'}));
  expect(view.getByText('问 Alpha')).toBeVisible();
});
