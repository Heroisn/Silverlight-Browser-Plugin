/**
 * viewer.js — Logic for the Silverlight XAML Viewer page.
 *
 * Handles:
 *  • Loading XAML/XBAP/XPS/OXPS from a URL (passed via ?src= query param)
 *  • Opening local files via the file picker or drag-and-drop
 *  • Rendering each type using XamlParser + XamlRenderer + AnimationEngine
 *  • Multi-page navigation for XPS documents
 *  • Zoom control
 *
 * PRIVACY NOTICE
 * ──────────────
 * This script makes NO external network requests other than fetching the file
 * the user explicitly asked to open.  It does NOT record any URLs, file names,
 * user activity or any other data.  No analytics, no telemetry, no cookies.
 *
 * Runs entirely inside the extension's viewer page (chrome-extension:// origin).
 */

'use strict';

// ─── State ────────────────────────────────────────────────────────────────────

let   currentPages      = [];   // { xaml, options } records
let   currentPageIndex  = 0;
let   currentZoom       = 1.0;
let   animationEngines  = [];   // AnimationEngine instances for current page
let   currentMetadata   = {};
let   currentDispose    = null;

const MAX_TEXT_BYTES = 10 * 1024 * 1024;
const MAX_PACKAGE_BYTES = 256 * 1024 * 1024;
const XAP_MESSAGE =
  'Compiled Silverlight 2-5 applications (.xap/.NET assemblies) cannot run ' +
  'in modern browsers. Rebuild the application for a web runtime such as ' +
  'OpenSilver/WebAssembly.';

// ─── DOM refs ─────────────────────────────────────────────────────────────────

const urlInput      = document.getElementById('url-input');
const loadBtn       = document.getElementById('load-btn');
const fileInput     = document.getElementById('file-input');
const prevPage      = document.getElementById('prev-page');
const nextPage      = document.getElementById('next-page');
const pageIndicator = document.getElementById('page-indicator');
const zoomIn        = document.getElementById('zoom-in');
const zoomOut       = document.getElementById('zoom-out');
const zoomFit       = document.getElementById('zoom-fit');
const zoomLabel     = document.getElementById('zoom-label');
const dropOverlay   = document.getElementById('drop-overlay');
const welcome       = document.getElementById('welcome');
const errorPanel    = document.getElementById('error-panel');
const errorMsg      = document.getElementById('error-message');
const errorDismiss  = document.getElementById('error-dismiss');
const loadingPanel  = document.getElementById('loading-panel');
const loadingMsg    = document.getElementById('loading-message');
const renderHost    = document.getElementById('render-host');

// ─── File-type detection ─────────────────────────────────────────────────────

function detectType(nameOrUrl) {
  const lower = (nameOrUrl || '').toLowerCase().split(/[?#]/, 1)[0];
  if (lower.endsWith('.xps') || lower.endsWith('.oxps')) return 'xps';
  if (lower.endsWith('.xbap'))  return 'xbap';
  if (lower.endsWith('.xap'))   return 'xap';
  if (lower.endsWith('.xaml'))  return 'xaml';
  return 'xaml'; // default to XAML
}

// ─── UI helpers ───────────────────────────────────────────────────────────────

function showWelcome() {
  welcome.hidden     = false;
  errorPanel.hidden  = true;
  loadingPanel.hidden= true;
  renderHost.hidden  = true;
}

function showLoading(msg) {
  welcome.hidden      = true;
  errorPanel.hidden   = true;
  loadingPanel.hidden = false;
  renderHost.hidden   = true;
  loadingMsg.textContent = msg || 'Loading…';
}

function showError(msg) {
  welcome.hidden      = true;
  loadingPanel.hidden = true;
  renderHost.hidden   = true;
  errorPanel.hidden   = false;
  errorMsg.textContent = msg;
}

function showRender() {
  welcome.hidden      = true;
  errorPanel.hidden   = true;
  loadingPanel.hidden = true;
  renderHost.hidden   = false;
}

function updatePageNav() {
  const total = currentPages.length;
  pageIndicator.textContent = total > 1
    ? `${currentPageIndex + 1} / ${total}`
    : total === 1 ? '1 / 1' : '—';
  prevPage.disabled = currentPageIndex <= 0;
  nextPage.disabled = currentPageIndex >= total - 1;
}

function updateZoomLabel() {
  zoomLabel.textContent = Math.round(currentZoom * 100) + '%';
}

function stopAnimations() {
  for (const engine of animationEngines) {
    for (const name of Array.from(engine._storyboards.keys())) {
      engine.stop(name);
    }
  }
  animationEngines = [];
}

function disposeCurrentDocument() {
  stopAnimations();
  if (currentDispose) {
    currentDispose();
    currentDispose = null;
  }
}

function safeDimension(value, fallback) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) && number > 0
    ? Math.min(number, 16384)
    : fallback;
}

