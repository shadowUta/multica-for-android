import {useCallback,useContext,useImperativeHandle,useMemo,useState,type Ref} from 'react';
import {ScrollView,View} from 'react-native';
import Activity from 'lucide-react-native/icons/activity';
import Bell from 'lucide-react-native/icons/bell';
import ChartLine from 'lucide-react-native/icons/chart-line';
import FolderGit2 from 'lucide-react-native/icons/folder-git-2';
import Workflow from 'lucide-react-native/icons/workflow';
import Trash2 from 'lucide-react-native/icons/trash-2';
import {Button,EmptyState,ReadStatus,Text,ThemeContext} from './controls';
import {type AdminScope} from './administrationApi';
import {displayTime} from './MessageMetadata';
import {ProjectInput,useProjectAction,type OperationPanelProps} from './ProjectOperationControls';
import {changeProjectSubscription,deleteProjectPermanently,projectRights,readProjectActivity,readProjectProgress,readProjectSubscription,
  type ProjectRights} from './projectOperationsApi';
import {ProjectResourcesPanel} from './ProjectResourcesPanel';
import {ProjectWorkflowPanel} from './ProjectWorkflowPanel';
import {useForegroundRead} from './useForegroundRead';
import {WriteNotice} from './WorkspaceWrite';

export type ProjectOperationsRef = {back:()=>boolean};
type Props = AdminScope & {origin?:string;projectId:string;invalidation:number;onBack:()=>void;onChanged:()=>void;onDeleted:()=>void;
  onBusy?:(busy:boolean)=>void;onIssue?:(id:string)=>void;ref?:Ref<ProjectOperationsRef>};
const sections = [
  {key:'activity',name:'项目动态',icon:Activity}, {key:'progress',name:'进度历史',icon:ChartLine},
  {key:'subscription',name:'我的订阅',icon:Bell}, {key:'resources',name:'项目资源',icon:FolderGit2},
  {key:'workflow',name:'项目工作流',icon:Workflow},
] as const;
const actions:Record<string,string> = {created:'创建议题',status_changed:'更改状态',assignee_changed:'更改负责人',priority_changed:'更改优先级',
  start_date_changed:'更改开始日期',due_date_changed:'更改截止日期',title_changed:'更改标题',duplicate_marked:'标记重复议题'};

