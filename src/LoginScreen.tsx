import { useCallback, useContext, useEffect, useState } from 'react';
import { ActivityIndicator, BackHandler, Keyboard, ScrollView, useWindowDimensions, View } from 'react-native';
import ArrowRight from 'lucide-react-native/icons/arrow-right';
import Mail from 'lucide-react-native/icons/mail';
import type { AuthError } from './auth';
import { Button, Text, ThemeContext } from './controls';
import { Field, ServiceCard, ServiceForm, SessionNotice } from './ServiceControls';
import {BrowserSignIn} from './BrowserSignIn';
import type { PreviewSession } from './session';

function LoginForm({ session, busy, origin, notice, onEdit }: {
  session: PreviewSession; busy: boolean; origin: string; notice?: AuthError['kind']; onEdit: () => void;
}) {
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
  }, [session]);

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
      <>
        <Text accessibilityRole="header" style={styles.title}>输入验证码</Text>
        <SessionNotice notice={notice} />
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
          <Button icon={ArrowRight} title="验证并登录" testID="verify-code" onPress={verify} disabled={busy || code.length !== 6} />
          <View style={styles.actions}>
            <Button title="重新发送" secondary onPress={() => void send()} disabled={busy} />
            <Button title="修改邮箱" secondary disabled={busy} onPress={leaveChallenge} />
          </View>
        </View>
      </>
    );
  }

  return (
    <>
      <Text accessibilityRole="header" style={styles.title}>登录 Multica</Text>
      <ServiceCard origin={origin} busy={busy} onEdit={onEdit} />
      <SessionNotice notice={notice} />
      <BrowserSignIn session={session} busy={busy}/>
      <Text accessibilityRole="header" style={styles.label}>邮箱登录</Text>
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
        <Button icon={Mail} title="发送验证码" testID="send-code" onPress={() => void send()} disabled={busy || !emailReady} />
        <View style={styles.actions}>
          <Button title="输入已收到的验证码" secondary disabled={busy || !emailReady}
            onPress={() => {
              Keyboard.dismiss();
              setChallenge({ email: canonicalEmail, sent: false });
            }} />
        </View>
      </View>
    </>
  );
}

export function LoginScreen({ session, state }: {
  session: PreviewSession; state: ReturnType<PreviewSession['snapshot']>;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const { width, height } = useWindowDimensions();
  const { busy, origin, notice, phase } = state;
  const [editing, setEditing] = useState(false);
  const cancelEdit = useCallback(() => {
    Keyboard.dismiss();
    session.clearLoginNotice();
    setEditing(false);
  }, [session]);

  useEffect(() => {
    if (!editing) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!busy) cancelEdit();
      return true;
    });
    return () => back.remove();
  }, [editing, busy, cancelEdit]);

  const showServiceForm = editing || phase === 'setup';
  return (
    <ScrollView testID="preview-scroll" style={styles.scroll}
      contentContainerStyle={[styles.page, width < 360 && styles.narrowPage]}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" scrollsChildToFocus>
      <View testID="preview-content" style={[styles.content, height < 520 && styles.shortContent]}>
        <View style={styles.masthead}>
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.brandMark} />
          <Text style={styles.brandName}>Multica</Text>
        </View>
        {showServiceForm ? (
          <>
            <View style={styles.heading}>
              <Text accessibilityRole="header" style={styles.title}>连接服务</Text>
              <Text style={styles.body}>输入提供 Multica 移动 API 的 HTTPS 地址。</Text>
            </View>
            <SessionNotice notice={notice} />
            <ServiceForm origin={origin} busy={busy} onCancel={editing ? cancelEdit : undefined}
              onSave={async (value) => {
                Keyboard.dismiss();
                if (await session.changeOrigin(value)) setEditing(false);
              }} />
          </>
        ) : phase === 'login' ? (
          <LoginForm key={origin} session={session} busy={busy} origin={origin}
            notice={notice === 'address' ? undefined : notice} onEdit={() => setEditing(true)} />
        ) : (
          <>
            <Text accessibilityRole="header" style={styles.title}>检查会话</Text>
            <SessionNotice notice={notice} />
            <View style={styles.form}>
              {busy ? <ActivityIndicator color={colors.primary} accessibilityLabel="正在检查会话" /> :
                <Button title="重试检查" testID="retry-session" onPress={() => { void session.restore(); }} />}
              {phase === 'recovery' && !busy &&
                <Button title="清除会话并重新登录" secondary onPress={() => { void session.logout(); }} />}
              {phase === 'loading' && notice === 'storage' && !busy &&
                <Button title="重新设置服务地址" secondary onPress={() => setEditing(true)} />}
            </View>
          </>
        )}
      </View>
    </ScrollView>
  );
}
