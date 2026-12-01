import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, createReadStream, statSync } from 'node:fs';
import { extname, normalize, resolve, sep } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const isDesktopBuild = process.env.VITE_DESKTOP === '1' || process.env.VITE_DESKTOP === 'true';
const basePath = process.env.VITE_BASE_PATH || './';
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};
const appVersion = process.env.VITE_APP_VERSION || pkg.version;

/**
 * Injects a strict local-only Content-Security-Policy in production builds so the app
 * cannot connect to any external servers (`connect-src 'self' data: blob:` allows only
 * same-origin bundled chunks/workers and local in-memory blobs).
 */
function productionCspPlugin(): Plugin {
  const cspContent = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "frame-src 'self' blob:",
    "object-src 'self' blob:",
    "connect-src 'self' data: blob:",
    "base-uri 'self'",
    "form-action 'none'",
  ].join('; ');

  return {
    name: 'production-local-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${cspContent}" />`
      );
    },
  };
}

/**
 * Serves and copies the single repo-root `media/tissue-box-product-video.mp4`
 * into `dist/media/` at build time so we never duplicate large video binaries in git.
 */
function sharedRootMediaPlugin(): Plugin {
  const srcVideo = resolve(__dirname, '../media/tissue-box-product-video.mp4');
  return {
    name: 'shared-root-media',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.endsWith('/media/tissue-box-product-video.mp4') && existsSync(srcVideo)) {
          const stat = statSync(srcVideo);
          res.setHeader('Content-Type', 'video/mp4');
          res.setHeader('Content-Length', String(stat.size));
          res.setHeader('Accept-Ranges', 'bytes');
          createReadStream(srcVideo).pipe(res);
          return;
        }
        next();
      });
    },
    closeBundle() {
      if (existsSync(srcVideo)) {
        const outDir = resolve(__dirname, 'dist/media');
        mkdirSync(outDir, { recursive: true });
        copyFileSync(srcVideo, resolve(outDir, 'tissue-box-product-video.mp4'));
      }
    },
  };
}

/**
 * Serves and copies the repo-root `THIRD_PARTY_LICENSES.txt` into `dist/` during `writeBundle`
 * (before Workbox generates the PWA precache manifest) so both Web/PWA and Electron Desktop
 * builds serve the verbatim third-party notices 100% offline.
 */
function thirdPartyLicensesPlugin(): Plugin {
  const srcNotice = resolve(__dirname, '../THIRD_PARTY_LICENSES.txt');
  return {
    name: 'third-party-licenses',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url?.split('?')[0];
        if (rawUrl?.endsWith('/THIRD_PARTY_LICENSES.txt') && existsSync(srcNotice)) {
          const stat = statSync(srcNotice);
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.setHeader('Content-Length', String(stat.size));
          res.setHeader('Cache-Control', 'no-cache');
          createReadStream(srcNotice).pipe(res);
          return;
        }
        next();
      });
    },
    writeBundle() {
      if (existsSync(srcNotice)) {
        const outDir = resolve(__dirname, 'dist');
        mkdirSync(outDir, { recursive: true });
        copyFileSync(srcNotice, resolve(outDir, 'THIRD_PARTY_LICENSES.txt'));
      }
    },
  };
}

/**
 * Serves and copies offline `pdfjs-dist` runtime assets (`wasm/`, `cmaps/`, `standard_fonts/`,
 * `iccs/`, and `LICENSE`) so JPEG2000/JBIG2/ICC image decoding and CJK/non-embedded fonts render
 * 100% locally in both Web/PWA and Electron builds with zero external CDN requests.
 */
