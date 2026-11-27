import { fetch as expoFetch } from 'expo/fetch';
import { getItemAsync, setItemAsync } from 'expo-secure-store';
import { useCallback, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator, AppState, BackHandler, Keyboard, Platform, ScrollView, StatusBar,
  Text, TextInput, useColorScheme, useWindowDimensions, View, type TextInputProps,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { makeApi, type AuthError } from './auth';
import { attachmentFileTransport } from './attachmentFileTransport';
import { PreviewSession, type SessionStorage } from './session';
import { previewTheme } from './theme';
import { Button, ThemeContext } from './controls';
import { WorkspaceScreen, type WorkspaceNavigation } from './WorkspaceScreen';
import config from '../app.json';

const storageKey = 'multica.preview.session.v1';
const storageFor = (key: string): SessionStorage => ({
  read: () => getItemAsync(key),
  write: (value) => setItemAsync(key, value),
});
const session = new PreviewSession(makeApi(expoFetch, config.expo.version, attachmentFileTransport), storageFor(storageKey));
// The Android Activity may recreate its React surface during the same authenticated session.
let androidWorkspace: { origin: string; userId: string; navigation: WorkspaceNavigation } | undefined;
session.subscribe(() => {
  if (!androidWorkspace) return;
  const { phase, origin, user } = session.snapshot();
  if (phase !== 'account' || origin !== androidWorkspace.origin || user?.id !== androidWorkspace.userId) {
    androidWorkspace = undefined;
  }
});

const messages: Record<AuthError['kind'], string> = {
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

function Field({ label, onFocus, onBlur, ...input }: TextInputProps & { label: string }) {
  const { colors, styles } = useContext(ThemeContext);
  const [focused, setFocused] = useState(false);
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
        style={[styles.input, focused && styles.inputFocused]}
      />
    </View>
  );
}

function ServiceForm({ origin, busy, onCancel, onSave }: {
  origin: string; busy: boolean; onCancel?: () => void; onSave: (draft: string) => void;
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
        editable={!busy}
        maxLength={512}
        returnKeyType="go"
        onSubmitEditing={() => { if (draft.trim() && !busy) onSave(draft); }}
      />
      <Button title="保存服务地址" testID="save-service" onPress={() => onSave(draft)}
        disabled={busy || !draft.trim()} />
      {onCancel && <Button title="取消" secondary onPress={onCancel} disabled={busy} />}
    </View>
  );
}

function LoginForm({ busy }: { busy: boolean }) {
  const { styles } = useContext(ThemeContext);
  const [email, setEmail] = useState('');
  const [challenge, setChallenge] = useState<{ email: string; sent: boolean }>();
  const [code, setCode] = useState('');
  const canonicalEmail = email.trim().toLowerCase();
  const emailReady = /^[^\s@]+@[^\s@]+$/.test(canonicalEmail);
  const leaveChallenge = useCallback(() => {
    Keyboard.dismiss();
    setCode('');
    setChallenge(undefined);
    session.clearLoginNotice();
  }, []);

  useEffect(() => {
    if (!challenge) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!busy) leaveChallenge();
      return true;
    });
    return () => back.remove();
  }, [challenge, busy, leaveChallenge]);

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
      <View style={styles.form}>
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
          <Button title="修改邮箱" secondary disabled={busy} onPress={leaveChallenge} />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.form}>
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
    </View>
  );
}

function AccountWorkspaces({ userId, origin, navigation, onClose }: {
  userId: string; origin: string; navigation?: WorkspaceNavigation; onClose: () => void;
}) {
  const [connection] = useState(() => session.workspaceConnection());
  return <WorkspaceScreen connection={connection} userId={userId} origin={origin}
    storageFor={storageFor} navigation={navigation} onClose={onClose} />;
}

