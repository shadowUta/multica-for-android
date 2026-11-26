import { fetch as expoFetch } from 'expo/fetch';
import { getItemAsync, setItemAsync } from 'expo-secure-store';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  ActivityIndicator, AppState, Keyboard, Pressable, ScrollView, StatusBar,
  StyleSheet, Text, TextInput, View, type TextInputProps,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { makeApi, type AuthError } from './auth';
import { PreviewSession } from './session';

const storageKey = 'multica.preview.session.v1';
const session = new PreviewSession(makeApi(expoFetch, '0.1.1'), {
  read: () => getItemAsync(storageKey),
  write: (value) => setItemAsync(storageKey, value),
});

const messages: Record<AuthError['kind'], string> = {
  address: '请输入 HTTPS 服务源地址，例如 https://multica.example.com，地址无需路径。',
  network: '无法连接服务。请检查网络、服务地址和证书，再试一次。',
  redirect: '服务返回了重定向。请填写直接提供 Multica API 的 HTTPS 地址。',
  invalidCode: '验证码无效或已过期。请检查验证码，或重新发送。',
  signedOut: '会话已失效，请重新登录。',
  forbidden: '此账号当前无法访问服务。请检查账号权限。',
  rateLimit: '请求过于频繁，请稍后重试。',
  server: '服务暂时不可用，请稍后重试。',
  protocol: '服务返回了无法识别的数据，请确认该地址支持 Multica 移动 API。',
  storage: '无法读取或保存本机安全存储，请重试。',
  sessionChange: '无法确认本机会话已更改。请重试刚才的操作。',
  request: '服务拒绝了请求，请确认服务地址及部署版本。',
};

function Button({ title, onPress, disabled, secondary, testID }: {
  title: string; onPress: () => void; disabled?: boolean; secondary?: boolean; testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.button, secondary && styles.buttonSecondary, (pressed || disabled) && styles.dimmed,
      ]}
    >
      <Text style={[styles.buttonText, secondary && styles.buttonTextSecondary]}>{title}</Text>
    </Pressable>
  );
}

function Field({ label, ...input }: TextInputProps & { label: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        {...input}
        accessibilityLabel={label}
        placeholderTextColor="#5f6b67"
        selectionColor="#257362"
        style={styles.input}
      />
    </View>
  );
}

