import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Linking, PermissionsAndroid, Platform, View } from 'react-native';
import config from '../app.json';
import { Button, Text, ThemeContext } from './controls';
import { dispatchKey } from './dispatch';
import type { WorkspaceConnection, WorkspaceScope } from './workspaces';
import { getWorkspaceNoticeNative } from './workspaceNoticeNative';

export function useWorkspaceNotifications(connection: WorkspaceConnection, origin: string, workspace: WorkspaceScope | undefined,
  userId: string, onOpenInbox?: () => void) {
  const native = useMemo(getWorkspaceNoticeNative, []);
  const workspaceId = workspace?.id, slug = workspace?.slug;
  const key = workspaceId && slug && dispatchKey(origin, userId, workspaceId, slug);
  const onOpen = useRef(onOpenInbox);
  onOpen.current = onOpenInbox;
  const alive = useRef<string | undefined>(undefined);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [settings, setSettings] = useState(false);

  const bind = useCallback((choice: boolean) => {
    if (!key || !workspaceId || !slug || !native || alive.current !== key) return false;
    let bound = false;
    connection.authenticateSocket(frame => { bound = native.bind(key, origin, workspaceId, slug, userId, frame, config.expo.version, choice); });
    return bound;
  }, [native, connection, origin, key, workspaceId, slug, userId]);

  useEffect(() => {
    if (!native || !key) { setEnabled(false); setNotice(''); return; }
    alive.current = key; setBusy(false); setNotice(''); setSettings(false);
    function open() { if (onOpen.current && native?.consumeOpen(key!)) onOpen.current(); }
    function activate() {
      if (alive.current !== key) return;
      try {
        const chosen = native!.enabled(key!);
        setEnabled(chosen);
        if (chosen && !bind(false)) { setSettings(true); setNotice('系统通知权限已关闭。'); }
        else { setSettings(false); setNotice(''); }
        open();
      } catch { setNotice('后台连接暂时无法启动。请返回应用后重试。'); }
    }
    if (AppState.currentState === 'active') activate();
    const state = AppState.addEventListener('change', value => { if (value === 'active') activate(); });
    const inbox = native.addListener('onInboxOpen', open);
    return () => { alive.current = undefined; state.remove(); inbox.remove(); native.release(key); };
  }, [native, key, bind]);

  async function toggle() {
    if (!native || !key || alive.current !== key || busy) return;
    setBusy(true); setNotice(''); setSettings(false);
    try {
      if (native.enabled(key)) { native.disable(key); setEnabled(false); return; }
      if (Number(Platform.Version) >= 33) {
        const answer = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
        if (alive.current !== key) return;
        if (answer !== PermissionsAndroid.RESULTS.GRANTED) {
          setNotice('需允许 Android 通知权限才能接收后台提醒。');
          setSettings(true); return;
        }
      }
      const started = bind(true);
      setEnabled(native.enabled(key));
      if (!started) { setNotice('请在系统设置中允许 Multica 发送通知。'); setSettings(true); }
    } catch { if (alive.current === key) setNotice('暂时无法启动后台连接，请重试。'); }
    finally { if (alive.current === key) setBusy(false); }
  }
  return { available: !!native && !!key, enabled, busy, notice, settings, toggle };
}

export function WorkspaceNotificationSetting({ state }: { state: ReturnType<typeof useWorkspaceNotifications> }) {
  const { styles } = useContext(ThemeContext);
  if (!state.available) return null;
  return <View style={styles.field}>
    <Button secondary title={state.enabled ? '关闭后台通知' : '开启后台通知'} disabled={state.busy} onPress={() => void state.toggle()} />
    <Text style={styles.rowCaption}>接收此工作区的收件箱提醒。Android 会显示连接通知，锁屏提醒隐藏正文。系统停止应用后，重新打开此工作区可恢复接收。</Text>
    {!!state.notice && <Text accessibilityLiveRegion="polite" style={styles.body}>{state.notice}</Text>}
    {state.settings && <Button secondary title="打开系统通知设置" onPress={() => void Linking.openSettings().catch(() => {})} />}
  </View>;
}
