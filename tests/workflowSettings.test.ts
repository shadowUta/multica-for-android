import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AuthError} from '../src/auth.ts';
import {blankDefinition,blankStep,canWrite,definitions,moveStatus,persistDefinition,previewWorkflow,removeDefinition} from '../src/workflowSettingsApi.ts';
import type {AdminScope} from '../src/administrationApi.ts';

const ws={id:'w',slug:'wa',name:'workspace'};
const stamp='2026-12-03T11:00:00Z';
const member=(role:string)=>({id:'m',workspace_id:'w',user_id:'u',name:'User',role});
const common={id:'x',workspace_id:'w',name:'设置项',updated_at:stamp,description:'old'};
const label={...common,color:'#4160d8',resource_type:'issue'};
const workflow={...common,is_default:false,owner_id:'u',project_ids:[],steps:[blankStep('todo'),blankStep('done'),blankStep('cancelled')]};
function fixture(handle:(path:string,method:string,body?:object)=>unknown):AdminScope {
  return {workspace:ws,userId:'u',connection:{request:async(path:string,method='GET',slug?:string,body?:object)=>{
    assert.equal(slug,'wa');return handle(path,method,body);
  }} as AdminScope['connection']};
}
test('label editing sends only changed fields and rereads the accepted object in the matching catalog',async()=>{
  let row={...label},writes=0;
  const s=fixture((path,method,body)=>{
    if(path.endsWith('/members'))return [member('member')];
    if(method==='GET')return {labels:[row]};
    assert.equal(path,'/api/labels/x');assert.equal(method,'PUT');assert.deepEqual(body,{description:'new'});
    row={...row,description:'new'};writes++;return row;
  });
  const {list:[base]}=await definitions(s,'issueLabels');
  const saved=await persistDefinition(s,'issueLabels',base,{...base,description:'new'},()=>true);
  assert.equal(saved?.description,'new');assert.equal(writes,1);
  row.updated_at='later';
  await assert.rejects(removeDefinition(s,'issueLabels',base,()=>true),{kind:'conflict'});assert.equal(writes,1);
});
test('workspace role, source scope, and active user are checked before every write',async()=>{
  let active='owner',writes=0,scope='w';
  const s=fixture((path,method)=>{
    if(path.endsWith('/members'))return [member(active)];
    if(method==='GET')return {properties:[{...common,workspace_id:scope,type:'text',config:{}}]};
    writes++;return {};
  });
  const original=(await definitions(s,'properties')).list[0];
  active='member';await assert.rejects(removeDefinition(s,'properties',original,()=>true),{kind:'forbidden'});
  active='owner';await assert.rejects(persistDefinition(s,'properties',original,{...original,name:'new'},()=>false),{kind:'sessionChange'});
  scope='other';await assert.rejects(definitions(s,'properties'),AuthError);assert.equal(writes,0);
  assert.equal(canWrite('workflows','member','other',{...original,owner:'u'}),false);
});
test('workflow step removal re-previews counts and validates chosen issue destinations before applying',async()=>{
  let n=2,writes=0;
  const s=fixture((path,method,body)=>{
    if(path.endsWith('/members'))return [member('member')];
    if(path.includes('/issue-statuses'))return {statuses:[]};
    if(['/api/agents','/api/squads'].includes(path))return [];
    if(method==='GET')return {workflows:[workflow]};
    const b=body as {dry_run?:boolean};
    if(b.dry_run)return {dry_run:true,plan:{total_issues:n,affected_issues:n,required:[{status_key:'blocked',issue_count:n,suggested_status_key:'todo'}],unchanged:[]}};
    writes++;return workflow;
  });
  const o=(await definitions(s,'workflows')).list[0],draft={...o,steps:[...o.steps,blankStep('in_review')]};
  const plan=await previewWorkflow(s,o,draft,()=>true);
  await assert.rejects(persistDefinition(s,'workflows',o,draft,()=>true,{plan,mapping:{blocked:'not-a-step'}}),{kind:'request'});
  n++;await assert.rejects(persistDefinition(s,'workflows',o,draft,()=>true,{plan,mapping:{blocked:'todo'}}),{kind:'conflict'});
  assert.equal(writes,0);
});
test('legacy status categories collapse to lifecycle order and active system rows participate in a checked reorder',async()=>{
  let statuses=['in_progress','in_review','blocked'].map((key,i)=>({...common,id:'s'+i,key,is_system:true,category:key}));
  const s=fixture((path,method,body)=>{
    if(path.endsWith('/members'))return [member('admin')];
    if(method==='GET')return {statuses};
    assert.deepEqual(body,{category:'started',include_system:true,ids:['s1','s0','s2']});
    statuses=[statuses[1],statuses[0],statuses[2]];return {statuses};
  });
  const original=(await definitions(s,'statuses')).list;
  assert.deepEqual(original.map(r=>r.category),['started','started','started']);
  await moveStatus(s,original[1],original,-1,()=>true);
  await assert.rejects(moveStatus(s,original[1],original,-1,()=>true),{kind:'conflict'});
  await assert.rejects(persistDefinition(s,'statuses',original[0],{...blankDefinition(),name:'changed'},()=>true),{kind:'forbidden'});
});
