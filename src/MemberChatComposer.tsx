import { randomUUID } from 'expo-crypto';
import ListChecks from 'lucide-react-native/icons/list-checks';
import RotateCcw from 'lucide-react-native/icons/rotate-ccw';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, ScrollView, TextInput, View } from 'react-native';
import { AuthError, type PickedAttachment } from './auth';
import { discardAttachment, pickAttachments } from './attachmentSelection';
import { Button, Text, ThemeContext } from './controls';
import { ChatComposerBar } from './ChatComposerBar';
import { appendDictation } from './dictatedText';
import {
  memberChatFileLimit,
  memberChatMaxFiles,
  memberChatTextLimit,
  postRoomMessage,
  readRoomReceipt,
  uploadRoomFile,
  type RoomSubmission,
} from './memberChat';
import type { MemberChatContext } from './MemberChatScreen';
import { useWorkspaceForm } from './useWorkspaceForm';

type Choice = { operation: string; name: string; mime: string; size: number; uploaded?: string };
function savedChoices(raw: string): Choice[] | undefined {
  try {
    const list: unknown = JSON.parse(raw);
    if (
      !Array.isArray(list) ||
      list.length > memberChatMaxFiles ||
      list.some(
        (f) =>
          !f ||
          typeof f.operation !== 'string' ||
          typeof f.name !== 'string' ||
          typeof f.mime !== 'string' ||
          !Number.isSafeInteger(f.size) ||
          (f.uploaded !== undefined && typeof f.uploaded !== 'string'),
      )
    )
      return;
    return list;
  } catch {
    return;
  }
}

