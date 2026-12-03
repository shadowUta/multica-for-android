import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AuthError} from '../src/auth.ts';
import {type AdminScope} from '../src/administrationApi.ts';
import {actorWork,memberProfile,squadBriefs,squadPresence} from '../src/teamDirectory.ts';
import {importArchive,readArchive,setSkillBinding,validArchive,verifyArchive} from '../src/teamSkills.ts';
import type {WorkspaceConnection} from '../src/workspaces.ts';

const file={id:'picked',name:'超长说明.skill',mime:'application/zip',size:128};
const record={id:'guide',workspace_id:'w',created_by:'alice',name:'Guide',revision:3,content:'# 正文\n',files:[{skill_id:'guide',path:'refs/a b.txt',content:'原文 😀'}]};
const person={id:'member-a',user_id:'alice',name:'Alice',workspace_id:'w',role:'member',email:'a@example.test',created_at:'today'};
const members='/api/workspaces/w/members';
const skill='/api/skills/guide';
function setup(values:Record<string,unknown>, upload?:WorkspaceConnection['importSkillArchive']) {
  const calls:string[]=[];
  const s:AdminScope={workspace:{id:'w',name:'Work',slug:'space'},userId:'alice',connection:{
    authenticateSocket(){},downloadAttachment:async()=>new Uint8Array(), downloadAttachmentFile:async()=>{throw Error();},
    request:async(path,method,slug,body)=>{
      assert.equal(slug,'space');
      const key=(method??'GET')+' '+path; calls.push(key);
      const value=values[key] ?? values[path];
      if(value===undefined)throw Error(key);
      return typeof value==='function'?value(body):value;
    },importSkillArchive:upload,
  }};
  return {s,calls};
}
const live=()=>true;
const error=(kind:string)=>(e:unknown)=>e instanceof AuthError && e.kind===kind;

test('ZIP export preserves file text and uses one authorized revision through the destination picker',async()=>{
  const {s}=setup({[skill+'?include=content']:record,[skill+'?include=metadata']:record});
  const archive=await readArchive(s,'guide');
  assert.deepEqual(Object.entries(archive.files),[['SKILL.md','# 正文\n'],['refs/a b.txt','原文 😀']]);
  await verifyArchive(s,'guide',archive.revision);
  await assert.rejects(verifyArchive(s,'guide',2),error('conflict'));
  for(const item of [{...record,workspace_id:'elsewhere'}, {...record,files:[{...record.files[0],path:'../outside'}]},
    {...record,files:[record.files[0],record.files[0]]},{...record,files:[{...record.files[0],skill_id:'other'}]}]) {
    const rejected=setup({[skill+'?include=content']:item});
    await assert.rejects(readArchive(rejected.s,'guide'),error('protocol'));
  }
  assert.equal(validArchive({...file,size:16*1024*1024+1}),false);
});
test('same-name upload allows a reviewed creator overwrite and requires fresh identity and membership',async()=>{
  const strategies:string[]=[];
  const {s}=setup({[members]:[person],[skill+'?include=metadata']:record},async(_w,_f,strategy)=>{
    strategies.push(strategy);
    if(strategy==='fail')throw new AuthError('conflict',{status:409,body:{status:'conflict',existing_skill:{id:'guide',name:'Guide',created_by:'alice',can_overwrite:true}}});
    return {status:'updated',skill:record};
  });
  const signal=new AbortController().signal;
  const conflict=await importArchive(s,file,'fail',undefined,signal,live);
  assert.equal(conflict.kind,'conflict');
  const saved=await importArchive(s,file,'overwrite',conflict.existing,signal,live);
  assert.equal(saved.id,'guide');
  await assert.rejects(importArchive(s,file,'rename',{...conflict.existing,name:'Changed'},signal,live),error('conflict'));
  await assert.rejects(importArchive(s,file,'overwrite',{...conflict.existing,overwrite:false},signal,live),error('forbidden'));
  await assert.rejects(importArchive(s,file,'fail',undefined,signal,()=>false),error('sessionChange'));
  assert.deepEqual(strategies,['fail','overwrite']);
});
test('agent assignment verifies current owner and specific prior binding before a targeted update',async()=>{
  const base='/api/agents/runner', bound={...record,enabled:true};
  const values:Record<string,unknown>={[members]:[person],[base]:{workspace_id:'w',id:'runner',owner_id:'alice'},
    [base+'/skills']:[bound],['PUT '+base+'/skills/guide/enabled']:(body:object)=>{assert.deepEqual(body,{enabled:false});return [{...bound,enabled:false}];}};
  const {s,calls}=setup(values);
  await setSkillBinding(s,'guide','runner','enabled','disabled',live);
  await assert.rejects(setSkillBinding(s,'guide','runner','unassigned','enabled',live),error('conflict'));
  values[base]={workspace_id:'w',id:'runner',owner_id:'another'};
  await assert.rejects(setSkillBinding(s,'guide','runner','enabled','unassigned',live),error('forbidden'));
  assert.equal(calls.filter(c=>c.startsWith('PUT')).length,1);
  assert.equal(calls.some(c=>c.startsWith('DELETE')),false);
});
test('member profile only includes current workspace agents and actor-filtered activity; other rows fail closed',async()=>{
  const url='/api/issues?creator_filters=member%3Aalice&sort=updated_at&direction=desc&limit=10&offset=10';
  const issue={id:'issue',workspace_id:'w',title:'Visible',identifier:'AB-1',status:'todo',creator_type:'member',creator_id:'alice'};
  const values:Record<string,unknown>={[members]:[person],'/api/agents':[{id:'owned',name:'Owned',owner_id:'alice',workspace_id:'w'},
    {id:'archived',name:'Old',owner_id:'alice',workspace_id:'w',archived_at:'today'}],[url]:{total:12,issues:[issue]}};
  const {s}=setup(values);
  const profile=await memberProfile(s,'alice');
  assert.equal(profile.actor.email,person.email); assert.deepEqual(profile.agents,[{id:'owned',name:'Owned'}]);
  assert.equal((await actorWork(s,'member','alice','created',10)).issues[0].title,'Visible');
  values[url]={total:12,issues:[{...issue,creator_id:'bob'}]};
  await assert.rejects(actorWork(s,'member','alice','created',10),error('protocol'));
  values[members]=[{...person,role:'guest'}];
  await assert.rejects(memberProfile(s,'alice'),error('forbidden'));
});
test('squad brief preview requires management and keeps roster/authorized work separate',async()=>{
  const base='/api/squads/squad';
  const values:Record<string,unknown>={[members]:[person],[base]:{id:'squad',workspace_id:'w',creator_id:'bob'},
    [base+'/members/status']:{members:[{member_type:'agent',member_id:'lead',status:'working',active_issues:[]}]},
    [base+'/briefs']:{handoff_mode:'direct',briefs:[{member_type:'agent',member_id:'lead',is_leader:true,brief:'Discuss plans.'}]}};
  const {s,calls}=setup(values);
  assert.deepEqual((await squadPresence(s,'squad'))[0].issues,[]);
  await assert.rejects(squadBriefs(s,'squad'),error('forbidden'));
  assert.equal(calls.some(c=>c.endsWith('/briefs')),false);
  values[members]=[{...person,role:'admin'}];
  assert.equal((await squadBriefs(s,'squad')).briefs[0].body,'Discuss plans.');
});
