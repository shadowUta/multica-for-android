import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersonalToken, personalTokens, revokePersonalToken } from '../src/personalTokens.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const raw = { id: 'pat-a', name: '笔记本', token_prefix: 'mul_aaaaaaaa', created_at: '2026-12-02T00:00:00Z',
  expires_at: null, last_used_at: null };
const secret = 'mul_' + 'a'.repeat(40);
function fixture(request: WorkspaceConnection['request']): WorkspaceConnection {
  return { request, authenticateSocket() {}, async downloadAttachment(){ return new Uint8Array(); },
    async downloadAttachmentFile(){ throw Error('Unexpected transfer'); } };
}

test('personal tokens live at account scope and the list never exposes a returned secret', async () => {
  const connection = fixture(async (path, method, slug) => {
    assert.equal(path,'/api/tokens'); assert.equal(method,undefined); assert.equal(slug,undefined);
    return [{ ...raw, token:secret }];
  });
  const list = await personalTokens(connection);
  assert.equal(list[0].expires,null);
  assert.equal(JSON.stringify(list).includes(secret),false);
  await assert.rejects(personalTokens(fixture(async () => [raw,raw])),{kind:'protocol'});
});

test('create accepts the desktop expiry choices and checks the issued value against its metadata', async () => {
  for (const expiry of [30,90,365,0] as const) {
    const c = fixture(async (path, method, slug, body) => {
      assert.deepEqual([path,method,slug],['/api/tokens','POST',undefined]);
      assert.deepEqual(body,expiry ? {name:raw.name,expires_in_days:expiry} : {name:raw.name});
      return { ...raw, token:secret };
    });
    assert.equal((await createPersonalToken(c,' '+raw.name+' ',expiry)).secret,secret);
  }
  const bad = fixture(async () => ({...raw,token_prefix:'mul_bbbbbbbb',token:secret}));
  await assert.rejects(createPersonalToken(bad,raw.name,30),{kind:'protocol'});
  await assert.rejects(createPersonalToken(bad,' ',90),{kind:'request'});
});

test('revocation encodes only a validated token id in the account route', async () => {
  let calls=0;
  const c=fixture(async (path,method,slug,body)=>{
    assert.deepEqual([path,method,slug,body],['/api/tokens/pat-a','DELETE',undefined,undefined]); calls++; return null;
  });
  await revokePersonalToken(c,raw.id);
  await assert.rejects(revokePersonalToken(c,'x/other'),{kind:'protocol'});
  assert.equal(calls,1);
});
