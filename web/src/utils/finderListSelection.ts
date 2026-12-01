export interface FinderListSelectionState {
  readonly selectedIds: ReadonlySet<string>;
  readonly anchorId: string | null;
  readonly cursorId: string | null;
}

export function emptyFinderSelection(): FinderListSelectionState {
  return {
    selectedIds: new Set<string>(),
    anchorId: null,
    cursorId: null,
  };
}

export function selectSingleFinderItem(id: string): FinderListSelectionState {
  return {
    selectedIds: new Set<string>([id]),
    anchorId: id,
    cursorId: id,
  };
}

export function selectAllFinderItems(orderedIds: readonly string[]): FinderListSelectionState {
  if (orderedIds.length === 0) return emptyFinderSelection();
  return {
    selectedIds: new Set<string>(orderedIds),
    anchorId: orderedIds[0],
    cursorId: orderedIds[orderedIds.length - 1],
  };
}

export function pruneFinderSelection(
  state: FinderListSelectionState,
  validIds: ReadonlySet<string>
): FinderListSelectionState {
  if (state.selectedIds.size === 0 && state.anchorId === null && state.cursorId === null) {
    return state;
  }
  let changed = false;
  const nextSelected = new Set<string>();
  for (const id of state.selectedIds) {
    if (validIds.has(id)) {
      nextSelected.add(id);
    } else {
      changed = true;
    }
  }
  const nextAnchor = state.anchorId && validIds.has(state.anchorId) ? state.anchorId : null;
  const nextCursor = state.cursorId && validIds.has(state.cursorId) ? state.cursorId : null;
  if (!changed && nextAnchor === state.anchorId && nextCursor === state.cursorId) {
    return state;
  }
  if (nextSelected.size === 0) {
    return emptyFinderSelection();
  }
  const fallback = nextSelected.values().next().value ?? null;
  return {
    selectedIds: nextSelected,
    anchorId: nextAnchor ?? fallback,
    cursorId: nextCursor ?? nextAnchor ?? fallback,
  };
}

export function clickFinderItem(
  state: FinderListSelectionState,
  id: string,
  orderedIds: readonly string[],
  options: { toggleModifier: boolean; rangeModifier: boolean }
): FinderListSelectionState {
  const { toggleModifier, rangeModifier } = options;

  if (rangeModifier && state.anchorId !== null) {
    const anchorIdx = orderedIds.indexOf(state.anchorId);
    const targetIdx = orderedIds.indexOf(id);
    if (anchorIdx !== -1 && targetIdx !== -1) {
      const low = Math.min(anchorIdx, targetIdx);
      const high = Math.max(anchorIdx, targetIdx);
      const rangeIds = orderedIds.slice(low, high + 1);
      const nextSelected = toggleModifier
        ? new Set<string>([...state.selectedIds, ...rangeIds])
        : new Set<string>(rangeIds);
      return {
        selectedIds: nextSelected,
        anchorId: state.anchorId,
        cursorId: id,
      };
    }
  }

  if (toggleModifier) {
    const nextSelected = new Set<string>(state.selectedIds);
    if (nextSelected.has(id)) {
      nextSelected.delete(id);
      if (nextSelected.size === 0) {
        return emptyFinderSelection();
      }
      const fallback = nextSelected.values().next().value ?? null;
      return {
        selectedIds: nextSelected,
        anchorId: state.anchorId === id ? fallback : state.anchorId ?? fallback,
        cursorId: state.cursorId === id ? fallback : state.cursorId ?? fallback,
      };
    } else {
      nextSelected.add(id);
      return {
        selectedIds: nextSelected,
        anchorId: id,
        cursorId: id,
      };
    }
  }

  return selectSingleFinderItem(id);
}

export function moveFinderSelection(
  state: FinderListSelectionState,
  direction: -1 | 1,
  extend: boolean,
  orderedIds: readonly string[]
): FinderListSelectionState {
  if (orderedIds.length === 0) return emptyFinderSelection();

  const currentId = state.cursorId ?? state.anchorId;
  let nextIdx: number;
  if (currentId !== null) {
    const curIdx = orderedIds.indexOf(currentId);
    if (curIdx !== -1) {
      nextIdx = Math.max(0, Math.min(orderedIds.length - 1, curIdx + direction));
    } else {
      nextIdx = direction > 0 ? 0 : orderedIds.length - 1;
    }
  } else {
    nextIdx = direction > 0 ? 0 : orderedIds.length - 1;
  }

  const nextId = orderedIds[nextIdx];
  if (extend) {
    const anchor =
      state.anchorId && orderedIds.includes(state.anchorId) ? state.anchorId : nextId;
    const anchorIdx = orderedIds.indexOf(anchor);
    const low = Math.min(anchorIdx, nextIdx);
    const high = Math.max(anchorIdx, nextIdx);
    return {
      selectedIds: new Set<string>(orderedIds.slice(low, high + 1)),
      anchorId: anchor,
      cursorId: nextId,
    };
  }

  return selectSingleFinderItem(nextId);
}

export function orderedSelectedFinderIds(
  state: FinderListSelectionState,
  orderedIds: readonly string[]
): string[] {
  if (state.selectedIds.size === 0) return [];
  return orderedIds.filter((id) => state.selectedIds.has(id));
}
