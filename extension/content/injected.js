/**
 * injected.js — Runs in the PAGE context (not the extension's isolated world).
 *
 * Exposes the Silverlight JavaScript API that Silverlight 1.0 web applications
 * expect to find on window.Silverlight.  Also injects the parser, renderer and
 * animation engine (loaded via separate <script> tags injected by content.js
 * before this file) and sets up rendering for both programmatic creation and
 * <object>/<embed> tags.
 *
 * Cross-platform: this is pure JavaScript with no OS-specific code — the same
 * code runs on Chrome, Chromium, Firefox (including Developer Edition, ESR and
 * Enterprise), Edge and Opera on Windows, macOS and Linux.
 */

(function (global) {
  'use strict';

  // ─── Version constants ──────────────────────────────────────────────────────
  const SL_VERSION = '1.0.30401.0';
  const SL_MIN_VERSION = '1.0';

  // ─── Internal helpers ───────────────────────────────────────────────────────

  function normaliseSize(v, fallback) {
    if (v === undefined || v === null || v === '') return fallback;
    if (typeof v === 'string' && v.endsWith('%')) return v;
    const n = parseInt(v, 10);
    return isNaN(n) ? fallback : n + 'px';
  }

  function createContainer(id, properties) {
    const el = document.createElement('div');
    el.id = id;
    el.className = 'silverlight-plugin-container';
    el.style.cssText = [
      `width:${normaliseSize(properties.width, '400px')}`,
      `height:${normaliseSize(properties.height, '300px')}`,
      'display:inline-block',
      'position:relative',
      'overflow:hidden',
    ].join(';');
    if (properties.background) {
      el.style.background = properties.background;
    }
    return el;
  }

  // ─── Rendering bridge ───────────────────────────────────────────────────────
  //
  // The content script fetches the XAML and fires a 'silverlight:render' event
  // on the container element.  We listen for that event here (page world) and
  // call the renderer (also loaded in page world).

  function attachRenderListener(container, onLoad) {
    container.addEventListener('silverlight:render', function handler(evt) {
      container.removeEventListener('silverlight:render', handler);
      const { xaml, width, height, background, windowless, params } = evt.detail;

      try {
        // XamlParser and XamlRenderer are defined by the page-world scripts
        // loaded before this file.
        const parser   = new global.XamlParser();
        const tree     = parser.parse(xaml);
        const renderer = new global.XamlRenderer(width, height, background, windowless);
        const { svg, nameRegistry } = renderer.render(tree);
        container.innerHTML = '';
        container.appendChild(svg);

        // Start any top-level animations
        if (global.AnimationEngine && tree.children) {
          tree.children.forEach(child => {
            if (child.type === 'Storyboard' &&
                (child.properties.AutoPlay === 'true' ||
                 child.properties.AutoPlay === undefined)) {
              const engine = new global.AnimationEngine(svg, nameRegistry);
              engine.start(child);
            }
          });
        }

        // Expose a minimal JavaScript object API on the container so page
        // scripts can call container.content.findName(), etc.
        container.__sl = buildHostObject(container, svg, nameRegistry, params);

        if (typeof onLoad === 'function') {
          try { onLoad(container, null, container.__sl); } catch (_) {}
        }
      } catch (err) {
        // Build error UI with DOM methods so that err.message (which may
        // originate from untrusted XML) is never interpreted as HTML.
        const errDiv = document.createElement('div');
        errDiv.style.cssText = 'font:12px sans-serif;color:red;padding:8px';
        errDiv.textContent = 'Silverlight render error: ' + err.message;
        container.innerHTML = '';
        container.appendChild(errDiv);
        console.error('[SilverlightPlugin] Render error:', err);
      }
    });

    // Also handle XBAP rendering
    container.addEventListener('silverlight:render-xbap', function handler(evt) {
      container.removeEventListener('silverlight:render-xbap', handler);
      const { xaml, width, height, background } = evt.detail;

      try {
        const parser   = new global.XamlParser({ mode: 'xbap' });
        const tree     = parser.parse(xaml);
        const renderer = new global.XamlRenderer(width, height, background, false, { mode: 'xbap' });
        const { svg, nameRegistry } = renderer.render(tree);
        container.innerHTML = '';
        container.appendChild(svg);
        container.__sl = buildHostObject(container, svg, nameRegistry, {});
      } catch (err) {
        const errDiv = document.createElement('div');
        errDiv.style.cssText = 'font:12px sans-serif;color:red;padding:8px';
        errDiv.textContent = 'XBAP render error: ' + err.message;
        container.innerHTML = '';
        container.appendChild(errDiv);
        console.error('[SilverlightPlugin] XBAP render error:', err);
      }
    });
  }

  // ─── Host object (returned by createObject, also on container.__sl) ─────────

  function buildHostObject(container, svg, nameRegistry, params) {
    const host = {
      content: {
        /**
         * Find a named element by its x:Name / Name attribute.
         * Returns a proxy object that lets JS get/set XAML properties.
         */
        findName: function (name) {
          const el = nameRegistry[name];
          if (!el) return null;
          return buildElementProxy(el, nameRegistry);
        },
        /**
         * Create a XAML object from a string fragment (Silverlight 1.0 API).
         */
        createFromXaml: function (xamlFragment, addNameScope) {
          try {
            const parser = new global.XamlParser();
            const tree   = parser.parse(
              `<Canvas xmlns="http://schemas.microsoft.com/client/2007">${xamlFragment}</Canvas>`
            );
            const renderer = new global.XamlRenderer(0, 0, 'transparent', false);
            const { svg: frag, nameRegistry: fragRegistry } = renderer.render(tree);
            // Merge name registries
            Object.assign(nameRegistry, fragRegistry);
            return frag.firstElementChild || frag;
          } catch (e) {
            console.error('[SilverlightPlugin] createFromXaml error:', e);
            return null;
          }
        },
        root: svg,
      },
      settings: {
        version:     SL_VERSION,
        windowless:  (params.isWindowless || 'false') === 'true',
        background:  params.background || 'transparent',
        framerate:   parseInt(params.framerate || '24', 10),
      },
      // Minimal InitParams support
      initParams: params.initParams || '',
    };
    return host;
  }

  // ─── Element proxy (findName result) ────────────────────────────────────────

  function buildElementProxy(svgEl, nameRegistry) {
    return new Proxy({}, {
      get(_, prop) {
        // Standard XAML property read
        const val = svgEl.getAttribute(prop) || svgEl.style[prop];
        if (val !== null && val !== undefined) return val;
        // Event attachment
        if (prop.startsWith('add_')) {
          const evtName = prop.slice(4).toLowerCase();
          return function (handler) {
            svgEl.addEventListener(evtName, handler);
          };
        }
        if (prop.startsWith('remove_')) {
          const evtName = prop.slice(7).toLowerCase();
          return function (handler) {
            svgEl.removeEventListener(evtName, handler);
          };
        }
        // Children
        if (prop === 'children') {
          return { count: svgEl.children.length };
        }
        return undefined;
      },
      set(_, prop, value) {
        // Map common XAML properties to SVG/CSS
        applyPropertyToElement(svgEl, prop, String(value));
        return true;
      },
    });
  }

  function applyPropertyToElement(el, prop, value) {
    const map = {
      Opacity:      v => { el.style.opacity = v; },
      Visibility:   v => { el.style.visibility = v === 'Collapsed' ? 'hidden' : 'visible'; },
      'Canvas.Left':v => { el.setAttribute('x', v); el.style.left = v + 'px'; },
      'Canvas.Top': v => { el.setAttribute('y', v); el.style.top  = v + 'px'; },
      Width:        v => { el.setAttribute('width', v); el.style.width = v + 'px'; },
      Height:       v => { el.setAttribute('height', v); el.style.height = v + 'px'; },
      Fill:         v => { el.setAttribute('fill', cssColor(v)); },
      Stroke:       v => { el.setAttribute('stroke', cssColor(v)); },
      StrokeThickness: v => { el.setAttribute('stroke-width', v); },
      Text:         v => { el.textContent = v; },
      FontSize:     v => { el.setAttribute('font-size', v); el.style.fontSize = v + 'px'; },
      FontFamily:   v => { el.setAttribute('font-family', v); },
    };
    if (map[prop]) {
      map[prop](value);
    } else {
      el.setAttribute(prop, value);
    }
  }

  // ─── Color helper ───────────────────────────────────────────────────────────

  function cssColor(v) {
    if (!v) return 'none';
    v = v.trim();
    // #AARRGGBB → rgba()
    if (/^#[0-9A-Fa-f]{8}$/.test(v)) {
      const a = parseInt(v.slice(1,3), 16) / 255;
      const r = parseInt(v.slice(3,5), 16);
      const g = parseInt(v.slice(5,7), 16);
      const b = parseInt(v.slice(7,9), 16);
      return `rgba(${r},${g},${b},${a.toFixed(3)})`;
    }
    // #RGB → #RRGGBB
    if (/^#[0-9A-Fa-f]{3}$/.test(v)) {
      return '#' + v[1]+v[1]+v[2]+v[2]+v[3]+v[3];
    }
    // sc#A,R,G,B (scRGB)
    if (/^sc#/.test(v)) {
      const parts = v.slice(3).split(',').map(Number);
      const toB = x => Math.round(Math.min(1, Math.max(0, x)) * 255);
      return `rgba(${toB(parts[1])},${toB(parts[2])},${toB(parts[3])},${parts[0].toFixed(3)})`;
    }
    return v; // named colour or #RRGGBB — pass through to SVG
  }

  // ─── Public Silverlight API ──────────────────────────────────────────────────

  const Silverlight = {
    // ── Static metadata ─────────────────────────────────────────────────────
    version: SL_VERSION,

    /**
     * Returns true for any version ≤ SL_VERSION so pages think Silverlight
     * is available.
     */
    isInstalled: function (version) {
      if (!version) return true;
      const parts = String(version).split('.');
      const myParts = SL_VERSION.split('.');
      for (let i = 0; i < parts.length; i++) {
        const required = parseInt(parts[i], 10) || 0;
        const have     = parseInt(myParts[i], 10) || 0;
        if (have > required) return true;
        if (have < required) return false;
      }
      return true;
    },

    getVersion: function () { return SL_VERSION; },
    getInstallPath: function () { return ''; },

    // ── Utility ─────────────────────────────────────────────────────────────

    /**
     * Creates a bound delegate — a common Silverlight 1.0 helper.
     */
    createDelegate: function (instance, method) {
      return function () { return method.apply(instance, arguments); };
    },

    /**
     * Called by some apps to handle the "version not installed" case.
     * Since we emulate Silverlight, we treat the required version as available.
     */
    onRequiredVersionAvailable: function (control, version, required, cb) {
      if (typeof cb === 'function') cb(control);
    },

    // ── Control creation ────────────────────────────────────────────────────

    /**
     * Silverlight.createObject — classic Silverlight 1.0 method.
     *
     * @param {string}  source        - XAML file URL
     * @param {Element} parentElement - DOM element to append control to
     * @param {string}  id            - Control HTML id
     * @param {Object}  properties    - width, height, background, version, etc.
     * @param {Object}  events        - { onLoad, onError, onFullScreenChange }
     * @returns {HTMLElement} The container element
     */
    createObject: function (source, parentElement, id, properties, events) {
      return Silverlight.createObjectEx({
        source:        source,
        parentElement: parentElement,
        id:            id || 'SilverlightControl',
        properties:    properties || {},
        events:        events     || {},
      });
    },

    /**
     * Silverlight.createObjectEx — extended version (params object).
     *
     * @param {Object} params
     * @returns {HTMLElement} The container element
     */
    createObjectEx: function (params) {
      const source        = params.source        || '';
      const parentElement = params.parentElement || document.body;
      const id            = params.id            || 'SilverlightControl';
      const properties    = params.properties    || {};
      const events        = params.events        || {};

      const container = createContainer(id, properties);
      parentElement.appendChild(container);

      // Store event handlers on the element so the content script can call
      // them after rendering.
      container.__slEvents = events;
      if (typeof events.onLoad === 'function') {
        container.addEventListener('silverlight:loaded', function (e) {
          try { events.onLoad(container, null, container.__sl); } catch (_) {}
        });
      }
      if (typeof events.onError === 'function') {
        container.addEventListener('silverlight:error', function (e) {
          try { events.onError(e.detail); } catch (_) {}
        });
      }

      attachRenderListener(container, events.onLoad);

      // Notify the content script (extension world) to fetch the XAML
      container.dispatchEvent(new CustomEvent('silverlight:create', {
        bubbles: true,
        detail: {
          source:     source,
          id:         id,
          properties: properties,
        },
      }));

      return container;
    },
  };

  // ─── Expose globally ────────────────────────────────────────────────────────
  global.Silverlight = Silverlight;

  // Also expose helpers used by some Silverlight 1.0 apps
  global.createSilverlight = function () {
    return Silverlight.createObject.apply(Silverlight, arguments);
  };

  // ─── Auto-wire <object>/<embed> elements ────────────────────────────────────
  // When the content script replaces a Silverlight element it creates a container
  // with class "silverlight-plugin-container" and fires silverlight:render on it.
  // We attach render listeners to those containers from the page world too so
  // the renderer (page world) is always available.
  function wireExistingContainers() {
    document.querySelectorAll('.silverlight-plugin-container').forEach(c => {
      if (!c.__slWired) {
        c.__slWired = true;
        attachRenderListener(c, null);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireExistingContainers);
  } else {
    wireExistingContainers();
  }

  // Watch for containers added later (e.g. from object tags found after load)
  const obs = new MutationObserver(mutations => {
    mutations.forEach(m => {
      m.addedNodes.forEach(n => {
        if (n.nodeType === 1 && n.classList &&
            n.classList.contains('silverlight-plugin-container') && !n.__slWired) {
          n.__slWired = true;
          attachRenderListener(n, null);
        }
      });
    });
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });

})(window);
