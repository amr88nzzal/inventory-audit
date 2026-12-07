/* eslint-disable @typescript-eslint/no-explicit-any -- ملف JSON بنية حرة في اختبار حراسة. Free-shaped JSON in a guard test. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// حراسة إعداد البناء: «preview» يعطي APK يُثبَّت مباشرة، و«production» حزمة للمتجر، ومعرّف الحزمة ثابت.
// Build config guard: "preview" yields an installable APK, "production" a store bundle, and the package id stays fixed.
const read = (f: string): any =>
  JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url).pathname, 'utf8'));

describe('EAS build config', () => {
  const eas = read('eas.json');
  it('preview builds an internal APK', () => {
    expect(eas.build.preview).toEqual({ distribution: 'internal', android: { buildType: 'apk' } });
  });
  it('production builds an app bundle with auto-incrementing version code', () => {
    expect(eas.build.production.android.buildType).toBe('app-bundle');
    expect(eas.build.production.autoIncrement).toBe(true);
    expect(eas.cli.appVersionSource).toBe('remote');
  });
  it('the Android package id never changes (an update would otherwise install as a new app)', () => {
    expect(read('app.json').expo.android.package).toBe('com.amrodev.inventory');
  });
});
