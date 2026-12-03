import { adminRequest, type AdminScope } from './administrationApi.ts';
import { AuthError, object } from './auth.ts';
import { listIssueStatuses } from './issues.ts';
import { count, projectRights, projectRoute } from './projectOperationsApi.ts';
import { checkProjectScope } from './projectSettings.ts';
import { readProject } from './projects.ts';
import { assertWorkspace, pathId, requiredString, rows, textField } from './workspaces.ts';

export async function projectWorkflows(s: AdminScope, id: string) {
  const [access, raw, statuses] = await Promise.all([projectRights(s, id), adminRequest(s, '/api/issue-workflows'),
    listIssueStatuses(s.connection, s.workspace)]);
  const workflows = rows(object(raw).workflows).map(row => {
    assertWorkspace(row, s.workspace);
    const key = pathId(row.id);
    if (typeof row.is_default !== 'boolean') throw new AuthError('protocol');
    return {id: row.is_default ? null : key, name: requiredString(row.name), updated: textField(row.updated_at),
      steps: rows(row.steps).map(step => requiredString(step.status_key))};
  });
  const current = access.project.workflowId ?? null;
  if (!workflows.some(w => w.id === current)) throw new AuthError('protocol');
  return {workflows, statuses, current, canSwitch: access.canSwitchWorkflow};
}
function mappingPlan(raw: unknown) {
  const plan = object(raw);
  const statusCount = (r: Record<string, unknown>) => ({status: requiredString(r.status_key), count: count(r.issue_count)});
  const required = rows(plan.required).map(r => ({...statusCount(r), suggested: requiredString(r.suggested_status_key)})).sort((a,b) => a.status.localeCompare(b.status));
  const unchanged = rows(plan.unchanged).map(statusCount).sort((a,b) => a.status.localeCompare(b.status));
  const total = count(plan.total_issues);
  const affected = count(plan.affected_issues);
  if (required.reduce((n,r) => n + r.count, 0) !== affected || unchanged.reduce((n,r) => n+r.count, affected) !== total) throw new AuthError('protocol');
  return {required, unchanged, total, affected};
}
export async function previewProjectWorkflow(s: AdminScope, id: string, target: string | null, live: () => boolean) {
  const info = await projectWorkflows(s, id);
  if (!info.canSwitch) throw new AuthError('forbidden');
  const choice = info.workflows.find(w => w.id === target);
  if (!choice || info.current === target) throw new AuthError('conflict');
  checkProjectScope(live);
  const result = object(await adminRequest(s, projectRoute(id) + '/workflow', 'POST', {workflow_id: target, dry_run: true}));
  if (result.dry_run !== true) throw new AuthError('protocol');
  return {projectId: id, source: info.current, choice, plan: mappingPlan(result.plan)};
}
export type WorkflowPreview = Awaited<ReturnType<typeof previewProjectWorkflow>>;
export async function applyProjectWorkflow(s: AdminScope, base: WorkflowPreview, mapping: Record<string,string>, live: () => boolean) {
  const fresh = await previewProjectWorkflow(s, base.projectId, base.choice.id, live);
  if (JSON.stringify(fresh) !== JSON.stringify(base)) throw new AuthError('conflict');
  if (Object.keys(mapping).length !== base.plan.required.length ||
      base.plan.required.some(r => !Object.hasOwn(mapping,r.status) || !base.choice.steps.includes(mapping[r.status]))) throw new AuthError('request');
  checkProjectScope(live);
  const raw = object(await adminRequest(s, projectRoute(base.projectId) + '/workflow', 'POST',
    {workflow_id: base.choice.id, status_mapping: mapping}));
  const project = readProject(object(raw.project), s.workspace);
  if (project.id !== base.projectId || (project.workflowId ?? null) !== base.choice.id) throw new AuthError('protocol');
  return count(raw.updated_issues);
}
