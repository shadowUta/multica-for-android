import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState, TextInput, View } from 'react-native';
import Check from 'lucide-react-native/icons/check';
import Copy from 'lucide-react-native/icons/copy';
import KeyRound from 'lucide-react-native/icons/key-round';
import Trash2 from 'lucide-react-native/icons/trash-2';
import { AuthError } from './auth';
import { Button, EmptyState, ReadStatus, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { personalTokens, createPersonalToken, revokePersonalToken, tokenDurations, type TokenDuration } from './personalTokens';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';
import type { WorkspaceConnection } from './workspaces';

function localDate(value: string) { return new Date(value).toLocaleDateString(); }

export function PersonalTokenSettings({ connection, userId }: { connection: WorkspaceConnection; userId: string }) {
  const { styles, colors } = useContext(ThemeContext);
  const input = useWorkspaceTextStyle(styles.input);
  const [name, setName] = useState('');
  const [expiry, setExpiry] = useState<TokenDuration>(90);
  const [secret, setSecret] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [removing, setRemoving] = useState('');
  const read = useForegroundRead(useCallback(() => personalTokens(connection), [connection]), 60_000, 0);
  const write = useWorkspaceWrite(userId);
  const visit = useRef(0);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'active') {
        visit.current++;
        setSecret('');
        setRevealed(false);
      }
    });
    return () => { visit.current++; sub.remove(); };
  }, []);

  function create() {
    if (!name.trim() || !read.data || secret || uncertain) return;
    const at = visit.current;
    void write.run(async live => {
      try {
        const result = await createPersonalToken(connection, name, expiry);
        if (!live()) return '';
        setName(''); setExpiry(90); setRevealed(false);
        if (at !== visit.current || AppState.currentState !== 'active') {
          return '令牌已创建。若未保存，请撤销后重新创建。';
        }
        setSecret(result.secret);
        return '';
      } catch (error) {
        if (live() && (!(error instanceof AuthError) || ['network','server','protocol'].includes(error.kind))) {
          setUncertain(true);
          return '未收到完整创建结果。请核对下方列表，撤销未保存的新令牌。';
        }
        throw error;
      }
    }, read.refresh);
  }
  function copy(command: boolean) {
    if (!secret) return;
    void write.run(async () => {
      const { requireNativeModule } = await import('expo');
      await requireNativeModule<{ copy: (value: string) => Promise<void> }>('MulticaSensitiveClipboard')
        .copy(command ? 'multica login --token ' + secret : secret);
      return command ? '登录命令已复制。' : '令牌已复制。';
    });
  }
  function revoke(id: string) {
    if (id !== removing || !read.data?.some(t => t.id === id)) return;
    void write.run(async live => {
      await revokePersonalToken(connection, id);
      if (live()) setRemoving('');
      return '令牌已撤销。';
    }, read.refresh);
  }
  return <View style={styles.form}>
    <Text accessibilityRole="header" style={styles.detailTitle}>个人 API Token</Text>
    <Text style={styles.body}>为 CLI 或脚本创建个人访问令牌。令牌可使用当前账号获准的接口。</Text>
    {secret ? <View style={styles.detailSection}>
      <Text style={styles.rowTitle}>保存新令牌</Text>
      <Text style={styles.body}>完整令牌只在这一次返回。请在离开前复制到自己的密码管理器。</Text>
      {revealed && <Text selectable style={styles.codeText}>{secret}</Text>}
      <View style={styles.actions}>
        <Button secondary icon={KeyRound} title={revealed ? '隐藏令牌' : '显示令牌'} onPress={() => setRevealed(!revealed)} />
        <Button secondary icon={Copy} title="复制令牌" disabled={write.busy} onPress={() => copy(false)} />
        <Button secondary icon={Copy} title="复制 CLI 登录命令" disabled={write.busy} onPress={() => copy(true)} />
        <Button icon={Check} title="我已保存" disabled={write.busy} onPress={() => { setSecret(''); setRevealed(false); write.clearNotice(); }} />
      </View>
    </View> : read.data && <View style={styles.detailSection}>
      <Text style={styles.label}>令牌名称</Text>
      <TextInput {...input} accessibilityLabel="令牌名称" placeholder="例如：我的笔记本" placeholderTextColor={colors.muted}
        editable={!write.busy} value={name} onChangeText={setName} />
      <Text style={styles.label}>有效期</Text>
      <View style={styles.actions}>{tokenDurations.map(days =>
        <Button key={days} secondary={expiry !== days} icon={expiry === days ? Check : undefined}
          title={days ? days + ' 天' : '长期有效'} disabled={write.busy} onPress={() => setExpiry(days)} />)}</View>
      {uncertain ? <Button secondary title="已核对令牌列表" disabled={write.busy || read.loading} onPress={() => setUncertain(false)} /> :
        <Button icon={KeyRound} title="创建令牌" disabled={!name.trim() || write.busy} onPress={create} />}
    </View>}
    <WriteNotice text={write.notice} />
    <ReadStatus {...read} heading="我的令牌" label="个人令牌" onRefresh={() => void read.refresh()} />
    {read.data?.length === 0 && <EmptyState>还没有个人令牌。</EmptyState>}
    {read.data?.map(t => <View key={t.id} style={styles.detailSection}>
      <Text style={styles.rowTitle}>{t.name}</Text>
      <Text style={styles.rowCaption}>{t.prefix}… · {localDate(t.created)} 创建</Text>
      <Text style={styles.body}>{t.used ? '最近使用 ' + localDate(t.used) : '尚未使用'} · {t.expires ? localDate(t.expires) + ' 到期' : '长期有效'}</Text>
      {removing === t.id ? <View style={styles.confirmation}>
        <Text style={styles.body}>撤销「{t.name}」后，使用它的客户端需要重新登录。</Text>
        <View style={styles.actions}>
          <Button title="确认撤销" icon={Trash2} danger disabled={write.busy} onPress={() => revoke(t.id)} />
          <Button title="保留令牌" secondary disabled={write.busy} onPress={() => setRemoving('')} />
        </View>
      </View> : <Button title="撤销" accessibilityLabel={'撤销' + t.name} icon={Trash2} danger secondary
        disabled={write.busy} onPress={() => setRemoving(t.id)} />}
    </View>)}
  </View>;
}
