import type { GuideRole } from '@inventory/shared';

// تقدم الشروحات محفوظ على الجهاز لكل دور. Guide progress is kept on-device per role.
export const guideProgressKey = (role: GuideRole): string => `inventory.guide.done.${role}`;
export const parseGuideDone = (raw: string | null): ReadonlySet<string> => {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
};
