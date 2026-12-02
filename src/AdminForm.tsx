import { useContext, useState, type Ref } from 'react';
import Check from 'lucide-react-native/icons/check';
import X from 'lucide-react-native/icons/x';
import { TextInput, View } from 'react-native';
import { AuthError } from './auth';
import { Button, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { memberRole, members, type AdminScope, type Role } from './administrationApi';
import { useWorkspaceWrite } from './WorkspaceWrite';
import type { SessionStorage } from './session';

export type PanelHandle = { back: () => boolean };
export type PanelProps = AdminScope & { origin: string; storageFor: (key: string) => SessionStorage; invalidation: number; role: Role; panelRef?: Ref<PanelHandle> };

export function Field({ label, value, set, multiline, secret, editable = true }: {
  label: string; value: string; set: (v: string) => void; multiline?: boolean; secret?: boolean; editable?: boolean;
}) {
  const { styles } = useContext(ThemeContext);
  const input = useWorkspaceTextStyle([styles.input, multiline && styles.descriptionInput]);
  return <View style={styles.field}><Text style={styles.label}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={set} {...input} editable={editable} multiline={multiline}
      secureTextEntry={secret} autoCapitalize="none" autoCorrect={false} /></View>;
}

export function ConfirmAction({ title, prompt, disabled, run }: { title: string; prompt: string; disabled: boolean; run: () => void }) {
  const { styles } = useContext(ThemeContext);
  const [review, setReview] = useState(false);
  if (!review) return <Button title={title} danger disabled={disabled} onPress={() => setReview(true)} />;
  return <View style={styles.field}><Text style={styles.body}>{prompt}</Text>
    <View style={styles.actions}><Button title={'确认' + title} icon={Check} danger disabled={disabled} onPress={() => { setReview(false); run(); }} />
      <Button title="取消" icon={X} secondary disabled={disabled} onPress={() => setReview(false)} /></View></View>;
}

export function useAdminAction(s: PanelProps, page: string) {
  const result = useWorkspaceWrite(JSON.stringify([s.workspace.id, s.userId, page]));
  const run = (operation: (current: () => boolean, role: Role) => Promise<string>, refresh?: () => Promise<unknown>) =>
    result.run(async current => {
      const role = memberRole(await members(s), s.userId);
      if (!current() || role === 'guest') throw new AuthError('forbidden');
      return operation(current, role);
    }, refresh);
  return { ...result, run };
}
