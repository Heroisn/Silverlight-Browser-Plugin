/**
 * Decode XML/XAML bytes using BOM, byte-pattern, HTTP charset, and XML
 * declaration hints. Windows-authored XAML and XPS parts commonly use UTF-16.
 */

(function (global) {
  'use strict';

  function normaliseEncoding(label) {
    const value = String(label || '').trim().replace(/^['"]|['"]$/g, '');
    if (!value) return '';
    const aliases = {
      utf16: 'utf-16le',
      'utf-16': 'utf-16le',
      unicode: 'utf-16le',
    };
    return aliases[value.toLowerCase()] || value;
  }

  function encodingFromContentType(contentType) {
    const match = /(?:^|;)\s*charset\s*=\s*([^;]+)/i.exec(
      String(contentType || '')
    );
    return match ? normaliseEncoding(match[1]) : '';
  }

  function sniffEncoding(bytes, contentType) {
    if (bytes.length >= 4) {
      if (bytes[0] === 0x00 && bytes[1] === 0x00 &&
          bytes[2] === 0xfe && bytes[3] === 0xff) {
        throw new Error('UTF-32 XML is not supported by this browser.');
      }
      if (bytes[0] === 0xff && bytes[1] === 0xfe &&
          bytes[2] === 0x00 && bytes[3] === 0x00) {
        throw new Error('UTF-32 XML is not supported by this browser.');
      }
    }

    if (bytes.length >= 3 &&
        bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      return 'utf-8';
    }
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
      return 'utf-16le';
    }
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      return 'utf-16be';
    }
    if (bytes.length >= 4 &&
        bytes[0] === 0x3c && bytes[1] === 0x00 &&
        bytes[2] === 0x3f && bytes[3] === 0x00) {
      return 'utf-16le';
    }
    if (bytes.length >= 4 &&
        bytes[0] === 0x00 && bytes[1] === 0x3c &&
        bytes[2] === 0x00 && bytes[3] === 0x3f) {
      return 'utf-16be';
    }

    const httpEncoding = encodingFromContentType(contentType);
    if (httpEncoding) return httpEncoding;

    const prefix = new TextDecoder('windows-1252').decode(
      bytes.subarray(0, Math.min(bytes.length, 512))
    );
    const declaration = /^<\?xml[^>]*\bencoding\s*=\s*(['"])([^'"]+)\1/i.exec(
      prefix
    );
    return normaliseEncoding(declaration && declaration[2]) || 'utf-8';
  }

  function decode(input, contentType) {
    const bytes = input instanceof Uint8Array
      ? input
      : new Uint8Array(input);
    const encoding = sniffEncoding(bytes, contentType);
    try {
      return new TextDecoder(encoding).decode(bytes);
    } catch {
      throw new Error(`Unsupported XML character encoding: ${encoding}`);
    }
  }

  global.XmlTextDecoder = {
    decode,
    sniffEncoding,
  };
})(
  typeof globalThis !== 'undefined' ? globalThis :
  typeof window !== 'undefined' ? window :
  typeof self !== 'undefined' ? self : this
);
