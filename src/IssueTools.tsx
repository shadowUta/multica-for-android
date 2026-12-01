import { useCallback, useContext, useState } from 'react';
import { Linking, TextInput, View } from 'react-native';
import { AuthError, object } from './auth';
import { Button, ReadStatus, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { issueToolsPath, issueWakeups, linkedPullRequests, pathId, quickActions, renderQuickAction, runQuickAction,
  verifyWakeup, wakeupRuns, type IssueToolsScope, type Wakeup } from './issueToolRequests';
import { ReadingBody } from './ReadingBody';
import { useRead } from './useRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';
import type { Agent } from './workspaces';

const labels: Record<string, string> = { open: '开放', closed: '已关闭', draft: '草稿', merged: '已合并',
  success: '通过', failure: '失败', error: '出错', pending: '等待中', expected: '等待上报', none: '暂无检查',
  unavailable: '尚无检查数据', completed: '已完成', running: '运行中', failed: '失败', queued: '已排队',
  coalesced: '已并入排队任务', deferred: '已延后', blocked: '调度受阻', at: '定时', interval: '间隔',
  event: '事件', cron: '计划' };
export function stateLabel(state: string) { return labels[state] ?? state; }
export function readableDate(raw: string) {
  const date = new Date(raw);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : '';
}
type Props = IssueToolsScope & { invalidation: number; verify: () => Promise<void>; agents?: Agent[]; invalidate: () => void };
type Panel = 'pr' | 'quick' | 'wakeup';
const sections: [Panel, string][] = [['pr', '关联 PR'], ['quick', '快捷操作'], ['wakeup', '议题唤醒']];

export function IssueTools(props: Props) {
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<Panel>('pr');
  const { styles } = useContext(ThemeContext);
  return <View style={styles.field}>
    <Button title={open ? '收起议题工具' : '议题工具'} secondary expanded={open} onPress={() => setOpen(!open)} />
    {open && <View style={styles.form}>
      <View style={styles.actions}>{sections.map(([id, name]) => <Button key={id} title={name} secondary={panel !== id}
        onPress={() => setPanel(id)} />)}</View>
      {panel === 'pr' ? <PullRequests {...props} /> : panel === 'quick' ? <QuickActions {...props} /> : <Wakeups {...props} />}
    </View>}
  </View>;
}

function PullRequests(props: Props) {
  const { workspace, connection, issueId, userId, invalidation, verify } = props;
  const { styles } = useContext(ThemeContext);
  const read = useRead(useCallback(() => linkedPullRequests({ workspace, connection, issueId, userId }),
    [workspace, connection, issueId, userId]), 60_000, invalidation, verify);
  const action = useWorkspaceWrite(issueId);
  return <View style={styles.form}>
    <ReadStatus {...read} label="关联 PR" onRefresh={() => void read.refresh()} />
    {!read.error && read.data?.length === 0 && <Text style={styles.body}>暂无可显示的关联 PR。</Text>}
    {!read.error && read.data?.map(pr => <View style={styles.field} key={pr.id}>
      <Text style={styles.rowTitle}>{pr.title}</Text>
      <Text selectable style={styles.rowCaption}>{pr.repository} · {stateLabel(pr.state)}</Text>
      <Text style={styles.body}>检查 · {stateLabel(pr.checks)}{pr.stale && '（快照较早）'}</Text>
      {!!pr.fetched && <Text style={styles.rowCaption}>{readableDate(pr.fetched)}</Text>}
      {!!pr.url && <Button title="打开代码托管页" secondary disabled={action.busy} onPress={() => void action.run(async live => {
        await verify();
        const current = await linkedPullRequests(props);
        if (!current.some(row => row.id === pr.id && row.url === pr.url)) throw new AuthError('missing');
        if (live()) await Linking.openURL(pr.url);
        return '';
      })} />}
    </View>)}
    <WriteNotice text={action.notice} />
  </View>;
}

function QuickActions(props: Props) {
  const { workspace, connection, issueId, userId, verify, invalidation } = props;
  const { styles } = useContext(ThemeContext);
  const read = useRead(useCallback(() => quickActions({ workspace, connection, issueId, userId }),
    [workspace, connection, issueId, userId]), 30_000, invalidation, verify);
  const [preview, setPreview] = useState<{ id: string; text: string }>();
  const action = useWorkspaceWrite(issueId);
  return <View style={styles.form}>
    <ReadStatus {...read} label="快捷操作" onRefresh={() => void read.refresh()} />
    {!read.error && read.data?.length === 0 && <Text style={styles.body}>暂无可用的快捷操作。</Text>}
    {!read.error && read.data?.map(item => <View style={styles.field} key={item.id}>
      <Text style={styles.rowTitle}>{item.title}</Text>
      <Text style={styles.rowCaption}>{item.targeted ? '评论并调度' + (item.target ? ' · ' + item.target : '智能体') : '发布评论'}</Text>
      {preview?.id === item.id && item.enabled ? <>
        <ReadingBody source={preview.text} label="将发布的评论" />
        <View style={styles.actions}><Button title={item.targeted ? '确认发布并调度' : '确认发布评论'} disabled={action.busy} onPress={() => void action.run(async live => {
          const approved = preview.text;
          setPreview(undefined);
          await verify();
          if (!live()) return '';
          const outcomes = await runQuickAction(props, item.id, approved, live);
          if (live()) props.invalidate();
          return '评论已发布。' + outcomes.map(stateLabel).join('、');
        })} /><Button title="取消" secondary disabled={action.busy} onPress={() => setPreview(undefined)} /></View>
      </> : <Button title="预览操作" secondary disabled={!item.enabled || action.busy} onPress={() => void action.run(async live => {
        setPreview(undefined);
        const text = await renderQuickAction(props, item.id);
        await verify();
        if (live()) setPreview({ id: item.id, text });
        return '';
      })} />}
    </View>)}
    <WriteNotice text={action.notice} />
  </View>;
}

function Wakeups(props: Props) {
  const { workspace, connection, issueId, userId, invalidation, verify } = props;
  const { styles } = useContext(ThemeContext);
  const read = useRead(useCallback(() => issueWakeups({ workspace, connection, issueId, userId }),
    [workspace, connection, issueId, userId]), 30_000, invalidation, verify);
  const [create, setCreate] = useState(false);
  return <View style={styles.form}>
    <ReadStatus {...read} label="唤醒规则" onRefresh={() => void read.refresh()} />
    {!read.error && read.data && <>
      {!read.data.length && <Text style={styles.body}>此议题暂无可见的唤醒规则。</Text>}
      {read.data.map(rule => <WakeupRow key={rule.id + '/' + rule.revision} {...props} rule={rule} refresh={read.refresh} />)}
      <Button title={create ? '收起新规则' : '新建定时唤醒'} secondary onPress={() => setCreate(!create)} />
      {create && <CreateWakeup {...props} refresh={read.refresh} />}
    </>}
  </View>;
}

function CreateWakeup(props: Props & { refresh: () => Promise<unknown> }) {
  const { styles } = useContext(ThemeContext);
  const input = useWorkspaceTextStyle(styles.input);
  const [agent, setAgent] = useState('');
  const [minutes, setMinutes] = useState('30');
  const [instruction, setInstruction] = useState('');
  const action = useWorkspaceWrite(props.issueId);
  const choices = props.agents?.filter(row => row.callable) ?? [];
  const duration = Number(minutes);
  return <View style={styles.field}>
    <Text style={styles.rowTitle}>唤醒智能体</Text>
    {!choices.length && <Text style={styles.body}>当前没有可调用的智能体。</Text>}
    <View style={styles.actions}>{choices.map(a => <Button key={a.id} title={a.name} secondary={agent !== a.id}
      disabled={action.busy} onPress={() => setAgent(a.id)} />)}</View>
    <Text style={styles.body}>等待时间（分钟）</Text>
    <TextInput accessibilityLabel="等待时间（分钟）" {...input} keyboardType="number-pad" value={minutes} onChangeText={setMinutes} />
    <Text style={styles.body}>到时执行的指令</Text>
    <TextInput accessibilityLabel="唤醒指令" multiline {...input} style={[input.style, styles.descriptionInput]} value={instruction} onChangeText={setInstruction} />
    <Button title="创建一次性唤醒" disabled={action.busy || !choices.some(a => a.id === agent) || !instruction.trim() ||
      !Number.isInteger(duration) || duration < 1 || duration > 525600} onPress={() => void action.run(async live => {
      await props.verify();
      if (!live()) return '';
      const record = object(await props.connection.request(issueToolsPath(props) + '/wakeups', 'POST', props.workspace.slug,
        { agent_id: agent, kind: 'at', mode: 'once', after_seconds: duration * 60, instruction: instruction.trim() }));
      pathId(record.id);
      if (record.workspace_id !== props.workspace.id || record.issue_id !== props.issueId || record.agent_id !== agent) throw new AuthError('protocol');
      if (live()) setInstruction('');
      return '已创建一次性唤醒。';
    }, props.refresh)} />
    <WriteNotice text={action.notice} />
  </View>;
}

function WakeupRow(props: Props & { rule: Wakeup; refresh: () => Promise<unknown> }) {
  const { styles } = useContext(ThemeContext);
  const { rule, workspace, connection, issueId, userId, verify } = props;
  const [history, setHistory] = useState(false);
  const [confirm, setConfirm] = useState<'trigger' | 'enable' | 'disable' | 'instruction'>();
  const [instruction, setInstruction] = useState(rule.instruction);
  const [delay, setDelay] = useState('30');
  const setNextTime = confirm === 'enable' && rule.kind === 'at';
  const validDelay = Number.isInteger(Number(delay)) && Number(delay) > 0 && Number(delay) <= 525600;
  const input = useWorkspaceTextStyle(styles.input);
  const action = useWorkspaceWrite(rule.id);
  const runs = useRead(useCallback(() => wakeupRuns({ workspace, connection, issueId, userId }, rule),
    [workspace, connection, issueId, userId, rule]), 30_000, props.invalidation, verify, history);
  const agent = props.agents?.find(a => a.id === rule.agent)?.name ?? rule.agentName;
  return <View style={styles.form}>
    <Text style={styles.rowTitle}>{agent || '智能体唤醒'} · {stateLabel(rule.kind)}</Text>
    <Text style={styles.rowCaption}>{rule.enabled ? '已启用' : '已暂停'}{rule.next && ' · ' + readableDate(rule.next)}</Text>
    <ReadingBody source={rule.instruction} item={'wakeup-' + rule.id} label="唤醒指令" />
    <View style={styles.actions}>
      <Button title={history ? '收起运行历史' : '运行历史'} secondary onPress={() => setHistory(!history)} />
      <Button title="编辑指令" secondary disabled={action.busy} onPress={() => { setInstruction(rule.instruction); setConfirm('instruction'); }} />
      <Button title={rule.enabled ? '暂停规则' : '启用规则'} secondary disabled={action.busy} onPress={() => setConfirm(rule.enabled ? 'disable' : 'enable')} />
      {rule.enabled && <Button title="立即唤醒" secondary disabled={action.busy} onPress={() => setConfirm('trigger')} />}
    </View>
    {confirm && <View style={styles.field}>
      {confirm === 'instruction' ? <TextInput accessibilityLabel="修改唤醒指令" {...input} style={[input.style, styles.descriptionInput]} multiline value={instruction} onChangeText={setInstruction} />
        : <Text style={styles.body}>{confirm === 'trigger' ? '立即请求一次唤醒。服务会根据规则调度智能体。'
          : confirm === 'enable' ? '重新启用这条规则？' : '暂停这条规则？'}</Text>}
      {setNextTime && <><Text style={styles.body}>重新启用后等待的分钟数</Text>
        <TextInput accessibilityLabel="重新启用后等待的分钟数" {...input} keyboardType="number-pad" value={delay} onChangeText={setDelay} /></>}
      <View style={styles.actions}><Button title="确认" disabled={action.busy || confirm === 'instruction' && !instruction.trim() || setNextTime && !validDelay} onPress={() => void action.run(async live => {
        const command = confirm;
        setConfirm(undefined);
        await verify();
        await verifyWakeup(props, rule);
        if (!live()) return '';
        const path = issueToolsPath(props) + '/wakeups/' + rule.id + '/' + command;
        const body = command === 'instruction' ? { instruction: instruction.trim(), expected_instruction: rule.instruction, revision: rule.revision }
          : command === 'enable' ? { revision: rule.revision, rearm: true,
            ...(setNextTime ? { at: new Date(Date.now() + Number(delay) * 60_000).toISOString() } : {}) } : undefined;
        await connection.request(path, command === 'instruction' ? 'PATCH' : 'POST', workspace.slug, body);
        if (command === 'trigger' && live()) { setHistory(true); void runs.refresh(); }
        return command === 'trigger' ? '服务已接受唤醒请求，可在运行历史核对。' : '唤醒规则已更新。';
      }, props.refresh)} /><Button title="取消" secondary onPress={() => setConfirm(undefined)} /></View>
    </View>}
    <WriteNotice text={action.notice} />
    {history && <View style={styles.field}>
      <ReadStatus {...runs} label="唤醒运行历史" onRefresh={() => void runs.refresh()} />
      {!runs.error && runs.data?.length === 0 && <Text style={styles.body}>暂无运行记录。</Text>}
      {!runs.error && runs.data?.map(run => <View style={styles.field} key={run.id}>
        <Text style={styles.rowTitle}>{stateLabel(run.status)} · {readableDate(run.date)}</Text>
        {!!run.note && <ReadingBody source={run.note} item={'checkin-' + run.id} label="运行记录" />}
      </View>)}
    </View>}
  </View>;
}
