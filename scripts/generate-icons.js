#!/usr/bin/env node
/**
 * generate-icons.js — Creates the PNG icon files required by the extension.
 *
 * Run with:  node scripts/generate-icons.js
 *
 * Uses only Node.js built-ins (fs, path, zlib) to write valid PNG files
 * without any npm dependencies.  A custom PNG encoder handles IHDR, IDAT
 * (zlib-deflated scanlines) and IEND chunks with correct CRC32 checksums.
 *
 * Output: extension/icons/icon{16,32,48,128}.png
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const zlib = require('zlib');

const ICONS_DIR = path.join(__dirname, '..', 'extension', 'icons');
fs.mkdirSync(ICONS_DIR, { recursive: true });

// ─── Colour palette ───────────────────────────────────────────────────────────

const BRAND_BG   = [0x00, 0x78, 0xd4]; // #0078d4 Microsoft blue
const BRAND_TEXT = [0xff, 0xff, 0xff]; // white
const ACCENT     = [0x00, 0x99, 0xff]; // lighter blue for gradient

// ─── Pure-JS PNG writer (no dependencies) ─────────────────────────────────────

function uint32BE(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(v >>> 0, 0);
  return b;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeB = Buffer.from(type, 'ascii');
  const crcB  = uint32BE(crc32(Buffer.concat([typeB, data])));
  return Buffer.concat([uint32BE(data.length), typeB, data, crcB]);
}

/**
 * Create a PNG Buffer from raw pixel data.
 * @param {number} width
 * @param {number} height
 * @param {Buffer} rgba  - width*height*4 bytes, RGBA
 */
function makePng(width, height, rgba) {
  // Signature
  const sig = Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);

  // IHDR
  const ihdrData = Buffer.concat([
    uint32BE(width), uint32BE(height),
    Buffer.from([8, 6, 0, 0, 0]), // 8-bit RGBA
  ]);
  const ihdr = pngChunk('IHDR', ihdrData);

  // IDAT: one filter byte (0 = None) per row, then RGBA pixels
  const raw = Buffer.allocUnsafe(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0; // filter
    for (let x = 0; x < width; x++) {
      const si = (y * width + x) * 4;
      const di = y * (1 + width * 4) + 1 + x * 4;
      raw[di]     = rgba[si];
      raw[di + 1] = rgba[si + 1];
      raw[di + 2] = rgba[si + 2];
      raw[di + 3] = rgba[si + 3];
    }
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  const idat = pngChunk('IDAT', compressed);
  const iend = pngChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([sig, ihdr, idat, iend]);
}

// ─── Icon drawing ─────────────────────────────────────────────────────────────

/**
 * Draw the "SL" logo icon at the given size.
 * Returns a Buffer of RGBA pixels (width*height*4).
 */
function drawIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);

  function setPixel(x, y, r, g, b, a) {
    if (x < 0 || x >= size || y < 0 || y >= size) return;
    const i = (y * size + x) * 4;
    rgba[i]     = r;
    rgba[i + 1] = g;
    rgba[i + 2] = b;
    rgba[i + 3] = a;
  }

  function fillRect(x0, y0, x1, y1, r, g, b, a) {
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++)
        setPixel(x, y, r, g, b, a);
  }

  // Rounded background
  const radius = Math.round(size * 0.18);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Corner check for rounded rect
      const inCorner = (
        (x < radius     && y < radius     && Math.hypot(x - radius,       y - radius)       > radius) ||
        (x >= size-radius && y < radius   && Math.hypot(x - (size-radius-1), y - radius)     > radius) ||
        (x < radius     && y >= size-radius && Math.hypot(x - radius,       y - (size-radius-1)) > radius) ||
        (x >= size-radius && y >= size-radius && Math.hypot(x - (size-radius-1), y - (size-radius-1)) > radius)
      );
      if (!inCorner) {
        // Simple vertical gradient: brand blue → accent
        const t  = y / size;
        const gr = Math.round(BRAND_BG[0] * (1 - t) + ACCENT[0] * t);
        const gg = Math.round(BRAND_BG[1] * (1 - t) + ACCENT[1] * t);
        const gb = Math.round(BRAND_BG[2] * (1 - t) + ACCENT[2] * t);
        setPixel(x, y, gr, gg, gb, 255);
      }
    }
  }

  // Draw "SL" text as simple pixel blocks (works at all sizes without a font)
  if (size >= 32) {
    drawLetterS(rgba, size);
    drawLetterL(rgba, size);
  } else {
    // At 16px just draw a bright dot cluster
    const cx = Math.floor(size / 2);
    const cy = Math.floor(size / 2);
    fillRect(cx - 3, cy - 3, cx + 3, cy + 3, 255, 255, 255, 255);
  }

  return rgba;
}

/** Draw "S" in the left half of the icon */
function drawLetterS(rgba, size) {
  const s = size;
  function px(x, y) {
    if (x < 0 || x >= s || y < 0 || y >= s) return;
    const i = (y * s + x) * 4;
    rgba[i] = rgba[i+1] = rgba[i+2] = 255; rgba[i+3] = 255;
  }
  // Scale factor
  const f  = s / 128;
  const x0 = Math.round(12 * f);
  const y0 = Math.round(24 * f);
  const w  = Math.round(44 * f);
  const h  = Math.round(80 * f);
  const t  = Math.max(1, Math.round(8 * f)); // stroke thickness

  // Top bar
  for (let x = x0; x < x0 + w; x++)
    for (let y = y0; y < y0 + t; y++) px(x, y);
  // Middle bar
  for (let x = x0; x < x0 + w; x++)
    for (let y = y0 + Math.round(h/2) - Math.round(t/2); y < y0 + Math.round(h/2) + Math.round(t/2); y++) px(x, y);
  // Bottom bar
  for (let x = x0; x < x0 + w; x++)
    for (let y = y0 + h - t; y < y0 + h; y++) px(x, y);
  // Top-left vertical
  for (let x = x0; x < x0 + t; x++)
    for (let y = y0; y < y0 + Math.round(h/2); y++) px(x, y);
  // Bottom-right vertical
  for (let x = x0 + w - t; x < x0 + w; x++)
    for (let y = y0 + Math.round(h/2); y < y0 + h; y++) px(x, y);
}

/** Draw "L" in the right half of the icon */
function drawLetterL(rgba, size) {
  const s = size;
  function px(x, y) {
    if (x < 0 || x >= s || y < 0 || y >= s) return;
    const i = (y * s + x) * 4;
    rgba[i] = rgba[i+1] = rgba[i+2] = 255; rgba[i+3] = 255;
  }
  const f  = s / 128;
  const x0 = Math.round(68 * f);
  const y0 = Math.round(24 * f);
  const w  = Math.round(44 * f);
  const h  = Math.round(80 * f);
  const t  = Math.max(1, Math.round(8 * f));

  // Vertical stroke
  for (let x = x0; x < x0 + t; x++)
    for (let y = y0; y < y0 + h; y++) px(x, y);
  // Bottom bar
  for (let x = x0; x < x0 + w; x++)
    for (let y = y0 + h - t; y < y0 + h; y++) px(x, y);
}

// ─── Generate all sizes ───────────────────────────────────────────────────────

const SIZES = [16, 32, 48, 128];

for (const size of SIZES) {
  const pixels = drawIcon(size);
  const png    = makePng(size, size, pixels);
  const dest   = path.join(ICONS_DIR, `icon${size}.png`);
  fs.writeFileSync(dest, png);
  console.log(`✓  icon${size}.png  (${png.length} bytes)`);
}

console.log('\nIcons written to extension/icons/');
