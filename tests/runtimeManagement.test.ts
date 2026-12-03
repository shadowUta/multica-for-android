import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AuthError} from '../src/auth.ts';
import {changeRuntimeAccess,deleteRuntime,newerVersion,runtimeCatalog,runtimeDiagnostics,runtimeUpdate,saveProfile,saveRuntime} from '../src/runtimeManagementApi.ts';
import type {AdminScope} from '../src/administrationApi.ts';
const row={workspace_id:'w',id:'r',name:'Codex',status:'online',runtime_mode:'local',provider:'codex',owner_id:'alice',device_info:'QA',custom_name:'',daemon_id:'machine',visibility:'public',shared_with:[],metadata:{cli_version:'0.4.1'},max_concurrent_tasks:null};
const people=['alice','bob'].map((user,i)=>({id:'m'+i,workspace_id:'w',user_id:user,name:user,role:i?'admin':'member'}));
function fixture(user:string,handler:(p:string,m:string,b?:object)=>unknown) {
  let raw:Record<string,unknown>={...row};
  const request:AdminScope['connection']['request']=async(p,m,slug,b)=>{
    assert.equal(slug,'wa');
    if(p.endsWith('/members'))return people;
    if(p==='/api/runtimes')return raw?[raw]:[];
    if(p.endsWith('/runtime-profiles') && m==='GET')return {runtime_profiles:[]};
    return handler(p,m ?? 'GET',b);
  };
  return {s:{workspace:{id:'w',slug:'wa',name:'W'},userId:user,connection:{request} as AdminScope['connection']},set:(v:Record<string,unknown>)=>{raw=v;}};
}
test('a workspace admin can edit another runtime, but only its owner can share access or authorize private machine diagnostics',async()=>{
  const f=fixture('bob',(p,m,b)=>{assert.equal(p,'/api/runtimes/r');assert.equal(m,'PATCH');assert.deepEqual(b,{custom_name:'New',max_concurrent_tasks:4});f.set({...row,...b});return {};});
  f.set({...row,visibility:'private'});
  const before=(await runtimeCatalog(f.s)).items[0];assert.equal(before.selectable,false);assert.equal(before.cli,'');
  await assert.rejects(changeRuntimeAccess(f.s,before,'public',[],()=>true),{kind:'forbidden'});
  await assert.rejects(runtimeDiagnostics(f.s,before),{kind:'forbidden'});
  await saveRuntime(f.s,before,'New',4,false,()=>true);
});
test('dependent changes require the exact reviewed agent and task set, and a changed plan requires fresh confirmation',async()=>{
  let n=0;const f=fixture('alice',(p,m,b)=>{
    n++;
    if(n===1)throw new AuthError('conflict',{status:409,body:{code:'runtime_has_nonowner_dependents',nonowner_agents:[{id:'a',name:'Agent'}],active_task_ids:['t']}});
    assert.equal(p,'/api/runtimes/r/revoke-workspace-access');assert.equal(m,'POST');
    assert.deepEqual(b,{expected_nonowner_agent_ids:['a'],expected_task_ids:['t'],shared_with:[]});
    throw new AuthError('conflict',{status:409,body:{code:'runtime_access_revocation_plan_changed',nonowner_agents:[{id:'b',name:'New agent'}],active_task_ids:[]}});
  });
  const r=(await runtimeCatalog(f.s)).items[0],plan=await changeRuntimeAccess(f.s,r,'private',[],()=>true);
  assert.ok(plan);await assert.rejects(changeRuntimeAccess(f.s,r,'private',['bob'],()=>true,plan),{kind:'request'});
  const next=await changeRuntimeAccess(f.s,r,'private',[],()=>true,plan);assert.equal(next?.agents[0].id,'b');assert.equal(n,2);
  await assert.rejects(deleteRuntime(f.s,r,()=>true,next!),{kind:'request'});
});
test('profiles require a workspace administrator; CLI update validates real release versions and refuses duplicate queueing',async()=>{
  let active:Record<string,unknown>|null=null,posts=0;
  const f=fixture('alice',(p,m)=>{
    if(m==='GET')return {update:active};
    if(p.endsWith('/cancel')){assert.ok(active);return {...active,status:'cancelled',cancellable:false};}
    posts++;active={id:'u1',runtime_id:'r',status:'pending',target_version:'v0.14.0',cancellable:true};return active;
  });
  assert.equal(newerVersion('1.0.0','dev'),false);assert.equal(newerVersion('v0.14.0','0.4.1'),true);
  await assert.rejects(saveProfile(f.s,undefined,{daemon:'machine',name:'QA',command:'codex',type:'codex',args:[],description:'',enabled:false},()=>true),{kind:'forbidden'});
  const r=(await runtimeCatalog(f.s)).items[0],update=await runtimeUpdate(f.s,r,'v0.14.0',()=>true);
  await assert.rejects(runtimeUpdate(f.s,r,'v0.14.0',()=>true),{kind:'conflict'});assert.equal(posts,1);
  assert.equal((await runtimeUpdate(f.s,r,update,()=>true)).status,'cancelled');
});
