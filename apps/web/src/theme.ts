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

const inputStyles = {
  root: {
    '--input-height-sm': '34px',
    '--input-height-md': '40px',
    '--input-height-lg': '46px',
    '--input-height-xl': '54px',
    '--input-fz-md': '0.9375rem',
    '--input-fz-lg': '1rem',
  },
};

export const theme = createTheme({
  primaryColor: 'brand',
  colors: { brand, gold, teal: brand },
  primaryShade: 6,
  autoContrast: true,
  luminanceThreshold: 0.179,
  fontFamily: "'Noto Sans Arabic Variable', system-ui, sans-serif",
  // كثافة مضغوطة قليلًا بطلب Amr: خطوط ومسافات وحدود أصغر بنحو 10-15% من رموز Mantine
  // الافتراضية، مع بقاء الأزرار الرئيسية ≥40px ووضوح العربية. كل الشاشات ترث من هنا.
  // Compact density at Amr's request: type, spacing and radii ~10-15% below Mantine
  // defaults, primary buttons stay ≥40px and Arabic stays legible. Screens inherit this.
  fontSizes: {
    xs: '0.6875rem',
    sm: '0.8125rem',
    md: '0.9375rem',
    lg: '1.0625rem',
    xl: '1.1875rem',
  },
  lineHeights: { xs: '1.45', sm: '1.5', md: '1.55', lg: '1.6', xl: '1.65' },
  headings: {
    fontFamily: "'Noto Sans Arabic Variable', system-ui, sans-serif",
    fontWeight: '800',
    sizes: {
      h1: { fontSize: '1.5rem', lineHeight: '1.3' },
      h2: { fontSize: '1.25rem', lineHeight: '1.35' },
      h3: { fontSize: '1.0625rem', lineHeight: '1.4' },
      h4: { fontSize: '0.9375rem', lineHeight: '1.45' },
      h5: { fontSize: '0.875rem', lineHeight: '1.45' },
      h6: { fontSize: '0.8125rem', lineHeight: '1.45' },
    },
  },
  defaultRadius: 'md',
  radius: { xs: '5px', sm: '8px', md: '10px', lg: '14px', xl: '20px' },
  shadows: {
    xs: '0 1px 2px rgba(3, 61, 43, 0.06)',
    sm: '0 2px 8px rgba(3, 61, 43, 0.08)',
    md: '0 8px 24px rgba(3, 61, 43, 0.12)',
    lg: '0 16px 40px rgba(3, 61, 43, 0.16)',
    xl: '0 24px 56px rgba(3, 61, 43, 0.2)',
  },
  spacing: { xs: '6px', sm: '10px', md: '14px', lg: '20px', xl: '28px' },
  components: {
    Button: {
      defaultProps: { radius: 'md', size: 'md' },
      styles: {
        root: {
          fontWeight: 700,
          minHeight: 40,
          '--button-height-sm': '34px',
          '--button-height-md': '40px',
          '--button-height-lg': '46px',
          '--button-height-xl': '54px',
          '--button-padding-x-md': '16px',
          '--button-padding-x-lg': '20px',
        },
      },
    },
    ActionIcon: {
      defaultProps: { radius: 'md' },
      styles: { root: { '--ai-size-md': '36px', '--ai-size-lg': '42px' } },
    },
    // الحقول: ارتفاع md ‏40px بدل 42، وlg ‏46 بدل 50، بخط 15px واضح.
    // Inputs: md height 40px (was 42), lg 46 (was 50), at a legible 15px.
    TextInput: { defaultProps: { radius: 'md', size: 'md' }, styles: inputStyles },
    PasswordInput: { defaultProps: { radius: 'md', size: 'md' }, styles: inputStyles },
    Select: { defaultProps: { radius: 'md', size: 'md' }, styles: inputStyles },
    MultiSelect: { defaultProps: { radius: 'md', size: 'md' }, styles: inputStyles },
    NumberInput: { defaultProps: { radius: 'md', size: 'md' }, styles: inputStyles },
    Textarea: { defaultProps: { radius: 'md', size: 'md' }, styles: inputStyles },
    FileInput: { defaultProps: { radius: 'md', size: 'md' }, styles: inputStyles },
    Card: { defaultProps: { radius: 'lg', shadow: 'xs', withBorder: true, padding: 'md' } },
    Paper: { defaultProps: { radius: 'lg' } },
    Modal: { defaultProps: { radius: 'lg', centered: true, padding: 'md' } },
    Badge: { defaultProps: { radius: 'sm' } },
    Alert: { defaultProps: { radius: 'md', p: 'sm' } },
    SegmentedControl: { defaultProps: { radius: 'md', size: 'md' } },
    NavLink: { defaultProps: { radius: 'md' } },
    Table: {
      defaultProps: {
        striped: true,
        highlightOnHover: true,
        verticalSpacing: 'xs',
        horizontalSpacing: 'sm',
        fz: 'sm',
      },
    },
    Progress: { defaultProps: { radius: 'xl', size: 'md' } },
    Tabs: { defaultProps: { radius: 'md' } },
    Pagination: { defaultProps: { radius: 'md', size: 'sm' } },
    Switch: { defaultProps: { size: 'md' } },
    Checkbox: { defaultProps: { radius: 'sm', size: 'md' } },
    Accordion: { styles: { control: { paddingBlock: 10 }, content: { paddingBlock: 10 } } },
  },
});
