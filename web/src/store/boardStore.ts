import type { BoardFolder, BoardMeta, SaveData, TrashEntry } from '../types/model';
import { bytesToBase64 } from '../engine/wbCodec';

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
  private memoryPDFBlobs = new Map<string, string>();
  /** Session-only PDF bytes for unimported PDFs (never duplicated into IndexedDB pdfBlobs). */
  private sessionPDFBlobs = new Map<string, string>();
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
      tx.onerror = () => reject(tx.error);
    });
  }

  private async idbDelete(storeName: string, key: string): Promise<void> {
    const db = await this.openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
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

  // MARK: - Board Content (with split PDF blob storage + unimported file-handle references)

  async savePDFHandle(boardId: string, handle: unknown): Promise<void> {
    if (this.useMemory || !handle) return;
    try {
      await this.idbPut(STORE_PDF_HANDLES, boardId, handle);
    } catch {
      // ignore if browser refuses cloning handle
    }
  }

  async deletePDFHandle(boardId: string): Promise<void> {
    this.sessionPDFBlobs.delete(boardId);
    if (this.useMemory) return;
    try {
      await this.idbDelete(STORE_PDF_HANDLES, boardId);
    } catch {
      // ignore
    }
  }

  private async readPDFBase64FromHandle(boardId: string): Promise<string | null> {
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
      const b64 = bytesToBase64(bytes);
      this.sessionPDFBlobs.set(boardId, b64);
      return b64;
    } catch {
      return null;
    }
  }

  async loadBoard(id: string): Promise<SaveData | null> {
    const raw = this.useMemory
      ? this.memoryBoards.get(id)
      : await this.idbGet<StoredBoardRecord>(STORE_BOARDS, id);
    if (!raw) return null;

    const copy: StoredBoardRecord = this.useMemory ? structuredClone(raw) : { ...raw };
    if (copy.pdfDocument && !copy.pdfDocument.pdfDataBase64) {
      if (copy.pdfDocument.isUnimported) {
        const sessionHit = this.sessionPDFBlobs.get(id);
        if (sessionHit) {
          copy.pdfDocument = { ...copy.pdfDocument, pdfDataBase64: sessionHit };
        } else {
          const fromHandle = await this.readPDFBase64FromHandle(id);
          if (fromHandle) {
            copy.pdfDocument = { ...copy.pdfDocument, pdfDataBase64: fromHandle };
          }
        }
      } else if (copy.pdfBlobKey) {
        const blob = this.useMemory
          ? this.memoryPDFBlobs.get(copy.pdfBlobKey)
          : await this.idbGet<string>(STORE_PDF_BLOBS, copy.pdfBlobKey);
        if (blob) {
          copy.pdfDocument = { ...copy.pdfDocument, pdfDataBase64: blob };
          this.persistedPDFKeys.add(copy.pdfBlobKey);
        }
      }
    }
    delete copy.pdfBlobKey;
    return copy;
  }

  async saveBoard(id: string, data: SaveData): Promise<void> {
    let record: StoredBoardRecord = data;
    if (data.pdfDocument) {
      if (data.pdfDocument.isUnimported) {
        // Keep PDF bytes in session memory only; never clone into IndexedDB pdfBlobs until imported
        if (data.pdfDocument.pdfDataBase64) {
          this.sessionPDFBlobs.set(id, data.pdfDocument.pdfDataBase64);
        }
        record = {
          ...data,
          pdfDocument: {
            ...data.pdfDocument,
            pdfDataBase64: '',
          },
        };
      } else if (data.pdfDocument.pdfDataBase64) {
        const blobKey = computePDFBlobKey(data.pdfDocument.pdfDataBase64);
        if (!this.persistedPDFKeys.has(blobKey)) {
          if (this.useMemory) {
            this.memoryPDFBlobs.set(blobKey, data.pdfDocument.pdfDataBase64);
          } else {
            const existing = await this.idbGet<string>(STORE_PDF_BLOBS, blobKey);
            if (!existing) {
              await this.idbPut(STORE_PDF_BLOBS, blobKey, data.pdfDocument.pdfDataBase64);
            }
          }
          this.persistedPDFKeys.add(blobKey);
        }
        record = {
          ...data,
          pdfDocument: {
            ...data.pdfDocument,
            pdfDataBase64: '',
          },
          pdfBlobKey: blobKey,
        };
      }
    }

    if (this.useMemory) {
      this.memoryBoards.set(id, structuredClone(record));
      return;
    }
    await this.idbPut(STORE_BOARDS, id, record);
  }

  async deleteBoardData(id: string): Promise<void> {
    this.sessionPDFBlobs.delete(id);
    if (this.useMemory) {
      this.memoryBoards.delete(id);
      return;
    }
    await this.idbDelete(STORE_BOARDS, id);
    await this.deletePDFHandle(id);
  }

  // MARK: - Thumbnails

  private thumbKey(boardId: string, isDark: boolean): string {
    return `${boardId}_${isDark ? 'dark' : 'light'}`;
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
      ? (this.memoryMeta.get('trash') as TrashEntry[] | undefined)
      : await this.idbGet<TrashEntry[]>(STORE_META, 'trash');
    const entries = raw ?? [];
    const cutoff = now - RETENTION_MS;
    const valid = entries.filter((e) => e.deletedAt > cutoff).sort((a, b) => b.deletedAt - a.deletedAt);
    if (valid.length !== entries.length) {
      await this.saveTrash(valid);
    }
    return valid;
  }

  private async saveTrash(entries: TrashEntry[]): Promise<void> {
    if (this.useMemory) {
      this.memoryMeta.set('trash', structuredClone(entries));
      return;
    }
    await this.idbPut(STORE_META, 'trash', entries);
  }

  async trashBoard(id: string, name: string, now = Date.now()): Promise<TrashEntry[]> {
    const data = (await this.loadBoard(id)) ?? { strokes: [], placedImages: [], fills: [], scenes: [] };
    await this.deleteBoardData(id);
    await this.invalidateThumbnails(id);
    const entries = await this.loadTrash(now);
    const updated: TrashEntry[] = [{ id, name, deletedAt: now, data }, ...entries];
    await this.saveTrash(updated);
    return updated;
  }

  async restoreBoard(
    trashId: string,
    newBoardId: string
  ): Promise<{ name: string; data: SaveData; remaining: TrashEntry[] } | null> {
    const entries = await this.loadTrash();
    const target = entries.find((e) => e.id === trashId);
    if (!target) return null;
    const data: SaveData = target.data ?? { strokes: [], placedImages: [], fills: [], scenes: [] };
    await this.saveBoard(newBoardId, data);
    const remaining = entries.filter((e) => e.id !== trashId);
    await this.saveTrash(remaining);
    return { name: target.name, data, remaining };
  }

  async permanentlyDeleteTrash(id: string): Promise<TrashEntry[]> {
    const entries = await this.loadTrash();
    const remaining = entries.filter((e) => e.id !== id);
    await this.saveTrash(remaining);
    return remaining;
  }

  async emptyTrash(): Promise<TrashEntry[]> {
    await this.saveTrash([]);
    return [];
  }
}

export const boardStore = new BoardStore();
