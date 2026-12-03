import { useCallback, useContext, useImperativeHandle, useMemo, useState, type Ref } from 'react';
import { ScrollView, TextInput, View } from 'react-native';
import CalendarPlus from 'lucide-react-native/icons/calendar-plus';
import Check from 'lucide-react-native/icons/check';
import History from 'lucide-react-native/icons/history';
import Pause from 'lucide-react-native/icons/pause';
import Pencil from 'lucide-react-native/icons/pencil';
import Play from 'lucide-react-native/icons/play';
import Send from 'lucide-react-native/icons/send';
import X from 'lucide-react-native/icons/x';
import { randomUUID } from 'expo-crypto';
import { AuthError, object } from './auth';
import { AdvancedAutomation, AutomationRecordDetail, SystemWakeupSettings } from './AdvancedAutomation';
import { catalog } from './administrationApi';
import { automationDetail, automationHistory, createAutomation, editAutomation, historyPageSize, loadAutomations,
  triggerAutomation, type AutomationScope, type HistoryKind } from './autopilots';
import { ActionPressable, Button, ReadStatus, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { dispatchKey } from './dispatch';
import { readableDate, stateLabel as label } from './workflowDisplay';
import { ReadingBody } from './ReadingBody';
import type { SessionStorage } from './session';
import { useRead } from './useRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';
import { useWorkspaceForm } from './useWorkspaceForm';
import type { Agent } from './workspaces';

type Props = AutomationScope & { origin: string; userId: string; invalidation: number; agents?: Agent[];
  storageFor: (key: string) => SessionStorage; ref?: Ref<{ back: () => boolean }>; initialId?: string; initialCreate?:boolean; onReturnSearch?:()=>void };
type Detail = Awaited<ReturnType<typeof automationDetail>>;

export function WorkspaceAutomations({ ref, ...props }: Props) {
  return <AutomationBrowser key={JSON.stringify([props.origin, props.userId, props.workspace.id, props.workspace.slug])} {...props} ref={ref} />;
}
function AutomationBrowser({ ref, ...props }: Props) {
  const { styles } = useContext(ThemeContext);
  const { workspace, connection } = props;
  const [selected, setSelected] = useState(props.initialId ?? '');
  const [create, setCreate] = useState(props.initialCreate ?? false);
  const [advanced,setAdvanced]=useState(false),[wakeups,setWakeups]=useState(false);
  const scope=useMemo(()=>({workspace:{...workspace,name:workspace.slug},connection,userId:props.userId}),[workspace,connection,props.userId]);
  const read = useRead(useCallback(() => loadAutomations({ workspace, connection }), [workspace, connection]), 30_000, props.invalidation);
  function back() {
    if(advanced){setAdvanced(false);return true;}
    if(wakeups){setWakeups(false);return true;}
    if (create) { if(props.initialCreate && props.onReturnSearch)props.onReturnSearch();else setCreate(false); return true; }
    if (selected) { if (selected===props.initialId && props.onReturnSearch) props.onReturnSearch(); else setSelected(''); return true; }
    return false;
  }
  useImperativeHandle(ref, () => ({ back }));
  return <ScrollView key={selected || String(create)} style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent, styles.widePane]}
    keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
    {selected || create || wakeups ? <Button title={advanced?'返回自动化详情':selected && selected===props.initialId?'返回搜索结果':'返回自动化列表'} secondary onPress={back} /> : null}
    {wakeups?<SystemWakeupSettings scope={scope} invalidation={props.invalidation}/>:advanced && selected?
      <AdvancedAutomation scope={scope} id={selected} origin={props.origin} invalidation={props.invalidation}
        onDelete={()=>{setAdvanced(false);setSelected('');void read.refresh();}}/>:create ? <AutomationCreate {...props} onCreated={id => { setCreate(false); setSelected(id); void read.refresh(); }} /> :
      selected ? <AutomationPanel key={selected} {...props} id={selected} refreshList={read.refresh} openAdvanced={()=>setAdvanced(true)} /> : <>
        <ReadStatus {...read} label="自动化规则" onRefresh={() => void read.refresh()} />
        {!read.error && read.data && <>
          <Button title="新建自动化" secondary onPress={() => setCreate(true)} />
          <Button title="系统唤醒" secondary onPress={()=>setWakeups(true)}/>
          {!read.data.length && <Text style={styles.body}>工作区暂无可见的自动化规则。</Text>}
          {read.data.map(rule => <ActionPressable style={styles.listRow} key={rule.id} accessibilityRole="button"
            accessibilityLabel={rule.title + ' · ' + label(rule.status)} onPress={() => setSelected(rule.id)}>
            <Text style={styles.rowTitle}>{rule.title}</Text>
            <Text style={styles.rowCaption}>{label(rule.status)}{rule.next && ' · 下次 ' + readableDate(rule.next)}</Text>
          </ActionPressable>)}
        </>}
      </>}
  </ScrollView>;
}

