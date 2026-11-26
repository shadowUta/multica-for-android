import { createContext, useContext } from 'react';
import { Pressable, Text } from 'react-native';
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
