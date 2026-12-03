import {AuthError} from './auth.ts';
import type {IssueWriteScope} from './issueMutations.ts';
import {getIssue} from './issues.ts';
import {viewById} from './issueViews.ts';
import {getProject} from './projects.ts';
import {assertWorkspace,pathId,rows} from './workspaces.ts';

export const pinLabels = {issue: '议题', project: '项目', view: '视图'} as const;
export type PinTarget = {kind: keyof typeof pinLabels; id: string};
export type PinCandidate = PinTarget & {title: string};
type Pin = PinTarget & {pinId: string; position: number};

export async function listPins(scope: IssueWriteScope): Promise<Pin[]> {
  const data = await scope.connection.request('/api/pins?include=view', 'GET', scope.workspace.slug);
  const pins = rows(data).map(row => {
    assertWorkspace(row, scope.workspace);
    const kind = row.item_type;
    if (row.user_id !== scope.userId) throw new AuthError('forbidden');
    if ((kind !== 'issue' && kind !== 'project' && kind !== 'view') ||
        typeof row.position !== 'number' || !Number.isFinite(row.position)) throw new AuthError('protocol');
    return {kind, id: pathId(row.item_id), pinId: pathId(row.id), position: row.position} satisfies Pin;
  });
  if (new Set(pins.map(p => p.pinId)).size !== pins.length ||
      new Set(pins.map(p => p.kind + '/' + p.id)).size !== pins.length) throw new AuthError('protocol');
  return pins.sort((a,b) => a.position - b.position);
}

export async function pinDetails(scope: IssueWriteScope, pin: PinTarget) {
  if (pin.kind === 'issue') {
    const issue = await getIssue(scope.connection, scope.workspace, pin.id);
    return {title: issue.title, project: issue.projectId ?? null};
  }
  if (pin.kind === 'project') {
    const project = await getProject(scope.connection, scope.workspace, pin.id);
    return {title: project.title, project: project.id};
  }
  const view = await viewById(scope, pin.id);
  return {title: view.name, project: view.project || null};
}

export async function setPin(scope: IssueWriteScope, target: PinTarget, pinned: boolean) {
  if (!Object.hasOwn(pinLabels, target.kind)) throw new AuthError('request');
  const id = pathId(target.id);
  const {connection, workspace} = scope;
  if (pinned) await connection.request('/api/pins', 'POST', workspace.slug, {item_type: target.kind, item_id: id});
  else await connection.request('/api/pins/' + target.kind + '/' + id, 'DELETE', workspace.slug);
}

export async function movePin(scope: IssueWriteScope, current: Pin[], pinId: string, direction: -1|1) {
  const latest = await listPins(scope);
  if (current.length !== latest.length || current.some((p,i) => p.pinId !== latest[i].pinId || p.position !== latest[i].position))
    throw new AuthError('conflict');
  const index = latest.findIndex(p => p.pinId === pinId);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= latest.length) throw new AuthError('request');
  const positions = latest.map(p => p.position);
  const unique = new Set(positions).size === positions.length;
  [latest[index], latest[next]] = [latest[next], latest[index]];
  await scope.connection.request('/api/pins/reorder', 'PUT', scope.workspace.slug, {
    items: latest.map((p,i) => ({id: p.pinId, position: unique ? positions[i] : i + 1})),
  });
}
