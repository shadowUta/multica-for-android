import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachmentSizeLimit, httpsOrigin, makeApi, type AttachmentFileTransport, type StagedAttachment, type Transport } from '../src/auth.ts';
import { PreviewSession, type SessionStorage } from '../src/session.ts';

const first = 'https://first.example.test';
const second = 'https://second.example.test:8443';
const email = 'tester@example.test';
const user = { id: 'user-1', name: 'Preview User', email };

function fixture(initial: string | null = null, fileTransport?: AttachmentFileTransport) {
  const calls: { url: string; init: Parameters<Transport>[1] }[] = [];
  const responses: Array<Response | Error | Promise<Response>> = [];
  let persisted = initial;
  let writable = true;
  const storage: SessionStorage = {
    async read() { return persisted; },
    async write(value) {
      if (!writable) throw new Error('storage unavailable');
      persisted = value;
    },
  };
  const api = makeApi(async (url, init) => {
    calls.push({ url, init });
    const response = responses.shift();
    assert.ok(response, 'Unexpected request');
    if (response instanceof Error) throw response;
    return response;
  }, '0.1.0', fileTransport);
  const launch = () => new PreviewSession(api, storage);
  const stored = () => JSON.parse(persisted ?? 'null');
  return {
    calls, responses, launch, stored,
    setWritable: (value: boolean) => { writable = value; },
  };
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status });
}

test('normalizes HTTPS origins and rejects addresses that could change scope', () => {
  assert.equal(httpsOrigin(' HTTPS://FIRST.example.test:443/ '), first);
  assert.equal(httpsOrigin(second), second);
  for (const input of [
    'http://first.example.test', 'https://user:pass@first.example.test',
    'https://first.example.test/auth', 'https://first.example.test#',
    'https://first.example.test?', 'https://first.example.test\\second.example.test',
    'https:///first.example.test', 'https://first.example.test:99999',
    'https://exa%6dple.test', 'https://first.example.test/../',
  ]) assert.throws(() => httpsOrigin(input), { message: 'address' });
});

test('attachment downloads send credentials only to the service and reject unsafe or chained redirects', async () => {
  const mock = fixture(JSON.stringify({ origin: first, token: 'token-a', userId: user.id }));
  const session = mock.launch();
  mock.responses.push(json(user));
  await session.restore();
  const connection = session.workspaceConnection();
  const download = (size = 4) => connection.downloadAttachment('fixture', 'attachment-1', size);
  const url = first + '/api/attachments/attachment-1/download';
  const signed = second + '/object?signature=opaque';
  mock.responses.push(Response.redirect(signed), new Response('file'));
  assert.equal(new TextDecoder().decode(await download()), 'file');
  const [initial, storage] = mock.calls.slice(-2);
  assert.equal(initial.url, url);
  assert.equal(initial.init.headers.Authorization, 'Bearer token-a');
  assert.equal(initial.init.headers['X-Workspace-Slug'], 'fixture');
  assert.equal(storage.url, signed);
  assert.deepEqual(storage.init.headers, {});
  for (const { init } of [initial, storage]) {
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'manual');
  }
  mock.responses.push(Response.redirect('http://bad.example.test/'));
  await assert.rejects(download(), { message: 'redirect' });
  assert.equal(mock.calls.at(-1)?.url, url);
  mock.responses.push(Response.redirect(signed), Response.redirect(first + '/another'));
  await assert.rejects(download(), { message: 'redirect' });
  assert.equal(mock.calls.at(-1)?.url, signed);
  mock.responses.push(Response.redirect(signed), new Response(null, { status: 401 }));
  await assert.rejects(download(), { message: 'forbidden' });
  assert.equal(session.snapshot().phase, 'account');
  mock.responses.push(new Response('seven!!'));
  await assert.rejects(download(), { message: 'protocol' });
  mock.responses.push(new Response('two'));
  await assert.rejects(download(), { message: 'protocol' });
  const count = mock.calls.length;
  await assert.rejects(download(attachmentSizeLimit + 1), { message: 'protocol' });
  assert.equal(mock.calls.length, count);
  mock.responses.push(new Response(null, { status: 401 }));
  await assert.rejects(download(), { message: 'signedOut' });
  assert.equal(session.snapshot().phase, 'login');
});