function AutomationCreate(props: Props & { onCreated: (id: string) => void }) {
  const { styles } = useContext(ThemeContext);
  const input = useWorkspaceTextStyle(styles.input);
  const draft = useWorkspaceForm(props, 'automation.create', { title: '', description: '', agent: '', mode: 'run_only', targetType:'agent' });
  const { title, description, agent, mode, targetType } = draft.value;
  const {workspace,connection,userId}=props;
  const squads=useRead(useCallback(()=>catalog({workspace:{...workspace,name:workspace.slug},connection,userId},'squads'),[workspace,connection,userId]),45_000,props.invalidation);
  const action = useWorkspaceWrite(props.workspace.id);
  const agents = props.agents?.filter(item => item.callable) ?? [];
  return <View style={styles.form}>
    <Text style={styles.rowTitle}>新建自动化</Text>
    <Text style={styles.body}>名称</Text><TextInput accessibilityLabel="规则名称" {...input} value={title} editable={draft.ready && !action.busy} onChangeText={title => draft.change({ title })} />
    <Text style={styles.body}>执行说明</Text><TextInput accessibilityLabel="执行说明" multiline {...input} style={[input.style, styles.descriptionInput]}
      value={description} editable={draft.ready && !action.busy} onChangeText={description => draft.change({ description })} />
    <Text style={styles.body}>执行方式</Text>
    <View style={styles.actions}>{[['run_only', '运行任务'], ['create_issue', '创建议题']].map(([key, text]) =>
      <Button key={key} title={text} secondary={mode !== key} disabled={!draft.ready || action.busy} onPress={() => draft.change({ mode: key })} />)}</View>
    <Text style={styles.body}>执行智能体</Text>
    <View style={styles.actions}>{agents.map(a => <Button key={a.id} title={a.name} secondary={targetType!=='agent' || agent !== a.id} disabled={!draft.ready || action.busy} onPress={() => draft.change({ agent:a.id,targetType:'agent' })} />)}</View>
    {!!squads.data?.length && <View style={styles.field}><Text style={styles.body}>执行小队</Text><View style={styles.actions}>
      {squads.data.filter(t=>!t.archived).map(t=><Button key={t.id} title={t.name} secondary={targetType!=='squad'||agent!==t.id}
        disabled={!draft.ready||action.busy} onPress={()=>draft.change({agent:t.id,targetType:'squad'})}/>)}</View></View>}
    {!agents.length && <Text style={styles.body}>当前没有可调用的智能体。</Text>}
    {!!draft.error && <Button title={draft.error + ' 重试'} secondary onPress={draft.retry} />}
    <Button title="创建规则" disabled={!draft.ready || !!draft.error || !title.trim() || !(targetType==='squad'?
      squads.data?.some(t=>!t.archived && t.id===agent):agents.some(a=>a.id===agent)) || action.busy}
      onPress={() => void action.run(async live => {
        const sent = await draft.flush();
        if (!live()) return '';
        const created = await createAutomation(props, title, description, agent, mode,targetType);
        await draft.clear(sent);
        if (live()) props.onCreated(created.id);
        return '规则已创建。';
      })} />
    <WriteNotice text={action.notice} />
  </View>;
}

