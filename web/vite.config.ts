import { copyFileSync, existsSync, mkdirSync, readFileSync, createReadStream, statSync } from 'node:fs';
import { resolve } from 'node:path';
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
    "script-src 'self' 'unsafe-inline'",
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
              globPatterns: ['**/*.{js,css,html,png,svg,ico,webmanifest}'],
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
