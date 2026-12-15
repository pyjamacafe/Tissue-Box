import { describe, expect, it, beforeEach } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  hasPDFSignatureMarkers,
  isNodeForgeLoaded,
  verifyPDFDigitalSignatures,
} from '../engine/pdfDigitalSignature';
import {
  ByteBudgetLRU,
  clearPDFSessionPasswords,
  computePDFKeyFromBase64,
  computePDFKeyFromBytes,
  DEFAULT_MAX_THUMBNAIL_LRU_BYTES,
  DEFAULT_MAX_TILE_LRU_BYTES,
  getPDFSessionPassword,
  getPDFSessionPasswordKey,
  getPDFSessionPasswordKeys,
  setPDFSessionPassword,
} from '../engine/pdfRenderer';
import { applyFormFieldsAndMetadataToPDFDoc } from '../engine/pdfFormsAndSecurity';
import { buildPDFPageTextSpans } from '../engine/pdfTextEngine';

describe('P1 Bundle & PDF Performance Optimizations', () => {
  beforeEach(() => {
    clearPDFSessionPasswords();
  });

  describe('Fast /ByteRange + /Sig Pre-Scan & Lazy node-forge Loading', () => {
    it('skips node-forge on unsigned PDFs and detects /ByteRange and /Sig markers accurately', async () => {
      expect(isNodeForgeLoaded()).toBe(false);

      const doc = await PDFDocument.create();
      doc.addPage([612, 792]);
      const unsignedBytes = await doc.save();

      expect(hasPDFSignatureMarkers(unsignedBytes)).toBe(false);

      const report = await verifyPDFDigitalSignatures(unsignedBytes);
      expect(report.signatures).toHaveLength(0);
      expect(report.unsignedFields).toHaveLength(0);
      expect(report.overallStatus).toBeNull();
      // Critical invariant: verifying an unsigned PDF must NEVER trigger dynamic import('node-forge').
      expect(isNodeForgeLoaded()).toBe(false);

      // Synthetic payloads containing /ByteRange or /Sig markers are detected by the fast byte scan.
      const withByteRange = new TextEncoder().encode('%PDF-1.7\n<< /ByteRange [0 10 20 30] >>\n%%EOF');
      const withSigField = new TextEncoder().encode('%PDF-1.7\n<< /FT /Sig /T (Sig1) >>\n%%EOF');
      expect(hasPDFSignatureMarkers(withByteRange)).toBe(true);
      expect(hasPDFSignatureMarkers(withSigField)).toBe(true);
    });
  });

  describe('Byte-Budgeted PDF Tile & Thumbnail LRU Eviction', () => {
    it('exports sensible default byte budgets (~160 MB tiles, ~32 MB thumbnails)', () => {
      expect(DEFAULT_MAX_TILE_LRU_BYTES).toBe(160 * 1024 * 1024);
      expect(DEFAULT_MAX_THUMBNAIL_LRU_BYTES).toBe(32 * 1024 * 1024);
    });

    it('evicts oldest entries strictly when byte budget is exceeded even below maxEntries', () => {
      const evicted: Array<{ key: string; bytes: number }> = [];
      const lru = new ByteBudgetLRU<string, { page: number }>({
        maxEntries: 14,
        maxBytes: 100 * 1024 * 1024, // 100 MB ceiling
        onEvict: (key, _val, byteSize) => evicted.push({ key, bytes: byteSize }),
      });

      const tileBytes = 40 * 1024 * 1024; // 40 MB each
      lru.set('0@4', { page: 0 }, tileBytes);
      lru.set('1@4', { page: 1 }, tileBytes);
      expect(lru.size).toBe(2);
      expect(lru.bytes).toBe(80 * 1024 * 1024);
      expect(evicted).toHaveLength(0);

      // Touching page 0 promotes it to MRU so page 1 becomes the LRU victim.
      expect(lru.get('0@4')).toEqual({ page: 0 });

      // Adding a 3rd 40 MB tile (total 120 MB > 100 MB) must evict LRU '1@4'.
      lru.set('2@4', { page: 2 }, tileBytes);
      expect(lru.size).toBe(2);
      expect(lru.bytes).toBe(80 * 1024 * 1024);
      expect(lru.has('1@4')).toBe(false);
      expect(lru.has('0@4')).toBe(true);
      expect(lru.has('2@4')).toBe(true);
      expect(evicted).toEqual([{ key: '1@4', bytes: tileBytes }]);
    });

    it('evicts unpinned tiles before pinned visible pages, while still honoring hard byte ceiling', () => {
      const evictedKeys: string[] = [];
      const pinnedPages = new Set<number>([0]);
      const lru = new ByteBudgetLRU<string, { page: number }>({
        maxEntries: 10,
        maxBytes: 60,
        onEvict: (k) => evictedKeys.push(k),
      });

      const isPinned = (_k: string, v: { page: number }) => pinnedPages.has(v.page);

      lru.set('p0', { page: 0 }, 30, isPinned);
      lru.set('p1', { page: 1 }, 30, isPinned);
      // Inserting p2 pushes total to 90 > 60. p0 is oldest but pinned, so unpinned p1 is evicted first!
      lru.set('p2', { page: 2 }, 30, isPinned);
      expect(evictedKeys).toEqual(['p1']);
      expect(lru.has('p0')).toBe(true);
      expect(lru.has('p2')).toBe(true);
      expect(lru.bytes).toBe(60);

      // Now pin p2 as well and insert p3 (30 bytes): all prior entries are pinned,
      // so the strict byte ceiling still forces eviction of oldest pinned p0.
      pinnedPages.add(2);
      lru.set('p3', { page: 3 }, 30, isPinned);
      expect(evictedKeys).toEqual(['p1', 'p0']);
      expect(lru.bytes).toBe(60);
      expect(lru.has('p2')).toBe(true);
      expect(lru.has('p3')).toBe(true);
    });

    it('updates total bytes accurately when overwriting an existing key and enforcing maxEntries', () => {
      const lru = new ByteBudgetLRU<number, string>({
        maxEntries: 3,
        maxBytes: 1024,
      });

      lru.set(0, 'a', 100);
      lru.set(1, 'b', 100);
      lru.set(0, 'a-updated', 250);
      expect(lru.size).toBe(2);
      expect(lru.bytes).toBe(350);

      lru.set(2, 'c', 50);
      lru.set(3, 'd', 50);
      // Entry count cap (3) evicts oldest key 1 (100 bytes).
      expect(lru.size).toBe(3);
      expect(lru.has(1)).toBe(false);
      expect(lru.bytes).toBe(350);
    });
  });

  describe('sessionPDFPasswords Compact Short-Key Storage', () => {
    it('stores short hash keys instead of multi-MB base64 payloads and resolves passwords accurately', () => {
      const largePrefix = 'A'.repeat(120_000);
      const pdfA = `${largePrefix}DOCUMENT_ALPHA_${'B'.repeat(120_000)}`;
      const pdfB = `${largePrefix}DOCUMENT_BRAVO_${'B'.repeat(120_000)}`;

      setPDFSessionPassword(pdfA, 'secret-alpha');
      setPDFSessionPassword(pdfB, 'secret-bravo');

      expect(getPDFSessionPassword(pdfA)).toBe('secret-alpha');
      expect(getPDFSessionPassword(pdfB)).toBe('secret-bravo');

      const keyA = getPDFSessionPasswordKey(pdfA);
      const keyB = getPDFSessionPasswordKey(pdfB);
      expect(keyA).not.toBe(keyB);
      expect(keyA.length).toBeLessThan(48);
      expect(keyB.length).toBeLessThan(48);

      const storedKeys = getPDFSessionPasswordKeys();
      expect(storedKeys).toContain(keyA);
      expect(storedKeys).toContain(keyB);
      for (const k of storedKeys) {
        expect(k.length).toBeLessThan(48);
        expect(k).not.toBe(pdfA);
        expect(k).not.toBe(pdfB);
      }

      // Raw bytes key helper is also deterministic & compact.
      const bytes1 = new Uint8Array([1, 2, 3, 4, 5]);
      const bytes2 = new Uint8Array([1, 2, 3, 4, 6]);
      expect(computePDFKeyFromBytes(bytes1)).not.toBe(computePDFKeyFromBytes(bytes2));
      expect(computePDFKeyFromBase64(pdfA)).toBe(keyA);
    });
  });

  describe('Single-Pass Metadata Application & Hoisted Transform Text Spans', () => {
    it('applies metadata directly to an open PDFDocument before single save', async () => {
      const doc = await PDFDocument.create();
      doc.addPage([400, 300]);

      await applyFormFieldsAndMetadataToPDFDoc(doc, [], {
        title: 'Single Pass Report',
        author: 'Tissue Box',
        subject: 'Perf P1',
        keywords: 'fast, single-pass',
      });

      const saved = await doc.save({ useObjectStreams: true });
      const reloaded = await PDFDocument.load(saved);
      expect(reloaded.getTitle()).toBe('Single Pass Report');
      expect(reloaded.getAuthor()).toBe('Tissue Box');
      expect(reloaded.getSubject()).toBe('Perf P1');
    });

    it('builds text spans with hoisted viewportTransform without mutating caller array', () => {
      const vpTransform = Object.freeze([1, 0, 0, -1, 0, 792]);
      let receivedFirstArgRefs = new Set<number[]>();
      const built = buildPDFPageTextSpans({
        items: [
          { str: 'Hello', transform: [12, 0, 0, 12, 72, 700], width: 30, height: 12, fontName: 'f1', hasEOL: false },
          { str: 'World', transform: [12, 0, 0, 12, 110, 700], width: 32, height: 12, fontName: 'f1', hasEOL: true },
        ],
        styles: { f1: { fontFamily: 'sans-serif', ascent: 0.85, descent: -0.2 } },
        viewportTransform: vpTransform,
        viewportWidth: 612,
        viewportHeight: 792,
        transformMultiply: (m1, m2) => {
          receivedFirstArgRefs.add(m1);
          return [
            m1[0] * m2[0] + m1[2] * m2[1],
            m1[1] * m2[0] + m1[3] * m2[1],
            m1[0] * m2[2] + m1[2] * m2[3],
            m1[1] * m2[2] + m1[3] * m2[3],
            m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
            m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
          ];
        },
      });

      // Hoisted once per page: every item shares the exact same copied vpTransform array reference.
      expect(receivedFirstArgRefs.size).toBe(1);
      expect(built.spans).toHaveLength(2);
      expect(built.fullText).toBe('Hello World');
    });
  });
});
