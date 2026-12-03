import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from 'expo-crypto';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import Send from 'lucide-react-native/icons/send';
import { Keyboard, ScrollView, TextInput, View } from 'react-native';
import { ChatComposerBar } from './ChatComposerBar';
import { ChatTurnControls } from './ChatTurnControls';
import {decodeRestoredFiles,type RestoredTurn,type TurnScope} from './chatTurns';
import { appendDictation } from './dictatedText';
import { AuthError, type PickedAttachment } from './auth';
import { pickAttachments, discardAttachment } from './attachmentSelection';
import {
  ChatFileAccessUnconfirmed, chatMessageLimit, displayChatBody, messageWithFiles, type ChatAttempt, type ChatDeliveryResult, type makeChatDelivery,
} from './chatDelivery';
import { Button, Text, ThemeContext } from './controls';
import { useWorkspaceForm } from './useWorkspaceForm';
import type { SessionStorage } from './session';

const messages: Partial<Record<ChatDeliveryResult, string>> = {
  receiptDenied: '当前无法核对此发送的回执，请检查会话权限。',
  rejected: '服务拒绝了发送，消息未送达。',
  invocationDenied: '当前无权调用此智能体，消息未送达。',
  sent: '消息已发送。',
  steered: '补充说明已送入正在生成的回复。',
  queued: '消息已发送，正在等待智能体处理。',
  sameText: '请撰写不同的新消息。原发送仍待核对。',
  retryMismatch: '正文与原消息不一致，请核对后重试。',
  attachmentsMissing: '消息已发送，服务未将所选附件关联到消息。',
  attachmentsUnverified: '消息已发送，暂时无法从会话记录核对附件。',
};

type FileDraft = { key: string; file: PickedAttachment; uploaded: boolean };
const fingerprint = (id: string, body: string) => digestStringAsync(CryptoDigestAlgorithm.SHA256, id + ':' + body);

