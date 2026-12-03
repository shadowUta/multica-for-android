import { AuthError, object } from './auth.ts';
import type { SessionStorage } from './session.ts';
import { assertWorkspace, pathId, requiredString, rows, textField, type WorkspaceConnection, type WorkspaceScope } from './workspaces.ts';

export type AutomationScope = { workspace: WorkspaceScope; connection: WorkspaceConnection };
export type HistoryKind = 'runs' | 'deliveries';
const root = '/api/autopilots';
export const historyPageSize = 20;
const activeRequests = new WeakMap<WorkspaceConnection, Set<string>>();

function rule(row: Record<string, unknown>, workspace: WorkspaceScope) {
  assertWorkspace(row, workspace);
  return { id: pathId(row.id), title: requiredString(row.title), description: textField(row.description),
    mode: textField(row.execution_mode), status: requiredString(row.status), updated: textField(row.updated_at),
    writable: row.can_write === true, next: textField(row.next_run_at), reason: textField(row.pause_reason) };
}
export async function loadAutomations({ connection, workspace }: AutomationScope) {
  const response = object(await connection.request(root, 'GET', workspace.slug));
  return rows(response.autopilots).map(row => rule(row, workspace));
}
export async function automationDetail({ connection, workspace }: AutomationScope, id: string) {
  const detail = object(await connection.request(root + '/' + pathId(id), 'GET', workspace.slug));
  const value = rule(object(detail.autopilot), workspace);
  if (value.id !== id) throw new AuthError('protocol');
  const triggers = rows(detail.triggers ?? []).map(row => {
    if (row.autopilot_id !== id) throw new AuthError('protocol');
    return { id: pathId(row.id), kind: requiredString(row.kind), enabled: row.enabled === true,
      label: textField(row.label), cron: textField(row.cron_expression), zone: textField(row.timezone), next: textField(row.next_run_at) };
  });
  return { ...value, triggers };
}
export async function automationHistory({ connection, workspace }: AutomationScope, id: string, kind: HistoryKind, offset: number) {
  const path = root + '/' + pathId(id) + '/' + kind + '?limit=' + historyPageSize + '&offset=' + offset;
  const response = object(await connection.request(path, 'GET', workspace.slug));
  if (!Number.isSafeInteger(response.total) || Number(response.total) < 0) throw new AuthError('protocol');
  const items = rows(response[kind]).map(row => {
    if (row.autopilot_id !== id) throw new AuthError('protocol');
    if (kind === 'deliveries') assertWorkspace(row, workspace);
    return { id: pathId(row.id), status: requiredString(row.status), time: textField(row.triggered_at ?? row.received_at),
      source: textField(row.source ?? row.event), reason: textField(row.reason_code ?? row.failure_reason),
      replayable: kind === 'deliveries' && row.signature_status !== 'invalid' && row.status !== 'rejected' };
  });
  return { items, total: Number(response.total) };
}

type Rule = Awaited<ReturnType<typeof automationDetail>>;

export async function editAutomation(scope: AutomationScope, base: Rule, fields: {title?: string; description?: string; status?: string}, current: () => boolean) {
  const fresh = await automationDetail(scope, base.id);
  if (!fresh.writable) throw new AuthError('forbidden');
  if (!base.updated || fresh.updated !== base.updated) throw new AuthError('conflict');
  if (!current()) throw new AuthError('sessionChange');
  const result = rule(object(await scope.connection.request(root + '/' + base.id, 'PATCH', scope.workspace.slug, fields)), scope.workspace);
  if (result.id !== base.id || Object.entries(fields).some(([key, value]) => result[key as keyof typeof fields] !== value)) throw new AuthError('protocol');
}

// One durable key per account, rule and source delivery survives an ambiguous network result.
export async function triggerAutomation(scope: AutomationScope, id: string, delivery: string | undefined, storage: SessionStorage,
  createId: () => string, current: () => boolean) {
  const operation = [scope.workspace.id, pathId(id), delivery ? pathId(delivery) : ''].join('/');
  const active = activeRequests.get(scope.connection) ?? new Set<string>();
  if (active.has(operation)) throw new AuthError('conflict');
  active.add(operation);
  activeRequests.set(scope.connection, active);
  try {
    return await transmitAutomation(scope, id, delivery, storage, createId, current);
  } finally { active.delete(operation); }
}

async function transmitAutomation(scope: AutomationScope, id: string, delivery: string | undefined, storage: SessionStorage,
  createId: () => string, current: () => boolean) {
  const fresh = await automationDetail(scope, id);
  if (!fresh.writable) throw new AuthError('forbidden');
  if (fresh.status !== 'active') throw new AuthError('conflict');
  const saved = await storage.read();
  const key = saved && saved !== 'null' ? saved : createId();
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(key)) throw new AuthError('protocol');
  if (!current()) throw new AuthError('sessionChange');
  await storage.write(key);
  const suffix = delivery ? '/deliveries/' + pathId(delivery) + '/replay' : '/trigger';
  if (!current()) throw new AuthError('sessionChange');
  const receipt = object(await scope.connection.request(root + '/' + pathId(id) + suffix, 'POST', scope.workspace.slug, undefined, undefined, key));
  pathId(receipt.id);
  if (receipt.autopilot_id !== id || delivery && (receipt.workspace_id !== scope.workspace.id || receipt.replayed_from_delivery_id !== delivery)) {
    throw new AuthError('protocol');
  }
  const status = requiredString(receipt.status);
  await storage.write('null');
  return status;
}

export async function createAutomation(scope: AutomationScope, title: string, description: string, agent: string, mode: string, targetType='agent') {
  if(targetType!=='agent' && targetType!=='squad')throw new AuthError('request');
  const data = await scope.connection.request(root, 'POST', scope.workspace.slug, { title: title.trim(), description: description.trim(),
    execution_mode: mode, assignee_type: targetType, assignee_id: pathId(agent) });
  return rule(object(data), scope.workspace);
}
