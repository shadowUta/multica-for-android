import assert from 'node:assert/strict';
import {test} from 'node:test';
import {getProfile,profileProblem,updateProfile} from '../src/accountProfile.ts';
import {leaveWorkspace,pinWorkspace,saveWorkspaceDetails,workspaceDetails} from '../src/workspaceDetails.ts';
import type {WorkspaceConnection} from '../src/workspaces.ts';

const conn=(request:WorkspaceConnection['request'])=>({request}) as WorkspaceConnection;
const user={id:'me',name:'Alice',language:'en',timezone:'',avatar_url:'',profile_description:''};
const workspace={id:'w',name:'Team',slug:'team'};
const fields={name:'Team',description:'Original',context:'',issue_prefix:'QA',avatar_url:''};
const member={id:'m',user_id:'me',workspace_id:'w',role:'owner'};
test('profile changes preserve untouched remote fields and reject overwritten or mismatched accounts',async()=>{
  const connection=conn(async(_path,method,slug,body)=>{
    assert.equal(slug,undefined);
    if(method==='PATCH'){assert.deepEqual(body,{name:'New'});return {...user,language:'ja',name:'New'};}
    return {...user,language:'ja'};
  });
  assert.equal((await updateProfile(connection,'me',user,{...user,name:'New'})).language,'ja');
  await assert.rejects(getProfile(connection,'other'),{kind:'protocol'});
  await assert.rejects(updateProfile(connection,'me',{...user,language:'en'},{...user,language:'fr'}),{kind:'conflict'});
  assert.ok(profileProblem({...user,timezone:'nowhere/invalid'},user));
});
test('workspace metadata and pins use different authoritative endpoints and PATCH only touched fields',async()=>{
  const connection=conn(async(path,method,_slug,body)=>{
    if(path.endsWith('/members'))return [member];
    if(path==='/api/workspaces')return [{...workspace,pinned_at:'2026-12-01T00:00:00Z'}];
    if(path.endsWith('/pin')){assert.deepEqual(body,{pinned:false});return {pinned_at:null};}
    if(method==='PATCH'){assert.deepEqual(body,{issue_prefix:'APP'});return {...workspace,...fields,issue_prefix:'APP'};}
    return {...workspace,...fields,description:'Changed elsewhere'};
  });
  const scope={connection,workspace,userId:'me'};
  assert.ok((await workspaceDetails(scope)).pinned);
  await saveWorkspaceDetails(scope,fields,{...fields,issue_prefix:'app'});
  await assert.rejects(saveWorkspaceDetails(scope,fields,{...fields,description:'Another'}),{kind:'conflict'});
  await pinWorkspace(scope,false);
});
test('the last owner cannot leave, deletion verifies role and the freshly fetched confirmation name',async()=>{
  const calls:string[]=[];
  const scope={workspace,userId:'me',connection:conn(async(path,method)=>{
    calls.push(String(method));return path.endsWith('/members')?[member]:{...workspace,...fields};
  })};
  await assert.rejects(leaveWorkspace(scope,false,'Team'),{kind:'forbidden'});
  await assert.rejects(leaveWorkspace(scope,true,'Old name'),{kind:'conflict'});
  assert.ok(!calls.includes('POST') && !calls.includes('DELETE'));
});
