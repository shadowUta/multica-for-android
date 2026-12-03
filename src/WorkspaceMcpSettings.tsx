import { useCallback, useContext, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { AppState, ScrollView, View } from 'react-native';
import Cable from 'lucide-react-native/icons/cable';
import Plus from 'lucide-react-native/icons/plus';
import { type AdminScope } from './administrationApi';
import { AuthError } from './auth';
import { AgentMcpPanel } from './AgentMcpPanel';
import { Button, EmptyState, ReadStatus, Text, ThemeContext } from './controls';
import { McpConfigEditor, type McpEditorValue } from './McpConfigEditor';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';
import { changeMcpLibrary, readMcpDirectory, type McpServer, type McpLibraryChange } from './workspaceMcpApi';

export type McpBack = { back: () => boolean };
type Props = AdminScope & { origin?: string; invalidation: number; onBack: () => void; onBusy?: (busy: boolean) => void; ref?: Ref<McpBack> };
type Edit = { kind: 'create' } | { kind: 'rename' | 'replace' | 'delete'; server: McpServer };

export function WorkspaceMcpSettings({ref, ...props}: Props) {
  return <McpPage key={JSON.stringify([props.origin, props.userId, props.workspace.id, props.workspace.slug])} {...props} ref={ref} />;
}
function McpPage({ref, workspace, userId, connection, invalidation, onBack, onBusy}: Props) {
  const { styles } = useContext(ThemeContext);
  const scope = useMemo(() => ({workspace, userId, connection}), [workspace, userId, connection]);
  const [agent, selectAgent] = useState(''), [edit, setEdit] = useState<Edit>();
  const child = useRef<McpBack>(null);
  const action = useWorkspaceWrite(workspace.id);
  const read = useForegroundRead(useCallback(() => readMcpDirectory(scope), [scope]), 40_000, invalidation);
  const data = read.data;
  useLayoutEffect(() => {
    if (!agent) onBusy?.(action.busy);
    return () => { if (!agent) onBusy?.(false); };
  }, [onBusy, action.busy, agent]);
  function back() {
    if (action.busy || child.current?.back()) return true;
    if (edit) { setEdit(undefined); return true; }
    if (agent) { selectAgent(''); return true; }
    return false;
  }
  useImperativeHandle(ref, () => ({ back }));
  const run = (change: McpLibraryChange) => void action.run(async live => {
    try { await changeMcpLibrary(scope, change, () => live() && AppState.currentState === 'active'); }
    catch (error) {
      if (live() && error instanceof AuthError && (error.kind === 'forbidden' || error.kind === 'missing')) {
        setEdit(undefined);
        read.revoke(error.kind);
      }
      throw error;
    }
    if (live()) setEdit(undefined);
    return change.type === 'delete' ? '已删除工作区服务及其智能体关联。' : '工作区 MCP 服务已保存。';
  }, read.refresh);
  function save(value: McpEditorValue) {
    if (!edit) return;
    if (edit.kind === 'create') run({type:'create', name:value.name, config:value.config});
    else if (edit.kind === 'rename') run({type:'rename', base:edit.server, name:value.name});
    else if (edit.kind === 'replace') run({type:'replace', base:edit.server, config:value.config});
  }
  function editItem(next: Edit) { action.clearNotice(); setEdit(next); }
  if (agent && data?.agents.some(a => a.id === agent)) {
    return <AgentMcpPanel key={agent} scope={scope} agentId={agent} library={data.servers} invalidation={invalidation}
      ref={child} onBack={() => { selectAgent(''); void read.refresh(); }} onBusy={onBusy} />;
  }
  return <ScrollView style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent, styles.widePane]} keyboardShouldPersistTaps="handled">
    <View style={styles.form}><Button title={agent || edit ? '返回 MCP 服务' : '返回管理'} secondary disabled={action.busy}
      onPress={() => { if (!back()) onBack(); }} />
      <ReadStatus {...read} heading="工作区 MCP 服务" label="MCP 服务" onRefresh={() => void read.refresh()} />
      {read.error === 'missing' && <Text style={styles.body}>此部署未提供工作区 MCP 服务库。</Text>}
      {data && data.canManage && edit ? (edit.kind === 'delete' ?
        <View style={styles.detailSection}>
          <Text style={styles.rowTitle}>删除「{edit.server.name}」？</Text>
          <Text style={styles.body}>保存的配置和 {edit.server.count} 个智能体关联将一起删除。</Text>
          <Button title="确认删除服务" danger disabled={action.busy} onPress={() => run({type:'delete',base:edit.server})} />
          <Button title="取消" secondary disabled={action.busy} onPress={() => setEdit(undefined)} />
        </View> : <McpConfigEditor key={edit.kind} initialName={'server' in edit ? edit.server.name : ''}
          transport={'server' in edit ? edit.server.transport : undefined} replacing={edit.kind === 'replace'}
          rename={edit.kind === 'rename'} onCancel={() => setEdit(undefined)} busy={action.busy} onSave={save} />)
        : data && <>
          <Text style={styles.body}>服务配置由工作区管理员维护。选择智能体并关联服务后，智能体才能使用它。</Text>
          {data.canManage && <Button title="添加工作区服务" icon={Plus} onPress={() => editItem({kind:'create'})} />}
          {!data.servers.length && <EmptyState>暂无工作区 MCP 服务。</EmptyState>}
          {data.servers.map(server => <View key={server.id} style={styles.detailSection}>
            <Text style={styles.rowTitle}>{server.name}</Text>
            <Text style={styles.rowCaption}>{server.transport} · 已关联 {server.count} 个智能体</Text>
            {data.canManage && <View style={styles.actions}>
              <Button title="改名" secondary accessibilityLabel={'改名 ' + server.name} onPress={() => editItem({kind:'rename',server})} />
              <Button title="替换配置" secondary accessibilityLabel={'替换配置 ' + server.name} onPress={() => editItem({kind:'replace',server})} />
              <Button title="删除" danger secondary accessibilityLabel={'删除 ' + server.name} onPress={() => editItem({kind:'delete',server})} />
            </View>}
          </View>)}
          <Text accessibilityRole="header" style={styles.name}>智能体 MCP</Text>
          {!data.agents.length && <EmptyState>当前工作区没有可选的智能体。</EmptyState>}
          {data.agents.map(item => <Button key={item.id} title={item.name} icon={Cable} secondary onPress={() => {
            action.clearNotice(); selectAgent(item.id);
          }} />)}
        </>}
      <WriteNotice text={action.notice} />
    </View>
  </ScrollView>;
}
