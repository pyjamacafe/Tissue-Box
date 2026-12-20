import { open as fsOpen, readFile, stat as fsStat } from 'node:fs/promises';
import { extname, normalize, relative, resolve, sep } from 'node:path';
import { protocol, session } from 'electron';

export const APP_SCHEME = 'app';
export const APP_HOST = 'tissuebox';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const NO_CACHE_CONTROL = 'no-cache';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.icc': 'application/octet-stream',
  '.mp4': 'video/mp4',
  '.webmanifest': 'application/manifest+json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

interface CachedDistEntry {
  filePath: string;
  size: number;
  mimeType: string;
  cacheControl: string;
}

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

function getCacheControl(rootResolved: string, filePath: string): string {
  const rel = relative(rootResolved, filePath).replace(/\\/g, '/');
  const lower = rel.toLowerCase();
  if (
    lower.startsWith('assets/') &&
    lower !== 'index.html' &&
    lower !== 'sw.js' &&
    !lower.endsWith('/index.html') &&
    !lower.endsWith('/sw.js')
  ) {
    return IMMUTABLE_CACHE_CONTROL;
  }
  return NO_CACHE_CONTROL;
}

async function statFileSize(filePath: string): Promise<number | null> {
  try {
    const st = await fsStat(filePath);
    return st.isFile() ? st.size : null;
  } catch {
    return null;
  }
}

async function resolveDistFile(
  rootResolved: string,
  indexFallbackPath: string,
  requestUrl: string,
  cache: Map<string, CachedDistEntry>
): Promise<CachedDistEntry | null> {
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

  const candidate = resolve(rootResolved, normalize(relPath));
  if (candidate !== rootResolved && !candidate.startsWith(rootResolved + sep)) {
    return null;
  }

  const cached = cache.get(candidate);
  if (cached) {
    return cached;
  }

  const candidateSize = await statFileSize(candidate);
  if (candidateSize !== null) {
    const entry: CachedDistEntry = {
      filePath: candidate,
      size: candidateSize,
      mimeType: getMimeType(candidate),
      cacheControl: getCacheControl(rootResolved, candidate),
    };
    cache.set(candidate, entry);
    return entry;
  }

  // SPA fallback only for extensionless navigation routes
  if (!extname(relPath)) {
    const cachedFallback = cache.get(indexFallbackPath);
    if (cachedFallback) {
      return cachedFallback;
    }
    const fallbackSize = await statFileSize(indexFallbackPath);
    if (fallbackSize !== null) {
      const entry: CachedDistEntry = {
        filePath: indexFallbackPath,
        size: fallbackSize,
        mimeType: getMimeType(indexFallbackPath),
        cacheControl: NO_CACHE_CONTROL,
      };
      cache.set(indexFallbackPath, entry);
      return entry;
    }
  }

  return null;
}

const APP_HTML_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

export function registerAppProtocolHandler(
  webDistDir: string,
  onError?: (message: string, details?: string) => void
): void {
  const rootResolved = resolve(webDistDir);
  const indexFallbackPath = resolve(rootResolved, 'index.html');
  const distCache = new Map<string, CachedDistEntry>();

  protocol.handle(APP_SCHEME, async (request) => {
    const baseHeaders: Record<string, string> = {
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': NO_CACHE_CONTROL,
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...baseHeaders,
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers': 'Range, Content-Type',
        },
      });
    }

    const entry = await resolveDistFile(rootResolved, indexFallbackPath, request.url, distCache);
    if (!entry) {
      onError?.(`Protocol 404 for ${request.url}`);
      return new Response('Not Found', { status: 404, headers: baseHeaders });
    }

    const responseHeaders: Record<string, string> = {
      ...baseHeaders,
      'Cache-Control': entry.cacheControl,
      ...(entry.mimeType.startsWith('text/html')
        ? { 'Content-Security-Policy': APP_HTML_CSP }
        : {}),
    };

    try {
      const { filePath, size, mimeType } = entry;

      if (request.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            ...responseHeaders,
            'Content-Type': mimeType,
            'Content-Length': String(size),
            'Accept-Ranges': 'bytes',
          },
        });
      }

      const rangeHeader = request.headers.get('range');
      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
        if (match) {
          let start = match[1] ? Number.parseInt(match[1], 10) : 0;
          let end = match[2] ? Math.min(Number.parseInt(match[2], 10), size - 1) : size - 1;
          // Handle suffix range `bytes=-N`
          if (!match[1] && match[2]) {
            const suffix = Number.parseInt(match[2], 10);
            if (!Number.isNaN(suffix) && suffix > 0) {
              start = Math.max(0, size - suffix);
              end = size - 1;
            }
          }
          if (!Number.isNaN(start) && !Number.isNaN(end) && start <= end && start < size) {
            const chunkSize = end - start + 1;
            let slice: Uint8Array;
            try {
              const fh = await fsOpen(filePath, 'r');
              try {
                const buf = Buffer.allocUnsafe(chunkSize);
                const { bytesRead } = await fh.read(buf, 0, chunkSize, start);
                slice = new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
              } finally {
                await fh.close();
              }
            } catch {
              // ASAR-safe fallback when random-access open isn't supported
              const full = await readFile(filePath);
              const sub = full.subarray(start, end + 1);
              slice = new Uint8Array(sub.buffer, sub.byteOffset, sub.byteLength);
            }
            return new Response(slice, {
              status: 206,
              headers: {
                ...responseHeaders,
                'Content-Type': mimeType,
                'Content-Length': String(slice.byteLength),
                'Content-Range': `bytes ${start}-${start + slice.byteLength - 1}/${size}`,
                'Accept-Ranges': 'bytes',
              },
            });
          }
        }
      }

      // Direct buffer read avoids Electron ASAR fs.ReadStream <-> Readable.toWeb() bugs on Windows & Linux.
      const buf = await readFile(filePath);
      const body = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      return new Response(body, {
        status: 200,
        headers: {
          ...responseHeaders,
          'Content-Type': mimeType,
          'Content-Length': String(body.byteLength),
          'Accept-Ranges': 'bytes',
        },
      });
    } catch (err) {
      distCache.delete(entry.filePath);
      console.error('[protocol] Failed to serve', request.url, err);
      onError?.(
        `Protocol error serving ${request.url}`,
        err instanceof Error ? err.stack || err.message : String(err)
      );
      return new Response('Internal Error', { status: 500, headers: baseHeaders });
    }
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

    if (
      isDev &&
      (url.startsWith('http://localhost:') ||
        url.startsWith('http://127.0.0.1:') ||
        url.startsWith('ws://localhost:') ||
        url.startsWith('ws://127.0.0.1:'))
    ) {
      callback({ cancel: false });
      return;
    }

    callback({ cancel: true });
  });
}
