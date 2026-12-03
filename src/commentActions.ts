import { AuthError, object } from './auth.ts';
import { readReplyParent, type DiscussionComment } from './comments.ts';
import { collaborationMember, requireActive, type CollaborationScope } from './issueCollaboration.ts';
import { previewComment } from './workflowPreviews.ts';
import { pathId } from './workspaces.ts';

export type CommentMutation = { kind:'edit'; content:string; preview:Awaited<ReturnType<typeof previewComment>> } |
  { kind:'delete' } | { kind:'resolve'; value:boolean } | { kind:'reaction'; emoji:string; value:boolean };
export async function currentComment(s: CollaborationScope, anchor: DiscussionComment, current: () => boolean) {
  const member = await collaborationMember(s);
  const check = () => requireActive(current);
  const value = await readReplyParent(s.connection,s.workspace,s.issueId,anchor,check,true);
  check();
  const own = value.authorType === 'member' && value.authorId === s.userId;
  await collaborationMember(s);
  check();
  return { value, canManage:own || ['admin','owner'].includes(member.role) };
}
export async function previewEditedComment(s:CollaborationScope, anchor:DiscussionComment, content:string, current:()=>boolean) {
  if (!content.trim() || content.includes('\0')) throw new AuthError('request');
  const { value, canManage } = await currentComment(s,anchor,current);
  if (!canManage || value.supplement) throw new AuthError('forbidden');
  if (anchor.content !== value.content || !anchor.revision || value.revision !== anchor.revision) throw new AuthError('conflict');
  return previewComment(s.connection,s.workspace,s.issueId,content,value.parentId || undefined,value.id);
}
function sameRecipients(a:Awaited<ReturnType<typeof previewComment>>, b:typeof a) {
  const recipients = (value:typeof a) => value.agents.map(v => v.id + '/' + v.name).sort();
  return a.blocked === b.blocked && JSON.stringify(recipients(a)) === JSON.stringify(recipients(b));
}
export async function mutateComment(s:CollaborationScope, anchor:DiscussionComment, change:CommentMutation, current:()=>boolean) {
  const { value,canManage } = await currentComment(s,anchor,current);
  const path = '/api/comments/' + pathId(value.id);
  const call = s.connection.request;
  const slug = s.workspace.slug;
  if (change.kind === 'edit' || change.kind === 'delete') {
    if (!canManage || (change.kind === 'edit' && value.supplement)) throw new AuthError('forbidden');
    if (value.content !== anchor.content || !anchor.revision || value.revision !== anchor.revision) throw new AuthError('conflict');
  }
  if (change.kind === 'edit') {
    const preview = await previewEditedComment(s,value,change.content,current);
    if (!sameRecipients(change.preview,preview)) throw new AuthError('conflict');
    requireActive(current);
    const result = object(await call(path,'PUT',slug,{ content:change.content,content_base:value.content,expected_revision:value.revision }));
    if (result.id !== value.id || result.issue_id !== s.issueId) throw new AuthError('protocol');
  } else if (change.kind === 'delete') {
    requireActive(current);
    // This route preserves descendants on supported servers. Older deployments safely reject it.
    await call(path + '/keep-replies','DELETE',slug);
    return;
  } else if (change.kind === 'resolve') {
    if (!!value.resolved === change.value) return;
    requireActive(current);
    const result = object(await call(path + '/resolve',change.value ? 'POST' : 'DELETE',slug));
    if (result.id !== value.id || result.issue_id !== s.issueId || !!result.resolved_at !== change.value) throw new AuthError('protocol');
  } else {
    const hasReaction = (v:DiscussionComment) => v.reactions?.some(r => r.type === 'member' && r.actor === s.userId && r.emoji === change.emoji) ?? false;
    if (!change.emoji.trim()) throw new AuthError('request');
    if (hasReaction(value) === change.value) return;
    requireActive(current);
    await call(path + '/reactions',change.value ? 'POST' : 'DELETE',slug,{emoji:change.emoji});
    if (hasReaction((await currentComment(s,value,current)).value) !== change.value) throw new AuthError('conflict');
  }
}
