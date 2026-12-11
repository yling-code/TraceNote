#!/usr/bin/env node
/**
 * Generate TraceNote multi-resolution Windows icon (assets/tracenote.ico),
 * web favicon (packages/web/public/favicon.ico), crisp web PNG icon (packages/web/public/icon.png),
 * and matching geometric vector emblem (packages/web/public/icon.svg)
 * from the canonical 512x512 transparent master (assets/tracenote-icon.png)
 * using zero external dependencies.
 */
import fs from 'node:fs';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

const repoRoot = path.resolve(import.meta.dirname, '..');
const SIZES = [16, 32, 48, 64, 128, 256];

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodeRgbaPng(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(sig)) {
    throw new Error('Invalid PNG signature');
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatParts = [];
  let offset = 8;

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buf.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const inflated = inflateSync(Buffer.concat(idatParts));
  const rawPixels = Buffer.alloc(height * stride);

  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = inflated[srcRow + x];
      const a = x >= bpp ? rawPixels[dstRow + x - bpp] : 0;
      const b = y > 0 ? rawPixels[dstRow - stride + x] : 0;
      const c = x >= bpp && y > 0 ? rawPixels[dstRow - stride + x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      rawPixels[dstRow + x] = recon;
    }
  }

  if (colorType === 6) {
    return { width, height, rgba: rawPixels };
  }
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = rawPixels[i * 3];
    rgba[i * 4 + 1] = rawPixels[i * 3 + 1];
    rgba[i * 4 + 2] = rawPixels[i * 3 + 2];
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, rgba };
}

function lanczos(x, a = 3) {
  if (x === 0) return 1;
  if (Math.abs(x) >= a) return 0;
  const px = Math.PI * x;
  return (Math.sin(px) / px) * (Math.sin(px / a) / (px / a));
}

function resampleRgbaLanczos3(srcRgba, srcSize, dstSize) {
  if (srcSize === dstSize) return Buffer.from(srcRgba);
  const scale = srcSize / dstSize;
  const a = 3;
  const radius = a * Math.max(1, scale);

  // Horizontal pass (premultiplied alpha to prevent dark/white fringe halos)
  const horiz = new Float64Array(srcSize * dstSize * 4);
  for (let dx = 0; dx < dstSize; dx++) {
    const center = (dx + 0.5) * scale - 0.5;
    const xStart = Math.max(0, Math.floor(center - radius));
    const xEnd = Math.min(srcSize - 1, Math.ceil(center + radius));
    const weights = [];
    let wSum = 0;
    for (let sx = xStart; sx <= xEnd; sx++) {
      const w = lanczos((sx - center) / Math.max(1, scale), a);
      weights.push([sx, w]);
      wSum += w;
    }
    for (let sy = 0; sy < srcSize; sy++) {
      let ar = 0;
      let ag = 0;
      let ab = 0;
      let aa = 0;
      for (const [sx, w] of weights) {
        const si = (sy * srcSize + sx) * 4;
        const alpha = srcRgba[si + 3] / 255;
        ar += srcRgba[si] * alpha * w;
        ag += srcRgba[si + 1] * alpha * w;
        ab += srcRgba[si + 2] * alpha * w;
        aa += alpha * w;
      }
      const hi = (sy * dstSize + dx) * 4;
      horiz[hi] = ar / wSum;
      horiz[hi + 1] = ag / wSum;
      horiz[hi + 2] = ab / wSum;
      horiz[hi + 3] = aa / wSum;
    }
  }

  // Vertical pass
  const out = Buffer.alloc(dstSize * dstSize * 4);
  for (let dy = 0; dy < dstSize; dy++) {
    const center = (dy + 0.5) * scale - 0.5;
    const yStart = Math.max(0, Math.floor(center - radius));
    const yEnd = Math.min(srcSize - 1, Math.ceil(center + radius));
    const weights = [];
    let wSum = 0;
    for (let sy = yStart; sy <= yEnd; sy++) {
      const w = lanczos((sy - center) / Math.max(1, scale), a);
      weights.push([sy, w]);
      wSum += w;
    }
    for (let dx = 0; dx < dstSize; dx++) {
      let ar = 0;
      let ag = 0;
      let ab = 0;
      let aa = 0;
      for (const [sy, w] of weights) {
        const hi = (sy * dstSize + dx) * 4;
        ar += horiz[hi] * w;
        ag += horiz[hi + 1] * w;
        ab += horiz[hi + 2] * w;
        aa += horiz[hi + 3] * w;
      }
      ar /= wSum;
      ag /= wSum;
      ab /= wSum;
      aa /= wSum;
      const clampedA = Math.max(0, Math.min(1, aa));
      const di = (dy * dstSize + dx) * 4;
      if (clampedA > 1e-4) {
        out[di] = Math.round(Math.max(0, Math.min(255, ar / clampedA)));
        out[di + 1] = Math.round(Math.max(0, Math.min(255, ag / clampedA)));
        out[di + 2] = Math.round(Math.max(0, Math.min(255, ab / clampedA)));
        out[di + 3] = Math.round(clampedA * 255);
      }
    }
  }
  return out;
}

