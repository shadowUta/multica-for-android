import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { AuthError } from '../src/auth.ts';
import { listProjects } from '../src/projects.ts';
import {
  confirmProjectCreation, createManagedProject, dismissProjectCreation, emptyProjectFields, listProjectCreationCandidates,
  ProjectFeatureUnavailable, ProjectWriteUncertain, readProjectCreation, readProjectOptions, readProjectSettings,
  recoverProjectCreation, setProjectArchived, updateManagedProject, type ProjectCreationAttempt,
} from '../src/projectManagement.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const yes = () => true;
const workspace = { id: 'w', slug: 'demo', name: 'Demo' };
const fields = { ...emptyProjectFields, title: 'Design', description: 'Notes', dueDate: '2028-02-29' };
function fixture() {
  const raw: Record<string, unknown> = {
    id: 'p', workspace_id: 'w', creator_type: 'member', creator_id: 'alice', title: 'Design', description: 'Notes',
    status: 'planned', priority: 'none', start_date: null, due_date: '2028-02-29', visibility: 'workspace',
    lead_id: null, lead_type: null, archived_at: null, updated_at: 't1',
  };
  const projects = new Map<string, Record<string, unknown>>([['p', raw]]);
  const state = { user: 'alice', role: 'member', manager: 'alice', privateFeature: 'available',
    loseCreate: false, loseEdit: false, deny: false, offlineDetail: false, switchOnCreate: false };
  const calls: string[] = [];
  const writes: { path: string; method: string; body?: object }[] = [];
  let saved: string | null = null;
  const attempt: ProjectCreationAttempt = { key: 'server.w.alice', storage: {
    read: async () => saved, write: async value => { saved = value; },
  }, digest: async value => createHash('sha256').update(value).digest('hex') };
  const connection = { request: async (path: string, method = 'GET', slug?: string, body?: object) => {
    assert.equal(slug, workspace.slug);
    calls.push(method + ' ' + path);
    if (path === '/api/workspaces/w/members') return ['alice', 'bob'].map(user_id => ({
      workspace_id: 'w', name: user_id.toUpperCase(), user_id, role: state.user === user_id ? state.role : 'member',
    }));
    if (path === '/api/workspaces/w/features') return { features: { private_projects: { state: state.privateFeature } } };
    if (path === '/api/agents') return [{ id: 'agent', workspace_id: 'w', name: 'Active' },
      { id: 'old', workspace_id: 'w', name: 'Old', archived_at: 't1' }];
    if (path.startsWith('/api/projects?')) {
      const params = new URLSearchParams(path.split('?')[1]);
      const all = [...projects.values()].filter(row =>
        (params.has('include_archived') || !!row.archived_at === (params.get('archived') === 'only')) &&
        String(row.title).toLowerCase().includes((params.get('q') || '').toLowerCase()));
      const offset = Number(params.get('offset') || 0), limit = Number(params.get('limit')) || all.length;
      return { projects: all.slice(offset, offset + limit), total: all.length, has_more: offset + limit < all.length };
    }
    const [, , , id, action] = path.split('/');
    if (method === 'GET') {
      const project = projects.get(id);
      if (!project) throw new AuthError('missing');
      if (state.offlineDetail) throw new AuthError('network');
      if (action === 'members') return { members: ['alice', 'bob'].map(user_id => ({ project_id: id, user_id })), manager_id: state.manager, total: 2 };
      return { ...project };
    }
    writes.push({ path, method, body });
    if (state.deny) throw new AuthError('forbidden');
    if (!id && method === 'POST') {
      assert.ok(saved && JSON.parse(saved).title);
      const id = 'new' + projects.size;
      const project = { ...raw, ...body, id, creator_id: state.user };
      projects.set(id, project);
      if (state.switchOnCreate) throw new AuthError('signedOut');
      if (state.loseCreate) throw new AuthError('network');
      return { ...project };
    }
    const project = projects.get(id)!;
    if (method === 'PUT' && !action) Object.assign(project, body);
    else if (method === 'POST' && action === 'archive') project.archived_at = 'archive-time';
    else if (method === 'POST' && action === 'restore') project.archived_at = null;
    else throw new Error('Unexpected operation: ' + method + ' ' + path);
    if (state.loseEdit) throw new AuthError('network');
    return { ...project };
  } } as WorkspaceConnection;
  return { scope: () => ({ workspace, connection, userId: state.user }), state, raw, projects, writes, calls, attempt };
}

