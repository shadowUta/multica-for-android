import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {agentManagement,saveAccess,savePersona,bindSkill,bindSquad,agentWakeups,type ManagerScope} from '../src/agentManagementApi.ts';
import {changeEnv,envKeys} from '../src/agentDeploymentEnv.ts';
import {openClawConfig,saveOpenClaw,qoderConfig,saveQoder} from '../src/agentProviderConfig.ts';

const live=()=>true;
function fixture() {
  let actor='owner',role='member',provider='openclaw';
  const row:Record<string,unknown>={workspace_id:'w',id:'a',owner_id:'owner',name:'示例',runtime_id:'rt',permission_mode:'public_to',
    invocation_targets:[{target_type:'team',target_id:'old-team'}],conversation_starters:[],runtime_config:{other:true,mode:'gateway',model_override:'old/model',gateway:{token:'***',port:1234}}};
  const writes:{path:string;body:Record<string,unknown>}[]=[];
  const env:Record<string,string>={A:'first',OTHER:'protected'};
  const skill={workspace_id:'w',id:'s',name:'Skill',enabled:true},wk={id:'wk',agent_id:'a',issue_id:'i',issue_title:'Title',kind:'event',source:'member'};
  const request=async(path:string,method='GET',slug:string,body:Record<string,unknown>={})=>{
    assert.equal(slug,'demo');
    if(method!=='GET') writes.push({path,body});
    if(path==='/api/workspaces/w/members')return [{id:'m',user_id:actor,role,workspace_id:'w'},{id:'b',user_id:'member-b',role:'member',workspace_id:'w'}];
    if(path==='/api/runtimes')return [{id:'rt',workspace_id:'w',provider}];
    if(path==='/api/agents/a'){
      if(method==='PUT'){
        Object.assign(row,body);
        const cfg=row.runtime_config as {gateway?:{token?:string}};
        if(cfg?.gateway?.token)cfg.gateway.token='***';
      }
      return structuredClone(row);
    }
    if(path==='/api/agents/a/env'){
      if(method==='PUT'){
        const replacement=body.custom_env as Record<string,string>;
        for(const k of Object.keys(env))if(!Object.hasOwn(replacement,k))delete env[k];
        for(const [k,v] of Object.entries(replacement))if(v!=='****')env[k]=v;
      }
      return {agent_id:'a',custom_env:{...env}};
    }
    if(path==='/api/workspaces/w/qoder/agents')return {items:[{id:'q1',name:'Supported'}]};
    if(path==='/api/agents/a/skills')return [skill];
    if(path==='/api/skills')return [skill];
    if(path==='/api/squads/s')return {workspace_id:'w',id:'s',name:'Squad',leader_id:'a',creator_id:actor};
    if(path==='/api/squads/s/members')return [{squad_id:'s',member_id:'a',member_type:'agent',role:'leader'}];
    if(path.startsWith('/api/issue-wakeups?'))return {items:[wk],total:1};
    throw Error(path);
  };
  const scope=():ManagerScope=>({workspace:{id:'w',slug:'demo'},userId:actor,connection:{request} as ManagerScope['connection']});
  return {row,writes,scope,env,wk,role:(v:string,u:string)=>{role=v;actor=u;},provider:(v:string)=>provider=v};
}
test('only the owner writes invocation grants, preserves team targets, and detects concurrent edits',async()=>{
  const f=fixture(),s=f.scope(),base=await agentManagement(s,'a');
  await saveAccess(s,base,'selected',['member-b'],live);
  assert.deepEqual(f.writes[0].body,{permission_mode:'public_to',invocation_targets:[{target_type:'member',target_id:'member-b'},{target_type:'team',target_id:'old-team'}]});
  await assert.rejects(saveAccess(s,base,'workspace',[],live),/conflict/);
  f.role('admin','administrator');
  const admin=await agentManagement(f.scope(),'a');
  assert.ok(admin.editable);assert.ok(!admin.ownerCanShare);
  await assert.rejects(saveAccess(f.scope(),admin,'workspace',[],live),/forbidden/);
  f.role('guest','visitor');await assert.rejects(agentManagement(f.scope(),'a'),/forbidden/);assert.equal(f.writes.length,1);
});
test('persona updates only supplied changes, stale fields and disabled skills do not cause writes',async()=>{
  const f=fixture(),s=f.scope(),base=await agentManagement(s,'a');
  f.row.avatar_url='emoji:🐯';
  await savePersona(s,base,{avatar:base.avatar,starters:[{label:' 示例 ',prompt:' 介绍 '} ]},live);
  assert.deepEqual(f.writes[0].body,{conversation_starters:[{label:'示例',prompt:'介绍'}]});
  await assert.rejects(savePersona(s,base,{avatar:'emoji:🤖',starters:[]},live),/conflict/);
  await assert.rejects(bindSkill(s,'a','s',false,true,live),/conflict/);
  await assert.rejects(bindSquad(s,'a','s','leader',undefined,live),/forbidden/);
  f.wk.agent_id='another';await assert.rejects(agentWakeups(s,'a','all',0),/protocol/);assert.equal(f.writes.length,1);
});
test('audited environment updates use masked siblings, retain concurrent replacements and never expose values to view',async()=>{
  const f=fixture(),s=f.scope(),digest=async(v:string)=>createHash('sha256').update(v).digest('hex');
  const keys=await envKeys(s,'a',digest);assert.ok(!JSON.stringify(keys).includes('protected'));
  f.env.OTHER='newer';
  await changeEnv(s,'a',keys,'A','replacement',digest,live);
  assert.deepEqual(f.writes[0].body,{custom_env:{OTHER:'****',A:'replacement'}});assert.equal(f.env.OTHER,'newer');
  await assert.rejects(changeEnv(s,'a',keys,'A',undefined,digest,live),/conflict/);
  f.role('member','viewer');await assert.rejects(envKeys(f.scope(),'a',digest),/forbidden/);
});
test('OpenClaw model override is independent from agent identity, preserves masked credentials and unknown provider fields',async()=>{
  const f=fixture(),s=f.scope(),base=await openClawConfig(s,'a');
  await saveOpenClaw(s,'a',base,{...base,model:'openrouter/@preset/long'},undefined,live);
  assert.deepEqual(f.writes[0].body,{runtime_config:{other:true,mode:'gateway',model_override:'openrouter/@preset/long',gateway:{token:'***',port:1234}}});
  await assert.rejects(saveOpenClaw(s,'a',base,{...base,model:'stale/model'},undefined,live),/conflict/);
  f.role('member','viewer');await assert.rejects(openClawConfig(f.scope(),'a'),/forbidden/);
});
test('Qoder validates new identities against backend catalog, retains unknown settings and allows preserving an old identity',async()=>{
  const f=fixture();f.provider('qoder_cloud');f.row.runtime_config={other:7,qoder_agent_id:'legacy'};const s=f.scope(),base=await qoderConfig(s,'a');
  await assert.rejects(saveQoder(s,'a',base,{identity:'unknown',url:'',ref:''},live),/request/);
  await saveQoder(s,'a',base,{identity:'legacy',url:'https://github.com/test/demo',ref:'trunk'},live);
  const next=await qoderConfig(s,'a');await saveQoder(s,'a',next,{identity:'q1',url:'',ref:''},live);
  assert.deepEqual(f.row.runtime_config,{other:7,qoder_agent_id:'q1'});
});
