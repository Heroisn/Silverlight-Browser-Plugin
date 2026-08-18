/**
 * Minimal Silverlight 1.0 page-world compatibility API.
 *
 * This script never fetches or parses remote content. It communicates with the
 * isolated renderer through string-only CustomEvent payloads, which is safe
 * across Chromium and Firefox execution worlds.
 */

(function (global) {
  'use strict';

  const SL_VERSION = '1.0.30401.0';
  const elementByProxy = new WeakMap();

  function decodeEventDetail(event) {
    if (typeof event.detail !== 'string') return {};
    try {
      const value = JSON.parse(event.detail);
      return value && typeof value === 'object' ? value : {};
    } catch {
      return {};
    }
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

  function normaliseSize(value, fallback) {
    if (value === undefined || value === null || value === '') return fallback;
    if (typeof value === 'string' && /^\d+(?:\.\d+)?%$/.test(value.trim())) {
      return value.trim();
    }
    const number = Number.parseFloat(value);
    return Number.isFinite(number) && number > 0
      ? Math.min(number, 16384) + 'px'
      : fallback;
  }

  function createContainer(id, properties) {
    const element = document.createElement('div');
    element.id = id;
    element.className = 'silverlight-plugin-container';
    element.style.cssText = [
      `width:${normaliseSize(properties.width, '400px')}`,
      `height:${normaliseSize(properties.height, '300px')}`,
      'display:inline-block',
      'position:relative',
      'overflow:hidden',
    ].join(';');
    if (properties.background) element.style.background = properties.background;
    return element;
  }

  function findNamedElement(container, name) {
    for (const element of container.querySelectorAll('[data-silverlight-name]')) {
      if (element.getAttribute('data-silverlight-name') === String(name)) {
        return element;
      }
    }
    return null;
  }

  function unwrapElement(value) {
    if (value instanceof Element) return value;
    return elementByProxy.get(value) || null;
  }

  function buildChildrenCollection(element, container) {
    return {
      get count() {
        return element.children.length;
      },
      add(child) {
        const childElement = unwrapElement(child);
        if (!childElement) throw new TypeError('children.add expects a XAML element.');
        element.appendChild(childElement);
        return element.children.length - 1;
      },
      insert(index, child) {
        const childElement = unwrapElement(child);
        if (!childElement) throw new TypeError('children.insert expects a XAML element.');
        const before = element.children[Math.max(0, Number(index) || 0)] || null;
        element.insertBefore(childElement, before);
      },
      remove(child) {
        const childElement = unwrapElement(child);
        if (!childElement || childElement.parentNode !== element) return false;
        childElement.remove();
        return true;
      },
      clear() {
        element.replaceChildren();
      },
      getItem(index) {
        const childElement = element.children[Number(index) || 0];
        return childElement ? buildElementProxy(childElement, container) : null;
      },
    };
  }

  function buildElementProxy(svgElement, container) {
    const proxy = new Proxy({}, {
      get(_, property) {
        if (property === '__element') return svgElement;
        if (property === 'children') {
          return buildChildrenCollection(svgElement, container);
        }
        if (property === 'findName') {
          return name => {
            const found = findNamedElement(container, name);
            return found ? buildElementProxy(found, container) : null;
          };
        }
        if (typeof property === 'string' && property.startsWith('add_')) {
          const eventName = property.slice(4).toLowerCase();
          return handler => svgElement.addEventListener(eventName, handler);
        }
        if (typeof property === 'string' && property.startsWith('remove_')) {
          const eventName = property.slice(7).toLowerCase();
          return handler => svgElement.removeEventListener(eventName, handler);
        }

        const attribute = svgElement.getAttribute(String(property));
        if (attribute !== null) return attribute;
        return svgElement.style[property];
      },
      set(_, property, value) {
        applyPropertyToElement(svgElement, String(property), String(value));
        return true;
      },
    });
    elementByProxy.set(proxy, svgElement);
    return proxy;
  }

  function applyPropertyToElement(element, property, value) {
    const setters = {
      Opacity: item => { element.style.opacity = item; },
      Visibility: item => {
        element.style.visibility = item === 'Collapsed' ? 'hidden' : 'visible';
      },
      'Canvas.Left': item => {
        element.setAttribute('x', item);
        element.style.left = item + 'px';
      },
      'Canvas.Top': item => {
        element.setAttribute('y', item);
        element.style.top = item + 'px';
      },
      Width: item => {
        element.setAttribute('width', item);
        element.style.width = item + 'px';
      },
      Height: item => {
        element.setAttribute('height', item);
        element.style.height = item + 'px';
      },
      Fill: item => { element.setAttribute('fill', cssColor(item)); },
      Stroke: item => { element.setAttribute('stroke', cssColor(item)); },
      StrokeThickness: item => { element.setAttribute('stroke-width', item); },
      Text: item => { element.textContent = item; },
      FontSize: item => { element.setAttribute('font-size', item); },
      FontFamily: item => { element.setAttribute('font-family', item); },
    };

    if (setters[property]) setters[property](value);
    else element.setAttribute(property, value);
  }

  function cssColor(value) {
    const text = String(value || '').trim();
    if (/^#[0-9A-Fa-f]{8}$/.test(text)) {
      const alpha = Number.parseInt(text.slice(1, 3), 16) / 255;
      const red = Number.parseInt(text.slice(3, 5), 16);
      const green = Number.parseInt(text.slice(5, 7), 16);
      const blue = Number.parseInt(text.slice(7, 9), 16);
      return `rgba(${red},${green},${blue},${alpha.toFixed(3)})`;
    }
    return text;
  }

  function createFromXaml(container, xamlFragment) {
    const bridge = document.createElement('span');
    bridge.className = 'silverlight-fragment-bridge';
    bridge.hidden = true;
    container.appendChild(bridge);

    const wrapped =
      '<Canvas xmlns="http://schemas.microsoft.com/client/2007">' +
      String(xamlFragment || '') +
      '</Canvas>';

    bridge.dispatchEvent(new CustomEvent('silverlight:render-fragment', {
      bubbles: true,
      detail: JSON.stringify({ xaml: wrapped }),
    }));

    const svg = bridge.querySelector('svg');
    const rendered = svg
      ? Array.from(svg.children).find(child => child.localName !== 'defs')
      : null;

    if (!rendered) {
      bridge.remove();
      return null;
    }

    rendered.remove();
    bridge.remove();
    return buildElementProxy(rendered, container);
  }

  function buildHostObject(container, svg, params) {
    return {
      content: {
        findName(name) {
          const element = findNamedElement(container, name);
          return element ? buildElementProxy(element, container) : null;
        },
        createFromXaml(xamlFragment) {
          return createFromXaml(container, xamlFragment);
        },
        root: buildElementProxy(svg, container),
      },
      settings: {
        version: SL_VERSION,
        windowless:
          String(params.isWindowless || params.iswindowless || 'false')
            .toLowerCase() === 'true',
        background: params.background || 'transparent',
        framerate: Number.parseInt(params.framerate || '24', 10),
      },
      initParams: params.initParams || params.initparams || '',
    };
  }

  function exposeHostProperties(container, host) {
    for (const [name, value] of [
      ['content', host.content],
      ['settings', host.settings],
      ['initParams', host.initParams],
    ]) {
      try {
        Object.defineProperty(container, name, {
          configurable: true,
          enumerable: true,
          value,
        });
      } catch (error) {
        console.error(`[SilverlightPlugin] Could not expose ${name}:`, error);
      }
    }
  }

  function resolveNamedCallback(name) {
    const path = String(name || '').trim();
    if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(path)) return null;

    let owner = global;
    const parts = path.split('.');
    for (let index = 0; index < parts.length - 1; index++) {
      owner = owner && owner[parts[index]];
    }
    const callback = owner && owner[parts[parts.length - 1]];
    return typeof callback === 'function' ? callback.bind(owner) : null;
  }

  function invokeCallback(callback, args, label) {
    if (typeof callback !== 'function') return;
    try {
      callback(...args);
    } catch (error) {
      console.error(`[SilverlightPlugin] ${label} callback failed:`, error);
    }
  }

  document.addEventListener('silverlight:rendered', event => {
    const container = event.target;
    if (!(container instanceof Element) ||
        !container.classList.contains('silverlight-plugin-container')) {
      return;
    }

    const svg = container.querySelector('svg');
    if (!svg) return;

    const payload = decodeEventDetail(event);
    const params = {
      ...serialisableRecord(payload.params),
      ...serialisableRecord(container.__slProperties),
    };
    const host = buildHostObject(container, svg, params);
    container.__sl = host;
    exposeHostProperties(container, host);

    if (container.__slLoaded) return;
    container.__slLoaded = true;

    const eventCallback = container.__slEvents && container.__slEvents.onLoad;
    const namedCallback = resolveNamedCallback(params.onload);
    invokeCallback(
      eventCallback || namedCallback,
      [container, null, host],
      'onLoad'
    );
  }, true);

  document.addEventListener('silverlight:error', event => {
    const container = event.target;
    if (!(container instanceof Element) ||
        !container.classList.contains('silverlight-plugin-container')) {
      return;
    }

    const payload = decodeEventDetail(event);
    const params = {
      ...serialisableRecord(payload.params),
      ...serialisableRecord(container.__slProperties),
    };
    const errorArgs = {
      ErrorCode: 1001,
      ErrorMessage: payload.message || 'Silverlight compatibility error',
      ErrorType: 'RuntimeError',
    };
    const eventCallback = container.__slEvents && container.__slEvents.onError;
    const namedCallback = resolveNamedCallback(params.onerror);
    invokeCallback(
      eventCallback || namedCallback,
      [container, errorArgs],
      'onError'
    );
  }, true);

  const Silverlight = {
    version: SL_VERSION,
    __compatExtension: true,

    isInstalled(version) {
      if (!version) return true;
      const required = String(version).split('.').map(item => Number.parseInt(item, 10) || 0);
      const available = SL_VERSION.split('.').map(item => Number.parseInt(item, 10) || 0);
      const length = Math.max(required.length, available.length);
      for (let index = 0; index < length; index++) {
        const need = required[index] || 0;
        const have = available[index] || 0;
        if (have > need) return true;
        if (have < need) return false;
      }
      return true;
    },

    getVersion() {
      return SL_VERSION;
    },

    getInstallPath() {
      return '';
    },

    createDelegate(instance, method) {
      return function () {
        return method.apply(instance, arguments);
      };
    },

    onRequiredVersionAvailable(control, version, required, callback) {
      if (typeof callback === 'function') callback(control);
    },

    createObject(source, parentElement, id, properties, events) {
      return Silverlight.createObjectEx({
        source,
        parentElement,
        id: id || 'SilverlightControl',
        properties: properties || {},
        events: events || {},
      });
    },

    createObjectEx(params) {
      const options = params || {};
      const source = options.source || '';
      const parentElement = options.parentElement || document.body;
      const id = options.id || 'SilverlightControl';
      const properties = serialisableRecord(options.properties);
      const events = options.events || {};

      if (!(parentElement instanceof Element)) {
        throw new TypeError('Silverlight parentElement must be a DOM element.');
      }

      const container = createContainer(id, properties);
      container.__slEvents = events;
      container.__slProperties = properties;
      parentElement.appendChild(container);

      container.dispatchEvent(new CustomEvent('silverlight:create', {
        bubbles: true,
        detail: JSON.stringify({
          source: String(source),
          id,
          properties,
        }),
      }));

      return container;
    },
  };

  global.Silverlight = Silverlight;
  global.createSilverlight = function () {
    return Silverlight.createObject.apply(Silverlight, arguments);
  };
})(window);
