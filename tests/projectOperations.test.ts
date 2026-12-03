import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AuthError} from '../src/auth.ts';
import type {WorkspaceConnection} from '../src/workspaces.ts';
import {changeProjectSubscription,deleteProjectPermanently,joinOwnerProject,listOwnerProjects,projectRights,readProjectActivity,readProjectProgress} from '../src/projectOperationsApi.ts';
import {applyProjectWorkflow,previewProjectWorkflow} from '../src/projectWorkflowApi.ts';
import {changeProjectResource,projectResources,resourceAddress,resourceFields,resourceMachines} from '../src/projectResourcesApi.ts';

const active = () => true;
function fixture() {
  const workspace = {id:'w',slug:'demo',name:'Demo'};
  const project = {id:'p',workspace_id:'w',title:'Design',creator_type:'member',creator_id:'owner',lead_type:'member',lead_id:'lead',
    updated_at:'now',issue_count:3,archived_at:null,workflow_id:null as string|null,visibility:'private'};
  const state = {user:'owner',role:'owner',joined:false,issues:2,subscribed:false,caps:true,serverCap:true};
  const resources:Record<string,unknown>[] = [];
  const workflow = (id:string,def:boolean) => ({id,name:id,is_default:def,workspace_id:'w',updated_at:'v1',
    steps:(def ? ['todo','active','done'] : ['todo','done']).map(status_key => ({status_key}))});
  const writes:{path:string;method:string;body?:Record<string,unknown>}[]=[];
  const calls:string[]=[];
  const connection = {request:async(path:string,method='GET',slug?:string,body?:Record<string,unknown>) => {
    assert.equal(slug,'demo');calls.push(path);
    if (method !== 'GET') writes.push({path,method,body});
    if (path === '/api/workspaces/w/members') return [{workspace_id:'w',user_id:state.user,name:'Viewer',role:state.role}];
    if (path === '/api/projects/p') return method === 'DELETE' ? undefined : {...project};
    if (path === '/api/agents/agent') return {id:'agent',workspace_id:'w',owner_id:'user'};
    if (path === '/api/projects/p/subscription') {
      if(method !== 'GET') state.subscribed=method==='PUT';
      return {subscribed:state.subscribed};
    }
    if (path === '/api/projects/private') return {total:1,projects:[{id:'p',title:project.title,is_member:state.joined,
      members:state.joined?[{user_id:state.user,name:'Viewer'}]:[]}]};
    if (path === '/api/projects/p/join') {state.joined=true;return {...project};}
    if (path === '/api/issue-workflows') return {workflows:[workflow('default',true),workflow('target',false)]};
    if (path === '/api/issue-statuses') return {statuses:[]};
    if (path === '/api/projects/p/workflow') {
      const plan={total_issues:state.issues+1,affected_issues:state.issues,required:[{status_key:'active',issue_count:state.issues,suggested_status_key:'todo'}],
        unchanged:[{status_key:'done',issue_count:1}]};
      if (body?.dry_run) return {dry_run:true,plan};
      project.workflow_id=body?.workflow_id as string;
      return {project:{...project},updated_issues:state.issues,plan};
    }
    if (path === '/api/runtimes') return [{id:'runtime',workspace_id:'w',name:'QA',status:'online',daemon_id:'machine',owner_id:state.user,
      visibility:'private',metadata:{capabilities:state.caps ? ['local-worktree-v1'] : []}}];
    if (path === '/api/config') return {local_worktree_supported:state.serverCap};
    if (path === '/api/projects/p/resources' && method === 'GET') return {total:resources.length,resources};
    if (path === '/api/projects/p/resources' && method === 'POST') {const item={id:'r',workspace_id:'w',project_id:'p',position:0,...body};
      resources.push(item);return item;}
    if (path === '/api/projects/p/resources/r' && method === 'PUT') {Object.assign(resources[0],body);return resources[0];}
    if (path === '/api/projects/p/resources/r' && method === 'DELETE') {resources.splice(0);return;}
    if (path === '/api/projects/p/activity?before=a%2Fb') return {entries:[{id:'event',issue_id:'i',issue_identifier:'QA-1',issue_title:'Task',
      action:'status_changed',created_at:'now',details:{from:'todo',to:'done'}}],next_cursor:null};
    if (path === '/api/projects/p/progress') return {progress:{scope:2,started:1,completed:1,unstarted:0,cancelled:2,percent:50},
      history:[{scope:2,started:1,completed:1,date:'2026-12-03'}],forecast:{completion_date:'2026-12-11',weekly_velocity:0.9}};
    throw new Error('unexpected '+method+' '+path);
  }} as unknown as WorkspaceConnection;
  return {s:()=>({workspace,connection,userId:state.user}),project,state,writes,calls,resources};
}
test('timeline and forecast read through scoped endpoints and subscriptions remain user-controlled, including guests',async()=>{
  const f=fixture();f.state.role='guest';
  const history=await readProjectActivity(f.s(),'p','a/b');assert.equal(history.entries[0].to,'done');
  assert.deepEqual((await readProjectProgress(f.s(),'p')).forecast,{date:'2026-12-11',velocity:0.9});
  await changeProjectSubscription(f.s(),'p',true,active);await changeProjectSubscription(f.s(),'p',true,active);
  assert.equal(f.writes.length,1);assert.equal(f.writes[0].method,'PUT');
  await assert.rejects(changeProjectSubscription(f.s(),'p',false,()=>false),{kind:'sessionChange'});
  await changeProjectSubscription(f.s(),'p',false,active);assert.equal(f.writes.at(-1)?.method,'DELETE');
});
test('only an owner lists private overviews and explicitly joins after rechecking role and exact project',async()=>{
  const f=fixture();const [base]=await listOwnerProjects(f.s());
  assert.ok(!f.calls.includes('/api/projects/p'));assert.equal(base.joined,false);
  f.state.role='admin';const before=f.calls.length;
  await assert.rejects(joinOwnerProject(f.s(),base,active),{kind:'forbidden'});assert.deepEqual(f.calls.slice(before),['/api/workspaces/w/members']);
  f.state.role='owner';f.project.title='New';await assert.rejects(joinOwnerProject(f.s(),base,active),{kind:'conflict'});
  const [fresh]=await listOwnerProjects(f.s());await joinOwnerProject(f.s(),fresh,active);await joinOwnerProject(f.s(),fresh,active);
  assert.equal(f.writes.length,1);assert.equal(f.writes[0].path,'/api/projects/p/join');
});
test('project deletion requires confirmation and fresh scope; a creating agent owner and admins have distinct rights from the human lead',async()=>{
  const f=fixture();const base=(await projectRights(f.s(),'p')).project;
  await assert.rejects(deleteProjectPermanently(f.s(),base,'wrong',active),{kind:'conflict'});
  f.state.user='lead';f.state.role='member';const lead=await projectRights(f.s(),'p');assert.equal(lead.canSwitchWorkflow,true);assert.equal(lead.canDelete,false);
  await assert.rejects(deleteProjectPermanently(f.s(),base,'Design',active),{kind:'forbidden'});
  f.state.user='user';f.project.creator_type='agent';f.project.creator_id='agent';
  assert.equal((await projectRights(f.s(),'p')).canDelete,true);
  f.project.issue_count++;await assert.rejects(deleteProjectPermanently(f.s(),base,'Design',active),{kind:'conflict'});
  const fresh=(await projectRights(f.s(),'p')).project;await deleteProjectPermanently(f.s(),fresh,'Design',active);
  assert.deepEqual(f.writes.map(w=>w.method),['DELETE']);
});
test('workflow preview and confirm recheck permission, source, mapping and changed impact before a single applying write',async()=>{
  const f=fixture();const base=await previewProjectWorkflow(f.s(),'p','target',active);
  assert.deepEqual(base.plan.unchanged,[{status:'done',count:1}]);assert.equal(base.plan.affected,2);
  f.state.issues=4;await assert.rejects(applyProjectWorkflow(f.s(),base,{active:'done'},active),{kind:'conflict'});
  f.state.issues=2;await assert.rejects(applyProjectWorkflow(f.s(),base,{active:'absent'},active),{kind:'request'});
  f.state.user='member';f.state.role='member';await assert.rejects(applyProjectWorkflow(f.s(),base,{active:'todo'},active),{kind:'forbidden'});
  f.state.user='lead';const moved=await applyProjectWorkflow(f.s(),base,{active:'done'},active);
  assert.equal(moved,2);const writes=f.writes.filter(w=>!w.body?.dry_run);
  assert.deepEqual(writes.map(w=>w.body),[{workflow_id:'target',status_mapping:{active:'done'}}]);
});
test('resource edits preserve stored Git credentials and legacy fields, bind to the selected project and do not expose credential URLs',async()=>{
  const f=fixture();
  f.resources.push({id:'r',project_id:'p',workspace_id:'w',position:0,label:'Source',resource_type:'github_repo',
    resource_ref:{url:'https://user:synthetic@example.invalid/r.git?token=synthetic',future_field:1}});
  const [base]=await projectResources(f.s(),'p');
  assert.equal(resourceAddress(String(base.ref.url)),'example.invalid/r.git');assert.equal(resourceFields(base).address,'');
  await changeProjectResource(f.s(),'p',base,{...resourceFields(base),label:'Renamed'},active);
  assert.deepEqual(f.writes.at(-1)?.body,{label:'Renamed'});
  await assert.rejects(changeProjectResource(f.s(),'p',base,undefined,active),{kind:'conflict'});
  const [next]=await projectResources(f.s(),'p');
  f.state.role='guest';await assert.rejects(changeProjectResource(f.s(),'p',next,undefined,active),{kind:'forbidden'});
  f.state.role='member';await changeProjectResource(f.s(),'p',next,undefined,active);
  assert.equal(f.resources.length,0);
});
test('new remote folders need an accessible machine; worktree requires server and daemon support',async()=>{
  const f=fixture();const fields={...resourceFields(),kind:'local_directory' as const,directory:'/srv/review',daemon:'machine',mode:'worktree'};
  f.state.caps=false;await assert.rejects(changeProjectResource(f.s(),'p',undefined,fields,active),{kind:'request'});
  f.state.caps=true;f.state.serverCap=false;assert.equal((await resourceMachines(f.s()))[0].worktree,false);
  await assert.rejects(changeProjectResource(f.s(),'p',undefined,fields,active),{kind:'request'});
  f.state.serverCap=true;await changeProjectResource(f.s(),'p',undefined,fields,active);
  await assert.rejects(changeProjectResource(f.s(),'p',undefined,fields,active),{kind:'conflict'});
  assert.equal(f.writes.length,1);
  await assert.rejects(changeProjectResource(f.s(),'p',undefined,{...fields,daemon:'unknown'},active),AuthError);
});
