import {adminRequest,isAdmin,type AdminScope,type Role} from './administrationApi.ts';
import {AuthError,object} from './auth.ts';
import {assertWorkspace,pathId,requiredString,rows,textField} from './workspaces.ts';

const root='/api/quick-actions';
export type ActionDraft={name:string;description:string;prompt:string;visibility:'private'|'public';assignee_type:''|'agent'|'squad';assignee_id:string};
export type CatalogAction=ActionDraft&{id:string;status:'active'|'archived';owner:string;updated:string;uses:number;target:string;missing:boolean};

function parse(s:AdminScope,raw:unknown):CatalogAction{
  const row=object(raw);
  assertWorkspace(row,s.workspace);
  const {status,visibility,assignee_type}=row;
  if((status!=='active'&&status!=='archived')||(visibility!=='private'&&visibility!=='public')||
    (assignee_type!==''&&assignee_type!=='agent'&&assignee_type!=='squad')||!Number.isSafeInteger(row.use_count)||Number(row.use_count)<0)
    throw new AuthError('protocol');
  const owner=pathId(row.created_by_id);
  if(visibility==='private'&&owner!==s.userId)throw new AuthError('forbidden');
  return {id:pathId(row.id),owner,name:requiredString(row.name),description:textField(row.description),prompt:requiredString(row.prompt),
    status,visibility,assignee_type,assignee_id:assignee_type?pathId(row.assignee_id):'',updated:requiredString(row.updated_at),
    uses:Number(row.use_count),target:textField(row.target_name),missing:row.target_missing===true};
}
export async function actionCatalog(s:AdminScope){
  return rows(object(await adminRequest(s,root+'?include_archived=true')).quick_actions).map(raw=>parse(s,raw));
}
export function canEditAction(role:Role,user:string,action:Pick<CatalogAction,'visibility'|'owner'>){
  return role!=='guest'&&(action.visibility==='public'?isAdmin(role):action.owner===user);
}
export function actionProblem(draft:ActionDraft){
  if(!draft.name.trim()||[...draft.name.trim()].length>32)return '名称需为 1 至 32 字。';
  if([...draft.description.trim()].length>200)return '说明最多 200 字。';
  if(!draft.prompt.trim()||[...draft.prompt.trim()].length>4000)return '指令需为 1 至 4,000 字。';
  if(/\{\{[^}]*\}\}|mention:\/\/(agent|squad|member|all)\//.test(draft.prompt))return '指令请使用普通文字，执行对象从下方选择。';
  if(!!draft.assignee_id!==!!draft.assignee_type)return '请选择执行对象。';
}
async function checkLatest(s:AdminScope,role:Role,base:CatalogAction){
  if(!canEditAction(role,s.userId,base))throw new AuthError('forbidden');
  const fresh=(await actionCatalog(s)).find(x=>x.id===base.id);
  if(!fresh||!canEditAction(role,s.userId,fresh))throw new AuthError('forbidden');
  if(fresh.updated!==base.updated || fresh.status!==base.status)throw new AuthError('conflict');
}
export async function saveAction(s:AdminScope,role:Role,d:ActionDraft,base?:CatalogAction){
  if(role==='guest'||(d.visibility==='public'&&!isAdmin(role)))throw new AuthError('forbidden');
  if(actionProblem(d))throw new AuthError('request');
  if(base)await checkLatest(s,role,base);
  const body:ActionDraft={name:d.name.trim(),prompt:d.prompt.trim(),description:d.description.trim(),visibility:d.visibility,
    assignee_type:d.assignee_type,assignee_id:d.assignee_type?pathId(d.assignee_id):''};
  const raw=await adminRequest(s,base?root+'/'+pathId(base.id):root,base?'PATCH':'POST',body);
  // Turning someone else's public action private transfers visibility back to its creator.
  if(base && base.owner!==s.userId && body.visibility==='private'){
    const receipt=object(raw);
    if(receipt.id!==base.id || receipt.workspace_id!==s.workspace.id || receipt.visibility!=='private')throw new AuthError('protocol');
    return;
  }
  const saved=parse(s,raw);
  if((base?saved.id!==base.id:saved.owner!==s.userId)||Object.keys(body).some(k=>saved[k as keyof ActionDraft]!==body[k as keyof ActionDraft]))
    throw new AuthError('protocol');
}
export async function setActionStatus(s:AdminScope,role:Role,base:CatalogAction,status:'active'|'archived'|'delete'){
  await checkLatest(s,role,base);
  const path=root+'/'+pathId(base.id);
  if(status==='delete'){
    await adminRequest(s,path,'DELETE');return;
  }
  const saved=parse(s,await adminRequest(s,path,'PATCH',{status}));
  if(saved.id!==base.id || saved.status!==status)throw new AuthError('protocol');
}
