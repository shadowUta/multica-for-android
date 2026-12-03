import { useCallback, useContext, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { ScrollView, View } from 'react-native';
import Users from 'lucide-react-native/icons/users';
import Network from 'lucide-react-native/icons/network';
import BookOpen from 'lucide-react-native/icons/book-open';
import GitBranch from 'lucide-react-native/icons/git-branch';
import Cable from 'lucide-react-native/icons/cable';
import Building2 from 'lucide-react-native/icons/building-2';
import Workflow from 'lucide-react-native/icons/workflow';
import Blocks from 'lucide-react-native/icons/blocks';
import Wallet from 'lucide-react-native/icons/wallet';
import Monitor from 'lucide-react-native/icons/monitor';
import Zap from 'lucide-react-native/icons/zap';
import { QuickActionSettings } from './QuickActionSettings';
import Layers from 'lucide-react-native/icons/layers';
import FolderPlus from 'lucide-react-native/icons/folder-plus';
import { ActionTile, TileGrid } from './ActionTiles';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { useRead } from './useRead';
import { memberRole, members, type AdminScope } from './administrationApi';
import { MemberAdministration } from './MemberAdministration';
import { CatalogAdministration } from './CatalogAdministration';
import { CodeIntegrations } from './CodeIntegrations';
import { WorkspaceMcpSettings } from './WorkspaceMcpSettings';
import { WorkspaceDetailsPanel } from './WorkspaceDetailsPanel';
import { WorkspaceWorkflowSettings } from './WorkspaceWorkflowSettings';
import { WorkspaceIntegrations } from './WorkspaceIntegrations';
import { BillingSettings } from './BillingSettings';
import { WorkspaceRuntimeManagement } from './WorkspaceRuntimeManagement';
import type { PanelHandle, PanelProps } from './AdminForm';
import type { DirectoryLinks } from './teamDirectory';

export type AdministrationHandle = { back: () => boolean };
type WorkspaceActions = { onSwitchWorkspace?: () => void; onAddWorkspace?: () => void };
export type AdministrationProps = AdminScope & Pick<PanelProps, 'origin' | 'invalidation' | 'storageFor'> & WorkspaceActions & DirectoryLinks & {
  ref?: Ref<AdministrationHandle>; onChanged?:()=>void; initialDirectory?:{panel:'members'|'squads'|'skills';id:string}; onReturnSearch?:()=>void };
const panels = { details:'工作区资料', members: '成员与角色', squads: '小队', skills: 'Skill', code: '代码集成', mcp: 'MCP 工具服务', workflow:'标签、状态与工作流', quickActions:'议题快捷动作', integrations:'应用与集成', runtimes:'运行设备与执行配置', billing:'订阅与积分' } as const;
const icons = { details:Building2, members: Users, squads: Network, skills: BookOpen, code: GitBranch, mcp: Cable, workflow:Workflow, quickActions:Zap, integrations:Blocks, runtimes:Monitor, billing:Wallet };
type Panel = keyof typeof panels;

export function WorkspaceManagementTiles({ onSwitchWorkspace, onAddWorkspace, onPanel }: WorkspaceActions & { onPanel?: (panel: Panel) => void }) {
  return <TileGrid>
    {onPanel && (Object.keys(panels) as Panel[]).map(id =>
      <ActionTile key={id} icon={icons[id]} title={panels[id]} onPress={() => onPanel(id)} />)}
    {onSwitchWorkspace && <ActionTile icon={Layers} title="切换工作区" onPress={onSwitchWorkspace} />}
    {onAddWorkspace && <ActionTile icon={FolderPlus} title="添加工作区" onPress={onAddWorkspace} />}
  </TileGrid>;
}

export function WorkspaceAdministration({ ref, onSwitchWorkspace, onAddWorkspace, ...props }: AdministrationProps) {
  const { styles } = useContext(ThemeContext);
  const [panel, setPanel] = useState<Panel|undefined>(props.initialDirectory?.panel);
  const inner = useRef<PanelHandle>(null);
  const { connection, workspace, userId, invalidation } = props;
  const read = useRead(useCallback(async () => {
    const list = await members({ connection, workspace, userId });
    return { list, role: memberRole(list, userId) };
  }, [connection, workspace, userId]), 30_000, invalidation);
  useImperativeHandle(ref, () => ({ back() {
    if (inner.current?.back()) return true;
    if (!panel) return false;
    setPanel(undefined);
    return true;
  } }), [panel]);
  const role = read.error ? undefined : read.data?.role;
  if (panel === 'mcp' && role && role !== 'guest') {
    return <WorkspaceMcpSettings {...props} ref={inner} onBack={() => setPanel(undefined)} />;
  }
  if(panel==='workflow' && role && role!=='guest') {
    return <WorkspaceWorkflowSettings {...props} ref={inner} onBack={()=>setPanel(undefined)} />;
  }
  if(panel==='integrations' && role && role!=='guest') {
    return <WorkspaceIntegrations {...props} ref={inner} onBack={()=>setPanel(undefined)} />;
  }
  if(panel==='runtimes' && role && role!=='guest') {
    return <WorkspaceRuntimeManagement {...props} ref={inner} onBack={()=>setPanel(undefined)} />;
  }
  return <ScrollView key={JSON.stringify([props.origin, workspace.id, userId, panel])} contentContainerStyle={[styles.paneContent, styles.widePane]} keyboardShouldPersistTaps="handled">
    {panel && <View style={styles.actions}>
      <Text accessibilityRole="header" style={styles.name}>{panels[panel]}</Text>
      <Button title="返回工作区管理" secondary onPress={() => setPanel(undefined)} />
    </View>}
    {(!panel || !role || read.error) && <ReadStatus {...read} label="成员权限" onRefresh={() => void read.refresh()} />}
    {role === 'guest' && !panel && <><Text style={styles.body}>访客可在已共享项目中协作。</Text>
      <ActionTile icon={Building2} title={panels.details} onPress={()=>setPanel('details')} /></>}
    {panel==='details' && role && <WorkspaceDetailsPanel {...props} role={role}
      lastOwner={role==='owner' && read.data!.list.filter(member=>member.role==='owner').length===1}
      onDeparted={onSwitchWorkspace} />}
    {!panel && <WorkspaceManagementTiles onPanel={role && role !== 'guest' ? setPanel : undefined}
      onSwitchWorkspace={onSwitchWorkspace} onAddWorkspace={onAddWorkspace} />}
    {role && role !== 'guest' && <View style={styles.form}>
      {panel === 'members' && <MemberAdministration {...props} initialId={props.initialDirectory?.panel===panel?props.initialDirectory.id:undefined}
        panelRef={inner} role={role} list={read.data!.list} reload={read.refresh} />}
      {(panel === 'squads' || panel === 'skills') && <CatalogAdministration key={panel} {...props} initialId={props.initialDirectory?.panel===panel?props.initialDirectory.id:undefined}
        panelRef={inner} role={role} kind={panel} list={read.data!.list} />}
      {panel === 'code' && <CodeIntegrations {...props} role={role} />}
      {panel === 'quickActions' && <QuickActionSettings {...props} panelRef={inner} role={role} />}
      {panel === 'billing' && <BillingSettings {...props} role={role}/>}
    </View>}
  </ScrollView>;
}
