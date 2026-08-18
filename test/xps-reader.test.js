'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { buildZip } = require('../build');
require('../extension/content/xml-decoder');
require('../extension/content/xps-reader');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk' +
  'YAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

function toArrayBuffer(buffer) {
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength
  );
}

function createXps() {
  return buildZip({
    '_rels/.rels': Buffer.from(
      '<?xml version="1.0"?>' +
      '<Relationships>' +
      '<Relationship Type="FixedDocumentSequence" ' +
      'Target="/Documents/1/FixedDocSeq.fdseq"/>' +
      '</Relationships>'
    ),
    'Documents/1/FixedDocSeq.fdseq': Buffer.from(
      '<FixedDocumentSequence>' +
      '<DocumentReference Source="FixedDoc.fdoc"/>' +
      '</FixedDocumentSequence>'
    ),
    'Documents/1/FixedDoc.fdoc': Buffer.from(
      '<FixedDocument>' +
      '<PageContent Source="Pages/1.fpage"/>' +
      '</FixedDocument>'
    ),
    'Documents/1/Pages/1.fpage': Buffer.from(
      '<FixedPage xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" ' +
      'Width="200" Height="100">' +
      '<Glyphs OriginX="8" OriginY="20" FontRenderingEmSize="12" ' +
      'UnicodeString="Hello XPS"/>' +
      '<Path Data="M 0,0 L 20,0 20,20 0,20 Z">' +
      '<Path.Fill><ImageBrush ImageSource="../Resources/image.png"/></Path.Fill>' +
      '</Path>' +
      '</FixedPage>'
    ),
    'Documents/1/Resources/image.png': PNG,
    'docProps/core.xml': Buffer.from(
      '<cp:coreProperties xmlns:cp="urn:test" xmlns:dc="urn:dc">' +
      '<dc:title>Fixture document</dc:title>' +
      '</cp:coreProperties>'
    ),
  });
}

function utf16LeXml(value) {
  return Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(value, 'utf16le'),
  ]);
}

test('XPS reader returns ordered pages and package-scoped image URLs', async () => {
  const buffer = toArrayBuffer(createXps());
  assert.equal(globalThis.XpsReader.isXps(buffer), true);
  const result = await globalThis.XpsReader.readXps(buffer);

  assert.equal(result.pages.length, 1);
  assert.equal(result.pages[0].path, 'Documents/1/Pages/1.fpage');
  assert.match(result.pages[0].xaml, /Hello XPS/);
  assert.equal(result.metadata.title, 'Fixture document');

  const imageUrl = result.pages[0].resolveResource('../Resources/image.png');
  assert.match(imageUrl, /^blob:/);
  assert.equal(
    result.pages[0].resolveResource('../../../../outside.png'),
    ''
  );

  const imageBytes = Buffer.from(await (await fetch(imageUrl)).arrayBuffer());
  assert.deepEqual(imageBytes, PNG);
  result.dispose();
});

test('XPS reader rejects malformed archives', async () => {
  assert.equal(globalThis.XpsReader.isXps(new ArrayBuffer(8)), false);
  await assert.rejects(
    globalThis.XpsReader.readXps(new ArrayBuffer(8)),
    /too small/
  );
});

test('XPS reader decodes UTF-16 XML parts', async () => {
  const archive = buildZip({
    '_rels/.rels': Buffer.from(
      '<Relationships><Relationship Type="FixedDocumentSequence" ' +
      'Target="/Document.fdseq"/></Relationships>'
    ),
    'Document.fdseq': Buffer.from(
      '<FixedDocumentSequence><DocumentReference Source="Document.fdoc"/>' +
      '</FixedDocumentSequence>'
    ),
    'Document.fdoc': Buffer.from(
      '<FixedDocument><PageContent Source="Page.fpage"/></FixedDocument>'
    ),
    'Page.fpage': utf16LeXml(
      '<?xml version="1.0" encoding="utf-16"?>' +
      '<FixedPage xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation">' +
      '<Glyphs UnicodeString="UTF-16 works"/></FixedPage>'
    ),
  });

  const result = await globalThis.XpsReader.readXps(toArrayBuffer(archive));
  assert.match(result.pages[0].xaml, /UTF-16 works/);
  result.dispose();
});
