import { describe, expect, it } from 'vitest';
import { theme } from './theme';

// كثافة مضغوطة بطلب Amr: رموز أصغر من افتراضي Mantine مع أزرار رئيسية ≥40px.
// Compact density at Amr's request: tokens below Mantine defaults, primary buttons ≥40px.
describe('density tokens', () => {
  it('keeps type, spacing and radii compact', () => {
    expect(theme.fontSizes?.md).toBe('0.9375rem');
    expect(theme.fontSizes?.sm).toBe('0.8125rem');
    expect(theme.headings?.sizes?.h1?.fontSize).toBe('1.5rem');
    expect(theme.headings?.sizes?.h2?.fontSize).toBe('1.25rem');
    expect(theme.spacing).toEqual({ xs: '6px', sm: '10px', md: '14px', lg: '20px', xl: '28px' });
    expect(theme.radius).toEqual({ xs: '5px', sm: '8px', md: '10px', lg: '14px', xl: '20px' });
  });

  it('keeps primary touch targets at least 40px', () => {
    const button = theme.components?.Button?.styles as { root: Record<string, unknown> };
    expect(button.root.minHeight).toBe(40);
    expect(button.root['--button-height-md']).toBe('40px');
    expect(button.root['--button-height-lg']).toBe('46px');
    const input = theme.components?.TextInput?.styles as { root: Record<string, unknown> };
    expect(input.root['--input-height-md']).toBe('40px');
  });

  it('compacts cards and tables by default', () => {
    expect(theme.components?.Card?.defaultProps?.padding).toBe('md');
    expect(theme.components?.Table?.defaultProps?.verticalSpacing).toBe('xs');
    expect(theme.components?.Table?.defaultProps?.horizontalSpacing).toBe('sm');
  });
});
