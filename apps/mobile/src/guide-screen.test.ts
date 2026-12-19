import { describe, expect, it } from 'vitest';
import { guideProgressKey, parseGuideDone } from './guide-progress';

describe('mobile guide progress', () => {
  it('parses saved done steps and survives corrupt values', () => {
    expect([...parseGuideDone('["e-sign-in","e-damaged"]')]).toEqual(['e-sign-in', 'e-damaged']);
    expect(parseGuideDone(null).size).toBe(0);
    expect(parseGuideDone('not-json').size).toBe(0);
    expect(parseGuideDone('{"x":1}').size).toBe(0);
    expect(guideProgressKey('manager')).toBe('inventory.guide.done.manager');
  });
});
