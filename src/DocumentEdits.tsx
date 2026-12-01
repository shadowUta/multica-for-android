import { useContext, useEffect, useRef, useState } from 'react';
import { TextInput, View } from 'react-native';
import { Button, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { replaceDocumentText, type DocScope, type DocumentBody } from './documents';
import { writeErrorMessage } from './WorkspaceWrite';
import type { ReplacementDraft } from './documentDrafts';

export function DocumentEdits({ scope, doc, onUpdate, onRefresh, onDirty, recovered, onDraft }: {
  scope: DocScope; doc: DocumentBody; onUpdate: (value: DocumentBody) => void;
  onRefresh: () => void; onDirty: (value: boolean) => void;
  recovered?: ReplacementDraft; onDraft: (value: ReplacementDraft | null) => void;
}) {
  const { styles } = useContext(ThemeContext);
  const input = useWorkspaceTextStyle([styles.input, styles.descriptionInput]);
  const [open, setOpen] = useState(!!recovered), [original, setOriginal] = useState(recovered?.original ?? ''),
    [replacement, setReplacement] = useState(recovered?.replacement ?? '');
  const [all, setAll] = useState(recovered?.all ?? false), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const active = useRef(false), live = useRef(false);
  const count = original ? doc.content.split(original).length - 1 : 0;
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  async function save() {
    if (active.current || !count || count !== 1 && !all || original === replacement) return;
    active.current = true; setBusy(true); setNotice('');
    try {
      const saved = await replaceDocumentText(scope, doc.id, original, replacement, all && count > 1);
      if (live.current) { onUpdate(saved); setOpen(false); onDirty(false); onDraft(null); setNotice('已保存局部修改。'); }
    } catch (error) { if (live.current) { setNotice(writeErrorMessage(error)); onRefresh(); } }
    finally { active.current = false; if (live.current) setBusy(false); }
  }
  return <View style={styles.field}>{open ? <>
    <Text style={styles.label}>查找原文</Text>
    <TextInput accessibilityLabel="查找原文" {...input} multiline value={original} editable={!busy}
      onChangeText={(value) => { setOriginal(value); setAll(false); onDraft({ kind: 'replace', original: value, replacement, all: false }); }} />
    <Text style={styles.label}>替换为</Text>
    <TextInput accessibilityLabel="替换为" {...input} multiline value={replacement} editable={!busy} onChangeText={(value) => {
      setReplacement(value); onDraft({ kind: 'replace', original, replacement: value, all });
    }} />
    <Text style={styles.body}>当前匹配 {count} 处</Text>
    {count > 1 && <Button secondary title={all ? '已选择替换全部匹配项' : '选择替换全部匹配项'} disabled={busy} onPress={() => {
      setAll(!all); onDraft({ kind: 'replace', original, replacement, all: !all });
    }} />}
    <Button title="确认替换" disabled={busy || !count || original === replacement || count !== 1 && !all} onPress={() => void save()} />
    <Button secondary title="取消局部编辑" disabled={busy} onPress={() => { setOpen(false); onDirty(false); onDraft(null); }} />
  </> : <Button secondary title="替换部分正文" onPress={() => {
    setOriginal(''); setReplacement(''); setAll(false); setNotice(''); setOpen(true); onDirty(true);
  }} />}
    {!!notice && <Text style={styles.notice} accessibilityLiveRegion="polite">{notice}</Text>}
  </View>;
}
