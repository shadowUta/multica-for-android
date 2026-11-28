import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { attachmentPreviewLimit, attachmentSizeLimit, AttachmentSpaceError, AuthError, type StagedAttachment } from './auth';
import { clearViewedAttachmentCache } from './attachmentFileTransport';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { readIssueAttachments, readRelatedIssues, type IssueAttachment, type Relation } from './related';
import { getIssue, type Issue } from './issues';
import { isAccessError, useRead } from './useRead';
import type { Workspace, WorkspaceConnection } from './workspaces';

type Props = {
  workspace: Workspace; connection: WorkspaceConnection; invalidation: number; issue: Issue; disabled: boolean;
  refreshIssue: () => Promise<Issue>; onIssue: (id: string, projectId: string | null) => void;
};

function sameAttachment(a: IssueAttachment, b: IssueAttachment) {
  return a.id === b.id && a.size === b.size && a.name === b.name && a.mime === b.mime;
}

export function IssueResources({ workspace, connection, invalidation, issue, disabled, refreshIssue, onIssue }: Props) {
  const { styles } = useContext(ThemeContext);
  const { id, projectId } = issue;
  const scope = useRef({ mounted: false, disabled });
  const action = useRef(false);
  const pendingFile = useRef<{ file: IssueAttachment; controller: AbortController }>(undefined);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [result, setResult] = useState('');
  const [canClearViewed, setCanClearViewed] = useState(false);
  const [preview, setPreview] = useState<{ attachment: IssueAttachment; content: string }>();
  useLayoutEffect(() => {
    scope.current = { mounted: true, disabled };
    return () => {
      scope.current = { mounted: false, disabled: true };
      pendingFile.current?.controller.abort();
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
  useLayoutEffect(() => {
    const pending = pendingFile.current;
    if (pending && (isAccessError(attachments.error) ||
        (attachments.data && !attachments.data.some((file) => sameAttachment(file, pending.file))))) {
      pending.controller.abort();
      setResult('当前账号无权打开，或资源已移除。');
    }
    if (preview && (isAccessError(attachments.error) ||
        (attachments.data && !attachments.data.some((file) => sameAttachment(file, preview.attachment))))) {
      setPreview(undefined);
    }
  }, [attachments.data, attachments.error, preview]);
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
    setCanClearViewed(false);
    try {
      await work(() => scope.current === view);
    } catch (error) {
      if (!scope.current.mounted) return;
      const kind = error instanceof AuthError ? error.kind : undefined;
      setCanClearViewed(error instanceof AttachmentSpaceError && error.canClearViewed);
      setResult(error instanceof AttachmentSpaceError ?
        (error.reason === 'disk' ? '手机存储空间不足，请释放空间后重试。' : '附件缓存已满。可清理已打开的附件后重试。') :
        kind === 'forbidden' || kind === 'missing' ? '当前账号无权打开，或资源已移除。' :
        kind === 'network' ? '连接中断，请重试。' : kind === 'redirect' ? '服务返回的附件下载地址无法使用。' :
        kind ? '无法读取该资源，请重试。' : '手机无法用其他应用打开此文件。');
      if (kind === 'missing' || kind === 'forbidden') void refresh();
    } finally {
      action.current = false;
      if (scope.current.mounted) setBusy(false);
    }
  }

  function confirmClearViewed() {
    const view = scope.current;
    Alert.alert('清理已打开的附件？', '清理会使其他应用无法再次读取这些缓存文件。你仍可从议题重新下载。', [
      { text: '取消', style: 'cancel' },
      { text: '清理', style: 'destructive', onPress: () => {
        if (scope.current !== view) return;
        void withAction(async (isCurrent) => {
          try {
            await clearViewedAttachmentCache();
            if (isCurrent()) setResult('已清理已打开的附件，请重试。');
          } catch {
            if (!isCurrent()) return;
            setCanClearViewed(true);
            setResult('暂时无法清理附件缓存，请重试。');
          }
        }, attachments.refresh);
      } },
    ]);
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

  function openFile(attachment: IssueAttachment) {
    if (attachment.size > attachmentSizeLimit) {
      setResult('此文件超过 100 MiB，无法打开。');
      return;
    }
    setPreview(undefined);
    void withAction(async (isCurrent) => {
      const controller = new AbortController();
      pendingFile.current = { file: attachment, controller };
      setDownloading(true);
      const { signal } = controller;
      const epoch = attachments.getCurrent().epoch;
      let staged: StagedAttachment | undefined;
      const checkCurrent = () => {
        if (!isCurrent() || signal.aborted) throw new AuthError('sessionChange');
        const current = attachments.getCurrent();
        if (current.epoch !== epoch || (current.result && 'data' in current.result &&
            !current.result.data.some((file) => sameAttachment(file, attachment)))) throw new AuthError('missing');
      };
      const verifyAttachment = async () => {
        const files = await readIssueAttachments(connection, workspace, id);
        if (!files.some((file) => sameAttachment(file, attachment))) throw new AuthError('missing');
        checkCurrent();
      };
      const { mime, size, name } = attachment;
      const inline = /^text\//i.test(mime) && size <= attachmentPreviewLimit;
      try {
        await verifyIssue();
        await verifyAttachment();
        const bytes = inline ? await connection.downloadAttachment(workspace.slug, attachment.id, size, signal) : undefined;
        if (!inline) staged = await connection.downloadAttachmentFile(workspace.slug, attachment.id, name, size, signal);
        checkCurrent();
        await verifyAttachment();
        await verifyIssue();
        checkCurrent();
        if (bytes) {
          setPreview({ attachment, content: new TextDecoder().decode(bytes) });
        } else {
          staged!.open(mime);
          staged = undefined;
        }
      } catch (error) {
        if (isCurrent() && !signal.aborted) throw error;
      } finally {
        staged?.discard();
        pendingFile.current = undefined;
        if (scope.current.mounted) setDownloading(false);
      }
    }, attachments.refresh);
  }

  const shownPreview = !attachments.error && preview &&
    attachments.data?.some((file) => sameAttachment(file, preview.attachment))
    ? preview : undefined;
  const closePreview = () => setPreview(undefined);
  return <View style={styles.form}>
    {result && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.notice}>{result}</Text>}
    {canClearViewed && <Button title="清理已打开的附件" secondary disabled={disabled || busy} onPress={confirmClearViewed} />}
    {busy && <Text accessibilityLiveRegion="polite" style={styles.body}>正在核对并打开资源…</Text>}
    {downloading && <Button title="取消下载" secondary onPress={() => {
      pendingFile.current?.controller.abort();
      setResult('已取消下载。');
    }} />}
    <ResourceSection label="附件" empty="暂无附件。" snapshot={attachments}>
      {!attachments.error && attachments.data?.map((file) => <ResourceRow key={file.id} title={file.name}
        detail={`${file.mime} · ${file.size.toLocaleString()} B`} label={`打开附件 ${file.name}`}
        disabled={disabled || busy} onPress={() => openFile(file)} />)}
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
    {shownPreview && <Modal visible animationType="none" onRequestClose={closePreview}>
      <SafeAreaView style={styles.root} accessibilityViewIsModal>
        <ScrollView contentContainerStyle={styles.paneContent}>
          <View style={styles.form}>
            <View style={styles.actions}><Button title="关闭附件预览" secondary onPress={closePreview} /></View>
            <Text accessibilityRole="header" style={styles.detailTitle}>附件预览 · {shownPreview.attachment.name}</Text>
            <Text selectable style={styles.body}>{shownPreview.content || '空文件'}</Text>
          </View>
        </ScrollView>
      </SafeAreaView>
    </Modal>}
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
