import { useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import Bot from 'lucide-react-native/icons/bot';
import Monitor from 'lucide-react-native/icons/monitor';
import MonitorOff from 'lucide-react-native/icons/monitor-off';
import Settings from 'lucide-react-native/icons/settings';
import { AuthError } from './auth';
import { ActionPressable, Button, EmptyState, ReadStatus, Text, ThemeContext } from './controls';
import { DirectoryCard } from './DirectoryCard';
import { AgentCreateEntry, AgentSettingsScreen } from './AgentSettingsScreen';
import { ArchivedAgentsEntry } from './AgentManagementPanel';
import type { SessionStorage } from './session';
import { RunDetails, runStatusName, useRunAccess } from './RunDetails';
import type { RunCommandJournal } from './runControls';
import { getTeamAgent, listTeamAgentRuns, loadTeamRun, type TeamAgentScope, type TeamRunTarget } from './team';
import { isAccessError, isRetryableReadError, useRead } from './useRead';
import { runtimeStatus, type Devices, type Workspace, type WorkspaceConnection } from './workspaces';

export type TeamPage =
  | { kind: 'runtime'; id: string }
  | { kind: 'agent-create' }
  | { kind: 'agent-settings'; scope: TeamAgentScope }
  | { kind: 'agent'; scope: TeamAgentScope; cursors: string[] }
  | { kind: 'run'; scope: TeamAgentScope; target: TeamRunTarget };

export type TeamVisit = { page: TeamPage; y: number };
type TeamProps = {
  runJournal?: RunCommandJournal;
  origin?: string; storageFor?: (key:string)=>SessionStorage;
  workspace: Workspace; userId: string; connection: WorkspaceConnection; invalidation: number;
  catalog: ReturnType<typeof useRead<Devices>>; page?: TeamPage;
  open: (page: TeamPage) => void; changePage: (page: TeamPage) => void; onManageRuntime?:(id:string)=>void;
};
type TeamReads = Pick<TeamProps, 'workspace' | 'userId' | 'connection' | 'invalidation' | 'runJournal'>;

function TeamRow({ title, caption, label, disabled, onPress }: {
  title: string; caption?: string; label?: string; disabled?: boolean; onPress: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  return (
    <ActionPressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }}
      disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.listRow, pressed && styles.navigationPressed, disabled && styles.disabled]}>
      <Text style={styles.rowTitle}>{title}</Text>
      {!!caption && <Text style={styles.rowCaption}>{caption}</Text>}
    </ActionPressable>
  );
}

