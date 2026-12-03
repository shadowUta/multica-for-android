import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, Keyboard, TextInput, View } from 'react-native';
import {
  AgentWriteUncertain,
  createConfiguredAgent,
  dismissAgentCreation,
  listAgentRuntimes,
  readAgentCreation,
  readAgentSettings,
  recoverAgentCreation,
  saveAgentSettings,
  type AgentSettings,
  type AgentSettingsFields,
  type AgentSettingsScope,
} from './agentSettings';
import { AuthError } from './auth';
import { ActionPressable, Button, ReadStatus, Text, ThemeContext } from './controls';
import type { SessionStorage } from './session';
import type { Devices } from './workspaces';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceForm } from './useWorkspaceForm';
import { AgentModelFields } from './AgentModelFields';
import { emptyBuilderDraft, type BuilderDraft } from './agentBuilderProtocol';
import { qoderCatalog } from './agentProviderConfig';
import { Choice } from './DefinitionEditor';

export type CatalogRefresh = () => Promise<{ data: Devices } | { error: string } | undefined>;
type FormValues = {
  name: string;
  description: string;
  instructions: string;
  model: string;
  thinkingLevel: string;
  runtimeId: string;
  maxConcurrentTasks: string;
};
const initial: FormValues = {
  name: '',
  description: '',
  instructions: '',
  model: '',
  thinkingLevel: '',
  runtimeId: '',
  maxConcurrentTasks: '6',
};
export const agentFormFields = Object.keys(initial) as (keyof FormValues)[];
const addedFields = ['thinkingLevel','qoder'] as const;
const labels: Record<keyof FormValues, string> = {
  name: '智能体名称',
  description: '描述',
  instructions: '工作指令',
  model: '模型',
  thinkingLevel: '思考深度',
  runtimeId: '运行设备',
  maxConcurrentTasks: '并发任务上限',
};

function errorText(error: unknown) {
  if (error instanceof AuthError) {
    if (error.kind === 'conflict') return '配置已发生变化，或同名智能体已存在。请重新核对配置。';
    if (error.kind === 'request') return '服务拒绝了这组配置，请检查名称、模型与运行设备。';
    if (error.kind === 'rateLimit') return '请求过于频繁，请稍后重试。';
    if (error.kind === 'storage') return '无法保存本机记录，请检查存储后重试。';
  }
  return '暂时无法完成操作，请刷新后重试。';
}

