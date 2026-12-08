import { getDesktopBridge } from './desktopBridge';
import type { WebFileSystemFileHandle } from './markdownFileHandles';

export type DroppedFileKind = 'wb' | 'pdf' | 'markdown' | 'image' | 'unsupported';

export interface ExtractedDroppedFile {
  file: File;
  kind: DroppedFileKind;
  linkedFilePath?: string;
  webHandlePromise?: Promise<WebFileSystemFileHandle | undefined>;
}

export interface ExtractedDropBatch {
  entries: ExtractedDroppedFile[];
  skippedDirectories: number;
}

const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.svg',
  '.avif',
  '.ico',
  '.tif',
  '.tiff',
  '.heic',
  '.heif',
]);

function getLowercaseExtension(name: string): string {
  const trimmed = name.trim().toLowerCase();
  const dotIdx = trimmed.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) return '';
  return trimmed.slice(dotIdx);
}

export function classifyDroppedFile(file: { name: string; type?: string }): DroppedFileKind {
  const ext = getLowercaseExtension(file.name || '');
  const mime = (file.type || '').trim().toLowerCase();

  if (ext === '.wb') return 'wb';
  if (ext === '.pdf' || mime === 'application/pdf') return 'pdf';
  if (ext === '.md' || ext === '.markdown' || mime === 'text/markdown') return 'markdown';
  if (mime.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) return 'image';
  return 'unsupported';
}

const handledDropEvents = new WeakSet<Event>();

export function markDropEventHandled(event: Event): void {
  handledDropEvents.add(event);
}

export function isDropEventHandled(event: Event): boolean {
  return handledDropEvents.has(event);
}

export function isExternalFileDrag(
  dt: (Pick<DataTransfer, 'types'> & { files?: ArrayLike<File> | null }) | null | undefined
): boolean {
  if (!dt) return false;
  const types = dt.types ? Array.from(dt.types) : [];
  if (types.includes('text/tissuebox-board-id')) return false;
  if (types.includes('Files')) return true;
  return Boolean(dt.files && dt.files.length > 0);
}

function defaultResolveDesktopPath(file: File): string | undefined {
  const bridge = getDesktopBridge();
  if (!bridge?.getPathForFile) return undefined;
  try {
    const resolved = bridge.getPathForFile(file);
    return typeof resolved === 'string' && resolved.trim().length > 0 ? resolved : undefined;
  } catch {
    return undefined;
  }
}

interface ExtendedDataTransferItem extends DataTransferItem {
  getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
}

/**
 * Synchronously snapshots files, skips dropped directories, initiates optional
 * Chromium File System Access handle lookup for `.md` files (before `await`
 * invalidates `DataTransferItemList`), and resolves Electron local disk paths.
 */
export function extractDroppedEntries(
  dt: DataTransfer | null | undefined,
  resolveDesktopPath: (file: File) => string | undefined = defaultResolveDesktopPath
): ExtractedDropBatch {
  if (!dt) return { entries: [], skippedDirectories: 0 };

  const entries: ExtractedDroppedFile[] = [];
  let skippedDirectories = 0;

  const items = dt.items ? Array.from(dt.items) : [];
  const fileItems = items.filter((item) => item.kind === 'file');

  if (fileItems.length > 0) {
    for (const rawItem of fileItems) {
      const item = rawItem as ExtendedDataTransferItem;
      try {
        const fsEntry = item.webkitGetAsEntry?.();
        if (fsEntry?.isDirectory) {
          skippedDirectories += 1;
          continue;
        }
      } catch {
        // Ignore browser-specific webkitGetAsEntry errors
      }

      const file = item.getAsFile();
      if (!file) continue;

      const kind = classifyDroppedFile(file);
      const linkedFilePath = kind === 'markdown' ? resolveDesktopPath(file) : undefined;
      let webHandlePromise: Promise<WebFileSystemFileHandle | undefined> | undefined;

      if (kind === 'markdown' && !linkedFilePath && typeof item.getAsFileSystemHandle === 'function') {
        try {
          webHandlePromise = item
            .getAsFileSystemHandle()
            .then((handle) =>
              handle && handle.kind === 'file'
                ? (handle as unknown as WebFileSystemFileHandle)
                : undefined
            )
            .catch(() => undefined);
        } catch {
          webHandlePromise = undefined;
        }
      }

      entries.push({ file, kind, linkedFilePath, webHandlePromise });
    }
    return { entries, skippedDirectories };
  }

  // Fallback for environments/synthetic events that populate `files` without `items`
  const files = dt.files ? Array.from(dt.files) : [];
  for (const file of files) {
    const kind = classifyDroppedFile(file);
    const linkedFilePath = kind === 'markdown' ? resolveDesktopPath(file) : undefined;
    entries.push({ file, kind, linkedFilePath });
  }
  return { entries, skippedDirectories };
}
