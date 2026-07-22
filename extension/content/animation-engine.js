/**
 * animation-engine.js — Silverlight 1.0 animation system for the browser plugin.
 *
 * Implements:
 *  • Storyboard    — container that groups and controls animations
 *  • DoubleAnimation / DoubleAnimationUsingKeyFrames
 *  • ColorAnimation  / ColorAnimationUsingKeyFrames
 *  • PointAnimation  / PointAnimationUsingKeyFrames
 *  • SplineDoubleKeyFrame, LinearDoubleKeyFrame, DiscreteDoubleKeyFrame
 *  • EasingFunction support (linear, ease-in, ease-out, ease-in-out)
 *  • RepeatBehavior (Forever, count, duration)
 *  • AutoReverse
 *
 * All rendering targets are live SVG elements referenced by the nameRegistry.
 * The engine uses requestAnimationFrame for smooth 60 fps playback on all
 * supported platforms (Windows, macOS, Linux — Chrome/Chromium, Firefox,
 * Edge, Opera).
 */

(function (global) {
  'use strict';

  // ─── Easing functions ──────────────────────────────────────────────────────

  const Easings = {
    linear:     t => t,
    easeIn:     t => t * t,
    easeOut:    t => t * (2 - t),
    easeInOut:  t => t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t,
    bounce:     t => {
      if (t < 1 / 2.75)      return 7.5625 * t * t;
      if (t < 2 / 2.75)      return 7.5625 * (t -= 1.5  / 2.75) * t + 0.75;
      if (t < 2.5 / 2.75)   return 7.5625 * (t -= 2.25 / 2.75) * t + 0.9375;
      return 7.5625 * (t -= 2.625 / 2.75) * t + 0.984375;
    },
    elastic:    t => {
      if (t === 0 || t === 1) return t;
      return -Math.pow(2, 10 * (t - 1)) *
             Math.sin((t - 1.1) * (2 * Math.PI) / 0.4);
    },
    back:       t => t * t * (2.70158 * t - 1.70158),
    // Key-spline cubic-bezier (simplified — same as CSS cubic-bezier)
    cubicBezier(p1x, p1y, p2x, p2y) {
      // Newton's method approximation
      return function (t) {
        let x = t;
        for (let i = 0; i < 8; i++) {
          const sx = solveBezier1D(x, p1x, p2x) - t;
          if (Math.abs(sx) < 1e-6) break;
          x -= sx / deriveBezier1D(x, p1x, p2x);
        }
        return solveBezier1D(x, p1y, p2y);
      };
    },
  };

  function solveBezier1D(t, p1, p2) {
    return 3 * (1 - t) * (1 - t) * t * p1 +
           3 * (1 - t) * t * t   * p2 +
           t * t * t;
  }
  function deriveBezier1D(t, p1, p2) {
    return 3 * (1 - t) * (1 - t) * p1 +
           6 * (1 - t) * t       * (p2 - p1) +
           3 * t * t             * (1 - p2);
  }

  // ─── Duration parsing ──────────────────────────────────────────────────────

  /**
   * Parse a Silverlight/WPF duration string to milliseconds.
   * Formats: "0:0:1.5"  (h:m:s), "500" (ms), "Forever"
   */
  function parseDuration(str) {
    if (!str || str === 'Automatic') return 400; // default
    if (str === 'Forever') return Infinity;
    const parts = String(str).split(':');
    if (parts.length === 3) {
      const h = parseFloat(parts[0]) || 0;
      const m = parseFloat(parts[1]) || 0;
      const s = parseFloat(parts[2]) || 0;
      return (h * 3600 + m * 60 + s) * 1000;
    }
    const n = parseFloat(str);
    return isNaN(n) ? 400 : n * 1000;
  }

  /**
   * Parse RepeatBehavior: "Forever", "2x", "0:0:5", or a plain number.
   * Returns { forever: bool, count: n, duration: ms }
   */
  function parseRepeat(str) {
    if (!str)          return { forever: false, count: 1,        duration: null };
    if (str === 'Forever') return { forever: true,  count: Infinity, duration: null };
    if (str.endsWith('x')) return { forever: false, count: parseFloat(str) || 1, duration: null };
    const ms = parseDuration(str);
    return { forever: false, count: 1, duration: ms };
  }

  // ─── Value interpolation ───────────────────────────────────────────────────

  function lerp(a, b, t) { return a + (b - a) * t; }

  function parseColor(c) {
    // Returns { r, g, b, a } with channels 0-255 (a 0-1)
    if (!c) return { r: 0, g: 0, b: 0, a: 1 };
    c = String(c).trim();
    if (/^#[0-9A-Fa-f]{8}$/.test(c)) {
      return {
        a: parseInt(c.slice(1, 3), 16) / 255,
        r: parseInt(c.slice(3, 5), 16),
        g: parseInt(c.slice(5, 7), 16),
        b: parseInt(c.slice(7, 9), 16),
      };
    }
    if (/^#[0-9A-Fa-f]{6}$/.test(c)) {
      return {
        a: 1,
        r: parseInt(c.slice(1, 3), 16),
        g: parseInt(c.slice(3, 5), 16),
        b: parseInt(c.slice(5, 7), 16),
      };
    }
    // named — parse via temporary element
    const tmp = document.createElement('div');
    tmp.style.color = c;
    document.head.appendChild(tmp);
    const cs = getComputedStyle(tmp).color;
    document.head.removeChild(tmp);
    const m = cs.match(/[\d.]+/g);
    if (m) return { r: +m[0], g: +m[1], b: +m[2], a: m[3] !== undefined ? +m[3] : 1 };
    return { r: 0, g: 0, b: 0, a: 1 };
  }

  function lerpColor(a, b, t) {
    const ca = parseColor(a);
    const cb = parseColor(b);
    const r  = Math.round(lerp(ca.r, cb.r, t));
    const g  = Math.round(lerp(ca.g, cb.g, t));
    const bl = Math.round(lerp(ca.b, cb.b, t));
    const al = lerp(ca.a, cb.a, t);
    return `rgba(${r},${g},${bl},${al.toFixed(3)})`;
  }

  function parsePoint(str) {
    const parts = String(str || '0,0').split(/[\s,]+/).map(parseFloat);
    return { x: parts[0] || 0, y: parts[1] || 0 };
  }

  function lerpPoint(a, b, t) {
    const pa = parsePoint(a);
    const pb = parsePoint(b);
    return `${lerp(pa.x, pb.x, t)},${lerp(pa.y, pb.y, t)}`;
  }

  // ─── Property application ──────────────────────────────────────────────────

  const PROPERTY_MAP = {
    Opacity:         (el, v) => { el.setAttribute('opacity', v); },
    'Canvas.Left':   (el, v) => { applyTranslate(el, v, null); },
    'Canvas.Top':    (el, v) => { applyTranslate(el, null, v); },
    'Canvas.ZIndex': (el, v) => { el.setAttribute('data-z-index', v); },
    Width:           (el, v) => { el.setAttribute('width',  v); },
    Height:          (el, v) => { el.setAttribute('height', v); },
    Fill:            (el, v) => { el.setAttribute('fill',   v); },
    Stroke:          (el, v) => { el.setAttribute('stroke', v); },
    StrokeThickness: (el, v) => { el.setAttribute('stroke-width', v); },
    'RenderTransform.TranslateTransform.X': (el, v) => applyTranslate(el, v, null),
    'RenderTransform.TranslateTransform.Y': (el, v) => applyTranslate(el, null, v),
    '(Canvas.Left)': (el, v) => { applyTranslate(el, v, null); },
    '(Canvas.Top)':  (el, v) => { applyTranslate(el, null, v); },
    '(UIElement.Opacity)': (el, v) => { el.setAttribute('opacity', v); },
    '(UIElement.RenderTransform).(TranslateTransform.X)': (el, v) => applyTranslate(el, v, null),
    '(UIElement.RenderTransform).(TranslateTransform.Y)': (el, v) => applyTranslate(el, null, v),
    '(UIElement.RenderTransform).(RotateTransform.Angle)': (el, v) => applyRotate(el, v),
    '(UIElement.RenderTransform).(ScaleTransform.ScaleX)': (el, v) => applyScale(el, v, null),
    '(UIElement.RenderTransform).(ScaleTransform.ScaleY)': (el, v) => applyScale(el, null, v),
    FontSize:        (el, v) => { el.setAttribute('font-size', v); },
    // Color-typed
    'Fill.Color':    (el, v) => { el.setAttribute('fill',   v); },
    'Stroke.Color':  (el, v) => { el.setAttribute('stroke', v); },
    Color:           (el, v) => { el.setAttribute('fill',   v); },
    // Foreground (text)
    Foreground:      (el, v) => { el.setAttribute('fill', v); },
  };

  function applyProperty(el, prop, value) {
    if (PROPERTY_MAP[prop]) {
      PROPERTY_MAP[prop](el, value);
      return;
    }
    // Fallback: try as SVG attribute
    el.setAttribute(prop, value);
  }

  // Translate helpers — we accumulate translate in __slTx / __slTy
  function applyTranslate(el, x, y) {
    if (x !== null) el.__slTx = parseFloat(x) || 0;
    if (y !== null) el.__slTy = parseFloat(y) || 0;
    const tx = el.__slTx || 0;
    const ty = el.__slTy || 0;
    const rt = el.__slRotate || '';
    const sc = el.__slScale  || '';
    el.setAttribute('transform',
      `translate(${tx},${ty}) ${rt} ${sc}`.trim());
  }

  function applyRotate(el, angle) {
    el.__slRotate = `rotate(${angle})`;
    applyTranslate(el, null, null); // rebuild transform string
  }

  function applyScale(el, sx, sy) {
    if (sx !== null) el.__slScaleX = parseFloat(sx);
    if (sy !== null) el.__slScaleY = parseFloat(sy);
    const scx = el.__slScaleX !== undefined ? el.__slScaleX : 1;
    const scy = el.__slScaleY !== undefined ? el.__slScaleY : 1;
    el.__slScale = `scale(${scx},${scy})`;
    applyTranslate(el, null, null);
  }

  // ─── Single animation track ────────────────────────────────────────────────

  function Track(animNode, targetEl) {
    const p = animNode.properties || {};

    this.targetEl    = targetEl;
    this.property    = p['Storyboard.TargetProperty'] || '';
    this.from        = p.From;
    this.to          = p.To;
    this.by          = p.By;
    this.duration    = parseDuration(p.Duration);
    this.beginTime   = parseDuration(p.BeginTime || '0:0:0');
    this.autoReverse = p.AutoReverse === 'True';
    this.fill        = p.FillBehavior || 'HoldEnd'; // HoldEnd | Stop
    this.repeat      = parseRepeat(p.RepeatBehavior);
    this.isColor     = animNode.type.toLowerCase().includes('color');
    this.isPoint     = animNode.type.toLowerCase().includes('point');

    // Key frames
    this.keyFrames = null;
    if (animNode.type.includes('UsingKeyFrames')) {
      this.keyFrames = this._parseKeyFrames(animNode);
    }

    // Easing
    this.easing = Easings.linear;
    const ef = p.EasingFunction;
    if (ef && typeof ef === 'object') {
      this.easing = this._resolveEasing(ef);
    }
  }

  Track.prototype._parseKeyFrames = function (animNode) {
    const frames = [];
    (animNode.children || []).forEach(kf => {
      const kp = kf.properties || {};
      frames.push({
        keyTime: parseDuration(kp.KeyTime || '0:0:0'),
        value:   kp.Value,
        type:    kf.type, // Spline, Linear, Discrete, Easing
        spline:  kp.KeySpline || null,
      });
    });
    // Sort by keyTime
    frames.sort((a, b) => a.keyTime - b.keyTime);
    return frames;
  };

  Track.prototype._resolveEasing = function (node) {
    const p    = node.properties || {};
    const ease = (p.EasingMode || 'EaseOut').replace('Ease', '').toLowerCase();
    switch (node.type) {
      case 'SineEase':          return Easings[ease === 'in' ? 'easeIn' : ease === 'out' ? 'easeOut' : 'easeInOut'];
      case 'QuadraticEase':     return Easings.easeInOut;
      case 'CubicEase':         return Easings.easeInOut;
      case 'BackEase':          return Easings.back;
      case 'BounceEase':        return Easings.bounce;
      case 'ElasticEase':       return Easings.elastic;
      case 'PowerEase':         return Easings.easeInOut;
      case 'ExponentialEase':   return Easings.easeInOut;
      default:                  return Easings.linear;
    }
  };

  Track.prototype.getValue = function (elapsed) {
    if (this.keyFrames) {
      return this._getKeyFrameValue(elapsed);
    }

    const progress = this.duration > 0
      ? Math.min(1, elapsed / this.duration)
      : 1;

    const t = this.easing(progress);

    const from = this.from !== undefined ? this.from : 0;
    const to   = this.to   !== undefined ? this.to   :
                 (this.by  !== undefined ? parseFloat(from) + parseFloat(this.by) : from);

    if (this.isColor) return lerpColor(from, to, t);
    if (this.isPoint) return lerpPoint(from, to, t);
    return lerp(parseFloat(from) || 0, parseFloat(to) || 0, t);
  };

  Track.prototype._getKeyFrameValue = function (elapsed) {
    const frames = this.keyFrames;
    if (!frames || frames.length === 0) return this.from || 0;

    // Find surrounding frames
    let prev = null, next = null;
    for (let i = 0; i < frames.length; i++) {
      if (frames[i].keyTime <= elapsed) prev = frames[i];
      else { next = frames[i]; break; }
    }

    if (!prev)  return frames[0].value;
    if (!next)  return frames[frames.length - 1].value;

    const span    = next.keyTime - prev.keyTime;
    const local   = elapsed - prev.keyTime;
    const rawT    = span > 0 ? local / span : 1;

    let easing = Easings.linear;
    if (prev.type === 'Discrete') {
      return rawT < 1 ? prev.value : next.value;
    }
    if (prev.spline) {
      const sp    = prev.spline.split(',').map(parseFloat);
      easing      = Easings.cubicBezier(sp[0], sp[1], sp[2], sp[3]);
    }
    const t = easing(Math.min(1, rawT));

    if (this.isColor) return lerpColor(prev.value, next.value, t);
    if (this.isPoint) return lerpPoint(prev.value, next.value, t);
    return lerp(parseFloat(prev.value) || 0, parseFloat(next.value) || 0, t);
  };

  // ─── AnimationEngine ───────────────────────────────────────────────────────

  /**
   * @param {SVGElement} rootSvg
   * @param {Object}     nameRegistry  { [name]: svgElement }
   */
  function AnimationEngine(rootSvg, nameRegistry) {
    this.svg          = rootSvg;
    this.names        = nameRegistry || {};
    this._storyboards = new Map(); // name → StoryboardState
    this._rafId       = null;
    this._lastTime    = null;
  }

  /**
   * Start a Storyboard node (or restart it if already running).
   *
   * @param {Object} storyboardNode  - Parsed Storyboard XAML node
   * @param {string} [name]          - Optional override name for the storyboard
   */
  AnimationEngine.prototype.start = function (storyboardNode, name) {
    const id = name || storyboardNode.name || ('sb-' + Date.now());
    this._storyboards.set(id, this._buildState(storyboardNode));
    if (!this._rafId) this._loop(performance.now());
    return this;
  };

  AnimationEngine.prototype.stop = function (name) {
    this._storyboards.delete(name);
    if (this._storyboards.size === 0 && this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    return this;
  };

  AnimationEngine.prototype.pause = function (name) {
    const state = this._storyboards.get(name);
    if (state) state.paused = true;
    return this;
  };

  AnimationEngine.prototype.resume = function (name) {
    const state = this._storyboards.get(name);
    if (state) { state.paused = false; state.pausedAt = null; }
    if (!this._rafId) this._loop(performance.now());
    return this;
  };

  AnimationEngine.prototype._buildState = function (node) {
    const p      = node.properties || {};
    const tracks = [];

    this._collectAnimations(node, tracks);

    return {
      node,
      tracks,
      startTime:    null,      // set on first tick
      paused:       false,
      pausedAt:     null,
      repeat:       parseRepeat(p.RepeatBehavior),
      autoReverse:  p.AutoReverse === 'True',
      duration:     this._computeDuration(tracks),
      iteration:    0,
    };
  };

  AnimationEngine.prototype._collectAnimations = function (node, out) {
    const animTypes = new Set([
      'DoubleAnimation', 'DoubleAnimationUsingKeyFrames',
      'ColorAnimation',  'ColorAnimationUsingKeyFrames',
      'PointAnimation',  'PointAnimationUsingKeyFrames',
    ]);

    (node.children || []).forEach(child => {
      if (animTypes.has(child.type)) {
        const p          = child.properties || {};
        const targetName = p['Storyboard.TargetName'] || '';
        const targetEl   = this.names[targetName] || null;

        if (targetEl) {
          out.push(new Track(child, targetEl));
        } else if (targetName) {
          console.warn('[SilverlightPlugin] Animation target not found:', targetName);
        }
      }
      // Nested storyboards
      if (child.type === 'Storyboard') {
        this._collectAnimations(child, out);
      }
      // BeginStoryboard → Storyboard
      if (child.type === 'BeginStoryboard' && child.properties.Storyboard) {
        this._collectAnimations(child.properties.Storyboard, out);
      }
    });
  };

  AnimationEngine.prototype._computeDuration = function (tracks) {
    if (tracks.length === 0) return 0;
    return tracks.reduce((max, t) => Math.max(max, t.beginTime + t.duration), 0);
  };

  AnimationEngine.prototype._loop = function (now) {
    this._rafId = requestAnimationFrame(ts => {
      this._tick(ts);
      if (this._storyboards.size > 0) this._loop(ts);
      else this._rafId = null;
    });
  };

  AnimationEngine.prototype._tick = function (now) {
    this._storyboards.forEach((state, id) => {
      if (state.paused) return;
      if (state.startTime === null) state.startTime = now;

      let elapsed = now - state.startTime;
      const dur   = state.duration;

      // Repeat logic
      if (dur > 0 && elapsed > dur) {
        const repeat = state.repeat;
        if (repeat.forever || state.iteration < repeat.count - 1) {
          state.iteration++;
          state.startTime = now;
          elapsed = 0;
        } else {
          // Animation finished
          if (!state.held) {
            state.held = true;
            // Apply final values
            state.tracks.forEach(track => {
              if (track.fill === 'HoldEnd') {
                applyProperty(track.targetEl, track.property, track.getValue(track.duration));
              }
            });
          }
          this._storyboards.delete(id);
          return;
        }
      }

      // AutoReverse within a repeat
      let adjustedElapsed = elapsed;
      if (state.autoReverse && dur > 0) {
        const cycle     = elapsed % (dur * 2);
        adjustedElapsed = cycle < dur ? cycle : dur * 2 - cycle;
      }

      state.tracks.forEach(track => {
        const trackElapsed = adjustedElapsed - track.beginTime;
        if (trackElapsed < 0) return; // not started yet
        const value = track.getValue(trackElapsed);
        applyProperty(track.targetEl, track.property, value);
      });
    });
  };

  // ─── Export ─────────────────────────────────────────────────────────────────
  global.AnimationEngine = AnimationEngine;

})(
  typeof globalThis !== 'undefined' ? globalThis :
  typeof window     !== 'undefined' ? window     :
  typeof self       !== 'undefined' ? self        : this
);
