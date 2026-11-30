import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { colors } from './theme';

// أزرار بحجم لمس مريح (≥ 48) تصلح لليد الواحدة، مع تسمية وصول. Comfortable touch targets (≥ 48) for one-handed use, with an accessibility label.
export const Btn = ({
  title,
  onPress,
  variant = 'secondary',
  disabled,
  flex,
}: {
  title: ReactNode;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  disabled?: boolean;
  flex?: boolean;
}) => (
  <Pressable
    accessibilityRole="button"
    accessibilityLabel={typeof title === 'string' ? title : undefined}
    disabled={disabled}
    onPress={onPress}
    style={({ pressed }) => [
      ui.btn,
      ui[variant],
      flex ? ui.flex : null,
      pressed ? ui.pressed : null,
      disabled ? ui.disabled : null,
    ]}
  >
    <Text style={[ui.label, variant === 'primary' || variant === 'danger' ? ui.onDark : null]}>
      {title}
    </Text>
  </Pressable>
);

const ui = StyleSheet.create({
  btn: {
    minHeight: 48,
    borderRadius: 12,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  flex: { flex: 1 },
  primary: { backgroundColor: colors.primary },
  secondary: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  danger: { backgroundColor: '#c92a2a' },
  ghost: { backgroundColor: 'transparent' },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.45 },
  label: { fontSize: 16, fontWeight: '600', color: colors.text },
  onDark: { color: '#ffffff' },
});