test('file downloads honor the 100 MiB limit and discard staging if the session changes', async () => {
  const calls: Parameters<AttachmentFileTransport>[] = [];
  const writes: Array<[string, number]> = [];
  let finish: ((file: StagedAttachment) => void) | undefined;
  let discarded = 0;
  const transport: AttachmentFileTransport = async (url, init) => {
    calls.push([url, init]);
    const signed = url.startsWith(second);
    return {
      status: signed ? 200 : 302,
      headers: { get: () => signed ? null : second + '/signed' },
      save(name, size) {
        writes.push([name, size]);
        return new Promise((resolve) => { finish = resolve; });
      },
      close() {},
    };
  };
  const mock = fixture(JSON.stringify({ origin: first, token: 'token-a', userId: user.id }), transport);
  const session = mock.launch();
  mock.responses.push(json(user));
  await session.restore();
  const connection = session.workspaceConnection();
  const download = (size: number) => connection.downloadAttachmentFile('fixture', 'att', 'large.png', size);
  await assert.rejects(download(attachmentSizeLimit + 1), { message: 'protocol' });
  assert.equal(calls.length, 0);
  const pending = download(attachmentSizeLimit);
  const rejected = assert.rejects(pending, { message: 'signedOut' });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(writes, [['large.png', attachmentSizeLimit]]);
  assert.equal(calls[0][1].headers.Authorization, 'Bearer token-a');
  assert.deepEqual(calls[1][1].headers, {});
  await session.logout();
  assert.ok(finish);
  finish({ open() { assert.fail('A stale receipt was opened'); }, discard() { discarded += 1; } });
  await rejected;
  assert.equal(discarded, 1);
});

test('uses the OTP contract, blocks invalid codes, restores and logs out', async () => {
  const mock = fixture();
  const session = mock.launch();
  await session.restore();
  assert.equal(session.snapshot().phase, 'setup');
  await session.changeOrigin(first);

  mock.responses.push(json({ message: 'sent' }), json({ error: 'invalid' }, 400), json({ token: 'token-a', user }), json(user));
  assert.equal(await session.sendCode(email), true);
  assert.equal(await session.verifyCode(email, '123000'), false);
  assert.equal(session.snapshot().notice, 'invalidCode');
  assert.deepEqual(mock.stored(), { origin: first });
  assert.equal(await session.verifyCode(email, '001234'), true);
  assert.deepEqual(session.snapshot().user, user);
  assert.deepEqual(mock.stored(), { origin: first, token: 'token-a', userId: user.id });

  assert.deepEqual(mock.calls.map(({ url, init }) => [url, init.method, init.body]), [
    [first + '/auth/send-code', 'POST', JSON.stringify({ email })],
    [first + '/auth/verify-code', 'POST', JSON.stringify({ email, code: '123000' })],
    [first + '/auth/verify-code', 'POST', JSON.stringify({ email, code: '001234' })],
    [first + '/api/me', 'GET', undefined],
  ]);
  assert.equal(mock.calls[2].init.headers.Authorization, undefined);
  assert.equal(mock.calls[3].init.headers.Authorization, 'Bearer token-a');
  assert.equal(mock.calls[3].init.headers['X-Client-OS'], 'android');

  const relaunched = mock.launch();
  mock.responses.push(json(user));
  await relaunched.restore();
  assert.equal(relaunched.snapshot().phase, 'account');
  assert.equal(await relaunched.logout(), true);

  const afterLogout = mock.launch();
  await afterLogout.restore();
  assert.equal(afterLogout.snapshot().phase, 'login');
  assert.deepEqual(mock.stored(), { origin: first });
  assert.equal(mock.calls.length, 5);
});

test('retains a valid OTP session through an interrupted profile fetch', async () => {
  const mock = fixture(JSON.stringify({ origin: first }));
  const session = mock.launch();
  await session.restore();
  mock.responses.push(json({ token: 'token-a', user }), new Error('offline'), json(user));
  assert.equal(await session.verifyCode(email, '001234'), false);
  assert.equal(session.snapshot().phase, 'recovery');
  assert.equal(session.snapshot().notice, 'network');
  assert.deepEqual(mock.stored(), { origin: first, token: 'token-a', userId: user.id });
  await session.restore();
  assert.equal(session.snapshot().phase, 'account');
});

test('separates offline and 5xx recovery from 403 and expired credentials', async () => {
  const mock = fixture(JSON.stringify({ origin: first, token: 'token-a', userId: user.id }));
  const session = mock.launch();
  mock.responses.push(new Error('offline'), json({}, 503), json({}, 403), json({}, 401));

  for (const notice of ['network', 'server', 'forbidden']) {
    await session.restore();
    assert.equal(session.snapshot().phase, 'recovery');
    assert.equal(session.snapshot().notice, notice);
    assert.equal(session.snapshot().user, undefined);
    assert.equal(mock.stored().token, 'token-a');
  }
  await session.restore();
  assert.equal(session.snapshot().phase, 'login');
  assert.equal(session.snapshot().notice, 'signedOut');
  assert.deepEqual(mock.stored(), { origin: first });
});

test('rotates a session once, then clears it on a foreground 401', async () => {
  const mock = fixture(JSON.stringify({ origin: first, token: 'token-a', userId: user.id }));
  const session = mock.launch();
  mock.responses.push(json(user), json({ renewed: true, token: 'token-b', check_again_in_seconds: 300 }), json({}, 401));
  await session.restore();
  const pending = session.refresh();
  assert.equal(await session.refresh(), false);
  await pending;
  assert.equal(mock.calls[1].url, first + '/api/auth/refresh');
  assert.equal(mock.stored().token, 'token-b');
  assert.equal(await session.refresh(), false);

  await session.refresh(true);
  assert.equal(mock.calls[2].init.headers.Authorization, 'Bearer token-b');
  assert.deepEqual(mock.stored(), { origin: first });
  assert.equal(session.snapshot().notice, 'signedOut');
  assert.equal(session.snapshot().phase, 'login');
});