export function AgentSettingsEditor({
  scope,
  base,
  revision,
  attempt,
  invalidation,
  refresh,
  refreshCatalog,
  onCreated,
  onBuilder,
  denied,
}: {
  scope: AgentSettingsScope & { origin: string; storageFor: (key: string) => SessionStorage };
  base?: AgentSettings;
  revision: string;
  attempt: { key: string; storage: SessionStorage };
  invalidation: number;
  refresh: () => Promise<unknown>;
  refreshCatalog: CatalogRefresh;
  onCreated: (id: string) => void;
  onBuilder?: (seed: { runtimeId: string; draft: BuilderDraft }) => void;
  denied: () => void;
}) {
  const { styles, colors } = useContext(ThemeContext);
  const creating = !base;
  const defaults = { ...initial, changed: '[]', revision: '', qoder:'' };
  const form = useWorkspaceForm(scope, 'agent.settings/' + (base?.id || 'create'), defaults, addedFields);
  const changed = useMemo((): (keyof FormValues)[] => {
    try {
      const saved: unknown = JSON.parse(form.value.changed);
      return Array.isArray(saved) ? agentFormFields.filter((key) => saved.includes(key)) : [];
    } catch {
      return [];
    }
  }, [form.value.changed]);
  const values = { ...initial };
  for (const key of agentFormFields)
    values[key] = changed.includes(key) ? form.value[key] : base ? String(base[key]) : initial[key];
  const readRuntimes = useCallback(() => listAgentRuntimes(scope, base?.ownerId), [scope, base?.ownerId]);
  const runtimes = useForegroundRead(readRuntimes, 30_000, invalidation);
  const [choosing, setChoosing] = useState(creating);
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [success, setSuccess] = useState(false);
  const [pending, setPending] = useState(false),
    [journalReady, setJournalReady] = useState(!creating),
    [journalTry, setJournalTry] = useState(0);
  const [checkingEdit, setCheckingEdit] = useState(false);
  const [createdId, setCreatedId] = useState('');
  const [canDismiss, setCanDismiss] = useState(false),
    [dismissConfirm, setDismissConfirm] = useState(false);
  const active = useRef(false),
    locked = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (!creating) return;
    let live = true;
    setJournalReady(false);
    void readAgentCreation(attempt).then(
      (found) => {
        if (live) {
          setPending(found);
          setJournalReady(true);
        }
      },
      () => {
        if (live) setNotice('无法读取本机创建记录。');
      },
    );
    return () => {
      live = false;
    };
  }, [attempt, creating, journalTry]);
  const options = runtimes.error ? [] : (runtimes.data ?? []);
  const selected = options.find((r) => r.id === values.runtimeId);
  const runtimeChanged = creating || values.runtimeId !== base?.runtimeId;
  const presetModel = selected?.provider === 'qoder_cloud';
  const bindingCloud = presetModel && runtimeChanged;
  const readCloud = useCallback(() => bindingCloud ? qoderCatalog(scope) : Promise.resolve([]),[scope,bindingCloud]);
  const cloud = useForegroundRead(readCloud,30000,invalidation);
  const cloudId = bindingCloud ? form.value.qoder : undefined;
  const stale = !!base && changed.length > 0 && form.value.revision !== revision;
  const number = Number(values.maxConcurrentTasks);
  const invalidCount = !/^\d+$/.test(values.maxConcurrentTasks) || number < 1 || number > 50;
  const invalidDescription = Array.from(values.description).length > 255;
  const disabled = busy || !form.ready || !!form.error || !journalReady || pending || checkingEdit;
  function editFields(patch: Partial<FormValues>) {
    if (disabled) return;
    setNotice('');
    setSuccess(false);
    form.change({
      ...patch,
      changed: JSON.stringify([...new Set([...changed, ...Object.keys(patch)])]),
      revision: form.value.revision || revision,
    });
  }
  function edit(key: keyof FormValues, value: string) { editFields({ [key]: value }); }
  function current() {
    return active.current && AppState.currentState === 'active';
  }
  const readyToSave =
    !disabled &&
    !stale &&
    !invalidCount &&
    !invalidDescription &&
    !!values.name.trim() &&
    (!runtimeChanged || (!!selected && (!bindingCloud || cloud.data?.some(x=>x.id===cloudId)))) &&
    (!presetModel || (bindingCloud ? !values.model && !values.thinkingLevel : values.model===base?.model)) &&
    (creating ||
      changed.some((key) =>
        key === 'maxConcurrentTasks'
          ? number !== base?.maxConcurrentTasks
          : (key === 'name' ? values.name.trim() : values[key]) !== base?.[key],
      ));
  async function createDone(id: string) {
    if (!active.current) return;
    setCreatedId(id);
    setSuccess(true);
    setNotice('智能体已创建。');
    const outcome = await refreshCatalog();
    if (!active.current) return;
    if (outcome && 'data' in outcome && outcome.data.agents.some((a) => a.id === id)) onCreated(id);
    else setNotice('智能体已创建，团队目录暂未同步。');
  }
  async function save() {
    if (locked.current || !readyToSave || !current()) return;
    locked.current = true;
    setBusy(true);
    setNotice('');
    setSuccess(false);
    Keyboard.dismiss();
    try {
      const entry = await form.flush();
      if (!active.current) return;
      const fields: AgentSettingsFields = { ...values, name: values.name.trim(), maxConcurrentTasks: number };
      if (!base) {
        const created = cloudId ? await createConfiguredAgent(scope, fields, attempt, current,undefined,cloudId) :
          await createConfiguredAgent(scope, fields, attempt, current);
        await form.clear(entry).catch(() => {});
        await createDone(created.id);
      } else {
        const changes = Object.fromEntries(
          changed.filter((key) => fields[key] !== base[key]).map((key) => [key, fields[key]]),
        );
        if (Object.keys(changes).length) {
          if (cloudId) await saveAgentSettings(scope,base,changes,current,cloudId);
          else await saveAgentSettings(scope,base,changes,current);
        }
        await form.clear(entry);
        if (active.current) {
          setNotice('配置已保存。');
          setSuccess(true);
          await Promise.all([refresh(), refreshCatalog()]);
        }
      }
    } catch (error) {
      if (!active.current) return;
      if (error instanceof AuthError && (error.kind === 'forbidden' || error.kind === 'missing')) {
        denied();
        return;
      }
      if (error instanceof AgentWriteUncertain) {
        if (creating) setPending(true);
        else setCheckingEdit(true);
        setNotice('服务端结果待核对。');
      } else {
        setNotice(errorText(error));
        if (error instanceof AuthError && error.kind === 'conflict') void refresh();
        if (creating) {
          try {
            const found = await readAgentCreation(attempt);
            if (active.current) setPending(found);
          } catch {
            if (active.current) setJournalReady(false);
          }
        }
      }
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  }
  async function reconcile() {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setSuccess(false);
    try {
      const entry = await form.flush();
      if (!active.current) return;
      if (!base) {
        const created = await recoverAgentCreation(scope, attempt, current);
        if (created) {
          await form.clear(entry).catch(() => {});
          await createDone(created.id);
        } else if (active.current) {
          setPending(false);
          setNotice('没有待核对的创建记录。');
        }
      } else {
        const verified = await readAgentSettings(scope, base.id);
        if (!active.current) return;
        if (!verified.canEdit || verified.archived) {
          denied();
          return;
        }
        const matches = changed.every(
          (key) => String(verified[key]) === (key === 'name' ? values.name.trim() : values[key]),
        );
        if (matches) {
          await form.clear(entry);
          if (active.current) {
            setSuccess(true);
            setNotice('已核对，服务端配置与本次保存一致。');
          }
        } else setNotice('已读取服务端配置，请核对后选择是否再次保存。');
        if (active.current) {
          setCheckingEdit(false);
          await Promise.all([refresh(), refreshCatalog()]);
        }
      }
    } catch (error) {
      if (!active.current) return;
      if (error instanceof AuthError && (error.kind === 'forbidden' || error.kind === 'missing')) denied();
      else {
        if (creating && error instanceof AgentWriteUncertain) setCanDismiss(true);
        setNotice(
          error instanceof AgentWriteUncertain
            ? '尚未确认创建结果，可再次核对或结束本机记录。'
            : errorText(error),
        );
      }
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  }
  async function dismiss() {
    if (!current() || locked.current || !dismissConfirm) return;
    locked.current = true;
    setBusy(true);
    try {
      await dismissAgentCreation(scope, attempt, current);
      if (active.current) {
        setPending(false);
        setCanDismiss(false);
        setDismissConfirm(false);
        setNotice('已结束本机创建记录。');
      }
    } catch (error) {
      if (active.current)
        setNotice(
          error instanceof AuthError && error.kind === 'conflict'
            ? '服务端已有对应记录，请核对创建结果。'
            : errorText(error),
        );
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  }
  function input(
    key: 'name' | 'description' | 'instructions' | 'maxConcurrentTasks',
    label: string,
    multiline = false,
  ) {
    return (
      <View style={styles.field}>
        <Text style={styles.label}>{label}</Text>
        <TextInput
          accessibilityLabel={label}
          value={values[key]}
          editable={!disabled}
          multiline={multiline}
          keyboardType={key === 'maxConcurrentTasks' ? 'number-pad' : 'default'}
          disableFullscreenUI
          placeholderTextColor={colors.muted}
          style={[
            styles.input,
            multiline && { minHeight: key === 'instructions' ? 112 : 72, textAlignVertical: 'top' },
          ]}
          onChangeText={(v) => edit(key, v.replaceAll('\0', ''))}
        />
      </View>
    );
  }
  if (createdId)
    return (
      <View style={styles.field}>
        <Text accessibilityLiveRegion="polite" style={styles.positiveStatus}>
          {notice}
        </Text>
        <Button secondary title="刷新并查看智能体" disabled={busy} onPress={() => void createDone(createdId)} />
      </View>
    );
  return (
    <View style={styles.form}>
      {creating && onBuilder && <Button title="使用 AI 创建助手" secondary disabled={disabled} onPress={() => {
        onBuilder({ runtimeId: values.runtimeId, draft: {
          ...emptyBuilderDraft,
          name: values.name,
          description: values.description,
          instructions: values.instructions,
          model: values.model,
          thinking_level: values.thinkingLevel,
        } });
      }} />}
      {creating && <Text style={styles.rowCaption}>新建智能体默认仅自己可调用。</Text>}
      {input('name', '智能体名称')}
      {input('description', '描述', true)}
      {invalidDescription && (
        <Text accessibilityRole="alert" style={styles.notice}>
          描述最多 255 个字符。
        </Text>
      )}
      {input('instructions', '工作指令', true)}
      {!!base?.systemInstructions && (
        <View style={styles.field}>
          <Text style={styles.label}>系统指令 · 只读</Text>
          <Text selectable style={styles.body}>
            {base.systemInstructions}
          </Text>
        </View>
      )}
      <View style={styles.field}>
        <ReadStatus
          {...runtimes}
          updated={runtimes.error ? 0 : runtimes.updated}
          heading="运行设备"
          label="运行设备"
          onRefresh={() => void runtimes.refresh()}
        />
        <Text style={styles.body}>
          {selected
            ? [selected.name, selected.provider].filter(Boolean).join(' · ')
            : values.runtimeId
              ? '当前绑定设备未出现在可选目录中。'
              : '请选择运行设备。'}
        </Text>
        <View style={styles.actions}>
          <Button
            secondary
            title={choosing ? '收起设备列表' : '选择运行设备'}
            expanded={choosing}
            disabled={disabled || !!runtimes.error}
            onPress={() => setChoosing(!choosing)}
          />
        </View>
        {choosing && !runtimes.error && (
          <View style={styles.rowGroup}>
            {options.map((item) => (
              <ActionPressable
                key={item.id}
                accessibilityRole="radio"
                accessibilityLabel={item.name}
                accessibilityState={{
                  checked: values.runtimeId === item.id,
                  disabled,
                }}
                disabled={disabled}
                style={({ pressed }) => [
                  styles.listRow,
                  values.runtimeId === item.id && styles.selectedRow,
                  pressed && styles.pressed,
                ]}
                onPress={() => {
                  if (item.id !== values.runtimeId) editFields({ runtimeId: item.id, model: '', thinkingLevel: '' });
                  setChoosing(false);
                }}
              >
                <Text style={styles.rowTitle}>{item.name}</Text>
                {!!item.provider && <Text style={styles.rowCaption}>{item.provider}</Text>}
              </ActionPressable>
            ))}
            {runtimes.data && !options.length && <Text style={styles.body}>当前没有可用的运行设备。</Text>}
          </View>
        )}
      </View>
      {bindingCloud && <View style={styles.field}>
        <ReadStatus {...cloud} label="Qoder 云端智能体目录" onRefresh={()=>void cloud.refresh()}/>
        <Choice label="绑定 Qoder 云端智能体" items={cloud.data??[]} value={cloudId??''} onChange={qoder=>form.change({qoder})}
          disabled={disabled || !cloud.data?.length}/>
        {cloud.data?.length===0 && <Text style={styles.body}>此工作区没有可绑定的 Qoder 云端智能体。</Text>}
        {base && <Text style={styles.notice}>切换后将使用所选云端智能体的运行配置、模型和服务等级。</Text>}
      </View>}
      <AgentModelFields key={values.runtimeId} scope={scope} runtime={selected} values={values}
        savedModel={base?.model} serviceTier={base?.serviceTier} disabled={disabled} onChange={editFields} />
      {input('maxConcurrentTasks', '并发任务上限')}
      <Text accessibilityLiveRegion="polite" style={invalidCount ? styles.notice : styles.rowCaption}>
        可设置 1 到 50 个并发任务。
      </Text>
      {stale && (
        <View style={styles.confirmation}>
          <Text style={styles.body}>草稿编辑后服务端配置已变更。</Text>
          {changed.map((key) => (
            <View key={key} style={styles.field}>
              <Text style={styles.label}>{labels[key]} · 当前服务端值</Text>
              <Text selectable style={styles.body}>
                {String(base?.[key] ?? '') || '未设置'}
              </Text>
            </View>
          ))}
          <Button
            title="以最新配置继续编辑"
            secondary
            disabled={busy}
            onPress={() => {
              form.change({ revision });
              setNotice('已保留草稿，请核对后保存。');
            }}
          />
          <Button
            title="放弃草稿并载入最新配置"
            danger
            secondary
            disabled={busy}
            onPress={() => void form.clear(form.entry).catch(() => setNotice('无法清除本机草稿。'))}
          />
        </View>
      )}
      {!!notice && (
        <Text accessibilityLiveRegion="polite" style={success ? styles.positiveStatus : styles.body}>
          {notice}
        </Text>
      )}
      {!!form.error && <Button title={form.error + ' 重试'} secondary onPress={form.retry} />}
      {!journalReady && !!notice && (
        <Button title="重读创建记录" secondary onPress={() => setJournalTry((n) => n + 1)} />
      )}
      {pending || checkingEdit ? (
        <Button
          title={pending ? '核对创建结果' : '核对保存结果'}
          disabled={busy}
          onPress={() => void reconcile()}
        />
      ) : (
        <Button
          title={creating ? '创建智能体' : '保存配置'}
          disabled={!readyToSave}
          onPress={() => void save()}
        />
      )}
      {pending && canDismiss && (
        <View style={styles.field}>
          {dismissConfirm && (
            <Text style={styles.body}>再次核对服务端后，将结束这次创建记录并保留表单草稿。</Text>
          )}
          <Button
            secondary
            title={dismissConfirm ? '确认结束创建记录' : '结束本机创建记录'}
            disabled={busy}
            onPress={() => (dismissConfirm ? void dismiss() : setDismissConfirm(true))}
          />
        </View>
      )}
    </View>
  );
}
