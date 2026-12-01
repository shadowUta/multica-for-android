const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { createHash, generateKeyPairSync, randomBytes, randomInt, randomUUID } = require('node:crypto');
const { createServer } = require('node:net');
const { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'android-regression', 'aethera35-selfhost'));
const sourceDirectory = path.join(root, 'upstream', 'server');
const run = mkdtempSync(path.join(require('node:os').tmpdir(), 'multica-oss-advanced-'));
console.log('Run directory', run);
const pgData = path.join(run, 'pgdata');
const pg = name => path.join(root, 'pgsql', 'bin', name + '.exe');
const bin = name => path.join(root, 'bin', name + '.exe');
const baseEnv = Object.fromEntries(['SystemRoot', 'WINDIR', 'ComSpec', 'PATH']
  .filter(key => process.env[key]).map(key => [key, process.env[key]]));
Object.assign(baseEnv, { TEMP: run, TMP: run, LANG: 'C', PGCLIENTENCODING: 'UTF8' });

const origin = 'http://127.0.0.1:19647';
const dbPort = '25647';
const password = randomBytes(25).toString('hex');
const dbEnv = { ...baseEnv, PGPASSWORD: password, PGHOST: '127.0.0.1', PGPORT: dbPort, PGUSER: 'advanced', PGDATABASE: 'postgres' };
const database = 'postgres://advanced:' + password + '@127.0.0.1:' + dbPort + '/postgres?sslmode=disable';
const code = String(randomInt(100000, 1000000));
const environment = {
  ...baseEnv, DATABASE_URL: database, APP_ENV: 'development', PORT: '19647', DO_NOT_TRACK: '1',
  JWT_SECRET: randomBytes(32).toString('hex'), MULTICA_DEV_VERIFICATION_CODE: code,
  MULTICA_APP_URL: origin, FRONTEND_ORIGIN: origin, LOCAL_UPLOAD_DIR: path.join(run, 'uploads'),
  ALLOW_SIGNUP: 'true', ANALYTICS_DISABLED: 'true', MULTICA_DATABASE_STARTUP_TIMEOUT: '10s',
};
const report = {
  upstream: '0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f',
  build: 'Go 1.26.11 windows/amd64, -tags oss, main HTTP listener bound to 127.0.0.1',
  serverSHA256: createHash('sha256').update(readFileSync(bin('server-oss'))).digest('hex'),
  database: 'PostgreSQL 17.12, fresh authenticated cluster', origin, requests: [], checks: {}, counts: {},
};
const slug = 'advanced-isolated';
let backend;
let postgres;

function command(file, args, env = baseEnv, label = path.basename(file), cwd = run) {
  const result = spawnSync(file, args, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 120000 });
  if (result.status !== 0) throw new Error(label + ' failed: ' + (result.stderr || result.error || result.stdout));
  return result.stdout.trim();
}

function launch(file, args, name, env, cwd = run) {
  const log = openSync(path.join(run, name + '.log'), 'a');
  try {
    return spawn(file, args, { cwd, env, windowsHide: true, stdio: ['ignore', log, log] });
  } finally {
    closeSync(log);
  }
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => {
    child.once('exit', resolve);
    child.kill();
  });
}

async function waitReady(check, child, what) {
  for (let i = 0; i < 30; i++) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    try { if (await check()) return; } catch {}
    await sleep(350);
  }
  throw new Error(what + ' did not start; see logs');
}

function sql(query) {
  return command(pg('psql'), ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', query], dbEnv, 'fixture SQL');
}

function uid(value) {
  assert.match(value, /^[0-9a-f-]{36}$/);
  return "'" + value + "'::uuid";
}

async function request(role, method, route, expected, { body, key, workspace = slug } = {}) {
  const headers = { 'X-Client-Capabilities': 'workspace-guests-v1' };
  if (role?.token) headers.Authorization = 'Bearer ' + role.token;
  if (role?.token) headers['X-Workspace-Slug'] = workspace;
  if (body) headers['Content-Type'] = 'application/json';
  if (key) headers['Idempotency-Key'] = key;
  const response = await fetch(origin + route, {
    method, headers, body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(12000),
  });
  const raw = await response.text();
  let json;
  try { json = JSON.parse(raw); } catch { json = raw; }
  const replayed = response.headers.get('Idempotent-Replayed');
  const safe = route.startsWith('/api/webhooks/') ? '/api/webhooks/autopilots/[redacted]' : route;
  report.requests.push({ actor: role?.label, method, path: safe.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/ig, ':id'), status: response.status });
  assert.ok([expected].flat().includes(response.status), method + ' ' + safe + ': ' + response.status +
    (json && typeof json.error === 'string' ? ' ' + json.error : ''));
  return { json, status: response.status, replayed };
}

