import { useCallback, useContext, useImperativeHandle, useState } from 'react';
import { View } from 'react-native';
import Bot from 'lucide-react-native/icons/bot';
import UserRound from 'lucide-react-native/icons/user-round';
import { ActionTile, TileGrid } from './ActionTiles';
import { ConfirmAction, Field, useAdminAction, type PanelProps } from './AdminForm';
import { adminRequest, detail, manages, squadRoster, type CatalogItem } from './administrationApi';
import { AuthError } from './auth';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { useRead } from './useRead';
import { WriteNotice } from './WorkspaceWrite';

type Person = { type: 'agent' | 'member'; id: string; name: string };
type Props = PanelProps & { squad: CatalogItem; people: Person[]; candidates: Person[]; onDetail: (value: boolean) => void };
type Selection = { person: Person; original?: string };

export function SquadMembers(props: Props) {
  const { connection, userId, workspace, squad, people, candidates, role, invalidation, panelRef, onDetail } = props;
  const { styles } = useContext(ThemeContext);
  const read = useCallback(() => squadRoster({ workspace, connection, userId }, squad.id), [workspace, connection, userId, squad.id]);
  const roster = useRead(read, 30_000, invalidation);
  const rows = !roster.error ? roster.data : undefined;
  const [adding, setAdding] = useState(false);
  const [selection, setSelection] = useState<Selection>();
  const [job, setJob] = useState('');
  const action = useAdminAction(props, 'squad-members/' + squad.id);
  const canManage = !squad.archived && manages(role, squad.creator, userId);
  function close() { setAdding(false); setSelection(undefined); onDetail(false); }
  function back() {
    if (!selection && !adding) return false;
    if (!action.busy) close();
    return true;
  }
  useImperativeHandle(panelRef, () => ({ back }));
  function open(person: Person, original?: string) {
    action.clearNotice();
    setSelection({ person, original });
    setJob(original ?? '');
    onDetail(true);
  }
  const chosen = selection?.person;
  const available = rows ? candidates.filter(p => !rows.some(r => r.type === p.type && r.member === p.id)) : [];
  const current = rows?.find(r => r.type === chosen?.type && r.member === chosen?.id);
  const isLeader = chosen?.type === 'agent' && squad.leader === chosen.id;
  async function save(remove: boolean) {
    if (!selection) return;
    const { person, original } = selection;
    await action.run(async (live, actor) => {
      const fresh = await detail(props, 'squads', squad.id);
      if (fresh.archived || !manages(actor, fresh.creator, userId) ||
        (remove && person.type === 'agent' && fresh.leader === person.id)) throw new AuthError('forbidden');
      const before = (await read()).find(r => r.type === person.type && r.member === person.id);
      if (!live() || before?.role !== original) throw new AuthError('conflict');
      const root = '/api/squads/' + squad.id + '/members';
      const identity = { member_type: person.type, member_id: person.id };
      if (remove) await adminRequest(props, root, 'DELETE', identity);
      else await adminRequest(props, original === undefined ? root : root + '/role', original === undefined ? 'POST' : 'PATCH',
        { ...identity, role: job.trim() });
      if (live()) close();
      return remove ? '已从小队移除成员。' : '成员分工已保存。';
    }, roster.refresh);
  }
  const status = <ReadStatus {...roster} label="小队成员" onRefresh={() => void roster.refresh()} />;
  return <View style={styles.form}>
    <Text accessibilityRole="header" style={styles.name}>{rows && chosen ? chosen.name : adding ? '添加小队成员' : '小队成员'}</Text>
    {status}
    {selection && chosen && rows ? <>
      <Text style={styles.rowCaption}>{chosen.type === 'agent' ? '智能体' : '工作区成员'}{isLeader && ' · 负责人'}</Text>
      {current?.role !== selection.original ? <Text style={styles.notice}>成员或分工已有变更。请返回成员列表查看最新内容。</Text> : canManage ? <>
        <Field label="成员分工" value={job} set={setJob} multiline editable={!action.busy} />
        <Button title="保存成员分工" disabled={action.busy || job.trim() === selection.original} onPress={() => void save(false)} />
        {!!current && !isLeader && <ConfirmAction title="移出小队" prompt={'从「' + squad.name + '」移出' + chosen.name + '？'}
          disabled={action.busy} run={() => void save(true)} />}
      </> : <Text style={styles.body}>{current?.role || '尚未填写分工。'}</Text>}
    </> : rows && (adding ? <>
      {!available.length && <Text style={styles.body}>当前没有可添加的成员。</Text>}
      <TileGrid>{available.map(p =>
        <ActionTile key={p.type + p.id} title={p.name} icon={p.type === 'agent' ? Bot : UserRound} onPress={() => open(p)} />)}
      </TileGrid>
    </> : !selection && <>
      <TileGrid>{rows.map(r => {
        const person = people.find(p => p.type === r.type && p.id === r.member) ?? { type: r.type, id: r.member, name: r.member };
        return <ActionTile key={r.type + r.member} title={person.name} icon={r.type === 'agent' ? Bot : UserRound}
          caption={r.type === 'agent' && squad.leader === r.member ? '负责人' : r.type === 'agent' ? '智能体' : '成员'}
          onPress={() => open(person, r.role)} />;
      })}</TileGrid>
      {canManage && <Button secondary title="添加小队成员" onPress={() => { action.clearNotice(); setAdding(true); onDetail(true); }} />}
    </>)}
    {(adding || selection) && <Button secondary title="返回小队成员" disabled={action.busy} onPress={close} />}
    <WriteNotice text={action.notice} />
  </View>;
}
