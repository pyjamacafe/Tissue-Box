# Whiteboard

![Whiteboard — Sketch, Annotate PDFs, and Write Markdown](assets/whiteboard-social-poster.png)

Whiteboard is a cross-platform vector sketching, PDF annotation, and Markdown app for iPad, iPhone, Mac, Windows, Linux, and Web — designed like a café napkin for quickly sketching and conveying ideas. Each canvas is a **Board**.

Repository: [github.com/pyjamacafe/Tissue-Box](https://github.com/pyjamacafe/Tissue-Box)

## Features

### Drawing Tools
- **Pen (`P`)** — Smooth vector strokes with Gaussian pre-filtering and centripetal Catmull-Rom spline interpolation. Adjustable width (2–4 pt) and 8 theme-adaptive color presets.
- **Sharpie (`S`)** — Two-pass glow/core stroke style with its own color presets and width options.
- **Fill (`F`)** — Fast local scanline flood fill converted into crisp vector polygons (supporting interior holes via the even-odd fill rule and sharp corner preservation). Includes zero-bleeding open-shape detection, a single cycling opacity swatch (`25% → 50% → 75% → 100%`), an icon-only gap-closing cycle button (**Strict**, **Auto**, **Wide**), an icon-only **Replace / Blend** mode toggle (Replace by default so refilling swaps colors cleanly without blending), and theme-adaptive colors.
- **Eraser (`E`)** — Full-stroke or partial erase modes with adjustable size and segment-to-segment hit testing. Cycle the erase target with a single icon or `E` followed by `0`–`3` (**All**, **Pen**, **Sharpie**, or **Fill** only).
- **Select (`⇧S`)** — Lasso-select strokes, fills, and placed images. Move, copy/paste (including fills, selecting only the newly pasted copy), resize images with corner handles, or double-tap for quick actions.
- **Scenes (`⇧X`, `,` / `.`)** — Freeform-style viewport bookmarks saved inside each `.wb` board. Add scenes from the toolbar, smoothly pan & zoom between them with **`‹` / `›`** (or `,` / `.`), swipe left to delete, swipe right to rename, and hold-and-drag to reorder.

### Canvas
- Infinite pannable/zoomable canvas with spatial-indexed viewport culling and cached vector paths.
- Dashed grid, dots, ruled, or plain background.
- Per-canvas Light/Dark mode toggle with synchronized theme-adaptive stroke and fill palettes.
- Apple Pencil support: double-tap toggles Eraser (on both iPadOS and macOS Sidecar), Apple Pencil Pro squeeze cycles drawing tools on iPadOS, single-finger dragging pans the canvas when using Apple Pencil, plus a **Draw with Apple Pencil Only** toggle (off by default on macOS for mouse/trackpad drawing, on by default on iPad for palm rejection).

### Library & Interface
- Native **Liquid Glass** styling (macOS 26 / iOS 26) with unified titlebar toolbar (`+`, Open, Search, Theme, Sort, View), floating glass sidebar, concentric capsule canvas toolbars, and compact icon-only More menu with hover tooltips.
- Responsive `NavigationSplitView` welcome screen (minimum macOS window size `800×560`) with **All Boards**, **Recents**, **Folders** (drag-and-drop), and **Recently Deleted** (30-day retention, Restore, Delete Permanently, Empty Trash, and Undo toast).
- Instant **New Board (`⌘N`)** creation, time-grouped List view with mini thumbnails, uniform `4:3` Grid view with blank-canvas previews, search (`⌘F`), and sorting.
- Fast atomic background auto-save using binary property lists + external image assets (with full backward compatibility for legacy JSON `.wb` files) and disk-cached thumbnails.
- Bounded undo/redo history capturing strokes, fills, placed images, and selection state.
- Import/export: portable `.wb` JSON format, transparent high-DPI PNG, and vector PDF.

## Keyboard Shortcuts (macOS)
| Key | Action |
|-----|--------|
| `P` | Pen |
| `S` | Sharpie |
| `F` | Fill |
| `E`, then `0`–`3` | Eraser target: `0` All, `1` Pen, `2` Sharpie, `3` Fill |
| `⇧S` | Select |
| `⇧X` | Add Scene (bookmark current view) |
| `,` / `.` | Previous / Next Scene |
| `1`–`8` | Select color preset (Pen / Sharpie / Fill) |
| `⌘Z` / `⌘⇧Z` | Undo / Redo |
| `⌘C` / `⌘V` | Copy / Paste selection |
| `⌘I` | Import image |
| `⌘S` / `⌘O` / `⌘W` | Save / Open / Close board |
| `⌘N` / `⌘F` | New board / Search (Welcome screen) |
| `Tab` | Toggle toolbar |
| `Delete` | Delete selected |

## Architecture
- **`DrawingModel`** (`@Observable`) — Central state, undo/redo coordination, auto-save flushing, and async disk+memory thumbnails.
- **`CanvasView`** — Platform-specific isolated rendering layers: UIKit `UIView` + `CGContext` on iOS, SwiftUI `Canvas` + GPU `CALayer` hover indicator on macOS.
- **`GeometryEngine`** — Catmull-Rom smoothing, `SpatialHashGrid` (256 pt uniform grid), RDP simplification, segment-to-segment erasing, and unified bounding boxes.
- **`FloodFillEngine`** — Local 1-byte-per-pixel scanline flood fill, separable under-stroke expansion, directed contour tracing (outer + holes), and Chaikin/RDP vectorization.
- **`BoardStore`** — `nonisolated` atomic disk persistence for boards, external image assets, disk thumbnails, folders, and 30-day trash.
- **`StrokeRenderer`** — Shared Core Graphics renderer for PNG, vector PDF, thumbnails, and iOS canvas so exports match live rendering.
- **`WhiteboardTests`** — Unit test suite covering geometry, flood fill, history, persistence, trash/restore, color sync, and exports.

## Releases & Installation
Pre-built releases are published automatically via GitHub Actions on version tags (`v*`) with `SHA256SUMS.txt`:
- **Windows (x64 & ARM64):** `.exe` installers (`Whiteboard-*-Windows-x64.exe`, `Whiteboard-*-Windows-arm64.exe`) with automatic updates from GitHub Releases.
- **Linux (x64 & ARM64):** `.deb` packages (`Whiteboard-*-Linux-amd64.deb`, `Whiteboard-*-Linux-arm64.deb`) and `.AppImage` (`Whiteboard-*-Linux-x86_64.AppImage`, `Whiteboard-*-Linux-arm64.AppImage`) with automatic updates from GitHub Releases.
- **macOS (Apple Silicon):** `.dmg` and `.zip` (`Whiteboard-*-macOS-arm64.dmg`, `Whiteboard-*-macOS-arm64.zip`).
- **iOS / iPadOS:** unsigned `.ipa` (`Whiteboard-*-iOS-arm64.ipa`, `Whiteboard-*-iPad-arm64.ipa`, `Whiteboard-*-iPhone-arm64.ipa`).
- **Web / PWA:** [pyjamacafe.github.io/Tissue-Box](https://pyjamacafe.github.io/Tissue-Box/) (100% local, works offline).

### Windows & Linux Desktop Installation
- **Windows:** Download the `x64` or `arm64` `.exe` installer from [GitHub Releases](https://github.com/pyjamacafe/Tissue-Box/releases/latest) and run it. Future updates download and apply automatically in the background (can be toggled off in **Settings → Desktop App & Updates**).
- **Debian / Ubuntu (`.deb`):** Download the `amd64` or `arm64` `.deb` from [GitHub Releases](https://github.com/pyjamacafe/Tissue-Box/releases/latest) and install with:
  ```bash
  sudo apt install ./Whiteboard-*-Linux-*.deb
  ```
  Subsequent updates check GitHub Releases automatically and prompt for authorization to upgrade.
- **Other Linux distros (`.AppImage`):** Download the `x86_64` or `arm64` `.AppImage`, mark it executable (`chmod +x`), and launch — updates apply automatically in-place without root privileges.

### Quick Install on macOS (Latest Release)
Run this command in Terminal to download the latest macOS release, install **Whiteboard.app** into `/Applications` (cleaning up any legacy `CafeScribble.app` or `Tissue Box.app` installation afterwards), remove the Gatekeeper quarantine flag, and set permissions:

```bash
(
  set -euo pipefail
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  URL="$(curl -fsSL https://api.github.com/repos/pyjamacafe/Tissue-Box/releases/latest \
    | sed -n 's/.*"browser_download_url": "\([^"]*-macOS-arm64\.zip\)".*/\1/p' | head -n 1)"
  test -n "$URL"
  curl -fL "$URL" -o "$TMP/Whiteboard.zip"
  ditto -xk "$TMP/Whiteboard.zip" "$TMP"
  test -d "$TMP/Whiteboard.app"
  rm -rf "/Applications/Whiteboard.app"
  mv "$TMP/Whiteboard.app" "/Applications/Whiteboard.app"
  rm -rf "/Applications/CafeScribble.app" "/Applications/Tissue Box.app"
  xattr -dr com.apple.quarantine "/Applications/Whiteboard.app"
  chmod -R a+rX "/Applications/Whiteboard.app"
  echo "Installed Whiteboard to /Applications/Whiteboard.app"
)
```

If you install manually from a `.dmg` or `.zip`, macOS Gatekeeper may prompt on first launch because releases are ad-hoc signed:
```bash
xattr -dr com.apple.quarantine "/Applications/Whiteboard.app"
```

## Build Requirements
- macOS 27 (Golden Gate)+ / iPadOS 27+ (pre-built GitHub Releases target macOS 27+ Apple Silicon)
- Xcode 26+
- Swift 5.9+

## License
Released under the [MIT License](LICENSE). Copyright © 2025-2026 Piyush Itankar.

Native macOS, iOS, and iPadOS builds link against Apple system frameworks and the embedded `TissueCore` Rust static library (`rust/tissue-core`). Web / PWA and Windows / Linux Desktop builds incorporate `TissueCore` (compiled to WebAssembly) along with open-source third-party components; full verbatim copyright notices, licenses, SIL Open Font License 1.1 notices for bundled KaTeX math fonts, and GPL v2 source availability information for bundled PDF fonts are listed in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt) and accessible offline inside **About Whiteboard → Third-Party Licenses**.
