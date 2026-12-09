import { getDesktopBridge } from './desktopBridge';

export interface DictionaryDefinitionItem {
  definition: string;
  example?: string;
  synonyms?: string[];
}

export interface DictionaryMeaningGroup {
  partOfSpeech: string;
  definitions: DictionaryDefinitionItem[];
  synonyms: string[];
}

export interface DictionaryLookupEntry {
  word: string;
  phonetic?: string;
  meanings: DictionaryMeaningGroup[];
  sourceUrl?: string;
  fromCache?: boolean;
}

export type DictionaryLookupResult =
  | { status: 'found'; entry: DictionaryLookupEntry }
  | { status: 'not_found'; term: string }
  | { status: 'error'; term: string; message: string };

const DICTIONARY_CACHE_KEY = 'tissuebox.dictionaryCache.v1';
const MAX_CACHE_ENTRIES = 100;
const DICTIONARY_API_BASE = 'https://api.dictionaryapi.dev/api/v2/entries/en/';

const memoryCache = new Map<string, DictionaryLookupEntry>();

const EDGE_PUNCTUATION_RE =
  /^[\s.,;:!?'"“”‘’()[\]{}<>«»—–\-/\\*`~@#$%^&+=|_]+|[\s.,;:!?'"“”‘’()[\]{}<>«»—–\-/\\*`~@#$%^&+=|_]+$/g;

/**
 * Extracts a clean, lookup-eligible word or short phrase (1–3 words, <= 48 chars,
 * containing at least one Unicode letter) from user-selected PDF or Markdown text.
 */
export function extractLookupTerm(rawText: string | null | undefined): string | null {
  if (!rawText) return null;
  const collapsed = rawText.replace(/\s+/g, ' ').trim();
  if (!collapsed) return null;
  const stripped = collapsed.replace(EDGE_PUNCTUATION_RE, '').trim();
  if (!stripped || stripped.length > 48) return null;
  // Require at least one letter so pure numbers/symbols aren't offered for Look Up
  if (!/\p{L}/u.test(stripped)) return null;
  const words = stripped.split(/\s+/);
  if (words.length === 0 || words.length > 3) return null;
  return stripped;
}

/**
 * Generates ordered lookup candidates: exact lowercase term first, followed by
 * lightweight English stem fallbacks (plurals, past tense, gerunds) for single words.
 */
export function generateStemCandidates(term: string): string[] {
  const clean = term.trim().toLowerCase();
  if (!clean) return [];
  const out: string[] = [clean];
  const add = (c: string) => {
    if (c.length >= 2 && !out.includes(c)) out.push(c);
  };

  // Handle possessive `'s` or `’s`
  if (clean.endsWith("'s") || clean.endsWith('\u2019s')) {
    add(clean.slice(0, -2));
  }

  // Only stem single-word terms
  if (/\s/.test(clean) || clean.length < 4) return out;

  if (clean.endsWith('ies') && clean.length > 4) {
    add(clean.slice(0, -3) + 'y');
  } else if (clean.endsWith('es') && clean.length > 4) {
    add(clean.slice(0, -2));
    add(clean.slice(0, -1));
  } else if (clean.endsWith('s') && !clean.endsWith('ss')) {
    add(clean.slice(0, -1));
  }

  if (clean.endsWith('ied') && clean.length > 4) {
    add(clean.slice(0, -3) + 'y');
  } else if (clean.endsWith('ed') && clean.length > 4) {
    const base = clean.slice(0, -2);
    add(base);
    add(clean.slice(0, -1)); // e.g. baked -> bake
    if (base.length >= 3 && base[base.length - 1] === base[base.length - 2]) {
      add(base.slice(0, -1)); // e.g. stopped -> stop
    }
  }

  if (clean.endsWith('ing') && clean.length > 5) {
    const base = clean.slice(0, -3);
    add(base);
    add(base + 'e'); // e.g. making -> make
    if (base.length >= 3 && base[base.length - 1] === base[base.length - 2]) {
      add(base.slice(0, -1)); // e.g. running -> run
    }
  }

  return out;
}

/**
 * Parses the Free Dictionary API (`api.dictionaryapi.dev/api/v2/entries/en/...`)
 * JSON payload into a compact, sanitized `DictionaryLookupEntry`.
 */
export function parseDictionaryApiResponse(
  raw: unknown,
  fallbackWord: string
): DictionaryLookupEntry | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;

  let headword = '';
  let phonetic: string | undefined;
  let sourceUrl: string | undefined;
  const meaningsByPos = new Map<string, DictionaryMeaningGroup>();

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;

    if (!headword && typeof obj.word === 'string' && obj.word.trim()) {
      headword = obj.word.trim();
    }

    if (!phonetic) {
      if (typeof obj.phonetic === 'string' && obj.phonetic.trim()) {
        phonetic = obj.phonetic.trim();
      } else if (Array.isArray(obj.phonetics)) {
        for (const p of obj.phonetics) {
          if (p && typeof p === 'object') {
            const txt = (p as Record<string, unknown>).text;
            if (typeof txt === 'string' && txt.trim()) {
              phonetic = txt.trim();
              break;
            }
          }
        }
      }
    }

    if (!sourceUrl && Array.isArray(obj.sourceUrls)) {
      const firstUrl = obj.sourceUrls.find(
        (u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u)
      );
      if (firstUrl) sourceUrl = firstUrl;
    }

    if (!Array.isArray(obj.meanings)) continue;
    for (const m of obj.meanings) {
      if (!m || typeof m !== 'object') continue;
      const mObj = m as Record<string, unknown>;
      const pos =
        typeof mObj.partOfSpeech === 'string' && mObj.partOfSpeech.trim()
          ? mObj.partOfSpeech.trim()
          : 'definition';

      let group = meaningsByPos.get(pos);
      if (!group) {
        if (meaningsByPos.size >= 4) continue;
        group = { partOfSpeech: pos, definitions: [], synonyms: [] };
        meaningsByPos.set(pos, group);
      }

      if (Array.isArray(mObj.synonyms)) {
        for (const syn of mObj.synonyms) {
          if (
            typeof syn === 'string' &&
            syn.trim() &&
            !group.synonyms.includes(syn.trim()) &&
            group.synonyms.length < 5
          ) {
            group.synonyms.push(syn.trim());
          }
        }
      }

      if (Array.isArray(mObj.definitions)) {
        for (const d of mObj.definitions) {
          if (group.definitions.length >= 3) break;
          if (!d || typeof d !== 'object') continue;
          const dObj = d as Record<string, unknown>;
          const defText = typeof dObj.definition === 'string' ? dObj.definition.trim() : '';
          if (!defText) continue;
          if (group.definitions.some((existing) => existing.definition === defText)) continue;

          const example =
            typeof dObj.example === 'string' && dObj.example.trim()
              ? dObj.example.trim()
              : undefined;
          const defSyns = Array.isArray(dObj.synonyms)
            ? dObj.synonyms
                .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                .map((s) => s.trim())
                .slice(0, 4)
            : [];
          for (const syn of defSyns) {
            if (!group.synonyms.includes(syn) && group.synonyms.length < 5) {
              group.synonyms.push(syn);
            }
          }

          group.definitions.push({
            definition: defText,
            ...(example ? { example } : {}),
            ...(defSyns.length > 0 ? { synonyms: defSyns } : {}),
          });
        }
      }
    }
  }

  const meanings = Array.from(meaningsByPos.values()).filter((g) => g.definitions.length > 0);
  if (meanings.length === 0) return null;

  return {
    word: headword || fallbackWord,
    ...(phonetic ? { phonetic } : {}),
    meanings,
    ...(sourceUrl ? { sourceUrl } : {}),
  };
}

