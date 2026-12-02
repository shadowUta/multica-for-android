import { useContext, useEffect, useState } from 'react';
import { AppState, View } from 'react-native';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import { effortAfterModelChange, effortModel, readAgentModelCatalog, supportsServiceTier, type AgentModelCatalog } from './agentModelCatalog';
import type { AgentSettingsScope } from './agentSettings';
import { ActionPressable, Button, Text, ThemeContext } from './controls';

type Selection = { model: string; thinkingLevel: string };

export function AgentModelFields({ scope, runtime, values, disabled, onChange, savedModel, serviceTier }: {
  scope: AgentSettingsScope; runtime?: { id: string; provider: string }; values: Selection; disabled: boolean;
  savedModel?: string; serviceTier?: string;
  onChange: (next: Partial<Selection>) => void;
}) {
  const { styles } = useContext(ThemeContext);
  const [catalog, setCatalog] = useState<AgentModelCatalog>();
  const [open, setOpen] = useState<'model' | 'level'>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const runtimeId = runtime?.id, provider = runtime?.provider ?? '';
  const managed = provider === 'qoder_cloud';
  useEffect(() => {
    if (!runtimeId || managed) return;
    let live = true;
    setCatalog(undefined);
    setError(false);
    const active = () => live && AppState.currentState === 'active';
    void readAgentModelCatalog(scope, runtimeId, active).then(result => {
      if (active()) setCatalog(result);
    }, () => { if (active()) setError(true); });
    return () => { live = false; };
  }, [scope, runtimeId, managed, retry]);

  const models = catalog?.models ?? [];
  const effective = catalog && effortModel(catalog, provider, values.model);
  const levels = effective?.levels ?? [];
  const allowDefaultEffort = provider !== 'zcode' || (!!catalog && !levels.length);
  const modelLabel = models.find(model => model.id === values.model)?.label || values.model || '使用运行设备默认模型';
  const levelLabel = levels.find(level => level.value === values.thinkingLevel)?.label || values.thinkingLevel || '使用模型默认深度';
  function selectModel(model: string) {
    if (model === values.model) { setOpen(undefined); return; }
    const thinkingLevel = catalog ? effortAfterModelChange(catalog, provider, model, values.thinkingLevel) : '';
    onChange({ model, thinkingLevel });
    setOpen(undefined);
  }
  function row(id: string, label: string, checked: boolean, action: () => void, detail?: string) {
    return <ActionPressable key={id} accessibilityRole="radio" accessibilityLabel={label}
      accessibilityState={{ checked, disabled }} disabled={disabled} onPress={action}
      style={({ pressed }) => [styles.listRow, checked && styles.selectedRow, pressed && styles.pressed]}>
      <Text style={styles.rowTitle}>{label}</Text>
      {!!detail && <Text style={styles.rowCaption}>{detail}</Text>}
    </ActionPressable>;
  }
  return <View style={styles.field}>
    <Text style={styles.label}>模型</Text>
    <Button title={modelLabel} accessibilityLabel={'选择模型，' + modelLabel} icon={ChevronDown} secondary expanded={open === 'model'}
      disabled={disabled || !runtime || managed || (!models.length && !values.model)}
      onPress={() => setOpen(open === 'model' ? undefined : 'model')} />
    {open === 'model' && <View style={styles.rowGroup}>
      {row('default', '使用运行设备默认模型', !values.model, () => selectModel(''))}
      {models.map(model => row('id.'+model.id, model.label, model.id === values.model, () => selectModel(model.id), model.label !== model.id ? model.id : undefined))}
    </View>}
    <Text style={styles.label}>思考深度</Text>
    <Button title={levelLabel} accessibilityLabel={'选择思考深度，' + levelLabel} icon={ChevronDown} secondary expanded={open === 'level'}
      disabled={disabled || !runtime || managed || (!levels.length && (!values.thinkingLevel || !allowDefaultEffort))}
      onPress={() => setOpen(open === 'level' ? undefined : 'level')} />
    {open === 'level' && <View style={styles.rowGroup}>
      {allowDefaultEffort && row('default', '使用模型默认深度', !values.thinkingLevel, () => { onChange({ thinkingLevel: '' }); setOpen(undefined); })}
      {levels.map(level => row('id.'+level.value, level.label, level.value === values.thinkingLevel, () => { onChange({ thinkingLevel: level.value }); setOpen(undefined); }))}
    </View>}
    {!!runtime && !managed && !catalog && !error && <Text accessibilityLiveRegion="polite" style={styles.rowCaption}>正在读取设备模型目录…</Text>}
    {managed && <Text style={styles.rowCaption}>模型由绑定的 Qoder Cloud 智能体管理。</Text>}
    {error && <Button secondary title="重读设备模型目录" onPress={() => setRetry(value => value+1)} />}
    {catalog && !models.length && <Text style={styles.rowCaption}>{catalog.supported ? '设备未公布可选模型。' : '设备使用自身的模型设置。'}</Text>}
    {!!values.model && catalog && !models.some(model => model.id === values.model) && <Text style={styles.rowCaption}>当前保存的模型未列入设备目录。</Text>}
    {!!values.thinkingLevel && catalog && !levels.some(level => level.value === values.thinkingLevel) && <Text style={styles.rowCaption}>当前保存的深度未列入此模型目录。</Text>}
    {!!serviceTier && savedModel !== values.model && !!values.model && effective && catalog && !supportsServiceTier(catalog, effective, serviceTier) &&
      <Text style={styles.rowCaption}>此模型未提供当前服务层级，保存时将恢复默认层级。</Text>}
  </View>;
}
