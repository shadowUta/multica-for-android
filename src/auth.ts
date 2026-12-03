import { allowsLocalIssueRequest, operationId } from './commentDeployment.ts';
import { allowsAttachmentUpload, type AttachmentTarget } from './attachmentPolicy.ts';

export type User = { id: string; name: string; email: string };
export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const chatMessagesPath = /^\/api\/chat\/sessions\/[a-f0-9-]+\/messages$/;
type Options = {
  method: Method;
  headers: Record<string, string>;
  credentials: 'omit';
  redirect: 'manual';
  signal: AbortSignal;
  body?: string;
};
type ReadHeaders = (headers: Pick<Headers, 'get'> | undefined) => void;
type Reply = {
  status: number; ok: boolean; text(): Promise<string>; headers?: Pick<Headers, 'get'>;
  body?: ReadableStream<Uint8Array> | null;
};
export type Transport = (url: string, init: Options) => Promise<Reply>;
export type StagedAttachment = {
  open(mime: string): void; discard(): void; localUri?: string; mediaHandle?: string;
  documentPage?(format: DocumentFormat, page: number): Promise<DocumentPage>;
  saveAs?(mime: string, verify: () => Promise<void>, signal?: AbortSignal): Promise<boolean>;
};
export type DocumentFormat = 'pdf' | 'docx' | 'xlsx' | 'pptx';
export type DocumentPage = { total: number; title: string; text: string; image?: string; ratio?: number };
export type PickedAttachment = { id: string; name: string; mime: string; size: number };
export type SkillConflictStrategy = 'fail' | 'overwrite' | 'rename' | 'skip';
export type AttachmentUploadTarget = { issueId: string } | { chatSessionId: string } | { memberRoomId: string } | {pluginWorkspaceId:string} | {skillConflict:SkillConflictStrategy};
export type AttachmentUploadTransport = (url: string, options: {
  headers: Record<string, string>; signal: AbortSignal; file: PickedAttachment; target: AttachmentUploadTarget;
}) => Promise<{ status: number; body: unknown }>;
type AttachmentReply = Pick<Reply, 'status' | 'headers'>;
type AttachmentRequest = Pick<Options, 'headers' | 'signal'>;
export type AttachmentFileTransport = (url: string, init: AttachmentRequest) => Promise<AttachmentReply & {
  save(name: string, size: number): Promise<StagedAttachment>;
  close(): void;
}>;
type Failure = 'address' | 'network' | 'redirect' | 'invalidCode' | 'signedOut' | 'browserSite' | 'browserExpired' | 'browserUnavailable' |
  'forbidden' | 'missing' | 'conflict' | 'rateLimit' | 'server' | 'protocol' | 'storage' | 'sessionChange' | 'request';

export class AuthError extends Error {
  readonly kind: Failure;
  readonly http?: { status: number; body: unknown };

  constructor(kind: Failure, http?: AuthError['http']) {
    super(kind);
    this.kind = kind;
    this.http = http;
  }
}

export class AttachmentSpaceError extends AuthError {
  readonly reason: 'disk' | 'cache';

  readonly canClearViewed: boolean;

  constructor(reason: AttachmentSpaceError['reason'], canClearViewed = reason === 'cache') {
    super('storage');
    this.reason = reason;
    this.canClearViewed = canClearViewed;
  }
}

export function httpsOrigin(input: string): string {
  const address = input.trim();
  // Accept an origin with an optional final slash. Disallow credentials, paths,
  // and URL-parser normalization of backslashes, escapes or invisible whitespace.
  if (!/^https:\/\/[^/?#@\\%\s\u0000-\u001f\u007f]+\/?$/i.test(address)) {
    throw new AuthError('address');
  }
  try {
    const url = new URL(address);
    if (url.protocol === 'https:' && url.hostname && url.origin !== 'null') {
      return url.origin;
    }
  } catch {
    // Report the same validation error for an invalid host or port.
  }
  throw new AuthError('address');
}

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AuthError('protocol');
  }
  return value as Record<string, unknown>;
}

