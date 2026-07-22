# Silverlight Browser Plugin

A modern browser extension that renders **Silverlight 1.0**, **WPF XAML**,
**XBAP**, **XPS** and **OXPS** files directly in the browser — no ActiveX,
no IE mode, no security switching required.

Works on **Windows**, **macOS** and **Linux**.

---

## Supported browsers

| Browser | Platform | Package |
|---|---|---|
| Google Chrome ≥ 88 | Windows · macOS · Linux | `silverlight-plugin-chromium.zip` |
| Chromium ≥ 88 | Windows · macOS · **Linux** | `silverlight-plugin-chromium.zip` |
| Microsoft Edge ≥ 88 | Windows · macOS · Linux | `silverlight-plugin-chromium.zip` |
| Opera ≥ 74 | Windows · macOS · Linux | `silverlight-plugin-chromium.zip` |
| Firefox ≥ 57 (Standard) | Windows · macOS · Linux | `silverlight-plugin-firefox.zip` |
| Firefox Developer Edition ≥ 57 | Windows · macOS · Linux | `silverlight-plugin-firefox.zip` |
| Firefox ESR ≥ 57 | Windows · macOS · Linux | `silverlight-plugin-firefox.zip` |
| Firefox Enterprise ≥ 57 | Windows · macOS · Linux | `silverlight-plugin-firefox.zip` |

> **Linux note:** The extension works in any Chromium-based browser on Linux
> (including the system `chromium-browser` package on Ubuntu/Debian/Fedora)
> as well as Firefox in all its variants.  No special Linux build is needed.

---

## Supported file types

| Extension | Format | How it is opened |
|---|---|---|
| `.xaml` | Silverlight 1.0 / WPF XAML | Rendered automatically when navigated to |
| `.xbap` | XAML Browser Application | Intercepted and opened in built-in viewer |
| `.xps` | XML Paper Specification | Intercepted and opened in built-in viewer |
| `.oxps` | Open XPS (ISO 29500-2) | Intercepted and opened in built-in viewer |

The extension also handles `<object type="application/x-silverlight">` and
`<embed type="application/x-silverlight">` tags embedded in web pages,
replacing them with live SVG renders of the referenced XAML file.

### Why this is better than Edge's Silverlight / IE mode

Microsoft Edge's built-in "IE mode" switches the entire tab to the Internet
Explorer rendering engine — a significant security surface.  This extension
**never uses IE mode**.  Everything is rendered in pure JavaScript + SVG,
running inside the normal browser sandbox, with no elevated privileges.

---

## Building from source

### Prerequisites

- Node.js ≥ 18

### Steps

```bash
# Clone the repo
git clone https://github.com/Heroisn/Silverlight-Browser-Plugin.git
cd Silverlight-Browser-Plugin

# Generate icons and build both packages
node build.js

# Build only the Chromium package (Chrome / Edge / Opera)
node build.js chrome

# Build only the Firefox package
node build.js firefox
```

Output files appear in `dist/`.

---

## Installation

### Chrome, Chromium, Edge, Opera (all platforms)

**From the built zip:**

1. Run `node build.js chrome` → `dist/silverlight-plugin-chromium.zip`
2. Unzip the file to a local folder (e.g. `dist/chromium-unpacked/`)
3. Open `chrome://extensions` (or `edge://extensions` / `opera://extensions`)
4. Enable **Developer mode** (toggle in the top-right corner)
5. Click **Load unpacked** and select the unzipped folder

**Directly from the repo (development):**

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** → select the `extension/` folder in this repo

### Firefox (Standard / Developer Edition / ESR / Enterprise)

**Temporary install (development):**

