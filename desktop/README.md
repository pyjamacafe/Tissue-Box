# CafeScribble Desktop (Windows & Linux)

Offline-first Electron desktop wrapper around [`web/`](../web) for **Windows (x64 & ARM64)** and **Linux (x64 & ARM64)**.

## Privacy & Architecture
- **100% Local Renderer:** Serves the bundled app from an internal `app://tissuebox/` protocol with a strict Content Security Policy and installs a network firewall on `session.defaultSession` that blocks every outbound `http://`, `https://`, `ws://`, and `wss://` request from the renderer (where your tissues, PDFs, Markdown documents, and IndexedDB live).
- **Isolated Automatic Updates:** Updates run exclusively in Electron's main process via `electron-updater` using its own `electron-updater` session partition allowlisted to GitHub Releases only (`github.com` / `*.githubusercontent.com`). Users can toggle Automatic Updates off in **Settings → Desktop App & Updates** for a 100% air-gapped installation.
- **OS Integration:** Native file associations (`.wb`, `.pdf`, `.md`, and `.markdown`), live Markdown file watching and disk save-back, native Save dialogs, sandboxed PDF & HTML printing, single-instance focus, seamless migration of legacy `Tissue Box` user data, and remembered window bounds.

## Automatic Updates by Package Format
- **Windows `.exe` (NSIS, `x64` & `arm64`):** Downloads differential updates from GitHub Releases (`CafeScribble-*-Windows-*.exe` via `latest.yml`), verifies SHA-512 (and Authenticode when code-signed), upgrades silently, and relaunches.
- **Linux `.deb` (`amd64` & `arm64`):** Uses `DebUpdater` (`CafeScribble-*-Linux-*.deb` via `latest-linux.yml` / `latest-linux-arm64.yml`), verifies SHA-512, prompts via PolicyKit (`pkexec`) to install the updated `.deb`, and relaunches.
- **Linux `.AppImage` (`x86_64` & `arm64`):** Uses `AppImageUpdater` (`CafeScribble-*-Linux-*.AppImage`), verifies SHA-512, replaces the AppImage in-place with no root password required, and relaunches.

## Development & Local Builds
```bash
cd desktop
npm install
npm run build         # Build desktop web bundle + compile Electron main/preload
npm start             # Launch CafeScribble Desktop locally
npm run dist:win      # Package Windows x64 & ARM64 NSIS installers (.exe)
npm run dist:linux    # Package Linux x64 & ARM64 .deb and .AppImage
```
