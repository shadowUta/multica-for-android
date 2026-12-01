import { useCallback, useContext, useImperativeHandle, useRef, useState } from 'react';
import { View } from 'react-native';
import { AuthError } from './auth';
import { ConfirmAction, Field, useAdminAction, type PanelHandle, type PanelProps } from './AdminForm';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { ReadingBody } from './ReadingBody';
import { SkillResources } from './SkillResources';
import { useRead } from './useRead';
import { adminRequest, agentChoices, catalog, catalogItem, detail, isAdmin, manages, members, squadRoster, validatedSkillBody,
  type CatalogItem, type CatalogKind } from './administrationApi';
import { WriteNotice } from './WorkspaceWrite';
import { useWorkspaceForm } from './useWorkspaceForm';

type Props = PanelProps & { kind: CatalogKind; list: Awaited<ReturnType<typeof members>> };
export function CatalogAdministration(props: Props) {
  const { workspace, connection, userId, kind, invalidation } = props;
  const { styles } = useContext(ThemeContext);
  const [selected, select] = useState<string>();
  const [updated, update] = useState(0);
  const [editing, edit] = useState(false);
  const inside = useRef<PanelHandle>(null);
  const label = kind === 'squads' ? 'Squad' : 'Skill';
  const read = useRead(useCallback(() => catalog({ workspace, connection, userId }, kind), [workspace, connection, userId, kind]), 60_000, invalidation + updated);
  const record = useRead(useCallback(() => detail({ workspace, connection, userId }, kind, selected!),
    [workspace, connection, userId, kind, selected]), 60_000, invalidation + updated, undefined, !!selected);
  const agents = useRead(useCallback(() => agentChoices({ workspace, connection, userId }), [workspace, connection, userId]),
    60_000, invalidation, undefined, kind === 'squads' && (!!selected || editing));
  function close() { edit(false); select(undefined); update(n => n + 1); }
  useImperativeHandle(props.panelRef, () => ({ back() {
    if (inside.current?.back()) return true;
    if (editing && selected) { edit(false); return true; }
    if (!selected && !editing) return false;
    close();
    return true;
  } }), [editing, selected]);
  if (!selected && !editing) return <View style={styles.form}>
    <ReadStatus {...read} label={label} onRefresh={() => void read.refresh()} />
    {read.data?.length === 0 && <Text style={styles.body}>暂无{label}。</Text>}
    {read.data?.map(item => <Button key={item.id} title={item.name} secondary onPress={() => select(item.id)} />)}
    <Button title={'新建 ' + label} disabled={!read.data || !!read.error} onPress={() => edit(true)} />
  </View>;
  const current = selected ? record.data : undefined;
  return <View style={styles.form}>
    <Button title={'返回 ' + label + ' 列表'} secondary onPress={close} />
    {selected && <ReadStatus {...record} label={label} onRefresh={() => void record.refresh()} />}
    {kind === 'squads' && <ReadStatus {...agents} label="智能体" onRefresh={() => void agents.refresh()} />}
    {(!selected || (current && !record.error)) && <CatalogRecord key={selected || 'new'} {...props} panelRef={inside} item={current}
      agents={agents.data ?? []} editing={editing} edit={edit} close={close} reload={() => update(n => n + 1)} />}
  </View>;
}

type RecordProps = Props & { item?: CatalogItem; agents: Awaited<ReturnType<typeof agentChoices>>; editing: boolean;
  edit: (value: boolean) => void; close: () => void; reload: () => void };
