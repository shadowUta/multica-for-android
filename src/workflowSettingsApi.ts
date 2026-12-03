import {adminRequest, isAdmin, memberRole, members, type AdminScope, type Role} from './administrationApi.ts';
import {AuthError, object, type Method} from './auth.ts';
import {assertWorkspace, pathId, requiredString, rows, textField} from './workspaces.ts';

export const areas={issueLabels:'议题标签',skillLabels:'技能标签',statuses:'议题状态',workflows:'项目工作流',properties:'自定义属性'} as const;
export type Area=keyof typeof areas;
export const categories={unstarted:'未开始',started:'进行中',done:'已完成',closed:'已关闭'} as const;
const legacyCategory:Record<string,string>={backlog:'unstarted',todo:'unstarted',in_progress:'started',in_review:'started',blocked:'started',cancelled:'closed'};
export const propertyTypes={text:'文本',number:'数字',select:'单选',multi_select:'多选',date:'日期',checkbox:'复选框',url:'链接',actor:'成员',multi_actor:'多个成员',multi_text:'多项文本',multi_url:'多条链接'} as const;
export const statusIcons={'':'跟随类别',dotted:'虚线圆',circle:'圆形',half:'半圆',three_quarters:'四分之三圆',check:'勾选',slash:'斜线',cross:'叉号'} as const;
export const handlerTypes={none:'保留负责人',member:'成员',agent:'智能体',squad:'小队',project_lead:'项目负责人',creator:'议题创建人'} as const;
export type Step={status_key:string;handler:{type:string;id?:string};instructions:string;next_status_key?:string;back_status_key?:string};
export type Option={id?:string;name:string;color:string};
export type Draft={name:string;description:string;color:string;key:string;category:string;type:string;icon:string;options:Option[];steps:Step[]};
export type Entry=Draft&{id:string;updated:string;archived:boolean;system:boolean;owner:string;projects:string[];used:number};
export type Actor={id:string;name:string;type:string};
export type Directory={role:Role;list:Entry[];statuses:Entry[];actors:Actor[]};
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const fail=(kind:'request'|'conflict'|'protocol'|'forbidden'|'missing')=>{throw new AuthError(kind);};
const listRoute:Record<Area,string>={issueLabels:'/api/labels?resource_type=issue',skillLabels:'/api/labels?resource_type=skill',
  statuses:'/api/issue-statuses?include_archived=true',workflows:'/api/issue-workflows',properties:'/api/properties?include_archived=true'};
