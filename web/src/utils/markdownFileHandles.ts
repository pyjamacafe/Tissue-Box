/**
 * Session-scoped registry of browser File System Access API handles (`FileSystemFileHandle`)
 * for Markdown files opened via `window.showOpenFilePicker`, enabling live disk reload
 * and Ctrl/⌘S save-back on Chromium Web PWA builds without storing non-serializable handles in state.
 */

export interface WebFileSystemFileHandle {
  name: string;
  getFile: () => Promise<File>;
  queryPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<string>;
  requestPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<string>;
  createWritable?: () => Promise<{
    write: (data: string | Blob | Uint8Array) => Promise<void>;
    close: () => Promise<void>;
  }>;
}

const handlesByBoardId = new Map<string, WebFileSystemFileHandle>();

export function registerMarkdownWebHandle(boardId: string, handle: WebFileSystemFileHandle): void {
  handlesByBoardId.set(boardId, handle);
}

export function getMarkdownWebHandle(boardId: string): WebFileSystemFileHandle | null {
  return handlesByBoardId.get(boardId) ?? null;
}

export function unregisterMarkdownWebHandle(boardId: string): void {
  handlesByBoardId.delete(boardId);
}
