import {AuthError,object} from './auth.ts';
import {pathId,assertWorkspace,requiredString,rows} from './workspaces.ts';
import type {IssueWriteScope} from './issueMutations.ts';

export type CreationExtras={startDate?:string;dueDate?:string;labels?:{id:string;name:string}[]};
export function validIssueDate(v:string) {
  if(!v) return true;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d=new Date(v+'T00:00:00Z');return !isNaN(d.getTime()) && d.toISOString().slice(0,10)===v;
}
export function extraFields(v:CreationExtras) {
  if(!validIssueDate(v.startDate??'')||!validIssueDate(v.dueDate??''))throw new AuthError('request');
  return {...(v.startDate && {start_date:v.startDate}),...(v.dueDate && {due_date:v.dueDate}),...(v.labels?.length && {label_ids:[...new Set(v.labels.map(x=>pathId(x.id)))]})};
}
export async function creationLabels(s:IssueWriteScope) {
  const result=object(await s.connection.request('/api/labels?resource_type=issue','GET',s.workspace.slug));
  return rows(result.labels).map(x=>{
    assertWorkspace(x,s.workspace);
    if(x.resource_type && x.resource_type!=='issue')throw new AuthError('protocol');
    return {id:pathId(x.id),name:requiredString(x.name)};
  });
}
