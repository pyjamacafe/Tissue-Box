import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, normalize, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { protocol, session } from 'electron';

export const APP_SCHEME = 'app';
export const APP_HOST = 'tissuebox';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webmanifest': 'application/manifest+json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
}

function getMimeType(filePath: string): string {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function resolveDistFile(webDistDir: string, requestUrl: string): string | null {
  let pathname: string;
  try {
    const parsed = new URL(requestUrl);
    if (parsed.hostname !== APP_HOST) return null;
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }

  let relPath = pathname.replace(/^\/+/, '');
  if (!relPath || relPath.endsWith('/')) {
    relPath = 'index.html';
  }

  const rootResolved = resolve(webDistDir);
  const candidate = resolve(rootResolved, normalize(relPath));
  if (candidate !== rootResolved && !candidate.startsWith(rootResolved + sep)) {
    return null;
  }

  if (existsSync(candidate) && statSync(candidate).isFile()) {
    return candidate;
  }

  // SPA fallback only for extensionless navigation routes
  if (!extname(relPath)) {
    const fallback = resolve(rootResolved, 'index.html');
    if (existsSync(fallback) && statSync(fallback).isFile()) {
      return fallback;
    }
  }

  return null;
}

export function registerAppProtocolHandler(webDistDir: string): void {
  protocol.handle(APP_SCHEME, (request) => {
    const filePath = resolveDistFile(webDistDir, request.url);
    if (!filePath) {
      return new Response('Not Found', { status: 404 });
    }

    const stat = statSync(filePath);
    const mimeType = getMimeType(filePath);
    const rangeHeader = request.headers.get('range');

    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      if (match) {
        const start = match[1] ? Number.parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(Number.parseInt(match[2], 10), stat.size - 1) : stat.size - 1;
        if (!Number.isNaN(start) && !Number.isNaN(end) && start <= end && start < stat.size) {
          const chunkSize = end - start + 1;
          const nodeStream = createReadStream(filePath, { start, end });
          const webStream = Readable.toWeb(nodeStream) as ReadableStream;
          return new Response(webStream, {
            status: 206,
            headers: {
              'Content-Type': mimeType,
              'Content-Length': String(chunkSize),
              'Content-Range': `bytes ${start}-${end}/${stat.size}`,
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'no-cache',
            },
          });
        }
      }
    }

    const nodeStream = createReadStream(filePath);
    const webStream = Readable.toWeb(nodeStream) as ReadableStream;
    return new Response(webStream, {
      status: 200,
      headers: {
        'Content-Type': mimeType,
        'Content-Length': String(stat.size),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache',
      },
    });
  });
}

/**
 * Enforces complete renderer network isolation:
 * The renderer session (where user files, PDFs, and IndexedDB live) can ONLY load
 * local bundled assets (`app://tissuebox/...`), `blob:`, `data:`, and local PDF print previews (`file:`).
 * Every external `http://`, `https://`, `ws://`, or `wss://` request from the renderer is blocked.
 *
 * Auto-updates run in electron-updater's separate `electron-updater` session partition,
 * which is separately allowlisted to GitHub Releases only.
 */
export function installRendererOfflineFirewall(isDev: boolean): void {
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    if (
      url.startsWith(`${APP_ORIGIN}/`) ||
      url === APP_ORIGIN ||
      url.startsWith('blob:') ||
      url.startsWith('data:') ||
      url.startsWith('chrome-extension://') ||
      url.startsWith('devtools://') ||
      url.startsWith('file://')
    ) {
      callback({ cancel: false });
      return;
    }

    if (isDev && (url.startsWith('http://localhost:') || url.startsWith('http://127.0.0.1:') || url.startsWith('ws://localhost:') || url.startsWith('ws://127.0.0.1:'))) {
      callback({ cancel: false });
      return;
    }

    callback({ cancel: true });
  });
}
