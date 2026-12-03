import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from 'expo-crypto';
import { Field } from './AdminForm';
import { BuilderConfig } from './BuilderConfig';
import { AuthError } from './auth';
import { builderDirectory, builderRuntimes, builderSessions, builderTranscript, changeBuilderRuntime, closeBuilder,
  persistBuilderDraft, startBuilder, type BuilderSession } from './agentBuilder';
import { applyBuilderProposal, builderInput, builderMessageText, builderProposal, storedBuilderDraft, type BuilderDraft,
  type BuilderOptions, type BuilderRuntime } from './agentBuilderProtocol';
import { readAgentModelCatalog } from './agentModelCatalog';
import { AgentWriteUncertain, createConfiguredAgent, dismissAgentCreation, readAgentCreation, recoverAgentCreation,
  type AgentSettingsScope } from './agentSettings';
import { chatMessageLimit, makeChatDelivery } from './chatDelivery';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { dispatchKey } from './dispatch';
import { ReadingBody } from './ReadingBody';
import type { SessionStorage } from './session';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceForm } from './useWorkspaceForm';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';

type Context = AgentSettingsScope & { origin: string; storageFor: (key: string) => SessionStorage };
type Props = {
  scope: Context; invalidation: number; onCreated: (id: string) => void; onBack: () => void;
  seed?: { runtimeId: string; draft: BuilderDraft };
};
const hash = (id: string, body: string) => digestStringAsync(CryptoDigestAlgorithm.SHA256, id + ':' + body);
const active = () => AppState.currentState === 'active';

export function AgentBuilderScreen(props: Props) {
  const { styles } = useContext(ThemeContext);
  const { scope, invalidation } = props;
  const [session, setSession] = useState<BuilderSession>();
  const [device, setDevice] = useState(props.seed?.runtimeId ?? '');
  const load = useCallback(async () => {
    const [runtimes, sessions] = await Promise.all([builderRuntimes(scope), builderSessions(scope)]);
    return { runtimes, sessions };
  }, [scope]);
  const page = useForegroundRead(load, 20_000, invalidation);
  const action = useWorkspaceWrite(scope.workspace.id);
  if (session) return <BuilderRoom key={session.id} {...props} sessionId={session.id}
    leave={() => { setSession(undefined); void page.refresh(); }} />;
  const selected = page.data?.runtimes.find(item => item.id === device);
  return <View style={styles.form}>
    <Button title="返回手动创建" secondary onPress={props.onBack} disabled={action.busy} />
    <ReadStatus {...page} label="AI 创建助手" heading="AI 辅助创建" onRefresh={() => void page.refresh()} />
    {page.data && <>
      <Text style={styles.body}>选择运行助手的设备，再描述你需要的智能体。完成配置后可审阅并创建。</Text>
      <Text style={styles.label}>在线运行设备</Text>
      {page.data.runtimes.map(item => <Button key={item.id} secondary={item.id !== device}
        title={item.name + ' · ' + item.provider} disabled={action.busy} onPress={() => setDevice(item.id)} />)}
      {!page.data.runtimes.length && <Text style={styles.notice}>没有可用于创建助手的在线设备。请连接本机运行设备或选择获授权的远程设备。</Text>}
      <Button title="开始创建会话" disabled={!selected || action.busy} onPress={() => void action.run(async live => {
        if (!selected) throw new AuthError('forbidden');
        let draft = props.seed?.draft;
        if (draft && props.seed?.runtimeId !== selected.id) draft = {
          ...draft, model: '', thinking_level: '', service_tier: '', qoder_agent_id: '',
        };
        const started = await startBuilder(scope, selected.id, () => live() && active(), draft);
        if (live()) setSession(started);
        return '';
      }, page.refresh)} />
      {!!page.data.sessions.length && <Text style={styles.label}>未完成的创建会话</Text>}
      {page.data.sessions.map(item => <Button key={item.id} title={'继续 · ' + (item.draft.name || item.last.slice(0, 46) || item.title || '创建会话')}
        secondary disabled={action.busy} onPress={() => setSession(item)} />)}
    </>}
    <WriteNotice text={action.notice} />
  </View>;
}

