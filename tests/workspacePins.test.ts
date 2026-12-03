import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AuthError} from '../src/auth.ts';
import {listPins,movePin,pinDetails,setPin} from '../src/workspacePins.ts';
import type {WorkspaceConnection} from '../src/workspaces.ts';

function setup() {
  const workspace = {id:'work', slug:'team', name:'Team'};
  const first = {id:'row-a', item_type:'issue', item_id:'aa', user_id:'me', workspace_id:'work', position:3};
  const view = {...first,id:'row-b',item_id:'bb',item_type:'view',position:8};
  const requests: {path:string;method:string;body:unknown}[] = [];
  const connection = {request: async (path:string, method:string, slug:string, body?:unknown) => {
    assert.equal(slug, workspace.slug);
    requests.push({path,method,body});
    if (path === '/api/pins?include=view') return [view,first];
    if (path === '/api/issues/aa') throw new AuthError('forbidden');
  }} as WorkspaceConnection;
  return {scope:{workspace,connection,userId:'me'},view,requests};
}

test('pin order uses actual positions and detects changes from another device before writing', async () => {
  const {scope,view,requests} = setup();
  const pins = await listPins(scope);
  assert.deepEqual(pins.map(p => p.pinId), ['row-a','row-b']);
  await movePin(scope,pins,'row-a',1);
  assert.deepEqual(requests.at(-1), {path:'/api/pins/reorder',method:'PUT',body:{items:[
    {id:'row-b',position:3},{id:'row-a',position:8},
  ]}});
  view.position = 2;
  await assert.rejects(movePin(scope,pins,'row-a',1), (e: unknown) => e instanceof AuthError && e.kind==='conflict');
  assert.equal(requests.filter(r => r.method==='PUT').length,1);
});

test('pins are personal, and losing access to a target never deletes it automatically', async () => {
  const {scope,view,requests} = setup();
  await assert.rejects(pinDetails(scope,{kind:'issue',id:'aa'}), AuthError);
  assert.equal(requests.length,1);
  view.user_id = 'someone-else';
  await assert.rejects(listPins(scope), (e: unknown) => e instanceof AuthError && e.kind==='forbidden');
  for (const kind of ['project','issue','view'] as const) {
    await setPin(scope,{kind,id:'item'},true);
    assert.deepEqual(requests.at(-1), {path:'/api/pins',method:'POST',body:{item_type:kind,item_id:'item'}});
    await setPin(scope,{kind,id:'item'},false);
    assert.deepEqual(requests.at(-1), {path:'/api/pins/'+kind+'/item',method:'DELETE',body:undefined});
  }
});
