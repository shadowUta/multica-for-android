import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError } from '../src/auth.ts';
import { changePrivateMcp, readAgentMcp, readPrivateMcpConfig, readRuntimeMcp } from '../src/agentMcpApi.ts';
import { changeMcpBinding, changeMcpLibrary, parseMcpEntry, readMcpDirectory } from '../src/workspaceMcpApi.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const yes = () => true;
function fixture() {
  const workspace = {id:'w',slug:'demo',name:'Demo'};
  const agent: Record<string,unknown> = {id:'a', workspace_id:'w', name:'Worker', owner_id:'alice',
    updated_at:'t1', runtime_id:'r', runtime_bound:true, mcp_config_redacted:false,
    mcp_config:{custom:{keep:1},mcpServers:{docs:{type:'sse',url:'tokenUrl',headers:{Authorization:'test-secret'}}},
      mcp:{old:{type:'local',command:['runner','--test'],environment:{API:'test-secret'}}}}};
  const library: Record<string,unknown>[] = [{id:'lib',workspace_id:'w',name:'docs',transport:'http',
    agent_count:0,updated_at:'t1',config:{headers:{private:'test-secret'}}}];
  const runtime = {id:'r',workspace_id:'w',name:'Device',runtime_mode:'local',owner_id:'alice',visibility:'private',status:'online'};
  const state = { user:'alice', role:'owner', enabled:undefined as boolean | undefined, allow:true, foreignJob:false };
  const writes: {path:string;method:string;body?:object}[] = [], calls:string[] = [];
  const connection = { request:async (path:string,method='GET',slug?:string,body?:Record<string,unknown>) => {
    assert.equal(slug,'demo'); calls.push(path);
    if (path === '/api/workspaces/w/members') return [{workspace_id:'w',user_id:state.user,role:state.role}];
    if (path === '/api/agents') return [agent];
    if (path === '/api/agents/a' && method === 'GET') return {...agent};
    if (path === '/api/runtimes') return [runtime];
    if (path === '/api/runtimes/r/local-skills') return {id:'job',runtime_id:'r',status:'pending'};
    if (path === '/api/runtimes/r/local-skills/job') return {id:'job',runtime_id:state.foreignJob?'other':'r',status:'completed',
      mcp_supported:true,mcp_servers:[{name:'local',enabled:true,source:'user',transport:'stdio',args:['test-secret']}]};
    const base='/api/workspaces/w/mcp-servers', binds='/api/agents/a/mcp-servers';
    const bound = () => state.enabled === undefined ? [] : [{...library[0],enabled:state.enabled}];
    if (method === 'GET' && path === base) return library.map(row => ({...row}));
    if (method === 'GET' && path === binds) return bound();
    writes.push({path,method,body});
    if (!state.allow) throw new AuthError('forbidden');
    if (path === '/api/agents/a' && method === 'PUT') { Object.assign(agent,body); return {...agent}; }
    if (path === base && method === 'POST') {
      const row = {id:'new',workspace_id:'w',name:body?.name,transport:'stdio',updated_at:'t1',agent_count:0,config:body?.config};
      library.push(row); return row;
    }
    if (path.startsWith(base + '/')) {
      const i=library.findIndex(row=>row.id===path.split('/').at(-1));
      if (method === 'DELETE') {library.splice(i,1);state.enabled=undefined;return null;}
      Object.assign(library[i],body); return library[i];
    }
    if (path.startsWith(binds)) {
      state.enabled = method === 'DELETE' ? undefined : method === 'POST' ? true : Boolean(body?.enabled);
      library[0].agent_count = state.enabled === undefined ? 0 : 1;
      return bound();
    }
    throw new Error('unexpected request');
  }} as WorkspaceConnection;
  return {scope:()=>({workspace,connection,userId:state.user}),agent,library,runtime,state,writes,calls};
}
test('workspace library projects only safe summaries and keeps rename separate from write-only replacement',async()=>{
  const f=fixture(), s=f.scope();
  const {servers}=await readMcpDirectory(s);
  assert.doesNotMatch(JSON.stringify(servers),/test-secret|headers|config/);
  await changeMcpLibrary(s,{type:'rename',base:servers[0],name:'notes'},yes);
  assert.deepEqual(f.writes[0].body,{name:'notes'});
  const renamed=(await readMcpDirectory(s)).servers[0];
  const config=parseMcpEntry('{"type":"sse","url":"test-url","provider_option":1}');
  await changeMcpLibrary(s,{type:'replace',base:renamed,config},yes);
  assert.deepEqual(f.writes[1].body,{config});
  await changeMcpLibrary(s,{type:'create',name:'added',config:{command:'app',args:['a b'],env:{A:'x'}}},yes);
  assert.deepEqual((await readMcpDirectory(s)).servers.map(x=>x.name),['notes','added']);
  assert.equal(f.state.enabled,undefined);
  await assert.rejects(changeMcpLibrary(s,{type:'create',name:'added',config},yes),{kind:'conflict'});
  f.library[0].agent_count=1;
  await assert.rejects(changeMcpLibrary(s,{type:'delete',base:renamed},yes),{kind:'conflict'});
  await changeMcpLibrary(s,{type:'delete',base:(await readMcpDirectory(s)).servers[0]},yes);
  assert.equal(f.writes.at(-1)?.method,'DELETE');
});
test('uses each agent binding endpoint, validates returned toggles and rechecks rights before a write',async()=>{
  const f=fixture(); f.state.role='member';
  const s=f.scope(), base=(await readMcpDirectory(s)).servers[0];
  await assert.rejects(changeMcpLibrary(s,{type:'delete',base},yes),{kind:'forbidden'});
  await changeMcpBinding(s,'a',base,'add',yes);
  const bound=(await readAgentMcp(s,'a')).bindings[0];
  await changeMcpBinding(s,'a',bound,'disable',yes);
  await assert.rejects(changeMcpBinding(s,'a',bound,'remove',yes),{kind:'conflict'});
  const disabled=(await readAgentMcp(s,'a')).bindings[0];
  await assert.rejects(changeMcpBinding(s,'a',disabled,'enable',()=>false),{kind:'sessionChange'});
  await changeMcpBinding(s,'a',disabled,'enable',yes);
  await changeMcpBinding(s,'a',bound,'remove',yes);
  assert.deepEqual(f.writes.map(w=>w.method),['POST','PUT','PUT','DELETE']);
  assert.equal(f.library.length,1);
  f.state.user='bob';
  await assert.rejects(changeMcpBinding(f.scope(),'a',base,'add',yes),{kind:'forbidden'});
  assert.equal((await readAgentMcp(f.scope(),'a')).redacted,true);
  f.state.role='guest'; await assert.rejects(readMcpDirectory(f.scope()),{kind:'forbidden'});
});
test('changes a private MCP entry without losing legacy entries, unrelated fields or intervening edits',async()=>{
  const f=fixture(),s=f.scope();
  const inventory=await readAgentMcp(s,'a');
  assert.doesNotMatch(JSON.stringify(inventory),/tokenUrl|test-secret|Authorization|environment/);
  const old=inventory.own.find(row=>row.name==='old')!;
  const previous=await readPrivateMcpConfig(s,'a',old);
  const newConfig={command:['app','name with spaces'],environment:{K:'value'},provider_extension:4};
  await changePrivateMcp(s,'a',{type:'replace',base:old,previous,config:newConfig},yes);
  await assert.rejects(changePrivateMcp(s,'a',{type:'replace',base:old,previous,config:{command:'stale'}},yes),{kind:'conflict'});
  await changePrivateMcp(s,'a',{type:'rename',base:old,name:'new-name'},yes);
  const changed=(await readAgentMcp(s,'a')).own.find(row=>row.name==='new-name')!;
  await changePrivateMcp(s,'a',{type:'disable',base:changed},yes);
  const doc=f.agent.mcp_config as Record<string,Record<string,unknown>>;
  assert.deepEqual(doc.custom,{keep:1}); assert.ok(doc.mcpServers.docs);
  assert.deepEqual(doc.mcp['new-name'],{...newConfig,enabled:false});
  assert.deepEqual(Object.keys(f.writes[0].body!),['mcp_config']);
  f.agent.mcp_config_redacted=true;
  await assert.rejects(readPrivateMcpConfig(s,'a',changed),{kind:'forbidden'});
  await assert.rejects(changePrivateMcp(s,'a',{type:'delete',base:changed},yes),{kind:'forbidden'});
  assert.equal((await readAgentMcp(s,'a')).own.length,0);
});
test('runtime inventory is tied to the bound, accessible online device and returns only discovery metadata',async()=>{
  const f=fixture(),s=f.scope();
  const result=await readRuntimeMcp(s,'a',yes,async()=>{});
  assert.deepEqual(result,{state:'ready',servers:[{name:'local',transport:'stdio',source:'user',enabled:true}]});
  assert.ok(!f.calls.some(path=>path.includes('/import')));
  f.state.foreignJob=true;
  await assert.rejects(readRuntimeMcp(s,'a',yes,async()=>{}),{kind:'protocol'});
  f.runtime.status='offline'; assert.equal((await readRuntimeMcp(s,'a',yes)).state,'offline');
  f.runtime.status='online'; f.state.user='bob';
  assert.equal((await readRuntimeMcp(f.scope(),'a',yes)).state,'inaccessible');
  f.state.user='alice';
  f.agent.runtime_bound=false; assert.equal((await readRuntimeMcp(s,'a',yes)).state,'unbound');
  f.agent.workspace_id='other'; await assert.rejects(readAgentMcp(s,'a'),{kind:'protocol'});
});
