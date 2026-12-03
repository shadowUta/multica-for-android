import { useContext, useState } from 'react';
import { Keyboard, ScrollView, useWindowDimensions, View } from 'react-native';
import ArrowRight from 'lucide-react-native/icons/arrow-right';
import LogOut from 'lucide-react-native/icons/log-out';
import KeyRound from 'lucide-react-native/icons/key-round';
import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import UserRound from 'lucide-react-native/icons/user-round';
import Mail from 'lucide-react-native/icons/mail';
import type { User } from './auth';
import { Button, Text, ThemeContext, UiIcon } from './controls';
import { ServiceCard, ServiceForm, SessionNotice } from './ServiceControls';
import type { PreviewSession, SessionStorage } from './session';
import { WorkspaceScreen, type WorkspaceNavigation } from './WorkspaceScreen';
import { PersonalTokenSettings } from './PersonalTokenSettings';
import { AccountProfileSettings } from './AccountProfileSettings';
import { AppearanceSettings } from './AppearanceSettings';
import { ReadingPreferences } from './ReadingPreferences';
import { KeyboardPreferences } from './KeyboardPreferences';
import {ThemeLibrary} from './ThemeLibrary';
import { IssueEditingPreferences } from './IssueEditingPreferences';

export function AccountSettings({ user, state, session, storageFor, navigation }: {
  user: User; state: ReturnType<PreviewSession['snapshot']>; session: PreviewSession;
  storageFor: (key: string) => SessionStorage; navigation: WorkspaceNavigation;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const { width, height } = useWindowDimensions();
  const { origin, busy, notice } = state;
  const [connection] = useState(() => session.workspaceConnection());
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tokens, setTokens] = useState(false);
  const [profile, setProfile] = useState(false);

  function cancelEdit() {
    Keyboard.dismiss();
    setEditing(false);
  }

  async function saveOrigin(value: string) {
    Keyboard.dismiss();
    setSaving(true);
    try {
      if (await session.changeOrigin(value)) setEditing(false);
    } finally {
      setSaving(false);
    }
  }

  const account = {
    notice: notice && notice !== 'address' ? <SessionNotice notice={notice} /> : undefined,
    onLeave: () => { cancelEdit(); setTokens(false); setProfile(false); },
    onBack: () => {
      if (profile) {setProfile(false);return true;}
      if (tokens) { setTokens(false); return true; }
      if (!editing) return false;
      if (!busy) cancelEdit();
      return true;
    },
    content: (openWorkspace: () => void, openInvitations: () => void) => (
      <ScrollView style={styles.workspaceFrame} contentContainerStyle={[styles.page, width < 360 && styles.narrowPage]}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" scrollsChildToFocus>
        <View style={[styles.content, height < 520 && styles.shortContent]}>
          {profile ? <>
            <Button icon={ArrowLeft} secondary title="返回账号设置" onPress={() => setProfile(false)} />
            <AccountProfileSettings connection={connection} userId={user.id} refreshAccount={()=>session.refresh(true)} />
            <AppearanceSettings />
            <ThemeLibrary connection={connection}/>
            <ReadingPreferences />
            <KeyboardPreferences />
            <IssueEditingPreferences />
          </> : tokens ? <>
            <Button icon={ArrowLeft} secondary title="返回账号设置" onPress={() => setTokens(false)} />
            <PersonalTokenSettings key={origin + '/' + user.id} connection={connection} userId={user.id} />
          </> : editing ? (
            <>
              <View style={styles.heading}>
                <Text accessibilityRole="header" style={styles.detailTitle}>更改服务地址</Text>
                <Text style={styles.body}>连接到其他服务后，需要重新登录。</Text>
              </View>
              <ServiceForm origin={origin} busy={busy || saving} editable={!saving}
                onCancel={cancelEdit} onSave={saveOrigin} />
            </>
          ) : (
            <>
              <View style={styles.account}>
                <UiIcon icon={UserRound} color={colors.muted} />
                <View style={styles.accountDetails}>
                  <Text accessibilityRole="header" style={styles.name}>{user.name || user.email}</Text>
                  {!!user.name && user.email !== user.name && <Text style={styles.body}>{user.email}</Text>}
                </View>
              </View>
              <ServiceCard origin={origin} busy={busy} onEdit={() => setEditing(true)} />
              <View style={styles.form}>
                <Button title="查看工作区" icon={ArrowRight} disabled={busy} onPress={openWorkspace} />
                <Button title="收到的工作区邀请" secondary icon={Mail} disabled={busy} onPress={openInvitations} />
                <Button title="个人资料与外观" secondary icon={UserRound} disabled={busy} onPress={()=>setProfile(true)} />
                <Button title="个人 API Token" secondary icon={KeyRound} disabled={busy} onPress={() => setTokens(true)} />
                {notice && notice !== 'address' && notice !== 'sessionChange' &&
                  <Button title="重试检查" secondary disabled={busy} onPress={() => { void session.refresh(true); }} />}
              </View>
              <View style={[styles.accountActions, styles.actions]}>
                <Button danger title="退出登录" icon={LogOut} testID="logout" secondary disabled={busy}
                  onPress={() => { void session.logout(); }} />
              </View>
            </>
          )}
          {editing && <SessionNotice notice={notice === 'address' ? notice : undefined} />}
        </View>
      </ScrollView>
    ),
  };

  return (
    <WorkspaceScreen connection={connection} userId={user.id} userEmail={user.email} origin={origin} storageFor={storageFor}
      navigation={navigation} account={account} />
  );
}
