/**
 * xaml-renderer.js — Converts a parsed XAML node tree into an SVG element.
 *
 * Supports both Silverlight 1.0 elements and a useful subset of WPF elements
 * (needed for XBAP applications).
 *
 * Rendering strategy
 * ──────────────────
 * • SVG is used throughout because it maps naturally to the XAML vector model.
 * • Animations are handled by animation-engine.js (also loaded in page world).
 * • A nameRegistry object is returned alongside the root SVG element so that
 *   JS code can call findName() to get live SVG element references.
 *
 * Cross-platform: pure SVG/DOM — works identically on all platforms.
 */

(function (global) {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const XLINK  = 'http://www.w3.org/1999/xlink';

  // ─── Color parsing ─────────────────────────────────────────────────────────

  /** Convert a Silverlight/WPF color string to a CSS-compatible color. */
  function toSvgColor(v) {
    if (!v || v === 'Transparent' || v === 'transparent') return 'transparent';
    v = v.trim();
    // #AARRGGBB (Silverlight/WPF 8-digit hex) → rgba()
    if (/^#[0-9A-Fa-f]{8}$/.test(v)) {
      const a = parseInt(v.slice(1, 3), 16) / 255;
      const r = parseInt(v.slice(3, 5), 16);
      const g = parseInt(v.slice(5, 7), 16);
      const b = parseInt(v.slice(7, 9), 16);
      return `rgba(${r},${g},${b},${a.toFixed(3)})`;
    }
    // sc#A,R,G,B (scRGB float)
    if (/^sc#/i.test(v)) {
      const parts = v.slice(3).split(',').map(Number);
      const clamp = x => Math.round(Math.min(1, Math.max(0, x)) * 255);
      return `rgba(${clamp(parts[1])},${clamp(parts[2])},${clamp(parts[3])},${parts[0].toFixed(3)})`;
    }
    // #RGB shorthand
    if (/^#[0-9A-Fa-f]{3}$/.test(v)) {
      return '#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3];
    }
    return v; // named colour or #RRGGBB — pass through as-is
  }

  // ─── Transform parsing ─────────────────────────────────────────────────────

  function parseTransformNode(node) {
    if (!node) return '';
    if (typeof node === 'string') return node; // raw SVG transform string

    const p = node.properties || {};
    switch (node.type) {
      case 'TranslateTransform':
        return `translate(${p.X || 0},${p.Y || 0})`;
      case 'RotateTransform': {
        const cx = p.CenterX || 0;
        const cy = p.CenterY || 0;
        return `rotate(${p.Angle || 0},${cx},${cy})`;
      }
      case 'ScaleTransform': {
        const cx = p.CenterX || 0;
        const cy = p.CenterY || 0;
        return `translate(${cx},${cy}) scale(${p.ScaleX !== undefined ? p.ScaleX : 1},${p.ScaleY !== undefined ? p.ScaleY : 1}) translate(${-cx},${-cy})`;
      }
      case 'SkewTransform':
        return `skewX(${p.AngleX || 0}) skewY(${p.AngleY || 0})`;
      case 'MatrixTransform': {
        const m = p.Matrix || '1,0,0,1,0,0';
        return `matrix(${m.replace(/\s+/g, ',')})`;
      }
      case 'TransformGroup': {
        const parts = (Array.isArray(node.children) ? node.children : [])
          .map(parseTransformNode)
          .filter(Boolean);
        return parts.join(' ');
      }
      default:
        return '';
    }
  }

  // ─── Brush rendering ───────────────────────────────────────────────────────

  let _defCounter = 0;

  /**
   * Materialise a brush node into a fill/stroke value and optionally add
   * gradient/pattern <defs> to the SVG.
   *
   * @param {Object|string|null} brush - Node or plain color string
   * @param {SVGElement} defs         - <defs> element to append gradients to
   * @returns {string} SVG fill/stroke value (colour or url(#id))
   */
  function resolveBrush(brush, defs, resolveResourceUrl) {
    if (!brush) return 'none';
    if (typeof brush === 'string') return toSvgColor(brush);

    const p = brush.properties || {};

    switch (brush.type) {
      case 'SolidColorBrush':
        return toSvgColor(p.Color || 'Black');

      case 'LinearGradientBrush': {
        const id     = 'slg-lg-' + (++_defCounter);
        const el     = svgEl('linearGradient', { id });
        const spread = p.SpreadMethod || 'pad';
        el.setAttribute('spreadMethod', spread.toLowerCase());

        // startPoint / endPoint: "x1,y1" format
        const sp = (p.StartPoint || '0,0').split(',');
        const ep = (p.EndPoint   || '1,1').split(',');
        el.setAttribute('x1', sp[0]); el.setAttribute('y1', sp[1]);
        el.setAttribute('x2', ep[0]); el.setAttribute('y2', ep[1]);
        el.setAttribute('gradientUnits', 'objectBoundingBox');

        const stops = getGradientStops(brush);
        stops.forEach(s => {
          const stop = svgEl('stop');
          stop.setAttribute('offset', s.offset);
          const color = toSvgColor(s.color);
          const opacity = s.opacity !== undefined ? s.opacity : 1;
          stop.setAttribute('stop-color',   color);
          stop.setAttribute('stop-opacity', opacity);
          el.appendChild(stop);
        });
        defs.appendChild(el);
        return `url(#${id})`;
      }

      case 'RadialGradientBrush': {
        const id = 'slg-rg-' + (++_defCounter);
        const el = svgEl('radialGradient', { id });
        el.setAttribute('gradientUnits', 'objectBoundingBox');

        const center  = (p.Center        || '0.5,0.5').split(',');
        const origin  = (p.GradientOrigin || p.Center || '0.5,0.5').split(',');
        const rx      = p.RadiusX !== undefined ? p.RadiusX : 0.5;
        const ry      = p.RadiusY !== undefined ? p.RadiusY : 0.5;

        el.setAttribute('cx', center[0]);
        el.setAttribute('cy', center[1]);
        el.setAttribute('fx', origin[0]);
        el.setAttribute('fy', origin[1]);
        el.setAttribute('r',  Math.max(parseFloat(rx), parseFloat(ry)));

        const stops = getGradientStops(brush);
        stops.forEach(s => {
          const stop = svgEl('stop');
          stop.setAttribute('offset', s.offset);
          stop.setAttribute('stop-color',   toSvgColor(s.color));
          stop.setAttribute('stop-opacity', s.opacity !== undefined ? s.opacity : 1);
          el.appendChild(stop);
        });
        defs.appendChild(el);
        return `url(#${id})`;
      }

      case 'ImageBrush': {
        const id  = 'slg-ip-' + (++_defCounter);
        const pat = svgEl('pattern', {
          id,
          patternUnits: 'objectBoundingBox',
          width: '1', height: '1',
        });
        const img = svgEl('image', { width: '100%', height: '100%' });
        const source = resolveResourceUrl
          ? resolveResourceUrl(p.ImageSource || '')
          : '';
        img.setAttributeNS(XLINK, 'href', source);
        img.setAttribute('href', source);
        pat.appendChild(img);
        defs.appendChild(pat);
        return `url(#${id})`;
      }

      case 'VideoBrush': {
        // VideoBrush requires a live <video> element — we fall back to a
        // dark fill with an explanatory title.
        return '#111';
      }

      default:
        return toSvgColor(p.Color || brush.type);
    }
  }

  function getGradientStops(brushNode) {
    const stops = [];
    const children = Array.isArray(brushNode.children) ? brushNode.children : [];
    const stopsFromChildren = children.filter(c => c.type === 'GradientStop');

    const stopNodes =
      stopsFromChildren.length > 0 ? stopsFromChildren :
      (brushNode.properties && Array.isArray(brushNode.properties.GradientStops)
        ? brushNode.properties.GradientStops
        : []);

    stopNodes.forEach(s => {
      const p = s.properties || {};
      stops.push({
        offset:  p.Offset  !== undefined ? p.Offset  : 0,
        color:   p.Color   || 'Black',
        opacity: p.Opacity !== undefined ? p.Opacity : 1,
      });
    });
    return stops;
  }

  // ─── SVG element factory ───────────────────────────────────────────────────

  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(k => el.setAttribute(k, attrs[k]));
    }
    return el;
  }

  // ─── Renderer ──────────────────────────────────────────────────────────────

  /**
   * @param {number}  width
   * @param {number}  height
   * @param {string}  background
   * @param {boolean} windowless
   * @param {Object}  [options]
   * @param {'silverlight'|'xbap'} [options.mode]
   */
  function XamlRenderer(width, height, background, windowless, options) {
    const rendererOptions = options || {};
    this.width      = width      || 400;
    this.height     = height     || 300;
    this.background = background || 'transparent';
    this.windowless = !!windowless;
    this.mode       = rendererOptions.mode || 'silverlight';
    this.baseUrl    = rendererOptions.baseUrl || '';
    this.resourceResolver =
      typeof rendererOptions.resourceResolver === 'function'
        ? rendererOptions.resourceResolver
        : null;
  }

  XamlRenderer.prototype._resolveResourceUrl = function (rawValue) {
    const raw = String(rawValue || '').trim();
    if (!raw) return '';

    let resolved = '';
    try {
      if (this.resourceResolver) {
        resolved = this.resourceResolver(raw) || '';
      } else if (this.baseUrl) {
        resolved = new URL(raw, this.baseUrl).href;
      } else if (/^(?:https?|blob|data):/i.test(raw)) {
        resolved = raw;
      }
    } catch {
      return '';
    }

    if (/^https?:\/\//i.test(resolved) || /^blob:/i.test(resolved)) {
      return resolved;
    }
    if (/^data:(?:image|audio|video)\//i.test(resolved)) {
      return resolved;
    }
    return '';
  };

  /**
   * Render a parsed XAML tree into an SVG element.
   *
   * @param {Object} tree - Root node from XamlParser
   * @returns {{ svg: SVGElement, nameRegistry: Object }}
   */
  XamlRenderer.prototype.render = function (tree) {
    this.nameRegistry = {};

    const svg = svgEl('svg', {
      xmlns:   SVG_NS,
      width:   this.width,
      height:  this.height,
      viewBox: `0 0 ${this.width} ${this.height}`,
      style:   'display:block;overflow:hidden',
    });

    this.defs = svgEl('defs');
    svg.appendChild(this.defs);

    // Background rect
    if (this.background && this.background !== 'transparent') {
      const bg = svgEl('rect', {
        x: 0, y: 0,
        width:  this.width,
        height: this.height,
        fill:   toSvgColor(this.background),
      });
      svg.appendChild(bg);
    }

    // Storyboards at the root level (Silverlight 1.0 puts them inside Canvas)
    // will be processed by animation-engine.js.  We still need to register
    // their target names.
    this._renderChildren(tree.children || [], svg, this.nameRegistry);

    return { svg, nameRegistry: this.nameRegistry };
  };

  XamlRenderer.prototype._renderChildren = function (children, parent, nameRegistry) {
    if (!children) return;
    const sorted = children.slice().sort((a, b) => {
      const za = parseInt((a.properties && a.properties['Canvas.ZIndex']) || 0, 10);
      const zb = parseInt((b.properties && b.properties['Canvas.ZIndex']) || 0, 10);
      return za - zb;
    });
    sorted.forEach(child => {
      const el = this._renderNode(child, nameRegistry);
      if (el) parent.appendChild(el);
    });
  };

  XamlRenderer.prototype._renderNode = function (node, nameRegistry) {
    if (!node) return null;

    let el = null;

    switch (node.type) {
      // ── Containers ────────────────────────────────────────────────────────
      case 'Canvas':       el = this._renderCanvas(node, nameRegistry);      break;
      case 'StackPanel':   el = this._renderStackPanel(node, nameRegistry);  break;
      case 'Grid':         el = this._renderGrid(node, nameRegistry);        break;
      case 'Border':       el = this._renderBorder(node, nameRegistry);      break;
      case 'ScrollViewer': el = this._renderScrollViewer(node, nameRegistry);break;
      case 'UserControl':
      case 'Page':
      case 'Window':       el = this._renderRoot(node, nameRegistry);        break;

      // ── Shapes ────────────────────────────────────────────────────────────
      case 'Rectangle':    el = this._renderRectangle(node, nameRegistry);   break;
      case 'Ellipse':      el = this._renderEllipse(node, nameRegistry);     break;
      case 'Line':         el = this._renderLine(node, nameRegistry);        break;
      case 'Polyline':     el = this._renderPolyline(node, nameRegistry);    break;
      case 'Polygon':      el = this._renderPolygon(node, nameRegistry);     break;
      case 'Path':         el = this._renderPath(node, nameRegistry);        break;

      // ── Text ──────────────────────────────────────────────────────────────
      case 'TextBlock':    el = this._renderTextBlock(node, nameRegistry);   break;
      case 'Run':          el = this._renderRun(node, nameRegistry);         break;
      case 'LineBreak':    el = svgEl('tspan', { dy: '1.2em', x: '0' });    break;
      case 'Glyphs':       el = this._renderGlyphs(node, nameRegistry);      break;

      // ── Media ─────────────────────────────────────────────────────────────
      case 'Image':        el = this._renderImage(node, nameRegistry);       break;
      case 'MediaElement': el = this._renderMedia(node, nameRegistry);       break;

      // ── Animation containers (no visual output) ───────────────────────────
      case 'Storyboard':
      case 'DoubleAnimation':
      case 'DoubleAnimationUsingKeyFrames':
      case 'ColorAnimation':
      case 'ColorAnimationUsingKeyFrames':
      case 'PointAnimation':
      case 'PointAnimationUsingKeyFrames':
      case 'BeginStoryboard':
      case 'EventTrigger':
        // Stored in parent node properties / children; animation-engine handles
        el = null;
        break;

      // ── WPF-specific ──────────────────────────────────────────────────────
      case 'Button':       el = this._renderButton(node, nameRegistry);      break;
      case 'TextBox':      el = this._renderTextBox(node, nameRegistry);     break;
      case 'Label':        el = this._renderLabel(node, nameRegistry);       break;
      case 'Image':        el = this._renderImage(node, nameRegistry);       break;

      default:
        // Unknown element — try to render its children (transparent wrapper)
        el = this._renderGenericContainer(node, nameRegistry);
        break;
    }

    if (!el) return null;

    // Register by name
    if (node.name) {
      nameRegistry[node.name] = el;
      el.setAttribute('data-silverlight-name', node.name);
    }

    // Apply common properties
    this._applyCommonProps(node, el);

    return el;
  };

  // ─── Common property application ───────────────────────────────────────────

  XamlRenderer.prototype._applyCommonProps = function (node, el) {
    const p = node.properties || {};

    // Opacity
    if (p.Opacity !== undefined) el.setAttribute('opacity', p.Opacity);

    // Visibility
    if (p.Visibility === 'Collapsed') {
      el.style.display = 'none';
    } else if (p.Visibility === 'Hidden') {
      el.style.visibility = 'hidden';
    }

    // Canvas.Left / Canvas.Top (applied to groups via translate)
    // (individual renderers apply these; we handle the transform here)
    const left = parseFloat(p['Canvas.Left'] || 0);
    const top  = parseFloat(p['Canvas.Top']  || 0);
    if (left !== 0 || top !== 0) {
      const existing = el.getAttribute('transform') || '';
      const prefix   = existing ? existing + ' ' : '';
      el.setAttribute('transform', prefix + `translate(${left},${top})`);
    }

    // RenderTransform
    if (p.RenderTransform) {
      const ts = parseTransformNode(p.RenderTransform);
      if (ts) {
        const existing = el.getAttribute('transform') || '';
        const prefix   = existing ? existing + ' ' : '';
        el.setAttribute('transform', prefix + ts);
      }
    }

    // RenderTransformOrigin — handled by wrapping in an extra group
    // (simplified: ignore for now; animation-engine.js uses it)

    // Cursor
    if (p.Cursor) {
      const cursorMap = {
        Hand: 'pointer', Arrow: 'default', Wait: 'wait',
        Cross: 'crosshair', None: 'none',
      };
      el.style.cursor = cursorMap[p.Cursor] || p.Cursor.toLowerCase();
    }

    // Clip
    if (p.Clip) {
      // Basic support: rectangular clips from "M x,y L x,y ..." strings
      const clipId = 'slg-clip-' + (++_defCounter);
      const clipPath = svgEl('clipPath', { id: clipId });
      if (typeof p.Clip === 'string') {
        const pr = svgEl('path', { d: p.Clip });
        clipPath.appendChild(pr);
      } else if (p.Clip.type === 'RectangleGeometry') {
        const r  = p.Clip.properties || {};
        const rr = r.Rect || '0,0,100,100';
        const parts = rr.split(',').map(parseFloat);
        clipPath.appendChild(svgEl('rect', {
          x: parts[0] || 0, y: parts[1] || 0,
          width:  parts[2] || 100, height: parts[3] || 100,
        }));
      }
      this.defs.appendChild(clipPath);
      el.setAttribute('clip-path', `url(#${clipId})`);
    }

    // Tag / IsHitTestVisible
    if (p.IsHitTestVisible === 'False' || p.IsHitTestVisible === 'false') {
      el.setAttribute('pointer-events', 'none');
    }

    // ZIndex (handled at parent level via sort; add as data attr for reference)
    if (p['Canvas.ZIndex'] !== undefined) {
      el.setAttribute('data-z-index', p['Canvas.ZIndex']);
    }
  };

  // ─── Shape helpers ─────────────────────────────────────────────────────────

  XamlRenderer.prototype._applyShapeProps = function (node, el) {
    const p = node.properties || {};

    const fill   = p.Fill   || p.fill;
    const stroke = p.Stroke || p.stroke;

    el.setAttribute(
      'fill',
      fill ? resolveBrush(fill, this.defs, this._resolveResourceUrl.bind(this)) : 'Black'
    );
    el.setAttribute(
      'stroke',
      stroke ? resolveBrush(stroke, this.defs, this._resolveResourceUrl.bind(this)) : 'none'
    );

    if (p.StrokeThickness !== undefined)
      el.setAttribute('stroke-width',    p.StrokeThickness);
    if (p.StrokeDashArray !== undefined)
      el.setAttribute('stroke-dasharray', p.StrokeDashArray.replace(/\s+/g, ','));
    if (p.StrokeDashOffset !== undefined)
      el.setAttribute('stroke-dashoffset', p.StrokeDashOffset);
    if (p.StrokeLineJoin !== undefined)
      el.setAttribute('stroke-linejoin',  p.StrokeLineJoin.toLowerCase());
    if (p.StrokeStartLineCap !== undefined)
      el.setAttribute('stroke-linecap', p.StrokeStartLineCap.toLowerCase());
    if (p.Stretch !== undefined && p.Stretch !== 'None') {
      el.setAttribute('vector-effect', 'non-scaling-stroke');
    }
  };

  // ─── Canvas ────────────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderCanvas = function (node, nameRegistry) {
    const p   = node.properties || {};
    const g   = svgEl('g');
    const w   = parseFloat(p.Width  || 0);
    const h   = parseFloat(p.Height || 0);

    if (p.Background) {
      const bg = svgEl('rect', {
        x: 0, y: 0,
        width:  w || '100%',
        height: h || '100%',
        fill:   resolveBrush(
          p.Background,
          this.defs,
          this._resolveResourceUrl.bind(this)
        ),
      });
      g.appendChild(bg);
    }

    // Clip to canvas bounds if Width/Height set
    if (w > 0 && h > 0) {
      const clipId = 'slg-canvas-clip-' + (++_defCounter);
      const clip   = svgEl('clipPath', { id: clipId });
      clip.appendChild(svgEl('rect', { x: 0, y: 0, width: w, height: h }));
      this.defs.appendChild(clip);
      g.setAttribute('clip-path', `url(#${clipId})`);
    }

    this._renderChildren(node.children, g, nameRegistry);
    return g;
  };

  // ─── StackPanel ────────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderStackPanel = function (node, nameRegistry) {
    const p           = node.properties || {};
    const orientation = (p.Orientation || 'Vertical').toLowerCase();
    const g           = svgEl('g');
    let   offset      = 0;

    (node.children || []).forEach(child => {
      const childEl = this._renderNode(child, nameRegistry);
      if (!childEl) return;

      const cp  = child.properties || {};
      const w   = parseFloat(cp.Width  || 0);
      const h   = parseFloat(cp.Height || 0);
      const margin = parseMargin(cp.Margin);

      if (orientation === 'horizontal') {
        childEl.setAttribute('transform',
          `translate(${offset + margin.left},${margin.top})`);
        offset += w + margin.left + margin.right;
      } else {
        childEl.setAttribute('transform',
          `translate(${margin.left},${offset + margin.top})`);
        offset += h + margin.top + margin.bottom;
      }
      g.appendChild(childEl);
    });
    return g;
  };

  // ─── Grid ──────────────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderGrid = function (node, nameRegistry) {
    // Simplified: treat like a Canvas (absolute overlay)
    const g = svgEl('g');
    this._renderChildren(node.children, g, nameRegistry);
    return g;
  };

  // ─── Border ────────────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderBorder = function (node, nameRegistry) {
    const p  = node.properties || {};
    const g  = svgEl('g');
    const w  = parseFloat(p.Width  || 0);
    const h  = parseFloat(p.Height || 0);
    const cr = parseFloat(p.CornerRadius || 0);

    if ((p.Background || p.BorderBrush) && w > 0 && h > 0) {
      const rect = svgEl('rect', { x: 0, y: 0, width: w, height: h });
      if (cr > 0) { rect.setAttribute('rx', cr); rect.setAttribute('ry', cr); }
      if (p.Background) {
        rect.setAttribute(
          'fill',
          resolveBrush(p.Background, this.defs, this._resolveResourceUrl.bind(this))
        );
      }
      if (p.BorderBrush) {
        rect.setAttribute(
          'stroke',
          resolveBrush(p.BorderBrush, this.defs, this._resolveResourceUrl.bind(this))
        );
      }
      if (p.BorderThickness) rect.setAttribute('stroke-width', parseFloat(p.BorderThickness));
      g.appendChild(rect);
    }

    const content = p.Child || p.Content;
    if (content && typeof content === 'object') {
      const childEl = this._renderNode(content, nameRegistry);
      if (childEl) g.appendChild(childEl);
    }
    this._renderChildren(node.children, g, nameRegistry);
    return g;
  };

  // ─── ScrollViewer ──────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderScrollViewer = function (node, nameRegistry) {
    // SVG doesn't scroll — just clip and render the content
    return this._renderBorder(node, nameRegistry);
  };

  // ─── Root WPF elements (Window, Page, UserControl) ─────────────────────────

  XamlRenderer.prototype._renderRoot = function (node, nameRegistry) {
    const g = svgEl('g');
    const p = node.properties || {};
    if (p.Background) {
      const bg = svgEl('rect', {
        x: 0, y: 0, width: '100%', height: '100%',
        fill: resolveBrush(
          p.Background,
          this.defs,
          this._resolveResourceUrl.bind(this)
        ),
      });
      g.appendChild(bg);
    }
    const content = p.Content;
    if (content && typeof content === 'object') {
      const childEl = this._renderNode(content, nameRegistry);
      if (childEl) g.appendChild(childEl);
    }
    this._renderChildren(node.children, g, nameRegistry);
    return g;
  };

  // ─── Generic transparent container ─────────────────────────────────────────

  XamlRenderer.prototype._renderGenericContainer = function (node, nameRegistry) {
    const g = svgEl('g');
    this._renderChildren(node.children, g, nameRegistry);
    return g;
  };

  // ─── Rectangle ─────────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderRectangle = function (node, nameRegistry) {
    const p  = node.properties || {};
    const el = svgEl('rect', {
      x:      0,
      y:      0,
      width:  p.Width  || 0,
      height: p.Height || 0,
    });
    if (p.RadiusX) el.setAttribute('rx', p.RadiusX);
    if (p.RadiusY) el.setAttribute('ry', p.RadiusY);
    this._applyShapeProps(node, el);
    return el;
  };

  // ─── Ellipse ───────────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderEllipse = function (node, nameRegistry) {
    const p  = node.properties || {};
    const w  = parseFloat(p.Width  || 0);
    const h  = parseFloat(p.Height || 0);
    const el = svgEl('ellipse', { cx: w / 2, cy: h / 2, rx: w / 2, ry: h / 2 });
    this._applyShapeProps(node, el);
    return el;
  };

  // ─── Line ──────────────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderLine = function (node, nameRegistry) {
    const p  = node.properties || {};
    const el = svgEl('line', {
      x1: p.X1 || 0, y1: p.Y1 || 0,
      x2: p.X2 || 0, y2: p.Y2 || 0,
    });
    this._applyShapeProps(node, el);
    return el;
  };

  // ─── Polyline / Polygon ────────────────────────────────────────────────────

  XamlRenderer.prototype._renderPolyline = function (node, nameRegistry) {
    const p  = node.properties || {};
    const el = svgEl('polyline', { points: (p.Points || '').replace(/\s+/g, ' ') });
    this._applyShapeProps(node, el);
    return el;
  };

  XamlRenderer.prototype._renderPolygon = function (node, nameRegistry) {
    const p  = node.properties || {};
    const el = svgEl('polygon', { points: (p.Points || '').replace(/\s+/g, ' ') });
    if (p.FillRule) el.setAttribute('fill-rule', p.FillRule === 'NonZero' ? 'nonzero' : 'evenodd');
    this._applyShapeProps(node, el);
    return el;
  };

  // ─── Path ──────────────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderPath = function (node, nameRegistry) {
    const p  = node.properties || {};
    const d  = typeof p.Data === 'string' ? p.Data :
               (p.Data && p.Data.type === 'PathGeometry' ? buildPathGeometry(p.Data) : '');
    const el = svgEl('path', { d });
    if (p.FillRule) el.setAttribute('fill-rule', p.FillRule === 'NonZero' ? 'nonzero' : 'evenodd');
    this._applyShapeProps(node, el);
    return el;
  };

  function buildPathGeometry(node) {
    // Simplified PathGeometry to SVG path data
    const parts = [];
    (node.children || []).forEach(figure => {
      if (figure.type !== 'PathFigure') return;
      const fp = figure.properties || {};
      parts.push(`M ${fp.StartPoint || '0,0'}`);
      (figure.children || []).forEach(seg => {
        const sp = seg.properties || {};
        switch (seg.type) {
          case 'LineSegment':  parts.push(`L ${sp.Point || '0,0'}`);               break;
          case 'BezierSegment':parts.push(`C ${sp.Point1||'0,0'} ${sp.Point2||'0,0'} ${sp.Point3||'0,0'}`); break;
          case 'QuadraticBezierSegment': parts.push(`Q ${sp.Point1||'0,0'} ${sp.Point2||'0,0'}`); break;
          case 'ArcSegment': {
            const pt  = sp.Point || '0,0';
            const sz  = (sp.Size || '10,10').split(',');
            const rot = sp.RotationAngle || 0;
            const la  = sp.IsLargeArc === 'True' ? 1 : 0;
            const sw  = sp.SweepDirection === 'Clockwise' ? 1 : 0;
            parts.push(`A ${sz[0]} ${sz[1]} ${rot} ${la} ${sw} ${pt}`);
            break;
          }
          case 'PolyLineSegment': parts.push(`L ${(sp.Points||'').replace(/\s+/g,' ')}`); break;
        }
      });
      if (fp.IsClosed === 'True') parts.push('Z');
    });
    return parts.join(' ');
  }

  // ─── TextBlock ─────────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderTextBlock = function (node, nameRegistry) {
    const p  = node.properties || {};
    const el = svgEl('text');

    el.setAttribute('x', 0);
    el.setAttribute('y', parseFloat(p.FontSize || 12));

    // Font
    if (p.FontFamily)  el.setAttribute('font-family', p.FontFamily);
    if (p.FontSize)    el.setAttribute('font-size',   p.FontSize);
    if (p.FontWeight)  el.setAttribute('font-weight', p.FontWeight.toLowerCase());
    if (p.FontStyle)   el.setAttribute('font-style',  p.FontStyle.toLowerCase());
    if (p.FontStretch) el.setAttribute('font-stretch', p.FontStretch.toLowerCase());

    // Color
    const fg = p.Foreground || p.foreground;
    if (fg) {
      el.setAttribute(
        'fill',
        resolveBrush(fg, this.defs, this._resolveResourceUrl.bind(this))
      );
    }

    // Text decorations
    if (p.TextDecorations === 'Underline') el.setAttribute('text-decoration', 'underline');

    // Text alignment
    const alignMap = { Center: 'middle', Right: 'end', Left: 'start' };
    if (p.TextAlignment) el.setAttribute('text-anchor', alignMap[p.TextAlignment] || 'start');

    // Wrapping (basic): SVG doesn't wrap text natively; we do manual line breaks
    const text = p.Text || '';
    if (text) {
      if (p.TextWrapping === 'Wrap' && p.Width) {
        wrapText(el, text, parseFloat(p.Width), parseFloat(p.FontSize || 12));
      } else {
        el.textContent = text;
      }
    }

    // Inline runs
    node.children.forEach(child => {
      if (child.type === 'Run' || child.type === 'LineBreak') {
        const childEl = this._renderNode(child, nameRegistry);
        if (childEl) el.appendChild(childEl);
      }
    });

    return el;
  };

  function wrapText(textEl, text, maxWidth, fontSize) {
    // Very simple word-wrap for SVG text
    const words   = text.split(' ');
    let   line    = '';
    let   lineNum = 0;
    const lineH   = fontSize * 1.25;

    words.forEach(word => {
      const test = line ? line + ' ' + word : word;
      // Approximate: 0.6 * fontSize per character
      if (test.length * fontSize * 0.6 > maxWidth && line) {
        const tspan = document.createElementNS(SVG_NS, 'tspan');
        tspan.setAttribute('x', 0);
        tspan.setAttribute('dy', lineNum === 0 ? 0 : lineH);
        tspan.textContent = line;
        textEl.appendChild(tspan);
        line = word;
        lineNum++;
      } else {
        line = test;
      }
    });
    if (line) {
      const tspan = document.createElementNS(SVG_NS, 'tspan');
      tspan.setAttribute('x', 0);
      tspan.setAttribute('dy', lineNum === 0 ? 0 : lineH);
      tspan.textContent = line;
      textEl.appendChild(tspan);
    }
  }

  // ─── Run ───────────────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderRun = function (node, nameRegistry) {
    const p    = node.properties || {};
    const span = svgEl('tspan');
    span.textContent = p.Text || '';
    if (p.Foreground) {
      span.setAttribute(
        'fill',
        resolveBrush(p.Foreground, this.defs, this._resolveResourceUrl.bind(this))
      );
    }
    if (p.FontSize)    span.setAttribute('font-size',   p.FontSize);
    if (p.FontWeight)  span.setAttribute('font-weight', p.FontWeight.toLowerCase());
    if (p.FontStyle)   span.setAttribute('font-style',  p.FontStyle.toLowerCase());
    if (p.FontFamily)  span.setAttribute('font-family', p.FontFamily);
    return span;
  };

  // ─── Image ─────────────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderImage = function (node, nameRegistry) {
    const p  = node.properties || {};
    const el = svgEl('image', {
      x: 0, y: 0,
      width:  p.Width  || 0,
      height: p.Height || 0,
    });
    const src = this._resolveResourceUrl(p.Source || p.ImageSource || '');
    el.setAttributeNS(XLINK, 'href', src);
    el.setAttribute('href', src);
    if (p.Stretch) {
      const stretchMap = {
        Fill:       'none',
        Uniform:    'xMidYMid meet',
        UniformToFill: 'xMidYMid slice',
        None:       'xMinYMin meet',
      };
      el.setAttribute('preserveAspectRatio', stretchMap[p.Stretch] || 'xMidYMid meet');
    }
    return el;
  };

  // ─── MediaElement ──────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderMedia = function (node, nameRegistry) {
    const p   = node.properties || {};
    const w   = parseFloat(p.Width  || 320);
    const h   = parseFloat(p.Height || 240);
    const src = this._resolveResourceUrl(p.Source || '');

    // SVG foreignObject lets us embed an HTML <video> element
    const fo  = svgEl('foreignObject', { x: 0, y: 0, width: w, height: h });
    const vid = document.createElement('video');
    vid.src          = src;
    vid.width        = w;
    vid.height       = h;
    vid.style.cssText = `width:${w}px;height:${h}px;display:block`;
    vid.autoplay     = p.AutoPlay !== 'False' && p.AutoPlay !== 'false';
    vid.loop         = p.IsLooping === 'True'  || p.IsLooping === 'true';
    vid.controls     = true;
    if (p.Volume !== undefined) vid.volume = parseFloat(p.Volume);
    if (p.IsMuted === 'True' || p.IsMuted === 'true') vid.muted = true;
    fo.appendChild(vid);
    return fo;
  };

  // ─── XPS Glyphs ────────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderGlyphs = function (node, nameRegistry) {
    const p = node.properties || {};
    const element = svgEl('text', {
      x: parseFloat(p.OriginX || 0),
      y: parseFloat(p.OriginY || p.FontRenderingEmSize || 12),
      'font-size': parseFloat(p.FontRenderingEmSize || 12),
      fill: toSvgColor(p.Fill || 'Black'),
      'xml:space': 'preserve',
    });

    if (p.FontFamily) element.setAttribute('font-family', p.FontFamily);
    if (Number.parseInt(p.BidiLevel || '0', 10) % 2 === 1) {
      element.setAttribute('direction', 'rtl');
      element.setAttribute('unicode-bidi', 'bidi-override');
    }
    if (p.CaretStops === 'None') element.style.userSelect = 'none';

    element.textContent = p.UnicodeString || '';
    return element;
  };

  // ─── WPF Button ────────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderButton = function (node, nameRegistry) {
    const p  = node.properties || {};
    const w  = parseFloat(p.Width  || 80);
    const h  = parseFloat(p.Height || 24);
    const g  = svgEl('g', { style: 'cursor:pointer' });

    const bg = svgEl('rect', {
      x: 0, y: 0, width: w, height: h, rx: 3, ry: 3,
      fill: resolveBrush(
        p.Background || '#DDD',
        this.defs,
        this._resolveResourceUrl.bind(this)
      ),
      stroke: resolveBrush(
        p.BorderBrush || '#888',
        this.defs,
        this._resolveResourceUrl.bind(this)
      ),
      'stroke-width': 1,
    });
    g.appendChild(bg);

    const txt = p.Content || '';
    if (typeof txt === 'string' && txt) {
      const t = svgEl('text', {
        x: w / 2, y: h / 2 + 4,
        'text-anchor': 'middle',
        'font-size': p.FontSize || 12,
        fill: resolveBrush(
          p.Foreground || '#000',
          this.defs,
          this._resolveResourceUrl.bind(this)
        ),
      });
      t.textContent = txt;
      g.appendChild(t);
    } else if (typeof txt === 'object') {
      const childEl = this._renderNode(txt, nameRegistry);
      if (childEl) g.appendChild(childEl);
    }
    return g;
  };

  // ─── WPF TextBox ───────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderTextBox = function (node, nameRegistry) {
    const p   = node.properties || {};
    const w   = parseFloat(p.Width  || 200);
    const h   = parseFloat(p.Height || 24);
    const fo  = svgEl('foreignObject', { x: 0, y: 0, width: w, height: h });
    const inp = document.createElement('input');
    inp.type  = 'text';
    inp.value = p.Text || '';
    inp.style.cssText = `width:${w}px;height:${h}px;box-sizing:border-box`;
    if (p.IsReadOnly === 'True') inp.readOnly = true;
    if (p.MaxLength) inp.maxLength = parseInt(p.MaxLength, 10);
    fo.appendChild(inp);
    return fo;
  };

  // ─── WPF Label ─────────────────────────────────────────────────────────────

  XamlRenderer.prototype._renderLabel = function (node, nameRegistry) {
    // Treat as TextBlock
    const content = node.properties && node.properties.Content;
    if (content && typeof content !== 'string') {
      node = Object.assign({}, node, { type: 'Canvas' });
    } else {
      node = Object.assign({}, node, {
        type: 'TextBlock',
        properties: Object.assign({}, node.properties, {
          Text: typeof content === 'string' ? content : (node.properties && node.properties.Text) || '',
        }),
      });
    }
    return this._renderNode(node, nameRegistry);
  };

  // ─── Helpers ───────────────────────────────────────────────────────────────

  function parseMargin(margin) {
    if (!margin) return { left: 0, top: 0, right: 0, bottom: 0 };
    const parts = String(margin).split(/[\s,]+/).map(parseFloat);
    if (parts.length === 1) return { left: parts[0], top: parts[0], right: parts[0], bottom: parts[0] };
    if (parts.length === 2) return { left: parts[0], top: parts[1], right: parts[0], bottom: parts[1] };
    if (parts.length === 4) return { left: parts[0], top: parts[1], right: parts[2], bottom: parts[3] };
    return { left: 0, top: 0, right: 0, bottom: 0 };
  }

  // ─── Export ─────────────────────────────────────────────────────────────────
  global.XamlRenderer = XamlRenderer;

})(
  typeof globalThis !== 'undefined' ? globalThis :
  typeof window     !== 'undefined' ? window     :
  typeof self       !== 'undefined' ? self        : this
);
