import { useCallback, useContext, useState } from 'react';
import { View } from 'react-native';
import { ConfirmAction, Field } from './AdminForm';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import type { IssueDraftStorage } from './IssueEditor';
import type { CollaborationScope } from './issueCollaboration';
import {
  displayProperty,
  normalizeProperty,
  propertySignature,
  readIssueProperties,
  saveProperty,
  type PropertyRow,
  type PropertySnapshot,
  type Value,
} from './issueProperties';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceForm } from './useWorkspaceForm';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';
import { propertyTypes } from './workflowSettingsApi';
type Props = {
  scope: CollaborationScope;
  storage: IssueDraftStorage;
  invalidation: number;
  invalidate: () => void;
};
export function IssuePropertiesPanel(props: Props) {
  const [open, setOpen] = useState(false);
  const { styles } = useContext(ThemeContext);
  return (
    <View style={styles.field}>
      <Button
        secondary
        title={open ? '收起自定义属性' : '自定义属性'}
        expanded={open}
        onPress={() => setOpen(!open)}
      />
      {open && <PropertyList {...props} />}
    </View>
  );
}
function PropertyList({ scope, storage, invalidation, invalidate }: Props) {
  const { connection, workspace, userId, issueId, projectId } = scope;
  const { styles } = useContext(ThemeContext);
  const read = useCallback(
    () => readIssueProperties({ connection, workspace, userId, issueId, projectId }),
    [connection, workspace, userId, issueId, projectId]
  );
  const snapshot = useForegroundRead(read, 20_000, invalidation);
  const [editing, setEditing] = useState('');
  const data = snapshot.data;
  return (
    <View style={styles.form}>
      <ReadStatus {...snapshot} label="议题自定义属性" onRefresh={() => void snapshot.refresh()} />
      {data && !data.properties.length && <Text style={styles.body}>此工作区还没有可用的议题属性。</Text>}
      {data?.properties.map((row) => (
        <View key={row.def.id} style={styles.field}>
          <Text style={styles.label}>
            {row.def.name}
            {row.def.archived ? ' · 已归档' : ''}
          </Text>
          <Text selectable style={styles.body}>
            {displayProperty(row.def, row.value, data.actors)}
          </Text>
          {data.role !== 'guest' &&
            Object.hasOwn(propertyTypes, row.def.type) &&
            (editing === row.def.id ? (
              <PropertyEditor
                row={row}
                data={data}
                scope={scope}
                storage={storage}
                close={() => setEditing('')}
                refresh={async () => {
                  await snapshot.refresh();
                  invalidate();
                }}
              />
            ) : (
              <Button secondary title={'编辑' + row.def.name} onPress={() => setEditing(row.def.id)} />
            ))}
        </View>
      ))}
    </View>
  );
}
function initial(row: PropertyRow): Value {
  if (row.value !== null) return row.value;
  if (row.def.type.startsWith('multi_')) return [];
  if (row.def.type === 'checkbox') return false;
  return '';
}
function PropertyEditor({
  row,
  data,
  scope,
  storage,
  close,
  refresh,
}: {
  row: PropertyRow;
  data: PropertySnapshot;
  scope: CollaborationScope;
  storage: IssueDraftStorage;
  close: () => void;
  refresh: () => Promise<void>;
}) {
  const { styles } = useContext(ThemeContext);
  const { def } = row;
  const key = JSON.stringify(['issue-property', scope.issueId, scope.projectId, def.id]);
  const form = useWorkspaceForm({ ...scope, ...storage }, key, {
    raw: JSON.stringify(initial(row)),
    base: JSON.stringify(row.value),
    shape: propertySignature(def),
  });
  const action = useWorkspaceWrite(key);
  const value: Value = JSON.parse(form.value.raw);
  const stale = form.value.shape !== propertySignature(def) || JSON.stringify(row.value) !== form.value.base;
  const disabled = action.busy || !form.ready;
  const [validation, setValidation] = useState('');
  function set(next: Value) {
    setValidation('');
    form.change({ raw: JSON.stringify(next) });
  }
  function save(clear: boolean) {
    const desired = clear ? null : value;
    try {
      normalizeProperty(def, desired, data.actors);
    } catch {
      setValidation('请检查所填的' + (propertyTypes[def.type as keyof typeof propertyTypes] ?? '属性值') + '。');
      return;
    }
    void action.run(async (live) => {
      const entry = await form.flush();
      await saveProperty(scope, { ...row, value: JSON.parse(form.value.base) }, desired, live);
      await form.clear(entry);
      if (live()) {
        await refresh();
        if (live()) close();
      }
      return '';
    });
  }
  const values = Array.isArray(value) ? value : [];
  const choice = def.type.endsWith('select')
    ? def.options.map((o) => ({ id: o.id!, name: o.name }))
    : def.type.endsWith('actor')
      ? data.actors.map((a) => ({ id: 'member:' + a.id, name: a.name }))
      : null;
  const multi = def.type.startsWith('multi_');
  return (
    <View style={styles.form}>
      {stale && (
        <Text accessibilityRole="alert" style={styles.notice}>
          属性已更新。可复制草稿，再放弃本机修改以载入最新值。
        </Text>
      )}
      {!def.archived &&
        (choice ? (
          <View style={styles.actions}>
            {choice.map((o) => {
              const selected = multi ? values.includes(o.id) : value === o.id;
              return (
                <Button
                  key={o.id}
                  title={(selected ? '已选 · ' : '') + o.name}
                  secondary={!selected}
                  disabled={disabled}
                  onPress={() =>
                    set(multi ? (selected ? values.filter((id) => id !== o.id) : [...values, o.id]) : o.id)
                  }
                />
              );
            })}
          </View>
        ) : def.type === 'checkbox' ? (
          <View style={styles.actions}>
            {[true, false].map((v) => (
              <Button
                key={String(v)}
                title={v ? '是' : '否'}
                secondary={value !== v}
                disabled={disabled}
                onPress={() => set(v)}
              />
            ))}
          </View>
        ) : multi ? (
          <View style={styles.form}>
            {values.map((v, index) => (
              <View style={styles.field} key={index}>
                <Field
                  label={def.name + ' 第 ' + (index + 1) + ' 项'}
                  value={v}
                  editable={!disabled}
                  multiline={def.type === 'multi_text'}
                  set={(next) => set(values.map((item, i) => (i === index ? next : item)))}
                />
                <Button
                  secondary
                  title={'移除第 ' + (index + 1) + ' 项'}
                  disabled={disabled}
                  onPress={() => set(values.filter((_, i) => i !== index))}
                />
              </View>
            ))}
            <Button
              secondary
              title="添加一项"
              disabled={disabled || values.length >= 20}
              onPress={() => set([...values, ''])}
            />
          </View>
        ) : (
          <Field
            label={def.name + (def.type === 'date' ? '（YYYY-MM-DD）' : '')}
            value={String(value ?? '')}
            editable={!disabled}
            set={set}
            multiline={def.type === 'text'}
          />
        ))}
      <WriteNotice text={validation || action.notice || form.error} />
      {form.error && <Button title="重试草稿" secondary onPress={form.retry} />}
      <View style={styles.actions}>
        {!def.archived && <Button title="保存属性" disabled={disabled || stale} onPress={() => save(false)} />}
        {row.value !== null && (
          <ConfirmAction
            title="清除此值"
            prompt={'确认清除「' + def.name + '」的当前值？'}
            disabled={disabled || stale}
            run={() => save(true)}
          />
        )}
        <Button secondary title="收起编辑" disabled={action.busy} onPress={close} />
        {form.entry && (
          <ConfirmAction
            title="放弃本机修改"
            prompt="清除此属性的本机草稿？"
            disabled={disabled}
            run={() => {
              void action.run(async (live) => {
                await form.clear(await form.flush());
                if (live()) close();
                return '';
              });
            }}
          />
        )}
      </View>
    </View>
  );
}
