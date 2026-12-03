import { AuthError, object } from './auth.ts';
import type { PreviewSession } from './session.ts';

export type WorkspaceScope = { id: string; slug: string };
export type Workspace = WorkspaceScope & { name: string };
type Connection = ReturnType<PreviewSession['workspaceConnection']>;
type OptionalTransfers = 'uploadAttachment' | 'canUploadAttachment' | 'uploadMemberRoomFile' | 'uploadPluginBundle' | 'importSkillArchive' | 'downloadThemePackage';
export type WorkspaceConnection = Omit<Connection, OptionalTransfers> & Partial<Pick<Connection, OptionalTransfers>>;
export type Runtime = {
  id: string;
  name: string;
  device: string;
  status: string;
  lastSeen: string;
  selectable: boolean;
};
export type Agent = {
  id: string;
  name: string;
  description?: string;
  archived?: boolean;
  runtimeId: string;
  callable: boolean;
};
export type Devices = Awaited<ReturnType<typeof loadDevices>>;

export function runtimeStatus(runtime: Runtime) {
  if (runtime.status === 'online') return '在线';
  if (runtime.status === 'offline') return '离线';
  return `服务端状态：${runtime.status}`;
}

export function requiredString(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new AuthError('protocol');
  return value;
}

export function pathId(value: unknown) {
  const id = requiredString(value);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new AuthError('protocol');
  return id;
}

export function textField(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function rows(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new AuthError('protocol');
  return value.map(object);
}

export function assertWorkspace(row: Record<string, unknown>, workspace: WorkspaceScope) {
  if (row.workspace_id !== workspace.id) throw new AuthError('protocol');
}

export async function listWorkspaces(connection: WorkspaceConnection): Promise<Workspace[]> {
  return rows(await connection.request('/api/workspaces')).map((row) => {
    const slug = requiredString(row.slug);
    if (!/^[a-zA-Z0-9_-]+$/.test(slug)) throw new AuthError('protocol');
    return { id: requiredString(row.id), slug, name: requiredString(row.name) };
  });
}

export function readRuntime(row: Record<string, unknown>, workspace: WorkspaceScope, userId: string): Runtime {
  assertWorkspace(row, workspace);
  return {
    id: requiredString(row.id),
    name: textField(row.custom_name) || requiredString(row.name),
    device: textField(row.device_info),
    status: requiredString(row.status),
    lastSeen: textField(row.last_seen_at),
    selectable: !!textField(row.owner_id) && (row.owner_id === userId || row.visibility === 'public' ||
      (row.visibility === 'private' && Array.isArray(row.shared_with) && row.shared_with.includes(userId))),
  };
}

export function readAgent(row: Record<string, unknown>, workspace: WorkspaceScope, userId: string): Agent {
  if (row.workspace_id) assertWorkspace(row, workspace);
  const callable = row.workspace_id === workspace.id && !row.archived_at && (
    row.owner_id === userId || (row.permission_mode === 'public_to' &&
      Array.isArray(row.invocation_targets) && row.invocation_targets.some((value: unknown) => {
        const target = object(value);
        return (target.target_type === 'workspace' && target.target_id === workspace.id) ||
          (target.target_type === 'member' && target.target_id === userId);
      }))
  );
  return {
    id: requiredString(row.id),
    name: requiredString(row.name),
    ...(textField(row.description).trim() ? { description: textField(row.description).trim() } : {}),
    ...(row.archived_at ? { archived: true } : {}),
    runtimeId: row.runtime_bound === true ? textField(row.runtime_id) : '',
    callable,
  };
}

export async function loadDevices(connection: WorkspaceConnection, workspace: Workspace, userId: string) {
  const available = await listWorkspaces(connection);
  if (!available.some((item) => item.id === workspace.id && item.slug === workspace.slug)) {
    throw new AuthError('forbidden');
  }
  const [runtimes, agents] = await Promise.all([
    connection.request('/api/runtimes', 'GET', workspace.slug),
    connection.request('/api/agents', 'GET', workspace.slug),
  ]);
  return {
    runtimes: rows(runtimes).map((row) => readRuntime(row, workspace, userId)),
    agents: rows(agents).map((row) => readAgent(row, workspace, userId)),
  };
}