function setSinglePage(xaml, options) {
  disposeCurrentDocument();
  currentPages = [{ xaml, options: options || {} }];
  currentPageIndex = 0;
  updatePageNav();
  renderCurrentPage();
}

// ─── Rendering ───────────────────────────────────────────────────────────────

/**
 * Render a single XAML string into #render-host.
 */
function renderXaml(xamlText, opts) {
  opts = opts || {};

  stopAnimations();
  renderHost.replaceChildren();

  try {
    const parser   = new XamlParser({ mode: opts.mode || 'silverlight' });
    const tree     = parser.parse(xamlText);

    // Determine dimensions from root element or defaults
    const rootProps = tree.properties || {};
    const width  = safeDimension(rootProps.Width  || opts.width, 800);
    const height = safeDimension(rootProps.Height || opts.height, 600);
    const bg     = rootProps.Background || opts.background || '#ffffff';

    const renderer = new XamlRenderer(width, height, bg, false, {
      mode: opts.mode,
      baseUrl: opts.baseUrl,
      resourceResolver: opts.resourceResolver,
    });
    const { svg, nameRegistry } = renderer.render(tree);

    // Wrap in a page frame
    const frame = document.createElement('div');
    frame.id = 'page-frame';
    frame.style.width  = width  + 'px';
    frame.style.height = height + 'px';
    frame.appendChild(svg);
    renderHost.appendChild(frame);

    // Apply zoom
    applyZoom(currentZoom);

    // Start top-level animations
    if (typeof AnimationEngine !== 'undefined') {
      (tree.children || []).forEach(child => {
        if (child.type === 'Storyboard') {
          const engine = new AnimationEngine(svg, nameRegistry);
          engine.start(child);
          animationEngines.push(engine);
        }
      });
    }

    showRender();
  } catch (err) {
    showError('Render error: ' + err.message);
    console.error('[SilverlightPlugin] Viewer render error:', err);
  }
}

function applyZoom(zoom) {
  const frame = document.getElementById('page-frame');
  if (frame) {
    frame.style.transform       = `scale(${zoom})`;
    frame.style.transformOrigin = 'top left';
  }
}

// ─── XPS loading ─────────────────────────────────────────────────────────────

async function loadXps(buffer, filename) {
  showLoading(`Extracting ${filename}…`);
  try {
    disposeCurrentDocument();
    const { pages, metadata, dispose } = await XpsReader.readXps(buffer);
    if (pages.length === 0) throw new Error('No pages found in XPS document.');
    currentDispose   = dispose;
    currentPages     = pages.map(page => ({
      xaml: page.xaml,
      options: {
        mode: 'xbap',
        background: '#ffffff',
        resourceResolver: page.resolveResource,
      },
    }));
    currentPageIndex = 0;
    currentMetadata  = metadata || {};
    if (metadata.title) document.title = metadata.title + ' — Silverlight Viewer';
    updatePageNav();
    renderCurrentPage();
  } catch (err) {
    disposeCurrentDocument();
    showError('Could not open XPS file: ' + err.message);
  }
}

// ─── XBAP loading ────────────────────────────────────────────────────────────

