export type ResizableFinderColumn = 'name' | 'modified' | 'created' | 'kind' | 'folder';

export type FinderColumnWidths = Record<ResizableFinderColumn, number>;

export const FINDER_COLUMN_WIDTHS_STORAGE_KEY = 'tissuebox.finderListColumnWidths.v1';

export const FINDER_COLUMN_SPECS: Record<
  ResizableFinderColumn,
  { defaultWidth: number; minWidth: number; maxWidth: number }
> = {
  name: { defaultWidth: 220, minWidth: 110, maxWidth: 900 },
  modified: { defaultWidth: 140, minWidth: 88, maxWidth: 360 },
  created: { defaultWidth: 140, minWidth: 88, maxWidth: 360 },
  kind: { defaultWidth: 80, minWidth: 56, maxWidth: 240 },
  folder: { defaultWidth: 108, minWidth: 68, maxWidth: 340 },
};

export const DEFAULT_FINDER_COLUMN_WIDTHS: FinderColumnWidths = {
  name: FINDER_COLUMN_SPECS.name.defaultWidth,
  modified: FINDER_COLUMN_SPECS.modified.defaultWidth,
  created: FINDER_COLUMN_SPECS.created.defaultWidth,
  kind: FINDER_COLUMN_SPECS.kind.defaultWidth,
  folder: FINDER_COLUMN_SPECS.folder.defaultWidth,
};

export function clampFinderColumnWidth(col: ResizableFinderColumn, width: number): number {
  const { defaultWidth, minWidth, maxWidth } = FINDER_COLUMN_SPECS[col];
  if (!Number.isFinite(width)) return defaultWidth;
  return Math.round(Math.max(minWidth, Math.min(maxWidth, width)));
}

export function sanitizeFinderColumnWidths(raw: unknown): FinderColumnWidths {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    name: clampFinderColumnWidth('name', Number(obj.name)),
    modified: clampFinderColumnWidth('modified', Number(obj.modified)),
    created: clampFinderColumnWidth('created', Number(obj.created)),
    kind: clampFinderColumnWidth('kind', Number(obj.kind)),
    folder: clampFinderColumnWidth('folder', Number(obj.folder)),
  };
}

export function loadFinderColumnWidths(storage?: Pick<Storage, 'getItem'> | null): FinderColumnWidths {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return { ...DEFAULT_FINDER_COLUMN_WIDTHS };
    const raw = store.getItem(FINDER_COLUMN_WIDTHS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_FINDER_COLUMN_WIDTHS };
    return sanitizeFinderColumnWidths(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_FINDER_COLUMN_WIDTHS };
  }
}

export function saveFinderColumnWidths(
  widths: FinderColumnWidths,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return;
    store.setItem(FINDER_COLUMN_WIDTHS_STORAGE_KEY, JSON.stringify(sanitizeFinderColumnWidths(widths)));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}
