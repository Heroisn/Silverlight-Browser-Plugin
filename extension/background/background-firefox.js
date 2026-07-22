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

_api.runtime.onInstalled.addListener(() => {
  _api.storage.local.set({ enabled: true });
});

// ─── Viewer redirect ──────────────────────────────────────────────────────────

const VIEWER_URL_RE = /\.(xps|oxps|xbap)(\?|#|$)/i;

_api.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'loading') return;
  const url = tab.url || '';
  if (!/^https?:\/\//i.test(url)) return;
  if (!VIEWER_URL_RE.test(url)) return;

  const viewerUrl = _api.runtime.getURL('viewer/viewer.html') +
                    '?src=' + encodeURIComponent(url);
  _api.tabs.update(tabId, { url: viewerUrl });
});

// ─── Message handler ──────────────────────────────────────────────────────────

_api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'GET_STATE') {
    _api.storage.local.get(['enabled']).then(data => {
      sendResponse({ enabled: data.enabled !== false });
    });
    return true;
  }

  if (msg.type === 'SET_ENABLED') {
    _api.storage.local.set({ enabled: !!msg.value });
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'OPEN_VIEWER') {
    const url = msg.src
      ? _api.runtime.getURL('viewer/viewer.html') + '?src=' + encodeURIComponent(msg.src)
      : _api.runtime.getURL('viewer/viewer.html');
    _api.tabs.create({ url });
    sendResponse({ ok: true });
    return true;
  }
});
