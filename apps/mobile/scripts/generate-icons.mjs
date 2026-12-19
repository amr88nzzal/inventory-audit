// توليد أيقونة التطبيق وشاشة البداية بهوية المشروع الزمردية/الذهبية، بلا أي اعتماد خارجي.
// Generates the app icon and splash artwork in the project's emerald/gold identity, with no
// external dependency: a minimal PNG encoder (zlib + CRC32) and analytic shapes rendered at
// 2x then box-downsampled for smooth edges. Run via `pnpm icons`; EAS runs it automatically
// through the eas-build-pre-install hook, so the PNGs never need to be committed by hand.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets');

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

// --- Drawing -----------------------------------------------------------------
const EMERALD_TOP = [3, 61, 43]; // #033d2b
const EMERALD_BOTTOM = [6, 122, 82]; // #067a52
const GOLD = [233, 174, 46]; // #e9ae2e
const WHITE = [255, 255, 255];

// شعار: قوس ذهبي يحتضن أعمدة باركود بيضاء. Motif: a gold arch sheltering white barcode bars.
// Coordinates are in a 1024 box; `scale` shrinks the motif toward the centre (adaptive-icon safe zone).
const motif = (x, y, scale) => {
  const cx = 512;
  const px = cx + (x - cx) / scale;
  const py = 512 + (y - 512) / scale;
  // القوس: حلقة علوية وساقان. Arch: top ring plus two legs.
  const dx = px - cx;
  const dy = py - 470;
  const dist = Math.hypot(dx, dy);
  const onRing = py <= 470 && Math.abs(dist - 300) <= 26;
  const onLeg =
    py > 470 && py <= 768 && (Math.abs(px - (cx - 300)) <= 26 || Math.abs(px - (cx + 300)) <= 26);
  if (onRing || onLeg) return GOLD;
  // شمس ذهبية صغيرة فوق الأعمدة. A small gold sun above the bars.
  if (Math.hypot(px - cx, py - 330) <= 34) return GOLD;
  // أعمدة الباركود. Barcode bars of varying widths.
  if (py >= 430 && py <= 700) {
    const bars = [26, 12, 40, 14, 14, 34, 12, 26, 44, 12, 18, 30];
    let bx = 294;
    for (const w of bars) {
      if (px >= bx && px < bx + w) return WHITE;
      bx += w + 14;
    }
  }
  // قاعدة ذهبية تحت الأعمدة. A gold baseline under the bars.
  if (py >= 724 && py <= 744 && px >= 294 && px <= 730) return GOLD;
  return null;
};

const render = (size, { background, scale }) => {
  const SS = 2; // supersampling factor
  const big = size * SS;
  const hi = Buffer.alloc(big * big * 4);
  for (let y = 0; y < big; y++) {
    const v = y / big;
    const bg = EMERALD_TOP.map((c, i) => Math.round(c + (EMERALD_BOTTOM[i] - c) * v));
    for (let x = 0; x < big; x++) {
      const i = (y * big + x) * 4;
      const fg = motif((x / big) * 1024, (y / big) * 1024, scale);
      const [r, g, b] = fg ?? (background ? bg : [0, 0, 0]);
      hi[i] = r;
      hi[i + 1] = g;
      hi[i + 2] = b;
      hi[i + 3] = fg || background ? 255 : 0;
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

mkdirSync(OUT, { recursive: true });
const files = {
  // أيقونة المتجر/الشاشة الرئيسية. Store / home-screen icon.
  'icon.png': render(1024, { background: true, scale: 1 }),
  // مقدمة أيقونة أندرويد التكيفية داخل المنطقة الآمنة. Android adaptive-icon foreground.
  'adaptive-icon.png': render(1024, { background: false, scale: 0.68 }),
  // شعار شاشة البداية على خلفية زمردية من إعدادات الإضافة. Splash logo over the plugin's emerald.
  'splash-icon.png': render(1024, { background: false, scale: 0.8 }),
};
for (const [name, png] of Object.entries(files)) {
  writeFileSync(join(OUT, name), png);
  console.log(`${name}: ${png.length} bytes`);
}
