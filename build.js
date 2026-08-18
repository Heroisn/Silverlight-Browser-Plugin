/**
 * build.js — packages the extension for each browser / platform combination.
 *
 * Usage:
 *   node build.js           — build all targets
 *   node build.js chrome    — build Chromium (Chrome + Chromium + Edge + Opera)
 *   node build.js firefox   — build Firefox (all editions)
 *
 * Output:
 *   dist/silverlight-plugin-chromium.zip   (Chrome, Chromium, Edge, Opera)
 *   dist/silverlight-plugin-firefox.zip   (Firefox all editions)
 *
 * PRIVACY: no npm dependencies that phone home, no analytics scripts embedded.
 * Uses only Node.js built-ins: fs, path, zlib, crypto.
 */

'use strict';

const fs      = require('fs');
const path    = require('path');
const zlib    = require('zlib');

const ROOT      = __dirname;
const EXT_DIR   = path.join(ROOT, 'extension');
const DIST_DIR  = path.join(ROOT, 'dist');

// ─── Minimal ZIP builder ──────────────────────────────────────────────────────

function uint16LE(v) { const b = Buffer.allocUnsafe(2); b.writeUInt16LE(v & 0xffff, 0); return b; }
function uint32LE(v) { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(v >>> 0,    0); return b; }

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(fileMap) {
  // fileMap: { 'path/in/zip': Buffer }
  const localParts = [];
  const cdParts    = [];
  let   offset     = 0;

  for (const [name, content] of Object.entries(fileMap)) {
    const nameBytes  = Buffer.from(name, 'utf8');
    const compressed = zlib.deflateRawSync(content, { level: 6 });
    const crc        = crc32(content);
    const useStore   = compressed.length >= content.length;
    const data       = useStore ? content : compressed;
    const method     = useStore ? 0 : 8;

    // Local file header
    const localHeader = Buffer.concat([
      Buffer.from([0x50,0x4b,0x03,0x04]),    // signature
      uint16LE(20),                           // version needed
      uint16LE(0),                            // flags
      uint16LE(method),                       // compression
      uint16LE(0), uint16LE(0),               // mod time, mod date
      uint32LE(crc),
      uint32LE(data.length),
      uint32LE(content.length),
      uint16LE(nameBytes.length),
      uint16LE(0),                            // extra length
      nameBytes,
    ]);

    localParts.push(localHeader, data);

    // Central directory entry
    const cdEntry = Buffer.concat([
      Buffer.from([0x50,0x4b,0x01,0x02]),    // signature
      uint16LE(20), uint16LE(20),             // version made, needed
      uint16LE(0),                            // flags
      uint16LE(method),
      uint16LE(0), uint16LE(0),               // mod time, date
      uint32LE(crc),
      uint32LE(data.length),
      uint32LE(content.length),
      uint16LE(nameBytes.length),
      uint16LE(0), uint16LE(0),               // extra, comment lengths
      uint16LE(0), uint16LE(0),               // disk start, int attribs
      uint32LE(0),                            // ext attribs
      uint32LE(offset),
      nameBytes,
    ]);
    cdParts.push(cdEntry);

    offset += localHeader.length + data.length;
  }

  const cd     = Buffer.concat(cdParts);
  const eocd   = Buffer.concat([
    Buffer.from([0x50,0x4b,0x05,0x06]),      // signature
    uint16LE(0), uint16LE(0),                // disk numbers
    uint16LE(cdParts.length),
    uint16LE(cdParts.length),
    uint32LE(cd.length),
    uint32LE(offset),
    uint16LE(0),                             // comment length
  ]);

  return Buffer.concat([...localParts, cd, eocd]);
}

// ─── File collection ──────────────────────────────────────────────────────────

function collectFiles(dir, base) {
  base = base || dir;
  const result = {};
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel  = path.relative(base, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      Object.assign(result, collectFiles(full, base));
    } else {
      result[rel] = fs.readFileSync(full);
    }
  }
  return result;
}

// ─── Build targets ────────────────────────────────────────────────────────────

function buildChromium() {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  console.log('Building Chromium package (Chrome / Edge / Opera)…');
  const files = collectFiles(EXT_DIR);
  // Remove Firefox-only manifest
  delete files['manifest-firefox.json'];
  const zip  = buildZip(files);
  const dest = path.join(DIST_DIR, 'silverlight-plugin-chromium.zip');
  fs.writeFileSync(dest, zip);
  console.log(`  ✓  ${dest}  (${(zip.length / 1024).toFixed(1)} KB)`);
}

function buildFirefox() {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  console.log('Building Firefox package (Standard / Developer / ESR / Enterprise)…');
  const files = collectFiles(EXT_DIR);
  // Replace manifest with Firefox version
  const ffManifest = files['manifest-firefox.json'];
  if (!ffManifest) throw new Error('manifest-firefox.json not found');
  delete files['manifest-firefox.json'];
  files['manifest.json'] = ffManifest;
  const zip  = buildZip(files);
  const dest = path.join(DIST_DIR, 'silverlight-plugin-firefox.zip');
  fs.writeFileSync(dest, zip);
  console.log(`  ✓  ${dest}  (${(zip.length / 1024).toFixed(1)} KB)`);
}

// ─── Entry point ─────────────────────────────────────────────────────────────

function main(args) {
  const target = ((args && args[0]) || 'all').toLowerCase();
  const validTargets = new Set(['all', 'chrome', 'chromium', 'edge', 'firefox']);
  if (!validTargets.has(target)) {
    throw new Error(
      `Unknown build target "${target}". Use all, chrome, chromium, edge, or firefox.`
    );
  }

  // Generate icons first if missing
  const iconPath = path.join(EXT_DIR, 'icons', 'icon16.png');
  if (!fs.existsSync(iconPath)) {
    console.log('Icons missing — generating…');
    require('./scripts/generate-icons');
  }

  if (target === 'all' ||
      target === 'chrome' ||
      target === 'chromium' ||
      target === 'edge') {
    buildChromium();
  }
  if (target === 'all' || target === 'firefox') {
    buildFirefox();
  }

  console.log('\nDone. Load the unpacked extension from the extension/ folder in your browser.');
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {
  buildZip,
  buildChromium,
  buildFirefox,
  collectFiles,
  main,
};
