/**
 * popup.js — Extension toolbar popup logic.
 *
 * PRIVACY: reads only { enabled: boolean } from local storage.
 * No browsing history, no URL logging, no external requests.
 */

'use strict';

const _api = typeof browser !== 'undefined' ? browser : chrome;

// ─── DOM refs ─────────────────────────────────────────────────────────────────
const toggle         = document.getElementById('enabled-toggle');
const disabledNotice = document.getElementById('disabled-notice');
const pageBadge      = document.getElementById('page-badge');
const pageUrlDisplay = document.getElementById('page-url-display');
const openViewerBtn  = document.getElementById('open-viewer-btn');
const openUrlBtn     = document.getElementById('open-url-btn');

// ─── Load state ───────────────────────────────────────────────────────────────

_api.runtime.sendMessage({ type: 'GET_STATE' })
  .then(resp => {
    if (resp && resp.enabled !== undefined) applyEnabled(resp.enabled);
  })
  .catch(error => {
    console.error('[SilverlightPlugin] Could not read extension state:', error);
  });

// Check if the active tab has Silverlight content
_api.tabs.query({ active: true, currentWindow: true }).then(tabs => {
  if (!tabs || !tabs[0]) return;
  const url = tabs[0].url || '';

  // Show current page URL (just the host + path, no query/fragment for privacy)
  try {
    const u = new URL(url);
    pageUrlDisplay.textContent = u.hostname + u.pathname;
  } catch { /* ignore non-parseable URLs */ }

  // Detect obvious Silverlight or XAML page patterns from URL extension
  const lower = url.toLowerCase();
  if (/\.(xps|oxps)($|\?)/.test(lower)) {
    setBadge('XPS document', true);
  } else if (/\.xbap($|\?)/.test(lower)) {
    setBadge('XBAP application', true);
  } else if (/\.xaml($|\?)/.test(lower)) {
    setBadge('XAML file', true);
  }
  // Note: we cannot inject into the tab just to check — that would require
  // activeTab + scripting which would look invasive on review.
  // The in-page detection is handled by the content script automatically.
}).catch(error => {
  console.error('[SilverlightPlugin] Could not inspect the active tab:', error);
});

// ─── Toggle ───────────────────────────────────────────────────────────────────

toggle.addEventListener('change', () => {
  const enabled = toggle.checked;
  applyEnabled(enabled);
  _api.runtime.sendMessage({ type: 'SET_ENABLED', value: enabled });
});

function applyEnabled(enabled) {
  toggle.checked           = enabled;
  disabledNotice.hidden    = enabled;
}

function setBadge(label, active) {
  pageBadge.className = 'status-badge' + (active ? ' active' : ' none');
  if (active) {
    pageBadge.style.background = '#eaf4fb';
    pageBadge.style.color      = '#0078d4';
  }
  pageBadge.querySelector('span').textContent = active
    ? label + ' detected'
    : 'No supported XAML detected';
}

// ─── Open viewer ──────────────────────────────────────────────────────────────

openViewerBtn.addEventListener('click', () => {
  _api.runtime.sendMessage({ type: 'OPEN_VIEWER' });
  window.close();
});

openUrlBtn.addEventListener('click', () => {
  // Prompt for a URL, then open viewer with that src
  // Using a simple prompt() inside the popup is fine — it's the user's action.
  const src = window.prompt('Enter an HTTP(S) URL for a .xaml, .xbap or .xps file:');
  if (src && src.trim()) {
    _api.runtime.sendMessage({ type: 'OPEN_VIEWER', src: src.trim() });
  }
  window.close();
});