function encodeIcoBmpDib(width, height, rgba) {
  const andRowStride = Math.ceil(width / 32) * 4;
  const xorSize = width * height * 4;
  const andSize = andRowStride * height;
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0); // biSize
  header.writeInt32LE(width, 4); // biWidth
  header.writeInt32LE(height * 2, 8); // biHeight (XOR + AND)
  header.writeUInt16LE(1, 12); // biPlanes
  header.writeUInt16LE(32, 14); // biBitCount
  header.writeUInt32LE(0, 16); // BI_RGB
  header.writeUInt32LE(xorSize + andSize, 20); // biSizeImage

  const xorBuf = Buffer.alloc(xorSize);
  const andBuf = Buffer.alloc(andSize);
  for (let y = 0; y < height; y++) {
    const srcY = height - 1 - y; // bottom-up DIB
    for (let x = 0; x < width; x++) {
      const si = (srcY * width + x) * 4;
      const di = (y * width + x) * 4;
      const r = rgba[si];
      const g = rgba[si + 1];
      const b = rgba[si + 2];
      const a = rgba[si + 3];
      xorBuf[di] = b;
      xorBuf[di + 1] = g;
      xorBuf[di + 2] = r;
      xorBuf[di + 3] = a;
      if (a < 16) {
        const byteIdx = y * andRowStride + (x >> 3);
        andBuf[byteIdx] |= 0x80 >> (x & 7);
      }
    }
  }
  return Buffer.concat([header, xorBuf, andBuf]);
}

