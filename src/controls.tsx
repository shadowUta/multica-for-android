import { createContext, useContext } from 'react';
import { Pressable, Text, View } from 'react-native';
import { previewTheme } from './theme';

export const ThemeContext = createContext(previewTheme.light);

export function Button({ title, onPress, disabled, secondary, testID }: {
  title: string; onPress: () => void; disabled?: boolean; secondary?: boolean; testID?: string;
}) {
  const { styles } = useContext(ThemeContext);
  return (
    <Pressable
      accessibilityRole="button"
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

export function ReadStatus({ error, loading, updated, onRefresh, compact }: {
  error?: string; loading: boolean; updated: number; onRefresh: () => void; compact?: boolean;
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
      <View style={compact ? styles.syncRow : styles.field}>
        {updated > 0 && <Text style={styles.body}>上次同步 {new Date(updated).toLocaleTimeString()}</Text>}
        <Button title={loading ? '正在刷新…' : '刷新'} secondary disabled={loading} onPress={onRefresh} />
      </View>
    </View>
  );
}
