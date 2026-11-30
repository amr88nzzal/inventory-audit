import type { ReactNode } from 'react';
import {
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { TextInputProps } from 'react-native';
import { colors, toneColor } from './theme';
import type { Tone } from './scan-result';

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

// هيكل شاشة موحّد: خلفية وهوامش وتمرير وعنوان اختياري. A shared screen shell: background, padding, scrolling and an optional title.
export const Screen = ({
  title,
  subtitle,
  children,
}: {
  title?: string;
  subtitle?: string;
  children: ReactNode;
}) => (
  <SafeAreaView style={ui.screen}>
    {title ? <Text style={ui.title}>{title}</Text> : null}
    {subtitle ? <Text style={ui.subtitle}>{subtitle}</Text> : null}
    <ScrollView contentContainerStyle={ui.body} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  </SafeAreaView>
);

export const Card = ({ children }: { children: ReactNode }) => (
  <View style={ui.card}>{children}</View>
);

// حقل بتسمية ظاهرة (ليست placeholder فقط) وتسمية وصول. A field with a visible label (not placeholder only) and an accessibility label.
export const Field = ({ label, ...props }: { label: string } & TextInputProps) => (
  <View style={ui.field}>
    <Text style={ui.fieldLabel}>{label}</Text>
    <TextInput style={ui.input} accessibilityLabel={label} {...props} />
  </View>
);

// رسالة حالة ملوّنة (خطأ أحمر، تحذير برتقالي، نجاح أخضر). A coloured status message.
export const Notice = ({ tone = 'idle', text }: { tone?: Tone; text: string }) =>
  text ? (
    <Text style={[ui.notice, { color: toneColor[tone] }]} accessibilityLiveRegion="polite">
      {text}
    </Text>
  ) : null;

const ui = StyleSheet.create({
  screen: { flex: 1, padding: 12, gap: 8, backgroundColor: colors.page },
  title: { fontSize: 22, fontWeight: '800', color: colors.text },
  subtitle: { fontSize: 14, color: colors.muted },
  body: { gap: 10, paddingBottom: 24 },
  card: { backgroundColor: colors.surface, borderRadius: 12, padding: 12, gap: 8 },
  field: { gap: 4 },
  fieldLabel: { fontSize: 14, fontWeight: '600', color: colors.text },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    backgroundColor: colors.surface,
    paddingHorizontal: 12,
    fontSize: 16,
    color: colors.text,
  },
  notice: { fontSize: 15, fontWeight: '600' },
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