export function TeamScreen({ catalog, page, open, changePage, origin, storageFor, onManageRuntime, ...reads }: TeamProps) {
  const { styles } = useContext(ThemeContext);
  const devices = catalog.data;
  const runtimeId = page?.kind === 'runtime' ? page.id : page && 'scope' in page ? page.scope.runtimeId : undefined;
  const runtime = devices?.runtimes.find((entry) => entry.id === runtimeId);
  const agentId = page && 'scope' in page ? page.scope.agentId : undefined;
  const settingsScope = useMemo(() => ({workspace:{ id:reads.workspace.id,slug:reads.workspace.slug,name:reads.workspace.name },
    connection:reads.connection,userId:reads.userId}),[reads.workspace.id,reads.workspace.slug,reads.workspace.name,reads.connection,reads.userId]);
  const visibleAgent = devices?.agents.find((entry) => entry.id === agentId);
  const outOfScope = !!page && !!devices && (
    (!!runtimeId && !runtime) || (!!agentId && !visibleAgent) ||
    (!!agentId && !!runtimeId && (!runtime?.selectable || visibleAgent?.runtimeId !== runtimeId))
  );
  const canRead = !!devices && !catalog.error && !outOfScope;
  const temporarilyUnavailable = !!devices && !outOfScope && isRetryableReadError(catalog.error);
  const openAgent = (agentId: string) => open({
    kind: 'agent', scope: { agentId, runtimeId }, cursors: [''],
  });
  const status = <ReadStatus {...catalog} onRefresh={() => void catalog.refresh()} />;
  let content: ReactNode;

  if (!page || page.kind === 'runtime') {
    const agents = devices?.agents.filter((entry) => !page || entry.runtimeId === runtimeId) ?? [];
    content = <>
      {status}
      {!page && devices && <View style={styles.field}>
        <Text accessibilityRole="header" style={styles.name}>运行设备</Text>
        {devices.runtimes.length === 0 && <EmptyState>此工作区暂无可见的运行设备。</EmptyState>}
        {!!devices.runtimes.length && <View style={styles.directoryCards}>
          {devices.runtimes.map((item) => {
            const bound = devices.agents.filter((agent) => agent.runtimeId === item.id);
            const bindings = bound.length ? '绑定 ' + bound.length + ' 个智能体' : '暂无绑定智能体';
            const caption = [runtimeStatus(item),item.selectable ? bindings : '仅设备目录'].join(' · ');
            return <DirectoryCard key={item.id} icon={item.status === 'offline' ? MonitorOff : Monitor}
              title={item.name} caption={caption} description={item.selectable ? item.device : undefined} disabled={!canRead}
              onPress={() => open({ kind: 'runtime', id: item.id })} />;
          })}
        </View>}
      </View>}
      {page && runtime && <View style={styles.detailSummary}>
        <Text accessibilityRole="header" style={styles.detailTitle}>{runtime.name}</Text>
        <Text style={[styles.rowCaption, runtime.status === 'online' && styles.positiveStatus]}>{runtimeStatus(runtime)}</Text>
        <Text selectable style={styles.body}>Runtime ID {runtime.id}</Text>
        {runtime.selectable ? <>
          {!!runtime.device && <Text style={styles.body}>{runtime.device}</Text>}
          {!!runtime.lastSeen && <Text style={styles.body}>最近心跳 {new Date(runtime.lastSeen).toLocaleString()}</Text>}
          <Text style={styles.body}>从当前可见的绑定智能体查看此设备的议题运行。</Text>
          {onManageRuntime && <Button title="管理此设备" secondary icon={Settings} disabled={!canRead} onPress={()=>onManageRuntime(runtime.id)}/>}
        </> : <Text style={styles.notice}>当前账号只能查看此设备的目录信息。</Text>}
      </View>}
      {devices && (!page || runtime?.selectable) && <View style={styles.field}>
        <View style={styles.actions}>
          <Text accessibilityRole="header" style={styles.name}>{page ? '绑定的智能体' : '智能体'}</Text>
          {!page && canRead && origin && storageFor && <AgentCreateEntry scope={settingsScope} invalidation={reads.invalidation}
            onPress={() => open({kind:'agent-create'})} />}
        </View>
        {!page && canRead && origin && storageFor && <ArchivedAgentsEntry scope={settingsScope} invalidation={reads.invalidation} onChanged={catalog.refresh}/>}
        {agents.length === 0 && <EmptyState>{page ? '暂无可见的绑定智能体。' : '此工作区暂无可见的智能体。'}</EmptyState>}
        {!!agents.length && <View style={styles.directoryCards}>
          {agents.map((item) => {
            const device=devices.runtimes.find(entry => entry.id === item.runtimeId);
            const binding = device?.name || (item.runtimeId ? '已绑定运行设备' : '暂无绑定设备');
            return <DirectoryCard key={item.id} icon={Bot} title={item.name} description={item.description}
              caption={[binding,item.archived ? '已归档' : item.callable ? '可调用' : '查看资料'].join(' · ')}
              disabled={!canRead} onPress={() => openAgent(item.id)} />;
          })}
        </View>}
      </View>}
    </>;
  } else if (page.kind === 'run' && (canRead || temporarilyUnavailable)) {
    const key = JSON.stringify([reads.workspace.id, reads.workspace.slug, reads.userId, page.scope.agentId,
      page.scope.runtimeId, page.target.issueId, page.target.projectId, page.target.id]);
    content = <>
      {!canRead && status}
      <TeamRun key={key} {...reads} scope={page.scope} target={page.target} devices={devices} enabled={canRead} />
    </>;
  } else if (!canRead) {
    content = status;
  } else if ((page.kind === 'agent-settings' || page.kind === 'agent-create') && origin && storageFor) {
    content = <AgentSettingsScreen scope={settingsScope} origin={origin} storageFor={storageFor}
      agentId={page.kind === 'agent-settings' ? page.scope.agentId : undefined} invalidation={reads.invalidation}
      refreshCatalog={catalog.refresh} onCreated={id=>changePage({kind:'agent',scope:{agentId:id},cursors:['']})} />;
  } else if (page.kind === 'agent') {
    content = <>
      {origin && storageFor && <View style={styles.actions}><Button title="智能体配置" icon={Settings} secondary
        onPress={() => open({kind:'agent-settings',scope:{agentId:page.scope.agentId}})} /></View>}
      <TeamAgent {...reads} page={page} open={open} changePage={changePage} />
    </>;
  }
  return <View style={styles.form}>
    {outOfScope && <Text accessibilityRole="alert" style={styles.notice}>
      当前账号无法访问此智能体、设备或绑定已变更。
    </Text>}
    {content}
  </View>;
}