function Preview() {
  const theme = useContext(ThemeContext);
  const { colors, styles } = theme;
  const { width, height } = useWindowDimensions();
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const [editing, setEditing] = useState(false);
  const [browsing, setBrowsing] = useState(() => !!androidWorkspace);
  const { busy, origin, notice, phase, user } = state;
  const closeWorkspaces = useCallback(() => {
    androidWorkspace = undefined;
    setBrowsing(false);
  }, []);

  useEffect(() => {
    if (phase !== 'account') closeWorkspaces();
  }, [phase, closeWorkspaces]);

  useEffect(() => {
    if (androidWorkspace) void session.refresh(true);
    else void session.restore();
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

  const cancelEdit = useCallback(() => {
    Keyboard.dismiss();
    setEditing(false);
  }, []);

  useEffect(() => {
    if (!editing) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!busy) cancelEdit();
      return true;
    });
    return () => back.remove();
  }, [editing, busy, cancelEdit]);

  const showServiceForm = editing || phase === 'setup';
  const title = showServiceForm ? '连接服务'
    : phase === 'account' ? browsing ? '工作区' : '你的账号'
    : phase === 'login' ? '邮箱登录'
    : '检查会话';

  async function saveOrigin(value: string) {
    Keyboard.dismiss();
    if (await session.changeOrigin(value)) setEditing(false);
  }

  if (!showServiceForm && phase === 'account' && user && browsing) {
    return (
      <SafeAreaView testID="preview-root" style={styles.root}>
        <StatusBar barStyle={theme === previewTheme.dark ? 'light-content' : 'dark-content'} />
        {notice && notice !== 'address' && (
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.notice}>
            {messages[notice]}
          </Text>
        )}
        <AccountWorkspaces key={origin + ':' + user.id} origin={origin} userId={user.id}
          navigation={androidWorkspace?.navigation} onClose={closeWorkspaces} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView testID="preview-root" style={styles.root}>
      <StatusBar barStyle={theme === previewTheme.dark ? 'light-content' : 'dark-content'} />
      <ScrollView testID="preview-scroll" style={styles.scroll}
        contentContainerStyle={[styles.page, width < 360 && styles.narrowPage]}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" scrollsChildToFocus>
        <View testID="preview-content" style={[styles.content, height < 520 && styles.shortContent]}>
          <View style={styles.masthead}>
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.brandMark} />
            <Text style={styles.brandName}>Multica</Text>
            <Text style={styles.previewLabel}>项目测试预览</Text>
          </View>
          <View style={styles.heading}>
            <Text accessibilityRole="header" style={styles.title}>{title}</Text>
            {showServiceForm && <Text style={styles.body}>输入提供 Multica 移动 API 的 HTTPS 地址。</Text>}
          </View>
          {origin !== '' && !showServiceForm && !browsing && (
            <View style={styles.service}>
              <View style={styles.serviceText}>
                <Text style={styles.serviceLabel}>当前服务</Text>
                <Text selectable textBreakStrategy="simple" style={styles.origin}>{origin}</Text>
              </View>
              <Button title="更改" testID="edit-service" secondary disabled={busy}
                onPress={() => setEditing(true)} />
            </View>
          )}
          {notice && (showServiceForm || notice !== 'address') && (
            <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.notice}>
              {messages[notice]}
            </Text>
          )}
          {showServiceForm ? (
            <ServiceForm origin={origin} busy={busy} onSave={saveOrigin}
              onCancel={editing ? cancelEdit : undefined} />
          ) : phase === 'login' ? (
            <LoginForm key={origin} busy={busy} />
          ) : phase === 'account' && user ? (
            <View style={styles.form}>
              <View style={styles.account}>
                <Text style={styles.name}>{user.name || user.email}</Text>
                {user.name !== '' && <Text style={styles.body}>{user.email}</Text>}
              </View>
              <Button title="查看工作区" disabled={busy} onPress={() => {
                if (Platform.OS === 'android') androidWorkspace = { origin, userId: user.id, navigation: {} };
                setBrowsing(true);
              }} />
              {notice && notice !== 'sessionChange' && <Button title="重试检查" secondary disabled={busy}
                onPress={() => { void session.refresh(true); }} />}
              <Button title="退出登录" testID="logout" secondary disabled={busy}
                onPress={() => { void session.logout(); }} />
            </View>
          ) : (
            <View style={styles.form}>
              {busy ? (
                <ActivityIndicator color={colors.primary} accessibilityLabel="正在检查会话" />
              ) : (
                <Button title="重试检查" testID="retry-session" onPress={() => { void session.restore(); }} />
              )}
              {phase === 'recovery' && !busy && (
                <Button title="清除会话并重新登录" secondary onPress={() => { void session.logout(); }} />
              )}
              {phase === 'loading' && notice === 'storage' && !busy && (
                <Button title="重新设置服务地址" secondary onPress={() => setEditing(true)} />
              )}
            </View>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

export default function App() {
  const theme = useColorScheme() === 'dark' ? previewTheme.dark : previewTheme.light;
  return (
    <SafeAreaProvider>
      <ThemeContext.Provider value={theme}><Preview /></ThemeContext.Provider>
    </SafeAreaProvider>
  );
}
