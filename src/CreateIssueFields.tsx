import {useCallback,useContext,useState} from 'react';
import {View} from 'react-native';
import {Button,ReadStatus,Text,ThemeContext} from './controls';
import {Field} from './AdminForm';
import {IssueFieldPicker,type FieldLabels} from './IssueFieldPicker';
import {manualFields,quickFields,useCreationFields,type CreateField} from './IssueEditingPreferences';
import {creationLabels,validIssueDate,type CreationExtras} from './issueCreationFields';
import type {IssueFields,IssueWriteScope} from './issueMutations';
import {useForegroundRead} from './useForegroundRead';
type Fields=IssueFields&CreationExtras;
type Props={scope:IssueWriteScope;fields:Fields;labels:FieldLabels;change:(patch:Fields,labels?:FieldLabels)=>void;mode:'manual'|'quick'};
export function CreateIssueFields({scope,fields,labels,change,mode}:Props) {
  const {styles}=useContext(ThemeContext),preferred=useCreationFields()[mode];
  const [more,setMore]=useState(false),[editingLabels,showLabels]=useState(false);
  const list:readonly CreateField[]=mode==='quick'?quickFields:manualFields;
  function populated(k:CreateField){const v=fields[k];return Array.isArray(v)?v.length>0:!!v && (k!=='priority'||v!=='none');}
  const visible=list.filter(k=>more || preferred.includes(k)||populated(k));
  return <View style={styles.field}><IssueFieldPicker scope={scope} fields={fields} labels={labels} visible={visible} onChange={change}/>
    {visible.includes('labels') && <><Button secondary title={'标签 · '+(fields.labels?.map(l=>l.name).join('、')||'未指定')} expanded={editingLabels} onPress={()=>showLabels(!editingLabels)}/>
      {editingLabels && <LabelOptions scope={scope} value={fields.labels??[]} select={labels=>change({labels})}/>}</>}
    {(['startDate','dueDate'] as const).filter(k=>(visible as readonly string[]).includes(k)).map(k=><View key={k} style={styles.field}>
      <Field label={k==='dueDate'?'截止日期（YYYY-MM-DD）':'开始日期（YYYY-MM-DD）'} value={fields[k]??''} set={v=>change({[k]:v})}/>
      {!validIssueDate(fields[k]??'') && <Text style={styles.notice}>请输入有效的年、月和日，例如 2026-12-31。</Text>}
    </View>)}
    {list.some(k=>!preferred.includes(k) && !populated(k)) && <Button secondary title={more?'收起更多字段':'更多字段'} expanded={more} onPress={()=>setMore(!more)}/>}
  </View>;
}
function LabelOptions({scope,value,select}:{scope:IssueWriteScope;value:NonNullable<Fields['labels']>;select:(v:NonNullable<Fields['labels']>)=>void}) {
  const read=useCallback(()=>creationLabels(scope),[scope]),snapshot=useForegroundRead(read,45_000,0);
  return <><ReadStatus {...snapshot} label="议题标签" onRefresh={()=>void snapshot.refresh()}/>
    {snapshot.data?.map(x=>{const selected=value.some(l=>l.id===x.id);return <Button secondary key={x.id} title={(selected?'已选 · ':'选择 · ')+x.name}
      onPress={()=>select(selected?value.filter(l=>l.id!==x.id):[...value,x])}/>;})}</>;
}
