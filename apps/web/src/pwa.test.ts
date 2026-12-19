import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// اختبارات حراسة PWA: المانيفست كامل للتثبيت، والـSW لا يخزّن API أبدًا، وnginx يقدّم
// ملفات PWA كما هي. PWA guard tests: a complete installable manifest, a service worker that
// never caches the API, and nginx serving PWA files as themselves.
const webRoot = join(process.cwd());
const repoRoot = join(webRoot, '..', '..');
const read = (path: string): string => readFileSync(path, 'utf8');

describe('PWA manifest', () => {
  const manifest = JSON.parse(read(join(webRoot, 'public/manifest.webmanifest'))) as {
    name: string;
    short_name: string;
    lang: string;
    dir: string;
    display: string;
    start_url: string;
    scope: string;
    theme_color: string;
    background_color: string;
    icons: { src: string; sizes: string; type: string; purpose: string }[];
  };

  it('is Arabic RTL standalone with emerald colors', () => {
    expect(manifest.name).toBe('جرد المستودع');
    expect(manifest.short_name).toBeTruthy();
    expect(manifest.lang).toBe('ar');
    expect(manifest.dir).toBe('rtl');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.theme_color).toBe('#067a52');
    expect(manifest.background_color).toBe('#033d2b');
  });

  it('declares 192/512 PNG icons and a maskable icon (Android installability)', () => {
    const bySize = (sizes: string, purpose: string) =>
      manifest.icons.some(
        (icon) => icon.sizes === sizes && icon.type === 'image/png' && icon.purpose === purpose,
      );
    expect(bySize('192x192', 'any')).toBe(true);
    expect(bySize('512x512', 'any')).toBe(true);
    expect(bySize('512x512', 'maskable')).toBe(true);
  });
});

describe('service worker generation', () => {
  const source = read(join(webRoot, 'scripts/pwa-assets.mjs'));

  it('never caches API responses', () => {
    expect(source).toContain("url.pathname.startsWith('/api/')");
    expect(source).toContain('The API is never cached');
  });

  it('precaches the shell, offline page, manifest, and icons only', () => {
    for (const path of [
      '/index.html',
      '/offline.html',
      '/manifest.webmanifest',
      '/icons/icon-192.png',
      '/icons/icon-512.png',
      '/icons/maskable-512.png',
    ]) {
      expect(source).toContain(path);
    }
    expect(source).not.toContain('/api/auth');
  });

  it('generates the PNG icons at build time instead of committing binaries', () => {
    expect(source).toContain('renderIcon(192');
    expect(source).toContain('renderIcon(512');
    expect(source).toContain('maskable-512.png');
    expect(source).toContain('apple-touch-icon.png');
  });
});

describe('nginx PWA locations', () => {
  const conf = read(join(repoRoot, 'infra/nginx/default.conf'));

  it('serves sw.js and the manifest as themselves, uncached', () => {
    expect(conf).toContain('location = /sw.js');
    expect(conf).toContain('location = /manifest.webmanifest');
    expect(conf).toContain('location /icons/');
    expect(conf).toContain('location = /offline.html');
    const swBlock = conf.slice(
      conf.indexOf('location = /sw.js'),
      conf.indexOf('location = /manifest'),
    );
    expect(swBlock).toContain('no-store');
    expect(swBlock).toContain('try_files $uri =404');
    const manifestBlock = conf.slice(
      conf.indexOf('location = /manifest'),
      conf.indexOf('location /icons/'),
    );
    expect(manifestBlock).toContain('default_type application/manifest+json');
    expect(manifestBlock).toContain('no-store');
  });
});

describe('index.html PWA meta', () => {
  const html = read(join(webRoot, 'index.html'));

  it('links the manifest and iOS/Android install meta', () => {
    expect(html).toContain('rel="manifest"');
    expect(html).toContain('name="theme-color"');
    expect(html).toContain('apple-mobile-web-app-capable');
    expect(html).toContain('apple-touch-icon');
    expect(html).toContain('mobile-web-app-capable');
  });
});
