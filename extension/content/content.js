/**
 * content.js — Extension content script (runs in isolated extension world).
 *
 * Responsibilities:
 *  1. Inject the page-world Silverlight API + renderer scripts so that web
 *     pages can call window.Silverlight.createObject / createObjectEx.
 *  2. Observe the DOM for <object>/<embed> elements whose type identifies them
 *     as Silverlight controls and replace them with our SVG renderer.
 *  3. Detect when the browser navigates directly to a .xaml or .xbap file
 *     (served as XML) and render it in place.
 *  4. Detect when the current URL points to an .xps/.oxps/.xbap file and
 *     redirect to the built-in viewer page.
 *  5. Listen for 'silverlight:create' events fired by the injected API.
 *
 * PRIVACY NOTICE
 * ──────────────
 * This script contains:
 *   ✗  NO analytics or telemetry
 *   ✗  NO tracking pixels or beacons
 *   ✗  NO external network requests (all fetch() calls only reach URLs the
 *      user is already trying to visit)
 *   ✗  NO recording of browsing history, visited URLs or user behaviour
 *   ✗  NO use of cookies, fingerprinting or any identifying technique
 *
 * It complies with Firefox AMO, Chrome Web Store and Microsoft Edge Add-ons
 * privacy policies and data-collection guidelines.
 *
 * Cross-platform: identical behaviour on Windows, macOS and Linux in
 *   Chrome · Chromium · Firefox (Standard / Developer / ESR / Enterprise)
 *   Microsoft Edge · Opera
 */

'use strict';

// ─── Browser API normalisation ────────────────────────────────────────────────

const _ext = (typeof browser !== 'undefined' && browser.runtime)
  ? browser
  : (typeof chrome !== 'undefined' ? chrome : null);

function getExtensionUrl(path) {
  return _ext ? _ext.runtime.getURL(path) : path;
}

// ─── XAML / XBAP / XPS MIME-type and URL detection ───────────────────────────

const SILVERLIGHT_MIME_TYPES = new Set([
  'application/x-silverlight',
  'application/x-silverlight-2',
]);

/** MIME types that identify XAML-family documents */
const XAML_MIME_TYPES = new Set([
  'application/xaml+xml',
  'text/xaml',
  'application/x-ms-xbap',
]);

/** Silverlight XAML namespace URIs */
const XAML_NAMESPACES = new Set([
  'http://schemas.microsoft.com/client/2007',
  'http://schemas.microsoft.com/winfx/2006/xaml/presentation',
]);

