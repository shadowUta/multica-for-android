import { useCallback, useContext, useMemo, useState } from 'react';
import { AppState, View } from 'react-native';
import { CollaborationIssuePicker } from './CollaborationIssuePicker';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { applyLink, collaborationMember, labelState, planLink, relationshipState, setIssueLabel, setSubscription,
  subscriptionState, type CollaborationScope, type LinkAction, type LinkPlan } from './issueCollaboration';
import { getIssue } from './issues';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';

type Props = CollaborationScope & { invalidation:number; invalidate:() => void; openIssue?:(id:string,project:string|null)=>void };
const linkNames = {
  parent:'设置父议题',child:'关联已有子议题',detachParent:'解除父议题',blocker:'添加阻塞本议题的议题',
  blocking:'设置本议题阻塞的议题',removeBlocker:'移除阻塞关系',removeBlocking:'移除阻塞关系',duplicate:'标记为重复议题',
} as const;
export function IssueCollaborationPanel(props: Props) {
  const { styles } = useContext(ThemeContext);
  const [panel,setPanel] = useState<'relations'|'labels'|'subscriptions'>();
  const [open,setOpen] = useState(false);
  const { workspace, connection, issueId, projectId, userId } = props;
  const scope = useMemo(() => ({ workspace, connection, issueId, projectId, userId }),
    [workspace, connection, issueId, projectId, userId]);
  return <View style={styles.form}>
    <Button secondary title={open ? '收起议题协作' : '议题协作'} expanded={open}
      onPress={() => { setOpen(!open); if (!panel) setPanel('relations'); }} />
    {open && <>
      <View style={styles.actions}>
        {([['relations','议题关系'],['labels','议题标签'],['subscriptions','通知订阅']] as const).map(([id,title]) =>
          <Button key={id} secondary={panel !== id} title={title} onPress={() => setPanel(id)} />)}
      </View>
      {panel === 'relations' ? <Relations {...props} scope={scope}/> : panel === 'labels' ? <Labels {...props} scope={scope}/> :
        <Subscribers {...props} scope={scope}/>}
    </>}
  </View>;
}
type ScopedProps = Props & { scope:CollaborationScope };

function Relations({ scope, invalidation, invalidate, openIssue }: ScopedProps) {
  const { styles } = useContext(ThemeContext);
  const read = useCallback(async () => {
    await collaborationMember(scope);
    const state = await relationshipState(scope);
    let parentName = '';
    if (state.parent) {
      try {
        const parent = await getIssue(scope.connection,scope.workspace,state.parent);
        parentName = parent.identifier + ' · ' + parent.title;
      } catch { /* Parent may reside in a project the viewer cannot open. */ }
    }
    return { ...state,parentName };
  }, [scope]);
  const snapshot = useForegroundRead(read, 30_000, invalidation);
  const [mode,setMode] = useState<LinkAction>();
  const [plan,setPlan] = useState<LinkPlan>();
  const action = useWorkspaceWrite(scope.issueId);
  const data = !snapshot.error && snapshot.data;
  function prepare(kind:LinkAction, id?:string) {
    void action.run(async live => {
      const next = await planLink(scope,kind,id);
      if (live()) setPlan(next);
      return '';
    }, snapshot.refresh);
  }
  function navigate(id:string) {
    void action.run(async live => {
      const target = await getIssue(scope.connection,scope.workspace,id);
      await collaborationMember(scope);
      if (live()) openIssue?.(id,target.projectId ?? null);
      return '';
    });
  }
  return <View style={styles.field}>
    <ReadStatus {...snapshot} label="议题关系" onRefresh={() => void snapshot.refresh()} />
    {data && <>
      {data.parent && <View style={styles.field}>
        <Text style={styles.body}>父议题 · {data.parentName || '当前不可查看'}</Text>
        {!!data.parentName && openIssue && <Button title="打开父议题" secondary disabled={action.busy} onPress={() => navigate(data.parent)} />}
        <Button title="解除父议题" secondary danger disabled={action.busy} onPress={() => prepare('detachParent')} />
      </View>}
      {([['blockedBy','受以下议题阻塞','removeBlocker'],['blocking','本议题阻塞','removeBlocking']] as const).map(([key,label,kind]) =>
        <View key={key} style={styles.field}>
          <Text style={styles.label}>{label}</Text>
          {!data[key].length && <Text style={styles.body}>无</Text>}
          {data[key].map(row => <View key={row.id} style={styles.field}>
            <Text style={styles.body}>{row.identifier} · {row.title}{row.closed ? '（已关闭）' : ''}{row.implicit ? '（阶段依赖）' : ''}</Text>
            <View style={styles.actions}>
              {openIssue && <Button title={'打开 ' + row.identifier} secondary disabled={action.busy} onPress={() => navigate(row.id)} />}
              {!row.implicit && <Button title={'解除与 ' + row.identifier + ' 的阻塞'} secondary danger disabled={action.busy}
                onPress={() => prepare(kind,row.id)} />}
            </View>
          </View>)}
        </View>)}
      {!plan && <View style={styles.actions}>{(['parent','child','blocker','blocking','duplicate'] as const).map(kind =>
        <Button key={kind} title={linkNames[kind]} secondary={kind !== mode} disabled={action.busy}
          onPress={() => setMode(kind === mode ? undefined : kind)} />)}</View>}
      {mode && !plan && <CollaborationIssuePicker scope={scope} exclude={scope.issueId} disabled={action.busy} select={v => prepare(mode,v.id)} />}
      {plan && <View style={styles.confirmation}>
        <Text style={styles.label}>{linkNames[plan.action]}</Text>
        <Text style={styles.body}>{plan.source.identifier} · {plan.source.title}</Text>
        {plan.target && <Text style={styles.body}>目标 · {plan.target.identifier} · {plan.target.title}</Text>}
        {plan.action === 'duplicate' && <Text style={styles.notice}>源议题将进入「已取消」状态，并指向原议题。以后更改状态可解除重复标记。</Text>}
        {plan.previousParent && (plan.action === 'child' || plan.action === 'parent') &&
          <Text style={styles.notice}>这将替换源议题现有的父议题。</Text>}
        <View style={styles.actions}>
          <Button title="确认修改关系" danger={plan.action === 'duplicate' || plan.action.startsWith('remove') || plan.action === 'detachParent'}
            disabled={action.busy} onPress={() => void action.run(async live => {
              await applyLink(scope,plan,() => live() && AppState.currentState === 'active');
              if (live()) { setPlan(undefined); setMode(undefined); invalidate(); }
              return '已核对议题关系。';
            }, snapshot.refresh)} />
          <Button title="取消修改关系" secondary danger disabled={action.busy} onPress={() => { setPlan(undefined); setMode(undefined); }} />
        </View>
      </View>}
    </>}
    <WriteNotice text={action.notice}/>
  </View>;
}