test('keeps the active listing URL, encodes search and pages archived projects separately', async () => {
  const f = fixture();
  const c = f.scope().connection;
  f.projects.set('old', { ...f.raw, id: 'old', title: 'R&D / review', archived_at: 't0', issue_count: 3, progress: {percent: 66} });
  assert.deepEqual((await listProjects(c, workspace, 0)).projects.map(p => p.id), ['p']);
  assert.equal(f.calls[0], 'GET /api/projects?limit=30&offset=0');
  const found = await listProjects(c, workspace, 0, { query: ' R&D / ', archived: true });
  assert.equal(f.calls.at(-1), 'GET /api/projects?limit=30&offset=0&q=R%26D%20%2F&archived=only');
  assert.equal(found.projects[0].issueCount, 3);
  assert.equal(found.projects[0].progressPercent, 66);
  assert.equal(found.projects[0].archivedAt, 't0');
});

test('allows member edits, sends only changed fields and checks same-second changes and scopes', async () => {
  const f = fixture();
  assert.deepEqual((await readProjectOptions(f.scope())).agents, [{id:'agent',name:'Active'}]);
  const base = await readProjectSettings(f.scope(), 'p');
  f.raw.description = 'Another device';
  await assert.rejects(updateManagedProject(f.scope(), base, { priority: 'high' }, yes), {kind: 'conflict'});
  const current = await readProjectSettings(f.scope(), 'p');
  await assert.rejects(updateManagedProject(f.scope(), current, { dueDate: '2027-02-29' }, yes), {kind: 'request'});
  await assert.rejects(updateManagedProject(f.scope(), current, { priority: 'high' }, () => false), {kind: 'sessionChange'});
  await assert.rejects(updateManagedProject(f.scope(), current, { leadId: 'alien', leadType: 'member' }, yes), {kind: 'request'});
  f.state.loseEdit = true;
  const saved = await updateManagedProject(f.scope(), current, { leadType: 'member', leadId: 'bob', dueDate: '' }, yes);
  assert.equal(saved.leadId, 'bob');
  assert.equal(saved.description, 'Another device');
  assert.deepEqual(f.writes, [{ path: '/api/projects/p', method: 'PUT', body: { due_date: null, lead_type: 'member', lead_id: 'bob' } }]);
  f.raw.workspace_id = 'another';
  await assert.rejects(readProjectSettings(f.scope(), 'p'), {kind:'protocol'});
});

test('checks real access manager before sharing a project or changing its private lead', async () => {
  const f = fixture();
  f.raw.visibility = 'private'; f.state.manager = 'bob';
  const base = await readProjectSettings(f.scope(), 'p');
  assert.equal(base.canEdit, true); assert.equal(base.canManageAccess, false);
  await assert.rejects(updateManagedProject(f.scope(), base, {visibility:'workspace'}, yes), {kind:'forbidden'});
  await assert.rejects(updateManagedProject(f.scope(), base, {leadType:'member',leadId:'bob'}, yes), {kind:'forbidden'});
  f.state.manager = 'alice';
  const own = await readProjectSettings(f.scope(), 'p');
  assert.equal(own.canManageAccess, true);
  const shared = await updateManagedProject(f.scope(), own, {visibility:'workspace'}, yes);
  assert.equal(shared.canManageAccess, false);
  f.state.role = 'guest';
  const guest = await readProjectSettings(f.scope(), 'p');
  assert.equal(guest.canEdit, false);
  await assert.rejects(setProjectArchived(f.scope(), guest, true, yes), {kind:'forbidden'});
  assert.deepEqual(f.writes.map(w => w.body), [{ visibility: 'workspace' }]);
});

