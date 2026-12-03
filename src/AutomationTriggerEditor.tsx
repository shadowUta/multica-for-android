import {useContext,useState} from 'react';
import {View} from 'react-native';
import {Button,Text,ThemeContext} from './controls';
import {Choice,Field} from './DefinitionEditor';
import type {Condition,Filter,Scalar,TriggerDraft} from './automationSettingsApi';
const kinds={webhook:'Webhook 事件',schedule:'定时'};
const operators:Record<string,string>={equals:'等于',not_equals:'不等于',contains:'包含',in:'属于列表',exists:'字段存在'};
const pairs=(o:Record<string,string>)=>Object.entries(o).map(([id,name])=>({id,name}));
function value(v:string):Scalar {
  try{const parsed:unknown=JSON.parse(v);if(['boolean','number','string'].includes(typeof parsed))return parsed as Scalar;}catch{/* Literal text. */}
  return v;
}
function text(v:Scalar){return typeof v==='string'?JSON.stringify(v):String(v);}
function Conditions({items,change,busy}:{items:Condition[];change:(c:Condition[])=>void;busy:boolean}) {
  const {styles}=useContext(ThemeContext);
  const [keys,setKeys]=useState(items.map((_,i)=>i)),[nextKey,setNextKey]=useState(items.length);
  const update=(i:number,patch:Partial<Condition>)=>change(items.map((c,index)=>index===i?{...c,...patch}:c));
  return <View style={styles.field}>
    {items.map((c,i)=><View style={styles.detailSection} key={keys[i]}>
      <Field label={'条件 '+(i+1)+' 字段路径'} value={c.path} editable={!busy} onChange={path=>update(i,{path})}/>
      <Choice label={'条件 '+(i+1)+' 比较方式'} value={c.op} items={pairs(operators)} disabled={busy} onChange={op=>update(i,{op,
        value:op==='exists'||op==='in'?undefined:'',values:op==='in'?[]:undefined})}/>
      {c.op!=='exists' && <ConditionValue key={c.op} index={i} condition={c} busy={busy} update={p=>update(i,p)}/>}
      {c.op!=='exists' && <Choice label="匹配大小写" value={c.ignore_case?'no':'yes'} disabled={busy} items={[{id:'yes',name:'区分'},{id:'no',name:'忽略'}]}
        onChange={v=>update(i,{ignore_case:v==='no'})}/>}
      <Button title="移除条件" secondary danger disabled={busy} onPress={()=>{change(items.filter((_,n)=>n!==i));setKeys(keys.filter((_,n)=>n!==i));}}/>
    </View>)}
    <Button title="添加字段条件" secondary disabled={busy} onPress={()=>{change([...items,{path:'',op:'equals',value:''}]);setKeys([...keys,nextKey]);setNextKey(nextKey+1);}}/>
  </View>;
}
function ConditionValue({index,condition:c,update,busy}:{index:number;condition:Condition;update:(patch:Partial<Condition>)=>void;busy:boolean}) {
  const multi=c.op==='in';
  const [v,set]=useState(()=>multi?(c.values ?? []).map(text).join('\n'):c.value===undefined?'':text(c.value));
  return <Field label={'条件 '+(index+1)+(multi?' 比较值（每行一个）':' 比较值')} value={v} multiline={multi} editable={!busy} onChange={raw=>{
    set(raw);update(multi?{values:raw.split('\n').filter(x=>x.trim()).map(value)}:{value:value(raw)});
  }}/>;
}
function FilterForm({filter,index,change,busy}:{filter:Filter;index:number;change:(f:Filter)=>void;busy:boolean}) {
  const [actions,setActions]=useState((filter.actions ?? []).join(', '));
  return <>
    <Field label={'事件 '+(index+1)+' 名称'} value={filter.event} editable={!busy} onChange={event=>change({...filter,event})}/>
    <Field label="动作（逗号分隔，可留空）" value={actions} editable={!busy} onChange={v=>{
      setActions(v);change({...filter,actions:v.split(/[,，]/).map(s=>s.trim()).filter(Boolean)});
    }}/>
    <Conditions items={filter.conditions ?? []} change={conditions=>change({...filter,conditions})} busy={busy}/>
  </>;
}
export function TriggerEditor({base,editing,busy,submit,preview,cancel}:{base:TriggerDraft;editing:boolean;busy:boolean;
  submit:(d:TriggerDraft)=>void;preview:(c:string,z:string)=>Promise<string[]>;cancel:()=>void}) {
  const {styles}=useContext(ThemeContext);
  const [d,setD]=useState(base),[times,setTimes]=useState<string[]>(),[previewError,setPreviewError]=useState(false),[waiting,setWaiting]=useState(false);
  const [filterKeys,setKeys]=useState(base.filters.map((_,i)=>i)),[nextKey,setNextKey]=useState(base.filters.length);
  const patch=(v:Partial<TriggerDraft>)=>{setD({...d,...v});setTimes(undefined);setPreviewError(false);};
  const disabled=busy||waiting;
  const valid=d.kind==='webhook'?d.filters.every(f=>f.event.trim() && (f.conditions ?? []).every(c=>c.path.trim() && (c.op!=='in'||!!c.values?.length))):
    d.kind!=='schedule' || !!(d.cron.trim() && d.zone.trim());
  return <View style={styles.form}>
    {!editing && <Choice label="触发方式" value={d.kind} items={pairs(kinds)} disabled={disabled} onChange={kind=>patch({kind})}/>}
    <Field label="触发器名称" value={d.label} editable={!disabled} onChange={label=>patch({label})}/>
    {d.kind==='schedule' && <>
      <Field label="Cron 表达式" value={d.cron} editable={!disabled} onChange={cron=>patch({cron})}/>
      <Field label="时区" value={d.zone} editable={!disabled} onChange={zone=>patch({zone})}/>
      <Button title="预览下三次触发时间" secondary disabled={disabled || !valid} onPress={async()=>{
        setWaiting(true);setPreviewError(false);try{setTimes(await preview(d.cron,d.zone));}catch{setPreviewError(true);}finally{setWaiting(false);}
      }}/>
      {times && <Text style={styles.label}>{times.length?times.join('\n'):'服务未找到后续触发时间。'}</Text>}
      {previewError && <Text style={styles.notice}>无法预览，请核对表达式、时区及服务连接。</Text>}
    </>}
    {d.kind==='webhook' && <>
      {!editing && <Choice label="Webhook 来源" value={d.provider} items={[{id:'generic',name:'通用'},{id:'github',name:'GitHub'}]} disabled={disabled}
        onChange={provider=>patch({provider})}/>}
      <Text style={styles.label}>事件筛选</Text>{!d.filters.length && <Text style={styles.rowCaption}>接收所有事件。</Text>}
      {d.filters.map((f,i)=><View style={styles.detailSection} key={filterKeys[i]}>
        <FilterForm filter={f} index={i} busy={disabled} change={v=>patch({filters:d.filters.map((x,n)=>n===i?v:x)})}/>
        <Button title="移除事件筛选" secondary danger disabled={disabled} onPress={()=>{patch({filters:d.filters.filter((_,n)=>n!==i)});setKeys(filterKeys.filter((_,n)=>n!==i));}}/>
      </View>)}
      <Button title="添加事件筛选" secondary disabled={disabled} onPress={()=>{patch({filters:[...d.filters,{event:''}]});setKeys([...filterKeys,nextKey]);setNextKey(nextKey+1);}}/>
    </>}
    <Button title="保存触发器" disabled={disabled||!valid} onPress={()=>submit(d)}/>
    <Button title="取消编辑" secondary disabled={disabled} onPress={cancel}/>
  </View>;
}
