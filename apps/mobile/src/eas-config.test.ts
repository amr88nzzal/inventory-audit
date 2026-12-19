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
    expect(eas.build.preview.distribution).toBe('internal');
    expect(eas.build.preview.android).toEqual({ buildType: 'apk' });
    // عنوان الإنتاج مضبوط في ملفي البناء كي لا يشير التطبيق لخادم خاطئ.
    // The production API URL is pinned in both build profiles so the app never points at the wrong server.
    expect(eas.build.preview.env.EXPO_PUBLIC_API_URL).toBe('https://inv.amrodev.com');
    expect(eas.build.production.env.EXPO_PUBLIC_API_URL).toBe('https://inv.amrodev.com');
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

describe('app identity config', () => {
  const app = read('app.json').expo;
  it('has a store-ready name, version, icon and splash', () => {
    expect(app.name).toBe('جرد المستودع');
    expect(app.version).toBe('1.0.0');
    expect(app.icon).toBe('./assets/icon.png');
    expect(app.android.adaptiveIcon.foregroundImage).toBe('./assets/adaptive-icon.png');
    expect(app.ios.bundleIdentifier).toBe('com.amrodev.inventory');
  });
  it('carries the Expo account identity so server pulls never conflict on app.json', () => {
    // هوية حساب Expo مودعة في المستودع؛ بدونها يعيد eas init كتابة الملف على السيرفر فيتعارض كل سحب.
    // The Expo identity lives in the repo; otherwise eas init rewrites app.json on the server and every pull conflicts.
    expect(app.owner).toBe('amr.nzzal');
    expect(app.extra.eas.projectId).toBe('56158f59-bdd1-4116-a31e-0dea8b414e8c');
    expect(JSON.stringify(app)).not.toContain('RECORD_AUDIO');
  });
  it('asks only for the camera, with an Arabic reason, and never the microphone', () => {
    expect(app.android.permissions).toEqual(['android.permission.CAMERA']);
    const camera = app.plugins.find((p: any) => Array.isArray(p) && p[0] === 'expo-camera');
    expect(camera[1].microphonePermission).toBe(false);
    expect(camera[1].recordAudioAndroid).toBe(false);
    expect(app.ios.infoPlist.NSCameraUsageDescription).toContain('الكاميرا');
  });
});