function readPersistentCache(): Record<string, DictionaryLookupEntry> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(DICTIONARY_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, DictionaryLookupEntry>) : {};
  } catch {
    return {};
  }
}

function getCachedEntry(key: string): DictionaryLookupEntry | null {
  const mem = memoryCache.get(key);
  if (mem) return { ...mem, fromCache: true };
  const stored = readPersistentCache();
  const hit = stored[key];
  if (hit && hit.word && Array.isArray(hit.meanings) && hit.meanings.length > 0) {
    memoryCache.set(key, hit);
    return { ...hit, fromCache: true };
  }
  return null;
}

function writeCachedEntry(key: string, entry: DictionaryLookupEntry): void {
  const clean: DictionaryLookupEntry = {
    word: entry.word,
    ...(entry.phonetic ? { phonetic: entry.phonetic } : {}),
    meanings: entry.meanings,
    ...(entry.sourceUrl ? { sourceUrl: entry.sourceUrl } : {}),
  };
  memoryCache.set(key, clean);
  if (typeof localStorage === 'undefined') return;
  try {
    const stored = readPersistentCache();
    delete stored[key];
    stored[key] = clean;
    const keys = Object.keys(stored);
    while (keys.length > MAX_CACHE_ENTRIES) {
      const oldest = keys.shift();
      if (oldest) delete stored[oldest];
    }
    localStorage.setItem(DICTIONARY_CACHE_KEY, JSON.stringify(stored));
  } catch {
    // Ignore quota or privacy storage errors
  }
}

