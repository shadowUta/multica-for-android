import {useContext,useState} from 'react';
import {TextInput,View} from 'react-native';
import {ActionPressable,Button,Text,ThemeContext,useWorkspaceTextStyle} from './controls';
import {blankStep,categories,handlerTypes,propertyTypes,statusIcons,type Area,type Directory,type Draft,type Entry,type Step} from './workflowSettingsApi';

type Pick={id:string;name:string};
const choices=(labels:Record<string,string>):Pick[]=>Object.entries(labels).map(([id,name])=>({id,name}));
export function Choice({label,value,items,onChange,disabled}:{label:string;value:string;items:Pick[];onChange:(key:string)=>void;disabled?:boolean}) {
  const {styles}=useContext(ThemeContext),[open,setOpen]=useState(false);
  return <View style={styles.field}>
    <Button title={label+' · '+(items.find(i=>i.id===value)?.name ?? '当前值不可用')} secondary disabled={disabled} expanded={open} onPress={()=>setOpen(!open)}/>
    {open && <View style={styles.actions}>{items.map(i=><ActionPressable key={i.id} accessibilityRole="radio" disabled={disabled}
      accessibilityState={{checked:i.id===value,disabled}} accessibilityLabel={label+' · '+i.name}
      style={[styles.button,styles.buttonSecondary,i.id===value && styles.selectedRow]} onPress={()=>{onChange(i.id);setOpen(false);}}>
      <Text style={styles.buttonTextSecondary}>{i.name}</Text>
    </ActionPressable>)}</View>}
  </View>;
}
export function Field({label,value,onChange,multiline,max,editable=true}:{label:string;value:string;onChange:(v:string)=>void;multiline?:boolean;max?:number;editable?:boolean}) {
  const {styles}=useContext(ThemeContext), style=useWorkspaceTextStyle(styles.input);
  return <View style={styles.field}><Text style={styles.label}>{label}</Text><TextInput {...style} accessibilityLabel={label} value={value}
    editable={editable} onChangeText={onChange} multiline={multiline} maxLength={max} autoCapitalize="none" /></View>;
}
const colorOptions={'#4160d8':'蓝色','#22c55e':'绿色','#a855f7':'紫色','#eab308':'黄色','#ef4444':'红色','#64748b':'灰色'};
function Color({label,value,update,disabled}:{label:string;value:string;update:(v:string)=>void;disabled:boolean}) {
  const {styles}=useContext(ThemeContext);
  return <View style={styles.field}>
    <Choice label={label} value={value} items={choices({...colorOptions,...(!Object.hasOwn(colorOptions,value)?{[value]:value}:{})})}
      onChange={update} disabled={disabled} />
    <Field label={label+'色值'} value={value} onChange={update} max={7} editable={!disabled}/>
  </View>;
}
const propertyIcons:Record<string,string>={'':'默认图标','circle-dot':'圆点','signal-high':'信号','user-round':'人员','folder-kanban':'项目','calendar-days':'日历',tag:'标签',milestone:'里程碑',flag:'旗帜',bookmark:'书签',star:'星标',target:'目标',shield:'盾牌',bug:'缺陷',zap:'闪电',rocket:'火箭',sparkles:'闪光',lightbulb:'灯泡','globe-2':'地球',link:'链接',hash:'数字','list-checks':'清单','circle-check':'完成','clock-3':'时间','briefcase-business':'公文包','layers-3':'层级',gauge:'仪表',database:'数据库','code-2':'代码',palette:'调色板',megaphone:'扩音器','map-pin':'位置',package:'包裹',wrench:'工具',heart:'心形','circle-alert':'提醒','lock-keyhole':'锁'};
const fixed=new Set(['backlog','todo','blocked','done','cancelled']);
const required=new Set(['todo','done','cancelled']);
function WorkflowSteps({steps,change,data,busy}:{steps:Step[];change:(s:Step[])=>void;data:Directory;busy:boolean}) {
  const {styles}=useContext(ThemeContext),[expanded,setExpanded]=useState('');
  const choices=data.statuses.filter(s=>!s.archived),name=(key:string)=>choices.find(s=>s.key===key)?.name ?? key;
  const available=choices.filter(s=>!steps.some(x=>x.status_key===s.key));
  function patch(key:string,values:Partial<Step>) {change(steps.map(x=>x.status_key===key?{...x,...values}:x));}
  function move(key:string,d:-1|1) {
    const next=[...steps], here=next.findIndex(x=>x.status_key===key);
    for(let i=here+d;i>=0 && i<next.length;i+=d) {
      if(!fixed.has(next[i].status_key)){[next[i],next[here]]=[next[here],next[i]];change(next);return;}
    }
  }
  function drop(key:string) {
    change(steps.filter(x=>x.status_key!==key).map(x=>({...x,...(x.next_status_key===key?{next_status_key:undefined}:{}),
      ...(x.back_status_key===key?{back_status_key:undefined}:{})})));
    setExpanded('');
  }
  function insert(key:string) {
    const newSteps=[...steps];
    const end=newSteps.findIndex(s=>['blocked','done','cancelled'].includes(s.status_key));
    if(key==='backlog')newSteps.unshift(blankStep(key));
    else newSteps.splice(end<0?newSteps.length:end,0,blankStep(key));
    change(newSteps);setExpanded(key);
  }
  const flexible=steps.filter(x=>!fixed.has(x.status_key));
  return <View style={styles.field}><Text accessibilityRole="header" style={styles.name}>步骤与交接</Text>
    {steps.map(step=>{
      const key=step.status_key,h=step.handler;
      const actors=data.actors.filter(a=>a.type===h.type);
      const destinations=[{id:'',name:'未指定'},...steps.filter(x=>x.status_key!==key).map(x=>({id:x.status_key,name:name(x.status_key)}))];
      return <View key={key} style={styles.field}>
        <Button title={name(key)+' · '+(handlerTypes[h.type as keyof typeof handlerTypes] ?? '现有处理方式')} secondary disabled={busy} expanded={expanded===key}
          onPress={()=>setExpanded(expanded===key?'':key)}/>
        {expanded===key && <View style={styles.rowDetails}>
          <Choice label="交接给" value={h.type} items={Object.entries(handlerTypes).filter(([type])=>
            (type!=='creator' || h.type===type) && (type==='none' || !['backlog','done','cancelled'].includes(key)) &&
            (!['agent','squad','member'].includes(type)||data.actors.some(a=>a.type===type)||type===h.type)).map(([id,name])=>({id,name}))} disabled={busy}
            onChange={type=>{if(type!==h.type)patch(key,{handler:{type,...(['agent','squad','member'].includes(type)?{id:data.actors.find(a=>a.type===type)!.id}:{})}});}}/>
          {['member','squad','agent'].includes(h.type) && <Choice label="处理人" value={h.id ?? ''} disabled={busy} items={actors}
            onChange={id=>patch(key,{handler:{type:h.type,id}})}/>}
          <Field label="交接说明" value={step.instructions} multiline editable={!busy} max={8000} onChange={instructions=>patch(key,{instructions})}/>
          <Choice label="完成后建议进入" value={step.next_status_key ?? ''} items={destinations} disabled={busy}
            onChange={v=>patch(key,{next_status_key:v||undefined})}/>
          <Choice label="退回时建议进入" value={step.back_status_key ?? ''} items={destinations} disabled={busy}
            onChange={v=>patch(key,{back_status_key:v||undefined})}/>
          <View style={styles.actions}>
            {!fixed.has(key) && <><Button title="前移步骤" secondary disabled={busy || flexible[0]?.status_key===key} onPress={()=>move(key,-1)}/>
              <Button title="后移步骤" secondary disabled={busy || flexible.at(-1)?.status_key===key} onPress={()=>move(key,1)}/></>}
            {!required.has(key) && <Button title="移除步骤" secondary danger disabled={busy} onPress={()=>drop(key)}/>}
          </View>
        </View>}
      </View>;
    })}
    {!!available.length && <Choice label="添加状态步骤" value="" items={[{id:'',name:'选择状态'},...available.map(s=>({id:s.key,name:s.name}))]}
      disabled={busy} onChange={v=>{if(v)insert(v);}}/>}
  </View>;
}
export function DefinitionEditor({area,entry,data,draft,setDraft,busy,onSave,onCancel}:{area:Area;entry?:Entry;data:Directory;
  draft:Draft;setDraft:(value:Draft)=>void;busy:boolean;onSave:()=>void;onCancel:()=>void}) {
  const {styles}=useContext(ThemeContext);
  const patch=(fields:Partial<Draft>)=>setDraft({...draft,...fields});
  const modifyingSteps=area==='workflows' && entry && JSON.stringify(entry.steps)!==JSON.stringify(draft.steps);
  const changeOption=(i:number,fields:Partial<Draft['options'][number]>)=>patch({options:draft.options.map((o,index)=>i===index?{...o,...fields}:o)});
  return <View style={styles.form}>
    <Field label="名称" value={draft.name} editable={!busy && !entry?.system} max={area==='statuses'?64:area==='workflows'?undefined:32} onChange={name=>patch({name})}/>
    <Field label="说明" value={draft.description} multiline editable={!busy} max={area==='statuses'?256:area==='properties'?500:undefined} onChange={description=>patch({description})}/>
    {(area==='statuses' || area==='issueLabels' || area==='skillLabels') && <Color label="颜色" value={draft.color} update={color=>patch({color})} disabled={busy}/>}
    {area==='statuses' && <>
      {!entry && <><Choice label="状态类别" value={draft.category} items={choices(categories).filter(c=>data.statuses.some(s=>s.category===c.id))} onChange={category=>patch({category})} disabled={busy}/>
        <Field label="状态标识（可选）" value={draft.key} editable={!busy} onChange={key=>patch({key})}/></>}
      <Choice label="状态图标" value={draft.icon} items={choices(statusIcons)} onChange={icon=>patch({icon})} disabled={busy}/>
    </>}
    {area==='properties' && <>
      {!entry && <Choice label="属性类型" value={draft.type} items={choices(propertyTypes)} disabled={busy}
        onChange={type=>patch({type,options:[]})}/>}
      <Choice label="属性图标" value={draft.icon} items={choices(propertyIcons)} onChange={icon=>patch({icon})} disabled={busy}/>
      {['select','multi_select'].includes(draft.type) && <View style={styles.form}><Text style={styles.name}>可选值</Text>
        {draft.options.map((o,i)=><View key={o.id ?? i} style={styles.field}>
          <Field label={'选项 '+(i+1)} value={o.name} editable={!busy} onChange={name=>changeOption(i,{name})}/>
          <Color label={'选项 '+(i+1)+' 颜色'} value={o.color} update={color=>changeOption(i,{color})} disabled={busy}/>
          <Button title="移除选项" accessibilityLabel={'移除选项 '+(i+1)} secondary danger disabled={busy}
            onPress={()=>patch({options:draft.options.filter((_,index)=>i!==index)})}/>
        </View>)}
        <Button title="添加选项" disabled={busy||draft.options.length>=200} secondary onPress={()=>patch({options:[...draft.options,{name:'',color:'#4160d8'}]})}/>
      </View>}
    </>}
    {area==='workflows' && <WorkflowSteps steps={draft.steps} change={steps=>patch({steps})} data={data} busy={busy}/>}
    <Button title={modifyingSteps?'核对工作流影响':'保存'} disabled={busy || !draft.name.trim()} onPress={onSave}/>
    <Button title="取消编辑" secondary disabled={busy} onPress={onCancel}/>
  </View>;
}