export function MemberChatComposer({
  scope,
  roomId,
  canSend,
  afterSent,
  denied,
}: {
  scope: MemberChatContext;
  roomId: string;
  canSend: boolean;
  afterSent: () => void;
  denied: () => void;
}) {
  const { styles, colors } = useContext(ThemeContext);
  const form = useWorkspaceForm(scope, 'member-chat.compose/' + roomId, {
    text: '',
    files: '[]',
    submissionId: '',
  });
  const choices = useMemo(() => savedChoices(form.value.files), [form.value.files]);
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [missingReceipt, setMissingReceipt] = useState(false);
  const picked = useRef(new Map<string, PickedAttachment>());
  const active = useRef(false),
    allowed = useRef(false),
    running = useRef(false),
    restored = useRef(false);
  const transfer = useRef<AbortController>(undefined);
  const composerScroll = useRef<ScrollView>(null);
  useLayoutEffect(() => {
    allowed.current = canSend;
  }, [canSend]);
  useLayoutEffect(() => {
    active.current = true;
    const files = picked.current;
    return () => {
      active.current = false;
      transfer.current?.abort();
      files.forEach((file) => discardAttachment(file));
      files.clear();
    };
  }, []);
  function start() {
    if (!active.current || !allowed.current || running.current || !form.ready || form.error || !choices)
      return false;
    running.current = true;
    setBusy(true);
    setNotice('');
    return true;
  }
  function finish() {
    running.current = false;
    transfer.current = undefined;
    if (active.current) setBusy(false);
  }
  function onError(error: unknown, fallback: string) {
    if (!active.current) return;
    if (error instanceof AuthError && (error.kind === 'forbidden' || error.kind === 'missing')) denied();
    else setNotice(fallback);
  }
  async function pick() {
    if (form.value.submissionId || !start()) return;
    const abort = new AbortController();
    transfer.current = abort;
    try {
      const files = await pickAttachments(abort.signal);
      if (!active.current) {
        files.forEach(discardAttachment);
        return;
      }
      const next = [...choices!],
        additions = new Map<string, PickedAttachment>();
      for (const file of files) {
        const match = next.find(
          (f) =>
            !f.uploaded &&
            !picked.current.has(f.operation) &&
            !additions.has(f.operation) &&
            f.name === file.name &&
            f.mime === file.mime &&
            f.size === file.size,
        );
        const operation = match?.operation ?? randomUUID();
        if (!match) next.push({ operation, name: file.name, mime: file.mime, size: file.size });
        additions.set(operation, file);
      }
      if (next.length > memberChatMaxFiles || files.some((f) => f.size > memberChatFileLimit)) {
        files.forEach(discardAttachment);
        setNotice(
          '每条消息最多 ' +
            memberChatMaxFiles +
            ' 个文件，每个文件最多 ' +
            memberChatFileLimit / (1024 * 1024) +
            ' MiB。',
        );
        return;
      }
      additions.forEach((file, key) => picked.current.set(key, file));
      if (files.length) form.change({ files: JSON.stringify(next) });
    } catch {
      if (active.current) setNotice('无法读取所选文件，请重新选择。');
    } finally {
      finish();
    }
  }
  function remove(item: Choice) {
    if (!choices || running.current || form.value.submissionId) return;
    const file = picked.current.get(item.operation);
    if (file) {
      discardAttachment(file);
      picked.current.delete(item.operation);
    }
    form.change({ files: JSON.stringify(choices.filter((f) => f.operation !== item.operation)) });
    setNotice('');
  }
  function payload(submissionId: string, files: Choice[]): RoomSubmission {
    if (files.some((f) => !f.uploaded)) throw new AuthError('storage');
    return { submissionId, content: form.value.text, attachmentIds: files.map((f) => f.uploaded!) };
  }
  async function confirmed(version: string) {
    await form.clearVersion(version);
    if (active.current) {
      setNotice('消息已发送。');
      setMissingReceipt(false);
      afterSent();
    }
  }
  async function reconcile() {
    if (!form.value.submissionId || !form.entry || !start()) return;
    try {
      const message = await readRoomReceipt(scope, roomId, payload(form.value.submissionId, choices!));
      if (message) await confirmed(form.entry.version);
      else if (active.current) {
        setMissingReceipt(true);
        setNotice('服务尚未收到此消息，可用原编号重试。');
      }
    } catch (error) {
      onError(error, '暂时无法核对发送结果。');
    } finally {
      finish();
    }
  }
  useEffect(() => {
    if (form.ready && canSend && !restored.current) {
      restored.current = true;
      if (form.value.submissionId) void reconcile();
    }
  }, [form.ready, canSend, form.value.submissionId]);
  async function send() {
    if ((form.value.submissionId && !missingReceipt) || !start()) return;
    Keyboard.dismiss();
    setMissingReceipt(false);
    const abort = new AbortController();
    transfer.current = abort;
    let recorded = !!form.value.submissionId;
    try {
      // Store the immutable file operation IDs before any upload can reach the server.
      await form.flush();
      if (!active.current || !allowed.current) return;
      let next = [...choices!];
      for (const item of next) {
        if (!active.current || !allowed.current) return;
        if (item.uploaded) continue;
        const file = picked.current.get(item.operation);
        if (!file) {
          setNotice('请重新选择草稿中的文件，或将它移除。');
          return;
        }
        const uploaded = await uploadRoomFile(scope, roomId, file, item.operation, abort.signal);
        if (!active.current) return;
        next = next.map((f) => (f.operation === item.operation ? { ...f, uploaded: uploaded.id } : f));
        form.change({ files: JSON.stringify(next) });
        await form.flush();
        discardAttachment(file);
        picked.current.delete(item.operation);
      }
      if (!active.current || !allowed.current) return;
      const id = form.value.submissionId || randomUUID();
      if (!recorded) form.change({ files: JSON.stringify(next), submissionId: id });
      const entry = await form.flush();
      if (!active.current || !allowed.current || !entry || entry.fields.submissionId !== id) return;
      recorded = true;
      await postRoomMessage(scope, roomId, payload(id, next), () => active.current && allowed.current);
      await confirmed(entry.version);
    } catch (error) {
      if (recorded && active.current && error instanceof AuthError && error.kind === 'request') {
        form.change({ submissionId: '' });
        setNotice('服务拒绝了这条消息，请核对正文与附件。');
      } else onError(error, recorded ? '发送结果待核对。' : '附件尚未全部发送。可重试，已上传的文件会保留。');
    } finally {
      finish();
    }
  }
  const pending = !!form.value.submissionId,
    blocked = !canSend || busy || !form.ready || !!form.error || !choices;
  const missingFile = choices?.some((f) => !f.uploaded && !picked.current.has(f.operation));
  const tooLong = Array.from(form.value.text).length > memberChatTextLimit;
  return (
    <ScrollView
      ref={composerScroll}
      keyboardShouldPersistTaps="handled"
      style={{
        flexGrow: 0,
        maxHeight: '45%',
        backgroundColor: colors.background,
        borderTopColor: colors.border,
        borderTopWidth: 1,
      }}
      contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 6, gap: 6 }}
    >
      {!!notice && (
        <Text accessibilityLiveRegion="polite" style={styles.body}>
          {notice}
        </Text>
      )}
      {!choices && (
        <Text accessibilityRole="alert" style={styles.notice}>
          本机附件记录无法读取。
        </Text>
      )}
      {!!form.error && <Button secondary title={form.error + ' 重试'} onPress={form.retry} />}
      {pending ? (
        <View style={styles.field}>
          <Text style={styles.rowCaption}>上次发送结果待核对。</Text>
          <View style={styles.actions}>
            <Button secondary icon={ListChecks} title="核对发送结果" disabled={blocked} onPress={() => void reconcile()} />
            {missingReceipt && <Button icon={RotateCcw} title="重试原消息" disabled={blocked} onPress={() => void send()} />}
          </View>
        </View>
      ) : (
        <>
          {choices?.map((f) => (
            <View key={f.operation} style={styles.rowGroup}>
              <Text style={styles.authorLabel}>{f.name}</Text>
              <Text style={styles.rowCaption}>
                {f.uploaded ? '已上传，等待发送' : picked.current.has(f.operation) ? '待上传' : '请重新选择文件'}
              </Text>
              <View style={styles.actions}>
                <Button
                  secondary
                  danger title="移除"
                  accessibilityLabel={'移除附件 ' + f.name}
                  disabled={blocked}
                  onPress={() => remove(f)}
                />
              </View>
            </View>
          ))}
          {tooLong && (
            <Text accessibilityRole="alert" style={styles.notice}>
              每条消息最多 16,000 个字符。
            </Text>
          )}
          <ChatComposerBar key={roomId} canAttach={!!scope.connection.uploadMemberRoomFile && (!choices || choices.length < memberChatMaxFiles || !!missingFile)}
            disabled={blocked}
            onDictation={blocked?undefined:spoken=>{
              const value=appendDictation(form.value.text,spoken,memberChatTextLimit);
              if(value===undefined)return false;
              form.change({text:value});return true;
            }}
            attachmentLabel="选择成员聊天附件" choose={pick} sendLabel="发送成员消息" busy={busy}
            sendDisabled={blocked || !!missingFile || tooLong || (!form.value.text.trim() && !choices?.length)}
            onSend={() => void send()} onToolsLayout={() => composerScroll.current?.scrollToEnd({ animated: false })}>
            {closeTools => <TextInput
              multiline
              disableFullscreenUI
              accessibilityLabel="成员聊天消息"
              placeholder="写消息"
              placeholderTextColor={colors.muted}
              editable={!blocked}
              value={form.value.text}
              onFocus={closeTools}
              onChangeText={(text) => form.change({ text: text.replaceAll('\0', '') })}
              style={[styles.input, { flex: 1, minWidth: 0, fontSize: 15, minHeight: 48, maxHeight: 104 }]}
            />}
          </ChatComposerBar>
        </>
      )}
    </ScrollView>
  );
}
