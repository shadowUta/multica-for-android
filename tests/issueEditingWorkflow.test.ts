import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AuthError} from '../src/auth.ts';
import {steerableTurns} from '../src/commentRunRouting.ts';
import {listComments} from '../src/comments.ts';
import {creationLabels,extraFields,validIssueDate} from '../src/issueCreationFields.ts';
import {quickAttempt,quickAvailability,quickTargets,submitQuick} from '../src/quickIssueCreation.ts';
import type {WorkspaceConnection} from '../src/workspaces.ts';

const workspace={id:'workspace',slug:'space',name:'Space'};
const userId='member';
const connection=(request:WorkspaceConnection['request']):WorkspaceConnection=>({
  request,authenticateSocket:()=>{},downloadAttachment:async()=>new Uint8Array(),downloadAttachmentFile:async()=>{throw Error('unexpected file');},
});
function journal() {
  let entry:string|null=null;
  return {read:async()=>entry,write:async(value:string)=>{entry=value;}};
}

test('manual fields omit unset dates, keep leap days and reject inconsistent label directories',async()=>{
  assert.equal(validIssueDate('2026-02-29'),false);
  assert.deepEqual(extraFields({startDate:'2028-02-29',dueDate:'',labels:[{id:'l',name:'x'},{id:'l',name:'x'}]}),{start_date:'2028-02-29',label_ids:['l']});
  assert.throws(()=>extraFields({dueDate:'2028-04-31'}),AuthError);
  await assert.rejects(creationLabels({userId,workspace,connection:connection(async()=>({labels:[{id:'l',name:'x',workspace_id:'other'}]}))}),AuthError);
});

test('quick create requires membership and the target runtime capability, and a lost reply cannot dispatch twice',async()=>{
  let member='guest',posts=0;
  const c=connection(async(path,_method,_ws,body)=>{
    if(path.endsWith('/members'))return [{workspace_id:workspace.id,user_id:userId,role:member}];
    if(path==='/api/agents')return [{workspace_id:workspace.id,id:'agent',name:'Agent',owner_id:userId,runtime_bound:true,runtime_id:'runtime'}];
    if(path==='/api/squads')return [{workspace_id:workspace.id,id:'squad',name:'Squad',leader_id:'agent'}];
    if(path==='/api/runtimes')return [{workspace_id:workspace.id,id:'runtime',status:'online',metadata:{cli_version:'v0.4.2'}}];
    assert.equal(path,'/api/issues/quick-create');assert.deepEqual(body,{prompt:'Write draft',squad_id:'squad'});posts++;throw new AuthError('network');
  });
  const scope={workspace,userId,connection:c,storage:journal(),key:'isolated'};
  const draft={prompt:' Write draft ',target:'squad/squad'};
  await assert.rejects(submitQuick(scope,draft,()=>true),AuthError);
  member='member';
  const targets=await quickTargets(scope);
  assert.equal(targets.length,2);
  assert.match(quickAvailability(targets[0],{dueDate:'2027-12-01'}),/0\.4\.3/);
  assert.equal(quickAvailability(targets[0],{}),'');
  await assert.rejects(submitQuick(scope,{...draft,priority:'high'},()=>true),AuthError);
  assert.equal(posts,0);
  assert.deepEqual(await submitQuick(scope,draft,()=>true),{prompt:'Write draft',target:'squad/squad'});
  assert.deepEqual(await submitQuick(scope,draft,()=>true),await quickAttempt(scope.storage));
  assert.equal(posts,1);
});

test('run suggestions and comment images respect the current issue, parent, scope and advertised capabilities',async()=>{
  const attachment={workspace_id:workspace.id,comment_id:'comment',issue_id:'issue',id:'file',filename:'safe.png',size_bytes:10,content_type:'image/png'};
  const row={workspace_id:workspace.id,id:'comment',issue_id:'issue',content:'Hello',source_task_id:'turn',attachments:[
    attachment,{...attachment,id:'private',chat_session_id:'chat'},{...attachment,id:'sibling',issue_id:'other'},
    {...attachment,id:'cross',workspace_id:'foreign'},{...attachment,id:'old',comment_id:'other-comment'},
  ]};
  const comment=(await listComments(connection(async()=>[row]),workspace,'issue')).comments[0];
  assert.deepEqual(comment.files?.map(x=>x.id),['file']);
  const turn={id:'turn',agent_id:'agent',status:'running',workspace_id:workspace.id,issue_id:'issue',trigger_comment_id:'thread',can_supplement:true,supplement_capability:'task-supplement-v1'};
  const recipient=[{id:'agent',name:'Agent'}];
  const eligible=async(t:unknown,parent?:typeof comment)=>steerableTurns(connection(async()=>[t]),workspace,'issue',recipient,parent);
  assert.equal((await eligible(turn))[0].sameThread,false);
  assert.equal((await eligible(turn,comment))[0].sameThread,true);
  assert.deepEqual(await eligible({...turn,supplement_capability:null}),[]);
  assert.deepEqual(await eligible({...turn,status:'completed'}),[]);
  await assert.rejects(eligible({...turn,issue_id:'other'}),AuthError);
});
