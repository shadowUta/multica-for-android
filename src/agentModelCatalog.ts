import { AuthError, object } from './auth.ts';
import { pathId, requiredString, rows, type WorkspaceConnection, type WorkspaceScope } from './workspaces.ts';

export type AgentModel = {
  id: string; label: string; preferred: boolean;
  levels: { value: string; label: string }[]; defaultLevel: string;
  tiers: string[]; explicitStandard: boolean;
};
export type AgentModelCatalog = { runtimeId: string; supported: boolean; models: AgentModel[] };
type Scope = { connection: WorkspaceConnection; workspace: WorkspaceScope };

function parseModel(row: Record<string, unknown>): AgentModel {
  const id = requiredString(row.id);
  const thinking = row.thinking == null ? {} : object(row.thinking);
  const levels = rows(thinking.supported_levels ?? []).map(level => ({
    value: requiredString(level.value), label: requiredString(level.label || level.value),
  }));
  const defaultLevel = levels.find(level => level.value === thinking.default_level)?.value ?? '';
  return {
    id, label: requiredString(row.label || id), preferred: row.default === true,
    levels, defaultLevel, tiers: rows(row.service_tiers ?? []).map(tier => requiredString(tier.id)),
    explicitStandard: row.supports_explicit_standard_service_tier === true,
  };
}

export async function readAgentModelCatalog(
  scope: Scope, runtimeId: string, current: () => boolean,
  wait = () => new Promise<void>(resolve => setTimeout(resolve, 500)),
): Promise<AgentModelCatalog> {
  const route = '/api/runtimes/' + pathId(runtimeId) + '/models';
  const check = () => { if (!current()) throw new AuthError('sessionChange'); };
  check();
  let job = object(await scope.connection.request(route, 'POST', scope.workspace.slug));
  const id = pathId(job.id);
  const deadline = Date.now() + 100_000; // Upstream allows 30 seconds for pickup and 60 for discovery.
  for (;;) {
    check();
    if (job.runtime_id !== runtimeId || job.id !== id) throw new AuthError('protocol');
    if (job.status === 'completed') {
      if (typeof job.supported !== 'boolean') throw new AuthError('protocol');
      return { runtimeId, supported: job.supported, models: job.supported ? rows(job.models ?? []).map(parseModel) : [] };
    }
    if (job.status !== 'pending' && job.status !== 'running') throw new AuthError('request');
    if (Date.now() >= deadline) throw new AuthError('network');
    await wait();
    check();
    job = object(await scope.connection.request(route + '/' + id, 'GET', scope.workspace.slug));
  }
}

export function effortModel(catalog: AgentModelCatalog, provider: string, model: string) {
  if (!model) {
    if (provider === 'codex' || provider === 'omp') return undefined;
    return catalog.models.find(entry => entry.preferred) ?? catalog.models[0];
  }
  const exact = catalog.models.find(entry => entry.id === model);
  if (exact || provider !== 'claude') return exact;
  // The Claude CLI can append a numeric context-window qualifier to the model ID.
  const identity = (value: string) => value.replace(/\[[1-9]\d*[km]\]$/, '');
  return catalog.models.find(entry => identity(entry.id) === identity(model));
}

export function effortAfterModelChange(catalog: AgentModelCatalog, provider: string, model: string, previous: string) {
  const entry = effortModel(catalog, provider, model);
  if (entry?.levels.some(level => level.value === previous)) return previous;
  return provider === 'zcode' ? entry?.defaultLevel || '' : '';
}

export function supportsServiceTier(catalog: AgentModelCatalog, model: AgentModel, value: string) {
  return model.tiers.includes(value) || (value === 'default' && catalog.models.some(entry => entry.explicitStandard));
}
