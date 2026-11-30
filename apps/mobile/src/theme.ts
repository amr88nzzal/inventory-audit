import type { Tone } from './scan-result';

// ألوان التطبيق: تدرّج teal المعتمد للويب نفسه، وألوان الحالات (أخضر موافقة، أحمر خطر، برتقالي تحذير، رمادي انتظار) بتباين كافٍ مع النص الأبيض.
// App colours: the same teal scale as the web, and status colours (green ok, red danger, orange warning, grey idle) with enough contrast against white text.
export const colors = {
  primary: '#087f5b',
  primaryDark: '#066f51',
  surface: '#ffffff',
  page: '#f1f5f4',
  border: '#cfd8d5',
  text: '#16211e',
  muted: '#5b6b66',
} as const;

export const toneColor: Record<Tone, string> = {
  idle: '#5b6b66',
  success: '#2b8a3e',
  error: '#c92a2a',
  warning: '#b45309',
};
