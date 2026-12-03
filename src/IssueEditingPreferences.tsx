import { createContext,useContext,useMemo,type ReactNode } from 'react';
import { View } from 'react-native';
import { Button,Text,ThemeContext } from './controls';
import { Choice } from './DefinitionEditor';
import type { SessionStorage } from './session';
import { useDevicePreference } from './useDevicePreference';

export const quickFields=['projectId','priority','dueDate'] as const;
export const manualFields=['status','priority','assignee','labels','projectId','dueDate','startDate'] as const;
export type CreateField=typeof manualFields[number];
export const fieldNames:Record<CreateField,string>={status:'状态',priority:'优先级',assignee:'负责人',labels:'标签',projectId:'项目',dueDate:'截止日期',startDate:'开始日期'};
type CreatePreferences={quick:CreateField[];manual:CreateField[]};
const defaults:CreatePreferences={quick:['projectId'],manual:['status','priority','assignee','labels','projectId']};
const fieldsContext=createContext({values:defaults,save:(_v:CreatePreferences)=>{},notice:'',workspace:''});
const validFields=(v:unknown):v is CreatePreferences=>{
  const p=v as CreatePreferences|null;
  return !!p && Array.isArray(p.quick) && Array.isArray(p.manual) && p.quick.every(k=>(quickFields as readonly string[]).includes(k)) && p.manual.every(k=>manualFields.includes(k));
};
export function WorkspaceIssuePreferences({children,storageFor,scope,workspace}:{children:ReactNode;storageFor:(k:string)=>SessionStorage;scope:string;workspace:string}){
  const storage=useMemo(()=>storageFor('issue.fields.'+scope),[scope,storageFor]);
  const state=useDevicePreference(storage,defaults,validFields);
  return <fieldsContext.Provider value={{...state,workspace}}>{children}</fieldsContext.Provider>;
}
export const useCreationFields=()=>useContext(fieldsContext).values;
type CommentPrefs={images:'thumbnails'|'full';reply:'steer'|'after_run';issueOpen?:'page'|'adaptive'};
const defaultComment:CommentPrefs={images:'thumbnails',reply:'steer'};
const commentContext=createContext({values:defaultComment,save:(_v:CommentPrefs)=>{},notice:''});
function validComment(v:unknown):v is CommentPrefs {const p=v as CommentPrefs|null;return !!p && ['thumbnails','full'].includes(p.images) && ['steer','after_run'].includes(p.reply) && (p.issueOpen===undefined || ['page','adaptive'].includes(p.issueOpen));}
export function CommentPreferencesProvider({children,storage}:{children:ReactNode;storage:SessionStorage}){
  const state=useDevicePreference(storage,defaultComment,validComment);
  return <commentContext.Provider value={state}>{children}</commentContext.Provider>;
}
export const useCommentPreferences=()=>useContext(commentContext).values;
export function IssueEditingPreferences(){
  const {styles}=useContext(ThemeContext),comment=useContext(commentContext),create=useContext(fieldsContext);
  const fields=(mode:'quick'|'manual')=>{
    const choices=mode==='quick'?quickFields:manualFields;
    const selected=create.values[mode];
    return <View style={styles.field}><Text style={styles.label}>{mode==='quick'?'快速创建显示字段':'手动创建显示字段'}</Text>
      <View style={styles.actions}>{choices.map(k=><Button key={k} title={fieldNames[k]} secondary={!selected.includes(k)}
        accessibilityLabel={(mode==='quick'?'快速创建':'手动创建')+fieldNames[k]+(selected.includes(k)?'，已显示':'，已收起')}
        onPress={()=>create.save({...create.values,[mode]:choices.filter(x=>x===k?!selected.includes(x):selected.includes(x))})}/>)}</View></View>;
  };
  return <View style={styles.form}><Text accessibilityRole="header" style={styles.rowTitle}>议题编辑与评论</Text>
    <Choice label="议题列表打开方式" value={comment.values.issueOpen??'adaptive'} items={[{id:'adaptive',name:'宽屏时在列表旁打开'},{id:'page',name:'始终打开独立页面'}]}
      onChange={mode=>comment.save({...comment.values,issueOpen:mode as CommentPrefs['issueOpen']})}/>
    <Choice label="运行中的智能体回复" value={comment.values.reply} items={[{id:'steer',name:'补充到当前运行'},{id:'after_run',name:'当前运行结束后跟进'}]}
      onChange={reply=>comment.save({...comment.values,reply:reply as CommentPrefs['reply']})}/>
    <Choice label="评论图片布局" value={comment.values.images} items={[{id:'thumbnails',name:'缩略图'},{id:'full',name:'按正文宽度展开'}]}
      onChange={images=>comment.save({...comment.values,images:images as CommentPrefs['images']})}/>
    {!!comment.notice && <Text style={styles.notice}>{comment.notice}</Text>}
    {!!create.workspace && <><Text style={styles.rowCaption}>工作区 · {create.workspace}。收起的字段仍可从创建页的「更多字段」填写。</Text>
      {fields('quick')}{fields('manual')}{!!create.notice && <Text style={styles.notice}>{create.notice}</Text>}</>}
  </View>;
}