function catalogVersion(item?: CatalogItem) {
  if (!item) return '';
  return item.revision ? String(item.revision) : JSON.stringify([item.name,item.description,item.content,item.leader,item.mode]);
}
function CatalogRecord(props: RecordProps) {
  const { item, kind, editing, edit, close, reload, agents, role, userId, workspace, connection, invalidation } = props;
  const { styles } = useContext(ThemeContext);
  const squad = kind === 'squads';
  const label = squad ? 'Squad' : 'Skill';
  const id = item?.id;
  const version = catalogVersion(item);
  const form = useWorkspaceForm(props, 'admin.' + kind + '/' + (id ? 'edit/' + id : 'create'), {
    name:item?.name ?? '', description:item?.description ?? '', content:item?.content ?? '',
    leader:item?.leader ?? '', mode:item?.mode || 'leader', version,
  });
  const {name,description,content,leader,mode} = form.value;
  const [uncertainCreate, setUncertainCreate] = useState(false);
  const canManage = !item || (manages(role, item.creator, userId) && !item.archived);
  const allowedAgents = agents.filter(a => isAdmin(role) || a.callable);
  const action = useAdminAction(props, kind + ':' + id);
  const roster = useRead(useCallback(() => squadRoster({ workspace, connection, userId }, id!), [workspace, connection, userId, id]),
    60_000, invalidation, undefined, squad && !!id);
  const root = '/api/' + kind;
  async function check(live: () => boolean, actor: string, expected = version) {
    if (!id) return;
    const fresh = await detail(props, kind, id);
    if (!live() || !manages(actor, fresh.creator, userId) || fresh.archived) throw new AuthError('forbidden');
    if (catalogVersion(fresh) !== expected) throw new AuthError('conflict');
  }
  async function save() {
    await action.run(async (live, actor) => {
      const sent = await form.flush();
      await check(live, actor, form.value.version);
      if (!live()) throw new AuthError('sessionChange');
      const body = squad ? { name: name.trim(), description,
        ...(!id || leader !== item?.leader ? { leader_id: leader } : {}),
        ...(id ? { instructions: content, handoff_mode: mode } : {}) } : validatedSkillBody(item, name, description, content);
      let saved: CatalogItem;
      try {
        const value = await adminRequest(props, id ? root + '/' + id : root, id ? 'PUT' : 'POST', body);
        saved = catalogItem(props, kind, value);
        if (saved.name !== name.trim() || (id && saved.id !== id)) throw new AuthError('protocol');
      } catch (error) {
        if (!id && live() && (!(error instanceof AuthError) || ['network','server','protocol','redirect'].includes(error.kind))) setUncertainCreate(true);
        throw error;
      }
      await form.clear(sent);
      if (live()) { if (id) { edit(false); reload(); } else close(); }
      return label + ' 已保存。';
    });
  }
  async function destroy() {
    await action.run(async (live, actor) => {
      await check(live, actor);
      if (!live() || !id) throw new AuthError('sessionChange');
      await adminRequest(props, root + '/' + id, 'DELETE');
      if (live()) close();
      return squad ? 'Squad 已归档。' : 'Skill 已删除。';
    });
  }
  const candidates = [
    ...allowedAgents.map(a => ({ type: 'agent', id: a.id, name: a.name })),
    ...props.list.filter(m => m.role !== 'guest').map(m => ({ type: 'member', id: m.user, name: m.name })),
  ];
  const [chosen, choose] = useState('');
  const [job, setJob] = useState('');
  async function updateRoster(op: 'add' | 'remove' | 'role', type: string, member: string) {
    await action.run(async (live, actor) => {
      await check(live, actor);
      if (!id || !live()) throw new AuthError('sessionChange');
      const path = root + '/' + id + '/members';
      await adminRequest(props, path + (op === 'role' ? '/role' : ''), op === 'add' ? 'POST' : op === 'role' ? 'PATCH' : 'DELETE',
        { member_type: type, member_id: member, ...(op === 'remove' ? {} : { role: job.trim() }) });
      if (live()) { choose(''); setJob(''); }
      return 'Squad 成员已更新。';
    }, roster.refresh);
  }
  const selected = candidates.find(c => c.type + '/' + c.id === chosen);
  return <View style={styles.form}>
    {editing && canManage ? <>
      <Field label={label + ' 名称'} value={name} set={name => form.change({name})} editable={form.ready && !action.busy} />
      <Field label="说明" value={description} set={description => form.change({description})} editable={form.ready && !action.busy} multiline />
      {squad && <><Text style={styles.label}>负责人</Text>
        <View style={styles.actions}>{allowedAgents.map(a => <Button key={a.id} title={(leader === a.id ? '已选 · ' : '') + a.name} secondary disabled={!form.ready || action.busy} onPress={() => form.change({leader:a.id})} />)}</View>
        {id && <View style={styles.actions}>{['leader','direct'].map(m => <Button key={m} title={(mode === m ? '已选 · ' : '') + (m === 'leader' ? '负责人交接' : '直接交接')} secondary disabled={!form.ready || action.busy} onPress={() => form.change({mode:m})} />)}</View>}</>}
      {(!squad || id) && <Field label={squad ? '团队指令' : 'Skill 正文'} value={content} set={content => form.change({content})} editable={form.ready && !action.busy} multiline />}
      {!!form.error && <Button title={form.error + ' 重试'} secondary onPress={form.retry} />}
      {item && form.value.version !== version && <View style={styles.field}>
        <Text style={styles.notice}>服务端已更新。请关闭编辑核对最新内容，草稿会保留。</Text>
        <Button title="已核对最新内容，保留我的修改" secondary disabled={!form.ready || action.busy} onPress={() => form.change({version})} />
      </View>}
      <Button title={'保存 ' + label} disabled={!form.ready || !!form.error || form.value.version !== version || action.busy || uncertainCreate || !name.trim() || (squad && !leader)} onPress={() => void save()} />
      {uncertainCreate && <Text style={styles.notice}>创建结果待核对，请返回列表并刷新。</Text>}
      {id && <Button title="取消编辑" secondary disabled={action.busy} onPress={() => edit(false)} />}
    </> : item && <>
      <Text style={styles.rowTitle}>{item.name}</Text>
      {!!item.description && <Text style={styles.body}>{item.description}</Text>}
      {!!item.content && <ReadingBody source={item.content} label={squad ? '团队指令' : 'Skill 正文'} />}
      {!squad && <SkillResources {...props} item={item} />}
      {item.leader && <Text style={styles.rowCaption}>负责人 · {agents.find(a => a.id === item.leader)?.name ?? item.leader}</Text>}
      {canManage && <><Button title={'编辑 ' + label} secondary disabled={action.busy} onPress={() => edit(true)} />
        <ConfirmAction title={(squad ? '归档 ' : '删除 ') + label} prompt={squad ? '归档后，当前指派将转交给负责人。' : '删除这个工作区 Skill 及其内容？'} disabled={action.busy} run={() => void destroy()} /></>}
    </>}
    {squad && id && !editing && <><ReadStatus {...roster} label="Squad 成员" onRefresh={() => void roster.refresh()} />
      {roster.data?.map(r => <View key={r.type + r.member} style={styles.field}>
        <Text style={styles.body}>{(r.type === 'agent' ? agents.find(a => a.id === r.member)?.name : props.list.find(m => m.user === r.member)?.name) ?? r.member}{r.role && ' · ' + r.role}</Text>
        {canManage && !(r.type === 'agent' && item?.leader === r.member) && <>
          <Button title="编辑分工" secondary onPress={() => { choose(r.type + '/' + r.member); setJob(r.role); }} />
          <ConfirmAction title="移出 Squad" prompt="从此 Squad 的成员中移除此项？" disabled={action.busy} run={() => void updateRoster('remove',r.type,r.member)} /></>}
      </View>)}
      {canManage && roster.data && <><Text style={styles.label}>添加成员</Text><View style={styles.actions}>
        {candidates.filter(c => !roster.data?.some(r => r.type === c.type && r.member === c.id)).map(c =>
          <Button key={c.type+c.id} title={c.name} secondary disabled={action.busy} onPress={() => { choose(c.type + '/' + c.id); setJob(''); }} />)}</View>
        {selected && <><Text style={styles.label}>{selected.name}</Text><Field label="成员分工" value={job} set={setJob} />
          <Button title="保存成员分工" disabled={action.busy} onPress={() => void updateRoster(roster.data?.some(r => r.type === selected.type && r.member === selected.id)
            ? 'role' : 'add',selected.type,selected.id)} /></>}</>}
    </>}
    <WriteNotice text={action.notice} />
  </View>;
}
