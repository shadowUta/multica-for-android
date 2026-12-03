import { createContext, useContext, useState, type ReactNode, type Ref } from 'react';
import { Pressable, type PressableProps, StyleSheet, Text as NativeText, type TextProps, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import RefreshCw from 'lucide-react-native/icons/refresh-cw';
import { previewTheme } from './theme';

export const ThemeContext = createContext(previewTheme.light);
export const WorkspaceFontSizeContext = createContext<((sp: number) => number | null) | undefined>(undefined);
export const TypographyContext = createContext<{scale:number;family?:string}>({scale:1});

export function useWorkspaceTextStyle(style: TextProps['style'], allowFontScaling?: boolean) {
  const resolveFontSize = useContext(WorkspaceFontSizeContext);
  const typography=useContext(TypographyContext);
  if (allowFontScaling === false || (!resolveFontSize && typography.scale===1 && !typography.family)) return { style, allowFontScaling };

  // Update Fabric's text props using Android's SP conversion. This invalidates
  // stale measurements on a font-only configuration change without remounting.
  const base = StyleSheet.flatten(style);
  const sp=(base?.fontSize ?? 14)*typography.scale;
  const nativeSize=resolveFontSize?.(sp);
  const height=base?.lineHeight==null?undefined:base.lineHeight*typography.scale;
  const lineHeight=height==null?undefined:(nativeSize!=null?resolveFontSize?.(height)??height:height);
  return {style:[style,{fontSize:nativeSize??sp,lineHeight,...(!base?.fontFamily && typography.family?{fontFamily:typography.family}:{})}],
    allowFontScaling:nativeSize==null?allowFontScaling:false};
}

export function Text({ style, allowFontScaling, ref, ...props }: TextProps & { ref?: Ref<NativeText> }) {
  return <NativeText ref={ref} {...props} {...useWorkspaceTextStyle(style, allowFontScaling)} />;
}

export function UiIcon({ icon: Icon, color, size = 20 }: { icon: LucideIcon; color: string; size?: number }) {
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Icon accessible={false} color={color} size={size} strokeWidth={1.8} />
    </View>
  );
}

export function ActionPressable({ style, onFocus, onBlur, ...props }: PressableProps & { ref?: Ref<View> }) {
  const { styles } = useContext(ThemeContext);
  const [focused, setFocused] = useState(false);
  return <Pressable {...props}
    onFocus={(event) => { setFocused(true); onFocus?.(event); }}
    onBlur={(event) => { setFocused(false); onBlur?.(event); }}
    style={(state) => [typeof style === 'function' ? style(state) : style, focused && styles.focusedControl]} />;
}

export function IconButton({ icon, label, onPress, expanded, disabled, testID, ref }: {
  icon: LucideIcon; label: string; onPress: () => void; expanded?: boolean; disabled?: boolean;
  testID?: string; ref?: Ref<View>;
}) {
  const { colors, styles } = useContext(ThemeContext);
  return (
    <ActionPressable ref={ref} testID={testID} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ expanded, disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.iconButton, pressed && styles.navigationPressed, disabled && styles.disabled]}>
      <UiIcon icon={icon} color={colors.text} />
    </ActionPressable>
  );
}

export function Button({ title, onPress, disabled, secondary, danger, testID, accessibilityLabel, icon, expanded, ref }: {
  title: string; onPress: () => void; disabled?: boolean; secondary?: boolean; danger?: boolean; testID?: string;
  accessibilityLabel?: string; icon?: LucideIcon; expanded?: boolean; ref?: Ref<View>;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? (icon ? title : undefined)}
      accessibilityState={{ disabled: !!disabled, expanded }}
      disabled={disabled}
      onPress={onPress}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      testID={testID}
      style={({ pressed }) => [
        styles.button, secondary && styles.buttonSecondary, danger && styles.dangerButton, icon && styles.buttonWithIcon,
        pressed && styles.pressed, focused && styles.focusedControl, disabled && styles.disabled,
      ]}
    >
      {icon && <UiIcon icon={icon} size={17} color={danger ? colors.errorText : secondary ? colors.text : colors.onPrimary} />}
      <Text style={[styles.buttonText, secondary && styles.buttonTextSecondary, danger && styles.dangerButtonText]}>{title}</Text>
    </Pressable>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  const { styles } = useContext(ThemeContext);
  return <Text accessibilityLiveRegion="polite" style={[styles.body, styles.emptyState]}>{children}</Text>;
}

export function ReadStatus({ error, loading, updated, onRefresh, label, summary, heading }: {
  error?: string; loading: boolean; updated: number; onRefresh: () => void;
  label?: string; summary?: string; heading?: string;
}) {
  const { styles } = useContext(ThemeContext);
  const accessLost = error === 'forbidden' || error === 'missing';
  return (
    <View style={styles.readStatus}>
      {error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.notice}>
        {accessLost ? '当前账号无权访问，或资源已移除。' :
          error === 'network' ? '手机无法连接服务。' : '无法读取数据，请检查服务或稍后重试。'}
        {updated ? ' 下方为上次获取的数据。' : ''}
      </Text>}
      <View style={styles.syncRow}>
        <View style={styles.syncSummary}>
          {heading && <Text accessibilityRole="header" style={styles.name}>{heading}</Text>}
          {summary && <Text accessibilityLiveRegion="polite" style={styles.label}>{summary}</Text>}
          {loading && !updated && !error && <Text accessibilityLiveRegion="polite" style={styles.rowCaption}>
            正在读取{label ?? '数据'}…
          </Text>}
          {updated > 0 && <Text style={styles.rowCaption}>上次同步 {new Date(updated).toLocaleTimeString()}</Text>}
        </View>
        <IconButton icon={RefreshCw} label={loading ? `正在刷新${label ?? ''}…` : `刷新${label ?? ''}`}
          disabled={loading} onPress={onRefresh} />
      </View>
    </View>
  );
}