function TeamAgent({ workspace, userId, connection, invalidation, page, open, changePage }: TeamReads & {
  page: Extract<TeamPage, { kind: 'agent' }>; open: TeamProps['open']; changePage: TeamProps['changePage'];
}) {
  const { styles } = useContext(ThemeContext);
  const { scope, cursors } = page;
  const before = cursors[cursors.length - 1];
  const verify = useCallback(() => getTeamAgent(connection, workspace, userId, scope),
    [connection, workspace, userId, scope]);
  const read = useCallback(async () => {
    const agent = await verify();
    const history = await listTeamAgentRuns(connection, workspace, scope, before);
    const current = await verify();
    return { ...history, agent: current, bindingChanged: agent.runtimeId !== current.runtimeId };
  }, [verify, connection, workspace, scope, before]);
  const snapshot = useRead(read, 20_000, invalidation);
  const data = snapshot.data;
  return <>
    <ReadStatus {...snapshot} label="智能体运行" onRefresh={() => void snapshot.refresh()} />
    {data && <>
      <View style={styles.detailSummary}>
        <Text accessibilityRole="header" style={styles.detailTitle}>{data.agent.name}</Text>
        <Text selectable style={styles.body}>智能体 ID {data.agent.id}</Text>
        <Text selectable style={styles.body}>{data.agent.runtimeId ? `绑定设备 ${data.agent.runtimeId}` : '暂无绑定的运行设备。'}</Text>
      </View>
      <Text accessibilityRole="header" style={styles.name}>议题运行</Text>
      <Text style={styles.body}>{scope.runtimeId
        ? '仅显示服务端运行记录中设备匹配的议题运行。'
        : '仅显示当前账号可访问的议题运行。'}</Text>
      {data.bindingChanged && <Text style={styles.notice}>读取期间智能体的设备绑定已变更。</Text>}
      {data.runs.length === 0 && <EmptyState>本页暂无可见的议题运行。</EmptyState>}
      {!!data.runs.length && <View style={styles.rowGroup}>
        {data.runs.map((item) => <TeamRow key={item.id} title={runStatusName(item.status)}
          label={`查看运行 ${item.id} · ${runStatusName(item.status)}`}
          caption={`${item.identifier || item.id}${item.createdAt ? ' · ' + new Date(item.createdAt).toLocaleString() : ''}`}
          disabled={!!snapshot.error} onPress={() => open({ kind: 'run', scope,
            target: { id: item.id, issueId: item.issueId, projectId: item.projectId } })} />)}
      </View>}
    </>}
    <View style={styles.actions}>
      {cursors.length > 1 && <Button title="上一页运行" secondary
        onPress={() => changePage({ ...page, cursors: cursors.slice(0, -1) })} />}
      {data?.nextCursor && !cursors.includes(data.nextCursor) && <Button title="下一页运行" secondary
        disabled={snapshot.loading || !!snapshot.error}
        onPress={() => changePage({ ...page, cursors: [...cursors, data.nextCursor] })} />}
    </View>
  </>;
}

function TeamRun({ workspace, userId, connection, invalidation, scope, target, devices, enabled, runJournal }: TeamReads & {
  scope: TeamAgentScope; target: TeamRunTarget; devices?: Devices; enabled: boolean;
}) {
  const { styles } = useContext(ThemeContext);
  const project = useRef<string | null>(undefined);
  const [manualRefresh, setManualRefresh] = useState(0);
  const read = useCallback(async () => {
    const result = await loadTeamRun(connection, workspace, userId, scope, target, project.current);
    const resolvedProject = result.issue.projectId ?? null;
    if (project.current !== undefined && project.current !== resolvedProject) throw new AuthError('missing');
    project.current = resolvedProject;
    return result;
  }, [connection, workspace, userId, scope, target]);
  const snapshot = useRead(read, 20_000, invalidation, undefined, enabled);
  const { verifyRun, allowsRun } = useRunAccess(snapshot);
  const visible = snapshot.data;
  return <>
    {enabled && <ReadStatus {...snapshot} label="运行详情" onRefresh={() => {
      if (visible) setManualRefresh((refresh) => refresh + 1);
      else void snapshot.refresh();
    }} />}
    <RunDetails run={visible?.runs[0]} devices={devices} connection={connection} workspace={workspace}
      userId={userId} runJournal={runJournal}
      issueId={target.issueId} invalidation={invalidation + manualRefresh} verifyRun={verifyRun} allowsRun={allowsRun}
      accessLost={isAccessError(snapshot.error)} summary={visible && <View style={styles.detailSummary}>
        <Text style={styles.rowCaption}>{visible.issue.identifier}</Text>
        <Text accessibilityRole="header" style={styles.detailTitle}>{visible.issue.title}</Text>
      </View>} />
  </>;
}
