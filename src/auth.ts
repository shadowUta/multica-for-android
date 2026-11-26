export type User = { id: string; name: string; email: string };
type Method = 'GET' | 'POST' | 'PUT';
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
type Failure = 'address' | 'network' | 'redirect' | 'invalidCode' | 'signedOut' |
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

function readToken(value: unknown): string {
  if (typeof value !== 'string' || !/^[\x21-\x7e]+$/.test(value)) {
    throw new AuthError('protocol');
  }
  return value;
}

export const attachmentSizeLimit = 20 * 1024 * 1024;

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

export function makeApi(transport: Transport, version: string) {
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

  async function request(
    origin: string,
    path: string,
    method: Method,
    options: { token?: string; slug?: string; body?: object; readHeaders?: ReadHeaders } = {},
  ): Promise<unknown> {
    const url = httpsOrigin(origin) + path;
    const headers: Record<string, string> = {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      ...clientHeaders(),
    };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (options.slug) {
      if (!/^[a-zA-Z0-9_-]+$/.test(options.slug)) throw new AuthError('protocol');
      headers['X-Workspace-Slug'] = options.slug;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await send(url, {
        method, headers, signal: controller.signal, body: options.body && JSON.stringify(options.body),
      });

      if (response.status >= 300 && response.status < 400) throw new AuthError('redirect');
      if ((response.status === 400 || response.status === 401) && path === '/auth/verify-code') {
        throw new AuthError('invalidCode');
      }
      if (!response.ok) {
        const { status } = response;
        const kind = httpFailure(status);
        const threadNotFound = method === 'GET' && status === 404 &&
          /^\/api\/issues\/[A-Za-z0-9_-]+\/comments\?thread=/.test(path);
        if ((method === 'PUT' || (method === 'POST' && path === '/api/issues') || threadNotFound) &&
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
    workspaceRequest(
      origin: string, token: string, path: string, method: Method, slug?: string, body?: object, readHeaders?: ReadHeaders,
    ) {
      return request(origin, path, method, { token, slug, body, readHeaders });
    },
    async downloadAttachment(
      origin: string, token: string, slug: string, id: string, size: number, verifySession: () => void,
    ) {
      if (!/^[a-zA-Z0-9_-]+$/.test(id) || !/^[a-zA-Z0-9_-]+$/.test(slug) ||
          !Number.isSafeInteger(size) || size < 0 || size > attachmentSizeLimit) throw new AuthError('protocol');
      const url = httpsOrigin(origin) + '/api/attachments/' + id + '/download';
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      try {
        const initial = await send(url, {
          method: 'GET', signal: controller.signal,
          headers: { ...clientHeaders(), Authorization: `Bearer ${token}`, 'X-Workspace-Slug': slug },
        });
        if (initial.ok) return await readAttachmentBytes(initial, size);
        if (![301, 302, 303, 307, 308].includes(initial.status)) throw new AuthError(httpFailure(initial.status));
        const location = initial.headers?.get('location');
        if (!location || /[\s\\]/.test(location)) throw new AuthError('redirect');
        let target: URL;
        try { target = new URL(location, url); } catch { throw new AuthError('redirect'); }
        if (target.protocol !== 'https:' || !target.hostname || target.username || target.password || target.hash) {
          throw new AuthError('redirect');
        }
        verifySession();
        // Storage or a CDN receives the signed URL alone, even on the same origin.
        const redirected = await send(target.href, { method: 'GET', headers: {}, signal: controller.signal });
        if (redirected.status >= 300 && redirected.status < 400) throw new AuthError('redirect');
        if (!redirected.ok) throw new AuthError(redirected.status === 401 ? 'forbidden' : httpFailure(redirected.status));
        return await readAttachmentBytes(redirected, size);
      } finally {
        controller.abort();
        clearTimeout(timeout);
      }
    },
    async sendCode(origin: string, email: string) {
      const result = object(await request(origin, '/auth/send-code', 'POST', { body: { email } }));
      if (typeof result.message !== 'string' || !result.message) throw new AuthError('protocol');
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