function readUser(value: unknown): User {
  const { id, name, email } = object(value);
  if (typeof id !== 'string' || !id || typeof name !== 'string' ||
      typeof email !== 'string' || !email) {
    throw new AuthError('protocol');
  }
  return { id, name, email };
}

export function readToken(value: unknown): string {
  if (typeof value !== 'string' || !/^[\x21-\x7e]+$/.test(value)) {
    throw new AuthError('protocol');
  }
  return value;
}

export const attachmentSizeLimit = 100 * 1024 * 1024;
export const attachmentPreviewLimit = 256 * 1024;

function httpFailure(status: number): Failure {
  return status === 401 ? 'signedOut' : status === 403 ? 'forbidden' :
    status === 404 ? 'missing' : status === 409 ? 'conflict' :
    status === 429 ? 'rateLimit' : status >= 500 ? 'server' : 'request';
}

async function readAttachmentBytes(response: Reply, size: number) {
  const reader = response.body?.getReader();
  if (!reader && size) throw new AuthError('protocol');
  const bytes = new Uint8Array(size);
  let offset = 0;
  try {
    while (reader) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (offset + chunk.value.length > size) throw new AuthError('protocol');
      bytes.set(chunk.value, offset);
      offset += chunk.value.length;
    }
    if (offset !== size) throw new AuthError('protocol');
    return bytes;
  } catch (error) {
    void reader?.cancel().catch(() => {});
    throw error instanceof AuthError ? error : new AuthError('network');
  } finally {
    reader?.releaseLock();
  }
}

