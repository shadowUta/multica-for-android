// Seed the user-owned, non-executing loopback runtime used by Android acceptance.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const models = [
  { id: 'qa-reasoning', label: 'QA Reasoning', default: true, thinking: {
    default_level: 'medium', supported_levels: [{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }],
  } },
  { id: 'qa-fast', label: 'QA Fast', thinking: { default_level: 'low', supported_levels: [{ value: 'low', label: 'Low' }] } },
  { id: 'qa-basic', label: 'QA Basic' },
];
async function seed(file, initialize) {
  const { origin, slug, runtimeId, users } = JSON.parse(fs.readFileSync(file));
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  assert.match(slug, /^android-049-/);
  async function call(route, method, body) {
    const response = await fetch(origin + route, { method, redirect: 'error', headers: {
      'Authorization': 'Bearer '+users[0].token, 'X-Workspace-Slug': slug, 'Content-Type': 'application/json',
    }, body: body && JSON.stringify(body) });
    assert.equal(response.status, 200, method+' '+route.split('/')[2]+' returned '+response.status);
    return response.json();
  }
  const path = '/api/runtimes/'+runtimeId+'/models';
  const ack = await call('/api/daemon/heartbeat','POST',{runtime_id:runtimeId,status:'online'});
  const job = ack.pending_model_list ?? (initialize ? await call(path+'?force=true', 'POST') : null);
  if (!job) return;
  await call('/api/daemon/runtimes/'+runtimeId+'/models/'+job.id+'/result','POST',{
    status:'completed', supported:true, models, unavailable_models:[{id:'qa-unavailable',label:'QA Unavailable',reason:'Requires a newer test device'}],
  });
  const confirmed = await call(path, 'POST');
  assert.equal(confirmed.status,'completed');
  assert.deepEqual(confirmed.models.map(item=>item.id),models.map(item=>item.id));
  if (initialize) console.log('Verified catalog for', slug);
}
(async()=>{
  const watch=process.argv.includes('--watch'), files=process.argv.slice(2).filter(value=>value!=='--watch');
  for(const file of files) await seed(file,true);
  while(watch && files.every(file=>fs.existsSync(file))){
    await new Promise(resolve=>setTimeout(resolve,15000));
    for(const file of files) if(fs.existsSync(file)) await seed(file,false);
  }
})().catch(e=>{console.error(e.message);process.exitCode=1});