const restoredDraftFields=['restoredFiles','restoreId'] as const;
export function ChatComposer({ scope, delivery, turnScope, active, archived, privateFiles = false, shortKeyboard, canSend, afterSent, afterReconcile }: {
  scope: { origin: string; userId: string; workspace: {id:string}; sessionId: string; storageFor: (key:string) => SessionStorage };
  delivery: ReturnType<typeof makeChatDelivery>;
  turnScope?:TurnScope;
  active: boolean;
  archived: boolean;
  privateFiles?: boolean;
  shortKeyboard: boolean;
  canSend: boolean;
  afterSent: () => void;
  afterReconcile: () => void;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const form = useWorkspaceForm(scope, 'chat.compose/' + scope.sessionId, { text: '',restoredFiles:'[]',restoreId:'' },restoredDraftFields);
  const draft = form.value.text;
  const decodedRestores=decodeRestoredFiles(form.value.restoredFiles);
  const restored=decodedRestores??[];
  const [steerHead,setSteerHead]=useState('');
  const [focused, setFocused] = useState(false);
  const [newMessage, setNewMessage] = useState(false);
  const [retryId, setRetryId] = useState('');
  const [retryDraft, setRetryDraft] = useState('');
  const [reviewFiles, setReviewFiles] = useState(false);
  const [attempts, setAttempts] = useState<ChatAttempt[]>();
  const [result, setResult] = useState<ChatDeliveryResult>();
  const [busy, setBusy] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [readError, setReadError] = useState(false);
  const [reload, setReload] = useState(0);
  const current = useRef(false);
  const composerScroll = useRef<ScrollView>(null);
  const allowed = useRef(false);
  const running = useRef(false);
  const selection = useRef<FileDraft[]>([]);
  const [attachments, setAttachments] = useState<FileDraft[]>([]);
  const [fileNotice, setFileNotice] = useState('');
  const transfer = useRef<AbortController>(undefined);
  const activeDelivery = useRef(delivery);

  function replaceFiles(next: FileDraft[]) {
    for (const old of selection.current) {
      if (!old.uploaded && !next.includes(old)) discardAttachment(old.file);
    }
    selection.current = next;
    setAttachments(next);
  }

  useLayoutEffect(() => {
    activeDelivery.current = delivery;
    return () => {
      transfer.current?.abort();
      for (const old of selection.current) if (!old.uploaded) discardAttachment(old.file);
      selection.current = [];
    };
  }, [delivery]);

  async function chooseFile() {
    if (!delivery.canAttach || running.current || !allowed.current) return;
    running.current = true;
    setBusy(true);
    setFileNotice('');
    const controller = new AbortController();
    transfer.current = controller;
    try {
      const selected = await pickAttachments(controller.signal);
      if (!selected.length) return;
      if (!current.current || activeDelivery.current !== delivery || !allowed.current || restored.length+selection.current.length + selected.length > 16) {
        selected.forEach(discardAttachment);
        if (current.current && activeDelivery.current === delivery && allowed.current) setFileNotice('每条消息最多可选择 16 个附件。');
        return;
      }
      replaceFiles([...selection.current, ...selected.map(file => ({ key: file.id, file, uploaded: false }))]);
    } catch {
      if (current.current) setFileNotice('无法读取所选文件。请重新选择。');
    } finally {
      if (transfer.current === controller) transfer.current = undefined;
      running.current = false;
      if (current.current) setBusy(false);
    }
  }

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
  async function restore(r:RestoredTurn) {
    if(!composing || !form.ready || !decodedRestores || !allowed.current || running.current)throw new AuthError('conflict');
    if(form.value.restoreId===r.id){await form.flush();return;}
    const files=[...restored,...r.files.filter(f=>!restored.some(old=>old.id===f.id))];
    const text=[draft,displayChatBody({role:'user',kind:'',content:r.content,attachments:r.files})].filter(Boolean).join('\n\n');
    if(files.length+selection.current.length>16 || messageWithFiles(text,files).length>chatMessageLimit)throw new AuthError('request');
    form.change({text,restoredFiles:JSON.stringify(files),restoreId:r.id});
    await form.flush();
  }

  async function act(id?: string, resubmit = false, allowWorkspaceFiles = false) {
    if (running.current || (!id && (!allowed.current || !composing || !form.ready || !decodedRestores || !!form.error || (!draft.trim() && !selection.current.length && !restored.length)))) return;
    if (!id && (selection.current.length || restored.length) && !privateFiles && !allowWorkspaceFiles) {
      Keyboard.dismiss();
      setReviewFiles(true);
      return;
    }
    setReviewFiles(false);
    running.current = true;
    setBusy(true);
    setReadError(false);
    setResult(undefined);
    setFileNotice('');
    Keyboard.dismiss();
    try {
      const sameView = () => current.current && activeDelivery.current === delivery;
      const isCurrent = () => sameView() && allowed.current;
      const sent = id ? undefined : await form.flush();
      if (!sameView()) return;
      for (const file of id ? [] : selection.current.filter(entry => !entry.uploaded)) {
        if (!isCurrent()) return;
        const controller = new AbortController();
        transfer.current = controller;
        try {
          const uploaded = await delivery.upload(file.file, controller.signal, isCurrent, allowWorkspaceFiles);
          if (!sameView() || !selection.current.includes(file)) return;
          replaceFiles(selection.current.map(entry => entry === file ? { ...file, file: uploaded, uploaded: true } : entry));
          if (!allowed.current) return;
        } catch (error) {
          if (sameView() && selection.current.includes(file)) {
            if (error instanceof ChatFileAccessUnconfirmed) { setReviewFiles(true); return; }
            replaceFiles(selection.current.filter(entry => entry !== file));
            setFileNotice(selection.current.length ? file.file.name + ' 上传未确认，消息尚未提交。其他附件已保留，可核对后重新选择此文件。' :
              '附件上传未确认，消息尚未提交。请核对后重新选择文件。');
          }
          return;
        } finally {
          transfer.current = undefined;
        }
      }
      const files = id ? [] : [...restored,...selection.current.map(entry => entry.file)];
      const content = messageWithFiles(draft, files);
      if (!id && content.length > chatMessageLimit) {
        setFileNotice('正文和附件链接超出消息长度，请缩短正文。');
        return;
      }
      let began = false;
      const outcome = id ? resubmit ? await delivery.retry(id, retryDraft, fingerprint, isCurrent, form.clearVersion) :
        await delivery.reconcile(id, sameView, fingerprint, form.clearVersion) : await delivery.submit({
          content, ...(files.length ? { attachmentIds: files.map(file => file.id), attachmentNames: files.map(file => file.name) } : {}),
          createId: () => { began = true; return randomUUID(); }, newMessage, fingerprint, isCurrent,
          ...(steerHead && {steerHead}),
          reportMode:!!turnScope,
          draftVersion: sent?.version, clearDraft: form.clearVersion,
        });
      const accepted = outcome === 'sent' || outcome==='steered' || outcome==='queued' || outcome === 'attachmentsMissing' || outcome === 'attachmentsUnverified';
      const consumed = !id && (accepted || (began && outcome === 'pending'));
      if (began && outcome === 'pending') await form.clear(sent);
      if (!sameView()) return;
      if (accepted) {
        if (id) afterReconcile();
        else afterSent();
      }
      const entries = await delivery.load();
      if (!sameView()) return;
      setAttempts(entries);
      setResult(outcome);
      if (resubmit && outcome !== 'retryMismatch') setRetryId('');
      if (consumed) {
        setSteerHead('');
        if (outcome === 'pending') setRetryDraft(draft);
        replaceFiles([]);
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

  const sendDisabled = busy || !canSend || !form.ready || !decodedRestores || !!form.error || (!draft.trim() && !attachments.length && !restored.length);
  return <ScrollView ref={composerScroll} keyboardShouldPersistTaps="handled" style={{ flexGrow: 0, maxHeight: shortKeyboard ? '100%' : '45%',
    borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.background }}
    contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: shortKeyboard ? 0 : 6, gap: 5 }}>
    {turnScope && !shortKeyboard && <ChatTurnControls scope={turnScope} disabled={busy||!canSend} canImport={composing && form.ready && active}
      onRestore={restore} onSteer={setSteerHead} changed={afterReconcile}/>}
    {!!steerHead && <Button secondary title="正在补充当前回复，改为排队" disabled={busy} onPress={()=>setSteerHead('')}/>}
    {!decodedRestores && <Button danger title="取回的附件记录损坏，移除记录并保留正文" disabled={busy}
      onPress={()=>form.change({restoredFiles:'[]',restoreId:''})}/>}
    {result && messages[result] && <Text accessibilityLiveRegion="polite" style={styles.body}>{messages[result]}</Text>}
    {!!fileNotice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{fileNotice}</Text>}
    {readError && <Text accessibilityRole="alert" style={styles.notice}>无法确认会话状态，消息未提交。</Text>}
    {!!form.error && <Button title={form.error + ' 重试'} secondary onPress={form.retry} />}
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
        {active && attempt.receiptMissing && attempt.fingerprint && (!attempt.attachmentIds || attempt.attachmentNames) &&
          (retryId === attempt.id ? <>
            {attempt.attachmentNames?.map((name, index) => <Text key={attempt.attachmentIds![index]} style={styles.rowCaption}>{name}</Text>)}
            <TextInput accessibilityLabel="原消息正文" placeholder="原消息正文" multiline value={retryDraft}
              maxLength={chatMessageLimit} editable={!busy} style={styles.input} onChangeText={setRetryDraft} />
            <Button title="确认重试原消息" disabled={busy || !canSend || (!retryDraft.trim() && !attempt.attachmentIds)}
              onPress={() => void act(attempt.id, true)} />
            <Button title="取消重试" secondary disabled={busy} onPress={() => setRetryId('')} />
          </> : <Button title="重试原消息" secondary disabled={busy || !canSend} onPress={() => { setRetryId(attempt.id); setResult(undefined); }} />)}
      </View>)}
      {active && canStartNew && !composing && <Button title="撰写新消息" secondary disabled={busy || !canSend}
        onPress={() => { setNewMessage(true); setResult(undefined); }} />}
      {active && composing && <>
        {!!attempts?.length && <Text style={styles.rowCaption}>请输入不同的新消息。原发送仍可核对。</Text>}
        {restored.map(file=><View key={file.id} style={styles.rowMeta}><Text style={styles.rowCaption}>{file.name}</Text>
          <Button danger title={'移除取回的附件 '+file.name} disabled={busy} onPress={()=>{
            form.change({restoredFiles:JSON.stringify(restored.filter(f=>f.id!==file.id))});
          }}/></View>)}
        {attachments.map(entry => <View key={entry.key} style={styles.rowMeta}>
          <Text style={styles.rowCaption}>{entry.file.name}</Text>
          <Button danger title="移除附件" accessibilityLabel={attachments.length === 1 ? '移除附件' : '移除附件 ' + entry.file.name}
            disabled={busy} onPress={() => { replaceFiles(selection.current.filter(file => file !== entry)); setFileNotice(''); }} />
        </View>)}
        {reviewFiles && (attachments.length+restored.length)>0 && <View style={styles.field}>
          <Text accessibilityRole="alert" style={styles.body}>此服务尚未确认私聊文件的访问权限。其他工作区成员可能读取这些附件。请只发送可在工作区内共享的文件。</Text>
          <View style={styles.actions}>
            <Button icon={Send} title="确认发送这些文件" disabled={sendDisabled} onPress={() => void act(undefined, false, true)} />
            <Button icon={ChevronLeft} title="返回检查文件" secondary onPress={() => setReviewFiles(false)} />
          </View>
        </View>}
        <ChatComposerBar key={scope.sessionId} canAttach={delivery.canAttach && attachments.length+restored.length < 16} disabled={busy || !canSend}
          onDictation={form.ready && active ? spoken=>{
            const value=appendDictation(draft,spoken,chatMessageLimit);
            if(value===undefined)return false;
            form.change({text:value});return true;
          }:undefined}
          attachmentLabel="选择聊天附件" choose={chooseFile} sendLabel={busy ? '正在处理…' : '发送消息'}
          sendDisabled={sendDisabled} busy={busy} onSend={() => void act()}
          onToolsLayout={() => composerScroll.current?.scrollToEnd({ animated: false })}>
          {closeTools => <TextInput accessibilityLabel="聊天消息" placeholder="聊天消息" placeholderTextColor={colors.muted}
            value={draft} editable={form.ready && !busy && canSend} maxLength={chatMessageLimit} multiline disableFullscreenUI
            selectionColor={colors.focus} onFocus={() => { closeTools(); setFocused(true); }} onBlur={() => setFocused(false)}
            style={[styles.input, focused && styles.inputFocused, { flex: 1, minWidth: 0, fontSize: 15, minHeight: 48, maxHeight: 104 },
              shortKeyboard && { height: 48, paddingVertical: 0, includeFontPadding: false }]}
            onChangeText={(text) => form.change({text:text.replaceAll('\0', '')})} />}
        </ChatComposerBar>
      </>}
      {!active && <Text style={styles.rowCaption}>{archived ? '此会话已归档，无法发送新消息。' : '当前会话无法发送新消息。'}</Text>}
    </>}
  </ScrollView>;
}
