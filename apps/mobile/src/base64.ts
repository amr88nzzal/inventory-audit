// فكّ base64 إلى بايتات بلا اعتماد على atob (غير مضمون في كل بيئات React Native). نرسل البايتات نفسها لا Blob، فلا يتغيّر المحتوى في الطريق.
// Decode base64 to bytes without relying on atob (not guaranteed on every React Native runtime). We send the bytes themselves, not a Blob, so the content cannot change on the way.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export const decodeBase64 = (input: string): Uint8Array => {
  // يقبل مسافات/أسطر ويقصّ الحشو. Tolerates whitespace and strips padding.
  const clean = input.replace(/[\s=]/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let acc = 0;
  let bits = 0;
  let n = 0;
  for (const ch of clean) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) throw new Error('INVALID_BASE64');
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 0xff;
      acc &= (1 << bits) - 1;
    }
  }
  return out.subarray(0, n);
};
