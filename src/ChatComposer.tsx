import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from 'expo-crypto';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Send from 'lucide-react-native/icons/send';
import { Keyboard, Pressable, ScrollView, TextInput, View } from 'react-native';
import { AuthError } from './auth';
import {
  chatMessageLimit, type ChatAttempt, type ChatDeliveryResult, type makeChatDelivery,
} from './chatDelivery';
import { Button, Text, ThemeContext, UiIcon } from './controls';

const messages: Partial<Record<ChatDeliveryResult, string>> = {
  receiptDenied: '当前无法核对此发送的回执，请检查会话权限。',
  rejected: '服务拒绝了发送，消息未送达。',
  invocationDenied: '当前无权调用此智能体，消息未送达。',
  sent: '消息已发送。',
  sameText: '请撰写不同的新消息。原发送仍待核对。',
};

export function ChatComposer({ delivery, active, archived, shortKeyboard, canSend, afterSent, afterReconcile }: {
  delivery: ReturnType<typeof makeChatDelivery>;
  active: boolean;
  archived: boolean;
  shortKeyboard: boolean;
  canSend: boolean;
  afterSent: () => void;
  afterReconcile: () => void;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const [draft, setDraft] = useState('');
  const [focused, setFocused] = useState(false);
  const [newMessage, setNewMessage] = useState(false);
  const [attempts, setAttempts] = useState<ChatAttempt[]>();
  const [result, setResult] = useState<ChatDeliveryResult>();
  const [busy, setBusy] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [readError, setReadError] = useState(false);
  const [reload, setReload] = useState(0);
  const current = useRef(false);
  const allowed = useRef(false);
  const running = useRef(false);

  useLayoutEffect(() => {
    current.current = true;
    return () => { current.current = false; };
  }, []);
  useLayoutEffect(() => {
    allowed.current = canSend && active;
  }, [active, canSend]);
  useEffect(() => {
    let live = true;
    void delivery.load().then((entries) => {
      if (live) {
        setAttempts(entries);
        setStorageError(false);
      }
    }, () => {
      if (live) setStorageError(true);
    });
    return () => { live = false; };
  }, [delivery, reload]);

  const canStartNew = !!attempts?.length && attempts.every((attempt) => attempt.receiptMissing && attempt.fingerprint);
  const composing = !!attempts && (!attempts.length || (canStartNew && newMessage));

  async function act(id?: string) {
    if (running.current || (!id && (!allowed.current || !composing || !draft.trim()))) return;
    running.current = true;
    setBusy(true);
    setReadError(false);
    setResult(undefined);
    Keyboard.dismiss();
    try {
      const outcome = id ? await delivery.reconcile(id, () => current.current) :
        await delivery.submit({
          content: draft.trim(), createId: randomUUID, newMessage,
          fingerprint: (attemptId, body) => digestStringAsync(CryptoDigestAlgorithm.SHA256, attemptId + ':' + body),
          isCurrent: () => current.current && allowed.current,
        });
      if (!current.current) return;
      if (outcome === 'sent') {
        if (id) afterReconcile();
        else afterSent();
      }
      const entries = await delivery.load();
      if (!current.current) return;
      setAttempts(entries);
      setResult(outcome);
      if (!id && (outcome === 'sent' || outcome === 'pending')) {
        setDraft('');
        setNewMessage(false);
      }
    } catch (cause) {
      if (!current.current) return;
      if (cause instanceof AuthError && cause.kind === 'storage') {
        setStorageError(true);
      } else if (!(cause instanceof AuthError && (cause.kind === 'forbidden' || cause.kind === 'missing'))) {
        setReadError(true);
      }
    } finally {
      running.current = false;
      if (current.current) setBusy(false);
    }
  }

  const sendDisabled = busy || !canSend || !draft.trim();
  return <ScrollView keyboardShouldPersistTaps="handled" style={{ flexGrow: 0, maxHeight: shortKeyboard ? '100%' : '45%',
    borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.background }}
    contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: shortKeyboard ? 0 : 6, gap: 5 }}>
    {result && messages[result] && <Text accessibilityLiveRegion="polite" style={styles.body}>{messages[result]}</Text>}
    {readError && <Text accessibilityRole="alert" style={styles.notice}>无法确认会话状态，消息未提交。</Text>}
    {storageError ? <>
      <Text accessibilityRole="alert" style={styles.notice}>无法读取或保存本机发送记录。</Text>
      <Button title="重新读取发送记录" secondary onPress={() => { setAttempts(undefined); setReload(reload + 1); }} />
    </> : <>
      {attempts?.map((attempt) => <View key={attempt.id} style={styles.field}>
        {attempts.length > 1 && <Text style={styles.label}>发送记录 {attempt.id.slice(-8)}</Text>}
        <Text accessibilityLiveRegion="polite" style={styles.body}>{attempt.receiptMissing
          ? '服务尚未找到该发送的回执，结果仍未确认。' : '发送结果待核对。'}</Text>
        {!attempt.fingerprint && <Text style={styles.rowCaption}>旧版记录缺少正文摘要。请先核对原发送结果。</Text>}
        <Button title="核对发送结果" secondary disabled={busy}
          accessibilityLabel={attempts.length > 1 ? '核对发送结果 ' + attempt.id.slice(-8) : undefined}
          onPress={() => void act(attempt.id)} />
      </View>)}
      {active && canStartNew && !composing && <Button title="撰写新消息" secondary disabled={busy || !canSend}
        onPress={() => { setNewMessage(true); setDraft(''); setResult(undefined); }} />}
      {active && composing && <>
        {!!attempts?.length && <Text style={styles.rowCaption}>请输入不同的新消息。原发送仍可核对。</Text>}
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
          <TextInput accessibilityLabel="聊天消息" placeholder="聊天消息" placeholderTextColor={colors.muted}
            value={draft} editable={!busy && canSend} maxLength={chatMessageLimit} multiline disableFullscreenUI
            selectionColor={colors.focus} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
            style={[styles.input, focused && styles.inputFocused, { flex: 1, minHeight: 48, maxHeight: 104 },
              shortKeyboard && { height: 48, paddingVertical: 0, includeFontPadding: false }]}
            onChangeText={(text) => setDraft(text.replaceAll('\0', ''))} />
          <Pressable accessibilityRole="button" accessibilityLabel={busy ? '正在处理…' : '发送消息'}
            accessibilityState={{ disabled: sendDisabled, busy }} disabled={sendDisabled} onPress={() => void act()}
            style={({ pressed }) => [styles.button, { width: 48, paddingHorizontal: 0, borderRadius: 12 },
              pressed && styles.pressed, sendDisabled && styles.disabled]}>
            <UiIcon icon={Send} color={colors.onPrimary} />
          </Pressable>
        </View>
      </>}
      {!active && <Text style={styles.rowCaption}>{archived ? '此会话已归档，无法发送新消息。' : '当前会话无法发送新消息。'}</Text>}
    </>}
  </ScrollView>;
}