function ActivityPanel({scope,id,invalidation,onIssue}: OperationPanelProps & {onIssue?:Props['onIssue']}) {
  const {styles} = useContext(ThemeContext);
  const [pages,setPages] = useState(['']);
  const cursor = pages[pages.length-1];
  const read = useForegroundRead(useCallback(() => readProjectActivity(scope,id,cursor),[scope,id,cursor]),20_000,invalidation);
  return <View style={styles.form}><ReadStatus {...read} label="项目动态" onRefresh={() => void read.refresh()}/>
    {read.data && <>
      {!read.data.entries.length && <EmptyState>项目议题尚无动态。</EmptyState>}
      {read.data.entries.map(r => <View key={r.id} style={styles.detailSection}>
        <Text style={styles.rowTitle}>{r.identifier} · {r.title}</Text>
        <Text style={styles.body}>{actions[r.action] || r.action}{r.from || r.to ? ' · '+[r.from,r.to].filter(Boolean).join(' → ') : ''}</Text>
        <Text style={styles.rowCaption}>{displayTime(r.at)}</Text>
        {onIssue && <Button title="查看议题" secondary onPress={() => onIssue(r.issueId)}/>}</View>)}
      <View style={styles.actions}>{pages.length > 1 && <Button secondary title="较新动态" onPress={() => setPages(p => p.slice(0,-1))}/>}
        {!!read.data.next && <Button secondary title="更早动态" onPress={() => setPages([...pages,read.data!.next])}/>}</View>
    </>}</View>;
}
function ProgressPanel({scope,id,invalidation}: OperationPanelProps) {
  const {styles} = useContext(ThemeContext);
  const read = useForegroundRead(useCallback(() => readProjectProgress(scope,id),[scope,id]),20_000,invalidation);
  const data = read.data;
  return <View style={styles.form}><ReadStatus {...read} label="进度历史" onRefresh={() => void read.refresh()}/>
    {data && <><Text style={styles.rowTitle}>已完成 {data.percent}% · {data.completed}/{data.scope} 个议题</Text>
      <Text style={styles.body}>进行中 {data.started} · 未开始 {data.unstarted} · 已取消 {data.cancelled}</Text>
      {data.forecast && <Text style={styles.body}>预计 {data.forecast.date} 完成 · 每周完成约 {data.forecast.velocity} 个</Text>}
      <Text style={styles.label}>每周进度</Text>
      {[...data.history].reverse().map(p => <View style={styles.listRow} key={p.date}><Text style={styles.rowTitle}>{p.date}</Text>
        <Text style={styles.rowCaption}>已完成 {p.completed}/{p.scope} · 进行中 {p.started}</Text></View>)}
      {!data.history.length && <EmptyState>尚无进度记录。</EmptyState>}</>}</View>;
}
function SubscriptionPanel({scope,id,invalidation,onBusy}:OperationPanelProps) {
  const {styles} = useContext(ThemeContext);
  const read = useForegroundRead(useCallback(() => readProjectSubscription(scope,id),[scope,id]),20_000,invalidation);
  const action = useProjectAction(id,onBusy);
  const subscribed = read.data;
  return <View style={styles.form}><ReadStatus {...read} label="我的订阅" onRefresh={() => void read.refresh()}/>
    {subscribed !== undefined && <><Text style={styles.body}>{subscribed ? '已订阅此项目的议题动态。' : '订阅后，项目议题的通知将发送到你的收件箱。'}</Text>
      <Button title={subscribed ? '取消订阅项目' : '订阅项目'} disabled={action.busy} secondary={subscribed}
        onPress={() => void action.run(async live => {
          await changeProjectSubscription(scope,id,!subscribed,live);
          return subscribed ? '已取消订阅。' : '已订阅项目。';
        },read.refresh)}/></>}<WriteNotice text={action.notice}/></View>;
}
function DeletePanel({scope,base,onBusy,onDeleted,refresh}: {scope:AdminScope;base:ProjectRights['project'];onBusy?:Props['onBusy'];
  onDeleted:()=>void;refresh:()=>Promise<unknown>}) {
  const {styles} = useContext(ThemeContext);
  const [confirmation,setConfirmation] = useState('');
  const action = useProjectAction(base.id,onBusy);
  return <View style={styles.detailSection}><Text style={styles.rowTitle}>永久删除「{base.title}」</Text>
    <Text style={styles.body}>项目将永久删除。{base.issueCount ?? 0} 个关联议题会保留并移出项目。项目资源、专属视图、成员授权和订阅将随项目移除。</Text>
    {base.private && <Text style={styles.notice}>移出私有项目的议题将按工作区规则开放访问。</Text>}
    <ProjectInput label="输入完整项目名称确认删除" value={confirmation} set={setConfirmation}/>
    <Button title="确认永久删除项目" danger disabled={action.busy || confirmation !== base.title} onPress={() => void action.run(async live => {
      await deleteProjectPermanently(scope,base,confirmation,live);
      if (live()) onDeleted();
      return '项目已删除。';
    },refresh)}/><WriteNotice text={action.notice}/></View>;
}
export function ProjectOperations(props: Props) {
  return <Operations key={JSON.stringify([props.origin,props.workspace.id,props.workspace.slug,props.userId,props.projectId])} {...props}/>;
}
function Operations({workspace,connection,userId,projectId:id,invalidation,onBack,onChanged,onDeleted,onBusy,onIssue,ref}:Props) {
  const {styles} = useContext(ThemeContext);
  const scope = useMemo(() => ({workspace,connection,userId}),[workspace,connection,userId]);
  const read = useForegroundRead(useCallback(() => projectRights(scope,id),[scope,id]),20_000,invalidation);
  const [tab,setTab] = useState<typeof sections[number]['key']|'delete'>();
  const [deletion,setDeletion] = useState<ProjectRights['project']>();
  const [busy,setBusy] = useState(false);
  const reportBusy = useCallback((value:boolean) => {setBusy(value);onBusy?.(value);},[onBusy]);
  function back() {
    if (busy) return true;
    if (!tab) return false;
    setTab(undefined);setDeletion(undefined);
    return true;
  }
  useImperativeHandle(ref,() => ({back}));
  const panel = {scope,id,invalidation,onChanged,onBusy:reportBusy};
  return <ScrollView key={tab ?? 'home'} style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent,styles.widePane]} keyboardShouldPersistTaps="handled">
    <View style={styles.form}><Button title={tab ? '返回项目操作' : '返回项目'} secondary disabled={busy} onPress={() => {if (!back()) onBack();}}/>
      <ReadStatus {...read} label="项目" heading={read.data?.project.title} onRefresh={() => void read.refresh()}/>
      {read.data && <>
        {tab === undefined && <View style={styles.form}>{sections.map(s => <Button key={s.key} title={s.name} icon={s.icon}
          secondary onPress={() => setTab(s.key)}/>)}
          {read.data.canDelete && <Button danger secondary title="永久删除项目" icon={Trash2} onPress={() => {setDeletion(read.data!.project);setTab('delete');}}/>}</View>}
        {tab === 'activity' && <ActivityPanel {...panel} onIssue={onIssue}/>}
        {tab === 'progress' && <ProgressPanel {...panel}/>}
        {tab === 'subscription' && <SubscriptionPanel {...panel}/>}
        {tab === 'resources' && <ProjectResourcesPanel {...panel}/>}
        {tab === 'workflow' && <ProjectWorkflowPanel {...panel}/>}
        {tab === 'delete' && deletion && read.data.canDelete && <DeletePanel scope={scope} base={deletion} onBusy={reportBusy} onDeleted={onDeleted} refresh={read.refresh}/>}
      </>}
    </View></ScrollView>;
}