type Command = 'run' | 'toggle' | 'edit' | 'schedule';
function AutomationPanel({ id, refreshList, openAdvanced, ...props }: Props & { id: string; refreshList: () => Promise<unknown>;openAdvanced:()=>void }) {
  const { workspace, connection } = props;
  const scope=useMemo(()=>({workspace:{...workspace,name:workspace.slug},connection,userId:props.userId}),[workspace,connection,props.userId]);
  const [record,setRecord]=useState('');
  const { styles } = useContext(ThemeContext);
  const read = useRead(useCallback(() => automationDetail({ workspace, connection }, id), [workspace, connection, id]), 30_000, props.invalidation);
  const [kind, setKind] = useState<HistoryKind>('runs');
  const [offset, setOffset] = useState(0);
  const [command, setCommand] = useState<{ name: Command; base: Detail; delivery?: string }>();
  const edit = useWorkspaceForm(props, 'automation.edit/' + id, {
    title: command?.base.title ?? '', description: command?.base.description ?? '', updated: command?.base.updated ?? '',
  });
  const schedule = useWorkspaceForm(props, 'automation.schedule/' + id, { cron: '', zone: 'UTC' });
  const { title, description } = edit.value;
  const { cron, zone } = schedule.value;
  const input = useWorkspaceTextStyle(styles.input);
  const action = useWorkspaceWrite(id);
  const history = useRead(useCallback(() => automationHistory({ workspace, connection }, id, kind, offset),
    [workspace, connection, id, kind, offset]), 30_000, props.invalidation, undefined, !!read.data && !read.error);
  const detail = read.error ? undefined : read.data;
  function begin(name: Command, base: Detail, delivery?: string) {
    setCommand({ name, base, delivery });
  }
  async function submit(live: () => boolean) {
    if (!command) throw new AuthError('sessionChange');
    const { name, base, delivery } = command;
    if (name === 'run') {
      setCommand(undefined);
      const storage = props.storageFor('automation.' + dispatchKey(props.origin, props.userId, workspace.id, id + '/' + (delivery ?? 'run')));
      const result = await triggerAutomation(props, id, delivery, storage, randomUUID, live);
      return (delivery ? '投递重放' : '本次运行') + ' · ' + label(result);
    }
    if (name === 'schedule') {
      const sent = await schedule.flush();
      const current = await automationDetail(props, id);
      if (!current.writable) throw new AuthError('forbidden');
      if (!live()) return '';
      const result = object(await connection.request('/api/autopilots/' + id + '/triggers', 'POST', workspace.slug,
        { kind: 'schedule', cron_expression: cron.trim(), timezone: zone.trim() }));
      if (result.autopilot_id !== id || result.kind !== 'schedule' || !result.id) throw new AuthError('protocol');
      await schedule.clear(sent);
      if (live()) setCommand(undefined);
      return '定时触发器已创建。';
    }
    if (name === 'edit') {
      const sent = await edit.flush();
      await editAutomation(props, { ...base, updated: edit.value.updated }, { title: title.trim(), description }, live);
      await edit.clear(sent);
    }
    else await editAutomation(props, base, { status: base.status === 'active' ? 'paused' : 'active' }, live);
    if (live()) setCommand(undefined);
    return '规则已更新。';
  }
  return <View style={styles.form}>
    <ReadStatus {...read} label="规则详情" onRefresh={() => void read.refresh()} />
    {detail && <>
      <Text accessibilityRole="header" style={styles.detailTitle}>{detail.title}</Text>
      <Text style={styles.rowCaption}>{label(detail.status)} · {detail.mode === 'create_issue' ? '创建议题' : '运行任务'}</Text>
      {!!detail.description && <ReadingBody source={detail.description} item={'automation-'+id} label="自动化说明" />}
      {!!detail.reason && <Text style={styles.body}>{detail.reason}</Text>}
      <Button title="自动化高级设置" secondary onPress={openAdvanced}/>
      {detail.triggers.map(t => <View style={styles.field} key={t.id}>
        <Text style={styles.rowTitle}>{t.label || label(t.kind)} · {t.enabled ? '启用' : '停用'}</Text>
        {!!t.cron && <Text selectable style={styles.body}>{t.cron} · {t.zone}</Text>}
        {!!t.next && <Text style={styles.rowCaption}>下次 {readableDate(t.next)}</Text>}
      </View>)}
      {detail.writable && <View style={styles.actions}>
        {detail.status === 'active' && <Button title="运行一次" icon={Play} disabled={action.busy} onPress={() => begin('run', detail)} />}
        <Button title="编辑规则" icon={Pencil} secondary disabled={action.busy} onPress={() => begin('edit', detail)} />
        <Button icon={detail.status === 'active' ? Pause : Play} danger={detail.status === 'active'} title={detail.status === 'active' ? '暂停自动化' : '启用自动化'} secondary disabled={action.busy} onPress={() => begin('toggle', detail)} />
        <Button title="添加定时触发器" icon={CalendarPlus} secondary disabled={action.busy} onPress={() => begin('schedule', detail)} />
      </View>}
      {detail.writable && command && !command.delivery && <View style={styles.field}>
        {command.name === 'edit' ? <>
          <Text style={styles.body}>规则名称</Text><TextInput accessibilityLabel="规则名称" {...input} value={title} editable={edit.ready && !action.busy} onChangeText={title => edit.change({ title })} />
          <Text style={styles.body}>执行说明</Text><TextInput accessibilityLabel="执行说明" multiline {...input} style={[input.style, styles.descriptionInput]}
            value={description} editable={edit.ready && !action.busy} onChangeText={description => edit.change({ description })} />
          {edit.value.updated !== detail.updated && <><Text style={styles.notice}>规则已变更。上方显示最新名称和说明，草稿保留在编辑框中。</Text>
            <Button title="已核对最新规则，保留我的修改" secondary disabled={!edit.ready || action.busy} onPress={() => edit.change({ updated: detail.updated })} /></>}
          {!!edit.error && <Button title={edit.error + ' 重试'} secondary onPress={edit.retry} />}
        </> : command.name === 'schedule' ? <>
          <Text style={styles.body}>Cron 表达式</Text><TextInput accessibilityLabel="Cron 表达式" {...input} value={cron} editable={schedule.ready && !action.busy} autoCapitalize="none" onChangeText={cron => schedule.change({ cron })} />
          <Text style={styles.body}>时区</Text><TextInput accessibilityLabel="时区" {...input} value={zone} editable={schedule.ready && !action.busy} autoCapitalize="none" onChangeText={zone => schedule.change({ zone })} />
          {!!schedule.error && <Button title={schedule.error + ' 重试'} secondary onPress={schedule.retry} />}
        </> : <Text style={styles.body}>{command.name === 'toggle' ? '确认更改规则的启用状态？'
          : command.delivery ? '再次处理这条投递？这可能触发新的运行。' : '按当前规则调度一次运行？这可能创建议题或启动任务。'}</Text>}
        <View style={styles.actions}><Button danger={command.name === 'toggle' && detail.status === 'active'} title="确认操作" icon={Check} disabled={action.busy || command.name === 'edit' && (!title.trim() || !edit.ready || !!edit.error || edit.value.updated !== detail.updated) ||
          command.name === 'schedule' && (!schedule.ready || !!schedule.error || !cron.trim() || !zone.trim())} onPress={() => void action.run(submit,
          async () => Promise.all([read.refresh(), refreshList(), history.refresh()]))} />
          <Button title="取消" icon={X} secondary disabled={action.busy} onPress={() => setCommand(undefined)} /></View>
      </View>}
      <WriteNotice text={action.notice} />
      <View style={styles.actions}>{(['runs', 'deliveries'] as const).map(key => <Button key={key} icon={key === 'runs' ? History : Send} title={key === 'runs' ? '运行历史' : '投递历史'}
        secondary={kind !== key} onPress={() => { setKind(key); setOffset(0); setCommand(undefined); }} />)}</View>
      <ReadStatus {...history} label={kind === 'runs' ? '运行历史' : '投递历史'} onRefresh={() => void history.refresh()} />
      {!history.error && history.data && <>
        {!history.data.items.length && <Text style={styles.body}>暂无记录。</Text>}
        {history.data.items.map(item => <View style={styles.discussionEntry} key={item.id}>
          <Text style={styles.rowTitle}>{label(item.status)} · {label(item.source)}</Text>
          <Text style={styles.rowCaption}>{readableDate(item.time)}</Text>
          {!!item.reason && <Text style={styles.body}>{item.reason}</Text>}
          <Button title={record===kind+item.id?'收起记录详情':'查看记录详情'} secondary expanded={record===kind+item.id}
            onPress={()=>setRecord(record===kind+item.id?'':kind+item.id)}/>
          {record===kind+item.id && <AutomationRecordDetail scope={scope} id={id} kind={kind} item={item.id}/>}
          {detail.writable && detail.status === 'active' && item.replayable && (command?.delivery === item.id ? <View style={styles.field}>
            <Text style={styles.body}>再次处理这条投递？这可能触发新的运行。</Text>
            <View style={styles.actions}><Button title="确认重放" disabled={action.busy} onPress={() => void action.run(submit, history.refresh)} />
              <Button title="取消" icon={X} secondary onPress={() => setCommand(undefined)} /></View>
          </View> : <Button title="重放这条投递" secondary disabled={action.busy} onPress={() => begin('run', detail, item.id)} />)}
        </View>)}
        <View style={styles.actions}>
          {offset > 0 && <Button title="上一页" secondary onPress={() => setOffset(Math.max(0, offset-historyPageSize))} />}
          {offset + historyPageSize < history.data.total && <Button title="下一页" secondary onPress={() => setOffset(offset + historyPageSize)} />}
        </View>
      </>}
    </>}
  </View>;
}
