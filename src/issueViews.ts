import { AuthError, object } from './auth.ts';
import { getIssue, readIssue, type Issue } from './issues.ts';
import { fieldBody, type IssueFields, type IssueWriteScope } from './issueMutations.ts';
import { readPreviewMember } from './workflowPreviews.ts';
import { assertWorkspace, pathId, requiredString, rows, textField } from './workspaces.ts';

export const myRelations = {
  assigned: '分配给我',
  created: '我创建的',
  involved: '我的智能体和小队',
  any: '全部相关',
} as const;
export type MyRelation = keyof typeof myRelations;
export type ViewScope =
  { kind: 'my'; relation: MyRelation } | { kind: 'project'; project_id: string } | { kind: 'workspace' };
export type ViewFilter = { status: string; priority: string };
export type SavedIssueView = ReturnType<typeof viewRow>;
type Scope = IssueWriteScope;
const collection = '/api/issue-views';
const limit = 30;
function viewRow(s: Scope, raw: unknown) {
  const row = object(raw);
  assertWorkspace(row, s.workspace);
  const kind = row.scope_type,
    visibility = row.visibility;
  if (
    (kind !== 'workspace' && kind !== 'project' && kind !== 'my') ||
    (visibility !== 'private' && visibility !== 'workspace') ||
    !Number.isSafeInteger(row.revision) ||
    !Number.isSafeInteger(row.definition_version)
  )
    throw new AuthError('protocol');
  return {
    id: pathId(row.id),
    name: requiredString(row.name),
    owner: pathId(row.owner_id),
    kind,
    visibility,
    project: row.scope_id == null ? '' : pathId(row.scope_id),
    revision: Number(row.revision),
    version: Number(row.definition_version),
    variant: textField(row.scope_variant),
    query: object(row.query),
    display: object(row.display),
  };
}
export async function listSavedViews(s: Scope, project: string) {
  const path = project ? '?scope_type=project&scope_id=' + pathId(project) : '?scope_type=all';
  const result = rows(await s.connection.request(collection + path, 'GET', s.workspace.slug)).map((row) =>
    viewRow(s, row)
  );
  if (
    result.some((v) => (project && v.project !== project) || (v.visibility === 'private' && v.owner !== s.userId))
  )
    throw new AuthError('protocol');
  return result;
}
export async function viewById(s: Scope, id: string) {
  const view = viewRow(s, await s.connection.request(collection + '/' + pathId(id), 'GET', s.workspace.slug));
  if (view.id !== id || (view.visibility === 'private' && view.owner !== s.userId))
    throw new AuthError('forbidden');
  return view;
}
function parsePage(s: Scope, items: unknown, after: unknown, cursor: string | null, project?: string) {
  const issues = rows(items).map((row) => readIssue(row, s.workspace));
  const next = after == null ? null : requiredString(after);
  if (
    issues.length > limit ||
    new Set(issues.map((i) => i.id)).size !== issues.length ||
    issues.some((i) => project && i.projectId !== project) ||
    (next && (next === cursor || !issues.length))
  )
    throw new AuthError('protocol');
  return { issues, next };
}
export async function queryIssueView(s: Scope, scope: ViewScope, filters: ViewFilter, cursor: string | null) {
  const spec = {
    scope,
    filters: {
      ...(filters.status && { statuses: [filters.status] }),
      ...(filters.priority && { priorities: [filters.priority] }),
    },
    sort: { field: 'updated_at', direction: 'desc' },
  };
  const result = object(
    await s.connection.request('/api/issues/table/rows', 'POST', s.workspace.slug, {
      query: spec,
      group: { kind: 'none' },
      group_key: null,
      hierarchy: { enabled: false },
      parent_id: null,
      page: { limit, cursor },
    })
  );
  return parsePage(
    s,
    rows(result.rows).map((v) => v.issue),
    result.next_cursor,
    cursor,
    scope.kind === 'project' ? scope.project_id : undefined
  );
}
export async function readSavedView(s: Scope, base: SavedIssueView, cursor: string | null) {
  const view = await viewById(s, base.id);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const qs =
    '?limit=' + limit + '&tz=' + encodeURIComponent(tz) + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
  const result = object(
    await s.connection.request(collection + '/' + view.id + '/issues' + qs, 'GET', s.workspace.slug)
  );
  const page = parsePage(s, result.issues, result.next_cursor, cursor, view.project);
  if (result.has_more !== !!page.next) throw new AuthError('protocol');
  return page;
}
async function viewer(s: Scope) {
  const { role } = await readPreviewMember(s.connection, s.workspace, s.userId);
  if (!['owner', 'admin', 'member'].includes(role)) throw new AuthError('forbidden');
  return role;
}
export function viewWritable(view: SavedIssueView, role: string, userId: string) {
  return (
    ['owner', 'admin', 'member'].includes(role) &&
    (view.owner === userId || (view.visibility === 'workspace' && ['owner', 'admin'].includes(role)))
  );
}
function active(current: () => boolean) {
  if (!current()) throw new AuthError('sessionChange');
}
function nameOf(value: string) {
  const name = value.trim();
  if (!name || [...name].length > 80) throw new AuthError('request');
  return name;
}
export async function createSavedView(
  s: Scope,
  name: string,
  shared: boolean,
  scope: ViewScope,
  filter: ViewFilter,
  current: () => boolean
) {
  await viewer(s);
  const body = {
    name: nameOf(name),
    visibility: shared && scope.kind !== 'my' ? 'workspace' : 'private',
    scope_type: scope.kind,
    scope_id: scope.kind === 'project' ? pathId(scope.project_id) : null,
    scope_variant: scope.kind === 'my' ? scope.relation : null,
    definition_version: 1,
    query: {
      statusFilters: filter.status ? [filter.status] : [],
      priorityFilters: filter.priority ? [filter.priority] : [],
    },
    display: { viewMode: 'list', sortBy: 'updated_at', sortDirection: 'desc', showSubIssues: true },
  };
  active(current);
  const created = viewRow(s, await s.connection.request(collection, 'POST', s.workspace.slug, body));
  if (created.owner !== s.userId || created.name !== body.name) throw new AuthError('protocol');
  return viewById(s, created.id);
}
export async function manageSavedView(
  s: Scope,
  base: SavedIssueView,
  change: { name: string; shared: boolean } | null,
  current: () => boolean
) {
  const [role, fresh] = await Promise.all([viewer(s), viewById(s, base.id)]);
  if (!viewWritable(fresh, role, s.userId)) throw new AuthError('forbidden');
  if (fresh.revision !== base.revision || fresh.visibility !== base.visibility) throw new AuthError('conflict');
  active(current);
  const path = collection + '/' + base.id;
  if (!change) {
    await s.connection.request(path, 'DELETE', s.workspace.slug);
    return null;
  }
  const visibility = change.shared && fresh.kind !== 'my' ? 'workspace' : 'private';
  const updated = viewRow(
    s,
    await s.connection.request(path, 'PATCH', s.workspace.slug, {
      name: nameOf(change.name),
      visibility,
      expected_revision: base.revision,
    })
  );
  if (updated.id !== base.id || updated.name !== change.name.trim() || updated.visibility !== visibility)
    throw new AuthError('protocol');
  return updated;
}

