import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError } from '../src/auth.ts';
import type { AdminScope } from '../src/administrationApi.ts';
import { changeProjectPerson, readProjectPeople } from '../src/projectPeopleApi.ts';

function setup() {
  const workspace = { id: 'space', name: 'Workspace', slug: 'team' };
  const project = { id: 'project', workspace_id: workspace.id, title: 'Planning', visibility: 'private',
    archived_at: '', lead_type: 'member', lead_id: 'alice' };
  const roster = new Set(['alice']);
  const state = { role: 'member', manager: 'alice', lostResponse: false, writes: 0 };
  const scope: AdminScope = { workspace, userId: 'alice', connection: {
    async request(path, method, slug, body) {
      assert.equal(slug, 'team');
      if (method === 'GET') {
        if (path === '/api/projects/project') return project;
        if (path === '/api/projects/project/members') return { manager_id: state.manager, total: roster.size,
          members: [...roster].map(id => ({ project_id: project.id, user_id: id, name: id })) };
        if (path === '/api/workspaces/space/members') return ['alice', 'bob'].map(id =>
          ({ id: id + '-membership', workspace_id: workspace.id, user_id: id, name: id, role: id === 'alice' ? state.role : 'member' }));
      } else {
        state.writes++;
        if (method === 'POST' && path === '/api/projects/project/members') {
          assert.deepEqual(body, { user_ids: ['bob'] });
          roster.add('bob');
        } else if (method === 'DELETE' && path === '/api/projects/project/members/bob') roster.delete('bob');
        else throw Error('Unexpected project membership mutation');
        if (state.lostResponse) throw new AuthError('network');
        return null;
      }
      throw Error(path);
    }, authenticateSocket() {}, downloadAttachment: async () => new Uint8Array(), downloadAttachmentFile: async () => { throw Error(); },
  } };
  return { scope, state, project, roster };
}

test('project access manager adds and removes a workspace member, reconciling a lost response without duplicate writes', async () => {
  const { scope, state, roster } = setup();
  state.lostResponse = true;
  for (const adding of [true, true, false, false]) {
    await changeProjectPerson(scope, 'project', 'bob', adding, () => true);
    assert.equal(roster.has('bob'), adding);
  }
  assert.equal(state.writes, 2);
});

test('membership edits recheck identity, project access, archive status and the selected user', async () => {
  const { scope, state, project, roster } = setup();
  await assert.rejects(changeProjectPerson(scope, 'project', 'alice', false, () => true), { kind: 'conflict' });
  await assert.rejects(changeProjectPerson(scope, 'project', 'outside', true, () => true), { kind: 'missing' });
  await changeProjectPerson(scope, 'project', 'bob', true, () => false);
  state.manager = 'bob';
  const read = await readProjectPeople(scope, 'project');
  assert.equal(read.editable, false);
  assert.equal(read.directory.length, 0);
  await assert.rejects(changeProjectPerson(scope, 'project', 'bob', true, () => true), { kind: 'forbidden' });
  state.role = 'admin';
  project.archived_at = '2026-12-01';
  await assert.rejects(changeProjectPerson(scope, 'project', 'bob', true, () => true), { kind: 'forbidden' });
  project.archived_at = '';
  roster.delete('alice');
  await assert.rejects(readProjectPeople(scope, 'project'), { kind: 'forbidden' });
  assert.equal(state.writes, 0);
});
