import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  AgentWriteUncertain, canCreateAgent, createConfiguredAgent, dismissAgentCreation, listAgentRuntimes,
  readAgentCreation, readAgentSettings, recoverAgentCreation, saveAgentSettings, type AgentCreationAttempt,
} from '../src/agentSettings.ts';
import { AuthError } from '../src/auth.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const ws = { id: 'workspace', slug: 'demo', name: 'Demo' };
const fields = { name: 'Worker', description: 'Details', instructions: 'Private instructions', runtimeId: 'r', model: '', maxConcurrentTasks: 6 };
const yes = () => true;

function fixture() {
  const raw: Record<string, unknown> = {
    id: 'a', workspace_id: ws.id, owner_id: 'owner', name: fields.name, description: fields.description,
    instructions: fields.instructions, model: '', runtime_id: 'r', max_concurrent_tasks: 6, updated_at: 't1',
    visibility: 'workspace', permission_mode: 'public_to', invocation_targets: [{ target_type: 'team', target_id: 'squad' }],
    runtime_config: { secret: 'Runtime credential' }, custom_env: { TOKEN: 'Sensitive' }, mcp_config: { token: 'MCP credential' },
    custom_args: ['--dangerous'], system_instructions: 'Read-only product instructions', archived_at: null,
  };
  const real = { present: true, role: 'member', user: 'owner', provider: 'codex', offline: false,
    loseNextWrite: false, beforeSending: false, nameReserved: false };
  const writes: Record<string, unknown>[] = [];
  const routes: string[] = [];
  const connection = { request: async (path: string, method = 'GET', slug?: string, data?: Record<string, unknown>) => {
    assert.equal(slug, ws.slug);
    routes.push(method + ' ' + path);
    if (real.offline) throw new AuthError('network');
    if (path.endsWith('/members')) return [{ workspace_id: ws.id, user_id: real.user, role: real.role }];
    if (path === '/api/runtimes') {
      const runtime = { workspace_id: ws.id, id: 'r', name: 'Device', provider: real.provider, owner_id: 'owner',
        visibility: 'public', status: 'online' };
      return [runtime, { ...runtime, id: 'private', owner_id: 'another', visibility: 'private' },
        { ...runtime, id: 'admin-private', owner_id: 'admin', visibility: 'private' },
        { ...runtime, id: 'admin-shared', owner_id: 'admin', visibility: 'private', shared_with: ['agent-owner'] }];
    }
    if (method === 'GET') {
      if (path === '/api/agents') return real.present ? [raw] : [];
      if (path !== '/api/agents/a') throw new Error('unexpected route');
      if (!real.present) throw new AuthError('missing');
      return { ...raw };
    }
    if (real.beforeSending) { real.offline = true; throw new AuthError('network'); }
    if (method === 'POST' && real.nameReserved) throw new AuthError('conflict');
    writes.push(data!);
    if (method === 'POST') { real.present = true; raw.permission_mode = 'private'; raw.invocation_targets = []; raw.visibility = 'private'; }
    Object.assign(raw, data);
    if (real.loseNextWrite) { real.loseNextWrite = false; throw new AuthError('network'); }
    return { ...raw };
  } } as WorkspaceConnection;
  const scope = () => ({ connection, workspace: ws, userId: real.user });
  let value: string | null = null;
  const attempt: AgentCreationAttempt = { key: 'scoped-settings', storage: {
    read: async () => value, write: async next => { value = next; },
  }, digest: async input => createHash('sha256').update(input).digest('hex') };
  return { scope, raw, real, routes, writes, attempt };
}

test('exports only supported fields and limits changes to the owner/admin without touching invocation or credentials', async () => {
  const f = fixture();
  const base = await readAgentSettings(f.scope(), 'a');
  assert.equal(base.canEdit, true);
  assert.deepEqual(base.invocationTargets, [{ type: 'team', id: 'squad' }]);
  assert.doesNotMatch(JSON.stringify(base), /Runtime credential|Sensitive|MCP credential|--dangerous/);
  assert.deepEqual((await listAgentRuntimes(f.scope())).map(r => r.id), ['r']);
  f.real.user = 'viewer';
  const readonly = await readAgentSettings(f.scope(), 'a');
  assert.equal(readonly.canEdit, false);
  await assert.rejects(saveAgentSettings(f.scope(), readonly, { name: 'Changed' }, yes), {kind: 'forbidden'});
  f.real.role = 'admin';
  assert.equal((await readAgentSettings(f.scope(), 'a')).canEdit, true);
  const changed = await saveAgentSettings(f.scope(), base, { instructions: 'New instructions' }, yes);
  assert.equal(changed.instructions, 'New instructions');
  assert.deepEqual(f.writes, [{ instructions: 'New instructions' }]);
  assert.deepEqual(changed.invocationTargets, base.invocationTargets);
  f.real.role = 'guest';
  assert.equal(await canCreateAgent(f.scope()), false);
  await assert.rejects(readAgentSettings(f.scope(), 'a'), {kind: 'forbidden'});
  assert.ok(!f.routes.some(route => /\/env|\/apps/.test(route)));
});

