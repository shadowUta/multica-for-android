import {AuthError,object} from './auth.ts';
import {readDocument,type DocScope,type DocumentBody} from './documents.ts';
import {pathId,requiredString,rows,textField} from './workspaces.ts';

function route(id:string){return '/api/docs/'+pathId(id);}
function version(row:Record<string,unknown>,id:string) {
  if(row.doc_id!==id || typeof row.number!=='number' || !Number.isSafeInteger(row.number) || row.number<=0 ||
    typeof row.title!=='string' || (row.content!==undefined && typeof row.content!=='string'))throw new AuthError('protocol');
  return {number:row.number,title:row.title,action:textField(row.action),message:textField(row.message),at:requiredString(row.created_at),
    author:pathId(row.author_id),authorType:requiredString(row.author_type),content:row.content,quote:textField(row.doc_thread_quote)};
}
export async function documentVersions(s:DocScope,id:string){
  const raw=object(await s.connection.request(route(id)+'/versions','GET',s.workspace.slug));
  const list=rows(raw.versions).map(row=>version(row,id));
  if(new Set(list.map(row=>row.number)).size!==list.length)throw new AuthError('protocol');
  return list;
}
export async function historicalVersion(s:DocScope,id:string,number:number){
  if(!Number.isSafeInteger(number)||number<=0)throw new AuthError('request');
  const result=version(object(await s.connection.request(route(id)+'/versions/'+number,'GET',s.workspace.slug)),id);
  if(result.number!==number || typeof result.content!=='string')throw new AuthError('protocol');
  return {...result,content:result.content};
}
export async function restoreDocument(s:DocScope,doc:DocumentBody,number:number) {
  const before=await readDocument(s,doc.id);
  if(before.revision!==doc.revision)throw new AuthError('conflict');
  const source=await historicalVersion(s,doc.id,number);
  const row=object(await s.connection.request(route(doc.id),'PATCH',s.workspace.slug,{
    base_revision:doc.revision,action:'restore',action_ref:number,
  }));
  if(row.id!==doc.id || row.workspace_id!==s.workspace.id || row.title!==source.title || row.content!==source.content ||
    typeof row.revision!=='number' || row.revision<=doc.revision)throw new AuthError('protocol');
}

export function changedLines(older:string,newer:string){
  const before=older.split('\n'),after=newer.split('\n');let prefix=0,suffix=0;
  while(prefix<before.length && prefix<after.length && before[prefix]===after[prefix])prefix++;
  while(suffix<before.length-prefix && suffix<after.length-prefix && before[before.length-suffix-1]===after[after.length-suffix-1])suffix++;
  return {first:prefix+1,before:before.slice(prefix,before.length-suffix),after:after.slice(prefix,after.length-suffix)};
}

function comment(row:Record<string,unknown>,id:string) {
  if(row.doc_id!==id || typeof row.content!=='string')throw new AuthError('protocol');
  return {id:pathId(row.id),parent:row.parent_id==null?'':pathId(row.parent_id),content:row.content,quote:textField(row.anchor_quote),
    author:pathId(row.author_id),type:requiredString(row.author_type),resolved:!!row.resolved_at,created:requiredString(row.created_at)};
}
export async function docComments(s:DocScope,id:string) {
  const raw=object(await s.connection.request(route(id)+'/comments','GET',s.workspace.slug));
  return rows(raw.comments).map(row=>comment(row,id));
}
export function quoteAnchors(text:string,quote:string) {
  if(!quote.trim() || quote.includes('\0') || [...quote].length>4000)return [];
  const anchors:{start:number;prefix:string;suffix:string}[]=[];
  let position=0;
  while(position<=text.length-quote.length){
    const start=text.indexOf(quote,position);if(start===-1)break;
    const end=start+quote.length;
    anchors.push({start,prefix:[...text.slice(Math.max(0,start-128),start)].slice(-64).join(''),
      suffix:[...text.slice(end,end+128)].slice(0,64).join('')});
    position=start+1;
  }
  return anchors;
}
export async function postDocComment(s:DocScope,doc:DocumentBody,userId:string,body:string,
  target:{parent:string}|{quote:string;start:number}) {
  const content=body.trim();if(!content || content.includes('\0') || [...content].length>20000)throw new AuthError('request');
  let fields:object;
  if('parent' in target){fields={parent_id:pathId(target.parent)};}
  else{
    const live=await readDocument(s,doc.id);
    if(live.revision!==doc.revision)throw new AuthError('conflict');
    const matched=quoteAnchors(live.content,target.quote).find(a=>a.start===target.start);
    if(!matched)throw new AuthError('request');
    fields={anchor_quote:target.quote,anchor_prefix:matched.prefix,anchor_suffix:matched.suffix};
  }
  const receipt=comment(object(await s.connection.request(route(doc.id)+'/comments','POST',s.workspace.slug,{content,...fields})),doc.id);
  if(receipt.author!==userId || receipt.type!=='member' || receipt.content!==content ||
    ('parent' in target ? !receipt.parent : receipt.parent || receipt.quote!==target.quote))throw new AuthError('protocol');
  return receipt;
}
export async function manageDocComment(s:DocScope,id:string,entry:ReturnType<typeof comment>,userId:string,action:'delete'|'resolve'|'reopen'){
  const path=route(id)+'/comments/'+pathId(entry.id);
  if(action==='delete'){
    if(entry.author!==userId || entry.type!=='member')throw new AuthError('forbidden');
    await s.connection.request(path,'DELETE',s.workspace.slug);return;
  }
  if(entry.parent)throw new AuthError('request');
  const saved=comment(object(await s.connection.request(path+'/'+action,'POST',s.workspace.slug)),id);
  if(saved.id!==entry.id || saved.resolved!==(action==='resolve'))throw new AuthError('protocol');
}
export async function docRuns(s:DocScope,id:string) {
  const raw=object(await s.connection.request(route(id)+'/task-runs','GET',s.workspace.slug));
  return rows(raw.tasks).map(row=>({id:pathId(row.id),thread:pathId(row.doc_thread_id),agent:pathId(row.agent_id),
    status:requiredString(row.status),reason:textField(row.error)||textField(row.failure_reason),created:requiredString(row.created_at),canCancel:row.can_cancel===true}));
}