function buildMultiSizeIco(images) {
  const count = images.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  const payloads = [];
  let offset = 6 + count * 16;

  for (const { size, rgba } of images) {
    // 32-bit BGRA BMP DIB for 16..128px (universal Windows Shell32 / GDI+ compatibility) + PNG for 256px
    const payload = size < 256 ? encodeIcoBmpDib(size, size, rgba) : encodePng(size, size, rgba);
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0; // color count
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(payload.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    payloads.push(payload);
    offset += payload.length;
  }

  return Buffer.concat([header, ...dirEntries, ...payloads]);
}

// Matching minimalist dark-graphite squircle + folded geometric ribbon "T" + cyan seam vector emblem
const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <defs>
    <linearGradient id="tn-tile" x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#22252A"/>
      <stop offset="100%" stop-color="#0C0E12"/>
    </linearGradient>
    <linearGradient id="tn-rim" x1="10" y1="6" x2="54" y2="58" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#6F7782" stop-opacity="0.7"/>
      <stop offset="100%" stop-color="#262A30" stop-opacity="0.35"/>
    </linearGradient>
    <linearGradient id="tn-ribbon-top" x1="14" y1="18" x2="48" y2="28" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="100%" stop-color="#CFD6DF"/>
    </linearGradient>
    <linearGradient id="tn-ribbon-stem" x1="27" y1="22" x2="38" y2="50" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#D7DFE8"/>
      <stop offset="55%" stop-color="#F8FAFC"/>
      <stop offset="100%" stop-color="#DCE4EC"/>
    </linearGradient>
    <linearGradient id="tn-seam" x1="26" y1="36" x2="39" y2="22" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#5CEAE3" stop-opacity="0.25"/>
      <stop offset="50%" stop-color="#5CEAE3"/>
      <stop offset="100%" stop-color="#5CEAE3" stop-opacity="0.25"/>
    </linearGradient>
  </defs>
  <rect x="2.5" y="2.5" width="59" height="59" rx="14" fill="url(#tn-tile)" stroke="url(#tn-rim)" stroke-width="1.2"/>
  <path d="M18.5 18H36.5L28 27H13.5C12.3 27 11.7 25.6 12.4 24.6L16.7 19C17.1 18.4 17.8 18 18.5 18Z" fill="url(#tn-ribbon-top)"/>
  <path d="M27.5 34.5L36.5 25.5V44.8C36.5 45.7 36 46.6 35.2 47.1L29.6 50.4C28.5 51 27.5 50.2 27.5 49V34.5Z" fill="url(#tn-ribbon-stem)"/>
  <path d="M37.4 18H50.5C51.7 18 52.3 19.4 51.6 20.4L47.3 26C46.9 26.6 46.2 27 45.5 27H37.8L27.5 37.3V28.6C27.5 27.8 27.8 27.1 28.4 26.5L35.7 19C36.1 18.4 36.8 18 37.4 18Z" fill="#F4F7FA"/>
  <path d="M27.6 36.8L37.8 26.6" stroke="url(#tn-seam)" stroke-width="1.4" stroke-linecap="round"/>
</svg>
`;

function main() {
  const assetsDir = path.join(repoRoot, 'assets');
  const masterPath = path.join(assetsDir, 'tracenote-icon.png');
  if (!fs.existsSync(masterPath)) {
    throw new Error(`Missing canonical icon master: ${masterPath}`);
  }

  const master = decodeRgbaPng(fs.readFileSync(masterPath));
  if (master.width !== master.height || master.width < 256) {
    throw new Error(
      `Expected square >=256px RGBA master PNG, got ${master.width}x${master.height}`,
    );
  }

  const rendered = SIZES.map((size) => ({
    size,
    rgba: resampleRgbaLanczos3(master.rgba, master.width, size),
  }));
  const icoBuf = buildMultiSizeIco(rendered);

  fs.mkdirSync(assetsDir, { recursive: true });
  const icoPath = path.join(assetsDir, 'tracenote.ico');
  fs.writeFileSync(icoPath, icoBuf);

  const webPublicDir = path.join(repoRoot, 'packages', 'web', 'public');
  fs.mkdirSync(webPublicDir, { recursive: true });
  fs.writeFileSync(path.join(webPublicDir, 'favicon.ico'), icoBuf);

  const icon256 = rendered.find((img) => img.size === 256);
  if (icon256) {
    fs.writeFileSync(path.join(webPublicDir, 'icon.png'), encodePng(256, 256, icon256.rgba));
  }
  fs.writeFileSync(path.join(webPublicDir, 'icon.svg'), ICON_SVG, 'utf8');

  // Optional --preview-dir <dir> to emit PNGs for visual inspection without polluting repo
  const previewIdx = process.argv.indexOf('--preview-dir');
  if (previewIdx !== -1 && process.argv[previewIdx + 1]) {
    const pDir = path.resolve(process.argv[previewIdx + 1]);
    fs.mkdirSync(pDir, { recursive: true });
    for (const img of rendered) {
      fs.writeFileSync(
        path.join(pDir, `tracenote-${img.size}.png`),
        encodePng(img.size, img.size, img.rgba),
      );
    }
  }

  console.log(
    `Generated ${icoPath} (${icoBuf.length} bytes, sizes: ${SIZES.join('/')}), packages/web/public/favicon.ico, icon.png & icon.svg`,
  );
}

main();