const label=(area:Area)=>area==='issueLabels'||area==='skillLabels';
const ends:Record<Area,string>={issueLabels:'labels',skillLabels:'labels',statuses:'statuses',workflows:'workflows',properties:'properties'};
const base=(area:Area)=>listRoute[area].split('?')[0];
const defaultColor='#4160d8';
export const blankStep=(key:string):Step=>({status_key:key,handler:{type:'none'},instructions:''});
export function blankDefinition():Draft {
  return {name:'',description:'',color:defaultColor,key:'',category:'started',type:'text',icon:'',options:[],steps:['todo','done','cancelled'].map(blankStep)};
}
function parseStep(raw:Record<string,unknown>):Step {
  const handler=object(raw.handler);
  return {status_key:pathId(raw.status_key),handler:{type:requiredString(handler.type),...(handler.id?{id:pathId(handler.id)}:{})},
    instructions:textField(raw.instructions),...(raw.next_status_key?{next_status_key:pathId(raw.next_status_key)}:{}),
    ...(raw.back_status_key?{back_status_key:pathId(raw.back_status_key)}:{})};
}
function readEntry(s:AdminScope,area:Area,raw:unknown):Entry {
  const row=object(raw);assertWorkspace(row,s.workspace);
  if(label(area) && row.resource_type!==(area==='issueLabels'?'issue':'skill'))return fail('protocol');
  const opt=area==='properties'?object(row.config).options:undefined;
  const category=area==='statuses'?requiredString(row.category):'';
  const lifecycle=Object.hasOwn(legacyCategory,category)?legacyCategory[category]:category;
  if(area==='statuses' && (!Object.hasOwn(categories,lifecycle) || typeof row.is_system!=='boolean'))return fail('protocol');
  if(area==='workflows' && (typeof row.is_default!=='boolean' || !Array.isArray(row.project_ids)))return fail('protocol');
  return {id:pathId(row.id),updated:requiredString(row.updated_at),name:requiredString(row.name),description:textField(row.description),
    color:textField(row.color),key:textField(row.key),category:lifecycle,type:textField(row.type),icon:textField(row.icon),
    archived:!!(row.archived || row.archived_at),system:row.is_system===true || row.is_default===true,owner:textField(row.owner_id),
    projects:Array.isArray(row.project_ids)?row.project_ids.map(pathId):[],used:typeof row.usage_count==='number'?row.usage_count:0,
    options:opt?rows(opt).map(o=>({id:pathId(o.id),name:requiredString(o.name),color:requiredString(o.color)})):[],
    steps:area==='workflows'?rows(row.steps).map(parseStep):[]};
}
async function list(s:AdminScope,area:Area) {
  return rows(object(await adminRequest(s,listRoute[area]))[ends[area]]).map(raw=>readEntry(s,area,raw));
}
export async function definitions(s:AdminScope,area:Area):Promise<Directory> {
  const [people,entries,statuses,actors]=await Promise.all([members(s),list(s,area),
    area==='workflows'?list(s,'statuses'):[],area==='workflows'?Promise.all(['agent','squad'].map(async type=>
      rows(await adminRequest(s,'/api/'+type+'s')).map(r=>{assertWorkspace(r,s.workspace);return {id:pathId(r.id),name:requiredString(r.name),type,archived:!!r.archived_at};})
        .filter(a=>!a.archived))):[]]);
  return {role:memberRole(people,s.userId),list:entries,statuses:area==='statuses'?entries:statuses,
    actors:[...actors.flat(),...people.filter(p=>area==='properties'||p.role!=='guest').map(p=>({id:p.user,name:p.name,type:'member'}))]};
}
export function canWrite(area:Area,role:Role,user:string,entry?:Entry) {
  if(role==='guest')return false;
  if(label(area))return true;
  if(area==='statuses')return isAdmin(role) && !entry?.system && !entry?.archived;
  if(area==='properties')return isAdmin(role);
  return !entry || isAdmin(role) || entry.owner===user;
}
function validColor(c:string) {
  const color=c.trim().toLowerCase();
  return /^#[a-f0-9]{6}$/.test(color)?color:fail('request');
}
function bodyFor(area:Area,draft:Draft,before?:Entry):Record<string,unknown> {
  const d={...draft,name:draft.name.trim()};
  if(!d.name || /[\u0000-\u001f]/.test(d.name) || ((label(area)||area==='properties') && [...d.name].length>32))return fail('request');
  const data:Record<string,unknown>={};
  const field=(key:string,value:unknown,old?:unknown)=>{if(!before || !same(value,old))data[key]=value;};
  if(!before?.system)field('name',d.name,before?.name);
  field('description',d.description,before?.description);
  if(label(area)||area==='statuses')field('color',validColor(d.color),before?.color);
  if(!before && label(area))data.resource_type=area==='issueLabels'?'issue':'skill';
  if(area==='statuses') {
    if(!before) {data.category=d.category;if(d.key.trim())data.key=d.key.trim();}
    field('icon',d.icon,before?.icon);
  }
  if(area==='properties'){
    if(!before)data.type=d.type;
    field('icon',d.icon,before?.icon);
    if(d.type==='select'||d.type==='multi_select') {
      if(!d.options.length || d.options.length>200)return fail('request');
      const options=d.options.map(o=>({...o,name:o.name.trim(),color:validColor(o.color)}));
      if(options.some(o=>!o.name || [...o.name].length>32) || new Set(options.map(o=>o.name.toLowerCase())).size!==options.length)return fail('request');
      field('config',{options},{options:before?.options});
    }
  }
  if(area==='workflows')field('steps',d.steps,before?.steps);
  return data;
}
async function checked(s:AdminScope,area:Area,before:Entry|undefined,live:()=>boolean) {
  const [role,listNow]=await Promise.all([members(s).then(v=>memberRole(v,s.userId)),list(s,area)]);
  const entry=before && listNow.find(e=>e.id===before.id);
  if(before && !entry)return fail('missing');
  if(!canWrite(area,role,s.userId,entry))return fail('forbidden');
  if(entry && entry.updated!==before?.updated)return fail('conflict');
  if(!live())throw new AuthError('sessionChange');
  return listNow;
}
export type Plan={total:number;affected:number;required:{key:string;suggested:string;count:number}[];unchanged:{key:string;count:number}[]};
function readPlan(value:unknown):Plan {
  const row=object(value), p=object(row.plan);
  const n=(v:unknown)=>typeof v==='number' && Number.isSafeInteger(v) && v>=0?v:fail('protocol');
  const groups=(key:string)=>rows(p[key]).map(r=>({key:pathId(r.status_key),count:n(r.issue_count),suggested:key==='required'?pathId(r.suggested_status_key):''})).sort((a,b)=>a.key.localeCompare(b.key));
  if(row.dry_run!==true)return fail('protocol');
  return {total:n(p.total_issues),affected:n(p.affected_issues),required:groups('required'),unchanged:groups('unchanged').map(({key,count})=>({key,count}))};
}
export async function previewWorkflow(s:AdminScope,before:Entry,draft:Draft,live:()=>boolean) {
  await checked(s,'workflows',before,live);
  return readPlan(await adminRequest(s,base('workflows')+'/'+pathId(before.id),'PATCH',{...bodyFor('workflows',draft,before),dry_run:true}));
}
export async function persistDefinition(s:AdminScope,area:Area,before:Entry|undefined,draft:Draft,live:()=>boolean,
  approval?:{plan:Plan;mapping:Record<string,string>}) {
  const body=bodyFor(area,draft,before);
  const current=await checked(s,area,before,live);
  if(!Object.keys(body).length)return;
  if(!before && current.some(e=>e.name.toLowerCase()===draft.name.trim().toLowerCase()))return fail('conflict');
  if(before && area==='workflows' && body.steps) {
    if(!approval)return fail('request');
    const {plan,mapping}=approval;
    const verified=await previewWorkflow(s,before,draft,live);
    if(!same(plan,verified))return fail('conflict');
    if(verified.required.some(r=>!draft.steps.some(step=>step.status_key===mapping[r.key])))return fail('request');
    body.status_mapping=mapping;
  }
  if(!live())throw new AuthError('sessionChange');
  const method:Method=before?(label(area)?'PUT':'PATCH'):'POST';
  const route=base(area)+(before?'/'+pathId(before.id):'');
  const result=readEntry(s,area,await adminRequest(s,route,method,body));
  if(before && result.id!==before.id)return fail('protocol');
  const saved=(await list(s,area)).find(e=>e.id===result.id);
  if(!saved || !same({...saved,used:0,projects:[]},{...result,used:0,projects:[]}))return fail('conflict');
  return saved;
}
export async function removeDefinition(s:AdminScope,area:Area,entry:Entry,live:()=>boolean) {
  await checked(s,area,entry,live);
  if(area==='workflows' && (entry.system||entry.projects.length))return fail('conflict');
  const route=base(area)+'/'+pathId(entry.id);
  if(area==='properties')await adminRequest(s,route,'PATCH',{archived:!entry.archived});
  else await adminRequest(s,route,'DELETE');
  const found=(await list(s,area)).find(e=>e.id===entry.id);
  if(area==='properties'||area==='statuses') {
    if(!found || found.archived!==!entry.archived)return fail('conflict');
  } else if(found)return fail('conflict');
}
export async function moveStatus(s:AdminScope,entry:Entry,ordered:Entry[],delta:-1|1,live:()=>boolean) {
  const [people,current]=await Promise.all([members(s),list(s,'statuses')]);
  if(!isAdmin(memberRole(people,s.userId)))return fail('forbidden');
  const group=current.filter(e=>e.category===entry.category && !e.archived);
  const ids=group.map(e=>e.id);
  if(!same(ids,ordered.map(e=>e.id)))return fail('conflict');
  const i=ids.indexOf(entry.id),to=i+delta;
  if(i<0 || to<0 || to>=ids.length)return fail('request');
  [ids[i],ids[to]]=[ids[to],ids[i]];
  if(!live())throw new AuthError('sessionChange');
  await adminRequest(s,'/api/issue-statuses/reorder','PATCH',{category:entry.category,include_system:true,ids});
  const after=(await list(s,'statuses')).filter(e=>e.category===entry.category && !e.archived).map(e=>e.id);
  if(!same(after,ids))return fail('conflict');
}
