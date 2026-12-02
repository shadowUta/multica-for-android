import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, AppState, Image, Modal, ScrollView, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AttachmentMedia } from './AttachmentMedia';
import { attachmentMediaKind, type AttachmentMediaKind } from './attachmentMediaFormat';
import { attachmentPreviewLimit, attachmentSizeLimit, AttachmentSpaceError, AuthError, type DocumentFormat, type DocumentPage, type StagedAttachment } from './auth';
import { DocumentReader, documentFormat } from './DocumentReader';
import { clearViewedAttachmentCache } from './attachmentFileTransport';
import { ActionPressable, Button, Text, ThemeContext } from './controls';
import type { IssueAttachment } from './related';
import type { WorkspaceConnection, WorkspaceScope } from './workspaces';

type Preview = { text: string } | { image: string; ratio: number } | { media: AttachmentMediaKind; handle: string }
  | { format: DocumentFormat; page?: DocumentPage; staged: StagedAttachment };

export function fileSizeLabel(size: number) {
  if (size < 1024) return size + ' B';
  if (size < 1024 * 1024) return (size / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' KiB';
  return (size / (1024 * 1024)).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' MiB';
}

function fileTypeLabel(file: IssueAttachment) {
  const mime = file.mime.split(';')[0].trim().toLowerCase();
  if (mime === 'application/json' || mime.endsWith('+json')) return 'JSON';
  if (mime === 'application/pdf') return 'PDF';
  if (mime.startsWith('text/')) return '文本';
  if (mime.startsWith('image/')) return '图片';
  if (mime.startsWith('audio/')) return '音频';
  if (mime.startsWith('video/')) return '视频';
  return file.name.match(/\.([a-z0-9]{1,6})$/i)?.[1].toUpperCase() ?? '文件';
}

function errorMessage(error: unknown) {
  if (error instanceof AttachmentSpaceError) return error.reason === 'disk' ? '手机存储空间不足，请释放空间后重试。' :
    '附件缓存已满。可清理已打开的附件后重试。';
  if (error instanceof AuthError) {
    if (error.kind === 'forbidden' || error.kind === 'missing') return '当前账号无权打开，或资源已移除。';
    if (error.kind === 'network') return '连接中断，请重试。';
    if (error.kind === 'redirect') return '服务返回的附件下载地址无法使用。';
    return '无法读取该资源，请重试。';
  }
  return '无法打开或保存此文件。请检查目标位置或可用的查看应用。';
}

export function AttachmentActions({ file, connection, workspace, verify, disabled, onAccessLost, fontScale, memberRoomId }: {
  file: IssueAttachment; connection: WorkspaceConnection; workspace: WorkspaceScope; verify: () => Promise<void>;
  disabled?: boolean; onAccessLost?: () => void; fontScale?: number; memberRoomId?: string;
}) {
  const { styles } = useContext(ThemeContext);
  const { height, width, fontScale: windowScale } = useWindowDimensions();
  const stacked = width / Math.max(1, fontScale ?? windowScale) < 270;
  const media = attachmentMediaKind(file.name, file.mime);
  const [preview, setPreview] = useState<Preview>();
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const [canClear, setCanClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const transfer = useRef<AbortController | null>(null);
  const readingPreview = useRef(false);
  const previewFile = useRef<StagedAttachment | null>(null);
  const alive = useRef(false);
  useLayoutEffect(() => {
    alive.current = !disabled;
    setPreview(undefined);
    setBusy(false);
    setError('');
    setResult('');
    setCanClear(false);
    return () => {
      alive.current = false;
      transfer.current?.abort();
      transfer.current = null;
      previewFile.current?.discard();
      previewFile.current = null;
    };
  }, [disabled, connection, workspace.id, workspace.slug, memberRoomId, file.id, file.name, file.size, file.mime]);

  function closePreview() {
    setPreview(undefined);
    previewFile.current?.discard();
    previewFile.current = null;
  }

  const permission = useRef({ verify, onAccessLost });
  permission.current = { verify, onAccessLost };
  useEffect(() => {
    if ((!memberRoomId && !media) || (!preview && !busy)) return;
    let live = true;
    let checking = false;
    async function check() {
      if (checking || AppState.currentState !== 'active') return;
      checking = true;
      try {
        await permission.current.verify();
      } catch (cause) {
        if (!live) return;
        transfer.current?.abort();
        closePreview();
        setError(errorMessage(cause));
        if (cause instanceof AuthError && ['missing', 'forbidden', 'signedOut', 'sessionChange'].includes(cause.kind)) {
          permission.current.onAccessLost?.();
        }
      } finally {
        checking = false;
      }
    }
    const timer = setInterval(() => void check(), 5_000);
    const change = AppState.addEventListener('change', state => {
      if (state === 'active') void check();
      else {
        if (readingPreview.current) transfer.current?.abort();
        if (preview) closePreview();
      }
    });
    return () => {
      live = false;
      clearInterval(timer);
      change.remove();
    };
  }, [memberRoomId, media, preview, busy]);

  async function read(action: 'preview' | 'download') {
    if (!alive.current || transfer.current) return;
    if (file.size > attachmentSizeLimit) { setError('此文件超过 100 MiB，无法打开。'); return; }
    const controller = new AbortController();
    readingPreview.current = action === 'preview';
    transfer.current = controller;
    const current = () => alive.current && transfer.current === controller && !controller.signal.aborted;
    const verifyCurrent = async () => {
      if (!current()) throw new AuthError('sessionChange');
      await verify();
      if (!current()) throw new AuthError('sessionChange');
    };
    setBusy(true);
    setError('');
    setResult('');
    setCanClear(false);
    let staged: StagedAttachment | undefined;
    try {
      await verifyCurrent();
      const mime = file.mime.split(';')[0].trim().toLowerCase();
      const text = mime.startsWith('text/') || mime === 'application/json';
      if (action === 'preview' && text && file.size <= attachmentPreviewLimit) {
        const bytes = memberRoomId === undefined ? await connection.downloadAttachment(workspace.slug, file.id, file.size, controller.signal) :
          await connection.downloadAttachment(workspace.slug, file.id, file.size, controller.signal, memberRoomId);
        await verifyCurrent();
        setPreview({ text: new TextDecoder().decode(bytes) });
        return;
      }
      staged = memberRoomId === undefined ? await connection.downloadAttachmentFile(workspace.slug, file.id, file.name, file.size, controller.signal) :
        await connection.downloadAttachmentFile(workspace.slug, file.id, file.name, file.size, controller.signal, memberRoomId);
      await verifyCurrent();
      if (action === 'download') {
        if (!staged.saveAs) throw new AuthError('storage');
        const saved = await staged.saveAs(mime, verifyCurrent, controller.signal);
        if (current()) setResult(saved ? '已保存到所选位置。' : '已取消保存。');
        return;
      }
      if (media && staged.mediaHandle) {
        previewFile.current = staged;
        setPreview({ media, handle: staged.mediaHandle });
        staged = undefined;
        return;
      }
      if (staged.localUri && file.size <= 16 * 1024 * 1024 && ['image/png', 'image/jpeg', 'image/webp'].includes(mime)) {
        const size = await Image.getSize(staged.localUri).catch(() => null);
        await verifyCurrent();
        if (size && size.width > 0 && size.height > 0 && size.width * size.height <= 24_000_000) {
          previewFile.current = staged;
          setPreview({ image: staged.localUri, ratio: size.width / size.height });
          staged = undefined;
          return;
        }
      }
      const format = documentFormat(file.name, mime);
      if (format) {
        const page = await staged.documentPage?.(format, 0).catch(() => undefined);
        await verifyCurrent();
        previewFile.current = staged;
        setPreview({ format, page, staged });
        staged = undefined;
        return;
      }
      if (memberRoomId !== undefined) {
        setResult('此文件无法在聊天室内预览。可下载到所选位置。');
        return;
      }
      staged.open(mime);
      staged = undefined;
    } catch (failure) {
      if (current()) {
        setError(errorMessage(failure));
        setCanClear(failure instanceof AttachmentSpaceError && failure.canClearViewed);
        if (failure instanceof AuthError && ['forbidden', 'missing'].includes(failure.kind)) onAccessLost?.();
      }
    } finally {
      staged?.discard();
      if (transfer.current === controller) { transfer.current = null; setBusy(false); }
    }
  }

  function confirmClear() {
    Alert.alert('清理已打开的附件？', '清理会使其他应用无法再次读取这些缓存文件。你仍可重新下载。', [
      { text: '取消', style: 'cancel' }, { text: '清理', style: 'destructive', onPress: async () => {
        if (!alive.current) return;
        try {
          await clearViewedAttachmentCache();
          if (alive.current) { setCanClear(false); setError(''); setResult('已清理已打开的附件，请重试。'); }
        } catch { if (alive.current) setError('暂时无法清理附件缓存，请重试。'); }
      } },
    ]);
  }

  return <View style={styles.field}>
    <View style={stacked ? styles.attachmentStack : styles.attachmentRow}>
      <ActionPressable accessibilityRole="button" accessibilityLabel={'打开附件 ' + file.name}
        disabled={disabled || busy} accessibilityState={{ disabled: disabled || busy }}
        onPress={() => void read('preview')} style={({ pressed }) => [stacked ? styles.stackedAttachmentName : styles.attachmentName,
          pressed && styles.navigationPressed]}>
        <Text style={styles.rowTitle}>{file.name}</Text>
        <Text style={styles.rowCaption}>{fileTypeLabel(file)} · {fileSizeLabel(file.size)}</Text>
      </ActionPressable>
      <Button title="下载" accessibilityLabel={'下载附件 ' + file.name} secondary disabled={disabled || busy}
        onPress={() => void read('download')} />
    </View>
    {busy && <View style={styles.field}>
      <Text style={styles.body} accessibilityLiveRegion="polite">{readingPreview.current ? '正在准备预览…' : '正在下载…'}</Text>
      <Button title={readingPreview.current ? '取消预览' : '取消下载'} secondary onPress={() => {
        transfer.current?.abort();
        setResult(readingPreview.current ? '已取消预览。' : '已取消下载。');
      }} />
    </View>}
    {!!error && <Text style={styles.notice} accessibilityRole="alert">{error}</Text>}
    {!!result && <Text style={styles.body} accessibilityLiveRegion="polite">{result}</Text>}
    {canClear && <Button title="清理已打开的附件" secondary onPress={confirmClear} />}
    {preview && !disabled && <Modal visible onRequestClose={closePreview}>
      <SafeAreaView style={styles.root} accessibilityViewIsModal>
        <ScrollView contentContainerStyle={[styles.paneContent, styles.widePane]}>
          <View style={styles.actions}><Button title="关闭附件预览" secondary onPress={closePreview} /></View>
          <Text accessibilityRole="header" style={styles.detailTitle}>附件预览 · {file.name}</Text>
          {'media' in preview ? <AttachmentMedia handle={preview.handle} kind={preview.media} height={Math.min(760, height * 0.72)}
            onError={() => {
              if (previewFile.current?.mediaHandle !== preview.handle) return;
              closePreview();
              setError('设备无法解码此媒体。可下载文件后查看。');
            }} /> : 'format' in preview ? <DocumentReader format={preview.format} initial={preview.page} file={preview.staged}
            verify={verify} denied={() => { closePreview(); onAccessLost?.(); }} open={memberRoomId !== undefined ? undefined : () => {
              const staged = preview.staged;
              void verify().then(() => {
                if (previewFile.current !== staged || !alive.current) return;
                staged.open(file.mime);
                previewFile.current = null; setPreview(undefined);
              }).catch(cause => {
                if (previewFile.current !== staged || !alive.current) return;
                closePreview(); setError(errorMessage(cause));
                if (cause instanceof AuthError && ['forbidden', 'missing'].includes(cause.kind)) onAccessLost?.();
              });
            }} /> : 'text' in preview ? <Text selectable style={styles.prose}>{preview.text || '空文件'}</Text> :
            <Image accessibilityLabel={file.name} resizeMethod="resize" resizeMode="contain" source={{ uri: preview.image }}
              style={{ width: '100%', aspectRatio: preview.ratio, maxHeight: Math.min(760, height * 0.72) }}
              onError={() => {
                closePreview();
                setError('图片无法解码。可下载文件后查看。');
              }} />}
        </ScrollView>
      </SafeAreaView>
    </Modal>}
  </View>;
}
