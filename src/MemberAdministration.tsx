import { useCallback, useContext, useImperativeHandle, useState } from 'react';
import { View } from 'react-native';
import { AuthError } from './auth';
import { ConfirmAction, Field, useAdminAction, type PanelProps } from './AdminForm';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { listProjects } from './projects';
import { useRead } from './useRead';
import { adminRequest, invitations, isAdmin, members, roleNames, workspaceRoute, type Role } from './administrationApi';
import { WriteNotice } from './WorkspaceWrite';
import { MemberProfile } from './TeamDirectoryDetails';
import type { DirectoryLinks } from './teamDirectory';

type List = Awaited<ReturnType<typeof members>>;
function ProjectGrants({ scope, ids, set }: { scope: PanelProps; ids: string[]; set: (ids: string[]) => void }) {
  const { connection, workspace, invalidation } = scope;
  const { styles } = useContext(ThemeContext);
  const [offset, setOffset] = useState(0);
  const read = useRead(useCallback(() => listProjects(connection, workspace, offset), [connection, workspace, offset]), 60_000, invalidation);
  return <View style={styles.field}><Text style={styles.label}>共享项目 · 已选 {ids.length}</Text>
    <ReadStatus {...read} label="项目" onRefresh={() => void read.refresh()} />
    {read.data?.projects.map(p => <Button key={p.id} title={(ids.includes(p.id) ? '已选 · ' : '') + p.title} secondary
      onPress={() => set(ids.includes(p.id) ? ids.filter(id => id !== p.id) : [...ids, p.id])} />)}
    {offset > 0 && <Button title="上一页项目" secondary onPress={() => setOffset(Math.max(0, offset - 30))} />}
    {read.data?.nextOffset !== undefined && <Button title="下一页项目" secondary onPress={() => setOffset(read.data!.nextOffset!)} />}
  </View>;
}

