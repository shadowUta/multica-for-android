const assert = require('node:assert/strict');
const {createHash,randomUUID}=require('node:crypto');
const fs=require('node:fs');
const [configFile,reportFile]=process.argv.slice(2);

async function main(){
  const {origin,workspaceId,workspaceName,slug,users,runtimeId}=JSON.parse(fs.readFileSync(configFile,'utf8'));
  assert.equal(new URL(origin).hostname,'127.0.0.1');
  const api=await import('../src/agentSettings.ts');
  const { readAgentModelCatalog }=await import('../src/agentModelCatalog.ts');
  const {AuthError}=await import('../src/auth.ts');
  const workspace={id:workspaceId,name:workspaceName,slug};
  const [alice,bob,,admin]=users;
  const evidence={upstream:'0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f',mode:'local fixed OSS',checks:{},methodCounts:{}};
  const writes=[];
  function connection(user){
    return {request:async(path,method='GET',scope,body)=>{
      assert.equal(scope,slug);
      const res=await fetch(origin+path,{method,headers:{'X-Workspace-Slug':slug,'X-Client-Capabilities':'workspace-guests-v1',
        Authorization:'Bearer '+user.token,'Content-Type':'application/json'},body:body&&JSON.stringify(body),redirect:'error'});
      evidence.methodCounts[method]=(evidence.methodCounts[method]??0)+1;
      if(!res.ok)throw new AuthError(({400:'request',401:'signedOut',403:'forbidden',404:'missing',409:'conflict'})[res.status]||'network');
      if(method!=='GET')writes.push({method,keys:Object.keys(body??{}).sort()});
      return res.json();
    }};
  }
  const scope=user=>({workspace,userId:user.id,connection:connection(user)});
  const s=scope(alice), unique=randomUUID().slice(0,8), yes=()=>true;
  const memory=()=>{let v=null;return {key:randomUUID(),storage:{read:async()=>v,write:async x=>{v=x}},digest:async text=>createHash('sha256').update(text).digest('hex')}};
  assert.equal(await api.canCreateAgent(s),true);
  assert.ok((await api.listAgentRuntimes(s)).some(r=>r.id===runtimeId));
  const fields={name:'Mobile '+unique,description:'说明',instructions:'Private fixture instructions',model:'',runtimeId,maxConcurrentTasks:6};
  const catalog=await readAgentModelCatalog(s,runtimeId,yes);
  const reasoning=catalog.models.find(item=>item.id==='qa-reasoning');
  assert.ok(reasoning?.levels.some(item=>item.value==='high'),'seed the synthetic runtime catalog before verification');
  assert.ok(!catalog.models.some(item=>item.id==='qa-unavailable'));
  const a=memory();
  const created=await api.createConfiguredAgent(s,{...fields,model:reasoning.id,thinkingLevel:'high'},a,yes);
  assert.equal(created.ownerId,alice.id);assert.equal(created.permissionMode,'private');assert.ok(created.canEdit);
  assert.equal(created.model,'qa-reasoning');assert.equal(created.thinkingLevel,'high');
  await assert.rejects(api.saveAgentSettings(s,created,{model:'qa-unavailable'},yes),{kind:'request'});
  await assert.rejects(api.saveAgentSettings(s,created,{model:'qa-fast',thinkingLevel:'high'},yes),{kind:'request'});
  const updated=await api.saveAgentSettings(s,created,{name:fields.name+' revised',instructions:'Changed once',model:'qa-fast',thinkingLevel:'low',maxConcurrentTasks:4},yes);
  assert.equal(updated.instructions,'Changed once');assert.equal(updated.model,'qa-fast');assert.equal(updated.thinkingLevel,'low');assert.equal(updated.maxConcurrentTasks,4);
  evidence.checks.createAndEdit={privateDefault:true,realReadback:true,edited:['name','instructions','model','thinking_level','max_concurrent_tasks']};
  evidence.checks.deviceCatalog={syntheticRuntime:true,catalogReadFromOSS:true,availableModels:catalog.models.length,
    savedOnCreate:['qa-reasoning','high'],savedOnEdit:['qa-fast','low'],incompatibleEffortRefused:true,unavailableModelRefused:true};

  const target=await s.connection.request('/api/agents','POST',slug,{
    name:'Targeted '+unique,description:'fixture',runtime_id:runtimeId,permission_mode:'public_to',invocation_targets:[{target_type:'member',target_id:bob.id}]
  });
  const owned=await api.readAgentSettings(s,target.id);
  assert.deepEqual(owned.invocationTargets,[{type:'member',id:bob.id}]);
  const asMember=await api.readAgentSettings(scope(bob),target.id);
  assert.equal(asMember.canEdit,false);
  await assert.rejects(api.saveAgentSettings(scope(bob),asMember,{name:'denied'},yes),{kind:'forbidden'});
  const adminScope=scope(admin), asAdmin=await api.readAgentSettings(adminScope,target.id);
  assert.equal(asAdmin.canEdit,true);
  const prev=writes.length;
  const changed=await api.saveAgentSettings(adminScope,asAdmin,{description:'Admin note'},yes);
  assert.deepEqual(writes.slice(prev),[{method:'PUT',keys:['description']}]);
  assert.deepEqual(changed.invocationTargets,owned.invocationTargets);assert.equal(changed.permissionMode,owned.permissionMode);
  await assert.rejects(api.saveAgentSettings(s,owned,{description:'Outdated'},yes),{kind:'conflict'});
  evidence.checks.access={ordinaryReader:true,ownerEditor:true,workspaceAdminEditor:true,memberTargetPreserved:true,staleBeforeWrite:true};

  const lost=memory();const newFields={...fields,name:'Recovery '+unique};
  let disconnected=false, posted=0;
  const network={...s,connection:{request:async(...args)=>{
    if(disconnected)throw new AuthError('network');
    const value=await s.connection.request(...args);
    if(args[1]==='POST'){posted++;disconnected=true;throw new AuthError('network')}
    return value;
  }}};
  await assert.rejects(api.createConfiguredAgent(network,newFields,lost,yes),api.AgentWriteUncertain);
  const saved=await lost.storage.read();assert.ok(saved&&!saved.includes(fields.instructions));
  await assert.rejects(api.createConfiguredAgent(network,newFields,lost,yes),api.AgentWriteUncertain);
  assert.equal((await api.recoverAgentCreation(s,lost,yes)).name,newFields.name);assert.equal(posted,1);
  evidence.checks.uncertainCreate={posted:1,verifiedByRead:true,privateInstructionsAbsentFromJournal:true};

  // Archived agents keep their workspace-unique name outside the active directory.
  await s.connection.request('/api/agents/'+created.id+'/archive','POST',slug,{});
  const reserved=memory();
  await assert.rejects(api.createConfiguredAgent(s,{...fields,name:updated.name},reserved,yes),{kind:'conflict'});
  assert.equal(await api.readAgentCreation(reserved),false);
  evidence.checks.archivedName={serverConflict:true,creationRecordReleased:true};
  fs.writeFileSync(reportFile,JSON.stringify(evidence,null,2)+'\n');
  console.log('Verified',Object.keys(evidence.checks).join(', '),JSON.stringify(evidence.methodCounts));
}
main().catch(e=>{console.error(e.message,e.kind??'');process.exitCode=1});
