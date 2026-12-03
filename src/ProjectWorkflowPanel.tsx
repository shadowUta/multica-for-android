import {useCallback,useContext,useState} from 'react';
import {View} from 'react-native';
import {Button, EmptyState, ReadStatus, Text, ThemeContext} from './controls';
import {applyProjectWorkflow,previewProjectWorkflow,projectWorkflows,type WorkflowPreview} from './projectWorkflowApi';
import {useForegroundRead} from './useForegroundRead';
import {useProjectAction,type OperationPanelProps} from './ProjectOperationControls';
import {WriteNotice} from './WorkspaceWrite';

export function ProjectWorkflowPanel({scope,id,invalidation,onBusy,onChanged}: OperationPanelProps) {
  const {styles} = useContext(ThemeContext);
  const load = useCallback(() => projectWorkflows(scope,id),[scope,id]);
  const read = useForegroundRead(load,20_000,invalidation);
  const action = useProjectAction(id,onBusy);
  const [plan,setPlan] = useState<WorkflowPreview>();
  const [mapping,setMapping] = useState<Record<string,string>>({});
  const data = read.data;
  const nameOf = (key:string) => data?.statuses.find(r => r.key === key)?.name || key;
  const current = data?.workflows.find(w => w.id === data.current);
  const target = data?.workflows.find(w => w.id === plan?.choice.id);
  const active = data?.canSwitch && plan && target && plan.source === data.current && target.updated === plan.choice.updated ? plan : undefined;
  const preview = (idTarget:string|null) => void action.run(async live => {
    setPlan(undefined);
    const value = await previewProjectWorkflow(scope,id,idTarget,live);
    if (live()) {
      setPlan(value);
      setMapping(Object.fromEntries(value.plan.required.map(r => [r.status,value.choice.steps.includes(r.suggested) ? r.suggested : ''])));
    }
    return '';
  },read.refresh);
  const apply = () => active && void action.run(async live => {
    setPlan(undefined);
    const moved = await applyProjectWorkflow(scope,active,mapping,live);
    if (live()) onChanged();
    return '工作流已切换，已迁移 ' + moved + ' 个议题。';
  },read.refresh);
  return <View style={styles.form}><ReadStatus {...read} label="项目工作流" onRefresh={() => void read.refresh()}/>
    {data && <>
      <Text style={styles.rowTitle}>当前工作流 · {current?.name}</Text>
      {!!current && <Text style={styles.body}>{current.steps.map(nameOf).join(' → ')}</Text>}
      {!data.canSwitch && <Text style={styles.rowCaption}>工作区管理员和项目负责人可以切换工作流。</Text>}
      {data.canSwitch && !active && <>
        <Text style={styles.label}>切换到</Text>
        {data.workflows.filter(w => w !== current).map(w => <Button secondary key={w.id ?? 'default'} title={w.name}
          disabled={action.busy} onPress={() => preview(w.id)} />)}
        {data.workflows.length === 1 && <EmptyState>工作区目前只有这一个工作流。</EmptyState>}</>}
      {active && <View style={styles.detailSection}>
        <Text style={styles.rowTitle}>迁移预览 · {active.choice.name}</Text>
        <Text style={styles.body}>共 {active.plan.total} 个议题，{active.plan.affected} 个需要更换状态。迁移保留负责人，也不会启动新的运行。</Text>
        {active.plan.unchanged.map(r => <Text key={r.status} style={styles.rowCaption}>{nameOf(r.status)} · {r.count} 个保持原状</Text>)}
        {active.plan.required.map(r => <View key={r.status} style={styles.form}>
          <Text style={styles.label}>{nameOf(r.status)} · {r.count} 个迁移到</Text>
          <View style={styles.actions}>{active.choice.steps.map(key => <Button key={key} secondary={mapping[r.status] !== key}
            accessibilityLabel={nameOf(r.status) + ' 迁移到 ' + nameOf(key)} title={(mapping[r.status] === key ? '已选 · ' : '') + nameOf(key)}
            disabled={action.busy} onPress={() => setMapping({...mapping,[r.status]:key})} />)}</View></View>)}
        <View style={styles.actions}><Button title="确认切换工作流" disabled={action.busy || active.plan.required.some(r => !mapping[r.status])} onPress={apply}/>
          <Button secondary title="取消切换" disabled={action.busy} onPress={() => setPlan(undefined)}/></View>
      </View>}
    </>}<WriteNotice text={action.notice}/></View>;
}
