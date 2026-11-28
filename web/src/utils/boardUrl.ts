/**
 * URL deep-linking helpers for per-tissue URLs on Web / PWA.
 * Canonical format: `/?tissue=<boardId>` (also accepts legacy `#/tissue/<boardId>`).
 */

export function parseBoardIdFromLocation(search: string, hash: string): string | null {
  try {
    const params = new URLSearchParams(search);
    const fromQuery = params.get('tissue')?.trim();
    if (fromQuery) return fromQuery;
  } catch {
    // ignore malformed search string
  }

  const trimmedHash = hash.trim();
  const hashPathMatch = /^#\/?tissue\/([^/?#]+)/i.exec(trimmedHash);
  if (hashPathMatch?.[1]) {
    try {
      return decodeURIComponent(hashPathMatch[1]).trim() || null;
    } catch {
      return hashPathMatch[1].trim() || null;
    }
  }

  const hashParamMatch = /^#tissue=([^&#]+)/i.exec(trimmedHash);
  if (hashParamMatch?.[1]) {
    try {
      return decodeURIComponent(hashParamMatch[1]).trim() || null;
    } catch {
      return hashParamMatch[1].trim() || null;
    }
  }

  return null;
}

export function buildBoardUrl(currentHref: string, boardId: string | null): string {
  const url = new URL(currentHref);
  if (boardId) {
    url.searchParams.set('tissue', boardId);
  } else {
    url.searchParams.delete('tissue');
  }
  if (/^#\/?tissue(?:\/|=)/i.test(url.hash)) {
    url.hash = '';
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

export function syncBrowserBoardUrl(boardId: string | null, mode: 'push' | 'replace' = 'push'): void {
  if (typeof window === 'undefined') return;
  const currentRelative = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const nextRelative = buildBoardUrl(window.location.href, boardId);
  if (nextRelative === currentRelative) return;
  if (mode === 'replace') {
    window.history.replaceState({ boardId }, '', nextRelative);
  } else {
    window.history.pushState({ boardId }, '', nextRelative);
  }
}
