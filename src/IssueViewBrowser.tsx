import { useCallback, useContext, useMemo, useState } from 'react';
import { AppState, View } from 'react-native';
import { Field } from './AdminForm';
import { AuthError } from './auth';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { IssueFieldPicker, type FieldLabels } from './IssueFieldPicker';
import type { Issue, IssueStatus } from './issues';
import { priorities, type IssueFields, type IssueWriteScope } from './issueMutations';
import {
  commitBatch,
  createSavedView,
  listSavedViews,
  manageSavedView,
  myRelations,
  previewBatch,
  queryIssueView,
  readSavedView,
  viewWritable,
  type BatchPlan,
  type MyRelation,
  type SavedIssueView,
  type ViewFilter,
  type ViewScope,
} from './issueViews';
import { readPreviewMember } from './workflowPreviews';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';

type Mode = 'my' | 'filters' | 'saved';
type Props = {
  initialViewId?: string;
  scope: IssueWriteScope;
  projectId: string;
  status: string;
  statuses: IssueStatus[];
  mode: Mode;
  invalidation: number;
  disabled: boolean;
  open: (id: string) => void;
  changed: () => void;
};
export const issueModes = { my: '我的议题', saved: '保存的视图', filters: '筛选与批量更新' } as const;
const foreground = () => AppState.currentState === 'active';
export function IssueViewBrowser(props: Props) {
  const { styles } = useContext(ThemeContext);
  const { scope, projectId, mode, statuses } = props;
  const [relation, setRelation] = useState<MyRelation>('assigned');
  const [filter, setFilter] = useState<ViewFilter>({ status: props.status, priority: '' });
  const [filterOpen, setFilterOpen] = useState(false);
  const [selected, setSelected] = useState<SavedIssueView>();
  const [manage, setManage] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [unknownCreate, setUnknownCreate] = useState(false);
  const source = useMemo<ViewScope>(
    () =>
      mode === 'my'
        ? { kind: 'my', relation }
        : projectId
          ? { kind: 'project', project_id: projectId }
          : { kind: 'workspace' },
    [mode, relation, projectId]
  );
  const directory = useForegroundRead(
    useCallback(
      async () => ({
        views: await listSavedViews(scope, projectId),
        role: (await readPreviewMember(scope.connection, scope.workspace, scope.userId)).role,
      }),
      [scope, projectId]
    ),
    30_000,
    props.invalidation
  );
  const action = useWorkspaceWrite(scope.workspace.id);
  const disabled = props.disabled || action.busy;
  const liveView = directory.data?.views.find((v) => v.id === (selected?.id ?? props.initialViewId));
  const canManage = liveView && directory.data && viewWritable(liveView, directory.data.role, scope.userId);
  const currentView = mode === 'saved' ? liveView : undefined;
  const available = !directory.error && !!directory.data;
  function reset() {
    setManage(false);
    setCreating(false);
    setDeleting(false);
    setUnknownCreate(false);
  }
  return (
    <View style={styles.form}>
      {mode === 'my' && (
        <View style={styles.actions}>
          {(Object.entries(myRelations) as [MyRelation, string][]).map(([id, label]) => (
            <Button
              key={id}
              title={label}
              secondary={relation !== id}
              disabled={disabled}
              onPress={() => {
                setRelation(id);
                reset();
              }}
            />
          ))}
        </View>
      )}
      {mode === 'saved' && (
        <>
          <ReadStatus {...directory} label="保存的视图" onRefresh={() => void directory.refresh()} />
          {available && props.initialViewId && !selected && !liveView &&
            <Text style={styles.rowCaption}>此视图已移除或访问权限已变更。</Text>}
          {available && !directory.data!.views.length && (
            <Text style={styles.body}>还没有保存的视图，可从筛选结果创建。</Text>
          )}
          {available &&
            directory.data!.views.map((v) => (
              <Button
                key={v.id}
                secondary={v.id !== liveView?.id}
                disabled={disabled}
                title={v.name + ' · ' + (v.visibility === 'private' ? '仅自己' : '工作区共享')}
                onPress={() => {
                  reset();
                  setSelected(v);
                }}
              />
            ))}
          {available && canManage && (
            <Button
              secondary
              title="管理此视图"
              disabled={disabled}
              onPress={() => {
                setManage(!manage);
                setDeleting(false);
                setSelected(liveView);
                setName(liveView.name);
                setShared(liveView.visibility === 'workspace');
              }}
            />
          )}
        </>
      )}
      {mode !== 'saved' && (
        <>
          <Text style={styles.body}>
            {[
              filter.status && (statuses.find((v) => v.key === filter.status)?.name || filter.status),
              filter.priority && priorities[filter.priority as keyof typeof priorities],
            ]
              .filter(Boolean)
              .join(' · ') || '全部状态和优先级'}
          </Text>
          <View style={styles.actions}>
            <Button
              title={filterOpen ? '收起筛选条件' : '筛选条件'}
              secondary
              expanded={filterOpen}
              disabled={disabled}
              onPress={() => setFilterOpen(!filterOpen)}
            />
            <Button
              title="保存当前视图"
              secondary
              disabled={disabled || !available}
              onPress={() => {
                setCreating(!creating);
                setName('');
                setShared(false);
              }}
            />
          </View>
          {filterOpen && (
            <View style={styles.field}>
              <Text style={styles.label}>状态</Text>
              <View style={styles.actions}>
                {[{ key: '', name: '全部状态' }, ...statuses].map((v) => (
                  <Button
                    key={v.key}
                    title={v.name}
                    secondary={filter.status !== v.key}
                    disabled={disabled}
                    onPress={() => setFilter({ ...filter, status: v.key })}
                  />
                ))}
              </View>
              <Text style={styles.label}>优先级</Text>
              <View style={styles.actions}>
                {Object.entries({ '': '全部优先级', ...priorities }).map(([id, label]) => (
                  <Button
                    key={id}
                    title={label}
                    secondary={filter.priority !== id}
                    disabled={disabled}
                    onPress={() => setFilter({ ...filter, priority: id })}
                  />
                ))}
              </View>
            </View>
          )}
        </>
      )}
      {((manage && selected && canManage && available) || creating) && (
        <View style={styles.field}>
          <Field label="视图名称" value={name} set={setName} editable={!disabled} />
          {(creating ? source.kind : selected!.kind) !== 'my' && (
            <Button
              title={shared ? '可见范围 · 工作区共享' : '可见范围 · 仅自己'}
              secondary
              disabled={disabled}
              onPress={() => setShared(!shared)}
            />
          )}
          {creating && unknownCreate && (
            <Text style={styles.notice}>创建回执尚未确认。请在保存的视图中按名称核对。</Text>
          )}
          <Button
            title={creating ? '创建保存视图' : '保存视图设置'}
            disabled={disabled || !name.trim() || [...name.trim()].length > 80 || (creating && unknownCreate)}
            onPress={() =>
              void action.run(async (live) => {
                const current = () => live() && foreground();
                if (creating) {
                  try {
                    await createSavedView(scope, name, shared, source, filter, current);
                  } catch (e) {
                    if (
                      live() &&
                      !(e instanceof AuthError && e.http && e.http.status >= 400 && e.http.status < 500)
                    )
                      setUnknownCreate(true);
                    throw e;
                  }
                } else if (selected) await manageSavedView(scope, selected, { name, shared }, current);
                if (live()) reset();
                return '已保存视图。';
              }, directory.refresh)
            }
          />
          {manage && (
            <>
              <Button title="删除视图" secondary danger disabled={disabled} onPress={() => setDeleting(true)} />
              {deleting && (
                <Button
                  title="确认删除此视图"
                  danger
                  disabled={disabled}
                  onPress={() =>
                    void action.run(async (live) => {
                      await manageSavedView(scope, selected!, null, () => live() && foreground());
                      if (live()) {
                        reset();
                        setSelected(undefined);
                      }
                      return '视图已删除。';
                    }, directory.refresh)
                  }
                />
              )}
            </>
          )}
          <Button title="关闭视图设置" secondary danger disabled={disabled} onPress={reset} />
        </View>
      )}
      <WriteNotice text={action.notice} />
      {(mode !== 'saved' || (currentView && available)) && (
        <ViewRows
          key={JSON.stringify([mode, source, filter, currentView?.id, currentView?.revision])}
          {...props}
          source={source}
          filter={filter}
          saved={currentView}
        />
      )}
    </View>
  );
}

