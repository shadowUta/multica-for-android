import {AuthError,object} from './auth.ts';
import {creationRole} from './createIssue.ts';
import {getProject} from './projects.ts';
import {validIssueDate} from './issueCreationFields.ts';
import {assertWorkspace,pathId,readAgent,requiredString,rows,textField} from './workspaces.ts';
import type {IssueWriteScope} from './issueMutations.ts';
import type {SessionStorage} from './session.ts';
type Scope=IssueWriteScope & {key:string;storage:SessionStorage};
export type QuickDraft={prompt:string;target:string;projectId?:string;priority?:string;dueDate?:string};
type Target={id:string;name:string;agent:string;version:string;online:boolean;managed:boolean;visibleDevice:boolean};
function versionOK(v:string,min:string) {
  if(/^v?\d+\.\d+\.\d+-\d+-g[0-9a-f]+/i.test(v))return true;
  const m=v.match(/v?(\d+)\.(\d+)\.(\d+)/),goal=min.split('.').map(Number);
  if(!m)return false;
  for(let i=0;i<3;i++){const value=Number(m[i+1]);if(value!==goal[i])return value>goal[i];}
  return true;
}
export function quickAvailability(target:Target,v:Pick<QuickDraft,'dueDate'|'priority'>){
  if (!target.online)return '运行设备离线，或智能体尚未绑定设备。';
  if (target.visibleDevice && !target.managed) {
    const min=v.dueDate || (v.priority && v.priority!=='none')?'0.4.3':'0.2.21';
    if(!versionOK(target.version,min))return '此操作需要运行设备的 Multica CLI '+min+' 或更高版本。';
  }
  return '';
}
export async function quickTargets(s:IssueWriteScope) {
  if(await creationRole(s)!=='member')throw new AuthError('forbidden');
  const get=(path:string)=>s.connection.request(path,'GET',s.workspace.slug);
  const [records,runtimes,squads]=await Promise.all([get('/api/agents'),get('/api/runtimes'),get('/api/squads')]);
  const runtimeRows=rows(runtimes);
  const agents=rows(records).flatMap(x=>{
    assertWorkspace(x,s.workspace);const a=readAgent(x,s.workspace,s.userId);
    if(!a.callable || a.archived)return [];
    const rt=runtimeRows.find(r=>r.id===a.runtimeId);
    if(rt)assertWorkspace(rt,s.workspace);
    const metadata=rt?.metadata && typeof rt.metadata==='object'?object(rt.metadata):{};
    return [{id:'agent/'+pathId(a.id),name:a.name,agent:a.id,version:textField(metadata.cli_version),visibleDevice:!!rt,
      online:rt?rt.status==='online':a.runtimeId!=='' && x.runtime_availability==='online',managed:rt?.provider==='qoder_cloud'}];
  });
  const teams=rows(squads).flatMap(x=>{
    assertWorkspace(x,s.workspace);const leader=agents.find(a=>a.agent===x.leader_id);
    return !x.archived_at && leader?[{...leader,id:'squad/'+pathId(x.id),name:requiredString(x.name)}]:[];
  });
  return [...agents,...teams];
}
export type QuickAttempt={prompt:string;target:string;task?:string};
export async function quickAttempt(storage:SessionStorage):Promise<QuickAttempt|null>{
  const raw=await storage.read();if(!raw || raw==='null')return null;
  try{const item=object(JSON.parse(raw));return {prompt:requiredString(item.prompt),target:requiredString(item.target),...(item.task!=null && {task:pathId(item.task)})};}
  catch{throw new AuthError('storage');}
}
const active=new Set<string>();
export async function submitQuick(s:Scope,draft:QuickDraft,live:()=>boolean) {
  if(active.has(s.key))throw new AuthError('conflict');
  active.add(s.key);
  try{
    const existing=await quickAttempt(s.storage);if(existing)return existing;
    const prompt=draft.prompt.trim();
    if(!prompt || prompt.includes('\0') || !validIssueDate(draft.dueDate??'') ||
      (draft.priority && !['none','low','medium','high','urgent'].includes(draft.priority)))throw new AuthError('request');
    const actor=(await quickTargets(s)).find(x=>x.id===draft.target);
    if(!actor)throw new AuthError('forbidden');
    if(quickAvailability(actor,draft))throw new AuthError('request');
    if(draft.projectId)await getProject(s.connection,s.workspace,draft.projectId);
    if(!live())throw new AuthError('sessionChange');
    const [kind,id]=actor.id.split('/');
    const attempt:QuickAttempt={prompt,target:actor.id};
    await s.storage.write(JSON.stringify(attempt));
    if(!live()){await s.storage.write('null');throw new AuthError('sessionChange');}
    try{
      const raw=object(await s.connection.request('/api/issues/quick-create','POST',s.workspace.slug,{prompt,[kind+'_id']:id,
        ...(draft.projectId && {project_id:pathId(draft.projectId)}),...(draft.priority && draft.priority!=='none' && {priority:draft.priority}),
        ...(draft.dueDate && {due_date:draft.dueDate})}));
      attempt.task=pathId(raw.task_id);await s.storage.write(JSON.stringify(attempt));
    }catch(e){
      if(e instanceof AuthError && (['forbidden','missing','signedOut','request','rateLimit','conflict'].includes(e.kind))){
        await s.storage.write('null');throw e;
      }
    }
    return attempt;
  }finally{active.delete(s.key);}
}
