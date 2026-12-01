import { expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { WorkspaceAdministration } from '../src/WorkspaceAdministration';
import type { WorkspaceConnection } from '../src/workspaces';

function setup(initialRole: string) {
  const state = { role: initialRole, revision: 4, name:'Review', content:'Original text', targetRole:'member', targetProjects:[] as string[] };
  const member = (id:string,user_id:string,role:string) => ({id,user_id,role,name:user_id,workspace_id:'w'});
  const members = () => [member('m1','alice',state.role),{...member('m2','bob',state.targetRole),project_ids:state.targetProjects}];
  const skill = () => ({ id:'skill',workspace_id:'w',name:state.name,description:'Quick checks',content:state.content,created_by:'alice',revision:state.revision });
  const files: {id:string;skill_id:string;path:string;content:string}[]=[];
  const request = jest.fn<WorkspaceConnection['request']>(async (path,method,slug,body) => {
    expect(slug).toBe('team');
    if (path === '/api/workspaces/w/members') return members();
    if (path === '/api/workspaces/w/invitations') return [];
    if (path === '/api/skills') return [skill()];
    if (path === '/api/skills/skill/files?include=metadata') return files.map(f=>({id:f.id,path:f.path,skill_id:f.skill_id}));
    if (path === '/api/skills/skill/files?include=content') return files;
    if (path === '/api/skills/skill/files' && method==='PUT') {
      const input=body as {path:string;content:string;base_revision:number};
      expect(input.base_revision).toBe(state.revision);
      const file={id:'notes',skill_id:'skill',path:input.path,content:input.content};
      files.push(file); state.revision++;
      return file;
    }
    if (path === '/api/skills/skill/versions') return [{id:'snapshot',skill_id:'skill',version:1}];
    if (path === '/api/skills/skill/versions/1') return {skill_id:'skill',version:1,name:'Review',content:'Old text',files:[]};
    if (path === '/api/skills/skill/versions/1/restore') { state.content='Old text'; state.revision++; return skill(); }
    if (path === '/api/skills/skill') {
      if (method === 'PUT') { const change=body as {content:string;base_revision:number}; expect(change.base_revision).toBe(4);
        state.content=change.content; state.revision++; }
      return skill();
    }
    if (path === '/api/workspaces/w/github/installations') return {configured:true,can_manage:state.role==='admin',installations:[]};
    if (path === '/api/workspaces/w/vcs/connections') return {configured:true,available:true,can_manage:state.role==='admin',connections:[]};
    if (path === '/api/workspaces/w/members/m2' && method==='PATCH') return {...members()[1],...body};
    throw Error(path);
  });
  const connection: WorkspaceConnection = {request, authenticateSocket(){},downloadAttachment:async()=>new Uint8Array(),
    downloadAttachmentFile:async()=>{throw Error();}};
  const drafts=new Map<string,string>();
  const storageFor=(key:string)=>({read:async()=>drafts.get(key)??null,write:async(value:string)=>{drafts.set(key,value);}});
  const app=render(<WorkspaceAdministration storageFor={storageFor} workspace={{id:'w',slug:'team',name:'Review team'}} userId="alice" origin="https://team.example.test"
    invalidation={0} connection={connection} />);
  const press=async(title:string)=>fireEvent.press(await app.findByRole('button',{name:title}));
  return {app,press,state,request};
}
test('regular creator reviews and edits a skill using its original revision',async()=>{
  const {app,press,request,state}=setup('member');
  await press('Skill'); await press('Review'); await press('编辑 Skill');
  fireEvent.changeText(await app.findByLabelText('Skill 正文'),'Updated text');
  await press('保存 Skill');
  await waitFor(()=>expect(state.content).toBe('Updated text'));
  expect(request.mock.calls.filter(([,m])=>m==='PUT')).toEqual([['/api/skills/skill','PUT','team',
    {name:'Review',description:'Quick checks',content:'Updated text',base_revision:4}]]);
});
test('a role downgrade before a member role change blocks the PATCH',async()=>{
  const {app,press,state,request}=setup('admin');
  await press('成员与角色'); await press('管理 bob'); await press('管理员');
  state.role='member';
  await press('确认更新权限');
  await app.findByText('当前账号没有执行此操作的权限。');
  expect(request.mock.calls.filter(([,m])=>m==='PATCH')).toHaveLength(0);
});
test('integration configuration is member-readable and administrator-only actions stay hidden',async()=>{
  const {app,press}=setup('member');
  await press('代码集成');
  await waitFor(()=>expect(app.getAllByText('暂无连接。')).toHaveLength(2));
  expect(app.queryByRole('button',{name:'在 GitHub 授权安装'})).toBeNull();
  expect(app.queryByRole('button',{name:'连接代码服务'})).toBeNull();
});
test('a guest cannot open team administration',async()=>{
  const {app}=setup('guest');
  await app.findByText('访客可在已共享项目中协作。');
  expect(app.queryByRole('button',{name:'成员与角色'})).toBeNull();
});

test('Skill file and historical version writes follow an explicit review with a fresh source revision',async()=>{
  const {app,press,request,state}=setup('member');
  await press('Skill'); await press('Review'); await press('Skill 文件'); await press('添加 Skill 文件');
  fireEvent.changeText(await app.findByLabelText('Skill 文件路径'),'notes.md');
  fireEvent.changeText(await app.findByLabelText('文件正文'),'File notes');
  await press('保存文件');
  await waitFor(()=>expect(request.mock.calls).toContainEqual(['/api/skills/skill/files','PUT','team',{path:'notes.md',content:'File notes',base_revision:4}]));
  await press('版本历史'); await press('版本 1');
  await app.findByText('Old text');
  await press('恢复版本');
  expect(request.mock.calls.some(([path])=>path.endsWith('/restore'))).toBe(false);
  await press('确认恢复版本');
  await waitFor(()=>expect(state.content).toBe('Old text'));
});

test('Skill text and file drafts survive leaving management; restored edits require review if the server advanced',async()=>{
  const {app,press,state,request}=setup('member');
  await press('Skill'); await press('Review'); await press('编辑 Skill');
  await waitFor(()=>expect(app.getByLabelText('Skill 正文').props.editable).toBe(true));
  fireEvent.changeText(app.getByLabelText('Skill 正文'),'Unsaved changes');
  await press('返回工作区管理');
  state.revision++; state.content='Changed elsewhere';
  await press('Skill'); await press('Review'); await press('编辑 Skill');
  await waitFor(()=>expect(app.getByLabelText('Skill 正文').props.value).toBe('Unsaved changes'));
  await app.findByRole('button',{name:'已核对最新内容，保留我的修改'});
  await press('保存 Skill');
  expect(request.mock.calls.filter(([,method])=>method==='PUT')).toHaveLength(0);
  await press('取消编辑'); await press('Skill 文件'); await press('添加 Skill 文件');
  await waitFor(()=>expect(app.getByLabelText('文件正文').props.editable).toBe(true));
  fireEvent.changeText(app.getByLabelText('Skill 文件路径'),'runbook.md');
  fireEvent.changeText(app.getByLabelText('文件正文'),'Original operational notes');
  await press('返回工作区管理');
  await press('Skill'); await press('Review'); await press('Skill 文件'); await press('添加 Skill 文件');
  await waitFor(()=>expect(app.getByLabelText('文件正文').props.value).toBe('Original operational notes'));
  expect(app.getByLabelText('Skill 文件路径').props.value).toBe('runbook.md');
  expect(request.mock.calls.filter(([,method])=>method==='PUT')).toHaveLength(0);
});

test('changing a guest role cannot overwrite project access amended during editing', async()=>{
  const {app,press,state,request}=setup('admin');
  state.targetRole='guest'; state.targetProjects=['project-a'];
  await press('刷新成员权限');
  await press('成员与角色'); await press('管理 bob'); await press('成员');
  state.targetProjects=['project-b'];
  await press('确认更新权限');
  await app.findByText('内容已经更新。请核对最新内容后再提交。');
  expect(request.mock.calls.filter(([,method])=>method==='PATCH')).toHaveLength(0);
});
