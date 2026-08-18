# Silverlight XAML Compatibility Viewer

A browser extension for viewing a compatible subset of script-driven
**Silverlight 1.0 XAML**, WPF XAML, and XPS/OXPS documents in current browsers.
It uses JavaScript and SVG and does not install ActiveX, NPAPI, or the retired
Microsoft Silverlight runtime.

## Important limitation

This project is **not a binary-compatible Silverlight runtime**. It cannot
execute:

- Silverlight 2-5 `.xap` applications or their .NET assemblies
- C# or VB code-behind
- arbitrary XBAP application code
- unsupported third-party Silverlight/WPF controls
- DRM or legacy Silverlight media pipelines

Current Chrome, Edge, and Firefox releases permanently removed the NPAPI
plug-in interface used by Microsoft Silverlight. A WebExtension cannot restore
that interface.

If your website uses a `.xap`, the practical cross-platform solution is to
rebuild the application with [OpenSilver](https://opensilver.net/) or another
modern web framework and deploy the resulting HTML/WebAssembly application.
That lets every visitor use the site without installing an extension. This
viewer is useful only when the site uses Silverlight 1.0's script-driven XAML
model or when individual XAML/XPS documents need to be previewed.

## Supported environments

| Browser | Minimum version | Platforms |
|---|---:|---|
| Google Chrome / Chromium | 111 | Windows, macOS, Linux |
| Microsoft Edge | 111 | Windows, macOS, Linux |
| Opera and compatible Chromium browsers | Chromium 111 | Windows, macOS, Linux |
| Mozilla Firefox | 140 | Windows, macOS, Linux |

The minimum versions are required for declarative `MAIN`-world content
scripts. The page API runs in the page world, while fetched XAML is parsed and
rendered in the extension's isolated world.

## Supported content

| Content | Support |
|---|---|
| Silverlight 1.0 `.xaml` | Common Canvas, shape, text, image, transform, brush, and storyboard subset |
| Embedded Silverlight 1.0 object | Same-origin XAML sources and the classic `window.Silverlight` creation API |
| WPF XAML | Preview of the renderer's supported controls; not full WPF |
| `.xbap` | Plain XAML or a limited XAML-source manifest; no application code |
| `.xps` / `.oxps` | Common fixed pages, paths, glyph fallback text, and packaged raster images |
| `.xap` | Detected and rejected with an explanation; execution is not supported |

Rendering is intentionally best-effort. Pixel-perfect WPF layout, packaged
fonts, advanced resource dictionaries, bindings, and unsupported controls may
render differently or be omitted.

## Build and test

Requires Node.js 18 or later. There are no npm dependencies.

```bash
npm test
npm run build
```

Build output:

- `dist/silverlight-plugin-chromium.zip`
- `dist/silverlight-plugin-firefox.zip`

Target-specific commands are also available:

```bash
npm run chrome
npm run edge
npm run firefox
```

## Development installation

### Chrome or Edge

1. Run `npm run chrome`.
2. Extract `dist/silverlight-plugin-chromium.zip`.
3. Open `chrome://extensions` or `edge://extensions`.
4. Enable **Developer mode**.
5. Choose **Load unpacked** and select the extracted directory.

You can also load the repository's `extension/` directory directly in Chrome
or Edge during development.

### Firefox

1. Run `npm run firefox`.
2. Open `about:debugging#/runtime/this-firefox`.
3. Choose **Load Temporary Add-on**.
4. Select `dist/silverlight-plugin-firefox.zip`.

Temporary add-ons are removed when Firefox closes. A permanent installation in
standard Firefox requires a package signed by Mozilla.

## Distribution

For ordinary users, publish signed packages through the Chrome Web Store,
Microsoft Edge Add-ons, and Firefox Add-ons. Asking every visitor to enable
developer mode is not a viable website deployment strategy.

Store review and signing are separate from this source build. The broad host
permission is required because the extension can detect supported embeds on
arbitrary sites and can open a URL that the user explicitly selects.

## Security and privacy

- No analytics, telemetry, advertising, or tracking
- No browsing-history database
- Local storage contains only the `enabled` preference
- Embedded-page requests are restricted to the page's own origin
- Cross-origin URL loading is available only through the extension viewer as
  an explicit user action
- Cross-world messages are JSON strings; fetched source text never enters the
  page's JavaScript world
- XPS archives have entry, expansion, and total-size limits
- Package image object URLs are revoked when a document is closed or replaced

The viewer may send the destination site's cookies when the user explicitly
opens an authenticated document URL. No cookie value is read or stored by the
extension.

## Architecture

```text
extension/
├── manifest.json
├── manifest-firefox.json
├── background/
│   ├── service-worker.js
│   └── background-firefox.js
├── content/
│   ├── injected.js          # minimal page-world Silverlight 1.0 API
│   ├── content.js           # isolated fetch/render coordinator
│   ├── xml-decoder.js       # BOM/declaration-aware XML byte decoding
│   ├── xaml-parser.js
│   ├── xaml-renderer.js
│   ├── animation-engine.js
│   └── xps-reader.js
├── popup/
├── viewer/
└── icons/
```

## License

[MIT](LICENSE)