async function login(label) {
  const email = label + '@example.test';
  await request({ label }, 'POST', '/auth/send-code', 200, { body: { email } });
  const { json } = await request({ label }, 'POST', '/auth/verify-code', 200, { body: { email, code } });
  assert.ok(json.token && json.user?.id, 'the local authentication endpoint failed to create a session');
  return { label, token: json.token, id: json.user.id };
}

async function startBackend(overrides = {}) {
  backend = launch(bin('server-oss'), [], 'server', { ...environment, ...overrides }, sourceDirectory);
  await waitReady(async () => (await fetch(origin + '/healthz', { signal: AbortSignal.timeout(1200) })).ok, backend, 'Multica OSS');
  console.log('Multica OSS ready');
}



async function checkContract() {
  const tools = await import('../src/issueToolRequests.ts');
  const auto = await import('../src/autopilots.ts');
  const docs = await import('../src/documents.ts');
  const actor = await login('owner');
  const { json: workspace } = await request(actor, 'POST', '/api/workspaces', 201,
    { body: { name: 'Android contract fixture', slug, issue_prefix: 'ADV' } });
  const { json: issue } = await request(actor, 'POST', '/api/issues', 201, { body: { title: 'Workflow fixture', status: 'todo' } });
  const w = uid(workspace.id);
  const r = sql("INSERT INTO agent_runtime (workspace_id,name,runtime_mode,provider,status,device_info,metadata,owner_id,last_seen_at) VALUES (" +
    w + ",'Isolated non-executing runtime','cloud','handler_test_runtime','online','Test only','{}'," + uid(actor.id) + ",now()) RETURNING id");
  const agent = sql("INSERT INTO agent (workspace_id,name,description,runtime_mode,runtime_config,runtime_id,visibility,permission_mode,max_concurrent_tasks,owner_id) VALUES (" +
    w + ",'FixtureAgent','','cloud','{}'," + uid(r) + ",'workspace','public_to',3," + uid(actor.id) + ") RETURNING id");
  sql("INSERT INTO agent_invocation_target (agent_id,target_type,target_id) VALUES (" + uid(agent) + ",'workspace'," + w + ")");
  const queue = () => Number(sql('SELECT count(*) FROM agent_task_queue'));
  const comments = () => Number(sql('SELECT count(*) FROM comment WHERE issue_id=' + uid(issue.id)));
  const connection = { request: async (route, method = 'GET', ws, body, headers, key) => {
    assert.equal(ws, slug);
    return (await request(actor, method, route, [200, 201, 202, 204], { body, key })).json;
  } };
  const scope = { connection, workspace, issueId: issue.id, userId: actor.id };
  const yes = () => true;
  async function scenario(name, check) {
    try {
      const result = await check();
      report.checks[name] = { passed: true, ...result };
      console.log('PASS', name, JSON.stringify(result));
    } catch (failure) {
      const message = String(failure.message).replace(/\/api\/webhooks\/autopilots\/[^\s:]+/g, '/api/webhooks/autopilots/[redacted]');
      report.checks[name] = { passed: false, error: message };
      console.error('FAIL', name, message);
    }
  }
  await scenario('linkedPR', async () => {
    const conn = uid(randomUUID());
    sql(`WITH seeded AS (
      INSERT INTO vcs_pull_request (workspace_id,connection_id,provider,repo_owner,repo_name,pr_number,title,state,html_url,head_sha,pr_created_at,pr_updated_at)
      VALUES (${w},${conn},'gitlab','test-org','app',5,'Synthetic MR','open','https://git.example.test/test-org/app/-/merge_requests/5','current',now(),now()) RETURNING id
    ) INSERT INTO issue_vcs_pull_request (issue_id,pull_request_id,linked_by_type) SELECT ${uid(issue.id)},id,'member' FROM seeded;
    INSERT INTO vcs_commit_status (connection_id,sha,context,state) VALUES (${conn},'current','test','failed'),(${conn},'old','test','passed');
    INSERT INTO github_installation (workspace_id,installation_id,account_login) VALUES (${w},123,'fixture');
    WITH seeded AS (INSERT INTO github_pull_request (workspace_id,installation_id,repo_owner,repo_name,pr_number,title,state,html_url,head_sha,pr_created_at,pr_updated_at)
      VALUES (${w},123,'fixture','app',8,'Synthetic PR','merged','https://github.com/fixture/app/pull/8','head',now(),now()) RETURNING id)
    INSERT INTO issue_pull_request (issue_id,pull_request_id,linked_by_type) SELECT ${uid(issue.id)},id,'member' FROM seeded`);
    const rows = await tools.linkedPullRequests(scope);
    assert.equal(rows.length, 2);
    assert.equal(rows.find(r => r.title === 'Synthetic MR').checks, 'failed');
    assert.equal(rows.find(r => r.title === 'Synthetic PR').checks, 'unavailable');
    // Enable the real snapshot projection using a disposable key, with outbound
    // provider traffic confined to an unused loopback proxy. Seed a closed PR
    // whose snapshot is current, then change the head to invalidate it.
    sql(`UPDATE github_pull_request SET snapshot_head_sha=head_sha,snapshot_fetched_at=now(),checks_rollup_state='SUCCESS'
      WHERE workspace_id=${w} AND pr_number=8`);
    await stop(backend);
    const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    await startBackend({ FF_DOCS_V1: 'true', GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: key,
      HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' });
    const github = async () => (await tools.linkedPullRequests(scope)).find(r => r.title === 'Synthetic PR');
    assert.equal((await github()).checks, 'success');
    sql(`UPDATE github_pull_request SET head_sha='next-head' WHERE workspace_id=${w} AND pr_number=8`);
    assert.equal((await github()).checks, 'unavailable');
    return { linked: rows.length, currentGitLabChecks: 'failed', disabledGitHub: 'unavailable',
      currentGitHub: 'success', changedGitHubHead: 'unavailable' };
  });
  for (const targeted of [false, true]) await scenario(targeted ? 'targetQuickAction' : 'plainQuickAction', async () => {
    const { json: created } = await request(actor, 'POST', '/api/quick-actions', 201,
      { body: { name: targeted ? 'Delegate' : 'Review', prompt: 'Check the isolated issue.', visibility: 'private',
        ...(targeted && { assignee_type: 'agent', assignee_id: agent }) } });
    const available = await tools.quickActions(scope);
    assert.ok(available.some(a => a.id === created.id && a.targeted === targeted && a.enabled));
    const rendered = await tools.renderQuickAction(scope, created.id);
    const prior = queue(), priorComments = comments();
    const outcomes = await tools.runQuickAction(scope, created.id, rendered, yes);
    assert.equal(comments() - priorComments, 1);
    assert.equal(queue() - prior, targeted ? 1 : 0);
    return { commentDelta: 1, taskDelta: queue() - prior, outcomes };
  });
  await scenario('issueWakeup', async () => {
    const { json: target } = await request(actor, 'POST', '/api/issues', 201, { body: { title: 'Wakeup fixture', status: 'todo' } });
    const wakeScope = { ...scope, issueId: target.id };
    const base = '/api/issues/' + target.id + '/wakeups';
    const { json: rule } = await request(actor, 'POST', base, 201, { body: { agent_id: agent, kind: 'at', mode: 'once',
      after_seconds: 7200, instruction: 'Check the isolated issue.' } });
    async function reload() {
      const rows = await tools.issueWakeups(wakeScope);
      const current = rows.find(r => r.id === rule.id); assert.ok(current); return current;
    }
    let current = await reload();
    await request(actor, 'PATCH', base + '/' + rule.id + '/instruction', 204, { body: {
      instruction: 'Updated check.', expected_instruction: current.instruction, revision: current.revision } });
    current = await reload(); assert.equal(current.instruction, 'Updated check.');
    await request(actor, 'POST', base + '/' + rule.id + '/disable', 200);
    current = await reload(); assert.equal(current.enabled, false);
    await request(actor, 'POST', base + '/' + rule.id + '/enable', 200, { body: { revision: current.revision, rearm: true,
      at: new Date(Date.now() + 3600_000).toISOString() } });
    current = await reload(); assert.equal(current.enabled, true);
    const prior = queue();
    await request(actor, 'POST', base + '/' + rule.id + '/trigger', 204);
    let history = [];
    for (let i=0; i<16 && !history.length; i++) {
      await sleep(500);
      history = await tools.wakeupRuns(wakeScope, await reload());
    }
    assert.ok(history.length > 0);
    return { edited: true, disabled: true, reenabled: true, manualTrigger: 204, history: history.map(h => h.status), taskDelta: queue() - prior };
  });
  await scenario('autopilot', async () => {
    const rule = await auto.createAutomation(scope, 'Android rule', 'Synthetic task.', agent, 'run_only');
    assert.ok((await auto.loadAutomations(scope)).some(r => r.id === rule.id));
    await auto.editAutomation(scope, await auto.automationDetail(scope, rule.id), { title: 'Edited rule', status: 'paused' }, yes);
    await auto.editAutomation(scope, await auto.automationDetail(scope, rule.id), { status: 'active' }, yes);
    const root = '/api/autopilots/' + rule.id;
    const prior = queue();
    let saved = null;
    const storage = { read: async () => saved, write: async (v) => { saved = v; } };
    async function submitAndLoseFirstResponse(delivery) {
      let lost = false;
      const torn = { ...scope, connection: { request: async (...args) => {
        const result = await connection.request(...args);
        if (!lost && args[1] === 'POST') { lost = true; throw new Error('Lost synthetic response'); }
        return result;
      } } };
      await assert.rejects(auto.triggerAutomation(torn, rule.id, delivery, storage, randomUUID, yes), /Lost synthetic response/);
      assert.match(saved, /^[0-9a-f-]{36}$/);
      const status = await auto.triggerAutomation(scope, rule.id, delivery, storage, () => assert.fail('Must reuse saved key'), yes);
      assert.equal(saved, 'null');
      return status;
    }
    const manual = await submitAndLoseFirstResponse(undefined);
    const history = await auto.automationHistory(scope, rule.id, 'runs', 0);
    assert.equal(history.total, 1);
    const { json: trigger } = await request(actor, 'POST', root + '/triggers', 201,
      { body: { kind: 'webhook', label: 'Fixture webhook', provider: 'generic' } });
    assert.ok(trigger.webhook_token);
    await request(null, 'POST', '/api/webhooks/autopilots/' + trigger.webhook_token, [200, 202], { body: { note: 'fixture' }, key: randomUUID() });
    const delivery = (await auto.automationHistory(scope, rule.id, 'deliveries', 0)).items[0];
    assert.ok(delivery.replayable);
    const replay = await submitAndLoseFirstResponse(delivery.id);
    const deliveries = await auto.automationHistory(scope, rule.id, 'deliveries', 0);
    assert.equal(deliveries.total, 2);
    return { manual, manualHistory: history.items.length, replay, deliveries: deliveries.total, repeatedManualAndReplayKeys: true,
      immediateTaskDelta: queue() - prior };
  });
  await scenario('documents', async () => {
    const folder = await docs.createDocumentItem(scope, 'folder', 'Reviews', null);
    const id = await docs.createDocumentItem(scope, 'doc', 'Report', folder);
    assert.equal((await docs.loadDocumentTree(scope)).docs.find(row => row.id === id).folder, folder);
    const initial = await docs.readDocument(scope, id);
    const saved = await docs.saveDocument(scope, initial, { title: 'Report', content: 'First line.\nSecond line.' });
    await request(actor, 'PATCH', '/api/docs/' + id, 409, { body: { content: 'Conflict', base_revision: initial.revision } });
    await docs.replaceDocumentText(scope, id, 'First', 'Edited');
    const after = await docs.readDocument(scope, id);
    assert.equal(after.content, 'Edited line.\nSecond line.');
    assert.equal(after.revision, saved.revision + 1);
    return { tree: true, revisionGuard: 409, wholeRevision: saved.revision, targetedRevision: after.revision };
  });
  report.counts.queue = queue();
  await scenario('runControls', async () => {
    const { runCommand } = await import('../src/runControls.ts');
    const { readIssueRuns } = await import('../src/issues.ts');
    const before = await readIssueRuns(connection, workspace, issue.id);
    const source = before.runs.find(item => item.agentId === agent && item.status === 'queued');
    assert.ok(source, 'expected the isolated wakeup or quick action to have queued an issue task');
    let journal = null;
    const commands = { ...scope, runId: source.id, key: randomUUID(),
      storage: { read: async () => journal, write: async value => { journal = value; } } };
    const cancel = await runCommand(commands, 'cancel', async () => {}, yes);
    assert.equal(cancel.pending, false); assert.equal(cancel.id, source.id);
    const afterCancel = await readIssueRuns(connection, workspace, issue.id);
    assert.equal(afterCancel.runs.find(item => item.id === source.id)?.status, 'cancelled');
    const prior = queue();
    const rerun = await runCommand(commands, 'rerun', async () => {}, yes);
    assert.equal(rerun.pending, false); assert.notEqual(rerun.id, source.id);
    const after = await readIssueRuns(connection, workspace, issue.id);
    const result = after.runs.find(item => item.id === rerun.id);
    assert.equal(result?.rerunOf, source.id); assert.equal(result?.agentId, agent);
    assert.equal(result?.originatorId, actor.id); assert.equal(queue(), prior + 1);
    return { cancelled: 'cancelled', rerun: result.status, rerunSourceVerified: true, taskDelta: 1 };
  });
  await scenario('bulkInbox', async () => {
    const { readInbox } = await import('../src/personal.ts');
    const baseline = await readInbox(connection, workspace, actor.id);
    const uidMember = uid(actor.id);
    sql("INSERT INTO inbox_item (workspace_id,recipient_type,recipient_id,type,issue_id,title) VALUES "+
      [1,2].map(n => "(" + w + ",'member'," + uidMember + ",'mention'," + uid(issue.id) + ",'Group fixture " + n + "')").join(',')+
      ",(" + w + ",'member'," + uidMember + ",'mention',NULL,'Workspace fixture')");
    const read = () => readInbox(connection, workspace, actor.id);
    const initial = await read();
    assert.equal(initial.unread, baseline.unread + 3);
    const group = initial.notifications.filter(n => n.issueId === issue.id && !n.read);
    assert.ok(group.length >= 2);
    const groupReceipt = await connection.request('/api/inbox/issues/' + issue.id + '/read', 'POST', slug);
    assert.equal(groupReceipt.count, group.length);
    const after = await read();
    assert.ok(after.notifications.filter(n => n.issueId === issue.id).every(n => n.read));
    assert.equal(after.unread, initial.unread - group.length);
    assert.ok(after.notifications.some(n => n.title === 'Workspace fixture' && !n.read));
    const all = await connection.request('/api/inbox/mark-all-read', 'POST', slug);
    assert.equal(all.count, after.unread);
    const final = await read();
    assert.equal(final.unread, 0); assert.ok(final.notifications.every(n => n.read));
    return { issueReceipt: groupReceipt.count, keptOtherUnread: true, workspaceReceipt: all.count, finalUnread: final.unread };
  });
  assert.ok(Object.values(report.checks).every(check => check.passed), 'A scenario failed; inspect the sanitized report');
}
async function main() {
  const pwfile = path.join(run, 'pg-password.txt');
  try {
    for (const port of [Number(dbPort), Number(new URL(origin).port)]) {
      await new Promise((resolve, reject) => {
        const probe = createServer();
        probe.on('error', reject);
        probe.listen(port, '127.0.0.1', () => probe.close(resolve));
      });
    }
    writeFileSync(pwfile, password + '\n');
    command(pg('initdb'), ['-D', pgData, '-U', dbEnv.PGUSER, '--auth=scram-sha-256', '--encoding=UTF8',
      '--locale=C', '--pwfile=' + pwfile], baseEnv, 'initdb');
    unlinkSync(pwfile);
    postgres = launch(pg('postgres'), ['-D', pgData, '-p', dbPort, '-c', 'listen_addresses=127.0.0.1'], 'postgres', baseEnv);
    await waitReady(() => sql('SELECT 1') === '1', postgres, 'PostgreSQL');
    console.log('PostgreSQL ready');
    writeFileSync(path.join(run, 'migrations.log'), command(bin('migrate'), ['up'], environment, 'migrate', sourceDirectory));
    console.log('Migrations complete');
    await startBackend({ FF_DOCS_V1: 'true' });
    await checkContract();
  } catch (err) {
    report.error = err.message.replaceAll(password, '[redacted]');
    throw new Error(report.error);
  } finally {
    await stop(backend);
    if (postgres && postgres.exitCode === null && postgres.signalCode === null) {
      command(pg('pg_ctl'), ['stop', '-D', pgData, '-m', 'fast', '-w', '-t', '15'], baseEnv, 'stop PostgreSQL');
    }
    if (existsSync(pwfile)) unlinkSync(pwfile);
    // The cluster was created by mkdtemp for this run. Keep only the sanitized
    // report and process logs after PostgreSQL shuts down.
    if (path.dirname(pgData) === run && path.basename(pgData) === 'pgdata') rmSync(pgData, { force: true, recursive: true });
    writeFileSync(path.join(run, 'advanced-oss-evidence.json'), JSON.stringify(report, null, 2) + '\n');
  }
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
