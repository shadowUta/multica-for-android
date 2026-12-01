import { useCallback, useContext, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { ScrollView, View } from 'react-native';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { useRead } from './useRead';
import { memberRole, members, type AdminScope } from './administrationApi';
import { MemberAdministration } from './MemberAdministration';
import { CatalogAdministration } from './CatalogAdministration';
import { CodeIntegrations } from './CodeIntegrations';
import type { PanelHandle, PanelProps } from './AdminForm';

export type AdministrationHandle = { back: () => boolean };
export type AdministrationProps = AdminScope & Pick<PanelProps, 'origin' | 'invalidation' | 'storageFor'> & { ref?: Ref<AdministrationHandle> };
const panels = { members: '成员与角色', squads: 'Squad', skills: 'Skill', code: '代码集成' } as const;
type Panel = keyof typeof panels;

export function WorkspaceAdministration({ ref, ...props }: AdministrationProps) {
  const { styles } = useContext(ThemeContext);
  const [panel, setPanel] = useState<Panel>();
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
  return <ScrollView key={JSON.stringify([props.origin, workspace.id, userId, panel])} contentContainerStyle={[styles.paneContent, styles.widePane]} keyboardShouldPersistTaps="handled">
    {panel && <View style={styles.actions}>
      <Text accessibilityRole="header" style={styles.name}>{panels[panel]}</Text>
      <Button title="返回工作区管理" secondary onPress={() => setPanel(undefined)} />
    </View>}
    {(!panel || !role || read.error) && <ReadStatus {...read} label="成员权限" onRefresh={() => void read.refresh()} />}
    {role === 'guest' && <Text style={styles.body}>访客可在已共享项目中协作。</Text>}
    {role && role !== 'guest' && <View style={styles.form}>
      {!panel && (Object.keys(panels) as Panel[]).map(id => <Button key={id} title={panels[id]} secondary onPress={() => setPanel(id)} />)}
      {panel === 'members' && <MemberAdministration {...props} panelRef={inner} role={role} list={read.data!.list} reload={read.refresh} />}
      {(panel === 'squads' || panel === 'skills') && <CatalogAdministration key={panel} {...props} panelRef={inner} role={role} kind={panel} list={read.data!.list} />}
      {panel === 'code' && <CodeIntegrations {...props} role={role} />}
    </View>}
  </ScrollView>;
}
