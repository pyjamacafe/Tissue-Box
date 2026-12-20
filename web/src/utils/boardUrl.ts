/**
 * URL deep-linking helpers for per-board URLs on Web / PWA.
 * Canonical format: `/?board=<boardId>` (also accepts legacy `?tissue=<boardId>` and `#/tissue/<boardId>`).
 */

export function parseBoardIdFromLocation(search: string, hash: string): string | null {
  try {
    const params = new URLSearchParams(search);
    const fromQuery = (params.get('board') ?? params.get('tissue'))?.trim();
    if (fromQuery) return fromQuery;
  } catch {
    // ignore malformed search string
  }

  const trimmedHash = hash.trim();
  const hashPathMatch = /^#\/?(?:board|tissue)\/([^/?#]+)/i.exec(trimmedHash);
  if (hashPathMatch?.[1]) {
    try {
      return decodeURIComponent(hashPathMatch[1]).trim() || null;
    } catch {
      return hashPathMatch[1].trim() || null;
    }
  }

  const hashParamMatch = /^#(?:board|tissue)=([^&#]+)/i.exec(trimmedHash);
  if (hashParamMatch?.[1]) {
    try {
      return decodeURIComponent(hashParamMatch[1]).trim() || null;
    } catch {
      return hashParamMatch[1].trim() || null;
    }
  }

  return null;
}

export function isDedicatedWindowFromLocation(search: string): boolean {
  try {
    const params = new URLSearchParams(search);
    return params.get('window')?.trim().toLowerCase() === 'dedicated';
  } catch {
    return false;
  }
}

export function isExternalLaunchFromLocation(search: string): boolean {
  try {
    const params = new URLSearchParams(search);
    const val = params.get('external')?.trim().toLowerCase();
    return val === '1' || val === 'true';
  } catch {
    return false;
  }
}

export function buildBoardUrl(
  currentHref: string,
  boardId: string | null,
  options?: { dedicated?: boolean }
): string {
  const url = new URL(currentHref);
  if (boardId) {
    url.searchParams.set('board', boardId);
    url.searchParams.delete('tissue');
    if (options?.dedicated === true) {
      url.searchParams.set('window', 'dedicated');
    } else if (options?.dedicated === false) {
      url.searchParams.delete('window');
    }
  } else {
    url.searchParams.delete('board');
    url.searchParams.delete('tissue');
    url.searchParams.delete('window');
  }
  if (/^#\/?(?:board|tissue)(?:\/|=)/i.test(url.hash)) {
    url.hash = '';
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

export function syncBrowserBoardUrl(
  boardId: string | null,
  mode: 'push' | 'replace' = 'push',
  options?: { dedicated?: boolean }
): void {
  if (typeof window === 'undefined') return;
  const currentRelative = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const nextRelative = buildBoardUrl(window.location.href, boardId, options);
  if (nextRelative === currentRelative) return;
  if (mode === 'replace') {
    window.history.replaceState({ boardId }, '', nextRelative);
  } else {
    window.history.pushState({ boardId }, '', nextRelative);
  }
}
