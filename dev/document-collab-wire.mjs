import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import { joinDocumentLive } from '../src/documentLive.ts';

const name = 'doc:95000000-0000-4000-8000-000000000001';

async function serve({ prefix, cert, key }) {
  const fromTools = createRequire(path.join(prefix, 'package.json'));
  const { Hocuspocus } = fromTools('@hocuspocus/server');
  const { WebSocketServer } = fromTools('ws');
  let token, tickets = 0, auth = 0;
  const hocuspocus = new Hocuspocus({
    quiet: true,
    onAuthenticate: async ({ documentName, token: envelope }) => {
      assert.equal(documentName, name);
      assert.equal(JSON.parse(envelope).ticket, token);
      ++auth;
    },
    onLoadDocument: async ({ document }) => { document.getMap('meta').set('epoch', 'fixture'); return document; },
  });
  const https = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
    assert.equal(req.url, '/api/docs/' + name.slice(4) + '/collab-ticket');
    assert.equal(req.method, 'POST');
    token = randomUUID(); ++tickets;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ enabled: true, document: name, token, expires_at: new Date(Date.now() + 300_000).toISOString() }));
  });
  const ws = new WebSocketServer({ server: https });
  let origin;
  ws.on('connection', (socket, req) => {
    assert.equal(req.url, '/collab');
    const client = hocuspocus.handleConnection(socket, new Request(origin + '/collab'));
    socket.on('message', data => client.handleMessage(new Uint8Array(data)));
    socket.on('close', (code, reason) => client.handleClose({ code, reason: reason.toString() }));
  });
  https.listen(0, '127.0.0.1');
  await once(https, 'listening');
  origin = 'https://127.0.0.1:' + https.address().port;
  parentPort.on('message', action => {
    if (action === 'edit') hocuspocus.documents.get(name).getMap('meta').set('remote-update', 'received');
    if (action === 'reset') for (const socket of ws.clients) socket.close(4409, 'document-reset');
    if (action === 'counts') parentPort.postMessage({ tickets, auth });
  });
  parentPort.postMessage(origin);
}

async function exercise(prefix, openssl) {
  assert.ok(prefix, 'Pass a tools directory containing @hocuspocus/server 4.9.0 and ws 8');
  const temp = mkdtempSync(path.join(tmpdir(), 'multica-collab-tls-'));
  const cert = path.join(temp, 'cert.pem'), key = path.join(temp, 'key.pem');
  const tls = spawnSync(openssl || 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', key, '-out', cert],
  { windowsHide: true, stdio: 'ignore' });
  assert.equal(tls.status, 0, 'OpenSSL could not generate the local test certificate');
  const fixture = createRequire(path.resolve(prefix, 'package.json'));
  const WebSocket = fixture('ws');
  const ca = readFileSync(cert);
  const server = new Worker(new URL(import.meta.url), { workerData: { prefix: path.resolve(prefix), cert, key } });
  let stop;
  try {
    const [origin] = await once(server, 'message');
    globalThis.WebSocket = class extends WebSocket {
      constructor(url) { assert.equal(url, origin.replace(/^https:/, 'wss:') + '/collab'); super(url, { ca }); }
    };
    const { request } = await import('node:https');
    const scope = { workspace: { id: 'fixture', slug: 'fixture', name: 'Fixture' }, connection: {
      request: (route, method) => new Promise((resolve, reject) => {
        const req = request(origin + route, { method, ca }, res => {
          let body = '';
          res.setEncoding('utf8'); res.on('data', text => { body += text; }); res.on('end', () => resolve(JSON.parse(body)));
        });
        req.on('error', reject); req.end();
      }),
    } };
    let joins = 0, changes = 0;
    stop = joinDocumentLive(scope, origin, name.slice(4), 'fixture-member', {
      status: state => { if (state === 'live') ++joins; }, peers: () => {}, updated: () => ++changes, denied: () => {},
    });
    async function until(predicate) {
      for (let i = 0; i < 150; i++) { if (predicate()) return; await sleep(70); }
      throw Error('Timed out waiting for collaboration events');
    }
    await until(() => joins === 1 && changes > 0);
    const before = changes;
    server.postMessage('edit'); await until(() => changes > before);
    server.postMessage('reset'); await until(() => joins === 2);
    const response = once(server, 'message'); server.postMessage('counts');
    const [counts] = await response;
    assert.deepEqual(counts, { tickets: 2, auth: 2 });
    console.log(JSON.stringify({ ...counts, verifiedRemoteUpdate: true, resetCode: 4409, socketPath: '/collab' }));
  } finally {
    stop?.(); await server.terminate(); unlinkSync(key); unlinkSync(cert);
  }
}

if (workerData) await serve(workerData);
else await exercise(process.argv[2], process.argv[3]);
