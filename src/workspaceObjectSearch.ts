import { AuthError, object } from './auth.ts';
import { adminRequest, catalog, memberRole, members, roleNames, type AdminScope } from './administrationApi.ts';
import { loadAutomations } from './autopilots.ts';
import { loadDocumentTree } from './documents.ts';
import { listSavedViews } from './issueViews.ts';
import { listMemberRooms } from './memberChat.ts';
import { listChatSessions } from './personal.ts';
import { assertWorkspace, pathId, requiredString, rows, textField } from './workspaces.ts';
import { searchPageSize } from './search.ts';

export const objectGroupLabels = {doc:'文档',folder:'文件夹',chat:'智能体会话',room:'成员会话',agent:'智能体',
  member:'成员',squad:'小队',skill:'Skill',automation:'自动化',view:'已保存视图',page:'页面',command:'新建操作'} as const;
type Kind = keyof typeof objectGroupLabels;
export type SearchTarget = {kind:Kind; id:string};
export type ObjectHit = SearchTarget & {title:string; caption:string; match?:string};
export const searchPages = {home:['主页','home'],issues:['议题','issues tasks'],projects:['项目','projects'],docs:['文档','documents files'],
  inbox:['收件箱','inbox notifications'],chat:['智能体聊天','agent chat'],memberChat:['成员聊天','messages group chat'],
  devices:['团队','team agents runtimes'],automations:['自动化','automations autopilots'],usage:['用量看板','usage analytics'],
  administration:['工作区管理','settings workspace 管理']} as const;
export type SearchPage = keyof typeof searchPages;
const hit = (kind:Kind,id:string,title:string,caption='',match=''):ObjectHit=>({kind,id,title,caption,match});
function ranked(items:ObjectHit[],query:string,offset:number) {
  const words = query.trim().toLocaleLowerCase().split(/\s+/);
  const phrase = words.join(' ');
  const result = items.map((item,index)=>{
    const title=item.title.toLocaleLowerCase(),body=[title,item.caption,item.match].join(' ').toLocaleLowerCase();
    const score=title===phrase?5:title.startsWith(phrase)?4:title.includes(phrase)?3:words.every(word=>body.includes(word))?1:0;
    return {item,index,score};
  }).filter(row=>row.score>0).sort((a,b)=>b.score-a.score||a.index-b.index);
  return {items:result.slice(offset,offset+searchPageSize).map(r=>r.item),more:result.length>offset+searchPageSize};
}
export function pageCommands(query:string,offset:number) {
  return ranked(Object.entries(searchPages).map(([id,[title,aliases]])=>hit('page',id,title,'页面',aliases)),query,offset);
}
export async function searchDocuments(s: AdminScope,query:string,offset:number) {
  const response=object(await adminRequest(s,'/api/docs/search?q='+encodeURIComponent(query)+'&limit='+searchPageSize+'&offset='+offset));
  const items=rows(response.docs).map(row=>{
    assertWorkspace(row,s.workspace);
    if (row.match_source!=='title' && row.match_source!=='content') throw new AuthError('protocol');
    const content=row.match_source==='content';
    return hit('doc',pathId(row.id),textField(row.title)||'无标题文档',content?(textField(row.matched_snippet)||'正文匹配'):'标题匹配');
  });
  if(items.length>searchPageSize || new Set(items.map(i=>i.id)).size!==items.length)throw new AuthError('protocol');
  return {items,more:items.length===searchPageSize};
}
export async function searchWorkspaceObjects(s:AdminScope,raw:string,offset:number) {
  const query=raw.trim();
  if(!query || query.length>240 || !Number.isSafeInteger(offset) || offset<0)throw new AuthError('request');
  const list=await members(s);
  const role=memberRole(list,s.userId);
  const pages=pageCommands(query,offset);
  if(role==='guest')return {items:pages.items.filter(x=>['home','issues','projects','administration'].includes(x.id)), more:false,unavailable:[] as string[]};
  const commands=ranked([hit('command','new-issue','新建议题','填写议题表单','create issue task'),
    hit('command','new-project','新建项目','填写项目表单','create project'),
    hit('command','new-automation','新建自动化','填写自动化规则','create automation autopilot')],query,offset);
  type Page={items:ObjectHit[];more:boolean;folderMore?:boolean};
  const filter=(items:ObjectHit[])=>ranked(items,query,offset);
  const sources:[string,Promise<Page>][]=[
    ['文档正文',searchDocuments(s,query,offset)],
    ['文档目录',loadDocumentTree(s).then(tree=>{
      const folders=filter(tree.folders.map(row=>hit('folder',row.id,row.title)));
      const docs=filter(tree.docs.map(row=>hit('doc',row.id,row.title||'无标题文档','标题匹配')));
      return {items:[...folders.items,...docs.items],more:folders.more||docs.more,folderMore:folders.more};
    })],
    ['智能体会话',listChatSessions(s.connection,s.workspace,s.userId).then(list=>filter(list.filter(r=>!r.archived).map(r=>hit('chat',r.id,r.title))))],
    ['成员会话',listMemberRooms(s).then(list=>filter(list.map(r=>hit('room',r.id,
      r.kind==='direct'?(r.members.find(p=>p.id!==s.userId)?.name||'私信'):r.title,r.kind==='direct'?'私信':'群聊'))))],
    ['智能体',adminRequest(s,'/api/agents').then(data=>filter(rows(data).map(row=>{
      assertWorkspace(row,s.workspace);return row;
    }).filter(row=>!row.archived_at).map(row=>hit('agent',pathId(row.id),requiredString(row.name),textField(row.description)))))],
    ['成员',Promise.resolve(filter(list.map(row=>hit('member',row.user,row.name,roleNames[row.role],row.email))))],
    ['小队',catalog(s,'squads').then(list=>filter(list.filter(r=>!r.archived).map(r=>hit('squad',r.id,r.name,r.description))))],
    ['Skill',catalog(s,'skills').then(list=>filter(list.map(r=>hit('skill',r.id,r.name,r.description))))],
    ['自动化',loadAutomations(s).then(list=>filter(list.filter(r=>r.status!=='archived').map(r=>hit('automation',r.id,r.title,r.description))))],
    ['已保存视图',listSavedViews(s,'').then(list=>filter(list.map(r=>hit('view',r.id,r.name,r.visibility==='private'?'仅自己':'工作区共享'))))],
  ];
  const outcomes=await Promise.allSettled(sources.map(([,read])=>read));
  const hasIndexedDocs=outcomes[0].status==='fulfilled';
  const available=new Map<string,ObjectHit>();
  const unavailable:string[]=[];
  let more=pages.more;
  outcomes.forEach((result,i)=>{
    if(result.status==='rejected'){
      if(result.reason instanceof AuthError && result.reason.kind==='signedOut')throw result.reason;
      unavailable.push(sources[i][0]);return;
    }
    more ||= i===1 && hasIndexedDocs ? !!result.value.folderMore : result.value.more;
    for(const row of result.value.items) {
      if (i===1 && hasIndexedDocs && row.kind==='doc') continue;
      const key=row.kind+'/'+row.id;
      if(!available.has(key))available.set(key,row);
    }
  });
  // A membership downgrade during parallel catalog reads invalidates every private result.
  if(memberRole(await members(s),s.userId)!==role)throw new AuthError('forbidden');
  return {items:[...available.values(),...pages.items,...commands.items],more,unavailable};
}
