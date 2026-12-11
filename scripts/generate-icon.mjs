#!/usr/bin/env node
/**
 * Generate TraceNote multi-resolution Windows icon (assets/tracenote.ico),
 * web favicon (packages/web/public/favicon.ico), and vector icon (packages/web/public/icon.svg)
 * directly from BrandIcons.tsx's pine-teal book page + return-trace geometry.
 */
import fs from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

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

// Analytical SDF helpers in 24x24 viewBox coordinates
function sdRoundedBox(px, py, cx, cy, hx, hy, r) {
  const qx = Math.abs(px - cx) - hx + r;
  const qy = Math.abs(py - cy) - hy + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function sampleCubicBezier(x0, y0, x1, y1, x2, y2, x3, y3, steps = 40) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x = u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
    const y = u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
    pts.push([x, y]);
  }
  return pts;
}

function sdPolyline(px, py, pts) {
  let d = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    const s = sdSegment(px, py, ax, ay, bx, by);
    if (s < d) d = s;
  }
  return d;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function blendOver(dst, sr, sg, sb, sa) {
  if (sa <= 0) return;
  const outA = sa + dst[3] * (1 - sa);
  if (outA <= 1e-6) return;
  dst[0] = (sr * sa + dst[0] * dst[3] * (1 - sa)) / outA;
  dst[1] = (sg * sa + dst[1] * dst[3] * (1 - sa)) / outA;
  dst[2] = (sb * sa + dst[2] * dst[3] * (1 - sa)) / outA;
  dst[3] = outA;
}

// Map BrandIcons.tsx (24x24) mark optically centered inside rounded-square app icon tile
const MARK_SCALE = 0.72;
const MARK_TX = 3.55;
const MARK_TY = 3.35;
const tx = (x) => MARK_TX + x * MARK_SCALE;
const ty = (y) => MARK_TY + y * MARK_SCALE;

// Cubic curve matching BrandIcons.tsx: M 17.2 9.8 C 15.4 11.4 14.2 14.5 11.5 14.5
const TRACE_CURVE = sampleCubicBezier(
  tx(17.5),
  ty(9.6),
  tx(15.6),
  ty(11.3),
  tx(14.3),
  ty(14.5),
  tx(11.6),
  ty(14.5),
  48,
);

