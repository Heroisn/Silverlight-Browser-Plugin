/**
 * Isolated-world content script.
 *
 * XAML is fetched, parsed and rendered here so page scripts never gain access
 * to extension fetch privileges or fetched response bodies. injected.js only
 * exposes the small Silverlight 1.0 JavaScript compatibility API.
 */

/* global XmlTextDecoder, XamlParser, XamlRenderer, AnimationEngine */

'use strict';

const extensionApi = typeof browser !== 'undefined' ? browser : chrome;

const SILVERLIGHT_MIME_TYPES = new Set([
  'application/x-silverlight',
  'application/x-silverlight-2',
]);

const MAX_XAML_BYTES = 10 * 1024 * 1024;
const XAP_MESSAGE =
  'Compiled Silverlight 2-5 applications (.xap/.NET assemblies) cannot run ' +
  'in modern browsers. The site owner must rebuild the application for a ' +
  'web runtime such as OpenSilver/WebAssembly.';

let enabled = false;
let stateInitialised = false;
let domObserver = null;

const replacements = new Map();
const animationEngines = new WeakMap();
const pendingCreates = [];

function decodeEventDetail(event) {
  if (typeof event.detail !== 'string') return null;
  try {
    const value = JSON.parse(event.detail);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

function dispatchBridgeEvent(target, type, payload) {
  target.dispatchEvent(new CustomEvent(type, {
    bubbles: true,
    detail: JSON.stringify(payload),
  }));
}

function safeDimension(value, fallback) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) && number > 0
    ? Math.min(number, 16384)
    : fallback;
}

function cssDimension(value, fallback) {
  const text = String(value || '').trim();
  if (/^\d+(?:\.\d+)?%$/.test(text)) return text;
  const number = Number.parseFloat(text);
  return Number.isFinite(number) && number > 0
    ? Math.min(number, 16384) + 'px'
    : fallback + 'px';
}

function showError(container, message) {
  const panel = document.createElement('div');
  panel.style.cssText = [
    'width:100%',
    'height:100%',
    'display:flex',
    'flex-direction:column',
    'align-items:center',
    'justify-content:center',
    'font:13px/1.4 sans-serif',
    'color:#555',
    'background:#f5f5f5',
    'border:1px solid #ccc',
    'box-sizing:border-box',
    'padding:12px',
    'text-align:center',
    'white-space:pre-wrap',
  ].join(';');

  const title = document.createElement('strong');
  title.textContent = 'Silverlight compatibility viewer';

  const detail = document.createElement('span');
  detail.style.cssText = 'margin-top:6px;font-size:11px';
  detail.textContent = message;

  panel.append(title, detail);
  container.replaceChildren(panel);
}

function reportError(container, error, params) {
  const message = error instanceof Error ? error.message : String(error);
  showError(container, message);
  dispatchBridgeEvent(container, 'silverlight:error', {
    message,
    params: serialisableRecord(params),
  });
}

function serialisableRecord(value) {
  if (!value || typeof value !== 'object') return {};
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string' ||
        typeof item === 'number' ||
        typeof item === 'boolean' ||
        item === null) {
      result[key] = item;
    }
  }
  return result;
}

function stopAnimations(container) {
  const engines = animationEngines.get(container) || [];
  for (const engine of engines) {
    for (const name of Array.from(engine._storyboards.keys())) {
      engine.stop(name);
    }
  }
  animationEngines.delete(container);
}

function renderIntoContainer(container, xaml, options) {
  if (!enabled) throw new Error('The compatibility viewer is disabled.');
  if (xaml.length > MAX_XAML_BYTES) {
    throw new Error('XAML document exceeds the 10 MB safety limit.');
  }

  stopAnimations(container);

  const parser = new XamlParser({ mode: options.mode || 'silverlight' });
  const tree = parser.parse(xaml);
  const renderer = new XamlRenderer(
    options.width,
    options.height,
    options.background,
    options.windowless,
    {
      mode: options.mode || 'silverlight',
      baseUrl: options.baseUrl || document.baseURI,
      resourceResolver: options.resourceResolver,
    }
  );
  const { svg, nameRegistry } = renderer.render(tree);

  container.replaceChildren(svg);

  const engines = [];
  if (typeof AnimationEngine !== 'undefined') {
    for (const child of tree.children || []) {
      if (child.type !== 'Storyboard') continue;
      if (child.properties.AutoPlay === 'false' ||
          child.properties.AutoPlay === 'False') {
        continue;
      }
      const engine = new AnimationEngine(svg, nameRegistry);
      engine.start(child);
      engines.push(engine);
    }
  }
  if (engines.length > 0) animationEngines.set(container, engines);

  dispatchBridgeEvent(container, 'silverlight:rendered', {
    params: serialisableRecord(options.params),
  });
}

