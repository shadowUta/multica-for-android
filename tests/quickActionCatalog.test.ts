import {test} from 'node:test';
import assert from 'node:assert/strict';
import {actionCatalog,actionProblem,canEditAction,saveAction,setActionStatus,type ActionDraft} from '../src/quickActionCatalog.ts';
import type {AdminScope} from '../src/administrationApi.ts';
import type {WorkspaceConnection} from '../src/workspaces.ts';
const input:ActionDraft={name:'记录决定',description:'保存讨论结论',prompt:'请整理议题中已达成的决定。',visibility:'private',assignee_type:'',assignee_id:''};
const row={...input,id:'action',workspace_id:'space',status:'active',updated_at:'2026-12-01',created_by_id:'alice',use_count:1};
function scope(request:WorkspaceConnection['request']):AdminScope{
  return {workspace:{id:'space',slug:'qa',name:'QA'},userId:'alice',connection:{request} as WorkspaceConnection};
}
test('a private catalog entry may only be read or changed by its author',async()=>{
  const api=scope(async()=>({quick_actions:[{...row,created_by_id:'bob'}]}));
  await assert.rejects(actionCatalog(api),{kind:'forbidden'});
  assert.equal(canEditAction('owner','alice',{owner:'bob',visibility:'private'}),false);
  await assert.rejects(saveAction(api,'member',{...input,visibility:'public'}),{kind:'forbidden'});
  assert.equal(actionProblem({...input,prompt:'{{ nested }}'}), '指令请使用普通文字，执行对象从下方选择。');
});
test('archiving a changed action does not modify it',async()=>{
  let count=0;
  const api=scope(async(_path,method)=>{assert.equal(method,'GET');return {quick_actions:[{...row,updated_at:String(++count)}]};});
  const [item]=await actionCatalog(api);
  await assert.rejects(setActionStatus(api,'member',item,'archived'),{kind:'conflict'});
});
