import { randomUUID } from 'expo-crypto';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Keyboard, View } from 'react-native';
import { AuthError } from './auth';
import { chatMessageLimit, type ChatDeliveryResult, type makeChatDelivery } from './chatDelivery';
import { Button, Text, ThemeContext } from './controls';
import { Field } from './ServiceControls';

const messages: Record<ChatDeliveryResult, string> = {
  ready: '',
  pending: '发送结果待核对。',
  receiptMissing: '服务尚未找到该发送的回执，结果仍未确认。',
  receiptDenied: '当前无法核对此发送的回执，请检查会话权限。',
  rejected: '服务拒绝了发送，消息未送达。',
  sent: '消息已发送。',
};

export function ChatComposer({ delivery, active, canSend, afterSent, onAccessDenied }: {
  delivery: ReturnType<typeof makeChatDelivery>;
  active: boolean;
  canSend: boolean;
  afterSent: () => void;
  onAccessDenied: (kind: 'forbidden' | 'missing') => void;
}) {
  const { styles } = useContext(ThemeContext);
  const [draft, setDraft] = useState('');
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
    void delivery.load().then((id) => {
      if (live) {
        setResult(id ? 'pending' : 'ready');
        setStorageError(false);
      }
    }, () => {
      if (live) setStorageError(true);
    });
    return () => { live = false; };
  }, [delivery, reload]);

  const pending = result === 'pending' || result === 'receiptMissing' || result === 'receiptDenied';

  async function act(check: boolean) {
    if (running.current || (check ? !pending : !allowed.current || !draft.trim())) return;
    running.current = true;
    setBusy(true);
    setReadError(false);
    Keyboard.dismiss();
    try {
      const outcome = check ? await delivery.reconcile(() => current.current) :
        await delivery.submit(draft.trim(), randomUUID, () => current.current && allowed.current);
      if (!current.current) return;
      setResult(outcome);
      if (outcome === 'sent') {
        setDraft('');
        afterSent();
      }
    } catch (cause) {
      if (!current.current) return;
      if (cause instanceof AuthError && (cause.kind === 'forbidden' || cause.kind === 'missing')) {
        onAccessDenied(cause.kind);
      } else if (cause instanceof AuthError && cause.kind === 'storage') {
        setStorageError(true);
      } else {
        setReadError(true);
      }
    } finally {
      running.current = false;
      if (current.current) setBusy(false);
    }
  }

  return <View style={styles.detailSection}>
    {!!result && messages[result] !== '' && <Text accessibilityLiveRegion="polite" style={styles.body}>{messages[result]}</Text>}
    {readError && <Text accessibilityRole="alert" style={styles.notice}>无法确认会话状态，消息未提交。</Text>}
    {storageError ? <>
      <Text accessibilityRole="alert" style={styles.notice}>无法读取或保存本机发送记录。</Text>
      <Button title="重新读取发送记录" secondary onPress={() => { setResult(undefined); setReload(reload + 1); }} />
    </> : pending ? <Button title={busy ? '正在核对…' : '核对发送结果'} secondary disabled={busy}
      onPress={() => void act(true)} /> : active ? <>
      <Field label="聊天消息" value={draft} editable={!!result && !busy && canSend} maxLength={chatMessageLimit}
        multiline onChangeText={(text) => setDraft(text.replaceAll('\0', ''))} />
      <Button title={busy ? '正在发送…' : '发送消息'} disabled={!result || busy || !canSend || !draft.trim()}
        onPress={() => void act(false)} />
    </> : <Text style={styles.rowCaption}>此会话已归档，无法发送新消息。</Text>}
  </View>;
}
