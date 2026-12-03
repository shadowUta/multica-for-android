import { AuthError, object } from './auth.ts';
import { pathId, requiredString, rows, type WorkspaceConnection } from './workspaces.ts';

export const tokenDurations = [30, 90, 365, 0] as const;
export type TokenDuration = (typeof tokenDurations)[number];
const route = '/api/tokens';

function date(value: unknown): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new AuthError('protocol');
  return value;
}

function tokenInfo(row: Record<string, unknown>) {
  const prefix = requiredString(row.token_prefix);
  if (prefix.length > 12) throw new AuthError('protocol');
  return {
    id: pathId(row.id), name: requiredString(row.name), prefix,
    created: date(row.created_at), used: row.last_used_at == null ? null : date(row.last_used_at),
    expires: row.expires_at == null ? null : date(row.expires_at),
  };
}

export async function personalTokens(connection: WorkspaceConnection) {
  const tokens = rows(await connection.request(route)).map(tokenInfo);
  if (new Set(tokens.map(token => token.id)).size !== tokens.length) throw new AuthError('protocol');
  return tokens;
}

export async function createPersonalToken(connection: WorkspaceConnection, name: string, expiry: TokenDuration) {
  const label = name.trim();
  if (!label || !tokenDurations.includes(expiry)) throw new AuthError('request');
  const body = expiry === 0 ? { name: label } : { name: label, expires_in_days: expiry };
  const raw = object(await connection.request(route, 'POST', undefined, body));
  const info = tokenInfo(raw);
  if (info.name !== label || typeof raw.token !== 'string' || !/^mul_[0-9a-f]{40}$/.test(raw.token) ||
      !raw.token.startsWith(info.prefix)) throw new AuthError('protocol');
  return { info, secret: raw.token };
}

export async function revokePersonalToken(connection: WorkspaceConnection, id: string) {
  await connection.request(route + '/' + pathId(id), 'DELETE');
}
