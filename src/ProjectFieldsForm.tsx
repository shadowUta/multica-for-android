import { useContext, useState } from 'react';
import { TextInput, View } from 'react-native';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import { ActionPressable, Button, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { projectPriorities, projectStatuses, type ProjectFields, type readProjectOptions } from './projectManagement';

export type ProjectOptions = Awaited<ReturnType<typeof readProjectOptions>>;
type Choice = { id: string; name: string };
const visibilityNames: Record<string, string> = { workspace: '工作区可见', private: '私有项目' };
export const projectLabels: Record<keyof ProjectFields, string> = {
  title: '项目名称', description: '项目说明', status: '项目状态', priority: '优先级', visibility: '可见性',
  startDate: '开始日期', dueDate: '截止日期', leadId: '项目负责人', leadType: '负责人类型',
};

export function fieldDisplay(key: keyof ProjectFields, fields: ProjectFields, options: ProjectOptions) {
  if (key === 'leadId' || key === 'leadType') {
    const catalog = fields.leadType === 'agent' ? options.agents : options.members;
    const selected = catalog.find(item => item.id === fields.leadId);
    if (!fields.leadId) return '未指定';
    return (fields.leadType === 'agent' ? '智能体 · ' : '成员 · ') + (selected?.name || '当前负责人');
  }
  const labels: Record<string, string> | undefined =
    key === 'status' ? projectStatuses : key === 'priority' ? projectPriorities : key === 'visibility' ? visibilityNames : undefined;
  return labels?.[fields[key]] ?? (fields[key] || '未填写');
}

export function dateError(fields: ProjectFields) {
  for (const key of ['startDate', 'dueDate'] as const) {
    const value = fields[key];
    if (!value) continue;
    const parsed = new Date(value + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      return projectLabels[key] + '需填写有效的日历日期，格式为 YYYY-MM-DD。';
    }
  }
  return '';
}

function choices(names: Record<string, string>): Choice[] {
  return Object.entries(names).map(([id, name]) => ({ id, name }));
}

type Selectable = 'status' | 'priority' | 'visibility' | 'leadId';
export function ProjectFieldsForm({ values, options, disabled, canSetVisibility, canSetLead, onChange }: {
  values: ProjectFields; options: ProjectOptions; disabled: boolean; canSetVisibility: boolean; canSetLead: boolean;
  onChange: (patch: Partial<ProjectFields>) => void;
}) {
  const { styles, colors } = useContext(ThemeContext);
  const input = useWorkspaceTextStyle(styles.input);
  const multi = useWorkspaceTextStyle([styles.input, styles.descriptionInput]);
  const [open, setOpen] = useState<Selectable>();

  function field(key: 'title' | 'description' | 'startDate' | 'dueDate') {
    const date = key === 'startDate' || key === 'dueDate';
    const label = projectLabels[key];
    return <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput {...(key === 'description' ? multi : input)} accessibilityLabel={label}
        value={values[key]} editable={!disabled} multiline={key === 'description'} disableFullscreenUI
        placeholder={date ? 'YYYY-MM-DD' : undefined} placeholderTextColor={colors.muted}
        onChangeText={value => onChange({ [key]: value })} />
    </View>;
  }

  function picker(key: Selectable, items: Choice[]) {
    const expanded = key === open;
    const blocked = disabled || (key === 'visibility' && !canSetVisibility) || (key === 'leadId' && !canSetLead);
    const selection = key === 'leadId' && values.leadId ? values.leadType + '/' + values.leadId : values[key];
    return <View style={styles.field}>
      <Button secondary icon={ChevronDown} expanded={expanded} disabled={blocked}
        title={projectLabels[key] + ' · ' + fieldDisplay(key, values, options)}
        onPress={() => setOpen(expanded ? undefined : key)} />
      {expanded && !blocked && <View accessibilityRole="radiogroup" accessibilityLabel={projectLabels[key]} style={styles.rowGroup}>
        {items.map(item => <ActionPressable key={item.id} accessibilityRole="radio" accessibilityLabel={item.name}
          accessibilityState={{ checked: item.id === selection }} style={[styles.listRow, item.id === selection && styles.selectedRow]}
          onPress={() => {
            if (key === 'leadId') {
              const [type = '', id = ''] = item.id.split('/');
              onChange({ leadType: type, leadId: id });
            } else onChange({ [key]: item.id });
            setOpen(undefined);
          }}>
          <Text style={styles.body}>{item.name}</Text>
        </ActionPressable>)}
      </View>}
    </View>;
  }

  const leadChoices = [{ id: '', name: '未指定' },
    ...options.members.map(item => ({ id: 'member/' + item.id, name: '成员 · ' + item.name })),
    ...options.agents.map(item => ({ id: 'agent/' + item.id, name: '智能体 · ' + item.name })),
  ];
  return <>
    {field('title')}
    {field('description')}
    {picker('status', choices(projectStatuses))}
    {picker('priority', choices(projectPriorities))}
    {picker('leadId', leadChoices)}
    {picker('visibility', choices(visibilityNames))}
    {field('startDate')}
    {field('dueDate')}
  </>;
}
