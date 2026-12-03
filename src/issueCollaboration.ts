import { AuthError, object } from './auth.ts';
import { getIssue, issuePath, readIssue, type Issue } from './issues.ts';
import type { IssueWriteScope } from './issueMutations.ts';
import { readPreviewMember } from './workflowPreviews.ts';
import { assertWorkspace, pathId, requiredString, rows, textField } from './workspaces.ts';

export type CollaborationScope = IssueWriteScope & { issueId: string; projectId: string | null };
type Active = () => boolean;
export function requireActive(current: Active) {
  if (!current()) throw new AuthError('sessionChange');
}
export async function collaborationMember(s: CollaborationScope) {
  const member = await readPreviewMember(s.connection, s.workspace, s.userId);
  if (!['member', 'admin', 'owner'].includes(member.role)) throw new AuthError('forbidden');
  await getIssue(s.connection, s.workspace, s.issueId, s.projectId);
  return member;
}
export async function subscriptionState(s: CollaborationScope) {
  const member = await collaborationMember(s);
  return rows(await s.connection.request(issuePath(s.issueId) + '/subscribers', 'GET', s.workspace.slug)).map(row => {
    if (row.issue_id !== s.issueId) throw new AuthError('protocol');
    const id = pathId(row.user_id);
    return { id, type: requiredString(row.user_type), name: member.names.get(id) || id, reason: textField(row.reason) };
  });
}
export async function setSubscription(s: CollaborationScope, id: string, subscribe: boolean, current: Active) {
  const directory = await collaborationMember(s);
  if (!directory.names.has(pathId(id))) throw new AuthError('forbidden');
  const before = await subscriptionState(s);
  const includes = (list: typeof before) => list.some(user => user.type === 'member' && user.id === id);
  if (includes(before) === subscribe) return;
  requireActive(current);
  const path = issuePath(s.issueId) + (subscribe ? '/subscribe' : '/unsubscribe');
  await s.connection.request(path, 'POST', s.workspace.slug, { user_type: 'member', user_id: id });
  if (includes(await subscriptionState(s)) !== subscribe) throw new AuthError('conflict');
}
export async function labelState(s: CollaborationScope) {
  await collaborationMember(s);
  const [assigned, available] = await Promise.all([
    s.connection.request(issuePath(s.issueId) + '/labels', 'GET', s.workspace.slug),
    s.connection.request('/api/labels?resource_type=issue', 'GET', s.workspace.slug),
  ]);
  function labels(value: unknown) {
    return rows(object(value).labels).map(row => {
      assertWorkspace(row, s.workspace);
      if (row.resource_type != null && row.resource_type !== 'issue') throw new AuthError('protocol');
      return { id: pathId(row.id), name: requiredString(row.name) };
    });
  }
  return { assigned: labels(assigned), available: labels(available) };
}
export async function setIssueLabel(s: CollaborationScope, id: string, attach: boolean, current: Active) {
  const before = await labelState(s);
  if (![...before.available, ...before.assigned].some(v => v.id === pathId(id))) throw new AuthError('missing');
  const includes = (value: typeof before) => value.assigned.some(v => v.id === id);
  if (includes(before) === attach) return;
  requireActive(current);
  const path = issuePath(s.issueId) + '/labels';
  if (attach) await s.connection.request(path, 'POST', s.workspace.slug, { label_id: id });
  else await s.connection.request(path + '/' + id, 'DELETE', s.workspace.slug);
  if (includes(await labelState(s)) !== attach) throw new AuthError('conflict');
}

export async function relationshipState(s: CollaborationScope, id = s.issueId) {
  const row = object(await s.connection.request(issuePath(id), 'GET', s.workspace.slug));
  const issue = readIssue(row, s.workspace);
  if (issue.id !== id || (id === s.issueId && (issue.projectId ?? null) !== s.projectId)) throw new AuthError('missing');
  const blockers = (value: unknown) => rows(value ?? []).map(b => ({
    id: pathId(b.id), title: requiredString(b.title), identifier: requiredString(b.identifier),
    implicit: b.via === 'stage', closed: b.closed === true,
  }));
  return {
    issue, parent: row.parent_issue_id == null ? '' : pathId(row.parent_issue_id),
    original: row.duplicate_of == null ? '' : pathId(object(row.duplicate_of).id),
    blockedBy: blockers(row.blocked_by), blocking: blockers(row.blocking),
  };
}
export type LinkAction = 'parent' | 'child' | 'detachParent' | 'blocker' | 'blocking' | 'removeBlocker' | 'removeBlocking' | 'duplicate';
export type LinkPlan = Awaited<ReturnType<typeof planLink>>;
export async function planLink(s: CollaborationScope, action: LinkAction, otherId?: string) {
  await collaborationMember(s);
  const base = await relationshipState(s);
  if (otherId === s.issueId || (action !== 'detachParent' && !otherId)) throw new AuthError('request');
  const other = otherId ? await relationshipState(s, otherId) : undefined;
  const inverse = action === 'child' || action === 'blocking' || action === 'removeBlocking';
  const source = inverse ? other! : base;
  const target = inverse ? base : other;
  if (!source.issue.revision) throw new AuthError('protocol');
  const targetId = target?.issue.id;
  let body: Record<string,unknown>;
  if (action === 'parent' || action === 'child' || action === 'detachParent') {
    if (source.parent === (targetId || '') || target?.parent === source.issue.id) throw new AuthError('conflict');
    body = { parent_issue_id: targetId ?? null };
  } else if (action === 'duplicate') {
    if (base.original === targetId) throw new AuthError('conflict');
    body = { duplicate_of_issue_id: targetId };
  } else {
    const removing = action === 'removeBlocker' || action === 'removeBlocking';
    const edge = source.blockedBy.find(b => b.id === targetId);
    if (edge?.implicit || !!edge !== removing) throw new AuthError('conflict');
    body = { [removing ? 'remove_blocked_by' : 'blocked_by']: [targetId] };
  }
  return { action, otherId, source: source.issue, target: target?.issue, previousParent:source.parent,
    body: { ...body, expected_revision:source.issue.revision } };
}
export async function applyLink(s: CollaborationScope, plan: LinkPlan, current: Active) {
  const fresh = await planLink(s, plan.action, plan.otherId);
  if (JSON.stringify(fresh) !== JSON.stringify(plan)) throw new AuthError('conflict');
  requireActive(current);
  const result = readIssue(object(await s.connection.request(issuePath(plan.source.id), 'PUT', s.workspace.slug, fresh.body)), s.workspace);
  if (result.id !== plan.source.id) throw new AuthError('protocol');
  const after = await relationshipState(s, plan.source.id);
  const targetId = plan.target?.id;
  const matches = plan.action === 'duplicate' ? after.original === targetId :
    ['parent', 'child', 'detachParent'].includes(plan.action) ? after.parent === (targetId ?? '') :
      after.blockedBy.some(b => b.id === targetId && !b.implicit) === !['removeBlocker', 'removeBlocking'].includes(plan.action);
  if (!matches) throw new AuthError('conflict');
}

export function issueReference(issue: Pick<Issue,'id' | 'identifier'>) {
  const label = issue.identifier.replace(/[\[\]\\]/g, '\\$&');
  return '[' + label + '](mention://issue/' + pathId(issue.id) + ')';
}
