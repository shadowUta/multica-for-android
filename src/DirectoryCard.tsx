import { useContext } from 'react';
import { View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import { ActionPressable, Text, ThemeContext, UiIcon } from './controls';

export function DirectoryCard({ icon, title, caption, description, label, disabled, onPress }: {
  icon: LucideIcon; title: string; caption: string; description?: string; label?: string;
  disabled?: boolean; onPress: () => void;
}) {
  const { styles, colors } = useContext(ThemeContext);
  return (
    <ActionPressable accessibilityRole="button" accessibilityLabel={label ?? [title, caption].join('，')}
      accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.directoryCard, pressed && styles.navigationPressed, disabled && styles.disabled]}>
      <View style={styles.directoryIcon}><UiIcon icon={icon} color={colors.focus} /></View>
      <View style={styles.directoryText}>
        <Text style={styles.rowTitle}>{title}</Text>
        {!!description && <Text style={styles.directoryDescription} numberOfLines={2}>{description}</Text>}
        <Text style={styles.rowCaption}>{caption}</Text>
      </View>
      <UiIcon icon={ChevronRight} color={colors.muted} size={16} />
    </ActionPressable>
  );
}