function Labels({ scope, invalidation }: ScopedProps) {
  const { styles } = useContext(ThemeContext);
  const action = useWorkspaceWrite(scope.issueId);
  const read = useCallback(() => labelState(scope), [scope]);
  const snapshot = useForegroundRead(read, 30_000, invalidation);
  const data = !snapshot.error && snapshot.data;
  const [expanded,setExpanded] = useState(false);
  return <View style={styles.field}>
    <ReadStatus {...snapshot} label="议题标签" onRefresh={() => void snapshot.refresh()} />
    {data && <>
      <Text style={styles.body}>{data.assigned.map(v => v.name).join('、') || '尚未添加标签。'}</Text>
      <Button title={expanded ? '收起标签选择' : '修改标签'} secondary expanded={expanded} onPress={() => setExpanded(!expanded)} />
      {expanded && !data.available.length && <Text style={styles.body}>工作区暂无议题标签。</Text>}
      {expanded && data.available.map(item => {
        const assigned = data.assigned.some(v => v.id === item.id);
        return <Button key={item.id} secondary danger={assigned} title={(assigned ? '移除 ' : '添加 ') + item.name}
          disabled={action.busy} onPress={() => void action.run(async live => {
            await setIssueLabel(scope,item.id,!assigned,() => live() && AppState.currentState === 'active');
            return '议题标签已更新。';
          },snapshot.refresh)} />;
      })}
    </>}
    <WriteNotice text={action.notice}/>
  </View>;
}

function Subscribers({ scope, invalidation }: ScopedProps) {
  const { styles } = useContext(ThemeContext);
  const action = useWorkspaceWrite(scope.issueId);
  const read = useCallback(async () => ({
    subscribers: await subscriptionState(scope), directory: (await collaborationMember(scope)).names,
  }),[scope]);
  const snapshot = useForegroundRead(read, 30_000, invalidation);
  const data = !snapshot.error && snapshot.data;
  const [expand,setExpand] = useState(false);
  const [confirm,setConfirm] = useState<{ id:string; name:string; subscribe:boolean }>();
  return <View style={styles.field}>
    <ReadStatus {...snapshot} label="通知订阅" onRefresh={() => void snapshot.refresh()} />
    {data && <>
      <Text style={styles.body}>{data.subscribers.map(v => v.name + (v.reason === 'project' ? '（订阅自项目）' : '')).join('、') || '尚无订阅者。'}</Text>
      <Button title={expand ? '收起订阅者' : '管理订阅者'} secondary expanded={expand} onPress={() => setExpand(!expand)} />
      {[...data.directory].filter(([id]) => id === scope.userId || expand).map(([id,name]) => {
        const subscribed = data.subscribers.some(v => v.id === id && v.type === 'member');
        const label = id === scope.userId ? '我的订阅' : name;
        return <Button key={id} secondary danger={subscribed} disabled={action.busy}
          title={(subscribed ? '取消' : '订阅') + (id === scope.userId && !subscribed ? '此议题' : label)}
          onPress={() => setConfirm({id,name,subscribe:!subscribed})} />;
      })}
      {confirm && <View style={styles.confirmation}>
        <Text style={styles.body}>{confirm.name} 将{confirm.subscribe ? '接收' : '取消'}此议题的通知。</Text>
        <View style={styles.actions}>
          <Button title="确认订阅变更" danger={!confirm.subscribe} disabled={action.busy} onPress={() => void action.run(async live => {
            await setSubscription(scope,confirm.id,confirm.subscribe,() => live() && AppState.currentState === 'active');
            if (live()) setConfirm(undefined);
            return '已核对订阅状态。';
          },snapshot.refresh)} />
          <Button title="返回订阅列表" secondary disabled={action.busy} onPress={() => setConfirm(undefined)} />
        </View>
      </View>}
    </>}
    <WriteNotice text={action.notice}/>
  </View>;
}