async function loadXbap(text, filename) {
  // XBAP files are XML manifests — use regex extraction instead of DOMParser
  // to avoid creating a tainted DOM from the untrusted XBAP manifest content.
  try {
    // Extract xamlSource / XamlSource attribute from the first entryPoint element
    let xamlSrc = null;
    const epMatch = /xamlsource="([^"]*)"/i.exec(text);
    if (epMatch) {
      const raw = epMatch[1].trim();
      // Accept only relative paths or http/https URLs — never javascript:/data:/etc.
      if (raw && /^(https?:\/\/|[^:]+$)/.test(raw)) {
        xamlSrc = raw;
      }
    }

    if (!xamlSrc) {
      // Try parsing the XBAP itself as XAML (some files are plain XAML)
      setSinglePage(text, {
        mode: 'xbap',
        baseUrl: remoteBaseUrl(filename),
      });
      return;
    }

    showLoading('Loading XBAP XAML…');
    const xamlUrl = resolveRelativeUrl(filename, xamlSrc);
    const validatedUrl = normaliseRemoteUrl(xamlUrl);
    const resp    = await fetch(validatedUrl, { credentials: 'include' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${xamlUrl}`);
    const xamlBytes = new Uint8Array(await resp.arrayBuffer());
    if (xamlBytes.byteLength > MAX_TEXT_BYTES) {
      throw new Error('XBAP XAML exceeds the 10 MB safety limit.');
    }
    const xamlText = XmlTextDecoder.decode(
      xamlBytes,
      resp.headers.get('content-type')
    );
    setSinglePage(xamlText, {
      mode: 'xbap',
      baseUrl: resp.url || validatedUrl,
    });
  } catch (err) {
    disposeCurrentDocument();
    showError('Could not open XBAP: ' + err.message);
  }
}

function resolveRelativeUrl(base, relative) {
  if (!relative) return base;
  try { return new URL(relative, base).href; }
  catch { return relative; }
}

function normaliseRemoteUrl(value) {
  let url;
  try {
    url = new URL(String(value || '').trim());
  } catch {
    throw new Error('Enter a valid absolute URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only HTTP and HTTPS URLs can be opened remotely.');
  }
  return url.href;
}

function remoteBaseUrl(value) {
  try {
    return normaliseRemoteUrl(value);
  } catch {
    return '';
  }
}

function isZip(buffer) {
  if (buffer.byteLength < 4) return false;
  const bytes = new Uint8Array(buffer, 0, 4);
  return bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08);
}

// ─── Generic file dispatcher ──────────────────────────────────────────────────

async function openArrayBuffer(buffer, nameOrUrl) {
  const type = detectType(nameOrUrl);

  if (type === 'xap') {
    disposeCurrentDocument();
    showError(XAP_MESSAGE);
    return;
  }

  if (type === 'xps') {
    if (buffer.byteLength > MAX_PACKAGE_BYTES) {
      showError('XPS package exceeds the 256 MB safety limit.');
      return;
    }
    await loadXps(buffer, nameOrUrl);
    return;
  }

  if (isZip(buffer)) {
    if (XpsReader.isXps(buffer)) {
      await loadXps(buffer, nameOrUrl);
    } else {
      disposeCurrentDocument();
      showError(XAP_MESSAGE);
    }
    return;
  }
  if (buffer.byteLength > MAX_TEXT_BYTES) {
    disposeCurrentDocument();
    showError('XAML document exceeds the 10 MB safety limit.');
    return;
  }

  // Text-based formats
  const text = XmlTextDecoder.decode(new Uint8Array(buffer));

  if (type === 'xbap') {
    await loadXbap(text, nameOrUrl);
    return;
  }

  // .xaml or fallback
  setSinglePage(text, {
    mode: 'silverlight',
    baseUrl: remoteBaseUrl(nameOrUrl),
  });
}

async function openUrl(url) {
  let validatedUrl;
  try {
    validatedUrl = normaliseRemoteUrl(url);
  } catch (err) {
    showError('Could not load URL: ' + err.message);
    return;
  }

  showLoading('Fetching ' + validatedUrl + '…');
  try {
    const resp = await fetch(validatedUrl, { credentials: 'include' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${validatedUrl}`);
    const declaredLength = Number.parseInt(
      resp.headers.get('content-length') || '0',
      10
    );
    if (declaredLength > MAX_PACKAGE_BYTES) {
      throw new Error('Remote file exceeds the 256 MB safety limit.');
    }
    const buffer = await resp.arrayBuffer();
    if (buffer.byteLength > MAX_PACKAGE_BYTES) {
      throw new Error('Remote file exceeds the 256 MB safety limit.');
    }
    const responseUrl = resp.url || validatedUrl;
    await openArrayBuffer(buffer, responseUrl);
    urlInput.value = responseUrl;
  } catch (err) {
    showError('Could not load URL: ' + err.message);
  }
}

