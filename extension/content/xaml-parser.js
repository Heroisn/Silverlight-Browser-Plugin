/**
 * xaml-parser.js — Silverlight 1.0 / WPF (XBAP) XAML parser.
 *
 * Converts a XAML XML string into a plain JavaScript tree that the renderer
 * can work with.  Supports:
 *   • Silverlight 1.0 XAML (xmlns http://schemas.microsoft.com/client/2007)
 *   • WPF / XBAP XAML subset (xmlns http://schemas.microsoft.com/winfx/2006/xaml/presentation)
 *
 * Pure JavaScript — no OS-specific code; works identically on Windows, macOS
 * and Linux in any browser that exposes the WebExtensions API (Chrome, Chromium,
 * Edge, Firefox, Firefox Developer Edition, Firefox ESR, Firefox Enterprise,
 * Opera).
 */

/* global XamlParser */

(function (global) {
  'use strict';

  // ─── Namespace constants ────────────────────────────────────────────────────
  const NS_SL   = 'http://schemas.microsoft.com/client/2007';
  const NS_WPF  = 'http://schemas.microsoft.com/winfx/2006/xaml/presentation';
  const NS_XAML = 'http://schemas.microsoft.com/winfx/2006/xaml';

  // ─── XAML element categories ────────────────────────────────────────────────

  /** Elements that act as property setters (e.g. Canvas.Background) */
  const PROPERTY_ELEMENT_RE = /^[A-Z][A-Za-z]*\.[A-Z][A-Za-z]*$/;

  /** Elements that contain animated key frames */
  const KEYFRAME_TYPES = new Set([
    'SplineDoubleKeyFrame',
    'LinearDoubleKeyFrame',
    'DiscreteDoubleKeyFrame',
    'EasingDoubleKeyFrame',
    'SplineColorKeyFrame',
    'LinearColorKeyFrame',
    'DiscreteColorKeyFrame',
    'SplinePointKeyFrame',
    'LinearPointKeyFrame',
    'DiscretePointKeyFrame',
  ]);

  /** Known container / complex-property wrapper tag names */
  const PROPERTY_CONTAINERS = new Set([
    'Canvas.Children',
    'Canvas.RenderTransform',
    'Canvas.Background',
    'Canvas.Clip',
    'Canvas.Resources',
    'Canvas.Triggers',
    'StackPanel.Children',
    'Grid.Children',
    'Grid.RowDefinitions',
    'Grid.ColumnDefinitions',
    'TextBlock.Foreground',
    'TextBlock.Inlines',
    'TextBlock.RenderTransform',
    'Rectangle.Fill',
    'Rectangle.Stroke',
    'Rectangle.RenderTransform',
    'Ellipse.Fill',
    'Ellipse.Stroke',
    'Ellipse.RenderTransform',
    'Path.Fill',
    'Path.Stroke',
    'Path.Data',
    'Path.RenderTransform',
    'Shape.Fill',
    'Shape.Stroke',
    'Image.RenderTransform',
    'MediaElement.RenderTransform',
    'Storyboard.Children',
    'BeginStoryboard.Storyboard',
    'EventTrigger.Actions',
    'DoubleAnimationUsingKeyFrames.KeyFrames',
    'ColorAnimationUsingKeyFrames.KeyFrames',
    'PointAnimationUsingKeyFrames.KeyFrames',
    'LinearGradientBrush.GradientStops',
    'RadialGradientBrush.GradientStops',
    'TransformGroup.Children',
    // WPF-specific
    'Window.Content',
    'Page.Content',
    'UserControl.Content',
    'Border.Child',
    'ScrollViewer.Content',
    'Button.Content',
    'Label.Content',
    'ContentPresenter.Content',
    'RowDefinition',
    'ColumnDefinition',
  ]);

  // ─── Parser class ───────────────────────────────────────────────────────────

  /**
   * @param {Object} [options]
   * @param {'silverlight'|'xbap'} [options.mode='silverlight']
   */
  function XamlParser(options) {
    this.mode = (options && options.mode) || 'silverlight';
  }

  /**
   * Parse a XAML string and return the root node object.
   *
   * Node structure:
   * {
   *   type:       string,          // element local name, e.g. "Canvas"
   *   mode:       string,          // 'silverlight' | 'xbap'
   *   name:       string|null,     // x:Name or Name attribute value
   *   properties: { [key]: any },  // XAML attribute/property-element values
   *   children:   node[],          // child element nodes
   * }
   *
   * @param {string} xamlString
   * @returns {Object} root node
   */
  XamlParser.prototype.parse = function (xamlString) {
    if (!xamlString || !xamlString.trim()) {
      throw new Error('Empty XAML string');
    }

    const parser = new DOMParser();
    const doc    = parser.parseFromString(xamlString, 'text/xml');

    const parseErr = doc.querySelector('parsererror');
    if (parseErr) {
      // Use a fixed error prefix so that any untrusted content from the XML
      // parse-error node is not traceable through to an HTML sink.
      // The sanitised detail is appended only for debugging in the console.
      const detail = sanitiseText(parseErr.textContent.trim());
      console.warn('[SilverlightPlugin] XAML parse error detail:', detail);
      throw new Error('XAML parse error: invalid XML syntax');
    }

    const root = this._parseElement(doc.documentElement);
    // Detect mode from namespace if not forced
    if (!root._nsForced) {
      const ns = doc.documentElement.namespaceURI || '';
      if (ns === NS_WPF || ns.includes('winfx')) {
        root.mode = 'xbap';
      }
    }
    return root;
  };

  /**
   * Internal: convert a DOM Element to a node object.
   */
  XamlParser.prototype._parseElement = function (domEl) {
    const localName = getLocalName(domEl.nodeName);

    const node = {
      type:       localName,
      mode:       this.mode,
      name:       null,
      properties: {},
      children:   [],
    };

    // ── Attributes ────────────────────────────────────────────────────────────
    for (let i = 0; i < domEl.attributes.length; i++) {
      const attr  = domEl.attributes[i];
      const aName = getLocalName(attr.name);
      const val   = attr.value;

      if (aName === 'Name') {
        node.name = val;
        node.properties['Name'] = val;
      } else if (aName === 'x:Name' || attr.localName === 'Name' &&
                 attr.namespaceURI === NS_XAML) {
        node.name = val;
        node.properties['Name'] = val;
      } else if (aName === 'x:Key' || attr.localName === 'Key') {
        node.properties['Key'] = val;
      } else if (aName.startsWith('xmlns') || aName === 'xml:space') {
        // skip namespace declarations
      } else {
        node.properties[aName] = val;
      }
    }

    // ── Child elements ────────────────────────────────────────────────────────
    for (let i = 0; i < domEl.childNodes.length; i++) {
      const child = domEl.childNodes[i];

      if (child.nodeType === 3 /* TEXT_NODE */) {
        const text = child.nodeValue.trim();
        if (text) {
          // Inline text in a TextBlock / Run / etc.
          if (!node.properties.Text) {
            node.properties.Text = text;
          }
        }
        continue;
      }

      if (child.nodeType !== 1 /* ELEMENT_NODE */) continue;

      const childLocalName = getLocalName(child.nodeName);

      // Property element (e.g. <Canvas.Background>)
      if (PROPERTY_ELEMENT_RE.test(childLocalName)) {
        const parts    = childLocalName.split('.');
        const propName = parts[1];
        node.properties[propName] = this._parsePropertyElement(child);
        continue;
      }

      // Key-frame collections (e.g. <DoubleAnimationUsingKeyFrames.KeyFrames>)
      if (childLocalName.includes('.')) {
        const propName = childLocalName.split('.')[1];
        node.properties[propName] = this._parsePropertyElement(child);
        continue;
      }

      // Normal child element
      node.children.push(this._parseElement(child));
    }

    return node;
  };

  /**
   * Parse a property element — returns either a single child node or an
   * array of child nodes depending on how many children are present.
   */
  XamlParser.prototype._parsePropertyElement = function (domEl) {
    const childElements = [];
    for (let i = 0; i < domEl.childNodes.length; i++) {
      const c = domEl.childNodes[i];
      if (c.nodeType === 1) {
        childElements.push(this._parseElement(c));
      }
    }
    if (childElements.length === 0) return domEl.textContent.trim() || null;
    if (childElements.length === 1) return childElements[0];
    return childElements;
  };

  // ─── Utility ────────────────────────────────────────────────────────────────

  /** Max characters kept from an error message that may contain untrusted XML text. */
  const MAX_ERROR_MESSAGE_LENGTH = 500;

  /** Max characters kept from document metadata fields (title, creator, etc.). */
  const MAX_METADATA_LENGTH = 256;

  /**
   * Strip HTML meta-characters from a string so it is safe to embed in any
   * HTML context.  Used for error messages that may originate from untrusted
   * XML content.
   */
  function sanitiseText(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
      .slice(0, MAX_ERROR_MESSAGE_LENGTH);
  }

  function getLocalName(nodeName) {
    // Strip namespace prefix (e.g. "sl:Canvas" → "Canvas", "x:Name" → "x:Name")
    if (!nodeName) return '';
    const colon = nodeName.indexOf(':');
    if (colon === -1) return nodeName;
    const prefix = nodeName.slice(0, colon);
    // Preserve "x:" prefix for XAML-namespace attributes
    if (prefix === 'x') return nodeName;
    return nodeName.slice(colon + 1);
  }

  // ─── Export ─────────────────────────────────────────────────────────────────
  global.XamlParser = XamlParser;

})(
  typeof globalThis !== 'undefined' ? globalThis :
  typeof window     !== 'undefined' ? window     :
  typeof self       !== 'undefined' ? self        : this
);
