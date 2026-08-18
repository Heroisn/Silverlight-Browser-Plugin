/**
 * background-firefox.js — Background script for Firefox (Manifest V2).
 *
 * Supports Firefox Standard, Firefox Developer Edition, Firefox ESR and
 * Firefox Enterprise on Windows, macOS and Linux.
 *
 * PRIVACY NOTICE — identical policy to service-worker.js:
 *   ✗  NO analytics, telemetry or tracking
 *   ✗  NO external network requests
 *   ✗  NO browsing history recording
 *
 * Stored data: { enabled: boolean } only.
 */

'use strict';

const _api = typeof browser !== 'undefined' ? browser : chrome;

// ─── Install / startup ────────────────────────────────────────────────────────

_api.runtime.onInstalled.addListener(details => {
  if (details.reason === 'install') {
    _api.storage.local.set({ enabled: true });
  }
});

// ─── Viewer redirect ──────────────────────────────────────────────────────────

const VIEWER_URL_RE = /\.(xaml|xap|xps|oxps|xbap)(\?|#|$)/i;
let enabled = false;

const stateReady = _api.storage.local.get(['enabled']).then(data => {
  enabled = data.enabled !== false;
}).catch(error => {
  console.error('[SilverlightPlugin] Could not read extension state:', error);
});

_api.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes.enabled) {
    enabled = changes.enabled.newValue !== false;
  }
});

_api.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'loading') return;
  const url = tab.url || '';
  if (!/^https?:\/\//i.test(url)) return;
  if (!VIEWER_URL_RE.test(url)) return;

  stateReady.then(() => {
    if (!enabled) return;
    const viewerUrl = _api.runtime.getURL('viewer/viewer.html') +
                      '?src=' + encodeURIComponent(url);
    _api.tabs.update(tabId, { url: viewerUrl });
  });
});

// ─── Message handler ──────────────────────────────────────────────────────────

_api.runtime.onMessage.addListener(msg => {
  if (msg.type === 'GET_STATE') {
    return _api.storage.local.get(['enabled'])
      .then(data => ({ enabled: data.enabled !== false }));
  }

  if (msg.type === 'SET_ENABLED') {
    return _api.storage.local.set({ enabled: !!msg.value })
      .then(() => ({ ok: true }));
  }

  if (msg.type === 'OPEN_VIEWER') {
    const url = msg.src
      ? _api.runtime.getURL('viewer/viewer.html') + '?src=' + encodeURIComponent(msg.src)
      : _api.runtime.getURL('viewer/viewer.html');
    return _api.tabs.create({ url }).then(() => ({ ok: true }));
  }

  return false;
});
