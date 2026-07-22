/**
 * content.js — Extension content script (runs in isolated extension world).
 *
 * Responsibilities:
 *  1. Inject the page-world Silverlight API script so that web pages can call
 *     window.Silverlight.createObject / createObjectEx.
 *  2. Observe the DOM for <object> / <embed> elements whose MIME type identifies
 *     them as Silverlight controls.
 *  3. Listen for 'silverlight:create' custom events fired by the injected API.
 *  4. Fetch XAML source files, parse them and render them as SVG inside the host
 *     element.
 */

'use strict';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getExtensionUrl(path) {
  if (typeof chrome !== 'undefined' && chrome.runtime) {
    return chrome.runtime.getURL(path);
  }
  if (typeof browser !== 'undefined' && browser.runtime) {
    return browser.runtime.getURL(path);
  }
  return path;
}

// ─── Script injection ─────────────────────────────────────────────────────────

/**
 * Inject a <script> tag into the page so the scripts run in the PAGE world
 * (not the isolated extension world) and can override window.Silverlight.
 * Each script is injected once, in dependency order.
 */
const PAGE_SCRIPTS = [
  'content/xaml-parser.js',
  'content/xaml-renderer.js',
  'content/animation-engine.js',
  'content/injected.js',
];

function injectPageScript(src) {
  const s = document.createElement('script');
  s.src = getExtensionUrl(src);
  s.async = false;
  (document.head || document.documentElement).appendChild(s);
  s.remove(); // clean up after execution
}

// Inject all page scripts immediately (document_start)
PAGE_SCRIPTS.forEach(injectPageScript);

// ─── DOM scanning ─────────────────────────────────────────────────────────────

const SILVERLIGHT_MIME_TYPES = new Set([
  'application/x-silverlight',
  'application/x-silverlight-2',
]);

/**
 * Returns true if the element is a Silverlight <object> or <embed>.
 */
function isSilverlightElement(el) {
  const tag = el.tagName ? el.tagName.toLowerCase() : '';
  if (tag === 'object' || tag === 'embed') {
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (SILVERLIGHT_MIME_TYPES.has(type)) return true;
    // Also check classid (IE-style)
    const classid = (el.getAttribute('classid') || '').toLowerCase();
    if (classid.includes('dbe26e68-5f9c-4e0e-be4b-d8a3f02e5b52')) return true;
  }
  return false;
}

/**
 * Extract Silverlight parameters from an <object> or <embed> element.
 * Returns a plain object with all param names (lowercased) as keys.
 */
function extractParams(el) {
  const params = {};
  const tag = el.tagName.toLowerCase();

  if (tag === 'object') {
    // Width/height live on the element itself
    if (el.getAttribute('width')) params.width = el.getAttribute('width');
    if (el.getAttribute('height')) params.height = el.getAttribute('height');
    // <param> child elements
    el.querySelectorAll('param').forEach(p => {
      const name = (p.getAttribute('name') || '').toLowerCase();
      const value = p.getAttribute('value') || '';
      if (name) params[name] = value;
    });
  } else {
    // <embed> — everything is an attribute
    for (const attr of el.attributes) {
      params[attr.name.toLowerCase()] = attr.value;
    }
  }

  return params;
}

// ─── XAML loading & rendering ─────────────────────────────────────────────────

/**
 * Resolve a source URL relative to the current page.
 */
function resolveUrl(source) {
  if (!source) return null;
  try {
    return new URL(source, document.baseURI).href;
  } catch {
    return source;
  }
}

/**
 * Replace a Silverlight DOM element with our rendered SVG.
 */