export function makeApi(transport: Transport, version: string, fileTransport?: AttachmentFileTransport,
  uploadTransport?: AttachmentUploadTransport) {
  function clientHeaders() {
    return {
      'X-Client-Platform': 'mobile',
      'X-Client-OS': 'android',
      'X-Client-Version': version,
      'X-Client-Capabilities': 'workspace-guests-v1',
    };
  }

  async function send(url: string, options: Omit<Options, 'credentials' | 'redirect'>) {
    try {
      return await transport(url, { ...options, credentials: 'omit', redirect: 'manual' });
    } catch {
      throw new AuthError('network');
    }
  }

  async function download<R extends AttachmentReply, T>(
    origin: string, token: string, slug: string, id: string, size: number, verifySession: () => void,
    signal: AbortSignal | undefined, transfer: {
      request: (url: string, init: AttachmentRequest) => Promise<R>;
      read: (reply: R) => Promise<T>;
      close?: (reply: R) => void;
      timeout: number;
    }, memberRoomId?: string,
  ): Promise<T> {
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || !/^[a-zA-Z0-9_-]+$/.test(slug) ||
        !Number.isSafeInteger(size) || size < 0 || size > attachmentSizeLimit) throw new AuthError('protocol');
    if (!token) throw new AuthError('protocol');
    if (memberRoomId !== undefined && (!operationId.test(memberRoomId) || !operationId.test(id))) {
      throw new AuthError('protocol');
    }
    const url = httpsOrigin(origin) + (memberRoomId === undefined ? '/api/attachments/' + id :
      '/api/member-chat/rooms/' + memberRoomId + '/files/' + id) + '/download';
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) throw new AuthError('sessionChange');
    signal?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, transfer.timeout);
    const check = () => {
      if (controller.signal.aborted) throw new AuthError('network');
      verifySession();
    };
    try {
      const initial = await transfer.request(url, {
        signal: controller.signal,
        headers: { ...clientHeaders(), Authorization: `Bearer ${token}`, 'X-Workspace-Slug': slug },
      });
      let target: URL;
      try {
        check();
        if (memberRoomId !== undefined && initial.status !== 200) {
          if (initial.status >= 300 && initial.status < 400) throw new AuthError('redirect');
          if (initial.status >= 200 && initial.status < 300) throw new AuthError('protocol');
          throw new AuthError(httpFailure(initial.status));
        }
        if (initial.status >= 200 && initial.status < 300) return await transfer.read(initial);
        if (![301, 302, 303, 307, 308].includes(initial.status)) throw new AuthError(httpFailure(initial.status));
        const location = initial.headers?.get('location');
        if (!location || /[\s\\]/.test(location)) throw new AuthError('redirect');
        try { target = new URL(location, url); } catch { throw new AuthError('redirect'); }
        if (target.protocol !== 'https:' || !target.hostname || target.username || target.password || target.hash) {
          throw new AuthError('redirect');
        }
      } finally {
        transfer.close?.(initial);
      }
      check();
      // The signed URL is the only authorization on the storage hop.
      const redirected = await transfer.request(target.href, { headers: {}, signal: controller.signal });
      try {
        check();
        if (redirected.status >= 300 && redirected.status < 400) throw new AuthError('redirect');
        if (redirected.status < 200 || redirected.status >= 300) {
          throw new AuthError(redirected.status === 401 ? 'forbidden' : httpFailure(redirected.status));
        }
        return await transfer.read(redirected);
      } finally {
        transfer.close?.(redirected);
      }
    } finally {
      controller.abort();
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
    }
  }

  async function request(
    origin: string,
    path: string,
    method: Method,
    options: { token?: string; slug?: string; body?: object; readHeaders?: ReadHeaders; idempotencyKey?: string } = {},
  ): Promise<unknown> {
    const url = httpsOrigin(origin) + path;
    const headers: Record<string, string> = {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      ...clientHeaders(),
    };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (options.token && options.slug && method==='POST' && /^\/api\/tasks\/[\w-]+\/cancel(?:\?|$)/.test(path)) {
      headers['X-Client-Capabilities'] += ',chat-draft-restore-v1';
    }
    if (options.slug) {
      if (!/^[a-zA-Z0-9_-]+$/.test(options.slug)) throw new AuthError('protocol');
      headers['X-Workspace-Slug'] = options.slug;
    }
    const localIssueRequest = path.startsWith('/v1/');
    const memberChat = path.startsWith('/api/member-chat/');
    if (memberChat && (!options.token || !options.slug)) throw new AuthError('forbidden');
    if (localIssueRequest && (!options.token || !options.slug || !allowsLocalIssueRequest(origin, path, method, options.body))) {
      throw new AuthError('forbidden');
    }
    const commentPost = method === 'POST' && /^\/api\/issues\/[A-Za-z0-9_-]+\/comments$/.test(path);
    const commentReceipt = method === 'GET' && /^\/api\/issues\/[A-Za-z0-9_-]+\/comments\/idempotent(?:\?parent_id=[A-Za-z0-9_-]+)?$/.test(path);
    const autopilot = method === 'POST' && path.match(/^\/api\/autopilots\/([^/]+)\/(?:trigger|deliveries\/([^/]+)\/replay)$/);
    const keyedAutopilot = !!autopilot && operationId.test(autopilot[1]) &&
      (autopilot[2] === undefined || operationId.test(autopilot[2]));
    const wecomScan = method === 'POST' && /^\/api\/workspaces\/[A-Za-z0-9_-]+\/wecom\/install\/begin\?agent_id=[A-Za-z0-9_-]+$/.test(path);
    const subscriptionWrite = method === 'POST' && /^\/api\/cloud-subscriptions\/(checkout-sessions|portal-sessions|plan-changes|seats\/purchases|autopilot-addon\/checkout-sessions)$/.test(path);
    if (commentPost || commentReceipt || autopilot || wecomScan || subscriptionWrite || options.idempotencyKey !== undefined) {
      if (!(commentPost || commentReceipt || keyedAutopilot || wecomScan || subscriptionWrite) || !options.token || !options.slug ||
          !options.idempotencyKey || !operationId.test(options.idempotencyKey)) throw new AuthError('forbidden');
      headers['Idempotency-Key'] = options.idempotencyKey;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await send(url, {
        method, headers, signal: controller.signal, body: options.body && JSON.stringify(options.body),
      });

      const chatSubmission = method === 'POST' && chatMessagesPath.test(path);
      if (response.status >= 300 && response.status < 400) throw new AuthError('redirect');
      if ((response.status === 400 || response.status === 401) && path === '/auth/verify-code') {
        throw new AuthError('invalidCode');
      }
      if (!response.ok) {
        const { status } = response;
        const kind = httpFailure(status);
        if (method === 'GET' && path === '/api/apps' && status === 403) {
          try {
            const raw = await response.text();
            const code = raw.length <= 8192 ? object(JSON.parse(raw)).code : undefined;
            if (code === 'apps_not_configured') throw new AuthError(kind, {status, body: {code}});
          } catch (error) { if (error instanceof AuthError && error.http) throw error; }
          throw new AuthError(kind);
        }
        const threadNotFound = method === 'GET' && status === 404 &&
          /^\/api\/issues\/[A-Za-z0-9_-]+\/comments\?thread=/.test(path);
        const taskCommand = method === 'POST' && /^\/api\/tasks\/[A-Za-z0-9_-]+\/(cancel|rerun)$/.test(path);
        const runtimePlan = status === 409 && (
          ((method === 'PATCH' || method === 'DELETE') && /^\/api\/runtimes\/[A-Za-z0-9_-]+$/.test(path)) ||
          (method === 'POST' && /^\/api\/runtimes\/[A-Za-z0-9_-]+\/(unbind-agents-and-delete|revoke-workspace-access)$/.test(path))
        );
        if (runtimePlan) {
          let plan: unknown;
          try {
            const value = object(JSON.parse(await response.text()));
            const ids = (v: unknown) => Array.isArray(v) ? v.map(item => {
              const agent = object(item);
              return {id:agent.id, name:agent.name};
            }) : undefined;
            plan = {code:value.code, active_agents:ids(value.active_agents), nonowner_agents:ids(value.nonowner_agents),
              active_task_ids:value.active_task_ids};
          } catch { /* An incomplete plan cannot authorize a dependent operation. */ }
          throw new AuthError(kind, {status,body:plan});
        }
        if ((method === 'PUT' || (method === 'POST' && path === '/api/issues') || taskCommand ||
             threadNotFound || commentReceipt || commentPost || keyedAutopilot || localIssueRequest || chatSubmission || memberChat) &&
            status >= 400 && status < 500) {
          let body: unknown;
          try {
            const text = await response.text();
            if (text.length <= 8_192) body = JSON.parse(text);
          } catch {
            // An unreadable body cannot establish whether this write was applied.
          }
          throw new AuthError(kind, { status, body });
        }
        throw new AuthError(kind);
      }
      if (chatSubmission && response.status !== 201) throw new AuthError('protocol');
      if (commentPost && response.status !== 201 &&
          !(response.status === 200 && response.headers?.get('Idempotent-Replayed') === 'true')) throw new AuthError('protocol');
      if (response.status === 204) {
        options.readHeaders?.(response.headers);
        return null;
      }
      let body: string;
      try {
        body = await response.text();
      } catch {
        throw new AuthError('network');
      }
      try {
        const data: unknown = JSON.parse(body);
        options.readHeaders?.(response.headers);
        return data;
      } catch {
        throw new AuthError('protocol');
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    async importSkillArchive(origin: string, token: string, workspace: {id: string; slug: string}, file: PickedAttachment,
      strategy: SkillConflictStrategy, signal: AbortSignal) {
      if (!uploadTransport || !token || !operationId.test(workspace.id) || !/^[A-Za-z0-9_-]+$/.test(workspace.slug) ||
          !/\.(skill|zip)$/i.test(file.name) || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > 16 * 1024 * 1024 ||
          !['fail','rename','overwrite','skip'].includes(strategy)) throw new AuthError('request');
      if (signal.aborted) throw new AuthError('sessionChange');
      const { status, body } = await uploadTransport(httpsOrigin(origin) + '/api/skills/import', {
        headers: { ...clientHeaders(), Authorization: 'Bearer ' + token, 'X-Workspace-Slug': workspace.slug },
        file, target: { skillConflict: strategy }, signal,
      });
      if (status >= 300 && status < 400) throw new AuthError('redirect');
      if (status !== 201 && status !== 200) throw new AuthError(httpFailure(status), {status, body});
      return body;
    },
    async uploadPluginBundle(origin:string,token:string,workspace:{id:string;slug:string},file:PickedAttachment,signal:AbortSignal) {
      if (!uploadTransport || !token || !operationId.test(workspace.id) || !/^[A-Za-z0-9_-]+$/.test(workspace.slug) ||
          !file.name.trim() || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > 2 * 1024 * 1024) throw new AuthError('request');
      if (signal.aborted) throw new AuthError('sessionChange');
      const {status,body} = await uploadTransport(httpsOrigin(origin) + '/api/workspaces/' + workspace.id + '/plugins/packages',{
        headers:{...clientHeaders(),Authorization:'Bearer '+token,'X-Workspace-Slug':workspace.slug},file,target:{pluginWorkspaceId:workspace.id},signal,
      });
      if (status >= 300 && status < 400) throw new AuthError('redirect');
      if (status !== 201) throw new AuthError(status >= 200 && status < 300 ? 'protocol' : httpFailure(status));
      return body;
    },
    async uploadMemberRoomFile(origin: string, token: string, slug: string, roomId: string, file: PickedAttachment,
      key: string, signal: AbortSignal) {
      if (!uploadTransport || !token || !operationId.test(roomId) || !operationId.test(key) ||
          !/^[a-zA-Z0-9_-]+$/.test(slug) || !file.name.trim() || !Number.isSafeInteger(file.size) ||
          file.size < 0 || file.size > attachmentSizeLimit) throw new AuthError('request');
      if (signal.aborted) throw new AuthError('sessionChange');
      const url = httpsOrigin(origin) + '/api/member-chat/rooms/' + roomId + '/files';
      const { status, body } = await uploadTransport(url, {
        headers: {
          ...clientHeaders(),
          Authorization: `Bearer ${token}`,
          'X-Workspace-Slug': slug,
          'Idempotency-Key': key,
        },
        file, target: { memberRoomId: roomId }, signal,
      });
      if (status >= 300 && status < 400) throw new AuthError('redirect');
      if (status !== 200 && status !== 201) throw new AuthError(status >= 200 && status < 300 ? 'protocol' : httpFailure(status));
      return body;
    },
    async uploadAttachment(origin: string, token: string, workspace: { id: string; slug: string }, userId: string,
      target: AttachmentTarget, file: PickedAttachment, signal: AbortSignal) {
      if (!uploadTransport || !allowsAttachmentUpload(workspace.id, target)) throw new AuthError('forbidden');
      if (!/^[a-zA-Z0-9_-]+$/.test(workspace.slug) || !file.name.trim() || !Number.isSafeInteger(file.size) ||
          file.size < 0 || file.size > attachmentSizeLimit) throw new AuthError('request');
      if (signal.aborted) throw new AuthError('sessionChange');
      const { status, body } = await uploadTransport(httpsOrigin(origin) + '/api/upload-file', {
        headers: { ...clientHeaders(), Authorization: `Bearer ${token}`, 'X-Workspace-Slug': workspace.slug },
        file, target: target.kind === 'issue' ? { issueId: target.id } : { chatSessionId: target.id }, signal,
      });
      if (status >= 300 && status < 400) throw new AuthError('redirect');
      if (status !== 200) throw new AuthError(httpFailure(status));
      const row = object(body);
      if (row.workspace_id !== workspace.id || row[target.kind === 'issue' ? 'issue_id' : 'chat_session_id'] !== target.id ||
          row[target.kind === 'issue' ? 'chat_session_id' : 'issue_id'] != null || row.comment_id != null ||
          row.chat_message_id != null || row.uploader_id !== userId || row.uploader_type !== 'member' ||
          typeof row.id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.id) ||
          row.filename !== file.name || row.size_bytes !== file.size || typeof row.content_type !== 'string' ||
          !row.content_type.trim()) throw new AuthError('protocol');
      return { id: row.id, name: file.name, mime: row.content_type, size: file.size };
    },
    workspaceRequest(
      origin: string, token: string, path: string, method: Method, slug?: string, body?: object, readHeaders?: ReadHeaders,
      idempotencyKey?: string,
    ) {
      return request(origin, path, method, { token, slug, body, readHeaders, idempotencyKey });
    },
    async downloadAttachment(
      origin: string, token: string, slug: string, id: string, size: number, verifySession: () => void, signal?: AbortSignal, memberRoomId?: string,
    ) {
      if (size > attachmentPreviewLimit) throw new AuthError('protocol');
      return download(origin, token, slug, id, size, verifySession, signal, {
        request: (url, init) => send(url, { ...init, method: 'GET' }),
        read: (reply) => readAttachmentBytes(reply, size),
        timeout: 30_000,
      }, memberRoomId);
    },
    downloadAttachmentFile(
      origin: string, token: string, slug: string, id: string, name: string, size: number,
      verifySession: () => void, signal?: AbortSignal, memberRoomId?: string,
    ) {
      if (!fileTransport) throw new AuthError('storage');
      return download(origin, token, slug, id, size, verifySession, signal, {
        request: fileTransport,
        read: (reply) => reply.save(name, size),
        close: (reply) => reply.close(),
        timeout: 300_000,
      }, memberRoomId);
    },
    async downloadThemePackage(origin:string,token:string,id:string,size:number){
      if(!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)||!Number.isSafeInteger(size)||size<=0||size>1024*1024)throw new AuthError('request');
      const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),20000);
      try{
        const reply=await send(httpsOrigin(origin)+'/api/theme-store/themes/'+id+'/package',{
          method:'GET',signal:controller.signal,headers:{...clientHeaders(),Authorization:'Bearer '+token}});
        if(reply.status>=300&&reply.status<400)throw new AuthError('redirect');
        if(reply.status!==200)throw new AuthError(httpFailure(reply.status));
        return await readAttachmentBytes(reply,size);
      }finally{clearTimeout(timeout);}
    },
    async sendCode(origin: string, email: string) {
      const result = object(await request(origin, '/auth/send-code', 'POST', { body: { email } }));
      if (typeof result.message !== 'string' || !result.message) throw new AuthError('protocol');
    },
    async browserLoginSite(service:string) {
      const origin=httpsOrigin(service);
      // The managed deployment publishes neither URL in /api/config.
      if(origin==='https://api.multica.ai')return 'https://multica.ai';
      let config:Record<string,unknown>;
      try{config=object(await request(origin,'/api/config','GET'));}
      catch(error){if(error instanceof AuthError && error.kind==='missing')return origin;throw error;}
      if(!config.daemon_app_url)return origin;
      const declared=(value:unknown)=>{
        try{return typeof value==='string'?httpsOrigin(value):'';}catch{return '';}
      };
      const site=declared(config.daemon_app_url);
      if(!site || site===origin)return origin;
      // A custom API must not use the official sign-in site (or another deployment)
      // as a token issuer. Both independently authenticated HTTPS origins must agree.
      if(site==='https://multica.ai' || declared(config.daemon_server_url)!==origin)throw new AuthError('browserSite');
      let mirror:Record<string,unknown>;
      try{mirror=object(await request(site,'/api/config','GET'));}catch{throw new AuthError('browserSite');}
      if(declared(mirror.daemon_app_url)!==site || declared(mirror.daemon_server_url)!==origin)throw new AuthError('browserSite');
      return site;
    },
    async verifyCode(origin: string, email: string, code: string) {
      const result = object(await request(origin, '/auth/verify-code', 'POST', {
        body: { email, code },
      }));
      return { token: readToken(result.token), user: readUser(result.user) };
    },
    async me(origin: string, token: string) {
      return readUser(await request(origin, '/api/me', 'GET', { token }));
    },
    async refresh(origin: string, token: string) {
      const result = object(await request(origin, '/api/auth/refresh', 'POST', {
        token,
      }));
      const { renewed, check_again_in_seconds: seconds } = result;
      if (typeof renewed !== 'boolean' || typeof seconds !== 'number' ||
          !Number.isFinite(seconds) || seconds <= 0) {
        throw new AuthError('protocol');
      }
      return {
        token: renewed ? readToken(result.token) : token,
        checkAgainInMs: seconds * 1_000,
      };
    },
  };
}

export type Api = ReturnType<typeof makeApi>;
