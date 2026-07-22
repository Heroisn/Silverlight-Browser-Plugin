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

let   currentPages      = [];   // array of XAML strings (1 item for .xaml, N for .xps)
let   currentPageIndex  = 0;
let   currentZoom       = 1.0;
let   animationEngines  = [];   // AnimationEngine instances for current page
let   currentMetadata   = {};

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
  const lower = (nameOrUrl || '').toLowerCase().split('?')[0];
  if (lower.endsWith('.xps') || lower.endsWith('.oxps')) return 'xps';
  if (lower.endsWith('.xbap'))  return 'xbap';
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

// ─── Rendering ───────────────────────────────────────────────────────────────

/**
 * Render a single XAML string into #render-host.
 */
function renderXaml(xamlText, opts) {
  opts = opts || {};

  // Stop any running animations from the previous page
  animationEngines.forEach(e => e._storyboards && e._storyboards.clear());
  animationEngines = [];
  renderHost.innerHTML = '';

  try {
    const parser   = new XamlParser({ mode: opts.mode || 'silverlight' });
    const tree     = parser.parse(xamlText);

    // Determine dimensions from root element or defaults
    const rootProps = tree.properties || {};
    const width  = parseInt(rootProps.Width  || opts.width  || 800, 10);
    const height = parseInt(rootProps.Height || opts.height || 600, 10);
    const bg     = rootProps.Background || opts.background || '#ffffff';

    const renderer = new XamlRenderer(width, height, bg, false, { mode: opts.mode });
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
    const { pages, metadata } = await XpsReader.readXps(buffer);
    if (pages.length === 0) throw new Error('No pages found in XPS document.');
    currentPages     = pages;
    currentPageIndex = 0;
    currentMetadata  = metadata || {};
    if (metadata.title) document.title = metadata.title + ' — Silverlight Viewer';
    updatePageNav();
    renderXaml(pages[0], { mode: 'xbap', background: '#ffffff' });
  } catch (err) {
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
      currentPages     = [text];
      currentPageIndex = 0;
      updatePageNav();
      renderXaml(text, { mode: 'xbap' });
      return;
    }

    showLoading('Loading XBAP XAML…');
    const xamlUrl = resolveRelativeUrl(filename, xamlSrc);
    const resp    = await fetch(xamlUrl, { credentials: 'same-origin' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${xamlUrl}`);
    const xamlText = await resp.text();
    currentPages     = [xamlText];
    currentPageIndex = 0;
    updatePageNav();
    renderXaml(xamlText, { mode: 'xbap' });
  } catch (err) {
    // Last resort: try to render the manifest XAML directly
    try {
      currentPages     = [text];
      currentPageIndex = 0;
      updatePageNav();
      renderXaml(text, { mode: 'xbap' });
    } catch {
      showError('Could not open XBAP: ' + err.message);
    }
  }
}

function resolveRelativeUrl(base, relative) {
  if (!relative) return base;
  try { return new URL(relative, base).href; }
  catch { return relative; }
}

// ─── Generic file dispatcher ──────────────────────────────────────────────────

async function openArrayBuffer(buffer, nameOrUrl) {
  const type = detectType(nameOrUrl);

  if (type === 'xps') {
    await loadXps(buffer, nameOrUrl);
    return;
  }

  // Text-based formats
  const text = new TextDecoder('utf-8').decode(buffer);

  if (type === 'xbap') {
    await loadXbap(text, nameOrUrl);
    return;
  }

  // .xaml or fallback
  currentPages     = [text];
  currentPageIndex = 0;
  updatePageNav();
  renderXaml(text, { mode: 'silverlight' });
}

async function openUrl(url) {
  showLoading('Fetching ' + url + '…');
  try {
    const resp = await fetch(url, { credentials: 'same-origin' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${url}`);
    const buffer = await resp.arrayBuffer();
    await openArrayBuffer(buffer, url);
    urlInput.value = url;
  } catch (err) {
    showError('Could not load URL: ' + err.message);
  }
}

async function openFile(file) {
  showLoading('Reading ' + file.name + '…');
  try {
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
  renderXaml(currentPages[index], {
    mode: 'xbap',
    background: '#ffffff',
  });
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
