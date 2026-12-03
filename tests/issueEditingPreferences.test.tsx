import {expect,jest,test} from '@jest/globals';
import {fireEvent,render,waitFor} from '@testing-library/react-native';
import {AppState,Image,View} from 'react-native';
import {CommentAttachments} from '../src/CommentAttachmentImages';
import {CreateIssueFields} from '../src/CreateIssueFields';
import {CommentPreferencesProvider,IssueEditingPreferences,WorkspaceIssuePreferences} from '../src/IssueEditingPreferences';
import type {SessionStorage} from '../src/session';
import type {WorkspaceConnection} from '../src/workspaces';

const workspace={id:'w',slug:'team',name:'Team'};
function memory(){
  let value:string|null=null;
  return {read:async()=>value,write:async(v:string)=>{value=v;}};
}
const conn:WorkspaceConnection={request:async()=>[],authenticateSocket:()=>{},
  downloadAttachment:async()=>new Uint8Array(),downloadAttachmentFile:async()=>{throw Error('unexpected file');}};
const scope={workspace,userId:'me',connection:conn};

test('create-field visibility is scoped, persists across visits, and never hides a populated field',async()=>{
  const records=new Map<string,SessionStorage>();
  const factory=(key:string)=>{if(!records.has(key))records.set(key,memory());return records.get(key)!;};
  const ui=(id:string,dueDate='')=><View><WorkspaceIssuePreferences scope={id} workspace={id} storageFor={factory}>
    <IssueEditingPreferences/><CreateIssueFields scope={scope} mode="quick" labels={{}} fields={{dueDate}} change={()=>{}}/>
  </WorkspaceIssuePreferences></View>;
  const app=render(ui('space-a'));
  const heading=app.getByText('议题编辑与评论');
  expect(app.queryByText('优先级 · 默认')).toBeNull();
  fireEvent.press(app.getByLabelText('快速创建优先级，已收起'));
  expect(app.getByText('优先级 · 默认')).toBeTruthy();
  await waitFor(async()=>expect(await factory('issue.fields.space-a').read()).toContain('priority'));
  app.rerender(ui('space-b'));
  expect(app.getByText('议题编辑与评论')).toBe(heading);
  expect(app.queryByText('优先级 · 默认')).toBeNull();
  fireEvent.press(app.getByText('更多字段'));
  expect(app.getByLabelText('截止日期（YYYY-MM-DD）')).toBeTruthy();
  fireEvent.press(app.getByText('收起更多字段'));
  expect(app.queryByLabelText('截止日期（YYYY-MM-DD）')).toBeNull();
  app.rerender(ui('space-b','2027-01-01'));
  expect(app.getByLabelText('截止日期（YYYY-MM-DD）').props.value).toBe('2027-01-01');
  app.rerender(ui('space-a'));
  await waitFor(()=>expect(app.getByText('优先级 · 默认')).toBeTruthy());
});

test('a verified comment image changes layout without another download, and the full-screen action remains accessible',async()=>{
  const prev=AppState.currentState;
  AppState.currentState='active';
  const size=jest.spyOn(Image,'getSize').mockImplementation(async()=>({width:100,height:200}));
  const discard=jest.fn(), storage=memory(), file={id:'f',name:'sample.png',size:22,mime:'image/png'};
  const download=jest.fn(async()=>({open:jest.fn(),discard,localUri:'file:///app-private/sample.png'}));
  const c={...conn,request:async()=>({id:'f',workspace_id:'w',comment_id:'c',issue_id:'i',filename:file.name,content_type:file.mime,size_bytes:file.size}),downloadAttachmentFile:download};
  const comment={id:'c',parentId:'',authorId:'me',authorType:'user',content:'image',createdAt:'',deleted:false,files:[file]};
  try{
    const app=render(<CommentPreferencesProvider storage={storage}><IssueEditingPreferences/>
      <CommentAttachments comment={comment} issueId="i" connection={c} workspace={workspace}/></CommentPreferencesProvider>);
    await app.findByLabelText('全屏查看 sample.png');
    expect(app.UNSAFE_getByType(Image).props.resizeMode).toBe('cover');
    fireEvent.press(app.getByText('评论图片布局 · 缩略图'));
    fireEvent.press(app.getByRole('radio',{name:'评论图片布局 · 按正文宽度展开'}));
    expect(app.UNSAFE_getByType(Image).props.resizeMode).toBe('contain');
    expect(download).toHaveBeenCalledTimes(1);
    fireEvent.press(app.getByText('议题列表打开方式 · 宽屏时在列表旁打开'));
    fireEvent.press(app.getByRole('radio',{name:'议题列表打开方式 · 始终打开独立页面'}));
    fireEvent.press(app.getByText('运行中的智能体回复 · 补充到当前运行'));
    fireEvent.press(app.getByRole('radio',{name:'运行中的智能体回复 · 当前运行结束后跟进'}));
    await waitFor(async()=>expect(JSON.parse((await storage.read())!)).toEqual({images:'full',reply:'after_run',issueOpen:'page'}));
    app.unmount();
    expect(discard).toHaveBeenCalledTimes(1);
  }finally{size.mockRestore();AppState.currentState=prev;}
});
