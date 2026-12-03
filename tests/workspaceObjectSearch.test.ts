import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AuthError} from '../src/auth.ts';
import type {AdminScope} from '../src/administrationApi.ts';
import {pageCommands,searchWorkspaceObjects} from '../src/workspaceObjectSearch.ts';

const actor={workspace_id:'w',id:'owner',name:'Mira',user_id:'me',role:'owner',email:'person@work.test'};
const doc={workspace_id:'w',id:'d',title:'Search guide',revision:1,folder_id:'f'};
const folder={workspace_id:'w',id:'f',title:'Search reference',parent_id:null};
const chat={workspace_id:'w',id:'c',title:'Search chat',status:'active',creator_id:'me',unread_count:0,updated_at:'today'};
function setup(override:Record<string,unknown>={}) {
  const calls:string[]=[];
  const values:Record<string,unknown>={
    '/api/workspaces/w/members':[actor],'/api/docs':{docs:[doc],folders:[folder]},
    '/api/docs/search?q=Search&limit=20&offset=0':{docs:[{...doc,match_source:'content',matched_snippet:'Excerpt with search'}]},
    '/api/chat/sessions':[chat],'/api/member-chat/rooms':{rooms:[]},'/api/agents':[{workspace_id:'w',id:'a',name:'Search assistant'}],
    '/api/squads':[{workspace_id:'w',id:'q',name:'Search crew'}],'/api/skills':[{workspace_id:'w',id:'s',name:'Search skill'}],
    '/api/autopilots':{autopilots:[{workspace_id:'w',id:'p',title:'Search schedule',status:'active'}]},'/api/issue-views?scope_type=all':[],
    ...override,
  };
  const s:AdminScope={workspace:{id:'w',slug:'team',name:'Team'},userId:'me',connection:{
    request:async(path,_m,slug)=>{assert.equal(slug,'team');calls.push(path);const a=values[path];if(a instanceof Error)throw a;
      return typeof a==='function'?a():a;},authenticateSocket(){},downloadAttachment:async()=>new Uint8Array(),
    downloadAttachmentFile:async()=>{throw Error();},
  }};
  return {s,calls};
}
test('matches workspace objects, ranks pages by keyword and keeps one authoritative document excerpt',async()=>{
  const {s}=setup();const hit=await searchWorkspaceObjects(s,'Search',0);
  assert.deepEqual(hit.unavailable,[]);
  assert.deepEqual(hit.items.map(i=>i.kind),['doc','folder','chat','agent','squad','skill','automation']);
  assert.equal(hit.items[0].caption,'Excerpt with search');
  assert.equal(pageCommands('notifications',0).items[0].id,'inbox');
});
test('a deployment without indexed docs or member chat still returns authorized titles and independent groups',async()=>{
  const {s}=setup({'/api/docs/search?q=Search&limit=20&offset=0':new AuthError('missing'),'/api/member-chat/rooms':new AuthError('missing')});
  const result=await searchWorkspaceObjects(s,'Search',0);
  assert.deepEqual(result.unavailable,['文档正文','成员会话']);
  assert.equal(result.items.find(r=>r.kind==='doc')?.caption,'标题匹配');
  assert.ok(result.items.some(r=>r.kind==='chat'));
});
test('actor/workspace mismatch excludes the affected catalog, guests never fetch private catalogs, downgrade suppresses all results',async()=>{
  const {s}=setup({'/api/chat/sessions':[{...chat,creator_id:'other'}],'/api/agents':[{workspace_id:'other',id:'a',name:'Search'}]});
  const bad=await searchWorkspaceObjects(s,'Search',0);
  assert.deepEqual(bad.unavailable,['智能体会话','智能体']);
  assert.ok(!bad.items.some(i=>i.kind==='chat'||i.kind==='agent'));
  const guest=setup({'/api/workspaces/w/members':[{...actor,role:'guest'}]});
  assert.equal((await searchWorkspaceObjects(guest.s,'项目',0)).items[0].id,'projects');
  assert.deepEqual(guest.calls,['/api/workspaces/w/members']);
  let n=0;
  const revoked=setup({'/api/workspaces/w/members':()=> ++n===1?[actor]:[]});
  await assert.rejects(searchWorkspaceObjects(revoked.s,'Search',0),(e:unknown)=>e instanceof AuthError && e.kind==='forbidden');
});
