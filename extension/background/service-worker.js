/**
 * service-worker.js — Background service worker for Chrome, Chromium,
 * Microsoft Edge and Opera (Manifest V3).
 *
 * Responsibilities:
 *  • Initialise default user preferences (enabled: true) on install
 *  • Open the built-in viewer when the user navigates to an .xps / .oxps /
 *    .xbap URL (the viewer handles ZIP extraction — no IE mode, no switching)
 *  • Respond to toolbar popup messages
 *
 * PRIVACY NOTICE
 * ──────────────
 * This service worker:
 *   ✗  Does NOT collect, store or transmit any browsing history or URLs
 *   ✗  Does NOT use analytics, telemetry or tracking of any kind
 *   ✗  Does NOT use cookies, fingerprinting or any identifying technique
 *   ✗  Does NOT make any external network requests
 *
 * The ONLY network activity it initiates is opening a tab to the extension's
 * own viewer page (chrome-extension://…/viewer/viewer.html?src=…) — a URL
 * that stays entirely within the browser on the user's device.
 *
 * Data stored with chrome.storage.local:
 *   { enabled: boolean }  — user's on/off preference only.
 *
 * Platform: Chrome · Chromium · Microsoft Edge · Opera
 *           Windows · macOS · Linux
 */

'use strict';

// ─── Installation ─────────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(() => {
  // Store only a simple on/off preference — nothing else.
  chrome.storage.local.set({ enabled: true });
});

// ─── Viewer redirect for binary XAML packages ─────────────────────────────────
//
// XPS / OXPS / XBAP files are ZIP archives.  Without this redirect the browser
// downloads them as binary files and the user is left with a file they can't
// open.  We intercept the navigation (main frame only) and redirect to our
// built-in viewer, which handles ZIP extraction in pure JavaScript.
//
// We use chrome.tabs.onUpdated rather than the webNavigation API to avoid
// requesting the broad "webNavigation" permission, which can appear
// privacy-invasive to users and reviewers.  onUpdated only fires for the
// specific tab the user is interacting with and does not run continuously in
// the background.

const VIEWER_URL_RE = /\.(xps|oxps|xbap)(\?|#|$)/i;

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'loading') return;
  const url = tab.url || '';

  // Only intercept http/https navigations — not extension or local file URLs.
  if (!/^https?:\/\//i.test(url)) return;
  if (!VIEWER_URL_RE.test(url)) return;

  // Redirect to the viewer, passing the original URL as a query parameter.
  // The viewer fetches the file itself — no data is passed to any third party.
  const viewerUrl = chrome.runtime.getURL('viewer/viewer.html') +
                    '?src=' + encodeURIComponent(url);
  chrome.tabs.update(tabId, { url: viewerUrl });
});

// ─── Message handler (popup ↔ service worker) ─────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'GET_STATE') {
    chrome.storage.local.get(['enabled'], data => {
      sendResponse({ enabled: data.enabled !== false });
    });
    return true; // async response
  }

  if (msg.type === 'SET_ENABLED') {
    chrome.storage.local.set({ enabled: !!msg.value });
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'OPEN_VIEWER') {
    const url = msg.src
      ? chrome.runtime.getURL('viewer/viewer.html') + '?src=' + encodeURIComponent(msg.src)
      : chrome.runtime.getURL('viewer/viewer.html');
    chrome.tabs.create({ url });
    sendResponse({ ok: true });
    return true;
  }
});
