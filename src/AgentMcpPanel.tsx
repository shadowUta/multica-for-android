import { useCallback, useContext, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { AppState, ScrollView, View } from 'react-native';
import { type AdminScope } from './administrationApi';
import { AuthError } from './auth';
import { changePrivateMcp, readAgentMcp, readPrivateMcpConfig, readRuntimeMcp, type PrivateMcpServer } from './agentMcpApi';
import { Button, EmptyState, ReadStatus, Text, ThemeContext } from './controls';
import { McpConfigEditor, type McpEditorValue } from './McpConfigEditor';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';
import { changeMcpBinding, type McpServer } from './workspaceMcpApi';
import type { McpBack } from './WorkspaceMcpSettings';

type Edit = { type:'create' } | { type:'rename'|'replace'|'delete'; item: PrivateMcpServer } | { type:'remove'; item: McpServer };
type Props = { scope: AdminScope; agentId: string; library: McpServer[]; invalidation: number; onBack:()=>void;
  onBusy?: (busy:boolean)=>void; ref?:Ref<McpBack> };
export function AgentMcpPanel({scope,agentId,library,invalidation,onBack,onBusy,ref}: Props) {
  const {styles} = useContext(ThemeContext);
  const [edit, setEdit] = useState<Edit>(), [showRuntime, setShowRuntime] = useState(false);
  const read = useForegroundRead(useCallback(() => readAgentMcp(scope,agentId), [scope,agentId]), 35_000,invalidation);
  const data = read.data;
  const action = useWorkspaceWrite(agentId);
  useLayoutEffect(() => { onBusy?.(action.busy); return () => onBusy?.(false); }, [action.busy,onBusy]);
  function back() {
    if (action.busy) return true;
    if (edit) { setEdit(undefined); return true; }
    return false;
  }
  useImperativeHandle(ref, () => ({back}));
  const open = (v:Edit) => { action.clearNotice(); setEdit(v); };
  function run(operation:(active:()=>boolean)=>Promise<void>, notice:string) {
    void action.run(async live => {
      try { await operation(() => live() && AppState.currentState === 'active'); }
      catch (error) {
        if (live() && error instanceof AuthError && (error.kind === 'forbidden' || error.kind === 'missing')) {
          setEdit(undefined);
          read.revoke(error.kind);
        }
        throw error;
      }
      if (live()) setEdit(undefined);
      return notice;
    },read.refresh);
  }
  const selected = edit?.type === 'replace' ? edit.item : undefined;
  const loadConfig = useCallback(() => readPrivateMcpConfig(scope,agentId,selected!), [scope,agentId,selected]);
  function onSave(value:McpEditorValue) {
    if (!edit) return;
    if (edit.type === 'create') run(live => changePrivateMcp(scope,agentId,{type:'create',name:value.name,config:value.config},live),'已添加智能体专属服务。');
    if (edit.type === 'replace' && value.previous) {
      const previous = value.previous;
      run(live => changePrivateMcp(scope,agentId,{type:'replace',base:edit.item,previous,config:value.config},live),'已保存专属配置。');
    }
    if (edit.type === 'rename') run(live => changePrivateMcp(scope,agentId,{type:'rename',base:edit.item,name:value.name},live),'已修改专属服务名称。');
  }
  function bind(server:McpServer, command:'add'|'remove'|'enable'|'disable') {
    const notices = {add:'已关联工作区服务。',remove:'已解除关联。',enable:'已启用关联服务。',disable:'已停用关联服务。'};
    run(live => changeMcpBinding(scope,agentId,server,command,live),notices[command]);
  }
  const available = library.filter(item => !data?.bindings.some(b => b.id === item.id));
  const ownNames = new Set(data?.own.map(s => s.name));
  const overrides = new Set([...ownNames, ...(data?.bindings ?? []).filter(s => s.enabled).map(s => s.name)]);
  const libraryRemove = edit?.type === 'remove';
  const canEditForm = data?.canEdit && (libraryRemove || !data.redacted);
  return <ScrollView style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent,styles.widePane]} keyboardShouldPersistTaps="handled">
    <View style={styles.form}>
      <Button secondary title={edit ? '返回智能体 MCP' : '返回 MCP 服务'} disabled={action.busy} onPress={() => { if (!back()) onBack(); }} />
      <ReadStatus {...read} heading={data ? data.name + ' · MCP' : '智能体 MCP'} label="智能体 MCP" onRefresh={() => void read.refresh()} />
      {data && edit && canEditForm ? (edit.type === 'remove' || edit.type === 'delete' ?
        <View style={styles.detailSection}>
          <Text style={styles.rowTitle}>{edit.type === 'remove' ? '解除关联' : '删除专属配置'}「{edit.item.name}」？</Text>
          <Text style={styles.body}>{edit.type === 'remove' ? '工作区服务仍可供其他智能体使用。' : '此智能体将移除这条配置。'}</Text>
          <Button title={edit.type === 'remove' ? '确认解除关联' : '确认删除配置'} danger disabled={action.busy}
            onPress={() => { if (edit.type === 'remove') bind(edit.item,'remove');
              else run(live => changePrivateMcp(scope,agentId,{type:'delete',base:edit.item},live),'已删除专属配置。'); }} />
          <Button title="取消" secondary disabled={action.busy} onPress={() => setEdit(undefined)} />
        </View> : <McpConfigEditor key={edit.type} initialName={'item' in edit ? edit.item.name : ''} rename={edit.type === 'rename'}
          replacing={edit.type === 'replace'} loadConfig={selected ? loadConfig : undefined}
          busy={action.busy} onSave={onSave} onCancel={() => setEdit(undefined)} />) : data && <>
        <Text accessibilityRole="header" style={styles.name}>关联的工作区服务</Text>
        {!data.bindings.length && <EmptyState>尚未关联工作区服务。</EmptyState>}
        {data.bindings.map(item => <View key={item.id} style={styles.detailSection}>
          <Text style={styles.rowTitle}>{item.name}</Text>
          <Text style={styles.rowCaption}>{item.transport} · {item.enabled ? '已启用' : '已停用'}{ownNames.has(item.name) ? ' · 专属同名配置优先' : ''}</Text>
          {data.canEdit && <View style={styles.actions}>
            <Button secondary title={item.enabled ? '停用' : '启用'} accessibilityLabel={(item.enabled ? '停用 ' : '启用 ') + item.name}
              disabled={action.busy} onPress={() => bind(item,item.enabled ? 'disable' : 'enable')} />
            <Button secondary danger title="解除关联" accessibilityLabel={'解除关联 ' + item.name} disabled={action.busy}
              onPress={() => open({type:'remove',item})} />
          </View>}
        </View>)}
        {data.canEdit && available.map(item => <Button key={item.id} title={'关联 ' + item.name} secondary disabled={action.busy}
          onPress={() => bind(item,'add')} />)}
        <Text accessibilityRole="header" style={styles.name}>智能体专属服务</Text>
        {data.redacted ? <Text style={styles.body}>当前权限或工作区策略隐藏了专属配置。</Text> : <>
          {data.own.map(item => <View key={item.name} style={styles.detailSection}>
            <Text style={styles.rowTitle}>{item.name}</Text><Text style={styles.rowCaption}>{item.transport} · {item.enabled ? '已启用' : '已停用'}</Text>
            <View style={styles.actions}>
              <Button title="编辑配置" accessibilityLabel={'编辑专属配置 ' + item.name} secondary disabled={action.busy} onPress={() => open({type:'replace',item})} />
              <Button title="改名" accessibilityLabel={'专属服务改名 ' + item.name} secondary disabled={action.busy} onPress={() => open({type:'rename',item})} />
              <Button title={item.enabled ? '停用' : '启用'} secondary disabled={action.busy} onPress={() =>
                run(live => changePrivateMcp(scope,agentId,{type:item.enabled ? 'disable' : 'enable',base:item},live),'已保存专属服务状态。')} />
              <Button title="删除" accessibilityLabel={'删除专属服务 ' + item.name} danger secondary disabled={action.busy} onPress={() => open({type:'delete',item})} />
            </View>
          </View>)}
          {!data.own.length && <EmptyState>暂无智能体专属服务。</EmptyState>}
          <Button title="添加专属服务" disabled={action.busy} onPress={() => open({type:'create'})} />
        </>}
        <Button title={showRuntime ? '收起运行设备 MCP' : '查看运行设备 MCP'} secondary onPress={() => setShowRuntime(!showRuntime)} />
        {showRuntime && <RuntimeMcp key={data.runtimeId} scope={scope} agentId={agentId} overrides={overrides} invalidation={invalidation} />}
      </>}
      <WriteNotice text={action.notice} />
    </View>
  </ScrollView>;
}
const runtimeStates = {
  unbound:'智能体尚未绑定运行设备。', inaccessible:'当前账号无法读取该设备的 MCP 清单。', remote:'本地 MCP 清单仅适用于本地运行设备。',
  offline:'运行设备已离线。', unsupported:'此设备版本未提供 MCP 清单。', ready:'设备已报告的 MCP 服务仅供查看。',
};
function RuntimeMcp({scope,agentId,overrides,invalidation}: {scope:AdminScope;agentId:string;overrides:Set<string>;invalidation:number}) {
  const {styles} = useContext(ThemeContext);
  const mounted = useRef(false);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; },[]);
  const read = useForegroundRead(useCallback(() => readRuntimeMcp(scope,agentId,() => mounted.current && AppState.currentState === 'active'),
    [scope,agentId]),90_000,invalidation);
  return <View style={styles.detailSection}>
    <ReadStatus {...read} heading="运行设备 MCP" label="设备清单" onRefresh={() => void read.refresh()} />
    {read.data && <>
      <Text style={styles.body}>{runtimeStates[read.data.state]}</Text>
      {read.data.state === 'ready' && !read.data.servers.length && <Text style={styles.body}>此设备没有上报 MCP 服务。</Text>}
      {read.data.servers.map((item,index) => <View key={item.name + index} style={styles.field}>
        <Text style={styles.rowTitle}>{item.name}</Text><Text style={styles.rowCaption}>{[item.transport,item.source,
          item.enabled ? '已启用' : '已停用',overrides.has(item.name) && '同名智能体配置优先'].filter(Boolean).join(' · ')}</Text>
      </View>)}
    </>}
  </View>;
}
