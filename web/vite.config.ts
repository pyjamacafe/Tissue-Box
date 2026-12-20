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
 * Injects a strict Content-Security-Policy in production builds (`connect-src` allows
 * same-origin bundled chunks/workers, local in-memory blobs, and on-demand dictionary
 * lookup via `api.dictionaryapi.dev` only when the user explicitly invokes Look Up).
 */
function productionCspPlugin(): Plugin {
  const cspContent = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https: http:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "frame-src 'self' blob:",
    "object-src 'self' blob:",
    isDesktopBuild
      ? "connect-src 'self' data: blob: https://api.dictionaryapi.dev"
      : "connect-src 'self' data: blob: https://api.dictionaryapi.dev https://api.github.com",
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

/**
 * Strips legacy `.woff` and `.ttf` `@font-face` fallbacks from `katex/dist/katex.min.css`
 * before Vite's CSS asset pipeline runs, keeping modern `.woff2` fonts only (~798 KB saved
 * across Web/PWA dist and Electron installers).
 */
function katexWoff2OnlyPlugin(): Plugin {
  return {
    name: 'katex-woff2-only',
    enforce: 'pre',
    transform(code, id) {
      const cleanId = id.split('?')[0].replace(/\\/g, '/');
      if (!cleanId.includes('/katex/') || !cleanId.endsWith('.css')) return null;
      const stripped = code.replace(
        /,\s*url\((['"]?)fonts\/KaTeX_[^)]+\.(?:woff|ttf)\1\)\s*format\((['"]?)(?:woff|truetype)\2\)/g,
        ''
      );
      if (stripped === code) return null;
      return { code: stripped, map: null };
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
    katexWoff2OnlyPlugin(),
    react(),
    thirdPartyLicensesPlugin(),
    pdfJsAssetsPlugin(),
    productionCspPlugin(),
    ...(isDesktopBuild
      ? [desktopNoPwaStubPlugin()]
      : [
          VitePWA({
            registerType: 'autoUpdate',
            includeManifestIcons: false,
            manifest: {
              name: 'CafeScribble',
              short_name: 'CafeScribble',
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
                    'text/markdown': ['.md', '.markdown'],
                  },
                },
              ],
            },
            workbox: {
              // Exclude `webmanifest` here because vite-plugin-pwa injects `manifest.webmanifest`
              // via `additionalManifestEntries`; exclude `*_nowasm_fallback.js` (~461 KB) and
              // `node-forge-*.js` (~299 KB) from eager precache while precaching Standard 14 PDF fonts & ICCs.
              globPatterns: [
                '**/*.{js,mjs,css,html,png,svg,ico,wasm,txt,woff2}',
                'pdfjs/standard_fonts/**/*.{pfb,ttf,otf}',
                'pdfjs/iccs/**/*.icc',
                'pdfjs/LICENSE',
              ],
              globIgnores: ['**/pdfjs/wasm/*_nowasm_fallback.js', '**/node-forge-*.js'],
              maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
              runtimeCaching: [
                {
                  urlPattern: /\/pdfjs\/(?:cmaps|standard_fonts|iccs)\//,
                  handler: 'CacheFirst',
                  options: {
                    cacheName: 'pdfjs-runtime-assets',
                    expiration: {
                      maxEntries: 256,
                      maxAgeSeconds: 365 * 24 * 60 * 60,
                    },
                    cacheableResponse: {
                      statuses: [0, 200],
                    },
                  },
                },
                {
                  urlPattern: /node-forge-[^/]+\.js$/,
                  handler: 'CacheFirst',
                  options: {
                    cacheName: 'lazy-crypto-chunks',
                    expiration: {
                      maxEntries: 8,
                      maxAgeSeconds: 365 * 24 * 60 * 60,
                    },
                    cacheableResponse: {
                      statuses: [0, 200],
                    },
                  },
                },
              ],
            },
          }),
        ]),
  ],
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, '/');
          if (norm.includes('commonjsHelpers')) {
            return 'cjs-helpers';
          }
          if (norm.includes('/node_modules/pdf-lib/') || norm.includes('/node_modules/@pdf-lib/')) {
            return 'pdf-lib';
          }
          if (norm.includes('/node_modules/katex/')) {
            return 'katex';
          }
          if (norm.includes('/node_modules/pdfjs-dist/')) {
            return 'pdfjs';
          }
          if (norm.includes('/node_modules/node-forge/')) {
            return 'node-forge';
          }
          return undefined;
        },
      },
    },
  },
});
