import {AuthError} from './auth.ts';
import type {DiscussionComment} from './comments.ts';
import {issuePath} from './issues.ts';
import {pathId,rows,type Workspace,type WorkspaceConnection} from './workspaces.ts';

export async function steerableTurns(connection:WorkspaceConnection,workspace:Workspace,issueId:string,agents:{id:string;name:string}[],parent?:DiscussionComment){
  if(!agents.length)return [];
  const raw=await connection.request(issuePath(issueId)+'/task-runs','GET',workspace.slug);
  const seen=new Set<string>();
  return rows(raw).flatMap(t=>{
    if(t.issue_id && t.issue_id!==issueId || t.workspace_id && t.workspace_id!==workspace.id)throw new AuthError('protocol');
    const agent=agents.find(a=>a.id===t.agent_id);
    if(!agent || seen.has(agent.id) || t.status!=='running')return [];
    seen.add(agent.id);
    if(t.can_supplement!==true || t.supplement_capability!=='task-supplement-v1')return [];
    const id=pathId(t.id);
    const sameThread=parent?parent.sourceTaskId===id || t.trigger_comment_id===parent.id || (!!parent.parentId && parent.parentId===t.trigger_comment_id):!t.trigger_comment_id;
    return [{id,agent:agent.id,name:agent.name,sameThread}];
  });
}
