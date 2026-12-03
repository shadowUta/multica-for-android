import { useCallback, useContext, useState } from 'react';
import { View } from 'react-native';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { listAssignees, priorities, type Assignee, type Choice, type IssueFields, type IssueWriteScope } from './issueMutations';
import { listIssueStatuses } from './issues';
import { listProjects } from './projects';
import { useRead } from './useRead';

type Field = 'projectId' | 'status' | 'priority' | 'assignee';
const fieldLabels: Record<Field, string> = { projectId: '项目', status: '状态', priority: '优先级', assignee: '负责人' };
const types = { member: '成员', agent: '智能体', squad: '团队' };
export type FieldLabels = Partial<Record<Field, string>>;

export function IssueFieldPicker({ scope, fields, labels, onChange, includeStatus = true, visible }: {
  scope: IssueWriteScope; fields: IssueFields; labels: FieldLabels; includeStatus?: boolean;
  onChange: (change: IssueFields, labels: FieldLabels) => void; visible?:readonly string[];
}) {
  const { styles } = useContext(ThemeContext);
  const [field, setField] = useState<Field>();
  const [offset, setOffset] = useState(0);
  const [type, setType] = useState<Assignee['type']>('member');
  const { connection, workspace, userId } = scope;
  const load = useCallback(async (): Promise<{ choices: Choice[]; next?: number }> => {
    switch (field) {
      case 'projectId': {
        const page = await listProjects(connection, workspace, offset);
        return { choices: page.projects.map(({ id, title }) => ({ id, name: title })), next: page.nextOffset };
      }
      case 'status': return { choices: (await listIssueStatuses(connection, workspace)).map(({ key, name }) => ({ id: key, name })) };
      case 'priority': return { choices: Object.entries(priorities).map(([id, name]) => ({ id, name })) };
      case 'assignee': return { choices: await listAssignees({ connection, workspace, userId }, type) };
      default: return { choices: [] };
    }
  }, [connection, workspace, userId, field, type, offset]);
  const options = useRead(load, 60_000, 0, undefined, !!field);
  function select(choice: Choice) {
    if (!field) return;
    const change: IssueFields = field === 'assignee' ? { assignee: choice.id ? { type, ...choice } : null } : { [field]: choice.id };
    onChange(change, { [field]: choice.name });
    setField(undefined);
  }
  return <View style={styles.field}>
    <View style={styles.actions}>
      {(Object.keys(fieldLabels) as Field[]).filter((key) => (key !== 'status' || includeStatus) && (!visible || visible.includes(key))).map((key) =>
        <Button key={key} secondary expanded={key === field}
          title={fieldLabels[key] + ' · ' + (labels[key] || (key === 'assignee' ? fields.assignee?.name :
            key === 'priority' ? priorities[fields.priority as keyof typeof priorities] : fields[key]) ||
            (key === 'projectId' ? '无项目' : '默认'))}
          onPress={() => { setOffset(0); setField(field === key ? undefined : key); }} />)}
    </View>
    {field && (!visible||visible.includes(field)) && <View style={styles.field}>
      {field === 'assignee' && <View style={styles.actions}>{(Object.keys(types) as Assignee['type'][]).map((kind) =>
        <Button key={kind} secondary title={(type === kind ? '已选 · ' : '') + types[kind]} onPress={() => setType(kind)} />)}</View>}
      <ReadStatus {...options} onRefresh={() => void options.refresh()} />
      {field === 'projectId' && <Button secondary title="无项目" onPress={() => select({ id: '', name: '无项目' })} />}
      {field === 'assignee' && <Button secondary title="无指定负责人" onPress={() => select({ id: '', name: '无指定负责人' })} />}
      {!options.error && options.data?.choices.map((choice) =>
        <Button key={choice.id} secondary title={choice.name} onPress={() => select(choice)} />)}
      {options.data?.choices.length === 0 && <Text style={styles.body}>暂无可选项。</Text>}
      {field === 'projectId' && <View style={styles.actions}>
        {offset > 0 && <Button secondary title="上一页项目" onPress={() => setOffset(Math.max(0, offset - 30))} />}
        {options.data?.next !== undefined && <Button secondary title="下一页项目" onPress={() => setOffset(options.data!.next!)} />}
      </View>}
    </View>}
  </View>;
}
