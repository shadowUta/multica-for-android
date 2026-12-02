import { Children, useContext, type ReactNode } from 'react';
import { View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { ActionPressable, Text, ThemeContext, UiIcon } from './controls';

export function TileGrid({ children }: { children: ReactNode }) {
  const { styles } = useContext(ThemeContext);
  const items = Children.toArray(children);
  const rows = [];
  for (let index = 0; index < items.length; index += 2) {
    rows.push(<View key={index} style={styles.tileRow}>
      <View style={styles.tileCell}>{items[index]}</View>
      <View style={styles.tileCell}>{items[index + 1]}</View>
    </View>);
  }
  return <View style={styles.directoryCards}>{rows}</View>;
}

export function ActionTile({ icon, title, caption, label, onPress, disabled }: {
  icon: LucideIcon; title: string; caption?: string; label?: string; onPress: () => void; disabled?: boolean;
}) {
  const { styles, colors } = useContext(ThemeContext);
  return <ActionPressable accessibilityRole="button" accessibilityLabel={label ?? [title, caption].filter(Boolean).join('，')}
    accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.actionTile, pressed && styles.navigationPressed, disabled && styles.disabled]}>
    <UiIcon icon={icon} color={colors.focus} size={22} />
    <Text style={styles.rowTitle}>{title}</Text>
    {!!caption && <Text style={styles.rowCaption}>{caption}</Text>}
  </ActionPressable>;
}