export function clearDictionaryCache(): void {
  memoryCache.clear();
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(DICTIONARY_CACHE_KEY);
  } catch {
    // ignore
  }
}

async function fetchCandidateRaw(
  candidate: string,
  signal?: AbortSignal
): Promise<{ status: 'ok'; data: unknown } | { status: 'not_found' } | { status: 'error'; message: string }> {
  const desktop = getDesktopBridge();
  if (desktop && typeof desktop.lookupWord === 'function') {
    const res = await desktop.lookupWord(candidate);
    if (signal?.aborted) {
      return { status: 'error', message: 'Lookup canceled.' };
    }
    if (res.status === 'ok') return { status: 'ok', data: res.data };
    if (res.status === 'not_found') return { status: 'not_found' };
    return { status: 'error', message: res.message || 'Unable to reach dictionary service.' };
  }

  try {
    const response = await fetch(`${DICTIONARY_API_BASE}${encodeURIComponent(candidate)}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal,
    });
    if (response.status === 404) {
      return { status: 'not_found' };
    }
    if (!response.ok) {
      return { status: 'error', message: `Dictionary service returned HTTP ${response.status}.` };
    }
    const json: unknown = await response.json();
    return { status: 'ok', data: json };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { status: 'error', message: 'Lookup canceled.' };
    }
    return {
      status: 'error',
      message: 'Unable to reach dictionary. Check your internet connection and try again.',
    };
  }
}

/**
 * Looks up a word or short phrase on demand (checks local cache first, then
 * queries Electron main-process IPC or `api.dictionaryapi.dev` with stem fallbacks).
 */
export async function lookupDictionaryTerm(
  rawTerm: string,
  options?: { signal?: AbortSignal; forceRefresh?: boolean }
): Promise<DictionaryLookupResult> {
  const term = extractLookupTerm(rawTerm);
  if (!term) {
    return { status: 'not_found', term: rawTerm.trim() };
  }

  const cacheKey = term.toLowerCase();
  if (!options?.forceRefresh) {
    const cached = getCachedEntry(cacheKey);
    if (cached) {
      return { status: 'found', entry: cached };
    }
  }

  const candidates = generateStemCandidates(term);
  let lastError: string | null = null;

  for (const candidate of candidates) {
    if (options?.signal?.aborted) {
      return { status: 'error', term, message: 'Lookup canceled.' };
    }
    if (!options?.forceRefresh && candidate !== cacheKey) {
      const cachedStem = getCachedEntry(candidate);
      if (cachedStem) {
        writeCachedEntry(cacheKey, cachedStem);
        return { status: 'found', entry: cachedStem };
      }
    }

    const res = await fetchCandidateRaw(candidate, options?.signal);
    if (res.status === 'ok') {
      const parsed = parseDictionaryApiResponse(res.data, candidate);
      if (parsed) {
        writeCachedEntry(cacheKey, parsed);
        if (candidate !== cacheKey) {
          writeCachedEntry(candidate, parsed);
        }
        return { status: 'found', entry: parsed };
      }
      continue;
    }
    if (res.status === 'error') {
      lastError = res.message;
      break;
    }
  }

  if (lastError) {
    return { status: 'error', term, message: lastError };
  }
  return { status: 'not_found', term };
}

export function buildExternalDictionaryUrl(term: string): string {
  return `https://en.wiktionary.org/wiki/${encodeURIComponent(term.trim().replace(/\s+/g, '_'))}`;
}
