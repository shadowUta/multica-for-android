import { createContext, useContext, type Ref } from 'react';
import { Pressable, StyleSheet, Text as NativeText, type TextProps, View } from 'react-native';
import { previewTheme } from './theme';

export const ThemeContext = createContext(previewTheme.light);
export const WorkspaceFontSizeContext = createContext<((sp: number) => number | null) | undefined>(undefined);

export function useWorkspaceTextStyle(style: TextProps['style'], allowFontScaling?: boolean) {
  const resolveFontSize = useContext(WorkspaceFontSizeContext);
  if (allowFontScaling === false || !resolveFontSize) return { style, allowFontScaling };

  // Update Fabric's text props using Android's SP conversion. This invalidates
  // stale measurements on a font-only configuration change without remounting.
  const base = StyleSheet.flatten(style);
  const fontSize = resolveFontSize(base?.fontSize ?? 14);
  if (fontSize === null) return { style, allowFontScaling };
  const lineHeight = base?.lineHeight == null ? undefined : resolveFontSize(base.lineHeight) ?? undefined;
  return { style: [style, { fontSize, lineHeight }], allowFontScaling: false };
}

export function Text({ style, allowFontScaling, ref, ...props }: TextProps & { ref?: Ref<NativeText> }) {
  return <NativeText ref={ref} {...props} {...useWorkspaceTextStyle(style, allowFontScaling)} />;
}

export function Button({ title, onPress, disabled, secondary, testID, accessibilityLabel }: {
  title: string; onPress: () => void; disabled?: boolean; secondary?: boolean; testID?: string; accessibilityLabel?: string;
}) {
  const { styles } = useContext(ThemeContext);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.button, secondary && styles.buttonSecondary,
        pressed && styles.pressed, disabled && styles.disabled,
      ]}
    >
      <Text style={[styles.buttonText, secondary && styles.buttonTextSecondary]}>{title}</Text>
    </Pressable>
  );
}

export function ReadStatus({ error, loading, updated, onRefresh, label }: {
  error?: string; loading: boolean; updated: number; onRefresh: () => void;
  label?: string;
}) {
  const { styles } = useContext(ThemeContext);
  const accessLost = error === 'forbidden' || error === 'missing';
  return (
    <View style={styles.field}>
      {error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.notice}>
        {accessLost ? '当前账号无权访问，或资源已移除。' :
          error === 'network' ? '手机无法连接服务。' : '无法读取数据，请检查服务或稍后重试。'}
        {updated ? ' 下方为上次获取的数据。' : ''}
      </Text>}
      <View style={styles.syncRow}>
        {updated > 0 && <Text style={styles.body}>上次同步 {new Date(updated).toLocaleTimeString()}</Text>}
        <Button title={loading ? `正在刷新${label ?? ''}…` : `刷新${label ?? ''}`}
          secondary disabled={loading} onPress={onRefresh} />
      </View>
    </View>
  );
}
