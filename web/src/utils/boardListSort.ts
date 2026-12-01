import type { BoardMeta } from '../types/model';

export type BoardSortColumn = 'name' | 'modified' | 'created' | 'kind' | 'folder';
export type BoardSortDirection = 'asc' | 'desc';

export function isValidBoardSortColumn(value: string | null | undefined): value is BoardSortColumn {
  return (
    value === 'name' ||
    value === 'modified' ||
    value === 'created' ||
    value === 'kind' ||
    value === 'folder'
  );
}

export function defaultSortDirection(column: BoardSortColumn): BoardSortDirection {
  return column === 'modified' || column === 'created' ? 'desc' : 'asc';
}

export function boardKindLabel(board: BoardMeta): string {
  if (board.isPDF) {
    if (board.pdfPageCount && board.pdfPageCount > 0) {
      return `PDF · ${board.pdfPageCount}p`;
    }
    return 'PDF';
  }
  return 'Tissue';
}

function boardRecency(b: BoardMeta): number {
  return Math.max(b.modified, b.lastOpened ?? 0);
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export function sortBoardsForLibrary(
  boards: BoardMeta[],
  folderNameByBoardId: ReadonlyMap<string, string>,
  column: BoardSortColumn,
  direction: BoardSortDirection,
  useRecencyForModified = false
): BoardMeta[] {
  const dir = direction === 'asc' ? 1 : -1;
  return [...boards].sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;

    let cmp = 0;
    switch (column) {
      case 'name':
        cmp = naturalCompare(a.name, b.name);
        break;
      case 'created':
        cmp = a.created - b.created;
        break;
      case 'modified': {
        const av = useRecencyForModified ? boardRecency(a) : a.modified;
        const bv = useRecencyForModified ? boardRecency(b) : b.modified;
        cmp = av - bv;
        break;
      }
      case 'kind': {
        const aIsPdf = a.isPDF ? 1 : 0;
        const bIsPdf = b.isPDF ? 1 : 0;
        if (aIsPdf !== bIsPdf) {
          cmp = aIsPdf - bIsPdf;
        } else if (a.isPDF && b.isPDF) {
          cmp = (a.pdfPageCount ?? 0) - (b.pdfPageCount ?? 0);
        }
        break;
      }
      case 'folder': {
        const af = folderNameByBoardId.get(a.id) ?? '';
        const bf = folderNameByBoardId.get(b.id) ?? '';
        if (af && !bf) {
          cmp = -1;
        } else if (!af && bf) {
          cmp = 1;
        } else {
          cmp = naturalCompare(af, bf);
        }
        break;
      }
    }

    if (cmp !== 0) return cmp * dir;
    return naturalCompare(a.name, b.name);
  });
}