function renderIconRgba(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = size <= 32 ? 6 : 4; // extra supersampling at 16/32px for ultra-sharp strokes
  const aa = 10 / size; // crisp edge in 24x24 units
  // Slightly boost stroke weight at tiny 16px size so page & trace stay legible
  const strokeBoost = size <= 16 ? 1.32 : size <= 32 ? 1.12 : 1.0;

  const pageCx = tx(9.5);
  const pageCy = ty(12);
  const pageHx = (14 / 2) * MARK_SCALE;
  const pageHy = (18 / 2) * MARK_SCALE;
  const pageR = 2.3 * MARK_SCALE;
  const pageStrokeHalf = (1.48 * MARK_SCALE * strokeBoost) / 2;
  const lineHalf = (1.3 * MARK_SCALE * strokeBoost) / 2;
  const traceHalf = (1.58 * MARK_SCALE * strokeBoost) / 2;
  const originR = 2.05 * MARK_SCALE * (size <= 16 ? 1.12 : 1.0);
  const anchorR = 1.28 * MARK_SCALE * (size <= 16 ? 1.12 : 1.0);

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = ((px + (sx + 0.5) / ss) / size) * 24;
          const y = ((py + (sy + 0.5) / ss) / size) * 24;
          const col = [0, 0, 0, 0];

          // 1. Rounded-square deep pine-teal tile (#1A6F70 -> #0E4445)
          const dTile = sdRoundedBox(x, y, 12, 12, 11.15, 11.15, 5.2);
          const tileCov = 1 - smoothstep(-aa * 0.6, aa * 0.6, dTile);
          if (tileCov > 0) {
            const g = clamp01((x * 0.35 + y * 0.65) / 24);
            const bgR = 26 + (13 - 26) * g;
            const bgG = 112 + (66 - 112) * g;
            const bgB = 113 + (68 - 113) * g;
            blendOver(col, bgR, bgG, bgB, tileCov);

            // Crisp hairline inner bevel highlight
            const rimDist = Math.abs(dTile + 0.36);
            const rimCov = (1 - smoothstep(0.02, 0.24, rimDist)) * tileCov;
            if (rimCov > 0) {
              blendOver(col, 175, 232, 230, rimCov * 0.2);
            }
          }

          if (tileCov > 0.01) {
            // 2. Book page subtle cold-white translucent paper fill
            const dPage = sdRoundedBox(x, y, pageCx, pageCy, pageHx, pageHy, pageR);
            const pageFillCov = 1 - smoothstep(-aa * 0.5, aa * 0.5, dPage);
            if (pageFillCov > 0) {
              blendOver(col, 245, 250, 250, pageFillCov * 0.11 * tileCov);
            }

            // 3. Book page crisp cold-white border stroke
            const dPageStroke = Math.abs(dPage) - pageStrokeHalf;
            const pageStrokeCov = 1 - smoothstep(-aa * 0.5, aa * 0.5, dPageStroke);
            if (pageStrokeCov > 0) {
              blendOver(col, 246, 251, 251, pageStrokeCov * tileCov);
            }

            // 4. Three crisp text lines inside the book page (clean breathing room from anchor node)
            const dLines = Math.min(
              sdSegment(x, y, tx(6.1), ty(7.5), tx(12.5), ty(7.5)),
              sdSegment(x, y, tx(6.1), ty(11.0), tx(10.4), ty(11.0)),
              sdSegment(x, y, tx(6.1), ty(14.5), tx(8.35), ty(14.5)),
            );
            const lineCov = 1 - smoothstep(-aa * 0.5, aa * 0.5, dLines - lineHalf);
            if (lineCov > 0) {
              blendOver(col, 236, 246, 246, lineCov * 0.92 * tileCov);
            }

            // 5. Return-trace Bezier curve in bright jade-cyan (#78EAE6)
            const dTrace = sdPolyline(x, y, TRACE_CURVE) - traceHalf;
            const traceCov = 1 - smoothstep(-aa * 0.5, aa * 0.5, dTrace);
            if (traceCov > 0) {
              blendOver(col, 118, 234, 230, traceCov * tileCov);
            }

            // 6. Anchor node on page + outer trace origin node
            const dAnchor = Math.hypot(x - tx(11.4), y - ty(14.5)) - anchorR;
            const anchorCov = 1 - smoothstep(-aa * 0.5, aa * 0.5, dAnchor);
            if (anchorCov > 0) {
              blendOver(col, 142, 242, 238, anchorCov * tileCov);
            }

            const dOrigin = Math.hypot(x - tx(19.0), y - ty(8.4)) - originR;
            const originCov = 1 - smoothstep(-aa * 0.5, aa * 0.5, dOrigin);
            if (originCov > 0) {
              blendOver(col, 148, 244, 240, originCov * tileCov);
            }
          }

          // Premultiplied accumulation for clean supersampling
          accR += col[0] * col[3];
          accG += col[1] * col[3];
          accB += col[2] * col[3];
          accA += col[3];
        }
      }

      const samples = ss * ss;
      const a = accA / samples;
      const idx = (py * size + px) * 4;
      if (a > 1e-6) {
        rgba[idx] = Math.round(Math.min(255, accR / accA));
        rgba[idx + 1] = Math.round(Math.min(255, accG / accA));
        rgba[idx + 2] = Math.round(Math.min(255, accB / accA));
        rgba[idx + 3] = Math.round(Math.min(255, a * 255));
      }
    }
  }
  return rgba;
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
    // 32-bit BGRA BMP DIB for 16..64px (universal Windows Shell32 compatibility) + PNG for 128..256px
    const payload = size <= 64 ? encodeIcoBmpDib(size, size, rgba) : encodePng(size, size, rgba);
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

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">
  <defs>
    <linearGradient id="tn-bg" x1="3" y1="1" x2="21" y2="23" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#1a7071"/>
      <stop offset="100%" stop-color="#0d4244"/>
    </linearGradient>
  </defs>
  <rect x="0.85" y="0.85" width="22.3" height="22.3" rx="5.2" fill="url(#tn-bg)" stroke="#afe8e6" stroke-opacity="0.2" stroke-width="0.5"/>
  <g transform="translate(3.55 3.35) scale(0.72)">
    <rect x="2.5" y="3" width="14" height="18" rx="2.3" fill="#f5fafa" fill-opacity="0.11" stroke="#f6fbfb" stroke-width="1.48"/>
    <path d="M6.1 7.5H12.5M6.1 11H10.4M6.1 14.5H8.35" stroke="#ecf6f6" stroke-width="1.3" stroke-linecap="round"/>
    <path d="M17.5 9.6C15.6 11.3 14.3 14.5 11.6 14.5" stroke="#76eae6" stroke-width="1.58" stroke-linecap="round"/>
    <circle cx="19" cy="8.4" r="2.05" fill="#94f4f0"/>
    <circle cx="11.4" cy="14.5" r="1.28" fill="#8ef2ee"/>
  </g>
</svg>
`;

function main() {
  const rendered = SIZES.map((size) => ({ size, rgba: renderIconRgba(size) }));
  const icoBuf = buildMultiSizeIco(rendered);

  const assetsDir = path.join(repoRoot, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  const icoPath = path.join(assetsDir, 'tracenote.ico');
  fs.writeFileSync(icoPath, icoBuf);

  const webPublicDir = path.join(repoRoot, 'packages', 'web', 'public');
  fs.mkdirSync(webPublicDir, { recursive: true });
  fs.writeFileSync(path.join(webPublicDir, 'favicon.ico'), icoBuf);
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
    `Generated ${icoPath} (${icoBuf.length} bytes, sizes: ${SIZES.join('/')}), packages/web/public/favicon.ico & icon.svg`,
  );
}

main();
