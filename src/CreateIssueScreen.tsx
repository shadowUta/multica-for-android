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
import { IssueFieldPicker, type FieldLabels } from './IssueFieldPicker';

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

export function CreateIssueScreen({ scope, onCreated, onBusy, initialProject }: {
  initialProject?: { id: string; title: string };
  scope: Parameters<typeof submitIssue>[0]; onCreated: (issue: Issue) => void; onBusy: (busy: boolean) => void;
}) {
  const { styles } = useContext(ThemeContext);
  const titleStyle = useWorkspaceTextStyle(styles.input);
  const descriptionStyle = useWorkspaceTextStyle([styles.input, styles.descriptionInput]);
  const [draft, setDraft] = useState<IssueDraft>({ title: '', description: '', ...(initialProject && { projectId: initialProject.id }) });
  const [labels, setLabels] = useState<FieldLabels>(initialProject ? { projectId: initialProject.title } : {});
  const [review, setReview] = useState<IssueDraft>();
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
        setDraft({ title: '', description: '' });
        setLabels({});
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
        <Button title="重新读取创建记录" secondary onPress={() => void readPending()} /> : pending ?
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
            {role === 'member' && (review ? <View style={styles.confirmation}>
              <Text accessibilityRole="header" style={styles.name}>确认新建议题</Text>
              <Text style={styles.body}>{scope.workspace.name} · {labels.projectId || '无项目'}</Text>
              {!!labels.status && <Text style={styles.body}>状态 · {labels.status}</Text>}
              {!!labels.priority && <Text style={styles.body}>优先级 · {labels.priority}</Text>}
              {!!labels.assignee && <Text style={styles.body}>负责人 · {labels.assignee}</Text>}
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
                  value={draft.title} onChangeText={(title) => setDraft({ ...draft, title })} />
              </View>
              <View style={styles.field}>
                <Text style={styles.label}>描述（选填）</Text>
                <TextInput accessibilityLabel="议题描述" multiline {...descriptionStyle}
                  value={draft.description} onChangeText={(description) => setDraft({ ...draft, description })} />
              </View>
              <IssueFieldPicker scope={scope} fields={draft} labels={labels}
                onChange={(change, display) => { setDraft({ ...draft, ...change }); setLabels({ ...labels, ...display }); }} />
              <Button title="继续" disabled={!allowed || !draft.title.trim()} onPress={preview} />
            </View>)}
          </>}
    </ScrollView>
  );
}
