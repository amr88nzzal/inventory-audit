import type { ReactNode } from 'react';

// أيقونات SVG داخلية خفيفة بلا اعتماديات، بسماكة خط موحدة. Lightweight inline SVG icons, no dependencies, one stroke weight.
const paths: Record<string, ReactNode> = {
  home: <path d="M4 11 12 4l8 7v9h-5v-6H9v6H4z" />,
  warehouse: <path d="M3 21V9l9-5 9 5v12h-6v-7H9v7H3zm6-9h6" />,
  box: (
    <>
      <path d="M12 3 21 8v8l-9 5-9-5V8z" />
      <path d="M3 8l9 5 9-5M12 13v8" />
    </>
  ),
  pending: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 3" />
    </>
  ),
  tasks: (
    <>
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 4a3 3 0 0 1 6 0M9 12l2 2 4-4" />
    </>
  ),
  variance: <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />,
  users: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M3 20c0-3.3 2.7-5 6-5s6 1.7 6 5M16 5a3.5 3.5 0 0 1 0 7M18 15c2 .7 3 2.3 3 5" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" />
      <path d="m9 12 2 2 4-4" />
    </>
  ),
  audit: <path d="M5 4h14v17H5zM9 9h6M9 13h6M9 17h4" />,
  barcode: <path d="M4 6v12M8 6v12M11 6v12M15 6v12M18 6v12M21 6v12" />,
  scan: (
    <>
      <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" />
      <path d="M7 12h10" />
    </>
  ),
  check: <path d="m5 13 4 4L19 7" />,
  chart: <path d="M4 20V10M10 20V4M16 20v-8M22 20H2" />,
  label: (
    <>
      <path d="M3 12V4h8l9 9-8 8z" />
      <circle cx="8" cy="9" r="1.6" />
    </>
  ),
};

export type IconName = keyof typeof paths;

export const Icon = ({ name, size = 22 }: { name: IconName; size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    {paths[name]}
  </svg>
);

// علامة العلامة: خطوط باركود داخل مربع. Brand mark: barcode lines in a rounded square.
export const BrandMark = ({ size = 24 }: { size?: number }) => <Icon name="barcode" size={size} />;