export function MemberAdministration(props: PanelProps & DirectoryLinks & { list: List; reload: () => Promise<unknown>; initialId?:string; onReturnSearch?:()=>void }) {
  const { styles } = useContext(ThemeContext);
  const { workspace, connection, userId, list, role, invalidation } = props;
  const route = workspaceRoute(props);
  const canAdmin = isAdmin(role);
  const pending = useRead(useCallback(() => invitations({ workspace, connection, userId }), [workspace, connection, userId]), 60_000, invalidation, undefined, canAdmin);
  const [editor, setEditor] = useState<string>();
  const [profile, setProfile] = useState<string|undefined>(props.initialId);
  function closeProfile() {
    if (profile && profile===props.initialId && props.onReturnSearch) props.onReturnSearch();
    else setProfile(undefined);
  }
  const [original, setOriginal] = useState<List[number]>();
  const [email, setEmail] = useState('');
  const [next, setRole] = useState<Role>('member');
  const [grants, setGrants] = useState<string[]>([]);
  const action = useAdminAction(props, 'members');
  useImperativeHandle(props.panelRef, () => ({ back() {
    if (profile) { closeProfile(); return true; }
    if (!editor) return false;
    if (!action.busy) setEditor(undefined);
    return true;
  } }), [editor, action.busy, profile]);
  const reload = () => Promise.all([pending.refresh(), props.reload()]);
  const target = list.find(m => m.id === editor);
  const lastOwner = target?.role === 'owner' && list.filter(m => m.role === 'owner').length <= 1;
  function open(id: string) {
    const selected = list.find(m => m.id === id);
    setEditor(id);
    setOriginal(selected);
    setRole(selected?.role ?? 'member');
    setEmail('');
    setGrants(selected?.projects ?? []);
  }
  async function mutate(op: 'invite' | 'role' | 'remove' | 'revoke', id?: string) {
    await action.run(async (live, actor) => {
      if (!isAdmin(actor) || (next === 'owner' && (op === 'invite' || (op === 'role' && actor !== 'owner')))) throw new AuthError('forbidden');
      if (op === 'invite') {
        if (!email.trim() || (next === 'guest' && !grants.length)) throw new AuthError('request');
        await adminRequest(props, route + '/members', 'POST', { email: email.trim(), role: next, ...(next === 'guest' ? { project_ids: grants } : {}) });
      } else if (op === 'revoke') {
        if (!(await invitations(props)).some(i => i.id === id) || !live()) throw new AuthError('missing');
        await adminRequest(props, route + '/invitations/' + id, 'DELETE');
      } else {
        const latest = await members(props);
        const current = latest.find(m => m.id === target?.id);
        if (!live() || !current || !original || current.role !== original.role || current.user !== original.user ||
          current.projects.length !== original.projects.length || current.projects.some(project => !original.projects.includes(project))) throw new AuthError('conflict');
        if (current.role === 'owner' && (actor !== 'owner' || ((op === 'remove' || next !== 'owner') && latest.filter(m => m.role === 'owner').length <= 1))) throw new AuthError('forbidden');
        const path = route + '/members/' + current.id;
        if (op === 'remove') await adminRequest(props, path, 'DELETE');
        else if (next === 'guest' && current.role === 'guest') {
          await adminRequest(props, path + '/projects', 'PUT', { project_ids: grants });
        } else await adminRequest(props, path, 'PATCH', { role: next, ...(next === 'guest' ? { project_ids: grants } : {}) });
      }
      if (live()) setEditor(undefined);
      return op === 'invite' ? '邀请已发送。' : op === 'revoke' ? '邀请已撤回。' : op === 'remove' ? '成员已移除。' : '成员权限已更新。';
    }, reload);
  }
  if (profile) return <MemberProfile key={profile} {...props} id={profile} backLabel={profile===props.initialId?'返回搜索结果':undefined} onClose={closeProfile}/>;
  return <View style={styles.form}>
    {list.map(m => <View key={m.id} style={styles.field}><Text style={styles.rowTitle}>{m.name}</Text>
      <Text style={styles.rowCaption}>{roleNames[m.role]}{m.user === userId ? ' · 你' : ''}</Text>
      <Button title={'查看 '+m.name+' 的资料'} secondary disabled={action.busy} onPress={()=>setProfile(m.user)}/>
      {canAdmin && (m.role !== 'owner' || role === 'owner') && <Button title={'管理 ' + m.name} secondary disabled={action.busy} onPress={() => open(m.id)} />}
    </View>)}
    {canAdmin && <><Button title="邀请成员" secondary disabled={action.busy} onPress={() => open('invite')} />
      {editor && (editor === 'invite' || target) && <View key={editor} style={styles.detailSection}>
        <Text style={styles.rowTitle}>{target?.name ?? '新邀请'}</Text>
        {!target && <Field label="邀请邮箱" value={email} set={setEmail} />}
        <View style={styles.actions}>{(Object.keys(roleNames) as Role[]).filter(r => r !== 'owner' || (target && role === 'owner')).map(r =>
          <Button key={r} secondary title={(next === r ? '已选 · ' : '') + roleNames[r]} disabled={action.busy || (lastOwner && r !== 'owner')} onPress={() => setRole(r)} />)}</View>
        {next === 'guest' && <ProjectGrants scope={props} ids={grants} set={setGrants} />}
        <Button title={target ? '确认更新权限' : '发送邀请'} disabled={action.busy || (!target && !email.trim()) || (next === 'guest' && !grants.length)}
          onPress={() => void mutate(target ? 'role' : 'invite')} />
        {target && !lastOwner && <ConfirmAction title="移除成员" prompt={'移除 ' + target.name + ' 对此工作区的访问？'} disabled={action.busy} run={() => void mutate('remove')} />}
        <Button title="关闭成员编辑" secondary onPress={() => setEditor(undefined)} />
      </View>}
      <ReadStatus {...pending} label="待处理邀请" onRefresh={() => void pending.refresh()} />
      {pending.data?.map(i => <View style={styles.field} key={i.id}><Text style={styles.body}>{i.email} · {roleNames[i.role as Role] ?? i.role}</Text>
        <ConfirmAction title="撤回邀请" prompt={'撤回发给 ' + i.email + ' 的邀请？'} disabled={action.busy} run={() => void mutate('revoke', i.id)} /></View>)}
    </>}
    <WriteNotice text={action.notice} />
  </View>;
}