async function replaceSilverlightElement(el, params, hostElement) {
  const source = params.source || params.src || '';
  const width = parseInt(params.width || el.getAttribute('width') || '400', 10);
  const height = parseInt(params.height || el.getAttribute('height') || '300', 10);
  const background = params.background || params.backgroundcolor || 'transparent';
  const windowless = (params.iswindowless || params.windowless || 'false').toLowerCase() === 'true';

  // Create wrapper that takes the same space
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

  // Insert before the original element, then hide it
  el.insertAdjacentElement('beforebegin', container);
  el.style.display = 'none';

  if (!source) {
    showError(container, 'No XAML source specified.');
    return;
  }

  const xamlUrl = resolveUrl(source);

  try {
    const response = await fetch(xamlUrl, { credentials: 'same-origin' });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${xamlUrl}`);
    const xamlText = await response.text();

    // Parsing and rendering happen in the page world (injected scripts).
    // We fire a custom event on the container so the injected script renders
    // into it.  The injected script sets container.__slRendered = true when done.
    container.dispatchEvent(new CustomEvent('silverlight:render', {
      bubbles: false,
      detail: {
        xaml: xamlText,
        width,
        height,
        background,
        windowless,
        params,
      },
    }));

    // Signal onLoad if a JS handler name was given
    const onLoadName = params.onload || '';
    if (onLoadName) {
      container.dispatchEvent(new CustomEvent('silverlight:loaded', {
        bubbles: true,
        detail: { controlId: container.getAttribute('data-silverlight-id') },
      }));
    }
  } catch (err) {
    showError(container, `Could not load Silverlight application:\n${err.message}`);
  }
}

function showError(container, message) {
  container.innerHTML = `
    <div style="
      width:100%;height:100%;
      display:flex;flex-direction:column;
      align-items:center;justify-content:center;
      font:13px/1.4 sans-serif;color:#555;
      background:#f5f5f5;border:1px solid #ccc;
      box-sizing:border-box;padding:8px;text-align:center;">
      <span style="font-size:28px;margin-bottom:6px">⚠</span>
      <strong>Silverlight Plugin</strong>
      <span style="margin-top:4px;font-size:11px;white-space:pre-wrap">${escapeHtml(message)}</span>
    </div>`;
}

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ─── Event listener for programmatic creation ─────────────────────────────────

document.addEventListener('silverlight:create', async (evt) => {
  const { source, id, properties, parentElementSelector } = evt.detail || {};
  const width  = parseInt(properties.width  || '400', 10);
  const height = parseInt(properties.height || '300', 10);
  const background = properties.background || 'transparent';

  // Find the host element that the injected script appended the wrapper to.
  // The injected script stores the wrapper element reference in the event.
  const container = evt.target;
  if (!container) return;

  if (!source) {
    showError(container, 'No XAML source specified.');
    return;
  }

  const xamlUrl = resolveUrl(source);

  try {
    const response = await fetch(xamlUrl, { credentials: 'same-origin' });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${xamlUrl}`);
    const xamlText = await response.text();

    container.dispatchEvent(new CustomEvent('silverlight:render', {
      bubbles: false,
      detail: {
        xaml: xamlText,
        width,
        height,
        background,
        windowless: (properties.isWindowless || 'false').toLowerCase() === 'true',
        params: properties,
      },
    }));
  } catch (err) {
    showError(container, `Could not load Silverlight application:\n${err.message}`);
  }
});

// ─── Scan existing DOM ────────────────────────────────────────────────────────

function scanAndReplace() {
  document.querySelectorAll('object,embed').forEach(el => {
    if (isSilverlightElement(el) && !el.dataset.slHandled) {
      el.dataset.slHandled = '1';
      const params = extractParams(el);
      replaceSilverlightElement(el, params, el.parentElement);
    }
  });
}

// Scan now (document_start — head may not exist yet; retry on DOMContentLoaded)
if (document.readyState !== 'loading') {
  scanAndReplace();
} else {
  document.addEventListener('DOMContentLoaded', scanAndReplace);
}

// ─── MutationObserver for dynamically-added Silverlight elements ──────────────

const observer = new MutationObserver(mutations => {
  for (const mutation of mutations) {
    for (const node of mutation.addedNodes) {
      if (node.nodeType !== 1) continue;
      if (isSilverlightElement(node) && !node.dataset.slHandled) {
        node.dataset.slHandled = '1';
        const params = extractParams(node);
        replaceSilverlightElement(node, params, node.parentElement);
      }
      // Also check descendants
      if (node.querySelectorAll) {
        node.querySelectorAll('object,embed').forEach(el => {
          if (isSilverlightElement(el) && !el.dataset.slHandled) {
            el.dataset.slHandled = '1';
            const params = extractParams(el);
            replaceSilverlightElement(el, params, el.parentElement);
          }
        });
      }
    }
  }
});

observer.observe(document.documentElement, { childList: true, subtree: true });
