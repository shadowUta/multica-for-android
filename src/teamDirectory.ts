import { AuthError, object } from './auth.ts';
import { adminRequest, isAdmin, memberRole, members, type AdminScope } from './administrationApi.ts';
import { assertWorkspace, pathId, requiredString, rows, textField } from './workspaces.ts';
import { readIssue } from './issues.ts';

export type DirectoryLinks = { onOpenDirectoryIssue?: (id:string)=>void; onOpenDirectoryAgent?: (id:string)=>void };
export type WorkRelation = 'assigned'|'created';
export async function memberProfile(s: AdminScope, user: string) {
  const list = await members(s);
  if (memberRole(list,s.userId) === 'guest') throw new AuthError('forbidden');
  const actor = list.find(m=>m.user === user);
  if (!actor) throw new AuthError('missing');
  const agents = rows(await adminRequest(s,'/api/agents')).map(row=>{
    assertWorkspace(row,s.workspace);
    return row;
  }).filter(row => row.owner_id === user && !row.archived_at).map(row=>({id:pathId(row.id),name:requiredString(row.name)}));
  return {actor,agents};
}
export async function actorWork(s: AdminScope, type: 'member'|'squad', id: string, relation: WorkRelation, offset: number) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new AuthError('request');
  const filter = relation === 'assigned' ? 'assignee' : 'creator';
  const query = '/api/issues?' + filter + '_filters=' + encodeURIComponent(type+':'+pathId(id)) +
    '&sort=updated_at&direction=desc&limit=10&offset='+offset;
  const page = object(await adminRequest(s,query));
  if (typeof page.total !== 'number' || !Number.isSafeInteger(page.total) || page.total < 0) throw new AuthError('protocol');
  const issues = rows(page.issues).map(row=>{
    const issue = readIssue(row,s.workspace);
    if (row[filter+'_type'] !== type || row[filter+'_id'] !== id) throw new AuthError('protocol');
    return {...issue, updatedAt:textField(row.updated_at)};
  });
  return {issues,total:page.total};
}

export async function squadPresence(s: AdminScope, id: string) {
  const data = object(await adminRequest(s,'/api/squads/'+pathId(id)+'/members/status'));
  return rows(data.members).map(row=>{
    if (row.member_type !== 'agent' && row.member_type !== 'member') throw new AuthError('protocol');
    return {id:pathId(row.member_id), type:row.member_type, status:textField(row.status), last:textField(row.last_active_at),
      issues:rows(row.active_issues ?? []).map(issue=>({id:pathId(issue.issue_id),identifier:requiredString(issue.identifier),title:requiredString(issue.title)}))};
  });
}
export async function squadBriefs(s: AdminScope, id: string) {
  const role = memberRole(await members(s),s.userId);
  const squad = object(await adminRequest(s,'/api/squads/'+pathId(id)));
  assertWorkspace(squad,s.workspace);
  if (squad.id !== id || (!isAdmin(role) && (role !== 'member' || squad.creator_id !== s.userId))) throw new AuthError('forbidden');
  const value = object(await adminRequest(s,'/api/squads/'+id+'/briefs'));
  if (value.handoff_mode !== 'leader' && value.handoff_mode !== 'direct') throw new AuthError('protocol');
  return {mode:value.handoff_mode,briefs:rows(value.briefs).map(row=>{
    if (row.member_type !== 'agent' || typeof row.is_leader !== 'boolean') throw new AuthError('protocol');
    return { id:pathId(row.member_id),leader:row.is_leader,body:requiredString(row.brief) };
  })};
}