function Card({ children }: { children: ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

function ServiceForm({ origin, busy, onCancel, onSave }: {
  origin: string; busy: boolean; onCancel?: () => void; onSave: (draft: string) => void;
}) {
  const [draft, setDraft] = useState(origin);
  return (
    <Card>
      <Field
        label="Multica 服务地址"
        testID="service-input"
        value={draft}
        onChangeText={setDraft}
        placeholder="https://multica.example.com"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        editable={!busy}
        maxLength={512}
        returnKeyType="go"
        onSubmitEditing={() => { if (draft.trim() && !busy) onSave(draft); }}
      />
      <Button title="保存服务地址" testID="save-service" onPress={() => onSave(draft)}
        disabled={busy || !draft.trim()} />
      {onCancel && <Button title="取消" secondary onPress={onCancel} disabled={busy} />}
    </Card>
  );
}

function LoginForm({ busy }: { busy: boolean }) {
  const [email, setEmail] = useState('');
  const [challenge, setChallenge] = useState<{ email: string; sent: boolean }>();
  const [code, setCode] = useState('');
  const canonicalEmail = email.trim().toLowerCase();
  const emailReady = /^[^\s@]+@[^\s@]+$/.test(canonicalEmail);

  async function send() {
    const recipient = challenge?.email ?? canonicalEmail;
    Keyboard.dismiss();
    if (await session.sendCode(recipient)) {
      setChallenge({ email: recipient, sent: true });
      setCode('');
    }
  }

  if (challenge) {
    const { email: recipient, sent } = challenge;
    function verify() {
      Keyboard.dismiss();
      void session.verifyCode(recipient, code);
    }
    return (
      <Card>
        <Text style={styles.body}>
          {sent ? '请输入发送至' : '如已收到验证码，请输入发送至'} {recipient} 的 6 位验证码。
        </Text>
        <Field
          label="邮箱验证码"
          testID="code-input"
          value={code}
          onChangeText={(text) => setCode(text.replace(/[^0-9]/g, '').slice(0, 6))}
          placeholder="6 位数字"
          keyboardType="number-pad"
          autoComplete="one-time-code"
          editable={!busy}
          maxLength={6}
          returnKeyType="go"
          onSubmitEditing={() => { if (code.length === 6 && !busy) verify(); }}
        />
        <Button title="验证并登录" testID="verify-code" onPress={verify} disabled={busy || code.length !== 6} />
        <View style={styles.actions}>
          <Button title="重新发送" secondary onPress={() => void send()} disabled={busy} />
          <Button title="修改邮箱" secondary disabled={busy} onPress={() => {
            setCode('');
            setChallenge(undefined);
            session.clearLoginNotice();
          }} />
        </View>
      </Card>
    );
  }

  return (
    <Card>
      <Field
        label="邮箱"
        testID="email-input"
        value={email}
        onChangeText={(value) => {
          setEmail(value);
          session.clearLoginNotice();
        }}
        placeholder="name@example.com"
        keyboardType="email-address"
        autoComplete="email"
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy}
        maxLength={254}
        returnKeyType="go"
        onSubmitEditing={() => { if (emailReady && !busy) void send(); }}
      />
      <Button title="发送验证码" testID="send-code" onPress={() => void send()} disabled={busy || !emailReady} />
      <Button title="输入已收到的验证码" secondary disabled={busy || !emailReady}
        onPress={() => {
          Keyboard.dismiss();
          setChallenge({ email: canonicalEmail, sent: false });
        }} />
    </Card>
  );
}

function Preview() {
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const [editing, setEditing] = useState(false);
  const { busy, origin, notice, phase, user } = state;

  useEffect(() => {
    void session.restore();
    const appState = AppState.addEventListener('change', (value) => {
      if (value === 'active') void session.refresh();
    });
    const refreshTimer = setInterval(() => {
      if (AppState.currentState === 'active') void session.refresh();
    }, 30_000);
    return () => {
      appState.remove();
      clearInterval(refreshTimer);
    };
  }, []);

  const showServiceForm = editing || phase === 'setup';
  const title = showServiceForm ? '连接服务'
    : phase === 'account' ? '你的账号'
    : phase === 'login' ? '邮箱登录'
    : '检查会话';

  async function saveOrigin(value: string) {
    Keyboard.dismiss();
    if (await session.changeOrigin(value)) setEditing(false);
  }

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar barStyle="dark-content" />
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <View style={styles.content}>
          <View style={styles.brand}>
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.mark}>
              <View style={styles.markStroke} />
              <View style={[styles.markStroke, styles.markShort]} />
            </View>
            <Text style={styles.brandText}>Multica 登录预览</Text>
          </View>
          <Text accessibilityRole="header" style={styles.title}>{title}</Text>
          {origin !== '' && !showServiceForm && (
            <View style={styles.service}>
              <View style={styles.serviceText}>
                <Text style={styles.label}>当前服务</Text>
                <Text selectable style={styles.origin}>{origin}</Text>
              </View>
              <Button title="更改" testID="edit-service" secondary disabled={busy}
                onPress={() => setEditing(true)} />
            </View>
          )}
          {notice && (
            <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.notice}>
              {messages[notice]}
            </Text>
          )}
          {showServiceForm ? (
            <ServiceForm origin={origin} busy={busy} onSave={saveOrigin}
              onCancel={editing ? () => setEditing(false) : undefined} />
          ) : phase === 'login' ? (
            <LoginForm key={origin} busy={busy} />
          ) : phase === 'account' && user ? (
            <Card>
              <Text style={styles.name}>{user.name || user.email}</Text>
              {user.name !== '' && <Text style={styles.body}>{user.email}</Text>}
              {notice && notice !== 'sessionChange' && <Button title="重试检查" secondary disabled={busy}
                onPress={() => { void session.refresh(true); }} />}
              <Button title="退出登录" testID="logout" secondary disabled={busy}
                onPress={() => { void session.logout(); }} />
            </Card>
          ) : (
            <Card>
              {busy ? (
                <ActivityIndicator color="#145b4c" accessibilityLabel="正在检查会话" />
              ) : (
                <Button title="重试检查" testID="retry-session" onPress={() => { void session.restore(); }} />
              )}
              {phase === 'recovery' && !busy && (
                <Button title="清除会话并重新登录" secondary onPress={() => { void session.logout(); }} />
              )}
              {phase === 'loading' && notice === 'storage' && !busy && (
                <Button title="重新设置服务地址" secondary onPress={() => setEditing(true)} />
              )}
            </Card>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

export default function App() {
  return <SafeAreaProvider><Preview /></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#eff3ed' },
  page: { flexGrow: 1, paddingHorizontal: 22, paddingTop: 34, paddingBottom: 32, alignItems: 'center' },
  content: { width: '100%', maxWidth: 470, gap: 16 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  mark: { backgroundColor: '#145b4c', borderRadius: 9, width: 34, height: 34,
    justifyContent: 'center', alignItems: 'center', gap: 4 },
  markStroke: { backgroundColor: '#e7f3db', width: 15, height: 3, borderRadius: 2 },
  markShort: { width: 10, marginRight: 5 },
  brandText: { fontSize: 15, fontWeight: '700', color: '#38544b' },
  title: { fontSize: 32, fontWeight: '800', color: '#19352d', marginBottom: 3 },
  service: { backgroundColor: '#e0ebe2', borderRadius: 14, padding: 12, paddingLeft: 15,
    flexDirection: 'row', alignItems: 'center', gap: 10 },
  serviceText: { flex: 1, gap: 3 },
  origin: { color: '#21463b', fontSize: 15 },
  card: { padding: 17, borderRadius: 19, borderWidth: 1, borderColor: '#d7e0d6',
    backgroundColor: '#fcfdfa', gap: 13 },
  field: { gap: 7 },
  label: { color: '#3b534a', fontSize: 14, fontWeight: '700' },
  input: { color: '#19352d', backgroundColor: '#f4f7f2', borderColor: '#bacdc2', borderWidth: 1,
    borderRadius: 10, minHeight: 53, paddingHorizontal: 12, fontSize: 17 },
  button: { backgroundColor: '#145b4c', borderRadius: 10, minHeight: 48, justifyContent: 'center',
    alignItems: 'center', paddingHorizontal: 13, paddingVertical: 10 },
  buttonSecondary: { backgroundColor: '#e5eee7' },
  buttonText: { color: '#fff', fontWeight: '700', fontSize: 15, textAlign: 'center' },
  buttonTextSecondary: { color: '#174c3e' },
  dimmed: { opacity: 0.55 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 },
  notice: { color: '#742e29', backgroundColor: '#f8e6de', borderRadius: 12, padding: 13,
    fontSize: 15, lineHeight: 23 },
  body: { fontSize: 16, color: '#405a50', lineHeight: 24 },
  name: { fontSize: 23, fontWeight: '700', color: '#19352d' },
});