function BuilderRoom({ scope, sessionId, invalidation, onCreated, leave }: Props & { sessionId: string; leave: () => void }) {
  const { styles } = useContext(ThemeContext);
  const [edit, setEdit] = useState(false);
  const [review, setReview] = useState('');
  const [switching, setSwitching] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [dismiss, setDismiss] = useState(false);
  const [created, setCreated] = useState('');
  const [visible, setVisible] = useState(8);
  const composer = useWorkspaceForm(scope, 'builder.message/' + sessionId, { request: '', wire: '' });
  const form = useWorkspaceForm(scope, 'builder.settings/' + sessionId, { json: '', base: '', runtime: '' });
  const attempt = useMemo(() => {
    const key = 'agent.builder.' + dispatchKey(scope.origin, scope.userId, scope.workspace.id, sessionId);
    return { key, storage: scope.storageFor(key),
      digest: (input: string) => digestStringAsync(CryptoDigestAlgorithm.SHA256, input) };
  }, [scope, sessionId]);
  // The protocol envelope includes all model, member and skill catalogues in addition to the author's message.
  const delivery = useMemo(() => makeChatDelivery({ ...scope, sessionId }, Infinity), [scope, sessionId]);
  const read = useCallback(async () => {
    const [history, pending, creating, completedId] = await Promise.all([
      builderTranscript(scope, sessionId), delivery.load(), readAgentCreation(attempt), scope.storageFor(attempt.key + '.completed').read(),
    ]);
    if (completedId && !/^[a-zA-Z0-9_-]+$/.test(completedId)) throw new AuthError('storage');
    return { ...history, pendingSends: pending, creating, completedId };
  }, [scope, sessionId, delivery, attempt]);
  const readOptions = useCallback(async () => {
    const [runtimes, directory] = await Promise.all([builderRuntimes(scope), builderDirectory(scope)]);
    return { runtimes, ...directory };
  }, [scope]);
  const room = useForegroundRead(read, 5000, invalidation);
  const directory = useForegroundRead(readOptions, 30_000, invalidation);
  const data = room.data;
  const saved = data?.session.draft;
  const runtime = directory.data?.runtimes.find(r => r.id === data?.session.runtimeId);
  const runtimeId = runtime?.id;
  const provider = runtime?.provider;
  const [models, setModels] = useState<{ runtimeId: string; values: BuilderOptions['models'] }>();
  const [modelTry, retryModels] = useState(0);
  useEffect(() => {
    if (!runtimeId || !provider) return;
    let alive = true;
    const current = () => alive && active();
    void readAgentModelCatalog(scope, runtimeId, current).then(result => {
      if (current()) setModels({ runtimeId, values: result.models.map(m => ({ id: m.id, label: m.label, provider })) });
    }, () => { if (current()) setModels({ runtimeId, values: null }); });
    return () => { alive = false; };
  }, [scope, runtimeId, provider, modelTry]);
  const options: BuilderOptions = {
    models: runtimeId && models?.runtimeId === runtimeId ? models.values : null,
    members: directory.data?.members ?? [], skills: directory.data?.skills ?? [],
  };
  const action = useWorkspaceWrite(sessionId);
  const json = form.value.json;
  const local = useMemo(() => {
    try { return json ? storedBuilderDraft(JSON.parse(json)) : undefined; } catch { return undefined; }
  }, [json]);
  const invalidLocal = !!json && !local;
  const draft = local ?? saved;
  const base = saved ? JSON.stringify(saved) : '';
  const stale = !!local && (form.value.runtime !== data?.session.runtimeId ||
    (form.value.base !== base && JSON.stringify(local) !== base));
  const last = data?.items.findLast(m => m.role === 'assistant');
  const proposal = last && !last.failed && !data?.pending ? builderProposal(last.content, true) : undefined;
  const hasProposal = !!last && !!proposal && last.id !== draft?.applied_message_id;
  const completedId = created || data?.completedId;
  const disabled = action.busy || !form.ready || !!form.error || !composer.ready || !!composer.error || !data || !directory.data || !!completedId;
  const canWrite = !disabled && !!runtime && !invalidLocal && !stale && !data?.creating;
  const hasSend = !!data?.pendingSends.length;
  const validDraft = !!draft?.name.trim() && [...draft.description].length <= 255 &&
    (draft.permission_scope !== 'members' || !!draft.member_ids.length || !!draft.team_ids.length);
  const approval = JSON.stringify([draft, runtimeId]);
  const closeResult = useRef('');

  function change(value: BuilderDraft) {
    setReview('');
    form.change({ json: JSON.stringify(value), base: local ? form.value.base : base, runtime: data?.session.runtimeId ?? '' });
  }
  async function sync(current: () => boolean) {
    if (!draft || !data || stale || invalidLocal) throw new AuthError('conflict');
    const entry = await form.flush();
    if (entry && entry.fields.json) {
      await persistBuilderDraft(scope, data.session, draft, current);
      await form.clear(entry);
    }
    return { ...data.session, draft };
  }
  async function checkRuntime(current: () => boolean) {
    const latest = await builderTranscript(scope, sessionId);
    if (latest.pending || latest.session.runtimeId !== runtimeId || !current()) throw new AuthError('conflict');
    const latestDraft = JSON.stringify(latest.session.draft);
    if (latestDraft !== base && latestDraft !== JSON.stringify(local)) throw new AuthError('conflict');
    if (!(await builderRuntimes(scope)).some(r => r.id === runtimeId) || !current()) throw new AuthError('forbidden');
    return latest;
  }
  function send() {
    if (!canWrite || !runtime || !draft || !composer.value.request.trim() || hasSend || data?.pending) return;
    void action.run(async live => {
      const current = () => live() && active();
      await checkRuntime(current);
      await sync(current);
      const catalog = await builderDirectory(scope);
      const wire = builderInput(composer.value.request, draft, runtime, { ...catalog, models: options.models });
      composer.change({ wire });
      const sent = await composer.flush();
      const result = await delivery.submit({ content: wire, createId: randomUUID, fingerprint: hash,
        isCurrent: current, newMessage: false, draftVersion: sent?.version, clearDraft: composer.clearVersion });
      return result === 'sent' ? '需求已发送。' : result === 'pending' ? '发送结果待核对。' : '服务未接受本次需求，请检查会话后重试。';
    }, room.refresh);
  }
  async function finish(id: string, current: () => boolean) {
    closeResult.current = id;
    if (current()) setCreated(id);
    const completion = scope.storageFor(attempt.key + '.completed');
    await completion.write(id);
    try {
      await closeBuilder(scope, sessionId, false, current);
      await completion.write('');
    } catch { /* A still-active session opens the confirmed agent instead of creating it again. */ }
    if (current()) onCreated(id);
  }
  function createAgent() {
    if (!canWrite || !runtime || !draft || !validDraft || review !== approval || hasSend || data?.pending || closeResult.current) return;
    void action.run(async live => {
      const current = () => live() && active();
      await checkRuntime(current);
      await sync(current);
      const catalog = await builderDirectory(scope);
      if (draft.skill_ids.some(id => !catalog.skills.some(s => s.id === id)) || (draft.permission_scope === 'members' &&
        draft.member_ids.some(id => !catalog.members.some(m => m.id === id)))) throw new AuthError('conflict');
      const item = await createConfiguredAgent(scope, {
        name: draft.name.trim(), description: draft.description.trim(), instructions: draft.instructions.trim(), runtimeId: runtime.id,
        model: draft.model, thinkingLevel: draft.thinking_level, maxConcurrentTasks: 6,
      }, attempt, current, draft);
      await finish(item.id, current);
      return '智能体已创建。';
    }, room.refresh);
  }
  async function switchTo(next: BuilderRuntime, current: () => boolean) {
    if (!data || !draft) throw new AuthError('missing');
    if (local) await sync(current);
    const changed = await changeBuilderRuntime(scope, data.session, next.id, current);
    const clean = { ...draft, model: '', thinking_level: '', service_tier: '', qoder_agent_id: '' };
    await persistBuilderDraft(scope, changed, clean, current);
    if (current()) { setSwitching(false); setReview(''); }
    return '已切换运行设备。';
  }
  return <View style={styles.form}>
    <Button title="返回创建会话列表" secondary disabled={action.busy} onPress={leave} />
    <ReadStatus {...room} heading={saved?.name || '创建会话'} label="创建会话" onRefresh={() => void room.refresh()} />
    {directory.error && <ReadStatus {...directory} label="可用设备和技能" onRefresh={() => void directory.refresh()} />}
    {data && directory.data && draft && <>
      <Text style={styles.label}>运行设备 · {runtime?.name || '当前设备离线或不可用'}</Text>
      <Button secondary title="更换运行设备" expanded={switching} disabled={disabled || data.pending || hasSend || data.creating}
        onPress={() => setSwitching(!switching)} />
      {switching && directory.data.runtimes.filter(item => item.id !== runtimeId).map(item => <Button key={item.id}
        title={item.name + ' · ' + item.provider} secondary disabled={disabled} onPress={() =>
          void action.run(live => switchTo(item, () => live() && active()), room.refresh)} />)}
      {data.items.length > visible && <Button title="显示更早对话" secondary onPress={() => setVisible(visible + 12)} />}
      {data.items.slice(-visible).map(m => {
        const body = builderMessageText(m.role, m.content);
        return body ? <View style={styles.field} key={m.id}>
          <Text style={styles.label}>{m.role === 'assistant' ? '创建助手' : m.role === 'user' ? '你' : '系统'}</Text>
          <ReadingBody source={body} label="创建会话消息" />
        </View> : null;
      })}
      {data.pending && <Text accessibilityLiveRegion="polite" style={styles.body}>助手正在生成配置…</Text>}
      {last && !data.pending && !proposal && last.content.includes('<agent_draft>') &&
        <Text style={styles.notice}>助手返回的配置不完整，可让它重新生成。</Text>}
      {hasProposal && <Button title="查看并采用助手提案" disabled={!canWrite} onPress={() => {
        change(applyBuilderProposal(draft, proposal!, last!.id, options)); setEdit(true);
      }} />}
      {!hasSend && <><Field label="描述智能体的用途或修改要求" value={composer.value.request} multiline editable={!disabled && !data.creating}
        set={request => composer.change({ request, wire: '' })} />
        <Button title="发送给创建助手" disabled={!canWrite || data.pending || !composer.value.request.trim() || composer.value.request.length > chatMessageLimit} onPress={send} />
      </>}
      {data.pendingSends.map(p => <View style={styles.field} key={p.id}>
        <Text style={styles.body}>上一条需求的发送结果待核对。</Text>
        <Button title="核对发送结果" disabled={disabled} onPress={() => void action.run(async live => {
          const result = await delivery.reconcile(p.id, () => live() && active(), hash, composer.clearVersion);
          return result === 'sent' ? '已核对发送回执。' : result === 'receiptMissing' ? '尚未收到回执，可重试原需求。' : '暂时无法核对。';
        }, room.refresh)} />
        {p.receiptMissing && <Button title="重发原需求" secondary disabled={disabled || !runtime || !composer.value.wire} onPress={() =>
          void action.run(async live => {
            const result = await delivery.retry(p.id, composer.value.wire, hash, () => live() && active(), composer.clearVersion);
            return result === 'sent' ? '原需求已送达。' : '仍需核对原发送结果。';
          }, room.refresh)} />}
      </View>)}
      {(invalidLocal || stale) && <View style={styles.confirmation}>
        <Text style={styles.notice}>{invalidLocal ? '本机配置无法读取。' : '其他设备已更改此会话的配置或运行设备，请核对最新设置。'}</Text>
        {stale && saved && <BuilderConfig draft={saved} options={options} edit={false} disabled onChange={() => {}} />}
        {stale && local && data.session.runtimeId === form.value.runtime &&
          <Button title="保留本机配置继续编辑" disabled={disabled} onPress={() => form.change({ base })} />}
        <Button danger title="采用服务端配置" disabled={disabled} onPress={() => void action.run(async () => {
          await form.clear(form.entry); return '已载入服务端配置。';
        })} />
      </View>}
      {completedId ? <Button title="打开已创建的智能体" onPress={() => onCreated(completedId)} /> : data.creating ? <>
        <Text style={styles.notice}>创建结果待核对，请先检查上次提交。</Text>
        <Button title="核对创建结果" disabled={disabled} onPress={() => void action.run(async live => {
          const current = () => live() && active();
          try {
            const result = await recoverAgentCreation(scope, attempt, current);
            if (result) await finish(result.id, current);
            return result ? '已找到创建的智能体。' : '没有待核对的创建记录。';
          } catch (e) { if (e instanceof AgentWriteUncertain && current()) setDismiss(true); throw e; }
        }, room.refresh)} />
        {dismiss && <Button danger secondary title="再次核对并结束本机创建记录" disabled={disabled} onPress={() => void action.run(async live => {
          await dismissAgentCreation(scope, attempt, () => live() && active()); return '已结束本机记录。';
        }, room.refresh)} />}
      </> : <>
        <Button secondary title={edit ? '收起配置' : '编辑配置'} expanded={edit} disabled={disabled}
          onPress={() => { setEdit(!edit); setReview(''); }} />
        {(edit || review === approval) && <BuilderConfig draft={draft} options={options} edit={edit && !review} disabled={!canWrite} onChange={change} />}
        {edit && local && <Button title="保存会话草稿" disabled={!canWrite} onPress={() => void action.run(async live => {
          await sync(() => live() && active()); return '会话配置已保存。';
        }, room.refresh)} />}
        {options.models === null && runtime && <Button secondary title="刷新可用模型" disabled={disabled}
          onPress={() => retryModels(n => n + 1)} />}
        <Button title={review === approval ? '确认创建智能体' : '审阅并创建智能体'}
          disabled={!canWrite || !validDraft || data.pending || hasSend || !!closeResult.current}
          onPress={() => { if (review === approval) createAgent(); else { setReview(approval); setEdit(false); } }} />
      </>}
      <Button title="丢弃创建会话" danger secondary disabled={disabled || data.creating || hasSend || data.pending}
        onPress={() => setDiscard(!discard)} />
      {discard && <View style={styles.confirmation}>
        <Text style={styles.body}>将删除这次助手对话及服务端配置草稿。</Text>
        <Button title="确认丢弃会话" danger disabled={disabled || data.creating || hasSend || data.pending} onPress={() => void action.run(async live => {
          await closeBuilder(scope, sessionId, true, () => live() && active());
          await Promise.all([form.clear(form.entry), composer.clear(composer.entry)]);
          if (live()) leave(); return '';
        })} />
        <Button title="取消丢弃" secondary danger onPress={() => setDiscard(false)} />
      </View>}
      {[form, composer].filter(f => f.error).map((f, i) => <Button key={i} secondary title={f.error + ' 重试'} onPress={f.retry} />)}
    </>}
    <WriteNotice text={action.notice} />
  </View>;
}
