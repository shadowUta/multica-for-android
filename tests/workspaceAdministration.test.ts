import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalog, codeConnections, detail, githubInstallUrl, manages, memberRole, members, squadRoster, validatedSkillBody,
  vcsSecret, type AdminScope } from '../src/administrationApi.ts';

function scope(responses: Record<string, unknown>) {
  const paths: string[] = [];
  const s: AdminScope = { workspace: { id: 'space', slug: 'team', name: 'Team' }, userId: 'user',
    connection: { request: async (route, method, slug) => {
      assert.equal(method, 'GET'); assert.equal(slug, 'team'); paths.push(route);
      if (!(route in responses)) throw Error(route);
      return responses[route];
    }, authenticateSocket() {}, downloadAttachment: async () => new Uint8Array(), downloadAttachmentFile: async () => { throw Error(); } } };
  return { s, paths };
}
const skill = { id: 'review', workspace_id: 'space', name: 'Review', created_by: 'user', description: 'Plan',
  content: '# Run a review', revision: 7 };
test('workspace and ownership bind all catalog mutations, skill edits retain the editable revision', async () => {
  const values: Record<string, unknown> = { '/api/skills': [skill], '/api/skills/review': skill };
  const { s } = scope(values);
  assert.equal((await catalog(s,'skills'))[0].name,'Review');
  const item = await detail(s,'skills','review');
  assert.deepEqual(validatedSkillBody(item, ' Review ', '', '# Updated'), { name:'Review', description:'',content:'# Updated',base_revision:7 });
  assert.equal(manages('member', item.creator, 'user'),true);
  assert.equal(manages('member', item.creator, 'other'),false);
  assert.equal(manages('admin', item.creator, 'other'),true);
  assert.equal(manages('guest', item.creator, 'user'),false);
  for (const wrong of [{ ...skill, id:'another' }, { ...skill, workspace_id:'other' }, { ...skill, revision:0 }, { ...skill, content:undefined }]) {
    values['/api/skills/review'] = wrong;
    await assert.rejects(detail(s,'skills','review'), {kind:'protocol'});
  }
});
test('membership and squad roster verify the original target and preserve member-versus-agent identity', async () => {
  const values = { '/api/workspaces/space/members': [{ id:'mid', workspace_id:'space', user_id:'user', role:'admin' }],
    '/api/squads/team/members': [{ squad_id:'team',member_type:'agent',member_id:'leader',role:'Lead' }] };
  const { s } = scope(values);
  const list = await members(s);
  assert.equal(memberRole(list,'user'),'admin');
  assert.throws(() => memberRole([...list,...list],'user'), {kind:'forbidden'});
  assert.throws(() => memberRole(list,'other'), {kind:'forbidden'});
  assert.deepEqual(await squadRoster(s,'team'),[{type:'agent',member:'leader',role:'Lead'}]);
  values['/api/squads/team/members'][0].squad_id='other';
  await assert.rejects(squadRoster(s,'team'), {kind:'protocol'});
});
test('code integration management accepts exact install links and workspace-bound webhook setup only', async () => {
  const route='/api/workspaces/space';
  const response={ configured:true,url:'https://github.com/apps/review/installations/new?state=opaque' };
  const values: Record<string, unknown> = { [route+'/github/connect']:response, [route+'/vcs/connections']:{
    available:false,configured:false,can_manage:false,connections:[] } };
  const { s }=scope(values);
  assert.equal(await githubInstallUrl(s),response.url);
  for (const u of ['https://github.com.evil.test/apps/x/installations/new?state=x','https://a@github.com/apps/x/installations/new?state=x',
      'https://github.com/repos/x?state=y','https://github.com/apps/x/installations/new']) {
    values[route+'/github/connect']={configured:true,url:u};
    await assert.rejects(githubInstallUrl(s),{kind:'protocol'});
  }
  assert.deepEqual(await codeConnections(s,'vcs'),{available:false,configured:false,manage:false,repositories:false,entries:[]});
  const setup={id:'vcs',workspace_id:'space',webhook_path:'/api/webhooks/vcs/vcs',webhook_secret:'fixture-value'};
  assert.deepEqual(vcsSecret(s,setup,'vcs'),{secret:'fixture-value',endpoint:setup.webhook_path});
  assert.throws(()=>vcsSecret(s,setup,'other'),{kind:'protocol'});
});
