import {useCallback,useContext,useEffect,useMemo,useRef,useState} from 'react';
import {AppState,View} from 'react-native';
import {Field,ConfirmAction} from './AdminForm';
import {Button,ReadStatus,Text,ThemeContext} from './controls';
import {CreateIssueFields} from './CreateIssueFields';
import {Choice} from './DefinitionEditor';
import {dispatchKey} from './dispatch';
import {validIssueDate} from './issueCreationFields';
import type {IssueWriteScope} from './issueMutations';
import {quickAttempt,quickAvailability,quickTargets,submitQuick,type QuickAttempt} from './quickIssueCreation';
import {useForegroundRead} from './useForegroundRead';
import {useWorkspaceForm} from './useWorkspaceForm';
import {useWorkspaceWrite,WriteNotice} from './WorkspaceWrite';
import type {SessionStorage} from './session';
export type QuickCreateScope=IssueWriteScope & {origin:string;storageFor:(key:string)=>SessionStorage};
export function QuickIssueForm({scope,initialProject,onBusy}:{scope:QuickCreateScope;initialProject?:{id:string;title:string};onBusy:(v:boolean)=>void}){
  const {styles}=useContext(ThemeContext);
  const key=useMemo(()=>dispatchKey(scope.origin,scope.userId,scope.workspace.id,'quick-create'),[scope.origin,scope.userId,scope.workspace.id]);
  const storage=useMemo(()=>scope.storageFor('quick-create.'+key),[scope.storageFor,key]);
  const form=useWorkspaceForm(scope,'quick-create/'+(initialProject?.id??'workspace'),{prompt:'',target:'',projectId:initialProject?.id??'',projectName:initialProject?.title??'',dueDate:'',priority:''});
  const [receipt,setReceipt]=useState<QuickAttempt|null>(),[review,setReview]=useState(false);
  const [ticket,setTicket]=useState(0),mounted=useRef(false),action=useWorkspaceWrite(key);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{let active=true;void quickAttempt(storage).then(r=>{if(active)setReceipt(r);},()=>{if(active)setReceipt(undefined);});return()=>{active=false;};},[storage,ticket]);
  useEffect(()=>{onBusy(action.busy);return()=>onBusy(false);},[onBusy,action.busy]);
  const read=useCallback(()=>quickTargets(scope),[scope]),targets=useForegroundRead(read,30000,0);
  const v=form.value,picked=targets.data?.find(a=>a.id===v.target),blocked=picked?quickAvailability(picked,v):'';
  const ready=form.ready && !form.error && !!picked && !!v.prompt.trim() && !blocked && validIssueDate(v.dueDate) && !action.busy;
  async function clear(){
    await action.run(async()=>{await storage.write('null');setReceipt(null);setReview(false);return '';});
  }
  if(receipt===undefined)return <Button secondary title="读取快速创建记录" onPress={()=>setTicket(ticket+1)}/>;
  if(receipt && (!targets.data || targets.error))return <ReadStatus {...targets} label="工作区创建权限" onRefresh={()=>void targets.refresh()}/>;
  if(receipt)return <View style={styles.form}><Text style={styles.label}>{receipt.task?'创建任务已入队':'快速创建结果待核对'}</Text>
    <Text style={styles.body}>{receipt.prompt}</Text>{receipt.task?<><Text selectable style={styles.rowCaption}>任务 {receipt.task}</Text>
      <Text style={styles.body}>智能体完成后可在收件箱查看结果。</Text><Button title="继续快速创建" secondary disabled={action.busy} onPress={()=>void clear()}/></>:
      <><Text style={styles.body}>服务的接受回执尚未收到。请在收件箱和运行记录核对，避免重复派发。</Text>
        <ConfirmAction title="结束本次核对" prompt="已检查工作区记录，结束本次核对后可以另行提交。" disabled={action.busy} run={()=>void clear()}/></>}
      <WriteNotice text={action.notice}/></View>;
  return <View style={styles.form}><Text style={styles.rowCaption}>把需求交给智能体或小队创建议题。</Text>
    <ReadStatus {...targets} label="可调用的智能体与小队" onRefresh={()=>void targets.refresh()}/>
    {targets.data && (review && picked ? <>
      <Text style={styles.label}>确认交给 {picked.name} 创建</Text><Text style={styles.body}>{v.prompt}</Text>
      <Text style={styles.rowCaption}>{[v.projectName,v.priority,v.dueDate].filter(Boolean).join(' · ')}</Text>
      <Button title="确认提交创建任务" disabled={!ready} onPress={()=>void action.run(async current=>{
        const entry=await form.flush();const r=await submitQuick({...scope,key,storage},v,()=>current() && mounted.current && AppState.currentState==='active');
        if(mounted.current)setReceipt(r);
        if(r.task)await form.clear(entry);
        return r.task?'服务已接受创建任务。':'请核对收件箱。';})}/>
      <Button secondary title="返回快速创建表单" disabled={action.busy} onPress={()=>setReview(false)}/></>:<>
      <Field label="议题需求" value={v.prompt} set={prompt=>form.change({prompt})} multiline editable={form.ready&&!action.busy}/>
      <Choice label="交给谁创建" value={v.target} items={targets.data.map(x=>({id:x.id,name:(x.id.startsWith('squad/')?'小队 · ':'智能体 · ')+x.name}))}
        onChange={target=>form.change({target})} disabled={!form.ready||action.busy}/>
      {!!blocked && <Text style={styles.notice}>{blocked}</Text>}
      <CreateIssueFields mode="quick" scope={scope} fields={v} labels={{projectId:v.projectName}} change={(patch,labels)=>{
        form.change({...('projectId' in patch?{projectId:patch.projectId||'',projectName:labels?.projectId||''}:{}),
          ...('priority'in patch?{priority:patch.priority??''}:{}),...('dueDate'in patch?{dueDate:patch.dueDate??''}:{})});}}/>
      <Button title="核对快速创建任务" disabled={!ready} onPress={()=>setReview(true)}/></>)}
    {!!form.error && <Text style={styles.notice}>{form.error}</Text>}
    <WriteNotice text={action.notice}/></View>;
}
