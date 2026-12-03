import { useContext, useLayoutEffect } from 'react';
import { AppState, TextInput, View } from 'react-native';
import { Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { useWorkspaceWrite } from './WorkspaceWrite';
import type {AdminScope} from './administrationApi';

export type OperationPanelProps = {scope: AdminScope; id: string; invalidation: number; onBusy?: (busy: boolean) => void; onChanged: () => void};
export function useProjectAction(id: string, onBusy?: (value:boolean) => void) {
  const action = useWorkspaceWrite(id);
  useLayoutEffect(() => {
    onBusy?.(action.busy);
    return () => onBusy?.(false);
  },[action.busy,onBusy]);
  return {...action, run: (task: (current: () => boolean) => Promise<string>, refresh?: () => Promise<unknown>) =>
    action.run(live => task(() => live() && AppState.currentState === 'active'),refresh)};
}
export function ProjectInput({label,value,set,placeholder,number}: {
  label:string;value:string;set:(v:string)=>void;placeholder?:string;number?:boolean;
}) {
  const {styles,colors} = useContext(ThemeContext);
  const input = useWorkspaceTextStyle(styles.input);
  return <View style={styles.form}><Text style={styles.label}>{label}</Text>
    <TextInput {...input} accessibilityLabel={label} autoCapitalize="none" autoCorrect={false} value={value}
      onChangeText={set} keyboardType={number ? 'numeric' : 'default'} placeholder={placeholder} placeholderTextColor={colors.muted}/></View>;
}
