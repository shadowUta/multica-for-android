import { useCallback, useContext, useLayoutEffect, useState } from 'react';
import { ScrollView, TextInput, View } from 'react-native';
import UserMinus from 'lucide-react-native/icons/user-minus';
import UserPlus from 'lucide-react-native/icons/user-plus';
import X from 'lucide-react-native/icons/x';
import { type AdminScope, roleNames } from './administrationApi';
import { Button, EmptyState, ReadStatus, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { changeProjectPerson, readProjectPeople } from './projectPeopleApi';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';

type Props = AdminScope & { projectId: string; invalidation: number; onBusy: (value: boolean) => void };

export function ProjectPeople({ workspace, connection, userId, projectId, invalidation, onBusy }: Props) {
  const { styles, colors } = useContext(ThemeContext);
  const [adding, setAdding] = useState(false);
  const [target, setTarget] = useState('');
  const [query, setQuery] = useState('');
  const input = useWorkspaceTextStyle(styles.input);
  const load = useCallback(() => readProjectPeople({workspace, connection, userId}, projectId),
    [workspace, connection, userId, projectId]);
  const read = useForegroundRead(load, 20_000, invalidation);
  const data = read.data;
  const action = useWorkspaceWrite(JSON.stringify([workspace.id, userId, projectId]));
  useLayoutEffect(() => { onBusy(action.busy); return () => onBusy(false); }, [onBusy, action.busy]);
  const choose = adding && !!data?.editable;
  const listed = new Set(data?.people.map(p => p.id));
  const options = choose ? data!.directory.filter(p => !listed.has(p.user) && p.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) : [];
  const selected = choose ? data?.directory.find(p => p.user === target && !listed.has(p.user)) : data?.people.find(p => p.id === target);
  const changeMode = (next: boolean) => { setAdding(next); setTarget(''); setQuery(''); action.clearNotice(); };
  const save = () => void action.run(async live => {
    await changeProjectPerson({workspace, connection, userId}, projectId, target, choose, live);
    if (live()) { setTarget(''); setAdding(false); }
    return choose ? '成员已添加。' : '成员已移除。';
  }, read.refresh);
  return <ScrollView style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent, styles.widePane]} keyboardShouldPersistTaps="handled">
    <View style={styles.form}>
      <ReadStatus {...read} label="项目成员" heading={data?.project.title} onRefresh={() => void read.refresh()} />
      {data && <>
        <Text style={styles.rowCaption}>{data.project.private ? '仅获授权的项目成员可访问此私有项目。' : '工作区成员可访问此项目，访客需单独获得授权。'}</Text>
        <View style={styles.actions}>
          <Text style={styles.rowTitle}>{choose ? '选择工作区成员' : '项目成员 · ' + data.people.length}</Text>
          {data.editable && <Button secondary icon={choose ? X : UserPlus} title={choose ? '收起选择' : '添加成员'} disabled={action.busy}
            onPress={() => changeMode(!choose)} />}
        </View>
        {choose && <TextInput {...input} value={query} onChangeText={setQuery} accessibilityLabel="查找工作区成员" placeholder="按姓名查找" placeholderTextColor={colors.muted} />}
        {selected && data.editable ? <View style={styles.detailSection}>
          <Text style={styles.rowTitle}>{choose ? '添加' : '移除'}「{selected.name}」？</Text>
          {!choose && data.project.private && <Text style={styles.body}>移除后，此成员将失去该项目的访问权限。</Text>}
          <View style={styles.actions}><Button title={choose ? '确认添加' : '确认移除'} icon={choose ? UserPlus : UserMinus}
            danger={!choose} disabled={action.busy} onPress={save} />
            <Button title="取消" secondary danger icon={X} disabled={action.busy} onPress={() => setTarget('')} /></View>
        </View> : choose ? <>
          {options.map(p => <Button key={p.user} icon={UserPlus} secondary title={p.name + ' · ' + roleNames[p.role]} onPress={() => setTarget(p.user)} />)}
          {!options.length && <EmptyState>没有可添加的匹配成员。</EmptyState>}
        </> : <View style={styles.rowGroup}>
          {!data.people.length && <EmptyState>暂无单独授权的成员。</EmptyState>}
          {data.people.map(p => <View style={[styles.listRow, styles.syncRow]} key={p.id}>
            <View style={styles.syncSummary}><Text style={styles.rowTitle}>{p.name}</Text>
              {p.id === data.manager && <Text style={styles.rowCaption}>访问管理员</Text>}</View>
            {data.editable && !(data.project.leadType === 'member' && data.project.leadId === p.id) &&
              <Button title="移除" accessibilityLabel={'移除' + p.name} danger secondary icon={UserMinus} disabled={action.busy} onPress={() => setTarget(p.id)} />}
          </View>)}
        </View>}
      </>}
      <WriteNotice text={action.notice} />
    </View>
  </ScrollView>;
}