async function openFile(file) {
  showLoading('Reading ' + file.name + '…');
  try {
    if (file.size > MAX_PACKAGE_BYTES) {
      throw new Error('File exceeds the 256 MB safety limit.');
    }
    const buffer = await file.arrayBuffer();
    await openArrayBuffer(buffer, file.name);
  } catch (err) {
    showError('Could not read file: ' + err.message);
  }
}

// ─── Page navigation ─────────────────────────────────────────────────────────

function goToPage(index) {
  if (index < 0 || index >= currentPages.length) return;
  currentPageIndex = index;
  updatePageNav();
  renderCurrentPage();
}

function renderCurrentPage() {
  const page = currentPages[currentPageIndex];
  if (!page) return;
  renderXaml(page.xaml, page.options);
}

prevPage.addEventListener('click', () => goToPage(currentPageIndex - 1));
nextPage.addEventListener('click', () => goToPage(currentPageIndex + 1));

// ─── Zoom controls ────────────────────────────────────────────────────────────

function setZoom(zoom) {
  currentZoom = Math.max(0.1, Math.min(4.0, zoom));
  applyZoom(currentZoom);
  updateZoomLabel();
}

zoomIn.addEventListener('click',  () => setZoom(currentZoom * 1.25));
zoomOut.addEventListener('click', () => setZoom(currentZoom / 1.25));
zoomFit.addEventListener('click', () => {
  const frame = document.getElementById('page-frame');
  if (!frame) return;
  const avW   = renderHost.clientWidth  - 48;
  const avH   = renderHost.clientHeight - 48;
  const fw    = parseFloat(frame.style.width)  || frame.offsetWidth;
  const fh    = parseFloat(frame.style.height) || frame.offsetHeight;
  const scale = Math.min(avW / fw, avH / fh, 1.0);
  setZoom(scale);
});

// Keyboard zoom shortcuts
document.addEventListener('keydown', e => {
  if (e.target === urlInput) return;
  if ((e.ctrlKey || e.metaKey) && e.key === '=') { e.preventDefault(); setZoom(currentZoom * 1.25); }
  if ((e.ctrlKey || e.metaKey) && e.key === '-') { e.preventDefault(); setZoom(currentZoom / 1.25); }
  if ((e.ctrlKey || e.metaKey) && e.key === '0') { e.preventDefault(); setZoom(1.0); }
  if (e.key === 'ArrowLeft')  goToPage(currentPageIndex - 1);
  if (e.key === 'ArrowRight') goToPage(currentPageIndex + 1);
});

// ─── URL bar ─────────────────────────────────────────────────────────────────

loadBtn.addEventListener('click', () => {
  const val = urlInput.value.trim();
  if (val) openUrl(val);
});

urlInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    const val = urlInput.value.trim();
    if (val) openUrl(val);
  }
});

// ─── File picker ─────────────────────────────────────────────────────────────

fileInput.addEventListener('change', () => {
  if (fileInput.files.length > 0) openFile(fileInput.files[0]);
  fileInput.value = ''; // reset so the same file can be re-picked
});

// ─── Drag and drop ───────────────────────────────────────────────────────────

let dragCounter = 0;

document.addEventListener('dragenter', e => {
  e.preventDefault();
  dragCounter++;
  dropOverlay.hidden = false;
});

document.addEventListener('dragleave', () => {
  dragCounter--;
  if (dragCounter <= 0) { dragCounter = 0; dropOverlay.hidden = true; }
});

document.addEventListener('dragover', e => { e.preventDefault(); });

document.addEventListener('drop', e => {
  e.preventDefault();
  dragCounter = 0;
  dropOverlay.hidden = true;
  const file = e.dataTransfer.files[0];
  if (file) openFile(file);
});

// ─── Error dismiss ────────────────────────────────────────────────────────────

errorDismiss.addEventListener('click', showWelcome);

// ─── Auto-load from URL query param ──────────────────────────────────────────

(function autoLoadFromQuery() {
  const params = new URLSearchParams(location.search);
  const src    = params.get('src');
  if (src) {
    urlInput.value = src;
    openUrl(src);
  }
})();

window.addEventListener('unload', disposeCurrentDocument);
