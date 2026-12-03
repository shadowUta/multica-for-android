import {AuthError,object} from './auth.ts';
import {adminRequest,isAdmin,memberRole,members,workspaceRoute,type AdminScope} from './administrationApi.ts';
import {requiredString,rows,textField} from './workspaces.ts';

export type WorkspaceFields = {name:string;description:string;context:string;issue_prefix:string;avatar_url:string};
function details(scope:AdminScope,value:unknown):WorkspaceFields {
  const row=object(value);
  if(row.id!==scope.workspace.id || row.slug!==scope.workspace.slug) throw new AuthError('protocol');
  return {name:requiredString(row.name),description:textField(row.description),context:textField(row.context),
    issue_prefix:textField(row.issue_prefix),avatar_url:textField(row.avatar_url)};
}
export async function workspaceDetails(scope:AdminScope) {
  const [raw,list]=await Promise.all([adminRequest(scope,workspaceRoute(scope)),scope.connection.request('/api/workspaces')]);
  const visible=rows(list).find(row=>row.id===scope.workspace.id && row.slug===scope.workspace.slug);
  if(!visible) throw new AuthError('forbidden');
  return {fields:details(scope,raw),pinned:!!visible.pinned_at};
}
export function workspaceProblem(next:WorkspaceFields,base:WorkspaceFields) {
  if(!next.name.trim()) return '请输入工作区名称。';
  if(next.issue_prefix!==base.issue_prefix && !/^[A-Z0-9]{1,10}$/.test(next.issue_prefix.trim().toUpperCase())) return '议题前缀只能包含 1 至 10 个大写字母或数字。';
  if(next.avatar_url!==base.avatar_url && next.avatar_url.trim() && !/^emoji:\S+$/u.test(next.avatar_url.trim())) {
    try {const u=new URL(next.avatar_url);if(u.protocol!=='https:' || u.username || u.password) return '图标需使用表情或 HTTPS 图片地址。';}
    catch {return '图标需使用表情或 HTTPS 图片地址。';}
  }
}
export async function saveWorkspaceDetails(s:AdminScope,base:WorkspaceFields,next:WorkspaceFields) {
  if(workspaceProblem(next,base)) throw new AuthError('request');
  if(!isAdmin(memberRole(await members(s),s.userId))) throw new AuthError('forbidden');
  const changed=(Object.keys(base) as (keyof WorkspaceFields)[]).filter(key=>base[key]!==next[key]);
  if(!changed.length)return;
  const live=details(s,await adminRequest(s,workspaceRoute(s)));
  if(changed.some(key=>live[key]!==base[key] && live[key]!==next[key].trim())) throw new AuthError('conflict');
  const patch=Object.fromEntries(changed.map(key=>[key,key==='issue_prefix'?next[key].trim().toUpperCase():next[key].trim()]));
  const receipt=details(s,await adminRequest(s,workspaceRoute(s),'PATCH',patch));
  if(changed.some(key=>key!=='avatar_url' && receipt[key]!==patch[key]))throw new AuthError('protocol');
}
export async function pinWorkspace(s:AdminScope,pinned:boolean) {
  const row=object(await adminRequest(s,workspaceRoute(s)+'/pin','PUT',{pinned}));
  if(pinned ? !Number.isFinite(Date.parse(textField(row.pinned_at))) : row.pinned_at!==null) throw new AuthError('protocol');
}
export async function leaveWorkspace(s:AdminScope,remove:boolean,confirmedName:string) {
  const roster=await members(s);
  const role=memberRole(roster,s.userId);
  if(remove ? role!=='owner' : role==='owner' && roster.filter(row=>row.role==='owner').length<2) throw new AuthError('forbidden');
  const live=details(s,await adminRequest(s,workspaceRoute(s)));
  if(confirmedName!==live.name) throw new AuthError('conflict');
  await adminRequest(s,workspaceRoute(s)+(remove?'':'/leave'),remove?'DELETE':'POST');
}
const quotaTypes = {
  'member-limit':{label:'成员名额',used:'members',limit:'limit'},
  'guest-limit':{label:'访客名额',used:'guests',limit:'limit'},
  'storage-usage':{label:'文件存储',used:'used_bytes',limit:'limit_bytes'},
  'app-call-usage':{label:'本月应用调用',used:'used',limit:'limit'},
} as const;
export async function workspaceQuotas(s:AdminScope) {
  return Promise.all(Object.entries(quotaTypes).map(async ([path,definition])=>{
    try {
      const row=object(await adminRequest(s,workspaceRoute(s)+'/'+path));
      const count=(key:string)=>{
        const n=row[key];if(n==null)return;
        if(typeof n!=='number' || !Number.isSafeInteger(n) || n<0)throw new AuthError('protocol');
        return n;
      };
      return {path,label:definition.label,used:count(definition.used),limit:count(definition.limit),
        pending:count('pending_invitations'),available:true,action:requiredString(row.action)};
    } catch(error) {
      if(!(error instanceof AuthError) || !['missing','forbidden'].includes(error.kind))throw error;
      return {path,label:definition.label,available:false};
    }
  }));
}
