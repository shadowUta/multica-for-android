import { useContext, useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';
import { Button, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { checkedMcpName, parseMcpEntry, type McpConfig } from './workspaceMcpApi';
import { writeErrorMessage } from './WorkspaceWrite';

type Mode = 'http' | 'stdio' | 'json';
export type McpEditorValue = { name: string; config: McpConfig; previous?: McpConfig };
function stringMap(text: string) {
  if (!text.trim()) return undefined;
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.values(value).some(v => typeof v !== 'string')) throw new Error();
  return value as Record<string,string>;
}
function argsList(text: string) {
  if (!text.trim()) return undefined;
  const value: unknown = JSON.parse(text);
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) throw new Error();
  return value as string[];
}
export function McpConfigEditor({ initialName = '', transport = 'http', rename = false, replacing = false, loadConfig,
  busy, onSave, onCancel }: {
  initialName?: string; transport?: string; rename?: boolean; replacing?: boolean; loadConfig?: () => Promise<McpConfig>;
  busy: boolean; onSave: (value: McpEditorValue) => void; onCancel: () => void;
}) {
  const { styles, colors } = useContext(ThemeContext);
  const input = useWorkspaceTextStyle(styles.input), multi = useWorkspaceTextStyle([styles.input, styles.descriptionInput]);
  const [name, setName] = useState(initialName);
  const [mode, setMode] = useState<Mode>(loadConfig || !['http', 'stdio'].includes(transport) ? 'json' : transport as Mode);
  const [command, setCommand] = useState(''), [args, setArgs] = useState(''), [env, setEnv] = useState('');
  const [url, setUrl] = useState(''), [headers, setHeaders] = useState('');
  const target = mode === 'http' ? url : command;
  const parameters = mode === 'http' ? headers : env;
  const [json, setJson] = useState('');
  const [visible, setVisible] = useState(false);
  const [previous, setPrevious] = useState<McpConfig>();
  const [loadError, setLoadError] = useState(''), [error, setError] = useState('');
  useEffect(() => {
    if (!loadConfig) return;
    let active = true;
    void loadConfig().then(config => {
      if (active) { setPrevious(config); setJson(JSON.stringify(config, null, 2)); }
    }).catch(e => { if (active) setLoadError(writeErrorMessage(e)); });
    return () => { active = false; };
  }, [loadConfig]);
  const waiting = !!loadConfig && !previous;
  const disabled = busy || waiting;
  function field(label: string, value: string, change: (text: string) => void, secret = true, multiline = false) {
    const wrap = multiline && visible;
    return <View style={styles.field}><Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} {...(wrap ? multi : input)} value={value}
        onChangeText={text => { setError(''); change(text); }} editable={!disabled} secureTextEntry={secret && !visible}
        autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="noExcludeDescendants"
        disableFullscreenUI multiline={wrap} placeholderTextColor={colors.muted} /></View>;
  }
  function submit() {
    let finalName: string;
    try { finalName = checkedMcpName(name); } catch { setError('名称可使用英文字母、数字、连字符和下划线。'); return; }
    let config: McpConfig = {};
    if (!rename) {
      try {
        if (mode === 'json') config = parseMcpEntry(json);
        else {
          if (!target.trim()) { setError(mode === 'http' ? '请填写服务地址。' : '请填写启动命令。'); return; }
          const extras = stringMap(parameters);
          if (mode === 'http') config = { type: 'http', url: target.trim(), ...(extras && {headers: extras}) };
          else { const list = argsList(args); config = { command: target.trim(), ...(list && {args: list}), ...(extras && {env: extras}) }; }
        }
      } catch { setError(mode === 'json' ? '请填写非空的 JSON 对象。' : '参数需为字符串数组，请求头或环境变量需为字符串键值对象。'); return; }
    }
    onSave({ name: finalName, config, previous });
  }
  return <View style={styles.form}>
    <Text accessibilityRole="header" style={styles.name}>{rename ? '服务改名' : replacing ? '编辑服务配置' : '添加 MCP 服务'}</Text>
    {replacing && !rename ? <Text style={styles.label}>{name}</Text> : field('服务名称', name, setName, false)}
    {!rename && <>
      {replacing && !loadConfig && <Text style={styles.body}>工作区配置仅可写入。保存会替换完整配置，请重新填写所需的凭证。</Text>}
      {!loadConfig && <View style={styles.actions}>{(['http','stdio','json'] as const).map(key =>
        <Button key={key} title={{http:'HTTP',stdio:'标准输入输出',json:'原始 JSON'}[key]} secondary={mode !== key}
          disabled={busy}
          onPress={() => { setMode(key); setError(''); }} />)}</View>}
      <Button secondary title={visible ? '隐藏配置内容' : '显示配置内容'} disabled={disabled} onPress={() => setVisible(!visible)} />
      {loadError ? <Text style={styles.notice}>{loadError}</Text> : waiting ? <Text style={styles.body}>正在读取配置…</Text> :
        mode === 'json' ? field('服务配置 JSON', json, setJson, true, true) : <>
          {field(mode === 'http' ? '服务 URL' : '启动命令', target, mode === 'http' ? setUrl : setCommand)}
          {mode === 'stdio' && field('命令参数（JSON 字符串数组，可选）', args, setArgs, true, true)}
          {field(mode === 'http' ? '请求头（JSON 对象，可选）' : '环境变量（JSON 对象，可选）', parameters, mode === 'http' ? setHeaders : setEnv, true, true)}
        </>}
    </>}
    {!!error && <Text accessibilityRole="alert" style={styles.notice}>{error}</Text>}
    <View style={styles.actions}><Button title="保存" disabled={disabled} onPress={submit} />
      <Button title="取消" secondary disabled={busy} onPress={onCancel} /></View>
  </View>;
}