const batchLabels: Record<string, string> = {
  would_update: '可更新',
  updated: '已更新',
  skipped: '已跳过',
  unchanged: '无需修改',
  verified: '已读回目标值',
  unconfirmed: '无法确认，请打开议题核对',
};
function ViewRows({
  scope,
  source,
  filter,
  saved,
  invalidation,
  disabled,
  open,
  changed,
}: Props & {
  source: ViewScope;
  filter: ViewFilter;
  saved?: SavedIssueView;
}) {
  const { styles } = useContext(ThemeContext);
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const [batch, setBatch] = useState(false);
  const [chosen, setChosen] = useState<Issue[]>([]);
  const [fields, setFields] = useState<IssueFields>({});
  const [labels, setLabels] = useState<FieldLabels>({});
  const [plan, setPlan] = useState<BatchPlan>();
  const [receipt, setReceipt] = useState<BatchPlan['outcomes']>();
  const cursor = pages.at(-1) ?? null;
  const read = useCallback(
    () => (saved ? readSavedView(scope, saved, cursor) : queryIssueView(scope, source, filter, cursor)),
    [scope, source, filter, cursor, saved?.id, saved?.revision]
  );
  const snapshot = useForegroundRead(read, 20_000, invalidation);
  const action = useWorkspaceWrite(scope.workspace.id);
  const data = !snapshot.error && snapshot.data;
  const locked = disabled || action.busy;
  const isChecked = (id: string) => chosen.some((v) => v.id === id);
  function toggleBatch() {
    setBatch(!batch);
    setChosen([]);
    setFields({});
    setLabels({});
    setPlan(undefined);
    setReceipt(undefined);
  }
  return (
    <View style={styles.form}>
      <ReadStatus {...snapshot} label="议题视图结果" onRefresh={() => void snapshot.refresh()} />
      {data && (
        <>
          {!data.issues.length && <Text style={styles.body}>没有符合条件的议题。</Text>}
          {(!!data.issues.length || batch) && (
            <Button
              title={batch ? '结束批量选择' : '批量选择议题'}
              secondary
              disabled={locked}
              expanded={batch}
              onPress={toggleBatch}
            />
          )}
          {data.issues.map((i) => (
            <Button
              key={i.id}
              title={(batch && isChecked(i.id) ? '已选 · ' : '') + i.identifier + ' · ' + i.title}
              secondary={!batch || !isChecked(i.id)}
              disabled={locked}
              onPress={() => {
                if (!batch) {
                  open(i.id);
                  return;
                }
                setChosen(isChecked(i.id) ? chosen.filter((v) => v.id !== i.id) : [...chosen, i]);
                setPlan(undefined);
                setReceipt(undefined);
              }}
            />
          ))}
          <View style={styles.actions}>
            {pages.length > 1 && (
              <Button
                secondary
                title="上一页结果"
                disabled={locked}
                onPress={() => setPages(pages.slice(0, -1))}
              />
            )}
            {data.next && !pages.includes(data.next) && (
              <Button
                secondary
                title="下一页结果"
                disabled={locked}
                onPress={() => setPages([...pages, data.next])}
              />
            )}
          </View>
          {batch && (
            <>
              <Text style={styles.label}>已选 {chosen.length} 项</Text>
              <IssueFieldPicker
                scope={scope}
                fields={fields}
                labels={labels}
                onChange={(change, names) => {
                  if (locked) return;
                  setFields({ ...fields, ...change });
                  setLabels({ ...labels, ...names });
                  setPlan(undefined);
                  setReceipt(undefined);
                }}
              />
              <Button
                title="预览批量更新"
                disabled={locked || !chosen.length || !Object.keys(fields).length}
                onPress={() =>
                  void action.run(async (live) => {
                    const result = await previewBatch(scope, chosen, fields, () => live() && foreground());
                    if (live()) {
                      setPlan(result);
                      setReceipt(undefined);
                    }
                    return '';
                  }, snapshot.refresh)
                }
              />
              {(receipt || plan?.outcomes)?.map((v) => (
                <Text key={v.id} style={styles.body}>
                  {chosen.find((i) => i.id === v.id)?.identifier || v.id} · {batchLabels[v.outcome] || v.outcome}
                  {v.message ? ' · ' + v.message : ''}
                </Text>
              ))}
              {plan && (
                <Button
                  title="确认批量更新"
                  disabled={locked || !plan.outcomes.some((v) => v.outcome === 'would_update')}
                  onPress={() =>
                    void action.run(async (live) => {
                      const reviewed = plan;
                      setPlan(undefined);
                      const result = await commitBatch(scope, reviewed, () => live() && foreground());
                      if (live()) {
                        setReceipt(result);
                        changed();
                      }
                      return '批量操作已结束，请核对每项结果。';
                    }, snapshot.refresh)
                  }
                />
              )}
            </>
          )}
        </>
      )}
      <WriteNotice text={action.notice} />
    </View>
  );
}