export type BatchFields = IssueFields;
export type BatchPlan = Awaited<ReturnType<typeof previewBatch>>;
function outcomes(reply: unknown, ids: string[], dry: boolean) {
  const raw = object(reply);
  if (dry && raw.dry_run !== true) throw new AuthError('protocol');
  const results = rows(raw.results).map((row) => ({
    id: pathId(row.issue_id),
    outcome: requiredString(row.outcome),
    code: textField(row.code),
    message: textField(row.message),
  }));
  if (
    results.length !== ids.length ||
    new Set(results.map((v) => v.id)).size !== ids.length ||
    results.some((v) => !ids.includes(v.id))
  )
    throw new AuthError('protocol');
  return results;
}
export async function previewBatch(s: Scope, selected: Issue[], fields: BatchFields, current: () => boolean) {
  await viewer(s);
  const ids = selected.map((i) => pathId(i.id)),
    updates = fieldBody(fields);
  if (!ids.length || new Set(ids).size !== ids.length || !Object.keys(updates).length)
    throw new AuthError('request');
  for (const item of selected) {
    const fresh = await getIssue(s.connection, s.workspace, item.id, item.projectId ?? null);
    if (!item.revision || fresh.revision !== item.revision) throw new AuthError('conflict');
    active(current);
  }
  const body = { issue_ids: ids, updates };
  const receipt = await s.connection.request('/api/issues/batch-update', 'POST', s.workspace.slug, {
    ...body,
    dry_run: true,
  });
  return { selected, fields, body, outcomes: outcomes(receipt, ids, true) };
}
export async function commitBatch(s: Scope, plan: BatchPlan, current: () => boolean) {
  const fresh = await previewBatch(s, plan.selected, plan.fields, current);
  if (JSON.stringify(fresh.outcomes) !== JSON.stringify(plan.outcomes)) throw new AuthError('conflict');
  active(current);
  try {
    const receipt = await s.connection.request('/api/issues/batch-update', 'POST', s.workspace.slug, plan.body);
    return outcomes(receipt, plan.body.issue_ids, false);
  } catch (error) {
    if (
      error instanceof AuthError &&
      (error.http || ['forbidden', 'signedOut', 'missing', 'sessionChange', 'conflict'].includes(error.kind))
    )
      throw error;
    // A transport failure can happen after some or all of the writes committed.
    const results: BatchPlan['outcomes'] = [];
    for (const item of plan.selected) {
      active(current);
      let verified = false;
      try {
        const saved = await getIssue(s.connection, s.workspace, item.id);
        const { status, priority, assignee, projectId } = plan.fields;
        verified =
          (!status || saved.status === status) &&
          (!priority || saved.priority === priority) &&
          (projectId === undefined || (saved.projectId ?? '') === projectId) &&
          (assignee === undefined ||
            (saved.assignmentKnown &&
              saved.assigneeType === (assignee?.type ?? '') &&
              saved.assigneeId === (assignee?.id ?? '')));
      } catch {
        /* Unreadable issues stay unconfirmed. */
      }
      results.push({ id: item.id, outcome: verified ? 'verified' : 'unconfirmed', code: '', message: '' });
    }
    active(current);
    return results;
  }
}