1. Open `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on…**
3. Navigate to this repo and select `extension/manifest-firefox.json`
   *(or the built `dist/silverlight-plugin-firefox.zip`)*

**Permanent install (Firefox Developer Edition / Nightly only):**

1. Open `about:config` and set `xpinstall.signatures.required` to `false`
2. Open `about:addons` → gear icon → **Install Add-on From File…**
3. Select `dist/silverlight-plugin-firefox.zip`

**Firefox ESR / Enterprise via policy:**

Administrators can deploy the extension using Firefox's
[`ExtensionSettings` enterprise policy](https://mozilla.github.io/policy-templates/#extensionsettings).

### Linux — Chromium

```bash
# Ubuntu / Debian
sudo apt install chromium-browser   # if not already installed
chromium-browser --load-extension=/path/to/Silverlight-Browser-Plugin/extension
```

Or load unpacked via `chromium://extensions` as described above.

---

## Usage

### Silverlight-embedded web pages

Navigate to any page that uses `<object type="application/x-silverlight">` or
calls `Silverlight.createObject(...)` in JavaScript.  The extension
automatically detects and renders the Silverlight content.

### Opening .xaml files directly

Navigate to a `.xaml` URL in your browser (e.g. `http://localhost/Scene.xaml`).
The extension detects the XAML namespace and renders it in place.

### Opening .xps / .xbap files

Navigate to an `.xps`, `.oxps` or `.xbap` URL.  The extension intercepts the
navigation and opens the built-in viewer, which extracts the ZIP package and
renders each page.

### Built-in viewer

Click the **SL** toolbar button and choose **Open XAML / XPS / XBAP viewer**.
The viewer supports:

- Drag-and-drop of local `.xaml`, `.xbap`, `.xps`, `.oxps` files
- URL input for remote files
- Multi-page navigation for XPS documents (← / → keys or buttons)
- Zoom controls (`Ctrl +`, `Ctrl -`, `Ctrl 0`, or the toolbar buttons)

---

## Privacy

This extension collects **no data whatsoever**.

| Activity | Status |
|---|---|
| Analytics / telemetry | ✗ None |
| Tracking pixels or beacons | ✗ None |
| External network requests | ✗ None |
| Recording of visited URLs | ✗ None |
| Cookies | ✗ None |
| Fingerprinting | ✗ None |
| Data sent to any server | ✗ None |

The **only** network activity performed by this extension is fetching the
`.xaml` / `.xps` / `.xbap` file that the user is already trying to open —
exactly what the browser itself would do — and only at the user's explicit
request.

Local storage is used for a single boolean preference (`enabled: true/false`).
That preference never leaves the user's device.

The extension therefore complies fully with:

- [Firefox AMO policies](https://extensionworkshop.com/documentation/publish/add-on-policies/)
- [Chrome Web Store developer policies](https://developer.chrome.com/docs/webstore/program-policies/)
- [Microsoft Edge Add-ons policies](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/store-policies/developer-policies)
- GDPR / EU privacy regulation (no personal data processed)
- CCPA (no personal information sold or shared)

---

## Architecture

```
extension/
├── manifest.json            ← Chrome / Edge / Opera (Manifest V3)
├── manifest-firefox.json    ← Firefox all editions (Manifest V2)
├── content/
│   ├── content.js           ← Content script: detects Silverlight/XAML, injects APIs
│   ├── injected.js          ← Page-world Silverlight JS API (window.Silverlight)
│   ├── xaml-parser.js       ← XAML → JS node tree parser (Silverlight 1.0 + WPF subset)
│   ├── xaml-renderer.js     ← Node tree → SVG renderer
│   ├── animation-engine.js  ← Storyboard / DoubleAnimation / ColorAnimation engine
│   └── xps-reader.js        ← Pure-JS ZIP reader + XPS page extractor
├── viewer/
│   ├── viewer.html          ← Full-page viewer (XAML / XBAP / XPS / OXPS)
│   ├── viewer.css
│   └── viewer.js
├── background/
│   ├── service-worker.js    ← Chromium background (MV3)
│   └── background-firefox.js← Firefox background (MV2)
├── popup/
│   ├── popup.html
│   └── popup.js
└── icons/
    ├── icon16.png
    ├── icon32.png
    ├── icon48.png
    └── icon128.png
```

---

## Contributing

Pull requests are welcome.  The extension is written in plain ES2020 JavaScript
with no build toolchain other than the icon generator.

---

## License

MIT
