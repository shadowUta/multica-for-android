import { fetch as expoFetch } from 'expo/fetch';
import { getItemAsync, setItemAsync } from 'expo-secure-store';
import { useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { AppState, Platform, StatusBar } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { AccountSettings } from './AccountSettings';
import { AppearanceProvider } from './AppearanceSettings';
import { ReadingPreferencesProvider } from './ReadingPreferences';
import { KeyboardPreferencesProvider } from './KeyboardPreferences';
import { CommentPreferencesProvider } from './IssueEditingPreferences';
import { makeApi } from './auth';
import { attachmentFileTransport } from './attachmentFileTransport';
import { attachmentUploadTransport } from './attachmentSelection';
import { LoginScreen } from './LoginScreen';
import { PreviewSession, type SessionStorage } from './session';
import {ThemeLibraryProvider} from './ThemeLibrary';
import {isDarkBackground} from './installedThemes';
import { ThemeContext } from './controls';
import type { WorkspaceNavigation } from './WorkspaceScreen';
import config from '../app.json';

const storageKey = 'multica.preview.session.v1';
const storageFor = (key: string): SessionStorage => ({
  read: () => getItemAsync(key),
  write: (value) => setItemAsync(key, value),
});
const session = new PreviewSession(makeApi(expoFetch, config.expo.version, attachmentFileTransport, attachmentUploadTransport), storageFor(storageKey));
const typographyStorage=storageFor('multica.appearance.typography');
const paletteStorage=storageFor('multica.appearance.palette-library');
const shortcutStorage=storageFor('multica.input.shortcuts');
const commentStorage=storageFor('multica.issue.comment-preferences');
// The Android Activity may recreate its React surface during the same authenticated session.
let androidWorkspace: { origin: string; userId: string; navigation: WorkspaceNavigation } | undefined;
session.subscribe(() => {
  if (!androidWorkspace) return;
  const { phase, origin, user } = session.snapshot();
  if (phase !== 'account' || origin !== androidWorkspace.origin || user?.id !== androidWorkspace.userId) {
    androidWorkspace = undefined;
  }
});

function Preview() {
  const theme = useContext(ThemeContext);
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const [resumingAndroid] = useState(() => !!androidWorkspace);
  useEffect(() => {
    if (resumingAndroid) void session.refresh(true);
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
  }, [resumingAndroid]);

  return (
    <SafeAreaView testID="preview-root" style={theme.styles.root}>
      <StatusBar barStyle={isDarkBackground(theme.colors.background) ? 'light-content' : 'dark-content'} />
      {state.phase === 'account' && state.user ?
        <Authenticated key={state.origin + ':' + state.user.id} user={state.user} state={state} /> :
        <LoginScreen session={session} state={state} />}
    </SafeAreaView>
  );
}

function Authenticated({ user, state }: {
  user: NonNullable<ReturnType<PreviewSession['snapshot']>['user']>;
  state: ReturnType<PreviewSession['snapshot']>;
}) {
  const { origin } = state;
  const [navigation] = useState(() => androidWorkspace?.origin === origin && androidWorkspace.userId === user.id
    ? androidWorkspace.navigation : {});
  useLayoutEffect(() => {
    if (Platform.OS === 'android') androidWorkspace = { origin, userId: user.id, navigation };
  }, [navigation, origin, user.id]);

  return <AccountSettings user={user} state={state} session={session} storageFor={storageFor} navigation={navigation} />;
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppearanceProvider><ThemeLibraryProvider storage={paletteStorage}><ReadingPreferencesProvider storage={typographyStorage}>
        <KeyboardPreferencesProvider storage={shortcutStorage}><CommentPreferencesProvider storage={commentStorage}><Preview /></CommentPreferencesProvider></KeyboardPreferencesProvider>
      </ReadingPreferencesProvider></ThemeLibraryProvider></AppearanceProvider>
    </SafeAreaProvider>
  );
}