function pdfJsAssetsPlugin(): Plugin {
  const pdfJsRoot = resolve(__dirname, 'node_modules/pdfjs-dist');
  const assetDirs = ['wasm', 'cmaps', 'standard_fonts', 'iccs'] as const;
  const mimeByExt: Record<string, string> = {
    '.wasm': 'application/wasm',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.bcmap': 'application/octet-stream',
    '.pfb': 'application/octet-stream',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.icc': 'application/octet-stream',
  };

  return {
    name: 'pdfjs-offline-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url?.split('?')[0];
        if (!rawUrl) {
          next();
          return;
        }
        if (rawUrl.endsWith('/pdfjs/LICENSE')) {
          const licenseFile = resolve(pdfJsRoot, 'LICENSE');
          if (existsSync(licenseFile) && statSync(licenseFile).isFile()) {
            const stat = statSync(licenseFile);
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.setHeader('Content-Length', String(stat.size));
            res.setHeader('Cache-Control', 'public, max-age=3600');
            createReadStream(licenseFile).pipe(res);
            return;
          }
        }
        const match = /\/pdfjs\/(wasm|cmaps|standard_fonts|iccs)\/(.+)$/.exec(rawUrl);
        if (!match) {
          next();
          return;
        }
        const subDir = match[1];
        const relFile = decodeURIComponent(match[2]).replace(/^\/+/, '');
        const baseDir = resolve(pdfJsRoot, subDir);
        const candidate = resolve(baseDir, normalize(relFile));
        if (candidate !== baseDir && !candidate.startsWith(baseDir + sep)) {
          next();
          return;
        }
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          const stat = statSync(candidate);
          const ext = extname(candidate).toLowerCase();
          res.setHeader('Content-Type', mimeByExt[ext] ?? 'application/octet-stream');
          res.setHeader('Content-Length', String(stat.size));
          res.setHeader('Cache-Control', 'public, max-age=3600');
          createReadStream(candidate).pipe(res);
          return;
        }
        next();
      });
    },
    writeBundle() {
      const outRoot = resolve(__dirname, 'dist/pdfjs');
      mkdirSync(outRoot, { recursive: true });
      const pdfJsLicense = resolve(pdfJsRoot, 'LICENSE');
      if (existsSync(pdfJsLicense)) {
        copyFileSync(pdfJsLicense, resolve(outRoot, 'LICENSE'));
      }
      for (const dir of assetDirs) {
        const src = resolve(pdfJsRoot, dir);
        if (existsSync(src)) {
          const dst = resolve(outRoot, dir);
          mkdirSync(dst, { recursive: true });
          cpSync(src, dst, { recursive: true });
        }
      }
    },
  };
}

/**
 * Replaces `virtual:pwa-register` with a no-op stub during desktop builds so Electron
 * never registers a browser service worker that could cache stale bundled assets.
 */
function desktopNoPwaStubPlugin(): Plugin {
  const virtualId = 'virtual:pwa-register';
  const resolvedId = '\0virtual:pwa-register';
  return {
    name: 'desktop-no-pwa-stub',
    resolveId(id) {
      if (id === virtualId) return resolvedId;
      return null;
    },
    load(id) {
      if (id === resolvedId) {
        return 'export function registerSW() { return () => Promise.resolve(); }';
      }
      return null;
    },
  };
}

export default defineConfig({
  base: basePath,
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __IS_DESKTOP__: JSON.stringify(isDesktopBuild),
  },
  plugins: [
    react(),
    sharedRootMediaPlugin(),
    thirdPartyLicensesPlugin(),
    pdfJsAssetsPlugin(),
    productionCspPlugin(),
    ...(isDesktopBuild
      ? [desktopNoPwaStubPlugin()]
      : [
          VitePWA({
            registerType: 'autoUpdate',
            includeAssets: [
              'logo.png',
              'icons/icon-128.png',
              'icons/icon-256.png',
              'icons/icon-512.png',
            ],
            manifest: {
              name: 'Tissue Box',
              short_name: 'Tissue Box',
              description:
                'Quick vector sketching like on a café napkin — works offline on Windows, Linux, macOS, and iPad.',
              start_url: '.',
              scope: '.',
              display: 'standalone',
              orientation: 'any',
              background_color: '#ffffff',
              theme_color: '#007aff',
              categories: ['productivity', 'graphics', 'utilities'],
              icons: [
                {
                  src: 'icons/icon-128.png',
                  sizes: '128x128',
                  type: 'image/png',
                },
                {
                  src: 'icons/icon-256.png',
                  sizes: '256x256',
                  type: 'image/png',
                },
                {
                  src: 'icons/icon-512.png',
                  sizes: '512x512',
                  type: 'image/png',
                  purpose: 'any maskable',
                },
              ],
              file_handlers: [
                {
                  action: '.',
                  accept: {
                    'application/octet-stream': ['.wb'],
                    'application/json': ['.wb'],
                    'application/pdf': ['.pdf'],
                  },
                },
              ],
            },
            workbox: {
              globPatterns: ['**/*.{js,mjs,css,html,png,svg,ico,webmanifest,wasm,txt}'],
              maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
            },
          }),
        ]),
  ],
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          'pdf-lib': ['pdf-lib'],
        },
      },
    },
  },
});
