import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { AuthError } from './auth';
import { AttachmentActions } from './AttachmentActions';
import { IssueAttachmentUpload } from './IssueAttachmentUpload';
import { ReadStatus, Text, ThemeContext } from './controls';
import { readIssueAttachments, readRelatedIssues, type IssueAttachment, type Relation } from './related';
import { getIssue, type Issue } from './issues';
import { useRead } from './useRead';
import type { Workspace, WorkspaceConnection } from './workspaces';

type Props = {
  workspace: Workspace; connection: WorkspaceConnection; invalidation: number; issue: Issue; disabled: boolean; userId?: string; fontScale?: number;
  refreshIssue: () => Promise<Issue>; onIssue: (id: string, projectId: string | null) => void;
};

function sameAttachment(a: IssueAttachment, b: IssueAttachment) {
  return a.id === b.id && a.size === b.size && a.name === b.name && a.mime === b.mime;
}

export function IssueResources({ workspace, connection, invalidation, issue, disabled, refreshIssue, onIssue, userId, fontScale }: Props) {
  const { styles } = useContext(ThemeContext);
  const { id, projectId } = issue;
  const scope = useRef({ mounted: false, disabled });
  const action = useRef(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  useLayoutEffect(() => {
    scope.current = { mounted: true, disabled };
    return () => {
      scope.current = { mounted: false, disabled: true };
    };
  }, [connection, workspace, id, projectId, disabled, refreshIssue]);
  const verifyIssue = useCallback(async () => {
    const current = await refreshIssue();
    if (current.id !== id || current.projectId !== projectId) throw new AuthError('missing');
  }, [refreshIssue, id, projectId]);

  const attachments = useRead(useCallback(async () => {
    const files = await readIssueAttachments(connection, workspace, id);
    await verifyIssue();
    return files;
  }, [connection, workspace, id, verifyIssue]), 30_000, invalidation);
  const children = useRead(useCallback(async () => {
    const issues = await readRelatedIssues(connection, workspace, id, 'children');
    await verifyIssue();
    return issues;
  }, [connection, workspace, id, verifyIssue]), 30_000, invalidation);
  const duplicates = useRead(useCallback(async () => {
    const issues = await readRelatedIssues(connection, workspace, id, 'duplicates');
    await verifyIssue();
    return issues;
  }, [connection, workspace, id, verifyIssue]), 30_000, invalidation);

  async function withAction(work: (isCurrent: () => boolean) => Promise<void>, refresh: () => Promise<unknown>) {
    if (scope.current.disabled || action.current) return;
    const view = scope.current;
    action.current = true;
    setBusy(true);
    setResult('');
    try {
      await work(() => scope.current === view);
    } catch (error) {
      if (scope.current !== view) return;
      const kind = error instanceof AuthError ? error.kind : undefined;
      setResult(kind === 'forbidden' || kind === 'missing' ? '当前账号无权打开，或资源已移除。' : '无法读取该资源，请重试。');
      if (kind === 'missing' || kind === 'forbidden') void refresh();
    } finally {
      action.current = false;
      if (scope.current.mounted) setBusy(false);
    }
  }

  function openIssue(relation: Relation, target: Issue) {
    void withAction(async (isCurrent) => {
      await verifyIssue();
      const links = await readRelatedIssues(connection, workspace, id, relation);
      const expectedProject = target.projectId ?? null;
      if (!links.some((link) => link.id === target.id && (link.projectId ?? null) === expectedProject)) {
        throw new AuthError('missing');
      }
      await getIssue(connection, workspace, target.id, expectedProject);
      await verifyIssue();
      if (isCurrent()) onIssue(target.id, expectedProject);
    }, relation === 'children' ? children.refresh : duplicates.refresh);
  }

  async function verifyFile(file: IssueAttachment) {
    await verifyIssue();
    const files = await readIssueAttachments(connection, workspace, id);
    if (!files.some(candidate => sameAttachment(candidate, file))) throw new AuthError('missing');
    await verifyIssue();
  }
  return <View style={styles.form}>
    {result && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.notice}>{result}</Text>}
    {busy && <Text accessibilityLiveRegion="polite" style={styles.body}>正在核对关联议题…</Text>}
    <ResourceSection label="附件" empty="暂无附件。" snapshot={attachments}>
      {userId && !attachments.error && connection.canUploadAttachment?.(workspace, { kind: 'issue', id }) &&
        <IssueAttachmentUpload connection={connection} workspace={workspace} userId={userId} issueId={id}
          identifier={issue.identifier} verify={verifyIssue} refresh={attachments.refresh} disabled={disabled} />}
      {!attachments.error && attachments.data?.map(file => <AttachmentActions key={file.id} file={file} fontScale={fontScale}
        connection={connection} workspace={workspace} verify={() => verifyFile(file)}
        onAccessLost={() => { setResult('当前账号无权打开，或资源已移除。'); void attachments.refresh(); }}
        disabled={disabled || busy} />)}
    </ResourceSection>
    <ResourceSection label="子议题" empty="暂无子议题。" snapshot={children}>
      {!children.error && children.data?.map((target) => <ResourceRow key={target.id} title={target.title}
        detail={target.identifier} label={`打开子议题 ${target.identifier} ${target.title}`}
        disabled={disabled || busy} onPress={() => openIssue('children', target)} />)}
    </ResourceSection>
    <ResourceSection label="重复项" empty="暂无重复关联。" snapshot={duplicates}>
      {!duplicates.error && duplicates.data?.map((target) => <ResourceRow key={target.id} title={target.title}
        detail={`${target.original ? '原议题' : '重复项'} · ${target.identifier}`}
        label={`打开${target.original ? '原议题' : '重复项'} ${target.identifier} ${target.title}`}
        disabled={disabled || busy} onPress={() => openIssue('duplicates', target)} />)}
    </ResourceSection>
  </View>;
}

function ResourceSection({ label, empty, snapshot, children }: {
  label: string; empty: string; snapshot: { data?: unknown[]; error?: string; loading: boolean; refresh: () => Promise<unknown> };
  children: React.ReactNode;
}) {
  const { styles } = useContext(ThemeContext);
  return <View style={styles.form}>
    <Text accessibilityRole="header" style={styles.label}>{label}</Text>
    {snapshot.error && <ReadStatus error={snapshot.error} loading={snapshot.loading} updated={0}
      label={label} onRefresh={() => void snapshot.refresh()} />}
    {!snapshot.error && !snapshot.data && <Text accessibilityLiveRegion="polite" style={styles.body}>正在读取{label}…</Text>}
    {!snapshot.error && snapshot.data?.length === 0 && <Text style={styles.body}>{empty}</Text>}
    {children}
  </View>;
}

function ResourceRow({ title, detail, label, disabled, onPress }: {
  title: string; detail: string; label: string; disabled: boolean; onPress: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
    disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.listRow, pressed && styles.pressed]}>
    <Text style={styles.rowTitle}>{title}</Text>
    <Text style={styles.rowCaption}>{detail}</Text>
  </Pressable>;
}
