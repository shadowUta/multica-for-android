import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError } from '../src/auth.ts';
import { applyLink, issueReference, planLink, setSubscription } from '../src/issueCollaboration.ts';
import { mutateComment, previewEditedComment } from '../src/commentActions.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

function fixture() {
  const workspace={id:'ws',slug:'team',name:'团队'};
  const data={role:'member',visible:true,revision:2,parent:'',targetRevision:3,implicit:false,recipient:'helper',author:'alice',resolved:false};
  const requests:{path:string;method:string;body?:Record<string,unknown>}[]=[];
  const anchor={id:'comment',parentId:'',createdAt:'2025-01-01T00:00:00Z',content:'最初内容',deleted:false,authorType:'member',authorId:'alice',revision:1};
  const connection={request:async(path:string,method:string,slug:string,body?:Record<string,unknown>)=>{
    assert.equal(slug,workspace.slug);
    requests.push({path,method,body});
    if(path.endsWith('/members'))return [{workspace_id:'ws',user_id:'alice',name:'Alice',role:data.role}];
    if(path==='/api/issues/src'||path==='/api/issues/dest'){
      if(!data.visible)throw new AuthError('missing');
      if(method==='PUT') { data.parent=String(body?.parent_issue_id??'');data.revision++; }
      const source=path.endsWith('/src');
      return {workspace_id:'ws',id:source?'src':'dest',identifier:source?'T-1':'T-2',title:'议题',status:'todo',
        revision:source?data.revision:data.targetRevision,project_id:'project',parent_issue_id:source?data.parent||null:null,
        blocked_by:source&&data.implicit?[{id:'dest',title:'阶段',identifier:'T-2',via:'stage'}]:[]};
    }
    if(path.includes('/comments?thread=comment'))return [{...anchor,id:anchor.id,issue_id:'src',
      author_type:'member',author_id:data.author,created_at:anchor.createdAt,parent_id:null,resolved_at:data.resolved?'now':null}];
    if(path.endsWith('/trigger-preview'))return {agents:[{id:data.recipient,name:data.recipient}]};
    if(path==='/api/comments/comment/resolve') {
      data.resolved=method==='POST';return {id:'comment',issue_id:'src',resolved_at:data.resolved?'now':null};
    }
    if(path==='/api/comments/comment/keep-replies') return null;
    throw Error('unexpected '+method+' '+path);
  }} as WorkspaceConnection;
  return { scope:{workspace,connection,issueId:'src',projectId:'project',userId:'alice'},data,requests,anchor };
}
const current=()=>true;
test('relationship review guards both versions, parent scope, implicit stage edges and actual cancellation',async()=>{
  const f=fixture();
  const initial=await planLink(f.scope,'parent','dest');
  f.data.targetRevision++;
  await assert.rejects(applyLink(f.scope,initial,current),{kind:'conflict'});
  const reviewed=await planLink(f.scope,'parent','dest');
  await assert.rejects(applyLink(f.scope,reviewed,()=>false),{kind:'sessionChange'});
  assert.equal(f.requests.filter(r=>r.method==='PUT').length,0);
  await applyLink(f.scope,reviewed,current);
  assert.deepEqual(f.requests.find(r=>r.method==='PUT')?.body,{parent_issue_id:'dest',expected_revision:2});
  f.data.implicit=true;
  await assert.rejects(planLink(f.scope,'removeBlocker','dest'),{kind:'conflict'});
  f.data.visible=false;
  await assert.rejects(planLink(f.scope,'duplicate','dest'),{kind:'missing'});
  assert.equal(issueReference({id:'dest',identifier:'T-2'}),'[T-2](mention://issue/dest)');
});
test('edit preview sends the edited comment id, verifies trigger changes, author and workspace before committing',async()=>{
  const f=fixture();
  const preview=await previewEditedComment(f.scope,f.anchor,'编辑',current);
  assert.deepEqual(f.requests.find(r=>r.path.endsWith('trigger-preview'))?.body,
    {content:'编辑',parent_id:undefined,editing_comment_id:'comment'});
  f.data.recipient='different';
  await assert.rejects(mutateComment(f.scope,f.anchor,{kind:'edit',content:'编辑',preview},current),{kind:'conflict'});
  f.data.author='bob';
  await assert.rejects(mutateComment(f.scope,f.anchor,{kind:'delete'},current),{kind:'forbidden'});
  assert.equal(f.requests.filter(r=>r.path==='/api/comments/comment').length,0);
  f.data.role='admin';
  await mutateComment(f.scope,f.anchor,{kind:'delete'},current);
  assert.equal(f.requests.at(-1)?.path,'/api/comments/comment/keep-replies');
  f.data.role='guest';
  await assert.rejects(mutateComment(f.scope,f.anchor,{kind:'resolve',value:true},current),{kind:'forbidden'});
  await assert.rejects(setSubscription(f.scope,'alice',false,current),{kind:'forbidden'});
});