test('archives and restores the same ID using dedicated routes, including readback after lost responses', async () => {
  const f = fixture();
  f.raw.issue_count = 7; f.state.loseEdit = true;
  const base = await readProjectSettings(f.scope(), 'p');
  const closed = await setProjectArchived(f.scope(), base, true, yes);
  assert.ok(closed.archivedAt);
  assert.equal((await listProjects(f.scope().connection, workspace, 0)).total, 0);
  await assert.rejects(updateManagedProject(f.scope(), closed, {title:'changed'}, yes), {kind:'conflict'});
  const restored = await setProjectArchived(f.scope(), closed, false, yes);
  assert.equal(restored.id, base.id);
  assert.equal(restored.archivedAt, '');
  assert.equal(f.raw.issue_count, 7);
  assert.deepEqual(f.writes.map(w => w.method + ' ' + w.path), ['POST /api/projects/p/archive','POST /api/projects/p/restore']);
});

test('requires private capability, validates fields and retains an authenticated creation ID for offline verification', async () => {
  const f = fixture();
  const draft = {...fields,visibility:'private',leadType:'agent',leadId:'agent'};
  f.state.privateFeature = 'locked';
  await assert.rejects(createManagedProject(f.scope(), draft, f.attempt, yes), ProjectFeatureUnavailable);
  f.state.privateFeature = 'available';
  await assert.rejects(createManagedProject(f.scope(), {...draft,status:'unknown'}, f.attempt, yes), {kind:'request'});
  assert.equal(await readProjectCreation(f.attempt),false);
  f.state.offlineDetail = true;
  await assert.rejects(createManagedProject(f.scope(), draft, f.attempt, yes), ProjectWriteUncertain);
  assert.doesNotMatch((await f.attempt.storage.read())!, /Notes/);
  f.state.offlineDetail = false;
  const confirmed = await recoverProjectCreation(f.scope(), f.attempt, yes);
  assert.equal(confirmed?.id,'new1');
  assert.equal(confirmed?.visibility,'private');
  assert.equal(await readProjectCreation(f.attempt),false);
  assert.equal(f.writes.length,1);
});

test('does not auto-confirm a concurrent same-title project or send a second POST after a lost response', async () => {
  const f = fixture(); f.state.loseCreate = true;
  await assert.rejects(createManagedProject(f.scope(), fields, f.attempt, yes), ProjectWriteUncertain);
  f.projects.set('other', {...f.projects.get('new1'), id:'other'});
  f.projects.set('someone-else', {...f.projects.get('new1'), id:'someone-else',creator_id:'bob'});
  await assert.rejects(createManagedProject(f.scope(), fields, f.attempt, yes), ProjectWriteUncertain);
  await assert.rejects(recoverProjectCreation(f.scope(), f.attempt, yes), ProjectWriteUncertain);
  assert.deepEqual((await listProjectCreationCandidates(f.scope(), f.attempt, yes)).map(p=>p.id), ['new1','other']);
  for (const id of ['p','someone-else']) await assert.rejects(confirmProjectCreation(f.scope(), f.attempt, id, yes),ProjectWriteUncertain);
  f.state.user = 'bob';
  await assert.rejects(listProjectCreationCandidates(f.scope(),f.attempt,yes), {kind:'storage'});
  f.state.user = 'alice';
  assert.equal((await confirmProjectCreation(f.scope(),f.attempt,'new1',yes)).id,'new1');
  assert.equal(f.writes.length,1);
});

test('releases an explicit refusal and preserves a receipt when session verification fails after dispatch', async () => {
  const f = fixture(); f.state.deny = true;
  await assert.rejects(createManagedProject(f.scope(), fields, f.attempt, yes), {kind:'forbidden'});
  assert.equal(await readProjectCreation(f.attempt),false);
  f.state.deny = false; f.state.switchOnCreate = true;
  await assert.rejects(createManagedProject(f.scope(), fields, f.attempt, yes), ProjectWriteUncertain);
  assert.equal(await readProjectCreation(f.attempt),true);
  await dismissProjectCreation(f.scope(),f.attempt,yes);
  assert.equal(await readProjectCreation(f.attempt),false);
  assert.equal(f.projects.size,2);
});
