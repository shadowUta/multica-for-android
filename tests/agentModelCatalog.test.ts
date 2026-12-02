import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readAgentModelCatalog, effortAfterModelChange, effortModel } from '../src/agentModelCatalog.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const job = { id: 'job', runtime_id: 'r', status: 'completed', supported: true,
  models: [{ id: 'model[1m]', label: 'Large', default: true, thinking: {
    default_level: 'medium', supported_levels: [{ value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }],
  } }, { id: 'quick', label: 'Quick' }], unavailable_models: [{id:'unavailable', label:'Unavailable'}] };
function fixture(...results: unknown[]) {
  const calls: string[] = [];
  const connection = {request: async (path: string, method: string, slug: string) => {
    assert.equal(slug, 'demo');
    calls.push(method + ' ' + path);
    return results.shift();
  }} as WorkspaceConnection;
  return { calls, scope: { connection, workspace: { id:'ws', slug:'demo' } } };
}

test('polls the job of the selected device and ignores unavailable entries', async () => {
  const f = fixture({ ...job, status:'pending' }, { ...job, status:'running' }, job);
  const result = await readAgentModelCatalog(f.scope, 'r', () => true, async () => {});
  assert.deepEqual(f.calls, ['POST /api/runtimes/r/models','GET /api/runtimes/r/models/job','GET /api/runtimes/r/models/job']);
  assert.deepEqual(result.models.map(m => m.id), ['model[1m]','quick']);
  assert.equal(effortModel(result, 'codex', ''), undefined);
  assert.equal(effortModel(result, 'omp', ''), undefined);
  assert.equal(effortModel(result, 'claude', 'model')?.label, 'Large');
  assert.equal(effortModel(result, 'codex', 'model'), undefined);
  assert.equal(effortAfterModelChange(result,'claude','model','high'),'high');
  assert.equal(effortAfterModelChange(result,'codex','quick','high'),'');
  assert.equal(effortAfterModelChange(result,'zcode','model[1m]',''), 'medium');
});
test('rejects crossed runtime/job responses and stops work after leaving the screen', async () => {
  for (const mismatch of [{ ...job, runtime_id: 'other' }, { ...job, id: 'other' }]) {
    const f = fixture({ ...job, status:'pending' }, mismatch);
    await assert.rejects(readAgentModelCatalog(f.scope, 'r', () => true, async () => {}), {kind:'protocol'});
  }
  const f = fixture({ ...job, status:'pending' });
  let current = true;
  await assert.rejects(readAgentModelCatalog(f.scope,'r',() => current,async () => { current = false; }),{kind:'sessionChange'});
  assert.deepEqual(f.calls, ['POST /api/runtimes/r/models']);
  assert.deepEqual((await readAgentModelCatalog(fixture({...job,supported:false}).scope,'r',()=>true)).models, []);
});
