// توليد أصول PWA وقت البناء: أيقونات PNG بهوية زمردية/ذهبية وservice worker بقائمة أصول
// البناء المجزّأة. لا تُودع ملفات PNG في المستودع (دفع الموصل نصي) فتُولّد هنا بلا اعتماد خارجي،
// بنفس أسلوب مولّد أيقونات الموبايل. Generates the PWA assets at build time: emerald/gold PNG
// icons and a service worker with the hashed build-asset list. PNGs are never committed (the
// connector push is text-only), so they are generated here with no external dependency, in the
// same style as the mobile icon generator.
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';

// --- PNG encoder -------------------------------------------------------------
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
const encodePng = (size, rgba) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

// --- Drawing (same motif as apps/mobile/scripts/generate-icons.mjs) ----------
const EMERALD_TOP = [3, 61, 43]; // #033d2b
const EMERALD_BOTTOM = [6, 122, 82]; // #067a52
const GOLD = [233, 174, 46]; // #e9ae2e
const WHITE = [255, 255, 255];

// قوس ذهبي يحتضن أعمدة باركود بيضاء وشمسًا. A gold arch sheltering white barcode bars and a sun.
// Coordinates are in a 1024 box; `scale` shrinks the motif toward the centre (maskable safe zone).
const motif = (x, y, scale) => {
  const cx = 512;
  const px = cx + (x - cx) / scale;
  const py = 512 + (y - 512) / scale;
  const dx = px - cx;
  const dy = py - 470;
  const dist = Math.hypot(dx, dy);
  const onRing = py <= 470 && Math.abs(dist - 300) <= 26;
  const onLeg =
    py > 470 && py <= 768 && (Math.abs(px - (cx - 300)) <= 26 || Math.abs(px - (cx + 300)) <= 26);
  if (onRing || onLeg) return GOLD;
  if (Math.hypot(px - cx, py - 330) <= 34) return GOLD;
  if (py >= 430 && py <= 700) {
    const bars = [26, 12, 40, 14, 14, 34, 12, 26, 44, 12, 18, 30];
    let bx = 294;
    for (const w of bars) {
      if (px >= bx && px < bx + w) return WHITE;
      bx += w + 14;
    }
  }
  if (py >= 724 && py <= 744 && px >= 294 && px <= 730) return GOLD;
  return null;
};

const renderIcon = (size, scale) => {
  const SS = 2; // supersampling factor
  const big = size * SS;
  const hi = Buffer.alloc(big * big * 4);
  for (let y = 0; y < big; y++) {
    const v = y / big;
    const bg = EMERALD_TOP.map((c, i) => Math.round(c + (EMERALD_BOTTOM[i] - c) * v));
    for (let x = 0; x < big; x++) {
      const i = (y * big + x) * 4;
      const fg = motif((x / big) * 1024, (y / big) * 1024, scale);
      const [r, g, b] = fg ?? bg;
      hi[i] = r;
      hi[i + 1] = g;
      hi[i + 2] = b;
      hi[i + 3] = 255;
    }
  }
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 4;
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let dy = 0; dy < SS; dy++)
          for (let dx = 0; dx < SS; dx++) sum += hi[((y * SS + dy) * big + x * SS + dx) * 4 + c];
        out[o + c] = Math.round(sum / (SS * SS));
      }
    }
  }
  return encodePng(size, out);
};

// --- Service worker ------------------------------------------------------------
// أمان التخزين: هيكل التطبيق والأصول الثابتة المجزّأة فقط. ردود /api/ لا تُخزَّن أبدًا ولا تمر
// بالمخزن، فلا بيانات جلسة أو مصادقة في الكاش. التنقّل شبكة-أولًا فيصل النشر الجديد فورًا،
// وعند انقطاع الشبكة يعود الهيكل المخزّن ثم صفحة عدم الاتصال. طابور القراءات في localStorage
// لا يمسّه الـSW إطلاقًا.
// Cache safety: the app shell and hashed static assets only. /api/ responses are never cached
// and never pass through the cache, so no session or auth data is stored. Navigations are
// network-first so a new deploy arrives immediately; offline falls back to the cached shell,
// then the offline page. The readings queue in localStorage is never touched by the SW.
const serviceWorkerSource = (
  version,
  precache,
) => `// جرد المستودع — service worker (مولّد وقت البناء، لا تحرّره يدويًا)
// Generated at build time; do not edit by hand.
const VERSION = ${JSON.stringify(version)};
const SHELL_CACHE = 'inventory-shell-' + VERSION;
const ASSET_CACHE = 'inventory-assets';
const PRECACHE = ${JSON.stringify(precache)};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('inventory-shell-') && key !== SHELL_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // واجهة البرمجة لا تُخزَّن أبدًا. The API is never cached.
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          void caches.open(SHELL_CACHE).then((cache) => cache.put('/index.html', copy));
          return response;
        })
        .catch(async () => {
          const shell = await caches.match('/index.html');
          return shell ?? (await caches.match('/offline.html'));
        }),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ??
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              void caches.open(ASSET_CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          }),
      ),
    );
  }
});
`;

// إضافة Vite: تصدر الأيقونات والـSW في ناتج البناء. Vite plugin emitting icons + SW into dist.
export const pwaAssets = () => ({
  name: 'inventory-pwa-assets',
  apply: 'build',
  generateBundle(_options, bundle) {
    const icons = {
      'icons/icon-192.png': renderIcon(192, 1),
      'icons/icon-512.png': renderIcon(512, 1),
      'icons/maskable-512.png': renderIcon(512, 0.72),
      'icons/apple-touch-icon.png': renderIcon(180, 1),
    };
    for (const [fileName, source] of Object.entries(icons)) {
      this.emitFile({ type: 'asset', fileName, source });
    }
    const assets = Object.keys(bundle)
      .filter((name) => name.startsWith('assets/'))
      .map((name) => `/${name}`)
      .sort();
    const precache = [
      '/index.html',
      '/offline.html',
      '/manifest.webmanifest',
      '/icons/icon-192.png',
      '/icons/icon-512.png',
      '/icons/maskable-512.png',
      '/icons/apple-touch-icon.png',
      ...assets,
    ];
    const version = createHash('sha256').update(precache.join('\n')).digest('hex').slice(0, 12);
    this.emitFile({
      type: 'asset',
      fileName: 'sw.js',
      source: serviceWorkerSource(version, precache),
    });
  },
});
