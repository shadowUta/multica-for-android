import { useContext, useState } from 'react';
import { TextInput, View, type TextInputProps } from 'react-native';
import Check from 'lucide-react-native/icons/check';
import Pencil from 'lucide-react-native/icons/pencil';
import type { AuthError } from './auth';
import { Button, Text, ThemeContext, useWorkspaceTextStyle } from './controls';

const messages: Record<AuthError['kind'], string> = {
  browserExpired: '网页登录已过期。请重新打开系统浏览器登录。',
  browserUnavailable: '无法打开系统浏览器。可改用邮箱验证码登录。',
  browserSite: '服务和网页登录站点的地址配置不一致。请使用邮箱验证码，或请管理员核对两端的公开地址。',
  address: '请输入 HTTPS 服务源地址，例如 https://multica.example.com，地址无需路径。',
  network: '无法连接服务。请检查网络、服务地址和证书，再试一次。',
  redirect: '服务返回了重定向。请填写直接提供 Multica API 的 HTTPS 地址。',
  invalidCode: '验证码无效或已过期。请检查验证码，或重新发送。',
  signedOut: '会话已失效，请重新登录。',
  forbidden: '此账号当前无法访问服务。请检查账号权限。',
  missing: '服务未找到请求的资源。请检查服务地址及部署版本。',
  conflict: '数据已被更新，请刷新后再试。',
  rateLimit: '请求过于频繁，请稍后重试。',
  server: '服务暂时不可用，请稍后重试。',
  protocol: '服务返回了无法识别的数据，请确认该地址支持 Multica 移动 API。',
  storage: '无法读取或保存本机安全存储，请重试。',
  sessionChange: '无法确认本机会话已更改。请重试刚才的操作。',
  request: '服务拒绝了请求，请确认服务地址及部署版本。',
};

export function Field({ label, onFocus, onBlur, ...input }: TextInputProps & { label: string }) {
  const { colors, styles } = useContext(ThemeContext);
  const [focused, setFocused] = useState(false);
  const textStyle = useWorkspaceTextStyle([styles.input, focused && styles.inputFocused], input.allowFontScaling);
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        {...input}
        accessibilityLabel={label}
        placeholderTextColor={colors.muted}
        selectionColor={colors.focus}
        cursorColor={colors.focus}
        onFocus={(event) => { setFocused(true); onFocus?.(event); }}
        onBlur={(event) => { setFocused(false); onBlur?.(event); }}
        {...textStyle}
      />
    </View>
  );
}

export function ServiceForm({ origin, busy, editable = !busy, onCancel, onSave }: {
  origin: string; busy: boolean; editable?: boolean; onCancel?: () => void; onSave: (draft: string) => void;
}) {
  const { styles } = useContext(ThemeContext);
  const [draft, setDraft] = useState(origin);
  return (
    <View style={styles.form}>
      <Field
        label="Multica 服务地址"
        testID="service-input"
        value={draft}
        onChangeText={setDraft}
        placeholder="https://multica.example.com"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        editable={editable}
        maxLength={512}
        returnKeyType="go"
        onSubmitEditing={() => { if (draft.trim() && !busy) onSave(draft); }}
      />
      <Button icon={Check} title="保存服务地址" testID="save-service" onPress={() => onSave(draft)}
        disabled={busy || !draft.trim()} />
      {onCancel && <Button title="取消" secondary onPress={onCancel} disabled={busy} />}
    </View>
  );
}

export function ServiceCard({ origin, busy, onEdit }: { origin: string; busy: boolean; onEdit: () => void }) {
  const { styles } = useContext(ThemeContext);
  return (
    <View style={styles.service}>
      <View style={styles.serviceText}>
        <Text style={styles.serviceLabel}>当前服务</Text>
        <Text selectable textBreakStrategy="simple" style={styles.origin}>{origin}</Text>
      </View>
      <Button title="更改" icon={Pencil} testID="edit-service" secondary disabled={busy} onPress={onEdit} />
    </View>
  );
}

export function SessionNotice({ notice }: { notice?: AuthError['kind'] }) {
  const { styles } = useContext(ThemeContext);
  if (!notice) return null;
  return (
    <View style={styles.noticeFrame}>
      <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.noticeText}>
        {messages[notice]}
      </Text>
    </View>
  );
}
