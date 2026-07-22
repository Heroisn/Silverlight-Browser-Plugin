/**
 * xps-reader.js — Pure-JavaScript XPS / OXPS package reader.
 *
 * XPS (XML Paper Specification) and OXPS (Open XPS) are ZIP archives
 * containing XAML-based page descriptions.  This module:
 *  1. Parses the ZIP file table (pure JS, no external dependencies)
 *  2. Extracts the fixed-document XAML structure
 *  3. Returns individual page XAML strings ready for XamlParser
 *
 * Format notes:
 *  • XPS  (.xps)  : ZIP + FixedDocumentSequence at /_rels/.rels → /Documents/1/FixedDoc.fdoc
 *  • OXPS (.oxps) : Same structure, slightly different MIME type in [Content_Types].xml
 *
 * PRIVACY: processes only the bytes of the file the user explicitly opened.
 * No data is sent anywhere.  No cookies, no external requests.
 *
 * Cross-platform — pure ArrayBuffer/DataView/DecompressionStream.
 * Works in Chrome, Chromium, Firefox, Edge, Opera on Windows, macOS and Linux.
 */

(function (global) {
  'use strict';

  // ─── Minimal ZIP parser ───────────────────────────────────────────────────

  // ZIP signatures
  const SIG_LOCAL  = 0x04034b50;  // Local file header
  const SIG_CDIR   = 0x02014b50;  // Central directory header
  const SIG_EOCD   = 0x06054b50;  // End of central directory
  const SIG_EOCD64 = 0x06064b50;  // ZIP64 EOCD

  function readUint16LE(view, offset) { return view.getUint16(offset, true); }
  function readUint32LE(view, offset) { return view.getUint32(offset, true); }

  /**
   * Locate the End of Central Directory record.
   * Searches backwards from the end of the buffer.
   */
  function findEOCD(view) {
    const maxScan = Math.min(view.byteLength, 65558); // 64KB + 22 bytes
    for (let i = view.byteLength - 22; i >= view.byteLength - maxScan; i--) {
      if (readUint32LE(view, i) === SIG_EOCD) return i;
    }
    throw new Error('ZIP: End of Central Directory not found — not a valid ZIP file.');
  }

  /**
   * Parse the central directory and return an array of entry descriptors.
   */
  function parseCentralDirectory(view) {
    const eocdOffset = findEOCD(view);

    const cdCount  = readUint16LE(view, eocdOffset + 10);
    const cdSize   = readUint32LE(view, eocdOffset + 12);
    const cdOffset = readUint32LE(view, eocdOffset + 16);

    const entries = [];
    let pos = cdOffset;
    const decoder = new TextDecoder('utf-8');

    for (let i = 0; i < cdCount; i++) {
      if (readUint32LE(view, pos) !== SIG_CDIR) break;

      const compression    = readUint16LE(view, pos + 10);
      const compressedSize = readUint32LE(view, pos + 20);
      const uncompSize     = readUint32LE(view, pos + 24);
      const nameLen        = readUint16LE(view, pos + 28);
      const extraLen       = readUint16LE(view, pos + 30);
      const commentLen     = readUint16LE(view, pos + 32);
      const localOffset    = readUint32LE(view, pos + 42);

      const nameBytes = new Uint8Array(view.buffer, view.byteOffset + pos + 46, nameLen);
      const name      = decoder.decode(nameBytes);

      entries.push({ name, compression, compressedSize, uncompSize, localOffset });

      pos += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  /**
   * Extract the raw bytes for a single entry.
   * Returns a Promise<Uint8Array>.
   */
  async function extractEntry(buffer, entry) {
    const view      = new DataView(buffer);
    const lhOffset  = entry.localOffset;

    if (readUint32LE(view, lhOffset) !== SIG_LOCAL) {
      throw new Error(`ZIP: Bad local header for "${entry.name}"`);
    }

    const nameLen    = readUint16LE(view, lhOffset + 26);
    const extraLen   = readUint16LE(view, lhOffset + 28);
    const dataOffset = lhOffset + 30 + nameLen + extraLen;

    const compressedBytes = new Uint8Array(buffer, dataOffset, entry.compressedSize);

    if (entry.compression === 0) {
      // Stored — no compression
      return compressedBytes.slice();
    }

    if (entry.compression === 8) {
      // DEFLATE — use DecompressionStream (supported in Chrome 80+, Firefox 113+, Edge 80+)
      if (typeof DecompressionStream === 'undefined') {
        throw new Error('DecompressionStream API not available in this browser version.');
      }
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      const reader = ds.readable.getReader();
      writer.write(compressedBytes);
      writer.close();

      const chunks = [];
      let totalLen = 0;
      let done = false;
      while (!done) {
        const { value, done: d } = await reader.read();
        done = d;
        if (value) { chunks.push(value); totalLen += value.length; }
      }
      const result = new Uint8Array(totalLen);
      let offset = 0;
      for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
      return result;
    }

    throw new Error(`ZIP: Unsupported compression method ${entry.compression} for "${entry.name}"`);
  }

  // ─── XPS-specific parsing ─────────────────────────────────────────────────

  /**
   * Parse an XPS/OXPS ArrayBuffer and return an ordered list of page XAML strings.
   *
   * @param {ArrayBuffer} buffer
   * @returns {Promise<{pages: string[], metadata: Object}>}
   */
  async function readXps(buffer) {
    const view    = new DataView(buffer);
    const entries = parseCentralDirectory(view);
    const decoder = new TextDecoder('utf-8');

    /** Extract a text file by its ZIP path (case-insensitive). */
    async function getText(path) {
      const normalised = path.replace(/^\//, '').toLowerCase();
      const entry = entries.find(e => e.name.toLowerCase() === normalised ||
                                      e.name.toLowerCase() === '/' + normalised);
      if (!entry) throw new Error(`XPS: file not found in package: ${sanitisePath(path)}`);
      const bytes = await extractEntry(buffer, entry);
      return decoder.decode(bytes);
    }

    /** Maximum length for XPS internal metadata strings. */
    const MAX_METADATA_LENGTH = 256;

    /**
     * Validate and return an internal XPS package path from untrusted XML.
     * Rejects absolute URLs with unsafe schemes (javascript:, data:, vbscript:)
     * and any path that would escape the package root (../../).
     * Also decodes URI-encoded sequences before checking for path traversal.
     */
    function sanitisePath(raw) {
      if (!raw) return '';
      let s = String(raw).trim();
      // Reject dangerous URL schemes before any decoding
      if (/^(javascript|data|vbscript|blob):/i.test(s)) return '';
      // Reject absolute HTTP/HTTPS — internal package paths must be relative
      if (/^https?:\/\//i.test(s)) return '';
      // Decode URI encoding so that %2e%2e%2f traversal is caught
      try { s = decodeURIComponent(s); } catch { return ''; }
      // Re-check after decoding
      if (/^(javascript|data|vbscript|blob):/i.test(s)) return '';
      // Reject path traversal beyond the package root
      const normalised = s.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\//, '');
      const parts = normalised.split('/');
      let depth = 0;
      for (const part of parts) {
        if (part === '..') { depth--; if (depth < 0) return ''; }
        else if (part !== '.') depth++;
      }
      return normalised;
    }

    /**
     * Strip HTML meta-characters from metadata strings so they are safe if
     * ever rendered in an HTML context.
     */
    function sanitiseMeta(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .slice(0, MAX_METADATA_LENGTH);
    }

    // ── Regex-based XML attribute extraction ─────────────────────────────────
    //
    // For the XPS manifest / relationship files we only need a handful of
    // specific attributes.  Using targeted regex extraction instead of
    // DOMParser avoids creating a tainted DOM from untrusted ZIP content,
    // eliminating XSS-through-DOM data-flow paths for these files.
    // The page XAML (which IS rendered) is handled separately by XamlParser.

    /** Escape special regex characters in a literal string. */
    function escapeRegex(str) {
      return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    /**
     * Extract all values of `attributeName` from XML elements whose tag
     * contains `elementName` (case-insensitive).
     * Returns sanitised path strings only.
     */
    function extractAttributes(xml, elementName, attributeName) {
      const results = [];
      const elemRe  = new RegExp(`<[^/!?]*${escapeRegex(elementName)}[^>]*>`, 'gi');
      const attrRe  = new RegExp(`${escapeRegex(attributeName)}="([^"]*)"`, 'i');
      let   match;
      while ((match = elemRe.exec(xml)) !== null) {
        const attrMatch = attrRe.exec(match[0]);
        if (attrMatch) {
          const val = sanitisePath(attrMatch[1]);
          if (val) results.push(val);
        }
      }
      return results;
    }

    /**
     * Extract a single XML text-content value for a given element tag name.
     * Returns sanitised metadata string.
     */
    function extractTextContent(xml, tagName) {
      const re = new RegExp(`<[^/!?]*:?${tagName}[^>]*>([^<]*)<`, 'i');
      const m  = re.exec(xml);
      return m ? sanitiseMeta(m[1]) : '';
    }

    // 1. Read relationships to find the FixedDocumentSequence
    let relsXml;
    try { relsXml = await getText('_rels/.rels'); }
    catch { throw new Error('XPS: cannot find _rels/.rels — not a valid XPS package'); }

    let fdsPath = null;

    // Extract Target attributes from Relationship elements
    const relTargets = extractAttributes(relsXml, 'Relationship', 'Target');
    for (const target of relTargets) {
      if (target.toLowerCase().endsWith('.fdseq') ||
          target.toLowerCase().includes('fixeddocseq')) {
        fdsPath = target;
        break;
      }
    }
    // Also check Type attributes to confirm FixedDocumentSequence relationships
    if (!fdsPath) {
      const typeRe = /Type="([^"]*FixedDocumentSequence[^"]*|[^"]*StartingPart[^"]*)"/gi;
      let m;
      while ((m = typeRe.exec(relsXml)) !== null) {
        // Find the sibling Target attribute in the same element
        const elemStart = relsXml.lastIndexOf('<', typeRe.lastIndex);
        const elemEnd   = relsXml.indexOf('>', typeRe.lastIndex);
        if (elemStart >= 0 && elemEnd >= 0) {
          const elemStr = relsXml.slice(elemStart, elemEnd + 1);
          const tm = /Target="([^"]+)"/.exec(elemStr);
          if (tm) { fdsPath = sanitisePath(tm[1]); break; }
        }
      }
    }

    if (!fdsPath) {
      // Fallback: look for FixedDocumentSequence by extension in ZIP
      const fdsEntry = entries.find(e =>
        e.name.toLowerCase().endsWith('.fdseq') ||
        e.name.toLowerCase().includes('fixeddocseq')
      );
      if (fdsEntry) fdsPath = fdsEntry.name;
    }

    if (!fdsPath) throw new Error('XPS: FixedDocumentSequence not found in package');

    // 2. Parse FixedDocumentSequence → get FixedDocument paths (regex extraction)
    const fdsXml  = await getText(fdsPath);
    const fdPaths = [];
    for (const src of extractAttributes(fdsXml, 'DocumentReference', 'Source')) {
      fdPaths.push(resolveXpsPath(fdsPath, src));
    }

    if (fdPaths.length === 0) {
      // Fallback: look for .fdoc files
      entries
        .filter(e => e.name.toLowerCase().endsWith('.fdoc'))
        .forEach(e => fdPaths.push(e.name));
    }

    // 3. For each FixedDocument, collect page paths (regex extraction)
    const pagePaths = [];
    for (const fdPath of fdPaths) {
      try {
        const fdXml = await getText(fdPath);
        for (const src of extractAttributes(fdXml, 'PageContent', 'Source')) {
          pagePaths.push(resolveXpsPath(fdPath, src));
        }
      } catch (e) {
        console.warn('[SilverlightPlugin] XPS: could not read FixedDocument', fdPath, e.message);
      }
    }

    if (pagePaths.length === 0) {
      // Last resort: collect all .fpage files
      entries
        .filter(e => e.name.toLowerCase().endsWith('.fpage'))
        .forEach(e => pagePaths.push(e.name));
    }

    // 4. Extract page XAML
    const pages = [];
    for (const pagePath of pagePaths) {
      try {
        const pageXaml = await getText(pagePath);
        pages.push(pageXaml);
      } catch (e) {
        console.warn('[SilverlightPlugin] XPS: could not read page', pagePath, e.message);
      }
    }

    // 5. Extract core document properties (regex extraction, metadata only)
    const metadata = {};
    try {
      const coreXml = await getText('docProps/core.xml');
      const title   = extractTextContent(coreXml, 'title');
      const creator = extractTextContent(coreXml, 'creator');
      if (title)   metadata.title   = title;
      if (creator) metadata.creator = creator;
    } catch { /* metadata is optional */ }

    return { pages, metadata };
  }

  /** Resolve an XPS internal path relative to a base path. */
  function resolveXpsPath(basePath, target) {
    if (!target) return '';
    if (target.startsWith('/')) return target.replace(/^\//, '');
    const baseDir = basePath.replace(/[^/]*$/, '');
    return (baseDir + target).replace(/\/\//g, '/');
  }

  // ─── Export ───────────────────────────────────────────────────────────────
  global.XpsReader = { readXps };

})(
  typeof globalThis !== 'undefined' ? globalThis :
  typeof window     !== 'undefined' ? window     :
  typeof self       !== 'undefined' ? self        : this
);
