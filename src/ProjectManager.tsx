import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, Keyboard, ScrollView, View } from 'react-native';
import Archive from 'lucide-react-native/icons/archive';
import ArchiveRestore from 'lucide-react-native/icons/archive-restore';
import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import Check from 'lucide-react-native/icons/check';
import { AuthError } from './auth';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { dispatchKey } from './dispatch';
import { dateError, fieldDisplay, ProjectFieldsForm, projectLabels } from './ProjectFieldsForm';
import {
  confirmProjectCreation, createManagedProject, dismissProjectCreation, emptyProjectFields, fieldKeys, listProjectCreationCandidates,
  ProjectFeatureUnavailable, ProjectWriteUncertain, readProjectCreation, readProjectOptions, readProjectSettings, recoverProjectCreation,
  setProjectArchived, updateManagedProject, type ProjectFields, type ProjectScope, type ProjectSettings,
} from './projectManagement';
import type { SessionStorage } from './session';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceForm } from './useWorkspaceForm';
import { writeErrorMessage } from './WorkspaceWrite';

type Outcome = 'created' | 'saved' | 'archived' | 'restored';
export type ProjectManagerProps = ProjectScope & {
  origin: string; storageFor: (key: string) => SessionStorage; invalidation: number; projectId?: string;
  onBack: () => void; onBusy: (busy: boolean) => void; onSaved: (projectId: string, action: Outcome) => void;
};
const draftDefaults: Record<string, string> = { ...emptyProjectFields, revision: '' };
for (const key of fieldKeys) draftDefaults['changed_' + key] = '';
type Confirmation = 'visibility' | 'archive' | 'restore' | 'discard' | 'dismiss';
type Saved = { id: string; action: Outcome };

export function ProjectManager(props: ProjectManagerProps) {
  const identity = JSON.stringify([props.origin, props.userId, props.workspace.id, props.workspace.slug, props.projectId]);
  return <ProjectForm key={identity} {...props} />;
}