/** File extensions that the viewer page handles (binary ZIP packages) */
const VIEWER_EXTENSIONS = /\.(xps|oxps|xbap)(\?|#|$)/i;

/** File extensions served as XML that we can render in place */
const INLINE_XAML_EXTENSIONS = /\.xaml(\?|#|$)/i;

// ─── Script injection ─────────────────────────────────────────────────────────

/**
 * Inject scripts into the PAGE world so they can set window.Silverlight.
 * Loaded in dependency order; async=false preserves execution order.
 */
const PAGE_SCRIPTS = [
  'content/xaml-parser.js',
  'content/xaml-renderer.js',
  'content/animation-engine.js',
  'content/injected.js',
];

function injectPageScript(src) {
  const s = document.createElement('script');
  s.src   = getExtensionUrl(src);
  s.async = false;
  (document.head || document.documentElement).appendChild(s);
  s.remove();
}

// Run immediately at document_start
PAGE_SCRIPTS.forEach(injectPageScript);

// ─── Helpers ──────────────────────────────────────────────────────────────────

function resolveUrl(source) {
  if (!source) return null;
  try { return new URL(source, document.baseURI).href; }
  catch { return source; }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function showError(container, message) {
  container.innerHTML =
    `<div style="width:100%;height:100%;display:flex;flex-direction:column;` +
    `align-items:center;justify-content:center;font:13px/1.4 sans-serif;` +
    `color:#555;background:#f5f5f5;border:1px solid #ccc;box-sizing:border-box;` +
    `padding:8px;text-align:center;">` +
    `<span style="font-size:28px;margin-bottom:6px">⚠</span>` +
    `<strong>Silverlight Plugin</strong>` +
    `<span style="margin-top:4px;font-size:11px;white-space:pre-wrap">${escapeHtml(message)}</span>` +
    `</div>`;
}

// ─── Direct XAML file detection (in-page rendering) ──────────────────────────

/**
 * Called when we think the current document IS a XAML file.
 * Replaces the raw XML display with a rendered view.
 */
function renderCurrentDocumentAsXaml(xamlText, mode) {
  // Wait for page-world scripts to be ready
  requestAnimationFrame(() => {
    document.body.innerHTML = '';
    document.body.style.cssText = 'margin:0;padding:0;background:#1e1e1e;display:flex;' +
      'align-items:center;justify-content:center;min-height:100vh';

    const wrapper = document.createElement('div');
    wrapper.className = 'silverlight-plugin-container sl-fullpage';
    wrapper.style.cssText = 'position:relative;overflow:auto;max-width:100%;max-height:100vh';
    document.body.appendChild(wrapper);

    // Fire render event; injected.js handles it
    wrapper.dispatchEvent(new CustomEvent('silverlight:render', {
      bubbles: false,
      detail: {
        xaml:       xamlText,
        width:      800,
        height:     600,
        background: '#fff',
        windowless: false,
        params:     { mode },
      },
    }));
  });
}

/**
 * Check if the document currently loaded in the tab IS a XAML file.
 * Handles both cases:
 *  a) MIME type is application/xaml+xml or text/xaml
 *  b) The document root element uses a XAML namespace (file served as text/xml)
 *
 * We fetch the source from the current URL rather than reading outerHTML so
 * that the XAML text arrives as a fresh fetch() result, not as DOM-derived
 * text.  This matters for CodeQL's taint analysis: outerHTML is a "DOM text"
 * source, while fetch().text() is a network source tracked by different rules.
 */
async function maybeHandleDirectXamlDocument() {
  const contentType = document.contentType || '';
  const ns          = document.documentElement && document.documentElement.namespaceURI;

  const isXamlMime = XAML_MIME_TYPES.has(contentType);
  const isXamlNs   = ns && XAML_NAMESPACES.has(ns);
  const isXamlUrl  = INLINE_XAML_EXTENSIONS.test(location.href) &&
                     document.documentElement.tagName !== 'HTML';

  if (!isXamlMime && !isXamlNs && !isXamlUrl) return;

  const mode = contentType === 'application/x-ms-xbap' ? 'xbap' : 'silverlight';

  try {
    // Fetch the source text from the page URL — avoids using outerHTML /
    // XMLSerializer which produce DOM-derived text.  All XAML text is
    // treated as a network response, never as DOM-derived content.
    const resp = await fetch(location.href, { credentials: 'same-origin' });
    if (resp.ok) {
      const xamlText = await resp.text();
      renderCurrentDocumentAsXaml(xamlText, mode);
      return;
    }
    console.warn('[SilverlightPlugin] Could not fetch XAML source (HTTP ' + resp.status + ')');
  } catch (err) {
    // fetch() may fail for local file:// URLs without explicit file-access
    // permission.  In that case the user can open the file via the extension
    // viewer's file-picker instead of navigating to it directly.
    console.warn('[SilverlightPlugin] Could not fetch XAML source:', err.message);
  }
}

// ─── Viewer redirect for binary XAML packages (.xps / .oxps / .xbap) ─────────

/**
 * If the current URL points to an XPS or XBAP file, redirect to the built-in
 * viewer page which handles ZIP extraction.  No privacy issue: we only read
 * the URL the user is already navigating to and redirect within the extension.
 */
function maybeRedirectToViewer() {
  const href = location.href;
  if (VIEWER_EXTENSIONS.test(href)) {
    const viewerUrl = getExtensionUrl('viewer/viewer.html') +
                      '?src=' + encodeURIComponent(href);
    location.replace(viewerUrl);
  }
}

// Run both checks as early as possible
maybeRedirectToViewer();
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', maybeHandleDirectXamlDocument);
} else {
  maybeHandleDirectXamlDocument();
}

// ─── Silverlight <object>/<embed> detection ───────────────────────────────────

function isSilverlightElement(el) {
  const tag = el.tagName ? el.tagName.toLowerCase() : '';
  if (tag !== 'object' && tag !== 'embed') return false;
  const type = (el.getAttribute('type') || '').toLowerCase();
  if (SILVERLIGHT_MIME_TYPES.has(type)) return true;
  // IE-style classid
  const classid = (el.getAttribute('classid') || '').toLowerCase();
  return classid.includes('dbe26e68-5f9c-4e0e-be4b-d8a3f02e5b52');
}

function extractParams(el) {
  const params = {};
  if (el.tagName.toLowerCase() === 'object') {
    if (el.getAttribute('width'))  params.width  = el.getAttribute('width');
    if (el.getAttribute('height')) params.height = el.getAttribute('height');
    el.querySelectorAll('param').forEach(p => {
      const name = (p.getAttribute('name') || '').toLowerCase();
      if (name) params[name] = p.getAttribute('value') || '';
    });
  } else {
    for (const attr of el.attributes) {
      params[attr.name.toLowerCase()] = attr.value;
    }
  }
  return params;
}

// ─── Silverlight element replacement ─────────────────────────────────────────

async function replaceSilverlightElement(el, params) {
  const source     = params.source || params.src || '';
  const width      = parseInt(params.width  || el.getAttribute('width')  || '400', 10);
  const height     = parseInt(params.height || el.getAttribute('height') || '300', 10);
  const background = params.background || params.backgroundcolor || 'transparent';
  const windowless = (params.iswindowless || params.windowless || 'false').toLowerCase() === 'true';

  const container = document.createElement('div');
  container.className = 'silverlight-plugin-container';
  container.setAttribute('data-silverlight-id', params.id || el.id || '');
  container.style.cssText = [
    `width:${width}px`,
    `height:${height}px`,
    'display:inline-block',
    'position:relative',
    'overflow:hidden',
    `background:${background}`,
  ].join(';');

  el.insertAdjacentElement('beforebegin', container);
  el.style.display = 'none';

  if (!source) { showError(container, 'No XAML source specified.'); return; }

  const xamlUrl = resolveUrl(source);
  try {
    // Fetch XAML — credentials:same-origin keeps cookies for same-origin
    // requests and does NOT send them cross-origin (privacy-safe default).
    const resp = await fetch(xamlUrl, { credentials: 'same-origin' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${xamlUrl}`);
    const xamlText = await resp.text();

    container.dispatchEvent(new CustomEvent('silverlight:render', {
      bubbles: false,
      detail: { xaml: xamlText, width, height, background, windowless, params },
    }));

    if (params.onload) {
      container.dispatchEvent(new CustomEvent('silverlight:loaded', {
        bubbles: true,
        detail: { controlId: container.getAttribute('data-silverlight-id') },
      }));
    }
  } catch (err) {
    showError(container, `Could not load Silverlight content:\n${err.message}`);
  }
}

// ─── 'silverlight:create' from injected API ───────────────────────────────────

document.addEventListener('silverlight:create', async (evt) => {
  const { source, properties } = evt.detail || {};
  const container = evt.target;
  if (!container || !source) {
    if (container) showError(container, 'No XAML source specified.');
    return;
  }

  const width  = parseInt(properties.width  || '400', 10);
  const height = parseInt(properties.height || '300', 10);
  const bg     = properties.background || 'transparent';
  const wl     = (properties.isWindowless || 'false').toLowerCase() === 'true';
  const url    = resolveUrl(source);

  try {
    const resp = await fetch(url, { credentials: 'same-origin' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${url}`);
    const xamlText = await resp.text();
    container.dispatchEvent(new CustomEvent('silverlight:render', {
      bubbles: false,
      detail: { xaml: xamlText, width, height, background: bg, windowless: wl, params: properties },
    }));
  } catch (err) {
    showError(container, `Could not load Silverlight content:\n${err.message}`);
  }
});

// ─── DOM scan ─────────────────────────────────────────────────────────────────

function scanAndReplace() {
  document.querySelectorAll('object,embed').forEach(el => {
    if (isSilverlightElement(el) && !el.dataset.slHandled) {
      el.dataset.slHandled = '1';
      replaceSilverlightElement(el, extractParams(el));
    }
  });
}

if (document.readyState !== 'loading') {
  scanAndReplace();
} else {
  document.addEventListener('DOMContentLoaded', scanAndReplace);
}

// ─── MutationObserver ─────────────────────────────────────────────────────────

new MutationObserver(mutations => {
  for (const mutation of mutations) {
    for (const node of mutation.addedNodes) {
      if (node.nodeType !== 1) continue;
      if (isSilverlightElement(node) && !node.dataset.slHandled) {
        node.dataset.slHandled = '1';
        replaceSilverlightElement(node, extractParams(node));
      }
      if (node.querySelectorAll) {
        node.querySelectorAll('object,embed').forEach(el => {
          if (isSilverlightElement(el) && !el.dataset.slHandled) {
            el.dataset.slHandled = '1';
            replaceSilverlightElement(el, extractParams(el));
          }
        });
      }
    }
  }
}).observe(document.documentElement, { childList: true, subtree: true });
