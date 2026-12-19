import { createTheme } from '@mantine/core';
import type { MantineColorsTuple } from '@mantine/core';

// نظام التصميم: زمردي عميق أساسي وذهبي لمسة؛ الدرجة 6 بتباين ≥ 5:1 مع الأبيض، وteal اسم مستعار لنفس التدرج حتى لا تنكسر الشاشات القديمة.
// Design system: deep emerald primary with a gold accent; shade 6 keeps ≥ 5:1 on white, and teal aliases the same scale so older screens keep working.
const brand: MantineColorsTuple = [
  '#e6f7f0',
  '#c8efe0',
  '#97e0c4',
  '#5fcfa5',
  '#2dbb88',
  '#0e9f6e',
  '#067a52',
  '#056243',
  '#044f37',
  '#033d2b',
];

const gold: MantineColorsTuple = [
  '#fdf6e3',
  '#faecc0',
  '#f5da8a',
  '#efc455',
  '#e9ae2e',
  '#dd9812',
  '#b97a08',
  '#946106',
  '#744b04',
  '#573802',
];

export const theme = createTheme({
  primaryColor: 'brand',
  colors: { brand, gold, teal: brand },
  primaryShade: 6,
  autoContrast: true,
  luminanceThreshold: 0.179,
  fontFamily: "'Noto Sans Arabic Variable', system-ui, sans-serif",
  headings: {
    fontFamily: "'Noto Sans Arabic Variable', system-ui, sans-serif",
    fontWeight: '800',
    sizes: {
      h1: { fontSize: '1.75rem', lineHeight: '1.3' },
      h2: { fontSize: '1.375rem', lineHeight: '1.35' },
      h3: { fontSize: '1.125rem', lineHeight: '1.4' },
      h4: { fontSize: '1rem', lineHeight: '1.45' },
    },
  },
  defaultRadius: 'md',
  radius: { xs: '6px', sm: '10px', md: '14px', lg: '20px', xl: '28px' },
  shadows: {
    xs: '0 1px 2px rgba(3, 61, 43, 0.06)',
    sm: '0 2px 8px rgba(3, 61, 43, 0.08)',
    md: '0 8px 24px rgba(3, 61, 43, 0.12)',
    lg: '0 16px 40px rgba(3, 61, 43, 0.16)',
    xl: '0 24px 56px rgba(3, 61, 43, 0.2)',
  },
  spacing: { xs: '8px', sm: '12px', md: '16px', lg: '24px', xl: '32px' },
  components: {
    Button: {
      defaultProps: { radius: 'md', size: 'md' },
      styles: { root: { fontWeight: 700, minHeight: 44 } },
    },
    ActionIcon: { defaultProps: { radius: 'md' } },
    TextInput: { defaultProps: { radius: 'md', size: 'md' } },
    PasswordInput: { defaultProps: { radius: 'md', size: 'md' } },
    Select: { defaultProps: { radius: 'md', size: 'md' } },
    MultiSelect: { defaultProps: { radius: 'md', size: 'md' } },
    NumberInput: { defaultProps: { radius: 'md', size: 'md' } },
    Textarea: { defaultProps: { radius: 'md', size: 'md' } },
    FileInput: { defaultProps: { radius: 'md', size: 'md' } },
    Card: { defaultProps: { radius: 'lg', shadow: 'xs', withBorder: true } },
    Paper: { defaultProps: { radius: 'lg' } },
    Modal: { defaultProps: { radius: 'lg', centered: true } },
    Badge: { defaultProps: { radius: 'sm' } },
    Alert: { defaultProps: { radius: 'md' } },
    SegmentedControl: { defaultProps: { radius: 'md', size: 'md' } },
    NavLink: { defaultProps: { radius: 'md' } },
    Table: { defaultProps: { striped: true, highlightOnHover: true, verticalSpacing: 'sm' } },
    Progress: { defaultProps: { radius: 'xl', size: 'lg' } },
    Tabs: { defaultProps: { radius: 'md' } },
    Pagination: { defaultProps: { radius: 'md', size: 'md' } },
    Switch: { defaultProps: { size: 'md' } },
    Checkbox: { defaultProps: { radius: 'sm', size: 'md' } },
  },
});