test('never sends an old session to a different service and refuses redirects', async () => {
  const mock = fixture(JSON.stringify({ origin: first, token: 'token-a', userId: user.id }));
  const session = mock.launch();
  mock.responses.push(json(user), new Response(null, { status: 307, headers: { location: first } }));
  await session.restore();
  await session.changeOrigin(second);
  assert.equal(session.snapshot().user, undefined);
  assert.equal(session.snapshot().phase, 'login');
  assert.deepEqual(mock.stored(), { origin: second });

  await session.sendCode(email);
  const { url, init } = mock.calls[1];
  assert.equal(url, second + '/auth/send-code');
  assert.equal(init.headers.Authorization, undefined);
  assert.equal(init.credentials, 'omit');
  assert.equal(init.redirect, 'manual');
  assert.equal(session.snapshot().notice, 'redirect');
});

test('keeps the original origin and token together when storage cannot commit a switch', async () => {
  const oldSession = { origin: first, token: 'token-a', userId: user.id };
  const mock = fixture(JSON.stringify(oldSession));
  const session = mock.launch();
  mock.responses.push(json(user));
  await session.restore();
  mock.setWritable(false);
  assert.equal(await session.changeOrigin(second), false);
  assert.equal(session.snapshot().origin, first);
  assert.equal(session.snapshot().phase, 'account');
  assert.equal(session.snapshot().notice, 'sessionChange');
  assert.deepEqual(mock.stored(), oldSession);
  assert.equal(await session.refresh(), false);
  assert.equal(session.snapshot().notice, 'sessionChange');

  const relaunched = mock.launch();
  mock.responses.push(json(user));
  assert.equal(await relaunched.restore(), true);
  assert.equal(relaunched.snapshot().origin, first);
  assert.equal(mock.calls[1].url, first + '/api/me');
  assert.equal(mock.calls[1].init.headers.Authorization, 'Bearer token-a');

  mock.setWritable(true);
  assert.equal(await relaunched.changeOrigin(second), true);
  assert.deepEqual(mock.stored(), { origin: second });
  const switched = mock.launch();
  assert.equal(await switched.restore(), true);
  assert.equal(switched.snapshot().phase, 'login');
  mock.responses.push(json({ message: 'sent' }));
  assert.equal(await switched.sendCode(email), true);
  assert.equal(mock.calls[2].url, second + '/auth/send-code');
  assert.equal(mock.calls[2].init.headers.Authorization, undefined);
});

test('reports a failed logout and only leaves the account after confirmed storage', async () => {
  const oldSession = { origin: first, token: 'token-a', userId: user.id };
  const mock = fixture(JSON.stringify(oldSession));
  const session = mock.launch();
  mock.responses.push(json(user));
  await session.restore();
  mock.setWritable(false);
  assert.equal(await session.logout(), false);
  assert.equal(session.snapshot().notice, 'sessionChange');
  assert.deepEqual(session.snapshot().user, user);
  assert.deepEqual(mock.stored(), oldSession);

  const relaunched = mock.launch();
  mock.responses.push(json(user));
  await relaunched.restore();
  assert.equal(relaunched.snapshot().phase, 'account');
  assert.equal(mock.calls[1].url, first + '/api/me');
  assert.equal(mock.calls[1].init.headers.Authorization, 'Bearer token-a');

  mock.setWritable(true);
  assert.equal(await relaunched.logout(), true);
  assert.deepEqual(mock.stored(), { origin: first });
  const signedOut = mock.launch();
  await signedOut.restore();
  assert.equal(signedOut.snapshot().phase, 'login');
  assert.equal(mock.calls.length, 2);
});

test('clears a credential when the profile belongs to a different account', async () => {
  const mock = fixture(JSON.stringify({ origin: first, token: 'token-a', userId: user.id }));
  const session = mock.launch();
  mock.responses.push(json({ ...user, id: 'different-account' }));
  await session.restore();
  assert.equal(session.snapshot().phase, 'login');
  assert.equal(session.snapshot().notice, 'protocol');
  assert.equal(session.snapshot().user, undefined);
  assert.deepEqual(mock.stored(), { origin: first });
});

test('requires a valid send response and reports resend throttling', async () => {
  const mock = fixture(JSON.stringify({ origin: first }));
  const session = mock.launch();
  await session.restore();
  mock.responses.push(new Response('<html>Proxy default page</html>'), json({}, 429));
  assert.equal(await session.sendCode(email), false);
  assert.equal(session.snapshot().notice, 'protocol');
  assert.equal(await session.sendCode(email), false);
  assert.equal(session.snapshot().notice, 'rateLimit');
});