function isZip(bytes) {
  return bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08);
}

function resolvePageSource(source) {
  const trimmed = String(source || '').trim();
  if (!trimmed) throw new Error('No XAML source was specified.');

  if (/\.xap(?:[?#]|$)/i.test(trimmed)) throw new Error(XAP_MESSAGE);

  if (trimmed.startsWith('#')) {
    const sourceElement = document.getElementById(trimmed.slice(1));
    if (!sourceElement) {
      throw new Error('Inline XAML source was not found: ' + trimmed);
    }
    return {
      inlineXaml: sourceElement.textContent || '',
      baseUrl: document.baseURI,
    };
  }

  let url;
  try {
    url = new URL(trimmed, document.baseURI);
  } catch {
    throw new Error('Invalid XAML source URL.');
  }

  const sameHttpOrigin =
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    url.origin === location.origin;
  const sameFileOrigin =
    url.protocol === 'file:' && location.protocol === 'file:';
  const sameOriginBlob =
    url.protocol === 'blob:' && url.origin === location.origin;

  if (!sameHttpOrigin && !sameFileOrigin && !sameOriginBlob) {
    throw new Error(
      'Embedded XAML must be served from the same origin as the page. ' +
      'Open cross-origin documents explicitly in the extension viewer.'
    );
  }

  return { url: url.href, baseUrl: url.href };
}

async function loadAndRender(container, source, options) {
  try {
    const resolved = resolvePageSource(source);
    if (resolved.inlineXaml !== undefined) {
      renderIntoContainer(container, resolved.inlineXaml, {
        ...options,
        baseUrl: resolved.baseUrl,
      });
      return;
    }

    const response = await fetch(resolved.url, {
      credentials: 'include',
      redirect: 'error',
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${resolved.url}`);
    }

    const declaredLength = Number.parseInt(
      response.headers.get('content-length') || '0',
      10
    );
    if (declaredLength > MAX_XAML_BYTES) {
      throw new Error('XAML document exceeds the 10 MB safety limit.');
    }

    const bytes = new Uint8Array(await response.arrayBuffer());
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (isZip(bytes) || contentType.includes('application/x-silverlight-app')) {
      throw new Error(XAP_MESSAGE);
    }
    if (bytes.byteLength > MAX_XAML_BYTES) {
      throw new Error('XAML document exceeds the 10 MB safety limit.');
    }
    if (!enabled) return;

    const xaml = XmlTextDecoder.decode(bytes, contentType);
    renderIntoContainer(container, xaml, {
      ...options,
      baseUrl: resolved.baseUrl,
    });
  } catch (error) {
    reportError(container, error, options.params);
  }
}

function isSilverlightElement(element) {
  const tag = element.tagName ? element.tagName.toLowerCase() : '';
  if (tag !== 'object' && tag !== 'embed') return false;

  const type = (element.getAttribute('type') || '').toLowerCase();
  if (SILVERLIGHT_MIME_TYPES.has(type)) return true;

  const classId = (element.getAttribute('classid') || '').toLowerCase();
  return classId.includes('dbe26e68-5f9c-4e0e-be4b-d8a3f02e5b52');
}

function extractParams(element) {
  const params = {};
  if (element.tagName.toLowerCase() === 'object') {
    if (element.getAttribute('width')) params.width = element.getAttribute('width');
    if (element.getAttribute('height')) params.height = element.getAttribute('height');
    for (const param of element.querySelectorAll('param')) {
      const name = (param.getAttribute('name') || '').toLowerCase();
      if (name) params[name] = param.getAttribute('value') || '';
    }
  } else {
    for (const attribute of element.attributes) {
      params[attribute.name.toLowerCase()] = attribute.value;
    }
  }
  return params;
}

function replaceSilverlightElement(element) {
  const params = extractParams(element);
  const source = params.source || params.src || '';
  const width = safeDimension(
    params.width || element.getAttribute('width'),
    400
  );
  const height = safeDimension(
    params.height || element.getAttribute('height'),
    300
  );
  const background = params.background || params.backgroundcolor || 'transparent';
  const windowless =
    String(params.iswindowless || params.windowless || 'false').toLowerCase() ===
    'true';

  const container = document.createElement('div');
  container.className = 'silverlight-plugin-container';
  container.dataset.silverlightStatic = 'true';
  container.style.cssText = [
    `width:${cssDimension(params.width || element.getAttribute('width'), 400)}`,
    `height:${cssDimension(params.height || element.getAttribute('height'), 300)}`,
    'display:inline-block',
    'position:relative',
    'overflow:hidden',
    `background:${background}`,
  ].join(';');

  const controlId = params.id || element.id || '';
  if (controlId) container.id = controlId;

  element.replaceWith(container);
  replacements.set(container, element);

  loadAndRender(container, source, {
    width,
    height,
    background,
    windowless,
    params,
    mode: 'silverlight',
  });
}

function scanAndReplace(root) {
  if (!enabled) return;
  const candidates = [];
  if (root && root.nodeType === Node.ELEMENT_NODE && isSilverlightElement(root)) {
    candidates.push(root);
  }
  if (root && root.querySelectorAll) {
    candidates.push(...root.querySelectorAll('object,embed'));
  }

  for (const element of candidates) {
    if (!element.isConnected || element.dataset.slHandled) continue;
    if (!isSilverlightElement(element)) continue;
    element.dataset.slHandled = 'true';
    replaceSilverlightElement(element);
  }
}

function startObserver() {
  if (domObserver) return;
  domObserver = new MutationObserver(mutations => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE) scanAndReplace(node);
      }
    }
  });
  domObserver.observe(document, { childList: true, subtree: true });
  scanAndReplace(document);
}

function restoreStaticElements() {
  for (const [container, original] of replacements) {
    stopAnimations(container);
    if (!container.isConnected) continue;
    delete original.dataset.slHandled;
    container.replaceWith(original);
  }
  replacements.clear();
}

function setEnabled(nextEnabled) {
  enabled = nextEnabled;
  if (enabled) {
    startObserver();
  } else {
    if (domObserver) domObserver.disconnect();
    domObserver = null;
    restoreStaticElements();
  }
}

document.addEventListener('silverlight:create', event => {
  const container = event.target;
  const payload = decodeEventDetail(event);
  if (!(container instanceof Element) ||
      !container.classList.contains('silverlight-plugin-container') ||
      !payload) {
    return;
  }

  const properties = serialisableRecord(payload.properties);
  const width = safeDimension(properties.width, 400);
  const height = safeDimension(properties.height, 300);
  const background = String(properties.background || 'transparent');
  const windowless =
    String(properties.isWindowless || properties.iswindowless || 'false')
      .toLowerCase() === 'true';

  const create = () => {
    if (!container.isConnected) return;
    if (!enabled) {
      reportError(
        container,
        new Error('The compatibility viewer is disabled.'),
        properties
      );
      return;
    }

    loadAndRender(container, payload.source, {
      width,
      height,
      background,
      windowless,
      params: properties,
      mode: 'silverlight',
    });
  };

  if (stateInitialised) create();
  else pendingCreates.push(create);
}, true);

document.addEventListener('silverlight:render-fragment', event => {
  const bridge = event.target;
  const payload = decodeEventDetail(event);
  if (!(bridge instanceof Element) ||
      !bridge.classList.contains('silverlight-fragment-bridge') ||
      !payload ||
      typeof payload.xaml !== 'string') {
    return;
  }

  if (!stateInitialised || !enabled) return;

  try {
    renderIntoContainer(bridge, payload.xaml, {
      width: 1,
      height: 1,
      background: 'transparent',
      windowless: true,
      mode: 'silverlight',
      params: {},
      baseUrl: document.baseURI,
    });
  } catch (error) {
    reportError(bridge, error, {});
  }
}, true);

extensionApi.storage.local.get(['enabled'])
  .then(data => {
    stateInitialised = true;
    setEnabled(data.enabled !== false);
    for (const create of pendingCreates.splice(0)) create();
  })
  .catch(error => {
    console.error('[SilverlightPlugin] Could not read extension state:', error);
    stateInitialised = true;
    setEnabled(true);
    for (const create of pendingCreates.splice(0)) create();
  });

extensionApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes.enabled) {
    setEnabled(changes.enabled.newValue !== false);
  }
});
