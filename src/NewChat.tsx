import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { AuthError } from './auth';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { createChatSession, listChatAgents } from './personal';
import type { SessionStorage } from './session';
import { useRead } from './useRead';
import {QuickChatChoice} from './QuickChatChoice';
import type { Agent, WorkspaceConnection, WorkspaceScope } from './workspaces';

type Props = {
  connection: WorkspaceConnection; workspace: WorkspaceScope; userId: string; storage: SessionStorage;
  preferenceStorage?:SessionStorage;lastAgentId?:string;
  onCreated: (id: string) => void; refresh: () => Promise<{ data?: unknown; error?: unknown } | undefined>; disabled: boolean;
};

function ChatAgents({ connection, workspace, userId, choose, disabled }: Pick<Props, 'connection' | 'workspace' | 'userId' | 'disabled'> & {
  choose: (agent: Agent) => void;
}) {
  const { styles } = useContext(ThemeContext);
  const read = useCallback(() => listChatAgents(connection, workspace, userId), [connection, workspace, userId]);
  const agents = useRead(read);
  return <View style={styles.field}>
    <ReadStatus {...agents} label="可聊天的智能体" onRefresh={() => void agents.refresh()} />
    {!agents.error && agents.data?.length === 0 && <Text style={styles.body}>当前没有可调用的智能体。</Text>}
    {!agents.error && agents.data?.map(agent => <Button key={agent.id} title={'与' + agent.name + '聊天'} secondary
      disabled={disabled} onPress={() => choose(agent)} />)}
  </View>;
}

export function NewChat({ connection, workspace, userId, storage, preferenceStorage, lastAgentId, onCreated, refresh, disabled }: Props) {
  const { styles } = useContext(ThemeContext);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const [readBack, setReadBack] = useState(false);
  const [ready, setReady] = useState(false);
  const [retry, setRetry] = useState(0);
  const scope = useRef<SessionStorage | undefined>(undefined);
  const locked = useRef(false);
  useLayoutEffect(() => {
    scope.current = storage;
    const load = () => storage.read().then(value => {
      if (scope.current !== storage) return;
      setPending(value !== null && value !== 'null');
      setReady(true);
    }, () => { if (scope.current === storage) setNotice('无法读取本机创建记录。'); });
    void load();
    return () => { scope.current = undefined; };
  }, [storage, retry]);

  async function create(agent: Agent) {
    if (disabled || !ready || pending || locked.current) return;
    locked.current = true;
    setBusy(true); setNotice('');
    let attempted = false;
    try {
      const saved = await storage.read();
      if (saved !== null && saved !== 'null') {
        if (scope.current === storage) setPending(true);
        return;
      }
      if (!(await listChatAgents(connection, workspace, userId)).some(value => value.id === agent.id)) {
        throw new AuthError('forbidden');
      }
      if (scope.current !== storage) return;
      await storage.write(JSON.stringify({ agentId: agent.id }));
      if (scope.current !== storage) { await storage.write('null'); return; }
      attempted = true;
      const session = await createChatSession(connection, workspace, userId, agent.id);
      await storage.write('null');
      if (scope.current === storage) { void refresh(); onCreated(session.id); }
    } catch (cause) {
      const rejected = cause instanceof AuthError && ['forbidden', 'missing', 'signedOut', 'request', 'rateLimit'].includes(cause.kind);
      if (attempted && rejected) await storage.write('null').catch(() => {});
      if (scope.current !== storage) return;
      if (attempted && !rejected) { setPending(true); setChoosing(false); setReadBack(false); void refresh(); }
      else setNotice(rejected ? '当前无法使用此智能体创建会话。' : '暂时无法核对智能体或保存创建记录。');
    } finally {
      locked.current = false;
      if (scope.current === storage) setBusy(false);
    }
  }

  async function check() {
    if (locked.current) return;
    locked.current = true; setBusy(true); setNotice('');
    try {
      if (readBack) await storage.write('null');
      else if (!(await refresh())?.data) throw new AuthError('network');
      if (scope.current !== storage) return;
      if (readBack) { setPending(false); setReadBack(false); } else setReadBack(true);
    } catch { if (scope.current === storage) setNotice('无法核对创建记录，请重试。'); }
    finally { locked.current = false; if (scope.current === storage) setBusy(false); }
  }

  return <View style={styles.field}>
    {pending ? <>
      <Text style={styles.body}>上次创建会话的结果待核对，请查看下方会话列表。</Text>
      <Button secondary title={readBack ? '已核对，结束本次创建记录' : '刷新并核对会话'} disabled={busy || disabled} onPress={() => void check()} />
    </> : <>
      <Button secondary title={choosing ? '取消新建会话' : '新建会话'} disabled={!ready || busy || disabled}
        onPress={() => { setChoosing(!choosing); setNotice(''); }} />
      {choosing && <ChatAgents connection={connection} workspace={workspace} userId={userId}
        disabled={busy || disabled} choose={agent => void create(agent)} />}
      {!choosing&&preferenceStorage&&<QuickChatChoice storage={preferenceStorage} workspace={workspace} connection={connection} userId={userId}
        last={lastAgentId} disabled={!ready||busy||disabled} start={agent=>void create(agent)}/>}
    </>}
    {!!notice && <Text style={styles.notice} accessibilityRole="alert">{notice}</Text>}
    {!ready && !!notice && <Button secondary title="重新读取创建记录" onPress={() => { setNotice(''); setRetry(retry + 1); }} />}
  </View>;
}
