import { copyFileSync, existsSync, mkdirSync, readFileSync, createReadStream, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const basePath = process.env.VITE_BASE_PATH || './';
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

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

export default defineConfig({
  base: basePath,
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [
    react(),
    sharedRootMediaPlugin(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['logo.png', 'icons/icon-128.png', 'icons/icon-256.png', 'icons/icon-512.png'],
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
            },
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,svg,ico,webmanifest}'],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
    }),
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
