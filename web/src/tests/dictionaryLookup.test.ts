import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildExternalDictionaryUrl,
  clearDictionaryCache,
  extractLookupTerm,
  generateStemCandidates,
  lookupDictionaryTerm,
  parseDictionaryApiResponse,
} from '../utils/dictionaryLookup';

describe('dictionaryLookup', () => {
  beforeEach(() => {
    clearDictionaryCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearDictionaryCache();
  });

  describe('extractLookupTerm', () => {
    it('extracts clean words and trims surrounding punctuation/quotes', () => {
      expect(extractLookupTerm('  “serendipity,” ')).toBe('serendipity');
      expect(extractLookupTerm('(architecture).')).toBe('architecture');
      expect(extractLookupTerm('well-known')).toBe('well-known');
      expect(extractLookupTerm("don't")).toBe("don't");
      expect(extractLookupTerm('  machine   learning  ')).toBe('machine learning');
      expect(extractLookupTerm('state of art')).toBe('state of art');
    });

    it('rejects empty text, pure numbers, symbols, >3 words, and long strings', () => {
      expect(extractLookupTerm('')).toBeNull();
      expect(extractLookupTerm('   ')).toBeNull();
      expect(extractLookupTerm('12345')).toBeNull();
      expect(extractLookupTerm('— … !?')).toBeNull();
      expect(extractLookupTerm('this phrase has four words')).toBeNull();
      expect(extractLookupTerm('a'.repeat(49))).toBeNull();
    });

    it('supports Unicode words', () => {
      expect(extractLookupTerm('«naïve»')).toBe('naïve');
      expect(extractLookupTerm('café!')).toBe('café');
    });
  });

  describe('generateStemCandidates', () => {
    it('generates English inflection fallbacks in priority order', () => {
      expect(generateStemCandidates('studies')).toEqual(['studies', 'study']);
      expect(generateStemCandidates('notes')).toEqual(['notes', 'not', 'note']);
      expect(generateStemCandidates('cats')).toEqual(['cats', 'cat']);
      expect(generateStemCandidates('running')).toContain('run');
      expect(generateStemCandidates('making')).toContain('make');
      expect(generateStemCandidates('stopped')).toContain('stop');
      expect(generateStemCandidates('carried')).toContain('carry');
      expect(generateStemCandidates("editor's")).toContain('editor');
    });

    it('does not stem multi-word phrases or short words', () => {
      expect(generateStemCandidates('ice cream')).toEqual(['ice cream']);
      expect(generateStemCandidates('bus')).toEqual(['bus']);
    });
  });

  describe('parseDictionaryApiResponse', () => {
    it('parses phonetics, parts of speech, definitions, examples, and synonyms', () => {
      const sample = [
        {
          word: 'ephemeral',
          phonetics: [{ text: '' }, { text: '/ɪˈfɛm.ə.ɹəl/' }],
          sourceUrls: ['https://en.wiktionary.org/wiki/ephemeral'],
          meanings: [
            {
              partOfSpeech: 'adjective',
              synonyms: ['fleeting', 'transient'],
              definitions: [
                {
                  definition: 'Lasting for a short period of time.',
                  example: 'Ephemeral blossoms fade by dusk.',
                  synonyms: ['brief', 'fleeting'],
                },
                {
                  definition: 'Lasting for a short period of time.', // duplicate should be deduped
                },
              ],
            },
          ],
        },
      ];

      const parsed = parseDictionaryApiResponse(sample, 'ephemeral');
      expect(parsed).not.toBeNull();
      expect(parsed?.word).toBe('ephemeral');
      expect(parsed?.phonetic).toBe('/ɪˈfɛm.ə.ɹəl/');
      expect(parsed?.sourceUrl).toBe('https://en.wiktionary.org/wiki/ephemeral');
      expect(parsed?.meanings).toHaveLength(1);
      expect(parsed?.meanings[0].partOfSpeech).toBe('adjective');
      expect(parsed?.meanings[0].definitions).toHaveLength(1);
      expect(parsed?.meanings[0].definitions[0].example).toBe('Ephemeral blossoms fade by dusk.');
      expect(parsed?.meanings[0].synonyms).toEqual(['fleeting', 'transient', 'brief']);
    });

    it('returns null for empty or invalid payloads', () => {
      expect(parseDictionaryApiResponse([], 'test')).toBeNull();
      expect(parseDictionaryApiResponse({ title: 'No Definitions Found' }, 'test')).toBeNull();
      expect(parseDictionaryApiResponse([{ word: 'empty', meanings: [] }], 'empty')).toBeNull();
    });
  });

  describe('lookupDictionaryTerm', () => {
    it('falls back to stem candidate on 404 and serves subsequent lookups from cache', async () => {
      const fetchMock = vi.fn(async (url: string | URL) => {
        const href = String(url);
        if (href.endsWith('/studies')) {
          return { status: 404, ok: false, json: async () => ({}) } as Response;
        }
        if (href.endsWith('/study')) {
          return {
            status: 200,
            ok: true,
            json: async () => [
              {
                word: 'study',
                phonetic: '/ˈstʌdi/',
                meanings: [
                  {
                    partOfSpeech: 'noun',
                    definitions: [{ definition: 'Mental effort to acquire knowledge.' }],
                  },
                ],
              },
            ],
          } as Response;
        }
        return { status: 404, ok: false, json: async () => ({}) } as Response;
      });
      vi.stubGlobal('fetch', fetchMock);

      const first = await lookupDictionaryTerm('“studies.”');
      expect(first.status).toBe('found');
      if (first.status === 'found') {
        expect(first.entry.word).toBe('study');
        expect(first.entry.fromCache).toBeUndefined();
      }
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Second lookup should return directly from local cache with zero network requests
      const cached = await lookupDictionaryTerm('studies');
      expect(cached.status).toBe('found');
      if (cached.status === 'found') {
        expect(cached.entry.word).toBe('study');
        expect(cached.entry.fromCache).toBe(true);
      }
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('uses Electron desktop IPC lookupWord when desktop bridge is present', async () => {
      const lookupWord = vi.fn(async (word: string) => ({
        status: 'ok' as const,
        data: [
          {
            word,
            meanings: [
              {
                partOfSpeech: 'noun',
                definitions: [{ definition: 'A lightweight paper product.' }],
              },
            ],
          },
        ],
      }));
      vi.stubGlobal('window', {
        tissueBoxDesktop: {
          isDesktop: true,
          platform: 'win32',
          arch: 'x64',
          version: '2.41.0',
          packageType: 'nsis',
          lookupWord,
        },
      });
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      const res = await lookupDictionaryTerm('tissue');
      expect(res.status).toBe('found');
      expect(lookupWord).toHaveBeenCalledWith('tissue');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('returns friendly error status when offline', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new TypeError('Failed to fetch');
        })
      );

      const res = await lookupDictionaryTerm('offlineword');
      expect(res.status).toBe('error');
      if (res.status === 'error') {
        expect(res.message).toMatch(/internet connection/i);
      }
    });

    it('builds valid Wiktionary URLs', () => {
      expect(buildExternalDictionaryUrl('machine learning')).toBe(
        'https://en.wiktionary.org/wiki/machine_learning'
      );
    });
  });
});
