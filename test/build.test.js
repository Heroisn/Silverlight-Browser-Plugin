'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'));
}

function zipEntryNames(buffer) {
  const signature = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const eocd = buffer.lastIndexOf(signature);
  assert.notEqual(eocd, -1, 'ZIP end-of-central-directory record is missing');

  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const names = [];

  for (let index = 0; index < count; index++) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    names.push(buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8'));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}

test('manifests isolate rendering from the page world', () => {
  for (const manifestPath of [
    'extension/manifest.json',
    'extension/manifest-firefox.json',
  ]) {
    const manifest = readJson(manifestPath);
    assert.equal(manifest.content_scripts.length, 2);

    const mainWorld = manifest.content_scripts.find(item => item.world === 'MAIN');
    const isolatedWorld = manifest.content_scripts.find(
      item => item.world === 'ISOLATED'
    );

    assert.deepEqual(mainWorld.js, ['content/injected.js']);
    assert.deepEqual(isolatedWorld.js, [
      'content/xml-decoder.js',
      'content/xaml-parser.js',
      'content/xaml-renderer.js',
      'content/animation-engine.js',
      'content/content.js',
    ]);
    assert.equal(manifest.web_accessible_resources, undefined);
  }
});

test('browser packages contain only their target manifest', () => {
  const build = spawnSync(process.execPath, ['build.js'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(build.status, 0, build.stderr || build.stdout);

  const chromium = fs.readFileSync(
    path.join(ROOT, 'dist/silverlight-plugin-chromium.zip')
  );
  const firefox = fs.readFileSync(
    path.join(ROOT, 'dist/silverlight-plugin-firefox.zip')
  );

  for (const archive of [chromium, firefox]) {
    const names = zipEntryNames(archive);
    assert(names.includes('manifest.json'));
    assert(!names.includes('manifest-firefox.json'));
  }
});

test('unknown build targets fail instead of producing an empty success', () => {
  const result = spawnSync(process.execPath, ['build.js', 'safari'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unknown build target/);
});
