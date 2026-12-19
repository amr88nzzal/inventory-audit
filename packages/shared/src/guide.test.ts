import { describe, expect, it } from 'vitest';
import { GUIDE_FAQ, GUIDE_STEPS, filterGuideFaq, filterGuideSteps } from './guide';

describe('guide content', () => {
  it('has a full numbered journey for manager and employee, bilingual', () => {
    for (const role of ['manager', 'employee'] as const) {
      expect(GUIDE_STEPS[role].length).toBeGreaterThanOrEqual(10);
      const ids = new Set(GUIDE_STEPS[role].map((s) => s.id));
      expect(ids.size).toBe(GUIDE_STEPS[role].length);
      for (const s of GUIDE_STEPS[role]) {
        expect(s.title.ar.length).toBeGreaterThan(0);
        expect(s.title.en.length).toBeGreaterThan(0);
        expect(s.body.ar.length).toBeGreaterThan(40);
        expect(s.body.en.length).toBeGreaterThan(40);
      }
    }
  });

  it('covers the signed rules without promising blind-count leaks', () => {
    const employee = GUIDE_STEPS.employee.map((s) => s.body.ar).join(' ');
    expect(employee).toContain('لا ترى الرصيد النظري');
    expect(employee).toContain('صندوق ×24');
    const manager = GUIDE_STEPS.manager.map((s) => s.body.ar).join(' ');
    expect(manager).toContain('تغيّرت منذ التصدير');
    expect(manager).toContain('أمين المستودع');
  });

  it('searches with Arabic normalization across steps and FAQ', () => {
    expect(filterGuideSteps('employee', 'تالف صوره').map((s) => s.id)).toContain('e-damaged');
    expect(filterGuideSteps('manager', 'ملصقات').map((s) => s.id)).toEqual(['m-labels']);
    expect(filterGuideFaq('GS1').map((f) => f.id)).toEqual(['faq-gs1']);
    expect(filterGuideSteps('employee', '')).toHaveLength(GUIDE_STEPS.employee.length);
    expect(GUIDE_FAQ.length).toBeGreaterThanOrEqual(4);
  });
});
