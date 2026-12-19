import type { Tone } from './scan-result';

// ألوان التطبيق: نظام الويب الزمردي/الذهبي نفسه، وألوان الحالات (أخضر موافقة، أحمر خطر، برتقالي تحذير، رمادي انتظار) بتباين كافٍ مع النص الأبيض.
// App colours: the same emerald/gold system as the web, and status colours (green ok, red danger, orange warning, grey idle) with enough contrast against white text.
export const colors = {
  primary: '#067a52',
  primaryDark: '#033d2b',
  accent: '#e9ae2e',
  surface: '#ffffff',
  page: '#f2f6f3',
  border: '#dce7df',
  text: '#14231d',
  muted: '#5a6d64',
} as const;

export const toneColor: Record<Tone, string> = {
  idle: '#5b6b66',
  success: '#2b8a3e',
  error: '#c92a2a',
  warning: '#b45309',
};
