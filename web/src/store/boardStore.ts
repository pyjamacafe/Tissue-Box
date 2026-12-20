import type { BoardFolder, BoardMeta, SaveData, TrashEntry } from '../types/model';
import { base64ToBytes, bytesToBase64 } from '../engine/wbCodec';

export interface BoardIndex {
  boards: BoardMeta[];
  folders: BoardFolder[];
}

const DB_NAME = 'tissuebox-db-v1';
const DB_VERSION = 3;
const STORE_META = 'meta';
const STORE_BOARDS = 'boards';
const STORE_THUMBS = 'thumbs';
const STORE_PDF_BLOBS = 'pdfBlobs';
const STORE_PDF_HANDLES = 'pdfHandles';
const RETENTION_MS = 30 * 24 * 3600 * 1000;

interface StoredBoardRecord extends SaveData {
  pdfBlobKey?: string;
}

interface StoredTrashEntry extends TrashEntry {
  data?: StoredBoardRecord;
  pdfBlobKey?: string;
}

type StoredPDFBlob = Uint8Array | string;

function storedPDFBlobToBase64(blob: StoredPDFBlob | ArrayBuffer): string {
  if (typeof blob === 'string') {
    // Transparent read fallback for legacy Base64 string entries in STORE_PDF_BLOBS
    return blob;
  }
  if (blob instanceof Uint8Array) {
    return bytesToBase64(blob);
  }
  if (blob instanceof ArrayBuffer) {
    return bytesToBase64(new Uint8Array(blob));
  }
  if (ArrayBuffer.isView(blob)) {
    const view = blob as ArrayBufferView;
    return bytesToBase64(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  }
  return '';
}

function storedPDFBlobToBytes(blob: StoredPDFBlob | ArrayBuffer): Uint8Array {
  if (blob instanceof Uint8Array) {
    return blob;
  }
  if (blob instanceof ArrayBuffer) {
    return new Uint8Array(blob);
  }
  if (ArrayBuffer.isView(blob)) {
    const view = blob as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  if (typeof blob === 'string') {
    return base64ToBytes(blob);
  }
  return new Uint8Array(0);
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256PureJsHex(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

/**
 * Computes a deterministic 64-char SHA-256 hex fingerprint of raw PDF bytes using Web Crypto
 * (`crypto.subtle.digest('SHA-256', ...)`) with a pure-JS SHA-256 fallback for non-secure HTTP
 * or restricted environments.
 */
export async function computePDFContentHash(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof subtle.digest === 'function') {
    try {
      const bufferSource =
        bytes.buffer instanceof ArrayBuffer &&
        bytes.byteOffset === 0 &&
        bytes.byteLength === bytes.buffer.byteLength
          ? bytes.buffer
          : bytes.slice().buffer;
      const digest = await subtle.digest('SHA-256', bufferSource);
      const view = new Uint8Array(digest);
      let hex = '';
      for (let i = 0; i < view.length; i++) {
        hex += view[i].toString(16).padStart(2, '0');
      }
      return hex;
    } catch {
      // Fall through to pure-JS SHA-256 fallback
    }
  }
  return sha256PureJsHex(bytes);
}

function estimateBase64ByteLength(base64: string): number {
  const cleanLen = base64.length;
  if (cleanLen === 0) return 0;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((cleanLen * 3) / 4) - padding;
}

/**
 * Fast, deterministic content fingerprint for deduplicating PDF base64 blobs in IndexedDB.
 * Samples length + head/mid/tail slices + strided FNV-1a so multi-MB PDFs hash in <1ms.
 */
function computePDFBlobKey(base64: string): string {
  const len = base64.length;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const step = Math.max(1, Math.floor(len / 4096));
  for (let i = 0; i < len; i += step) {
    const c = base64.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `pdf_${len}_${(h1 >>> 0).toString(16)}_${(h2 >>> 0).toString(16)}`;
}

/**
 * Atomic IndexedDB persistence mirroring BoardStore.swift
 * (boards, folders, split PDF blob store, cached thumbnails, and 30-day Recently Deleted trash),
 * with automatic in-memory fallback for non-browser / Vitest environments.
 */
export class BoardStore {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private memoryMeta = new Map<string, unknown>();
  private memoryBoards = new Map<string, StoredBoardRecord>();
  private memoryThumbs = new Map<string, string>();
  private memoryPDFBlobs = new Map<string, StoredPDFBlob>();
  private persistedPDFKeys = new Set<string>();
  private readonly useMemory: boolean;

  constructor(forceMemory = false) {
    this.useMemory = forceMemory || typeof indexedDB === 'undefined';
  }

  private openDB(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_META)) db.createObjectStore(STORE_META);
        if (!db.objectStoreNames.contains(STORE_BOARDS)) db.createObjectStore(STORE_BOARDS);
        if (!db.objectStoreNames.contains(STORE_THUMBS)) db.createObjectStore(STORE_THUMBS);
        if (!db.objectStoreNames.contains(STORE_PDF_BLOBS)) db.createObjectStore(STORE_PDF_BLOBS);
        if (!db.objectStoreNames.contains(STORE_PDF_HANDLES)) db.createObjectStore(STORE_PDF_HANDLES);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.dbPromise;
  }

  private async idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
    const db = await this.openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
  }

  private async idbPut<T>(storeName: string, key: string, value: T): Promise<void> {
    const db = await this.openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(`IndexedDB put failed for ${storeName}`));
      tx.onabort = () => reject(tx.error ?? new Error(`IndexedDB put aborted for ${storeName}`));
    });
  }

  private async idbDelete(storeName: string, key: string): Promise<void> {
    const db = await this.openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(`IndexedDB delete failed for ${storeName}`));
      tx.onabort = () => reject(tx.error ?? new Error(`IndexedDB delete aborted for ${storeName}`));
    });
  }

  private async idbGetAll<T>(storeName: string): Promise<T[]> {
    const db = await this.openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve((req.result as T[]) ?? []);
      req.onerror = () => reject(req.error);
    });
  }

  private async idbGetAllKeys(storeName: string): Promise<string[]> {
    const db = await this.openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAllKeys();
      req.onsuccess = () =>
        resolve(((req.result as IDBValidKey[]) ?? []).filter((k): k is string => typeof k === 'string'));
      req.onerror = () => reject(req.error);
    });
  }

  private async idbDeleteMany(storeName: string, keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    const db = await this.openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      for (const key of keys) {
        store.delete(key);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(`IndexedDB deleteMany failed for ${storeName}`));
      tx.onabort = () => reject(tx.error ?? new Error(`IndexedDB deleteMany aborted for ${storeName}`));
    });
  }

  // MARK: - Index

  async loadIndex(): Promise<BoardIndex> {
    const raw = this.useMemory
      ? (this.memoryMeta.get('index') as BoardIndex | undefined)
      : await this.idbGet<BoardIndex>(STORE_META, 'index');
    if (!raw) return { boards: [], folders: [] };
    return {
      boards: [...(raw.boards ?? [])].sort((a, b) => b.modified - a.modified),
      folders: [...(raw.folders ?? [])],
    };
  }

  async saveIndex(index: BoardIndex): Promise<void> {
    if (this.useMemory) {
      this.memoryMeta.set('index', structuredClone(index));
      return;
    }
    await this.idbPut(STORE_META, 'index', index);
  }

  async listBoards(): Promise<BoardMeta[]> {
    const idx = await this.loadIndex();
    return idx.boards;
  }

  /**
   * Finds an existing PDF board matching `hash`. For legacy PDF boards that predate
   * `sourcePDFHash`, lazily inspects their stored PDF blob size & hash and backfills
   * `sourcePDFHash` into the index so future lookups are O(n) metadata-only.
   */
  async findExistingPDFBoardByHash(hash: string, byteLength?: number): Promise<BoardMeta | null> {
    if (!hash) return null;
    const idx = await this.loadIndex();
    const direct = idx.boards.find((b) => b.isPDF && b.sourcePDFHash === hash);
    if (direct) return direct;

    let backfilled = false;
    let matched: BoardMeta | null = null;
    const updatedBoards = idx.boards.map((b) => ({ ...b }));

    for (const board of updatedBoards) {
      if (!board.isPDF || board.sourcePDFHash) continue;
      let bytes: Uint8Array | null = null;
      const rawRecord = this.useMemory
        ? this.memoryBoards.get(board.id)
        : await this.idbGet<StoredBoardRecord>(STORE_BOARDS, board.id);
      if (rawRecord?.pdfBlobKey) {
        const storedBlob = this.useMemory
          ? this.memoryPDFBlobs.get(rawRecord.pdfBlobKey)
          : await this.idbGet<StoredPDFBlob | ArrayBuffer>(STORE_PDF_BLOBS, rawRecord.pdfBlobKey);
        if (storedBlob !== undefined && storedBlob !== null) {
          if (typeof storedBlob === 'string') {
            if (byteLength !== undefined) {
              const approxLen = estimateBase64ByteLength(storedBlob);
              if (Math.abs(approxLen - byteLength) > 4) continue;
            }
            bytes = base64ToBytes(storedBlob);
          } else {
            const rawBytes = storedPDFBlobToBytes(storedBlob);
            if (byteLength !== undefined && rawBytes.byteLength !== byteLength) continue;
            bytes = rawBytes;
          }
        }
      }
      if (!bytes) {
        const data = await this.loadBoard(board.id);
        const b64 = data?.pdfDocument?.pdfDataBase64;
        if (!b64) continue;
        if (byteLength !== undefined) {
          const approxLen = estimateBase64ByteLength(b64);
          if (Math.abs(approxLen - byteLength) > 4) continue;
        }
        bytes = base64ToBytes(b64);
      }
      if (byteLength !== undefined && bytes.byteLength !== byteLength) {
        continue;
      }
      const computed = await computePDFContentHash(bytes);
      board.sourcePDFHash = computed;
      backfilled = true;
      if (computed === hash) {
        matched = board;
        break;
      }
    }

    if (backfilled) {
      await this.saveIndex({ boards: updatedBoards, folders: idx.folders });
    }
    return matched;
  }

  async findExistingMarkdownBoard(
    linkedFilePath?: string,
    contentHash?: string
  ): Promise<BoardMeta | null> {
    const idx = await this.loadIndex();
    if (linkedFilePath) {
      const byPath = idx.boards.find(
        (b) => b.isMarkdown && b.linkedMarkdownPath === linkedFilePath
      );
      if (byPath) return byPath;
    }
    if (contentHash && !linkedFilePath) {
      const byHash = idx.boards.find(
        (b) => b.isMarkdown && !b.linkedMarkdownPath && b.sourceMarkdownHash === contentHash
      );
      if (byHash) return byHash;
    }
    return null;
  }

  async findExistingWBBoard(
    linkedFilePath?: string,
    contentHash?: string
  ): Promise<BoardMeta | null> {
    const idx = await this.loadIndex();
    if (linkedFilePath) {
      const byPath = idx.boards.find((b) => b.linkedWBPath === linkedFilePath);
      if (byPath) return byPath;
    }
    if (contentHash) {
      const byHash = idx.boards.find((b) => b.sourceWBHash === contentHash);
      if (byHash) return byHash;
    }
    return null;
  }

  // MARK: - Board Content (with deduplicated split PDF blob storage)

  async deletePDFHandle(boardId: string): Promise<void> {
    if (this.useMemory) return;
    try {
      await this.idbDelete(STORE_PDF_HANDLES, boardId);
    } catch {
      // ignore
    }
  }

  private async readLegacyPDFBase64FromHandle(boardId: string): Promise<string | null> {
    if (this.useMemory) return null;
    try {
      const handle = await this.idbGet<{
        queryPermission?: (opts: { mode: string }) => Promise<string>;
        requestPermission?: (opts: { mode: string }) => Promise<string>;
        getFile: () => Promise<File>;
      }>(STORE_PDF_HANDLES, boardId);
      if (!handle || typeof handle.getFile !== 'function') return null;
      if (typeof handle.queryPermission === 'function') {
        let perm = await handle.queryPermission({ mode: 'read' });
        if (perm !== 'granted' && typeof handle.requestPermission === 'function') {
          perm = await handle.requestPermission({ mode: 'read' });
        }
        if (perm !== 'granted') return null;
      }
      const file = await handle.getFile();
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length === 0) return null;
      return bytesToBase64(bytes);
    } catch {
      return null;
    }
  }

  private async ensurePDFBlobStored(pdfDataBase64: string): Promise<string> {
    const blobKey = computePDFBlobKey(pdfDataBase64);
    if (!this.persistedPDFKeys.has(blobKey)) {
      const binaryBytes = base64ToBytes(pdfDataBase64);
      if (this.useMemory) {
        if (!this.memoryPDFBlobs.has(blobKey)) {
          this.memoryPDFBlobs.set(blobKey, binaryBytes);
        }
      } else {
        const existing = await this.idbGet<StoredPDFBlob | ArrayBuffer>(STORE_PDF_BLOBS, blobKey);
        if (!existing) {
          await this.idbPut(STORE_PDF_BLOBS, blobKey, binaryBytes);
        }
      }
      this.persistedPDFKeys.add(blobKey);
    }
    return blobKey;
  }

  /**
   * Returns the raw value stored in `STORE_PDF_BLOBS` (binary `Uint8Array` for new writes,
   * or legacy Base64 `string` for pre-existing entries).
   */
  async getStoredPDFBlob(blobKey: string): Promise<Uint8Array | string | undefined> {
    if (this.useMemory) {
      return this.memoryPDFBlobs.get(blobKey);
    }
    const raw = await this.idbGet<StoredPDFBlob | ArrayBuffer>(STORE_PDF_BLOBS, blobKey);
    if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
    return raw;
  }

  private async externalizeBoardRecord(
    data: SaveData | StoredBoardRecord
  ): Promise<StoredBoardRecord> {
    if (!data.pdfDocument) {
      const copy: StoredBoardRecord = { ...data };
      delete copy.pdfBlobKey;
      return copy;
    }
    const sanitizedPdf = { ...data.pdfDocument };
    delete sanitizedPdf.isUnimported;
    if (sanitizedPdf.pdfDataBase64) {
      const blobKey = await this.ensurePDFBlobStored(sanitizedPdf.pdfDataBase64);
      return {
        ...data,
        pdfDocument: {
          ...sanitizedPdf,
          pdfDataBase64: '',
        },
        pdfBlobKey: blobKey,
      };
    }
    const existingBlobKey = (data as StoredBoardRecord).pdfBlobKey;
    return {
      ...data,
      pdfDocument: sanitizedPdf,
      ...(existingBlobKey ? { pdfBlobKey: existingBlobKey } : {}),
    };
  }

  private async hydrateBoardRecord(
    raw: StoredBoardRecord,
    options: { legacyHandleBoardId?: string; fallbackBlobKey?: string } = {}
  ): Promise<{ data: SaveData; migratedFromLegacyHandle: boolean }> {
    const copy: StoredBoardRecord = this.useMemory ? structuredClone(raw) : { ...raw };
    if (copy.pdfDocument) {
      let pdfBase64 = copy.pdfDocument.pdfDataBase64;
      let migratedFromLegacyHandle = false;
      const blobKey = copy.pdfBlobKey ?? options.fallbackBlobKey;
      if (!pdfBase64 && blobKey) {
        const blob = this.useMemory
          ? this.memoryPDFBlobs.get(blobKey)
          : await this.idbGet<StoredPDFBlob | ArrayBuffer>(STORE_PDF_BLOBS, blobKey);
        if (blob !== undefined && blob !== null) {
          const decoded = storedPDFBlobToBase64(blob);
          if (decoded) {
            pdfBase64 = decoded;
            this.persistedPDFKeys.add(blobKey);
          }
        }
      }
      if (!pdfBase64 && options.legacyHandleBoardId) {
        const fromHandle = await this.readLegacyPDFBase64FromHandle(options.legacyHandleBoardId);
        if (fromHandle) {
          pdfBase64 = fromHandle;
          migratedFromLegacyHandle = true;
        }
      }
      const nextPdf = { ...copy.pdfDocument, pdfDataBase64: pdfBase64 };
      delete nextPdf.isUnimported;
      copy.pdfDocument = nextPdf;
      delete copy.pdfBlobKey;
      return { data: copy, migratedFromLegacyHandle };
    }
    delete copy.pdfBlobKey;
    return { data: copy, migratedFromLegacyHandle: false };
  }

  async loadBoard(id: string): Promise<SaveData | null> {
    const raw = this.useMemory
      ? this.memoryBoards.get(id)
      : await this.idbGet<StoredBoardRecord>(STORE_BOARDS, id);
    if (!raw) return null;

    const { data, migratedFromLegacyHandle } = await this.hydrateBoardRecord(raw, {
      legacyHandleBoardId: id,
    });
    if (migratedFromLegacyHandle) {
      // Persist recovered legacy PDF directly into IndexedDB as a normal local Tissue
      await this.saveBoard(id, data);
      await this.deletePDFHandle(id);
    }
    return data;
  }

  async saveBoard(id: string, data: SaveData): Promise<void> {
    if (this.useMemory) {
      const record = await this.externalizeBoardRecord(data);
      this.memoryBoards.set(id, structuredClone(record));
      return;
    }

    if (data.pdfDocument?.pdfDataBase64) {
      const sanitizedPdf = { ...data.pdfDocument };
      delete sanitizedPdf.isUnimported;
      const blobKey = computePDFBlobKey(sanitizedPdf.pdfDataBase64);
      const binaryBytes = base64ToBytes(sanitizedPdf.pdfDataBase64);
      const record: StoredBoardRecord = {
        ...data,
        pdfDocument: {
          ...sanitizedPdf,
          pdfDataBase64: '',
        },
        pdfBlobKey: blobKey,
      };
      const db = await this.openDB();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_PDF_BLOBS, STORE_BOARDS], 'readwrite');
        const pdfStore = tx.objectStore(STORE_PDF_BLOBS);
        const keyReq = pdfStore.getKey(blobKey);
        keyReq.onsuccess = () => {
          if (keyReq.result === undefined) {
            pdfStore.put(binaryBytes, blobKey);
          }
          tx.objectStore(STORE_BOARDS).put(record, id);
        };
        keyReq.onerror = () => {
          // Fall back to writing both unconditionally within the same transaction
          pdfStore.put(binaryBytes, blobKey);
          tx.objectStore(STORE_BOARDS).put(record, id);
        };
        tx.oncomplete = () => {
          this.persistedPDFKeys.add(blobKey);
          resolve();
        };
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB saveBoard failed'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB saveBoard aborted'));
      });
      return;
    }

    const record = await this.externalizeBoardRecord(data);
    await this.idbPut(STORE_BOARDS, id, record);
  }

  private async deleteBoardDataInternal(id: string): Promise<void> {
    if (this.useMemory) {
      this.memoryBoards.delete(id);
      return;
    }
    await this.idbDelete(STORE_BOARDS, id);
    await this.deletePDFHandle(id);
  }

  async deleteBoardData(id: string): Promise<void> {
    await this.deleteBoardDataInternal(id);
    await this.gcUnreferencedPDFBlobs();
  }

  async listPDFBlobKeys(): Promise<string[]> {
    if (this.useMemory) {
      return Array.from(this.memoryPDFBlobs.keys());
    }
    return this.idbGetAllKeys(STORE_PDF_BLOBS);
  }

  /**
   * Garbage-collects any PDF blobs in `STORE_PDF_BLOBS` that are no longer referenced
   * by any active board in `STORE_BOARDS` or any retained entry in `STORE_META['trash']`.
   */
  async gcUnreferencedPDFBlobs(): Promise<number> {
    const referenced = new Set<string>();

    const allBoards: StoredBoardRecord[] = this.useMemory
      ? Array.from(this.memoryBoards.values())
      : await this.idbGetAll<StoredBoardRecord>(STORE_BOARDS);
    for (const board of allBoards) {
      if (board?.pdfBlobKey) {
        referenced.add(board.pdfBlobKey);
      }
    }

    const rawTrash = this.useMemory
      ? (this.memoryMeta.get('trash') as StoredTrashEntry[] | undefined)
      : await this.idbGet<StoredTrashEntry[]>(STORE_META, 'trash');
    for (const entry of rawTrash ?? []) {
      const key = entry?.pdfBlobKey ?? entry?.data?.pdfBlobKey;
      if (key) {
        referenced.add(key);
      }
    }

    const allBlobKeys = await this.listPDFBlobKeys();
    const unreferenced = allBlobKeys.filter((key) => !referenced.has(key));
    if (unreferenced.length === 0) return 0;

    if (this.useMemory) {
      for (const key of unreferenced) {
        this.memoryPDFBlobs.delete(key);
        this.persistedPDFKeys.delete(key);
      }
    } else {
      await this.idbDeleteMany(STORE_PDF_BLOBS, unreferenced);
      for (const key of unreferenced) {
        this.persistedPDFKeys.delete(key);
      }
    }
    return unreferenced.length;
  }

  // MARK: - Thumbnails

  private thumbKey(boardId: string, isDark: boolean): string {
    return `${boardId}_${isDark ? 'dark' : 'light'}_v2`;
  }

  async loadThumbnail(boardId: string, isDark: boolean): Promise<string | null> {
    const key = this.thumbKey(boardId, isDark);
    if (this.useMemory) return this.memoryThumbs.get(key) ?? null;
    return (await this.idbGet<string>(STORE_THUMBS, key)) ?? null;
  }

  async saveThumbnail(boardId: string, isDark: boolean, dataUrl: string): Promise<void> {
    const key = this.thumbKey(boardId, isDark);
    if (this.useMemory) {
      this.memoryThumbs.set(key, dataUrl);
      return;
    }
    await this.idbPut(STORE_THUMBS, key, dataUrl);
  }

  async invalidateThumbnails(boardId: string): Promise<void> {
    for (const isDark of [false, true]) {
      const key = this.thumbKey(boardId, isDark);
      if (this.useMemory) this.memoryThumbs.delete(key);
      else await this.idbDelete(STORE_THUMBS, key);
    }
  }

  // MARK: - 30-Day Trash

  async loadTrash(now = Date.now()): Promise<TrashEntry[]> {
    const raw = this.useMemory
      ? (this.memoryMeta.get('trash') as StoredTrashEntry[] | undefined)
      : await this.idbGet<StoredTrashEntry[]>(STORE_META, 'trash');
    const entries = raw ?? [];
    const cutoff = now - RETENTION_MS;
    const valid = entries.filter((e) => e.deletedAt > cutoff).sort((a, b) => b.deletedAt - a.deletedAt);
    if (valid.length !== entries.length) {
      await this.saveTrash(valid);
      await this.gcUnreferencedPDFBlobs();
    }
    return valid;
  }

  private async saveTrash(entries: StoredTrashEntry[]): Promise<void> {
    if (this.useMemory) {
      this.memoryMeta.set('trash', structuredClone(entries));
      return;
    }
    await this.idbPut(STORE_META, 'trash', entries);
  }

  async trashBoard(id: string, name: string, now = Date.now()): Promise<TrashEntry[]> {
    const rawRecord = this.useMemory
      ? this.memoryBoards.get(id)
      : await this.idbGet<StoredBoardRecord>(STORE_BOARDS, id);

    let externalizedData: StoredBoardRecord;
    if (!rawRecord) {
      externalizedData = { strokes: [], placedImages: [], fills: [], scenes: [] };
    } else if (
      rawRecord.pdfDocument &&
      !rawRecord.pdfDocument.pdfDataBase64 &&
      !rawRecord.pdfBlobKey
    ) {
      // Legacy board backed by a FileSystemHandle: hydrate first so we don't lose PDF bytes before deleting the handle
      const hydrated = (await this.loadBoard(id)) ?? {
        strokes: [],
        placedImages: [],
        fills: [],
        scenes: [],
      };
      externalizedData = await this.externalizeBoardRecord(hydrated);
    } else {
      // Keep PDF externalized in STORE_PDF_BLOBS (avoid inlining multi-MB Base64 into STORE_META['trash'])
      externalizedData = await this.externalizeBoardRecord(rawRecord);
    }

    const entries = (await this.loadTrash(now)) as StoredTrashEntry[];
    const newEntry: StoredTrashEntry = {
      id,
      name,
      deletedAt: now,
      data: externalizedData,
      ...(externalizedData.pdfBlobKey ? { pdfBlobKey: externalizedData.pdfBlobKey } : {}),
    };
    const updated: StoredTrashEntry[] = [newEntry, ...entries];
    await this.saveTrash(updated);
    await this.deleteBoardDataInternal(id);
    await this.invalidateThumbnails(id);
    return updated;
  }

  async restoreBoard(
    trashId: string,
    newBoardId: string
  ): Promise<{ name: string; data: SaveData; remaining: TrashEntry[] } | null> {
    const entries = (await this.loadTrash()) as StoredTrashEntry[];
    const target = entries.find((e) => e.id === trashId);
    if (!target) return null;

    const rawData: StoredBoardRecord = target.data ?? {
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
    };
    // Hydrates both externalized pdfBlobKey entries and legacy inline entry.data.pdfDocument.pdfDataBase64
    const { data } = await this.hydrateBoardRecord(rawData, {
      fallbackBlobKey: target.pdfBlobKey,
    });
    await this.saveBoard(newBoardId, data);
    const remaining = entries.filter((e) => e.id !== trashId);
    await this.saveTrash(remaining);
    return { name: target.name, data, remaining };
  }

  async permanentlyDeleteTrash(id: string): Promise<TrashEntry[]> {
    const entries = (await this.loadTrash()) as StoredTrashEntry[];
    const remaining = entries.filter((e) => e.id !== id);
    await this.saveTrash(remaining);
    await this.gcUnreferencedPDFBlobs();
    return remaining;
  }

  async loadTrashEntry(trashId: string): Promise<TrashEntry | null> {
    const entries = await this.loadTrash();
    return entries.find((e) => e.id === trashId) ?? null;
  }

  async emptyTrash(): Promise<TrashEntry[]> {
    await this.saveTrash([]);
    await this.gcUnreferencedPDFBlobs();
    return [];
  }
}

export const boardStore = new BoardStore();

export async function findExistingPDFBoardByHash(
  hash: string,
  byteLength?: number
): Promise<BoardMeta | null> {
  return boardStore.findExistingPDFBoardByHash(hash, byteLength);
}
