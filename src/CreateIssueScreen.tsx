import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState, Keyboard, ScrollView, TextInput, View } from 'react-native';
import { AuthError } from './auth';
import { Button, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import {
  creationRole, findCreationCandidateByIdentifier, findCreationCandidates, finishCreationAttempt,
  readCreationAttempt, submitIssue,
  type CreationAttempt, type IssueDraft,
} from './createIssue';
import type { Issue } from './issues';
import { useRead } from './useRead';
import type { FieldLabels } from './IssueFieldPicker';
import { CreateIssueFields } from './CreateIssueFields';
import { validIssueDate } from './issueCreationFields';
import { QuickIssueForm,type QuickCreateScope } from './QuickIssueForm';
import { useWorkspaceForm } from './useWorkspaceForm';

function notice(error: unknown) {
  if (error instanceof AuthError) {
    switch (error.kind) {
      case 'forbidden': return '服务端拒绝了操作。请核对工作区权限。';
      case 'signedOut': return '会话已失效，请重新登录。';
      case 'missing': return '工作区或议题已不可访问，或服务未提供此接口。';
      case 'conflict': return '服务端记录可能已变化。请刷新后再核对。';
      case 'rateLimit': return '请求过于频繁，请稍后再试。';
      case 'storage': return '无法读取或保存本机创建记录，请重新读取。';
      case 'network': return '无法连接服务。请确认网络后再试。';
      case 'request': return '请求未完成。请检查输入内容，并确保应用在前台。';
    }
  }
  return '无法完成操作，请检查服务并重试。';
}

type CreateProps = {
  initialProject?: { id: string; title: string };
  scope: Parameters<typeof submitIssue>[0] & {quick?:QuickCreateScope}; onCreated: (issue: Issue) => void; onBusy: (busy: boolean) => void;
};
type StoredDraft = {draft:IssueDraft;labels:FieldLabels};
export function CreateIssueScreen(props:CreateProps) {
  return props.scope.quick ? <RememberedIssueForm {...props} editing={props.scope.quick}/> : <CreateIssueForm {...props}/>;
}
function RememberedIssueForm({editing,...props}:CreateProps&{editing:QuickCreateScope}) {
  const {styles}=useContext(ThemeContext);
  const form=useWorkspaceForm(editing,'manual-issue-create/'+(props.initialProject?.id || 'workspace'),{draft:''});
  if(!form.ready || form.error) return <View style={styles.field}><Text style={styles.body}>{form.error?'暂时无法恢复议题草稿。':'正在读取议题草稿…'}</Text>
    {!!form.error && <Button secondary title="重新读取议题草稿" onPress={form.retry}/>}</View>;
  let saved:StoredDraft|undefined;
  try {if(form.value.draft){const v=JSON.parse(form.value.draft);if(typeof v?.draft?.title==='string' && typeof v?.draft?.description==='string' && v.labels && typeof v.labels==='object')saved=v;}}
  catch { /* A missing or obsolete local draft starts with the normal form. */ }
  return <CreateIssueForm {...props} saved={saved} remember={value=>form.change({draft:JSON.stringify(value)})}
    onCreated={issue=>{void form.clear(form.entry).catch(()=>{});props.onCreated(issue);}}/>;
}
function CreateIssueForm({ scope, onCreated, onBusy, initialProject,saved,remember }:CreateProps & {saved?:StoredDraft;remember?:(s:StoredDraft)=>void}) {
  const { styles } = useContext(ThemeContext);
  const titleStyle = useWorkspaceTextStyle(styles.input);
  const descriptionStyle = useWorkspaceTextStyle([styles.input, styles.descriptionInput]);
  const [draft, setDraft] = useState<IssueDraft>(saved?.draft ?? { title: '', description: '', ...(initialProject && { projectId: initialProject.id }) });
  const [labels, setLabels] = useState<FieldLabels>(saved?.labels ?? (initialProject ? { projectId: initialProject.title } : {}));
  function updateDraft(next:IssueDraft,display=labels) {setDraft(next);setLabels(display);remember?.({draft:next,labels:display});}
  const [review, setReview] = useState<IssueDraft>();
  const [quick,setQuick]=useState(false),[quickBusy,setQuickBusy]=useState(false);
  const quickActivity=useCallback((v:boolean)=>{setQuickBusy(v);onBusy(v);},[onBusy]);
  const [pending, setPending] = useState<CreationAttempt | null>();
  const [search, setSearch] = useState<Awaited<ReturnType<typeof findCreationCandidates>>>();
  const [identifier, setIdentifier] = useState('');
  const [direct, setDirect] = useState<Issue>();
  const [failure, setFailure] = useState('');
  const [reading, setReading] = useState(true);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const live = useRef(false);
  const scroll = useRef<ScrollView>(null);
  const read = useCallback(() => creationRole(scope), [scope]);
  const permission = useRead(read, 60_000);
  const role = permission.error ? undefined : permission.data;
  const allowed = role === 'member' && !permission.loading;
  const candidates = direct
    ? [direct, ...(search?.candidates ?? []).filter((issue) => issue.id !== direct.id)]
    : search?.candidates ?? [];

  const readPending = useCallback(async () => {
    setReading(true);
    setFailure('');
    try {
      const result = await readCreationAttempt(scope.storage);
      if (live.current) setPending(result);
    } catch (error) {
      if (live.current) setFailure(notice(error));
    } finally {
      if (live.current) setReading(false);
    }
  }, [scope]);

  useEffect(() => {
    live.current = true;
    void readPending();
    return () => { live.current = false; };
  }, [readPending]);

  function moveToTop() {
    Keyboard.dismiss();
    scroll.current?.scrollTo({ y: 0, animated: false });
  }

  async function run(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    onBusy(true);
    setBusy(true);
    setFailure('');
    try {
      await action();
    } catch (error) {
      if (live.current) setFailure(notice(error));
    } finally {
      working.current = false;
      if (live.current) {
        setBusy(false);
        onBusy(false);
      }
    }
  }

  function preview() {
    if (!allowed || !draft.title.trim() || working.current || pending !== null) return;
    moveToTop();
    setFailure('');
    setReview({ ...draft, title: draft.title.trim(), description: draft.description.trim() ? draft.description : '' });
  }

  function confirm() {
    if (!review || !allowed || pending !== null) return;
    void run(async () => {
      try {
        const result = await submitIssue(scope, review, () => AppState.currentState === 'active' && live.current);
        if (!live.current) return;
        if ('issue' in result) onCreated(result.issue);
        else {
          setReview(undefined);
          setPending(result.attempt);
          setSearch(undefined);
          moveToTop();
        }
      } catch (error) {
        if (live.current) {
          // A journal error may follow a failed write or a failed cleanup.
          if (error instanceof AuthError && error.kind === 'storage') setPending(undefined);
          setReview(undefined);
          void permission.refresh();
        }
        throw error;
      }
    });
  }

  function reconcile(issueId?: string) {
    if (!pending) return;
    void run(async () => {
      setSearch(undefined);
      setDirect(undefined);
      const issue = await finishCreationAttempt(scope, pending, issueId);
      if (!live.current) return;
      if (issue) onCreated(issue);
      else {
        updateDraft({title:'',description:''},{});
        setIdentifier('');
        setPending(null);
      }
    });
  }

  return (
    <ScrollView ref={scroll} style={styles.workspaceFrame}
      contentContainerStyle={[styles.paneContent, styles.createPane]} keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag">
      {failure !== '' && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.notice}>
        {failure}
      </Text>}
      {reading ? <Text style={styles.body}>正在读取本机创建记录…</Text> : pending === undefined ?
        <Button title="重新读取创建记录" secondary onPress={() => void readPending()} /> : pending && role !== 'member' ?
          <View style={styles.form}><Text style={styles.body}>需要有效的工作区成员权限才能核对创建记录。</Text>
            <Button title="刷新权限" secondary onPress={() => void permission.refresh()} /></View> : pending ?
          <View style={styles.form}>
            <Text accessibilityRole="header" style={styles.name}>创建结果待核对</Text>
            <Text style={styles.label}>{pending.title}</Text>
            <Text style={styles.body}>服务可能已创建议题。请先查询服务端记录。</Text>
            <Button title={busy ? '正在核对…' : '查询服务端记录'} secondary disabled={busy}
              onPress={() => void run(async () => {
                setSearch(undefined);
                const result = await findCreationCandidates(scope, pending);
                if (live.current) setSearch(result);
              })} />
            {search?.complete === false && <Text accessibilityLiveRegion="polite" style={styles.notice}>
              本次查询范围不完整，待核对记录已保留。可以重新查询或按议题编号核对。
            </Text>}
            <View style={styles.field}>
              <Text style={styles.label}>按议题编号核对</Text>
              <TextInput accessibilityLabel="议题编号" {...titleStyle} value={identifier} editable={!busy}
                autoCapitalize="characters" autoCorrect={false}
                onChangeText={(value) => { setIdentifier(value); setDirect(undefined); }} />
              <Button title="查询议题编号" secondary disabled={busy || !/^[a-z0-9]+-[0-9]+$/i.test(identifier.trim())}
                onPress={() => {
                  Keyboard.dismiss();
                  void run(async () => {
                    setDirect(undefined);
                    const issue = await findCreationCandidateByIdentifier(scope, pending, identifier);
                    if (!live.current) return;
                    if (issue) setDirect(issue);
                    else setFailure('该议题与本次尝试的创建账号或提交基线不符。');
                  });
                }} />
            </View>
            {candidates.map((issue) => <View key={issue.id} style={styles.field}>
              <Text style={styles.label}>{issue.title}</Text>
              {issue.description !== pending.description && <Text style={styles.body}>当前描述与提交内容不同。</Text>}
              <Button secondary title={`确认并打开 ${issue.identifier}`} disabled={busy} onPress={() => reconcile(issue.id)} />
            </View>)}
            {!!candidates.length && <Text style={styles.body}>请按议题编号在服务端核对后，确认对应的记录。</Text>}
            {search?.complete && candidates.length === 0 && <View style={styles.field}>
              <Text style={styles.body}>
                暂未找到匹配议题，旧请求仍可能完成。由管理员确认旧请求已结束且未创建后，再结束本机记录。
              </Text>
              <Button title="已确认未创建，结束本次尝试" secondary disabled={busy} onPress={() => reconcile()} />
            </View>}
          </View> : <>
            <Text accessibilityLiveRegion="polite" style={role === 'member' ? styles.body : styles.notice}>
              {permission.loading ? '正在核对工作区权限…' : permission.error ? notice(new AuthError(permission.error)) :
                role === 'member' ? '当前工作区成员角色允许创建，提交时由服务端重新授权。' :
                  role === 'guest' ? '访客角色无权在此工作区创建议题。' : '未查到可写的工作区成员角色。'}
            </Text>
            {role !== 'member' && !permission.loading && <Button title="刷新权限" secondary
              onPress={() => void permission.refresh()} />}
            {role==='member' && scope.quick && !review && <View style={styles.actions}>
              <Button title="手动创建" secondary={quick} disabled={busy || quickBusy} onPress={()=>setQuick(false)}/>
              <Button title="智能体快速创建" secondary={!quick} disabled={busy || quickBusy} onPress={()=>setQuick(true)}/>
            </View>}
            {role==='member' && quick && scope.quick ? <QuickIssueForm scope={scope.quick} initialProject={initialProject} onBusy={quickActivity}/> :
            role === 'member' && (review ? <View style={styles.confirmation}>
              <Text accessibilityRole="header" style={styles.name}>确认新建议题</Text>
              <Text style={styles.body}>{scope.workspace.name} · {labels.projectId || '无项目'}</Text>
              {!!labels.status && <Text style={styles.body}>状态 · {labels.status}</Text>}
              {!!labels.priority && <Text style={styles.body}>优先级 · {labels.priority}</Text>}
              {!!labels.assignee && <Text style={styles.body}>负责人 · {labels.assignee}</Text>}
              {!!review.labels?.length && <Text style={styles.body}>标签 · {review.labels.map(l=>l.name).join('、')}</Text>}
              {!!review.startDate && <Text style={styles.body}>开始日期 · {review.startDate}</Text>}
              {!!review.dueDate && <Text style={styles.body}>截止日期 · {review.dueDate}</Text>}
              {(!!review.projectId || !!review.status || !!review.assignee) && <Text style={styles.notice}>
                服务会应用项目和工作区规则，可能自动指派负责人或启动智能体运行。
              </Text>}
              <Text style={styles.detailTitle}>{review.title}</Text>
              {!!review.description && <Text style={styles.body}>{review.description}</Text>}
              <Button title={busy ? '正在创建…' : '确认并创建'} disabled={busy || !allowed} onPress={confirm} />
              <Button title="返回编辑" secondary disabled={busy} onPress={() => { setReview(undefined); moveToTop(); }} />
            </View> : <View style={styles.form}>
              <View style={styles.field}>
                <Text style={styles.label}>标题（必填）</Text>
                <TextInput accessibilityLabel="议题标题" {...titleStyle}
                  value={draft.title} onChangeText={(title) => updateDraft({ ...draft, title })} />
              </View>
              <View style={styles.field}>
                <Text style={styles.label}>描述（选填）</Text>
                <TextInput accessibilityLabel="议题描述" multiline {...descriptionStyle}
                  value={draft.description} onChangeText={(description) => updateDraft({ ...draft, description })} />
              </View>
              <CreateIssueFields scope={scope} fields={draft} labels={labels} mode="manual"
                change={(change, display) => updateDraft({...draft,...change},{...labels,...display})} />
              <Button title="继续" disabled={!allowed || !draft.title.trim() || !validIssueDate(draft.startDate??'') || !validIssueDate(draft.dueDate??'')} onPress={preview} />
            </View>)}
          </>}
    </ScrollView>
  );
}