function ProjectForm(props: ProjectManagerProps) {
  const { origin, userId, connection, workspace, projectId, storageFor, onBack, onSaved } = props;
  const { styles } = useContext(ThemeContext);
  const scope = useMemo(() => ({ userId, workspace, connection }), [userId, workspace, connection]);
  const attempt = useMemo(() => {
    const key = 'project.create.' + dispatchKey(origin, userId, workspace.id, 'project');
    return { key, storage: storageFor(key) };
  }, [origin, userId, workspace.id, storageFor]);
  const load = useCallback(async () => {
    const [options, base, pending] = await Promise.all([
      readProjectOptions(scope),
      projectId ? readProjectSettings(scope, projectId) : undefined,
      projectId ? false : readProjectCreation(attempt),
    ]);
    return { options, base, pending };
  }, [scope, projectId, attempt]);
  const read = useForegroundRead(load, 20_000, props.invalidation);
  const data = read.data;
  const base = data?.base;
  const form = useWorkspaceForm(props, projectId ? 'project.edit/' + projectId : 'project.create', draftDefaults);
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState<Confirmation>();
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState<Exclude<Outcome, 'created'>>();
  const [candidates, setCandidates] = useState<ProjectSettings[]>();
  const [saved, setSaved] = useState<Saved>();
  const lock = useRef(false);
  const mounted = useRef(false);
  const busyCallback = useRef(props.onBusy);
  useLayoutEffect(() => { busyCallback.current = props.onBusy; });
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (lock.current) busyCallback.current(false);
    };
  }, []);

  const values = { ...emptyProjectFields };
  const changed = fieldKeys.filter(key => form.value['changed_' + key]);
  for (const key of fieldKeys) values[key] = changed.includes(key) ? form.value[key] : (base ?? emptyProjectFields)[key];
  const dirty = changed.length > 0;
  const revision = base ? JSON.stringify([base.updatedAt, base.archivedAt, ...fieldKeys.map(key => base[key])]) : '';
  const stale = !!base && dirty && revision !== form.value.revision;
  const pending = !!data?.pending;
  const editable = base ? base.canEdit : data?.options.canCreate;
  const canSetVisibility = !base || base.canManageAccess;
  const canSetLead = base?.visibility !== 'private' || canSetVisibility;
  const forbiddenVisibility = !!base && !canSetVisibility && values.visibility !== base.visibility;
  const forbiddenLead = !!base && !canSetLead && (values.leadType !== base.leadType || values.leadId !== base.leadId);
  const invalidDate = dateError(values);
  const disabled = !editable || !form.ready || !!form.error || busy || pending || !!uncertain || !!saved;
  const canSave = !disabled && !base?.archivedAt && !stale && !forbiddenVisibility && !forbiddenLead && !invalidDate && !!values.title.trim() &&
    (!base || changed.some(key => values[key] !== base[key]));
  const current = () => mounted.current && AppState.currentState === 'active';

  function change(patch: Partial<ProjectFields>) {
    if (disabled) return;
    const next: Record<string, string> = { revision: (dirty && form.value.revision) || revision };
    for (const key of fieldKeys) {
      const value = patch[key];
      if (value === undefined) continue;
      next[key] = value;
      next['changed_' + key] = value === (base ?? emptyProjectFields)[key] ? '' : '1';
    }
    setConfirm(undefined);
    setNotice('');
    form.change(next);
  }

  async function run(operation: () => Promise<Saved | void>, action?: Outcome) {
    if (lock.current || !current()) return;
    lock.current = true;
    busyCallback.current(true);
    setBusy(true);
    setNotice('');
    setConfirm(undefined);
    Keyboard.dismiss();
    let result: Saved | void = undefined;
    try {
      result = await operation();
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ProjectFeatureUnavailable || (error instanceof AuthError && error.http?.status === 402)) {
        setNotice('当前工作区未开通私有项目。可选择工作区可见，或联系工作区管理员。');
      } else if (error instanceof ProjectWriteUncertain) {
        if (action && action !== 'created') setUncertain(action);
        setNotice('服务端结果待核对。');
      } else if (error instanceof AuthError && (error.kind === 'forbidden' || error.kind === 'missing')) {
        setNotice('当前账号的项目访问权限已变化，请核对可用的设置。');
        read.revoke(error.kind);
      } else {
        setNotice(error instanceof AuthError && error.kind === 'storage' ? '无法读取或保存本机记录，请重试。' : writeErrorMessage(error));
      }
      await read.refresh();
    } finally {
      lock.current = false;
      if (mounted.current) {
        busyCallback.current(false);
        setBusy(false);
      }
    }
    if (result && current()) onSaved(result.id, result.action);
  }

  async function complete(result: Saved, entry: typeof form.entry) {
    if (mounted.current) setSaved(result);
    await form.clear(entry);
    return result;
  }

  function save() {
    if (!canSave || !data) return;
    if (base && values.visibility !== base.visibility && confirm !== 'visibility') {
      setConfirm('visibility');
      return;
    }
    const action = base ? 'saved' : 'created';
    void run(async () => {
      const entry = await form.flush();
      const fields = { ...values, title: values.title.trim() };
      if (!current()) return;
      const project = base
        ? await updateManagedProject(scope, base, Object.fromEntries(changed.map(key => [key, fields[key]])), current)
        : await createManagedProject(scope, fields, attempt, current);
      return complete({ id: project.id, action }, entry);
    }, action);
  }

  function archive(archived: boolean) {
    if (!base?.canEdit || !data || !!base.archivedAt === archived) return;
    const action = archived ? 'archived' : 'restored';
    void run(async () => {
      await form.flush();
      if (!current()) return;
      const project = await setProjectArchived(scope, base, archived, current);
      return { id: project.id, action };
    }, action);
  }

  function checkWrite() {
    const action = uncertain;
    if (!action || !projectId) return;
    void run(async () => {
      const verified = await readProjectSettings(scope, projectId);
      if (!current()) return;
      const matches = action === 'saved'
        ? changed.every(key => verified[key] === (key === 'title' ? values[key].trim() : values[key]))
        : !!verified.archivedAt === (action === 'archived');
      if (matches) {
        const result = { id: verified.id, action };
        return action === 'saved' ? complete(result, form.entry) : result;
      }
      await read.refresh();
      if (current()) {
        setUncertain(undefined);
        setNotice('已读取服务端设置，请核对后再提交。');
      }
    });
  }

  function checkCreate(id?: string) {
    void run(async () => {
      const entry = await form.flush();
      let found: ProjectSettings | null;
      if (id) found = await confirmProjectCreation(scope, attempt, id, current);
      else {
        try {
          found = await recoverProjectCreation(scope, attempt, current);
        } catch (error) {
          if (!(error instanceof ProjectWriteUncertain)) throw error;
          const matches = await listProjectCreationCandidates(scope, attempt, current);
          if (current()) setCandidates(matches);
          return;
        }
      }
      if (found) return complete({ id: found.id, action: 'created' }, entry);
      await read.refresh();
    });
  }

  function ask(kind: Confirmation, message: string, title: string, accept: () => void, danger = false) {
    if (confirm !== kind) return null;
    return <View style={styles.confirmation}>
      <Text accessibilityLiveRegion="polite" style={styles.body}>{message}</Text>
      <View style={styles.actions}>
        <Button title={title} danger={danger} disabled={busy} onPress={accept} />
        <Button title="取消" danger secondary disabled={busy} onPress={() => setConfirm(undefined)} />
      </View>
    </View>;
  }

  return <ScrollView style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent, styles.widePane]}
    keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
    <ReadStatus {...read} label="项目设置" heading={base?.title} onRefresh={() => void read.refresh()} />
    {data && !editable && <Text style={styles.body}>当前账号没有{projectId ? '修改' : '创建'}项目的权限。</Text>}
    {data && editable && <View style={styles.form}>
      {base?.archivedAt ? <Text style={styles.body}>项目已归档。恢复后可编辑设置并添加议题。</Text> : <>
      <ProjectFieldsForm values={values} options={data.options} canSetVisibility={canSetVisibility} canSetLead={canSetLead}
        disabled={disabled} onChange={change} />
      {!!invalidDate && <Text accessibilityRole="alert" style={styles.notice}>{invalidDate}</Text>}
      {forbiddenVisibility && <Button secondary title="沿用当前可见性" onPress={() => change({ visibility: base!.visibility })} />}
      {forbiddenLead && <Button secondary title="沿用当前负责人" onPress={() => change({ leadType: base!.leadType, leadId: base!.leadId })} />}
      {stale && <View style={styles.confirmation}>
        <Text style={styles.label}>草稿编辑后，项目设置已更新。</Text>
        {changed.filter(key => key !== 'leadType').map(key => <View style={styles.field} key={key}>
          <Text style={styles.label}>{projectLabels[key]}</Text>
          <Text selectable style={styles.body}>当前 · {fieldDisplay(key, base, data.options)}</Text>
          <Text selectable style={styles.body}>草稿 · {fieldDisplay(key, values, data.options)}</Text>
        </View>)}
        <Button secondary title="基于最新设置继续编辑" disabled={disabled} onPress={() => form.change({ revision })} />
      </View>}
      </>}
      {!!form.error && <Button secondary title={form.error + ' 重试'} onPress={form.retry} />}
      {saved ? <Button title={saved.action === 'created' ? '打开已创建的项目' : '打开已保存的项目'} secondary disabled={busy}
        onPress={() => void run(() => complete(saved, form.entry))} /> :
        pending ? <>
          <Text style={styles.body}>上次创建结果待核对。可以到项目目录查看同名项目。</Text>
          <Button title="查看项目列表" icon={ArrowLeft} secondary disabled={busy} onPress={onBack} />
          <Button title="核对创建结果" disabled={busy} onPress={() => checkCreate()} />
          {candidates && <>
            <Text style={styles.body}>{candidates.length ? '请选择你已核对的项目。' : '尚未找到匹配的项目。'}</Text>
            {candidates.map(item => <Button key={item.id} secondary title={item.title + ' · ' + item.id}
              disabled={busy} onPress={() => checkCreate(item.id)} />)}
            <Button title="结束本机创建记录" danger secondary disabled={busy} onPress={() => setConfirm('dismiss')} />
            {ask('dismiss', '结束记录后会保留表单草稿，已经创建的项目也会保留。', '确认结束记录', () => void run(async () => {
              await dismissProjectCreation(scope, attempt, current);
              await read.refresh();
              if (current()) setCandidates(undefined);
            }), true)}
          </>}
        </> : uncertain ? <Button title="核对服务端结果" disabled={busy} onPress={checkWrite} /> : !base?.archivedAt && <>
          <Button title={projectId ? '保存项目设置' : '创建项目'} icon={Check} disabled={!canSave} onPress={save} />
          {ask('visibility', values.visibility === 'workspace' ? '改为工作区可见后，工作区成员将能查看此项目和其中的议题。' :
            '改为私有项目后，只有具有项目访问权限的成员可以查看项目和其中的议题。', '确认变更可见性', save)}
          {form.entry && <Button secondary danger title="放弃本机草稿" disabled={busy} onPress={() => setConfirm('discard')} />}
          {ask('discard', '将清除这份本机草稿。', '确认放弃草稿', () => void run(() => form.clear(form.entry)), true)}
        </>}
      {base && !uncertain && !saved && <View style={styles.detailSection}>
        <Button title={base.archivedAt ? '恢复项目' : '归档项目'} secondary danger={!base.archivedAt} icon={base.archivedAt ? ArchiveRestore : Archive}
          disabled={busy} onPress={() => setConfirm(base.archivedAt ? 'restore' : 'archive')} />
        {!base.archivedAt && ask('archive', '归档后，项目将移入归档列表，停止接收新议题。向此项目创建议题的自动化将暂停。', '确认归档', () => archive(true), true)}
        {!!base.archivedAt && ask('restore', '恢复后，项目可再次接收新议题。已暂停的自动化需手动启用。', '确认恢复', () => archive(false))}
      </View>}
    </View>}
    {!!notice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
  </ScrollView>;
}