test('checks current scoped data and rejects a concurrent edit even within a timestamp tick', async () => {
  const f = fixture();
  const base = await readAgentSettings(f.scope(), 'a');
  f.raw.instructions = 'Other device saved';
  await assert.rejects(saveAgentSettings(f.scope(), base, {instructions: 'Mine'}, yes), {kind: 'conflict'});
  await assert.rejects(saveAgentSettings(f.scope(), base, {description: '🙂'.repeat(256)}, yes), {kind: 'request'});
  await assert.rejects(saveAgentSettings(f.scope(), base, {maxConcurrentTasks: 51}, yes), {kind: 'request'});
  await assert.rejects(saveAgentSettings(f.scope(), base, {runtimeId: 'private'}, yes), {kind: 'forbidden'});
  assert.equal(f.writes.length, 0);
  const fresh = await readAgentSettings(f.scope(), 'a');
  f.real.loseNextWrite = true;
  const confirmed = await saveAgentSettings(f.scope(), fresh, {model: 'a-model'}, yes);
  assert.equal(confirmed.model, 'a-model');
  assert.deepEqual(f.writes, [{model: 'a-model'}]);
});

test('creation journals only the name and fingerprint, recovers without posting again, and permits deliberate abandonment', async () => {
  const f = fixture();
  f.real.present = false;
  f.real.beforeSending = true;
  await assert.rejects(createConfiguredAgent(f.scope(), fields, f.attempt, yes), AgentWriteUncertain);
  assert.ok(await readAgentCreation(f.attempt));
  assert.doesNotMatch((await f.attempt.storage.read())!, /Private instructions|TOKEN|Details/);
  await assert.rejects(createConfiguredAgent(f.scope(), fields, f.attempt, yes), AgentWriteUncertain);
  f.real.offline = false; f.real.beforeSending = false;
  await assert.rejects(recoverAgentCreation(f.scope(), f.attempt, yes), AgentWriteUncertain);
  await dismissAgentCreation(f.scope(), f.attempt, yes);
  assert.equal(await readAgentCreation(f.attempt), false);
  f.real.loseNextWrite = true;
  const saved = await createConfiguredAgent(f.scope(), fields, f.attempt, yes);
  assert.equal(saved.id, 'a');
  assert.equal(await readAgentCreation(f.attempt), false);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].permission_mode, 'private');
  assert.ok(!('custom_env' in f.writes[0]));
});

test('an unbound agent can update ordinary properties without assigning a new runtime', async () => {
  const f = fixture(); f.raw.runtime_id = '';
  const before = await readAgentSettings(f.scope(), 'a');
  assert.equal((await saveAgentSettings(f.scope(), before, {name: 'Renamed'}, yes)).name, 'Renamed');
  assert.deepEqual(f.writes, [{name: 'Renamed'}]);
});

test('a rejected duplicate name releases the creation attempt, and Qoder requires its provider binding', async () => {
  const f = fixture();
  f.real.present = false;
  f.real.nameReserved = true;
  await assert.rejects(createConfiguredAgent(f.scope(), fields, f.attempt, yes), { kind: 'conflict' });
  assert.equal(await readAgentCreation(f.attempt), false);
  assert.equal(f.routes.filter(route => route === 'POST /api/agents').length, 1);
  f.real.provider = 'qoder_cloud';
  await assert.rejects(createConfiguredAgent(f.scope(), fields, f.attempt, yes), { kind: 'request' });
  assert.equal(await readAgentCreation(f.attempt), false);
  assert.equal(f.routes.filter(route => route === 'POST /api/agents').length, 1);
});

test('an administrator can bind only private devices that also allow the agent owner', async () => {
  const f = fixture();
  f.raw.owner_id = 'agent-owner';
  f.real.user = 'admin';
  f.real.role = 'admin';
  const base = await readAgentSettings(f.scope(), 'a');
  assert.deepEqual((await listAgentRuntimes(f.scope(), base.ownerId)).map(item => item.id), ['r', 'admin-shared']);
  await assert.rejects(saveAgentSettings(f.scope(), base, { runtimeId: 'admin-private' }, yes), { kind: 'forbidden' });
  assert.equal(f.writes.length, 0);
  assert.equal((await saveAgentSettings(f.scope(), base, { runtimeId: 'admin-shared' }, yes)).runtimeId, 'admin-shared');
});
