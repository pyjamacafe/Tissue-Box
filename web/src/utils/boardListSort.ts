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
  if (board.isMarkdown) {
    return 'Markdown';
  }
  return 'Tissue';
}

function boardRecency(b: BoardMeta): number {
  return Math.max(b.modified, b.lastOpened ?? 0);
}

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

function naturalCompare(a: string, b: string): number {
  return naturalCollator.compare(a, b);
}

export interface FolderBoardGroup {
  key: string;
  folderId: string | null;
  name: string;
  isUnfiled: boolean;
  boards: BoardMeta[];
}

export const UNFILED_GROUP_KEY = '__unfiled__';

function compareFolderNames(af: string, bf: string, dir: number): number {
  if (af && !bf) return -1;
  if (!af && bf) return 1;
  if (!af && !bf) return 0;
  return naturalCompare(af, bf) * dir;
}

function compareBoardsByColumn(
  a: BoardMeta,
  b: BoardMeta,
  column: BoardSortColumn,
  direction: BoardSortDirection,
  useRecencyForModified: boolean
): number {
  const dir = direction === 'asc' ? 1 : -1;
  let cmp = 0;
  switch (column) {
    case 'name':
    case 'folder':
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
      const kindRank = (m: BoardMeta): number => (m.isPDF ? 2 : m.isMarkdown ? 1 : 0);
      const aRank = kindRank(a);
      const bRank = kindRank(b);
      if (aRank !== bRank) {
        cmp = aRank - bRank;
      } else if (a.isPDF && b.isPDF) {
        cmp = (a.pdfPageCount ?? 0) - (b.pdfPageCount ?? 0);
      } else if (a.isMarkdown && b.isMarkdown) {
        cmp = (a.markdownWordCount ?? 0) - (b.markdownWordCount ?? 0);
      }
      break;
    }
  }
  if (cmp !== 0) return cmp * dir;
  return naturalCompare(a.name, b.name);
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

    if (column === 'name' || column === 'folder') {
      const af = folderNameByBoardId.get(a.id) ?? '';
      const bf = folderNameByBoardId.get(b.id) ?? '';
      const folderCmp = compareFolderNames(af, bf, dir);
      if (folderCmp !== 0) return folderCmp;
      return naturalCompare(a.name, b.name) * dir;
    }

    return compareBoardsByColumn(a, b, column, direction, useRecencyForModified);
  });
}

export function groupBoardsByFolderForListView(
  boards: BoardMeta[],
  folders: readonly { id: string; name: string; boardIds: string[] }[],
  column: BoardSortColumn,
  direction: BoardSortDirection,
  useRecencyForModified = false
): FolderBoardGroup[] {
  const folderByBoardId = new Map<string, { id: string; name: string }>();
  for (const folder of folders) {
    for (const bid of folder.boardIds) {
      if (!folderByBoardId.has(bid)) {
        folderByBoardId.set(bid, { id: folder.id, name: folder.name });
      }
    }
  }

  const groupMap = new Map<string, FolderBoardGroup>();
  for (const board of boards) {
    const f = folderByBoardId.get(board.id);
    const key = f ? f.id : UNFILED_GROUP_KEY;
    let group = groupMap.get(key);
    if (!group) {
      group = {
        key,
        folderId: f ? f.id : null,
        name: f ? f.name : 'Unfiled',
        isUnfiled: !f,
        boards: [],
      };
      groupMap.set(key, group);
    }
    group.boards.push(board);
  }

  const dir = direction === 'asc' ? 1 : -1;
  const groups = Array.from(groupMap.values());

  // Sort files within each folder group
  for (const g of groups) {
    g.boards.sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      return compareBoardsByColumn(a, b, column, direction, useRecencyForModified);
    });
  }

  // Sort folder groups themselves
  groups.sort((a, b) => {
    if (column === 'name' || column === 'folder') {
      const folderCmp = compareFolderNames(
        a.isUnfiled ? '' : a.name,
        b.isUnfiled ? '' : b.name,
        dir
      );
      if (folderCmp !== 0) return folderCmp;
      return 0;
    }
    // For date/kind sorts, order groups by their leading item's metric (unfiled breaks ties last)
    const aLead = a.boards[0];
    const bLead = b.boards[0];
    if (aLead && bLead) {
      const leadCmp = compareBoardsByColumn(aLead, bLead, column, direction, useRecencyForModified);
      if (leadCmp !== 0) return leadCmp;
    }
    return compareFolderNames(a.isUnfiled ? '' : a.name, b.isUnfiled ? '' : b.name, 1);
  });

  return groups;
}
