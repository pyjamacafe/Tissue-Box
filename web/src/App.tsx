import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CanvasStage } from './components/CanvasStage';
import { Icon, type IconName } from './components/Icons';
import { AboutModal, ConfirmModal, HelpModal, PromptModal } from './components/Modals';
import { FastTooltipLayer } from './components/FastTooltipLayer';
import {
  PDFReturnPill,
  PDFSidebar,
  usePDFOutline,
} from './components/PDFNavigation';
import type { PDFInspectorTab } from './components/PDFInspectorModal';
import { RadialPalette } from './components/RadialPalette';
import { ScenesPopover } from './components/ScenesPopover';
import { QuickSelectionMenu, SelectionPill } from './components/SelectionPill';
import type { SettingsTabId } from './components/SettingsModal';
import { Toolbar, type ActivePDFSubBar } from './components/Toolbar';
import { ToolSettingsPill } from './components/ToolSettingsPill';
import { WelcomeScreen } from './components/WelcomeScreen';
import {
  TabbedCollapsedSidebarToggle,
  TabbedEmptyDetail,
  TabbedSidebar,
  TabbedSidebarResizeHandle,
  TabbedTrashDetail,
} from './components/TabbedSidebar';
import {
  registerMarkdownWebHandle,
  unregisterMarkdownWebHandle,
  type WebFileSystemFileHandle,
} from './utils/markdownFileHandles';
import {
  extractDroppedEntries,
  isDropEventHandled,
  isExternalFileDrag,
  markDropEventHandled,
  type ExtractedDropBatch,
} from './utils/fileDrop';
import {
  flushPendingFileLocations,
  loadFileLastLocation,
  removeFileLastLocation,
  saveFileLastLocation,
} from './utils/fileLastLocation';
import type { PDFDocumentInfo } from './engine/pdfFormsAndSecurity';
import type {
  PDFDigitalSignRequest,
  PDFSignatureVerificationReport,
} from './engine/pdfDigitalSignature';
import type { PDFEditableState } from './engine/pdfPageEditor';
import { acquireSharedPDFTextIndex, releaseSharedPDFTextIndex } from './engine/pdfTextEngine';
import { isLineLikeShape } from './engine/geometry';
import { PDF_DEFAULT_PAGE_GAP } from './engine/pdfLayout';
import { extractPDFPageSizes, setPDFSessionPassword } from './engine/pdfRenderer';
import {
  renderBoardThumbnailDataUrl,
  renderJPEGBlob,
  renderPDFPageImageBlob,
  renderPNGBlob,
} from './engine/renderer';
import { createStarterTissueSaveData } from './engine/starterTissue';
import { base64ToBytes, bytesToBase64, decodeWBFile, encodeWBBinary } from './engine/wbCodec';
import { boardStore, computePDFContentHash } from './store/boardStore';
import {
  drawingStore,
  shallowEqual,
  TISSUE_BOX_CLIPBOARD_PREFIX,
  useDrawingSelector,
} from './store/drawingStore';

// Lazy-loaded heavy workspaces & modals (kept off startup bundle, Workbox-cached for offline PWA)
const MarkdownWorkspace = React.lazy(() =>
  import('./components/MarkdownWorkspace').then((m) => ({ default: m.MarkdownWorkspace }))
);
const PDFSearchBar = React.lazy(() =>
  import('./components/PDFSearchBar').then((m) => ({ default: m.PDFSearchBar }))
);
const SignatureModal = React.lazy(() =>
  import('./components/SignatureModal').then((m) => ({ default: m.SignatureModal }))
);
const PDFContactSheet = React.lazy(() =>
  import('./components/PDFContactSheet').then((m) => ({ default: m.PDFContactSheet }))
);
const PDFSlideshow = React.lazy(() =>
  import('./components/PDFSlideshow').then((m) => ({ default: m.PDFSlideshow }))
);
const PDFPageOrganizer = React.lazy(() =>
  import('./components/PDFPageOrganizer').then((m) => ({ default: m.PDFPageOrganizer }))
);
const PDFInspectorModal = React.lazy(() =>
  import('./components/PDFInspectorModal').then((m) => ({ default: m.PDFInspectorModal }))
);
const PDFDigitalSignatureBanner = React.lazy(() =>
  import('./components/PDFDigitalSignatureUI').then((m) => ({
    default: m.PDFDigitalSignatureBanner,
  }))
);
const PDFDigitalSignModal = React.lazy(() =>
  import('./components/PDFDigitalSignatureUI').then((m) => ({ default: m.PDFDigitalSignModal }))
);
const PDFPasswordUnlockModal = React.lazy(() =>
  import('./components/PDFPasswordModals').then((m) => ({ default: m.PDFPasswordUnlockModal }))
);
const PDFProtectExportModal = React.lazy(() =>
  import('./components/PDFPasswordModals').then((m) => ({ default: m.PDFProtectExportModal }))
);
const PDFExportOptionsModal = React.lazy(() =>
  import('./components/PDFExportOptionsModal').then((m) => ({ default: m.PDFExportOptionsModal }))
);
const SettingsModal = React.lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const WalkthroughOverlay = React.lazy(() =>
  import('./components/WalkthroughOverlay').then((m) => ({ default: m.WalkthroughOverlay }))
);
import {
  buildBoardUrl,
  isDedicatedWindowFromLocation,
  isExternalLaunchFromLocation,
  parseBoardIdFromLocation,
  syncBrowserBoardUrl,
} from './utils/boardUrl';
import {
  buildTabbedRecentBoards,
  clampTabbedSidebarWidth,
  loadLastTabbedBoardId,
  loadLibraryViewMode,
  loadTabbedSidebarVisible,
  loadTabbedSidebarWidth,
  nextBoardIdAfterTrashing,
  saveLastTabbedBoardId,
  saveLibraryViewMode,
  saveTabbedSidebarVisible,
  saveTabbedSidebarWidth,
  type LibraryViewMode,
} from './utils/tabbedSidebar';
import { getDesktopBridge, type DesktopOpenFilePayload, type DesktopUpdateStatus } from './utils/desktopBridge';
import { diagnosticsLogger } from './utils/diagnosticsLogger';
import {
  colorToCss,
  generateId,
  isSelectionTool,
  type BoardFolder,
  type BoardMeta,
  type MarkdownDocument,
  type PDFCanvasDocument,
  type PDFExportFilter,
  type PDFNormalizedRect,
  type PDFSecurityOptions,
  type SaveData,
  type SavedSignature,
  type Tool,
  type TrashEntry,
} from './types/model';

import { downloadBlob as downloadBlobLocal } from './utils/downloadBlob';

/**
 * Lightweight word counter matching `computeMarkdownStats(source).words` without pulling
 * `markdownDocument.ts` (`katex` + `mermaidRenderer`) into the eager startup bundle.
 */
function computeMarkdownWordCount(source: string): number {
  const normalized = source.replace(/\r\n?/g, '\n');
  let lines = normalized.split('\n');
  if (lines[0]?.trim() === '---') {
    for (let i = 1; i < lines.length; i++) {
      const t = lines[i].trim();
      if (t === '---' || t === '...') {
        lines = lines.slice(i + 1);
        break;
      }
    }
  }

  let inFence: string | null = null;
  const wordParts: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (inFence) {
      if (trimmed.startsWith(inFence) && trimmed.replace(new RegExp(`^${inFence[0]}+`), '').trim() === '') {
        inFence = null;
      }
      continue;
    }
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      inFence = fenceMatch[1];
      continue;
    }
    wordParts.push(line);
  }

  const plainForWords = wordParts
    .join(' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~#>|[\](){}]/g, ' ')
    .trim();
  return plainForWords ? plainForWords.split(/\s+/).filter(Boolean).length : 0;
}

const PDF_BYTERANGE_BYTES = new Uint8Array([0x2f, 0x42, 0x79, 0x74, 0x65, 0x52, 0x61, 0x6e, 0x67, 0x65]);
const PDF_SIG_BYTES = new Uint8Array([0x2f, 0x53, 0x69, 0x67]);

function containsAsciiMarker(haystack: Uint8Array, needle: Uint8Array): boolean {
  const nLen = needle.length;
  const limit = haystack.length - nLen;
  if (limit < 0) return false;
  const first = needle[0];
  outer: for (let i = 0; i <= limit; i++) {
    if (haystack[i] !== first) continue;
    for (let j = 1; j < nLen; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

function fastHasPDFSignatureBytes(bytes: Uint8Array): boolean {
  return containsAsciiMarker(bytes, PDF_BYTERANGE_BYTES) || containsAsciiMarker(bytes, PDF_SIG_BYTES);
}

/**
 * Isolated transient Zoom Indicator Pill so high-frequency pinch/wheel zoom updates
 * never re-render `App` or `TabbedSidebar`.
 */
const ZoomIndicatorPill: React.FC<{ showWelcome: boolean }> = React.memo(({ showWelcome }) => {
  const zoom = useDrawingSelector(
    (s) => ({
      zoomDisplayScale: s.zoomDisplayScale,
      zoomHUDTriggerCount: s.zoomHUDTriggerCount,
      isToolbarVisible: s.isToolbarVisible,
      isToolbarTucked: s.isToolbarTucked,
      hasPDF: s.pdfDocument !== null,
      isPDFZoomLocked: s.isPDFZoomLocked,
      toolbarDockEdge: s.appSettings.toolbarDockEdge,
      showZoomIndicator: s.appSettings.showZoomIndicator !== false,
    }),
    shallowEqual
  );
  const [visible, setVisible] = useState(false);
  const hideTimerRef = useRef<number | null>(null);
  const prevZoomRef = useRef<{ scale: number; trigger: number }>({
    scale: zoom.zoomDisplayScale,
    trigger: zoom.zoomHUDTriggerCount,
  });

  useEffect(() => {
    const prev = prevZoomRef.current;
    const zoomChanged =
      prev.scale !== zoom.zoomDisplayScale || prev.trigger !== zoom.zoomHUDTriggerCount;
    prevZoomRef.current = {
      scale: zoom.zoomDisplayScale,
      trigger: zoom.zoomHUDTriggerCount,
    };
    if (!zoom.showZoomIndicator) {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      setVisible(false);
      return;
    }
    if (!zoomChanged || showWelcome) return;
    setVisible(true);
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => setVisible(false), 2200);
    return () => {
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    };
  }, [zoom.zoomDisplayScale, zoom.zoomHUDTriggerCount, zoom.showZoomIndicator, showWelcome]);

  if (!zoom.showZoomIndicator || !visible || (!zoom.isToolbarVisible && !zoom.isToolbarTucked)) return null;

  const isMac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
  const lockedTip = `Zoom Locked (${isMac ? '⌘' : 'Ctrl+'}L to unlock)`;
  const zoomLocked = Boolean(zoom.isPDFZoomLocked);

  return (
    <div
      className={`glass-capsule zoom-pill ${zoom.toolbarDockEdge === 'bottom' && !zoom.isToolbarTucked ? 'raised' : ''}`}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="zoom-label-btn"
        disabled={zoomLocked}
        title={zoomLocked ? lockedTip : 'Reset Zoom to 100%'}
        onClick={() => drawingStore.requestResetZoom()}
      >
        {Math.round(zoom.zoomDisplayScale * 100)}%
      </button>
      <button
        type="button"
        className={`zoom-icon-btn ${zoomLocked ? 'active' : ''}`}
        title={zoomLocked ? `Unlock Zoom (${isMac ? '⌘' : 'Ctrl+'}L)` : `Lock Zoom (${isMac ? '⌘' : 'Ctrl+'}L)`}
        aria-label={zoomLocked ? 'Unlock Zoom' : 'Lock Zoom'}
        aria-pressed={zoomLocked}
        onClick={() => drawingStore.toggleZoomLock()}
      >
        <Icon name={zoomLocked ? 'lock' : 'lockOpen'} size={13} />
      </button>
      <div className="pill-divider short" />
      <button
        type="button"
        className="zoom-icon-btn"
        disabled={zoomLocked}
        title={zoomLocked ? lockedTip : zoom.hasPDF ? 'Fit Page' : 'Fit All Content'}
        onClick={() => drawingStore.requestFitToContent()}
      >
        <Icon name="fit" size={13} />
      </button>
    </div>
  );
});
ZoomIndicatorPill.displayName = 'ZoomIndicatorPill';

function applyInitialBoardViewportLocation(boardId: string, data: SaveData): void {
  const saved = loadFileLastLocation(boardId);
  if (data.pdfDocument) {
    if (saved?.kind === 'pdf') {
      drawingStore.requestRestorePDFLocation(saved);
    } else {
      drawingStore.requestFitPDFPage();
    }
    return;
  }
  if (data.markdownDocument) {
    // MarkdownWorkspace restores preview & editor scroll from fileLastLocation directly
    return;
  }
  if (saved?.kind === 'canvas') {
    drawingStore.requestRestoreCanvasLocation(saved);
  } else if (data.scenes && data.scenes.length > 0) {
    drawingStore.navigateToScene(data.scenes[0].id);
  } else {
    drawingStore.requestRecenter();
  }
}

interface PendingExternalFile {
  kind: 'wb' | 'pdf' | 'markdown';
  displayName: string;
  locationKey: string;
  sourceHash: string;
  linkedFilePath?: string;
  webHandle?: WebFileSystemFileHandle;
}

export const App: React.FC = () => {
  // Narrow selector boundary: excludes high-frequency live drawing/pan/zoom/marquee state
  // so active strokes and zoom gestures never cascade re-renders through App or TabbedSidebar.
  const state = useDrawingSelector(
    (s) => ({
      pdfDocument: s.pdfDocument,
      markdownDocument: s.markdownDocument,
      appSettings: s.appSettings,
      currentTool: s.currentTool,
      eraserSettings: s.eraserSettings,
      isEditingText: s.isEditingText,
      editingShapeLabelId: s.editingShapeLabelId,
      isToolbarVisible: s.isToolbarVisible,
      isToolbarTucked: s.isToolbarTucked,
      pinnedToolbarItems: s.pinnedToolbarItems,
      lastErrorMessage: s.lastErrorMessage,
      showQuickMenu: s.showQuickMenu,
      showWelcomeWalkthrough: s.showWelcomeWalkthrough,
      welcomeWalkthroughStep: s.welcomeWalkthroughStep,
      showCanvasWalkthrough: s.showCanvasWalkthrough,
      canvasWalkthroughStep: s.canvasWalkthroughStep,
      currentPDFPageIndex: s.currentPDFPageIndex,
      isPDFAnnotationMode: s.isPDFAnnotationMode,
      isPDFZoomLocked: s.isPDFZoomLocked,
      activePDFOverlayTool: s.activePDFOverlayTool,
      activePDFStickyNoteId: s.activePDFStickyNoteId,
      showPDFJumpHistoryPill: s.showPDFJumpHistoryPill,
      pdfBackStackLength: s.pdfBackStack.length,
      pdfForwardStackLength: s.pdfForwardStack.length,
      pdfSearchMatchCount: s.pdfSearchMatches.length,
      pdfActiveSearchMatchIndex: s.pdfActiveSearchMatchIndex,
      selectedImageIds: s.selectedImageIds,
      hasOnlyImageSelection:
        s.selectedImageIds.length > 0 &&
        s.selectedStrokeIds.length === 0 &&
        s.selectedFillIds.length === 0 &&
        s.selectedShapeIds.length === 0 &&
        s.selectedTextIds.length === 0,
      hasAnySelection:
        s.selectedStrokeIds.length > 0 ||
        s.selectedImageIds.length > 0 ||
        s.selectedFillIds.length > 0 ||
        s.selectedShapeIds.length > 0 ||
        s.selectedTextIds.length > 0,
    }),
    shallowEqual
  );

  // Library state
  const [viewMode, setViewMode] = useState<LibraryViewMode>(() => loadLibraryViewMode());
  const [isDedicatedWindow, setIsDedicatedWindow] = useState<boolean>(() =>
    typeof window !== 'undefined' ? isDedicatedWindowFromLocation(window.location.search) : false
  );
  const [isStandaloneExternalSession, setIsStandaloneExternalSession] = useState<boolean>(() =>
    typeof window !== 'undefined' ? isExternalLaunchFromLocation(window.location.search) : false
  );
  const [pendingExternalFile, setPendingExternalFile] = useState<PendingExternalFile | null>(null);
  const [workspaceSessionKey, setWorkspaceSessionKey] = useState<string>('workspace');
  const [tabbedSidebarVisible, setTabbedSidebarVisible] = useState<boolean>(() =>
    loadTabbedSidebarVisible()
  );
  const [tabbedSidebarWidth, setTabbedSidebarWidth] = useState<number>(() =>
    loadTabbedSidebarWidth()
  );
  const [selectedTrashId, setSelectedTrashId] = useState<string | null>(null);
  const [isNarrowTabbedViewport, setIsNarrowTabbedViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 720px)').matches : false
  );
  const isTabbedMode =
    !isDedicatedWindow && !isStandaloneExternalSession && viewMode === 'tabbed';
  const [showWelcome, setShowWelcome] = useState(true);
  const [isResolvingInitialUrl, setIsResolvingInitialUrl] = useState(() =>
    typeof window !== 'undefined'
      ? parseBoardIdFromLocation(window.location.search, window.location.hash) !== null ||
        isExternalLaunchFromLocation(window.location.search)
      : false
  );
  const [boards, setBoards] = useState<BoardMeta[]>([]);
  const [folders, setFolders] = useState<BoardFolder[]>([]);
  const [trashedBoards, setTrashedBoards] = useState<TrashEntry[]>([]);
  const [currentBoardId, setCurrentBoardId] = useState<string | null>(null);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});

  // Canvas overlay & modal state
  const [settingsTool, setSettingsTool] = useState<Tool | null>(null);
  const [showScenes, setShowScenes] = useState(false);
  const [showPDFSidebar, setShowPDFSidebar] = useState(false);
  const [activePDFSubBar, setActivePDFSubBar] = useState<ActivePDFSubBar>('none');
  const [pdfPageJumpFocusTrigger, setPdfPageJumpFocusTrigger] = useState(0);
  const [showPDFSearch, setShowPDFSearch] = useState(false);
  const [pdfSearchQuery, setPdfSearchQuery] = useState('');
  const [isPDFSearching, setIsPDFSearching] = useState(false);
  const [pdfSearchFocusTrigger, setPdfSearchFocusTrigger] = useState(0);
  const [showSignatureModal, setShowSignatureModal] = useState(false);
  const [showContactSheet, setShowContactSheet] = useState(false);
  const [showSlideshow, setShowSlideshow] = useState(false);
  const [showPageOrganizer, setShowPageOrganizer] = useState(false);
  const [showPDFInspector, setShowPDFInspector] = useState(false);
  const [pdfInspectorInitialTab, setPdfInspectorInitialTab] = useState<PDFInspectorTab>('general');
  const [pdfInspectorInfo, setPdfInspectorInfo] = useState<PDFDocumentInfo | null>(null);
  const [pdfInspectorLoading, setPdfInspectorLoading] = useState(false);
  const [showPDFDigitalSignModal, setShowPDFDigitalSignModal] = useState(false);
  const [pdfSignatureReport, setPdfSignatureReport] = useState<PDFSignatureVerificationReport | null>(null);
  const [isVerifyingPDFSignatures, setIsVerifyingPDFSignatures] = useState(false);
  const [isPDFSigBannerDismissed, setIsPDFSigBannerDismissed] = useState(false);
  const [pdfSigVerifyNonce, setPdfSigVerifyNonce] = useState(0);
  const [showProtectExport, setShowProtectExport] = useState(false);
  const [showPDFExportOptions, setShowPDFExportOptions] = useState(false);
  const [isExportingFilteredPDF, setIsExportingFilteredPDF] = useState(false);
  const [isPrintingPDF, setIsPrintingPDF] = useState(false);
  const [exportStatusMessage, setExportStatusMessage] = useState<string | null>(null);
  const [pendingLockedPDF, setPendingLockedPDF] = useState<{
    bytes: Uint8Array;
    fileName: string;
    isExternalLaunch?: boolean;
    linkedFilePath?: string;
  } | null>(null);
  const [pdfUnlockError, setPdfUnlockError] = useState<string | null>(null);
  const [isUnlockingPDF, setIsUnlockingPDF] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [isCustomizing, setIsCustomizing] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [showRenameTissue, setShowRenameTissue] = useState(false);
  const [showImageCaptionModal, setShowImageCaptionModal] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTabId>('appearance');
  const openSettingsTab = useCallback((tab: SettingsTabId = 'appearance') => {
    setSettingsInitialTab(tab);
    setShowSettings(true);
  }, []);
  const [isExternalFileDragActive, setIsExternalFileDragActive] = useState(false);
  const fileDropQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [libraryReady, setLibraryReady] = useState(false);
  const [desktopUpdateStatus, setDesktopUpdateStatus] = useState<DesktopUpdateStatus | null>(null);
  const [updateToastDismissedVersion, setUpdateToastDismissedVersion] = useState<string | null>(null);
  const [radialPalette, setRadialPalette] = useState<{
    open: boolean;
    x: number;
    y: number;
    flickGesture: boolean;
  }>({
    open: false,
    x: 0,
    y: 0,
    flickGesture: false,
  });

  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const wbInputRef = useRef<HTMLInputElement>(null);
  const currentBoardIdRef = useRef<string | null>(null);
  currentBoardIdRef.current = currentBoardId;
  const isTabbedModeRef = useRef<boolean>(isTabbedMode);
  isTabbedModeRef.current = isTabbedMode;
  const isDedicatedWindowRef = useRef<boolean>(isDedicatedWindow);
  isDedicatedWindowRef.current = isDedicatedWindow;
  const isStandaloneExternalSessionRef = useRef<boolean>(isStandaloneExternalSession);
  isStandaloneExternalSessionRef.current = isStandaloneExternalSession;
  const pendingExternalFileRef = useRef<PendingExternalFile | null>(pendingExternalFile);
  pendingExternalFileRef.current = pendingExternalFile;
  const promotingExternalRef = useRef<boolean>(false);
  const tabbedSidebarVisibleRef = useRef<boolean>(tabbedSidebarVisible);
  tabbedSidebarVisibleRef.current = tabbedSidebarVisible;
  const showWelcomeRef = useRef<boolean>(showWelcome);
  showWelcomeRef.current = showWelcome;
  const pendingLocalSaveAtRef = useRef<number>(0);

  const boardsRef = useRef(boards);
  boardsRef.current = boards;
  const foldersRef = useRef(folders);
  foldersRef.current = folders;
  const windowInstanceIdRef = useRef<string>(generateId());
  const syncChannelRef = useRef<BroadcastChannel | null>(null);

  const activeDocumentLocationKey = currentBoardId ?? pendingExternalFile?.locationKey ?? null;
  const currentBoardName =
    boards.find((b) => b.id === currentBoardId)?.name ??
    pendingExternalFile?.displayName ??
    'Board';

  const { outline: pdfOutline, loading: pdfOutlineLoading } = usePDFOutline(
    state.pdfDocument?.pdfDataBase64 ?? null
  );

  // Close PDF navigation overlays when leaving PDF mode or switching board
  useEffect(() => {
    if (!state.pdfDocument || showWelcome) {
      setShowPDFSidebar(false);
      setActivePDFSubBar('none');
      setShowPDFSearch(false);
      setPdfSearchQuery('');
      setShowSignatureModal(false);
      setShowContactSheet(false);
      setShowSlideshow(false);
      setShowPageOrganizer(false);
      setShowPDFInspector(false);
      setShowPDFDigitalSignModal(false);
      setShowProtectExport(false);
      setShowPDFExportOptions(false);
      drawingStore.setPDFSearchState([], 0);
      drawingStore.setActivePDFOverlayTool('none');
    }
  }, [state.pdfDocument, showWelcome]);

  // Strictly enforce Single Active Sub-Toolbar rule when Annotation Mode activates (e.g. stylus auto-entry)
  // and dismiss Radial Palette when returning to PDF Reading Mode
  useEffect(() => {
    if (!state.pdfDocument) return;
    if (state.isPDFAnnotationMode) {
      setActivePDFSubBar('none');
      setShowPDFSearch(false);
      setPdfSearchQuery('');
      drawingStore.setPDFSearchState([], 0);
    } else {
      setRadialPalette((p) => (p.open ? { ...p, open: false } : p));
    }
  }, [state.pdfDocument, state.isPDFAnnotationMode]);

  const handleTogglePDFSubBar = useCallback((bar: 'pages' | 'viewOptions') => {
    setShowMore(false);
    setShowScenes(false);
    setSettingsTool(null);
    setActivePDFSubBar((prev) => {
      if (prev === bar) return 'none';
      // Close Find and Annotation sub-toolbars so strictly ONE sub-toolbar is active
      setShowPDFSearch(false);
      setPdfSearchQuery('');
      drawingStore.setPDFSearchState([], 0);
      if (drawingStore.getSnapshot().isPDFAnnotationMode) {
        drawingStore.setActivePDFOverlayTool('none');
        drawingStore.setPDFAnnotationMode(false);
      }
      return bar;
    });
  }, []);

  const handleOpenPDFFind = useCallback((toggleIfOpen = false) => {
    setShowMore(false);
    setShowScenes(false);
    setSettingsTool(null);
    setShowPDFSearch((prev) => {
      if (toggleIfOpen && prev) {
        setPdfSearchQuery('');
        drawingStore.setPDFSearchState([], 0);
        return false;
      }
      setActivePDFSubBar('none');
      if (drawingStore.getSnapshot().isPDFAnnotationMode) {
        drawingStore.setActivePDFOverlayTool('none');
        drawingStore.setPDFAnnotationMode(false);
      }
      if (!drawingStore.getSnapshot().isToolbarVisible) {
        drawingStore.toggleToolbarVisible();
      }
      setPdfSearchFocusTrigger((n) => n + 1);
      return true;
    });
  }, []);

  const handleTogglePDFAnnotate = useCallback(() => {
    setShowMore(false);
    setShowScenes(false);
    setSettingsTool(null);
    if (drawingStore.getSnapshot().isPDFAnnotationMode) {
      drawingStore.setActivePDFOverlayTool('none');
      drawingStore.setPDFAnnotationMode(false);
    } else {
      setActivePDFSubBar('none');
      setShowPDFSearch(false);
      setPdfSearchQuery('');
      drawingStore.setPDFSearchState([], 0);
      drawingStore.setPDFAnnotationMode(true);
    }
  }, []);

  // Live debounced full-text PDF search (Phase 1)
  useEffect(() => {
    const pdfKey = state.pdfDocument?.pdfDataBase64;
    if (!showPDFSearch || !pdfKey) return;
    const trimmed = pdfSearchQuery.trim();
    if (!trimmed) {
      setIsPDFSearching(false);
      drawingStore.setPDFSearchState([], 0);
      return;
    }

    let cancelled = false;
    setIsPDFSearching(true);
    const index = acquireSharedPDFTextIndex(pdfKey);
    const timer = window.setTimeout(() => {
      void index
        .search(trimmed)
        .then((matches) => {
          if (cancelled) return;
          setIsPDFSearching(false);
          drawingStore.setPDFSearchState(matches, 0);
          if (matches.length > 0) {
            drawingStore.goToPDFPage(matches[0].pageIndex, undefined, true);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setIsPDFSearching(false);
            drawingStore.setPDFSearchState([], 0);
          }
        });
    }, 140);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      releaseSharedPDFTextIndex(pdfKey);
    };
  }, [showPDFSearch, pdfSearchQuery, state.pdfDocument?.pdfDataBase64]);

  // Automatically verify embedded digital signatures whenever a PDF loads or changes.
  // Fast byte pre-scan avoids importing `pdfDigitalSignature` / `node-forge` / `pdf-lib` on unsigned PDFs.
  useEffect(() => {
    const b64 = state.pdfDocument?.pdfDataBase64;
    if (!b64 || showWelcome) {
      setPdfSignatureReport(null);
      setIsVerifyingPDFSignatures(false);
      setIsPDFSigBannerDismissed(false);
      return;
    }
    let cancelled = false;
    const rawBytes = base64ToBytes(b64);
    if (!fastHasPDFSignatureBytes(rawBytes)) {
      setPdfSignatureReport({
        signatures: [],
        unsignedFields: [],
        overallStatus: null,
        bannerSummary: '',
        verifiedAt: new Date().toISOString(),
      });
      setIsVerifyingPDFSignatures(false);
      return;
    }
    setIsVerifyingPDFSignatures(true);
    void import('./engine/pdfDigitalSignature')
      .then(({ verifyPDFDigitalSignatures }) => verifyPDFDigitalSignatures(rawBytes))
      .then((report) => {
        if (!cancelled) {
          setPdfSignatureReport(report);
          setIsVerifyingPDFSignatures(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPdfSignatureReport(null);
          setIsVerifyingPDFSignatures(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [state.pdfDocument?.pdfDataBase64, showWelcome, pdfSigVerifyNonce]);

  const handleOpenPDFInspectorTab = useCallback((tab: PDFInspectorTab) => {
    setPdfInspectorInitialTab(tab);
    setShowPDFInspector(true);
  }, []);

  const handleTrustSignatureCertificate = useCallback(async (derBase64: string, label: string) => {
    const { addUserTrustedCertificate } = await import('./engine/pdfDigitalSignature');
    await addUserTrustedCertificate(base64ToBytes(derBase64), label);
    setPdfSigVerifyNonce((n) => n + 1);
  }, []);

  const handlePerformDigitalSign = useCallback(
    async (request: PDFDigitalSignRequest, flattenFirst: boolean, exportToFile: boolean) => {
      const snap = drawingStore.getSnapshot();
      const doc = snap.pdfDocument;
      if (!doc?.pdfDataBase64) {
        throw new Error('No PDF data available to sign.');
      }
      let sourceBytes: Uint8Array;
      if (flattenFirst) {
        const expPresets = drawingStore.exportPresets;
        const { exportAnnotatedPDFBytes } = await import('./engine/pdfExport');
        const flattened = await exportAnnotatedPDFBytes({
          pdfDocument: doc,
          strokes: snap.strokes,
          placedImages: snap.placedImages,
          fills: snap.fills,
          shapes: snap.shapes,
          textLabels: snap.textLabels,
          ...expPresets,
          isDarkMode: drawingStore.exportIsDarkMode,
          isWarmPaper: drawingStore.exportIsWarmPaper,
        });
        sourceBytes = flattened ?? base64ToBytes(doc.pdfDataBase64);
      } else {
        sourceBytes = base64ToBytes(doc.pdfDataBase64);
      }

      const { signPDFDigitally } = await import('./engine/pdfDigitalSignature');
      const signedBytes = await signPDFDigitally(sourceBytes, request);
      const signedBase64 = bytesToBase64(signedBytes);
      drawingStore.applySignedPDFBytes(signedBase64, flattenFirst);
      setIsPDFSigBannerDismissed(false);
      setShowPDFDigitalSignModal(false);
      setPdfSigVerifyNonce((n) => n + 1);

      if (exportToFile) {
        downloadBlobLocal(
          new Blob([signedBytes.buffer as ArrayBuffer], { type: 'application/pdf' }),
          `${currentBoardName}-Signed.pdf`
        );
      }
    },
    [currentBoardName]
  );

  // Load Document Inspector info whenever opened (Phase 4)
  useEffect(() => {
    if (!showPDFInspector || !state.pdfDocument?.pdfDataBase64) return;
    let cancelled = false;
    setPdfInspectorLoading(true);
    const b64 = state.pdfDocument.pdfDataBase64;
    const meta = state.pdfDocument.metadata;
    void import('./engine/pdfFormsAndSecurity')
      .then(({ inspectPDFDocument }) => inspectPDFDocument(b64, meta))
      .then((info) => {
        if (!cancelled) {
          setPdfInspectorInfo(info);
          setPdfInspectorLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPdfInspectorInfo(null);
          setPdfInspectorLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [showPDFInspector, state.pdfDocument?.pdfDataBase64, state.pdfDocument?.metadata]);

  // Persist Tabbed view preferences & track narrow overlay breakpoint
  useEffect(() => {
    saveLibraryViewMode(viewMode);
  }, [viewMode]);

  useEffect(() => {
    saveTabbedSidebarVisible(tabbedSidebarVisible);
  }, [tabbedSidebarVisible]);

  const handleChangeTabbedSidebarWidth = useCallback((w: number) => {
    setTabbedSidebarWidth(clampTabbedSidebarWidth(w));
  }, []);

  const handleCommitTabbedSidebarWidth = useCallback((w: number) => {
    const clamped = clampTabbedSidebarWidth(w);
    setTabbedSidebarWidth(clamped);
    saveTabbedSidebarWidth(clamped);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 720px)');
    const update = () => setIsNarrowTabbedViewport(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  // Sync document title
  useEffect(() => {
    if (isTabbedMode) {
      if (selectedTrashId) {
        const trashed = trashedBoards.find((t) => t.id === selectedTrashId);
        document.title = trashed ? `Whiteboard | ${trashed.name} (Deleted)` : 'Whiteboard';
      } else if (!showWelcome && currentBoardId) {
        document.title = `Whiteboard | ${currentBoardName}`;
      } else {
        document.title = 'Whiteboard';
      }
      return;
    }
    document.title = showWelcome ? 'Whiteboard' : `Whiteboard | ${currentBoardName}`;
  }, [isTabbedMode, selectedTrashId, trashedBoards, showWelcome, currentBoardId, currentBoardName]);

  // Initial library load from IndexedDB + deep-link URL resolution
  useEffect(() => {
    (async () => {
      const idx = await boardStore.loadIndex();
      let initialBoards = idx.boards;
      const initialFolders = idx.folders;

      const { shouldSeedStarter } = drawingStore.prepareFirstLaunchOnboarding(initialBoards.length);
      if (shouldSeedStarter) {
        const starterId = generateId();
        const now = Date.now();
        const starterMeta: BoardMeta = {
          id: starterId,
          name: 'Getting Started',
          created: now,
          modified: now,
          isPinned: false,
        };
        const starterData = createStarterTissueSaveData();
        await boardStore.saveBoard(starterId, starterData);
        initialBoards = [starterMeta, ...initialBoards];
        await boardStore.saveIndex({ boards: initialBoards, folders: initialFolders });
        drawingStore.setStarterTissueBoardId(starterId);
      }

      setBoards(initialBoards);
      setFolders(initialFolders);
      const trash = await boardStore.loadTrash();
      setTrashedBoards(trash);

      const urlBoardId = parseBoardIdFromLocation(window.location.search, window.location.hash);
      const urlDedicated = isDedicatedWindowFromLocation(window.location.search);
      const urlExternal = isExternalLaunchFromLocation(window.location.search);
      if (urlExternal) {
        setIsStandaloneExternalSession(true);
        isStandaloneExternalSessionRef.current = true;
      } else if (urlBoardId) {
        const exists = initialBoards.some((b) => b.id === urlBoardId);
        if (exists) {
          const data = (await boardStore.loadBoard(urlBoardId)) ?? {
            strokes: [],
            placedImages: [],
            fills: [],
            scenes: [],
          };
          setPendingExternalFile(null);
          pendingExternalFileRef.current = null;
          setWorkspaceSessionKey(urlBoardId);
          setCurrentBoardId(urlBoardId);
          currentBoardIdRef.current = urlBoardId;
          saveLastTabbedBoardId(urlBoardId);
          drawingStore.loadSaveData(data);
          if (data.pdfDocument) {
            setShowPDFSidebar(Boolean(drawingStore.getSnapshot().appSettings.defaultShowPDFSidebar));
          }
          setIsDedicatedWindow(urlDedicated);
          setShowWelcome(false);
          applyInitialBoardViewportLocation(urlBoardId, data);
          syncBrowserBoardUrl(urlBoardId, 'replace', { dedicated: urlDedicated });
        } else {
          setIsDedicatedWindow(false);
          syncBrowserBoardUrl(null, 'replace', { dedicated: false });
        }
      } else if (!urlDedicated && loadLibraryViewMode() === 'tabbed' && initialBoards.length > 0) {
        const lastId = loadLastTabbedBoardId();
        const candidate =
          (lastId && initialBoards.find((b) => b.id === lastId)) ||
          buildTabbedRecentBoards(initialBoards, 1)[0] ||
          initialBoards[0];
        if (candidate) {
          const data = (await boardStore.loadBoard(candidate.id)) ?? {
            strokes: [],
            placedImages: [],
            fills: [],
            scenes: [],
          };
          if (!data.pdfDocument || data.pdfDocument.pdfDataBase64) {
            setPendingExternalFile(null);
            pendingExternalFileRef.current = null;
            setWorkspaceSessionKey(candidate.id);
            setCurrentBoardId(candidate.id);
            currentBoardIdRef.current = candidate.id;
            saveLastTabbedBoardId(candidate.id);
            drawingStore.loadSaveData(data);
            if (data.pdfDocument) {
              setShowPDFSidebar(Boolean(drawingStore.getSnapshot().appSettings.defaultShowPDFSidebar));
            }
            applyInitialBoardViewportLocation(candidate.id, data);
            setShowWelcome(false);
            syncBrowserBoardUrl(candidate.id, 'replace', { dedicated: false });
          }
        }
      }
      if (!urlExternal) {
        setIsResolvingInitialUrl(false);
      }
      setLibraryReady(true);
    })();
  }, []);

  // Stable signature of thumbnail-relevant board metadata so unrelated edits
  // (pin/unpin, folder moves, lastOpened updates, canvas/PDF renames) don't re-trigger thumbnail loading.
  const thumbnailBoardsKey = useMemo(
    () => boards.map((b) => `${b.id}:${b.modified}:${b.isMarkdown ? b.name : ''}`).join('|'),
    [boards]
  );
  const loadedThumbCacheRef = useRef<{
    themeKey: string;
    entries: Map<string, { sig: string; url: string }>;
  }>({ themeKey: '', entries: new Map() });

  // Load/generate thumbnails ONLY when Welcome Grid (thumbnails) view is active
  useEffect(() => {
    if (!showWelcome || viewMode !== 'thumbnails') return;
    const currentBoards = boardsRef.current;
    if (currentBoards.length === 0) {
      loadedThumbCacheRef.current.entries.clear();
      setThumbnails((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return;
    }

    const isDark = state.appSettings.isDarkMode;
    const isWarm = state.appSettings.isWarmPaper;
    const themeKey = `${isDark ? '1' : '0'}:${isWarm ? '1' : '0'}`;
    if (loadedThumbCacheRef.current.themeKey !== themeKey) {
      loadedThumbCacheRef.current = { themeKey, entries: new Map() };
    }

    let cancelled = false;
    (async () => {
      const cache = loadedThumbCacheRef.current.entries;
      const next: Record<string, string> = {};
      const activeIds = new Set<string>();

      for (const b of currentBoards) {
        if (cancelled) return;
        activeIds.add(b.id);
        const sig = `${b.modified}:${b.isMarkdown ? b.name : ''}`;
        const memHit = cache.get(b.id);
        if (memHit && memHit.sig === sig) {
          next[b.id] = memHit.url;
          continue;
        }

        const cached = await boardStore.loadThumbnail(b.id, isDark);
        if (cancelled) return;
        if (cached) {
          cache.set(b.id, { sig, url: cached });
          next[b.id] = cached;
          continue;
        }

        const data = await boardStore.loadBoard(b.id);
        if (cancelled) return;
        if (!data) continue;

        let url: string | null;
        if (data.markdownDocument) {
          const { renderMarkdownThumbnailDataUrl } = await import('./engine/markdownDocument');
          if (cancelled) return;
          url = renderMarkdownThumbnailDataUrl(data.markdownDocument.source, b.name, {
            isDarkMode: isDark,
            isWarmPaper: data.markdownDocument.warmPaper ?? isWarm,
          });
        } else {
          url = await renderBoardThumbnailDataUrl({
            strokes: data.strokes,
            placedImages: data.placedImages,
            fills: data.fills,
            shapes: data.shapes ?? [],
            textLabels: data.textLabels ?? [],
            pdfDocument: data.pdfDocument ?? null,
            penPresets: drawingStore.penPresets,
            sharpiePresets: drawingStore.sharpiePresets,
            highlighterPresets: drawingStore.highlighterPresets,
            fillPresets: drawingStore.fillPresets,
            shapePresets: drawingStore.shapePresets,
            textPresets: drawingStore.textPresets,
            isDarkMode: isDark,
            isWarmPaper: isWarm,
          });
        }
        if (cancelled) return;
        if (url) {
          await boardStore.saveThumbnail(b.id, isDark, url);
          if (cancelled) return;
          cache.set(b.id, { sig, url });
          next[b.id] = url;
        }
      }

      if (cancelled) return;
      for (const key of Array.from(cache.keys())) {
        if (!activeIds.has(key)) cache.delete(key);
      }
      setThumbnails(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [showWelcome, viewMode, thumbnailBoardsKey, state.appSettings.isDarkMode, state.appSettings.isWarmPaper]);

  const seenSyncIdsRef = useRef<Set<string>>(new Set());
  const openBoardSeqRef = useRef(0);

  const recordSyncEventId = useCallback((eventId?: string): boolean => {
    if (!eventId) return true;
    const seen = seenSyncIdsRef.current;
    if (seen.has(eventId)) return false;
    seen.add(eventId);
    if (seen.size > 128) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    return true;
  }, []);

  // Broadcast index / board content changes across Electron windows / browser tabs
  const broadcastIndexSync = useCallback(() => {
    const payload = {
      type: 'index-updated' as const,
      eventId: generateId(),
      sender: windowInstanceIdRef.current,
      ts: Date.now(),
    };
    try {
      syncChannelRef.current?.postMessage(payload);
    } catch {
      // ignore closed channel
    }
    try {
      localStorage.setItem('tissuebox.sync.index', JSON.stringify(payload));
    } catch {
      // ignore storage quota/restricted contexts
    }
  }, []);

  const broadcastBoardContentSync = useCallback((boardId: string) => {
    const payload = {
      type: 'board-updated' as const,
      eventId: generateId(),
      boardId,
      sender: windowInstanceIdRef.current,
      ts: Date.now(),
    };
    try {
      syncChannelRef.current?.postMessage(payload);
    } catch {
      // ignore closed channel
    }
    try {
      localStorage.setItem('tissuebox.sync.board', JSON.stringify(payload));
    } catch {
      // ignore storage quota/restricted contexts
    }
  }, []);

  // Refresh local board list metadata (and active board content when saved in a sibling window)
  useEffect(() => {
    let active = true;
    const reloadLibraryMetadata = async () => {
      try {
        const [idx, trash] = await Promise.all([boardStore.loadIndex(), boardStore.loadTrash()]);
        if (!active) return;
        setBoards(idx.boards);
        setFolders(idx.folders);
        setTrashedBoards(trash);
        setSelectedTrashId((prev) => (prev && trash.some((t) => t.id === prev) ? prev : null));
        const activeId = currentBoardIdRef.current;
        if (activeId && !promotingExternalRef.current && !idx.boards.some((b) => b.id === activeId)) {
          setCurrentBoardId(null);
          if (isStandaloneExternalSessionRef.current) {
            const desktop = getDesktopBridge();
            if (desktop?.closeCurrentWindow) {
              void desktop.closeCurrentWindow();
            } else {
              window.close();
            }
          } else {
            setShowWelcome(true);
          }
        }
      } catch {
        // non-fatal
      }
    };

    const reloadActiveBoardIfMatching = async (boardId: string) => {
      if (!boardId || currentBoardIdRef.current !== boardId || showWelcomeRef.current) return;
      if (Date.now() - pendingLocalSaveAtRef.current < 450) return;
      const snap = drawingStore.getSnapshot();
      if (
        snap.isEditingText ||
        snap.editingShapeLabelId !== null ||
        snap.currentStroke !== null ||
        snap.currentShape !== null ||
        drawingStore.hasPendingAutoSave()
      ) {
        return;
      }
      try {
        const fresh = await boardStore.loadBoard(boardId);
        if (!active || !fresh || currentBoardIdRef.current !== boardId) return;
        const afterSnap = drawingStore.getSnapshot();
        if (
          afterSnap.isEditingText ||
          afterSnap.editingShapeLabelId !== null ||
          afterSnap.currentStroke !== null ||
          afterSnap.currentShape !== null ||
          drawingStore.hasPendingAutoSave()
        ) {
          return;
        }
        drawingStore.loadSaveData(fresh, { preserveMarkdownViewMode: true });
      } catch {
        // non-fatal
      }
    };

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel('tissue-box-sync');
        syncChannelRef.current = channel;
        channel.onmessage = (event: MessageEvent) => {
          const msg = event.data as {
            type?: string;
            eventId?: string;
            boardId?: string;
            sender?: string;
          } | null;
          if (!msg || msg.sender === windowInstanceIdRef.current) return;
          if (!recordSyncEventId(msg.eventId)) return;
          if (msg.type === 'index-updated') {
            void reloadLibraryMetadata();
          } else if (msg.type === 'board-updated' && typeof msg.boardId === 'string') {
            void reloadActiveBoardIfMatching(msg.boardId);
          }
        };
      } catch {
        channel = null;
      }
    }

    const onStorage = (e: StorageEvent) => {
      if (e.key === 'tissuebox.sync.index' && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue) as { sender?: string; eventId?: string };
          if (parsed.sender === windowInstanceIdRef.current) return;
          if (!recordSyncEventId(parsed.eventId)) return;
        } catch {
          // still reload on unrecognized token
        }
        void reloadLibraryMetadata();
      } else if (e.key === 'tissuebox.sync.board' && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue) as {
            sender?: string;
            eventId?: string;
            boardId?: string;
          };
          if (parsed.sender === windowInstanceIdRef.current || !parsed.boardId) return;
          if (!recordSyncEventId(parsed.eventId)) return;
          void reloadActiveBoardIfMatching(parsed.boardId);
        } catch {
          // ignore malformed payload
        }
      }
    };

    window.addEventListener('storage', onStorage);
    return () => {
      active = false;
      window.removeEventListener('storage', onStorage);
      if (channel) {
        channel.close();
        if (syncChannelRef.current === channel) {
          syncChannelRef.current = null;
        }
      }
    };
  }, []);

  // Persist index helper
  const persistIndex = useCallback(
    async (nextBoards: BoardMeta[], nextFolders: BoardFolder[]) => {
      setBoards(nextBoards);
      setFolders(nextFolders);
      await boardStore.saveIndex({ boards: nextBoards, folders: nextFolders });
      broadcastIndexSync();
    },
    [broadcastIndexSync]
  );

  // Promote an unmodified double-clicked external file into the Tissue Box library & Recents on first real edit
  const promotePendingExternalFileToLibrary = useCallback(() => {
    if (currentBoardIdRef.current !== null || promotingExternalRef.current) return;
    const pending = pendingExternalFileRef.current;
    if (!pending) return;

    promotingExternalRef.current = true;
    const id = generateId();
    const now = Date.now();
    const data = drawingStore.exportSaveData();
    const existingNames = new Set(boardsRef.current.map((b) => b.name));
    const fallbackName =
      pending.kind === 'pdf'
        ? 'Imported PDF'
        : pending.kind === 'markdown'
          ? 'Markdown Document'
          : 'Imported Board';
    const baseName = pending.displayName.trim() || fallbackName;
    let candidate = baseName;
    let n = 2;
    while (existingNames.has(candidate)) {
      candidate = `${baseName} ${n}`;
      n += 1;
    }

    const pdfDoc = data.pdfDocument ?? null;
    const mdDoc = data.markdownDocument ?? null;
    const meta: BoardMeta = {
      id,
      name: candidate,
      created: now,
      modified: now,
      lastOpened: now,
      isPinned: false,
      ...(pdfDoc
        ? {
            isPDF: true,
            pdfPageCount: pdfDoc.pageSizes.length,
            ...(pending.kind === 'pdf' ? { sourcePDFHash: pending.sourceHash } : {}),
          }
        : {}),
      ...(mdDoc
        ? {
            isMarkdown: true,
            markdownWordCount: computeMarkdownWordCount(mdDoc.source),
            ...(pending.kind === 'markdown' ? { sourceMarkdownHash: pending.sourceHash } : {}),
            ...(mdDoc.linkedFilePath || (pending.kind === 'markdown' && pending.linkedFilePath)
              ? { linkedMarkdownPath: mdDoc.linkedFilePath ?? pending.linkedFilePath }
              : {}),
          }
        : {}),
      ...(pending.kind === 'wb'
        ? {
            sourceWBHash: pending.sourceHash,
            ...(pending.linkedFilePath ? { linkedWBPath: pending.linkedFilePath } : {}),
          }
        : {}),
    };

    // Synchronously transfer active board identity & location/file handle so immediate edits/autosaves target `id`
    // while keeping `workspaceSessionKey` untouched so CanvasStage / MarkdownWorkspace do not remount mid-edit.
    currentBoardIdRef.current = id;
    pendingExternalFileRef.current = null;
    const existingLoc = loadFileLastLocation(pending.locationKey);
    if (existingLoc) {
      saveFileLastLocation(id, existingLoc);
      removeFileLastLocation(pending.locationKey);
    }
    if (pending.webHandle) {
      registerMarkdownWebHandle(id, pending.webHandle);
      unregisterMarkdownWebHandle(pending.locationKey);
    }

    const nextBoards = [meta, ...boardsRef.current];
    boardsRef.current = nextBoards;
    setBoards(nextBoards);
    setPendingExternalFile(null);
    setCurrentBoardId(id);

    pendingLocalSaveAtRef.current = now;
    void (async () => {
      try {
        await boardStore.saveBoard(id, data);
        await persistIndex(boardsRef.current, foldersRef.current);
        await boardStore.invalidateThumbnails(id);
        broadcastBoardContentSync(id);
      } finally {
        promotingExternalRef.current = false;
      }
    })();
  }, [persistIndex, broadcastBoardContentSync]);

  // Wire content-modification promotion hook & auto-save hook to IndexedDB
  useEffect(() => {
    drawingStore.setContentModifiedHook(() => {
      promotePendingExternalFileToLibrary();
    });
    return () => drawingStore.setContentModifiedHook(null);
  }, [promotePendingExternalFileToLibrary]);

  useEffect(() => {
    drawingStore.setAutoSaveHook((data: SaveData) => {
      const id = currentBoardIdRef.current;
      if (!id) return;
      const now = Date.now();
      pendingLocalSaveAtRef.current = now;
      void boardStore.saveBoard(id, data).then(() => {
        void boardStore.invalidateThumbnails(id);
        broadcastBoardContentSync(id);
      });
      const updated = boardsRef.current
        .map((b) =>
          b.id === id
            ? {
                ...b,
                modified: now,
                ...(data.pdfDocument
                  ? { isPDF: true, pdfPageCount: data.pdfDocument.pageSizes.length }
                  : {}),
                ...(data.markdownDocument
                  ? {
                      isMarkdown: true,
                      markdownWordCount: computeMarkdownWordCount(data.markdownDocument.source),
                      ...(data.markdownDocument.linkedFilePath
                        ? { linkedMarkdownPath: data.markdownDocument.linkedFilePath }
                        : {}),
                    }
                  : {}),
              }
            : b
        )
        .sort((a, b) => b.modified - a.modified);
      persistIndex(updated, foldersRef.current);
    });
    return () => drawingStore.setAutoSaveHook(null);
  }, [persistIndex, broadcastBoardContentSync]);

  // Flush auto-save before tab unload
  useEffect(() => {
    const onBeforeUnload = () => drawingStore.flushAutoSave();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // MARK: - Board CRUD

  const createBoard = async (
    folderId?: string,
    initialData?: SaveData,
    customName?: string,
    extraMeta?: Partial<BoardMeta>
  ) => {
    const now = Date.now();
    const id = generateId();
    const defaultName =
      customName?.trim() ||
      `Board ${boardsRef.current.length + 1}`;
    const pdfDoc = initialData?.pdfDocument ?? null;
    const mdDoc = initialData?.markdownDocument ?? null;
    const meta: BoardMeta = {
      id,
      name: defaultName,
      created: now,
      modified: now,
      lastOpened: now,
      isPinned: false,
      ...(pdfDoc
        ? {
            isPDF: true,
            pdfPageCount: pdfDoc.pageSizes.length,
          }
        : {}),
      ...(mdDoc
        ? {
            isMarkdown: true,
            markdownWordCount: computeMarkdownWordCount(mdDoc.source),
            ...(mdDoc.linkedFilePath ? { linkedMarkdownPath: mdDoc.linkedFilePath } : {}),
          }
        : {}),
      ...(extraMeta ?? {}),
    };
    const defaultScene = {
      id: generateId(),
      name: 'Scene 1',
      centerX: 0,
      centerY: 0,
      scale: 1,
    };
    const saveData: SaveData = initialData ?? {
      strokes: [],
      placedImages: [],
      fills: [],
      shapes: [],
      textLabels: [],
      scenes: [defaultScene],
    };

    await boardStore.saveBoard(id, saveData);
    const nextBoards = [meta, ...boardsRef.current];
    const nextFolders = folderId
      ? foldersRef.current.map((f) =>
          f.id === folderId ? { ...f, boardIds: [id, ...f.boardIds] } : f
        )
      : foldersRef.current;
    await persistIndex(nextBoards, nextFolders);

    setSelectedTrashId(null);
    setPendingExternalFile(null);
    pendingExternalFileRef.current = null;
    setWorkspaceSessionKey(id);
    setCurrentBoardId(id);
    currentBoardIdRef.current = id;
    saveLastTabbedBoardId(id);
    drawingStore.loadSaveData(saveData);
    if (pdfDoc) {
      setShowPDFSidebar(Boolean(drawingStore.getSnapshot().appSettings.defaultShowPDFSidebar));
    }
    if (!initialData) {
      drawingStore.requestDefaultSceneCapture();
    }
    setShowWelcome(false);
    setSettingsTool(null);
    setShowScenes(false);
    setActivePDFSubBar('none');
    setShowMore(false);
    setIsCustomizing(false);
    if (isTabbedModeRef.current && window.matchMedia('(max-width: 720px)').matches) {
      setTabbedSidebarVisible(false);
    }
    syncBrowserBoardUrl(id, isTabbedModeRef.current ? 'replace' : 'push', {
      dedicated: isDedicatedWindowRef.current,
    });
    drawingStore.notifyEnteredCanvasForWalkthrough();
    return id;
  };

  const openBoard = useCallback(async (id: string, syncUrl = true) => {
    const seq = ++openBoardSeqRef.current;
    flushPendingFileLocations();
    drawingStore.flushAutoSave();
    setSelectedTrashId(null);
    const data = (await boardStore.loadBoard(id)) ?? {
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
    };
    if (openBoardSeqRef.current !== seq) return;
    if (data.pdfDocument && !data.pdfDocument.pdfDataBase64) {
      const label =
        data.pdfDocument.linkedFileName ||
        boardsRef.current.find((b) => b.id === id)?.name ||
        'this PDF';
      drawingStore.setError(
        `Original PDF "${label}" could not be loaded from local storage. Re-open the PDF file to restore it.`
      );
      return;
    }
    let currentBoards = boardsRef.current;
    let currentFolders = foldersRef.current;
    if (!currentBoards.some((b) => b.id === id)) {
      const fresh = await boardStore.loadIndex();
      if (openBoardSeqRef.current !== seq) return;
      currentBoards = fresh.boards;
      currentFolders = fresh.folders;
    }
    const now = Date.now();
    const updatedBoards = currentBoards.map((b) => {
      if (b.id !== id) return b;
      const next: BoardMeta = { ...b, lastOpened: now };
      delete next.isUnimported;
      delete next.linkedPDFName;
      return next;
    });
    void persistIndex(updatedBoards, currentFolders);
    setPendingExternalFile(null);
    pendingExternalFileRef.current = null;
    setWorkspaceSessionKey(id);
    setCurrentBoardId(id);
    currentBoardIdRef.current = id;
    saveLastTabbedBoardId(id);
    drawingStore.loadSaveData(data);
    setShowWelcome(false);
    setSettingsTool(null);
    setShowScenes(false);
    setActivePDFSubBar('none');
    setShowMore(false);
    setIsCustomizing(false);
    if (isTabbedModeRef.current && window.matchMedia('(max-width: 720px)').matches) {
      setTabbedSidebarVisible(false);
    }
    if (data.pdfDocument) {
      setShowPDFSidebar(Boolean(drawingStore.getSnapshot().appSettings.defaultShowPDFSidebar));
    }
    applyInitialBoardViewportLocation(id, data);
    if (syncUrl) {
      syncBrowserBoardUrl(id, isTabbedModeRef.current ? 'replace' : 'push', {
        dedicated: isDedicatedWindowRef.current,
      });
    }
    drawingStore.notifyEnteredCanvasForWalkthrough();
  }, [persistIndex]);

  const openBoardInDedicatedWindow = useCallback(async (id: string) => {
    drawingStore.flushAutoSave();
    const desktop = getDesktopBridge();
    if (desktop?.openBoardWindow) {
      await desktop.openBoardWindow(id);
      return;
    }
    const url = buildBoardUrl(window.location.href, id, { dedicated: true });
    const win = window.open(url, `tissuebox-board-${id}`);
    win?.focus();
  }, []);

  const handleChangeViewMode = useCallback(
    (nextMode: LibraryViewMode) => {
      if (nextMode === viewMode) return;
      if (nextMode === 'tabbed') {
        setViewMode('tabbed');
        setTabbedSidebarVisible(true);
        setSelectedTrashId(null);
        const curId = currentBoardIdRef.current;
        if (curId && boardsRef.current.some((b) => b.id === curId) && !showWelcomeRef.current) {
          return;
        }
        const lastId = loadLastTabbedBoardId();
        const candidate =
          (lastId && boardsRef.current.find((b) => b.id === lastId)) ||
          (curId && boardsRef.current.find((b) => b.id === curId)) ||
          buildTabbedRecentBoards(boardsRef.current, 1)[0] ||
          boardsRef.current[0];
        if (candidate) {
          void openBoard(candidate.id, true);
        } else {
          setCurrentBoardId(null);
          setShowWelcome(true);
        }
      } else {
        drawingStore.flushAutoSave();
        setSelectedTrashId(null);
        setViewMode(nextMode);
        setShowWelcome(true);
        syncBrowserBoardUrl(null, 'replace', { dedicated: false });
      }
    },
    [viewMode, openBoard]
  );

  const handleFinishWelcomeWalkthrough = async () => {
    drawingStore.finishWelcomeWalkthroughForCanvas();
    const preferredId = drawingStore.starterTissueBoardId;
    if (preferredId && boardsRef.current.some((b) => b.id === preferredId)) {
      await openBoard(preferredId);
      return;
    }
    if (boardsRef.current.length > 0) {
      await openBoard(boardsRef.current[0].id);
      return;
    }
    const starterData = createStarterTissueSaveData();
    await createBoard(undefined, starterData, 'Getting Started');
    if (starterData.scenes && starterData.scenes.length > 0) {
      drawingStore.navigateToScene(starterData.scenes[0].id);
    }
  };

  const handleSlideshowPageChange = useCallback((idx: number) => {
    drawingStore.goToPDFPage(idx, undefined, false);
  }, []);

  const handleCloseSlideshow = useCallback(() => {
    setShowSlideshow(false);
  }, []);

  const closeBoard = useCallback((syncUrl = true) => {
    flushPendingFileLocations();
    drawingStore.flushAutoSave();
    if (isStandaloneExternalSessionRef.current) {
      const desktop = getDesktopBridge();
      if (desktop?.closeCurrentWindow) {
        void desktop.closeCurrentWindow();
        return;
      }
      window.close();
      return;
    }
    if (isDedicatedWindowRef.current) {
      const desktop = getDesktopBridge();
      if (desktop?.closeCurrentWindow) {
        void desktop.closeCurrentWindow().then((closed) => {
          if (!closed) {
            setIsDedicatedWindow(false);
            setShowWelcome(true);
            syncBrowserBoardUrl(null, 'replace', { dedicated: false });
          }
        });
        return;
      }
      setIsDedicatedWindow(false);
      setShowWelcome(true);
      if (syncUrl) {
        syncBrowserBoardUrl(null, 'replace', { dedicated: false });
      }
      return;
    }
    if (isTabbedModeRef.current && !tabbedSidebarVisibleRef.current) {
      setTabbedSidebarVisible(true);
      return;
    }
    if (isTabbedModeRef.current) {
      setCurrentBoardId(null);
      setSelectedTrashId(null);
    }
    setShowWelcome(true);
    setSettingsTool(null);
    setShowScenes(false);
    setActivePDFSubBar('none');
    setShowMore(false);
    setIsCustomizing(false);
    setRadialPalette((p) => (p.open ? { ...p, open: false } : p));
    if (syncUrl) {
      syncBrowserBoardUrl(null, isTabbedModeRef.current ? 'replace' : 'push', {
        dedicated: false,
      });
    }
  }, []);

  // Browser Back / Forward navigation between Home and Tissues
  useEffect(() => {
    const onPopState = () => {
      flushPendingFileLocations();
      drawingStore.flushAutoSave();
      const targetId = parseBoardIdFromLocation(window.location.search, window.location.hash);
      if (targetId && boardsRef.current.some((b) => b.id === targetId)) {
        void openBoard(targetId, false);
      } else {
        closeBoard(false);
        if (targetId) {
          syncBrowserBoardUrl(null, 'replace');
        }
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [openBoard, closeBoard]);

  const renameBoard = async (id: string, name: string) => {
    const next = boardsRef.current.map((b) => (b.id === id ? { ...b, name } : b));
    await persistIndex(next, foldersRef.current);
  };

  const togglePinBoard = async (id: string) => {
    const next = boardsRef.current.map((b) =>
      b.id === id ? { ...b, isPinned: !b.isPinned } : b
    );
    await persistIndex(next, foldersRef.current);
  };

  const moveBoardToFolder = async (boardId: string, folderId: string | null) => {
    const nextFolders = foldersRef.current.map((f) => {
      const cleaned = f.boardIds.filter((id) => id !== boardId);
      if (folderId && f.id === folderId) return { ...f, boardIds: [boardId, ...cleaned] };
      return { ...f, boardIds: cleaned };
    });
    await persistIndex(boardsRef.current, nextFolders);
  };

  const trashBoard = async (id: string) => {
    const target = boardsRef.current.find((b) => b.id === id);
    if (!target) return;
    unregisterMarkdownWebHandle(id);
    removeFileLastLocation(id);
    const updatedTrash = await boardStore.trashBoard(id, target.name);
    setTrashedBoards(updatedTrash);
    const nextBoards = boardsRef.current.filter((b) => b.id !== id);
    const nextFolders = foldersRef.current.map((f) => ({
      ...f,
      boardIds: f.boardIds.filter((bid) => bid !== id),
    }));
    await persistIndex(nextBoards, nextFolders);
    if (currentBoardId === id) {
      if (isTabbedModeRef.current) {
        const nextId = nextBoardIdAfterTrashing(id, nextBoards);
        if (nextId) {
          void openBoard(nextId, true);
        } else {
          setCurrentBoardId(null);
          setShowWelcome(true);
          syncBrowserBoardUrl(null, 'replace', { dedicated: false });
        }
      } else {
        setCurrentBoardId(null);
        setShowWelcome(true);
        syncBrowserBoardUrl(null, 'replace', { dedicated: false });
      }
    }
  };

  const restoreTrash = async (trashId: string, openAfterRestore = false) => {
    const newId = generateId();
    const res = await boardStore.restoreBoard(trashId, newId);
    if (!res) return;
    setTrashedBoards(res.remaining);
    const now = Date.now();
    const pdfDoc = res.data.pdfDocument ?? null;
    const mdDoc = res.data.markdownDocument ?? null;
    const restoredPDFHash =
      pdfDoc?.pdfDataBase64
        ? await computePDFContentHash(base64ToBytes(pdfDoc.pdfDataBase64))
        : undefined;
    const meta: BoardMeta = {
      id: newId,
      name: res.name,
      created: now,
      modified: now,
      lastOpened: now,
      isPinned: false,
      ...(pdfDoc
        ? {
            isPDF: true,
            pdfPageCount: pdfDoc.pageSizes.length,
            ...(restoredPDFHash ? { sourcePDFHash: restoredPDFHash } : {}),
          }
        : {}),
      ...(mdDoc
        ? {
            isMarkdown: true,
            markdownWordCount: computeMarkdownWordCount(mdDoc.source),
            ...(mdDoc.linkedFilePath ? { linkedMarkdownPath: mdDoc.linkedFilePath } : {}),
          }
        : {}),
    };
    await persistIndex([meta, ...boardsRef.current], foldersRef.current);
    setSelectedTrashId((prev) => (prev === trashId ? null : prev));
    if (openAfterRestore) {
      await openBoard(newId, true);
    }
  };

  const permDeleteTrash = async (trashId: string) => {
    const remaining = await boardStore.permanentlyDeleteTrash(trashId);
    setTrashedBoards(remaining);
    setSelectedTrashId((prev) => (prev === trashId ? null : prev));
  };

  const emptyTrash = async () => {
    const remaining = await boardStore.emptyTrash();
    setTrashedBoards(remaining);
    setSelectedTrashId(null);
  };

  const createFolder = async (name: string) => {
    const folder: BoardFolder = { id: generateId(), name, boardIds: [] };
    await persistIndex(boardsRef.current, [...foldersRef.current, folder]);
  };

  const renameFolder = async (id: string, name: string) => {
    const next = foldersRef.current.map((f) => (f.id === id ? { ...f, name } : f));
    await persistIndex(boardsRef.current, next);
  };

  const deleteFolder = async (id: string) => {
    const next = foldersRef.current.filter((f) => f.id !== id);
    await persistIndex(boardsRef.current, next);
  };

  // MARK: - Import / Export (.wb, PNG, Vector PDF, Scenes PDF)

  const handleImportWBFile = async (
    file: File,
    folderId?: string,
    linkedFilePath?: string
  ) => {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoded = await decodeWBFile(bytes);
      const wbHash = await computePDFContentHash(bytes);
      const baseName = file.name.replace(/\.wb$/i, '');
      await createBoard(folderId, decoded, baseName, {
        sourceWBHash: wbHash,
        ...(linkedFilePath ? { linkedWBPath: linkedFilePath } : {}),
      });
    } catch {
      drawingStore.setError('Could not read .wb file. Ensure it is a valid Whiteboard (.wb) file.');
    }
  };

  const finishExternalPDFBytes = async (
    bytes: Uint8Array,
    fileName: string,
    sessionPassword?: string,
    linkedFilePath?: string,
    sourceContentHash?: string
  ) => {
    setIsStandaloneExternalSession(true);
    isStandaloneExternalSessionRef.current = true;

    const dataHash = await computePDFContentHash(bytes);
    const pdfHash = sourceContentHash ?? dataHash;
    const existingMatch =
      (await boardStore.findExistingPDFBoardByHash(pdfHash, bytes.byteLength)) ??
      (pdfHash !== dataHash
        ? await boardStore.findExistingPDFBoardByHash(dataHash, bytes.byteLength)
        : null);
    if (existingMatch) {
      if (sessionPassword) {
        setPDFSessionPassword(bytesToBase64(bytes), sessionPassword);
      }
      const freshIndex = await boardStore.loadIndex();
      setBoards(freshIndex.boards);
      setFolders(freshIndex.folders);
      boardsRef.current = freshIndex.boards;
      foldersRef.current = freshIndex.folders;
      await openBoard(existingMatch.id, false);
      return;
    }

    const pageSizes = await extractPDFPageSizes(bytes, sessionPassword);
    if (pageSizes.length === 0) {
      drawingStore.setError('This PDF contains no pages.');
      return;
    }
    const pdfDataBase64 = bytesToBase64(bytes);
    if (sessionPassword) {
      setPDFSessionPassword(pdfDataBase64, sessionPassword);
    }
    const appSettings = drawingStore.getSnapshot().appSettings;
    const pdfDocument: PDFCanvasDocument = {
      pdfDataBase64,
      pageSizes,
      pageGap: PDF_DEFAULT_PAGE_GAP,
      scrollMode: appSettings.defaultPDFScrollMode ?? 'continuous',
      appearance: appSettings.defaultPDFAppearance ?? 'original',
    };
    const saveData: SaveData = {
      strokes: [],
      placedImages: [],
      fills: [],
      shapes: [],
      textLabels: [],
      scenes: [],
      pdfDocument,
    };
    const displayName = fileName.replace(/\.pdf$/i, '').trim() || 'PDF Document';
    const locationKey = `ext:pdf:${pdfHash}`;

    flushPendingFileLocations();
    drawingStore.flushAutoSave();
    setSelectedTrashId(null);
    setCurrentBoardId(null);
    currentBoardIdRef.current = null;
    const pending: PendingExternalFile = {
      kind: 'pdf',
      displayName,
      locationKey,
      sourceHash: pdfHash,
      ...(linkedFilePath ? { linkedFilePath } : {}),
    };
    setPendingExternalFile(pending);
    pendingExternalFileRef.current = pending;
    setWorkspaceSessionKey(locationKey);
    drawingStore.loadSaveData(saveData);
    setShowPDFSidebar(Boolean(appSettings.defaultShowPDFSidebar));
    setShowWelcome(false);
    setSettingsTool(null);
    setShowScenes(false);
    setActivePDFSubBar('none');
    setShowMore(false);
    setIsCustomizing(false);
    applyInitialBoardViewportLocation(locationKey, saveData);
  };

  const handleOpenExternalPDFFile = async (file: File, linkedFilePath?: string) => {
    try {
      setIsStandaloneExternalSession(true);
      isStandaloneExternalSessionRef.current = true;
      const bytes = new Uint8Array(await file.arrayBuffer());
      diagnosticsLogger.log('info', 'pdf:open-external', `Opening external PDF (${bytes.byteLength} bytes)`);
      const { checkAndUnlockPDF } = await import('./engine/pdfFormsAndSecurity');
      const check = await checkAndUnlockPDF(bytes);
      if (check.status === 'password_required') {
        setPendingLockedPDF({
          bytes,
          fileName: file.name,
          isExternalLaunch: true,
          ...(linkedFilePath ? { linkedFilePath } : {}),
        });
        setPdfUnlockError(null);
        setShowWelcome(false);
        return;
      }
      if (check.status === 'error') {
        drawingStore.setError(check.message || 'Could not read PDF file.');
        return;
      }
      const lockedOrRawHash = await computePDFContentHash(bytes);
      await finishExternalPDFBytes(
        check.bytes,
        file.name,
        undefined,
        linkedFilePath,
        lockedOrRawHash
      );
    } catch {
      drawingStore.setError('Could not read PDF file. Ensure it is a valid PDF.');
    }
  };

  const handleOpenExternalMarkdownFile = async (
    file: File,
    linkedFilePath?: string,
    webHandle?: WebFileSystemFileHandle
  ) => {
    try {
      setIsStandaloneExternalSession(true);
      isStandaloneExternalSessionRef.current = true;
      const text = await file.text();
      const contentHash = await computePDFContentHash(new TextEncoder().encode(text));
      const existing = await boardStore.findExistingMarkdownBoard(linkedFilePath, contentHash);
      if (existing) {
        if (linkedFilePath) {
          const loaded = await boardStore.loadBoard(existing.id);
          if (loaded?.markdownDocument && loaded.markdownDocument.source !== text) {
            await boardStore.saveBoard(existing.id, {
              ...loaded,
              markdownDocument: { ...loaded.markdownDocument, source: text, linkedFilePath },
            });
          }
        }
        if (webHandle) registerMarkdownWebHandle(existing.id, webHandle);
        await openBoard(existing.id, false);
        return;
      }

      const appSettings = drawingStore.getSnapshot().appSettings;
      const displayName = file.name.replace(/\.(md|markdown)$/i, '').trim() || 'Markdown';
      const locSeed = linkedFilePath || `${file.name}:${contentHash}`;
      const locHash = await computePDFContentHash(new TextEncoder().encode(locSeed));
      const locationKey = `ext:md:${locHash}`;
      const mdDoc: MarkdownDocument = {
        source: text,
        fileName: file.name,
        viewMode: appSettings.defaultMarkdownViewMode ?? 'read',
        fontSize: 16,
        fontFamily: 'sans',
        pageWidth: 'comfortable',
        warmPaper: appSettings.isWarmPaper,
        ...(linkedFilePath ? { linkedFilePath } : {}),
      };
      const saveData: SaveData = {
        strokes: [],
        placedImages: [],
        fills: [],
        shapes: [],
        textLabels: [],
        scenes: [],
        markdownDocument: mdDoc,
      };

      flushPendingFileLocations();
      drawingStore.flushAutoSave();
      setSelectedTrashId(null);
      setCurrentBoardId(null);
      currentBoardIdRef.current = null;
      if (webHandle) {
        registerMarkdownWebHandle(locationKey, webHandle);
      }
      const pending: PendingExternalFile = {
        kind: 'markdown',
        displayName,
        locationKey,
        sourceHash: contentHash,
        ...(linkedFilePath ? { linkedFilePath } : {}),
        ...(webHandle ? { webHandle } : {}),
      };
      setPendingExternalFile(pending);
      pendingExternalFileRef.current = pending;
      setWorkspaceSessionKey(locationKey);
      drawingStore.loadSaveData(saveData);
      setShowWelcome(false);
      setSettingsTool(null);
      setShowScenes(false);
      setActivePDFSubBar('none');
      setShowMore(false);
      setIsCustomizing(false);
    } catch {
      drawingStore.setError('Could not read Markdown file.');
    }
  };

  const handleOpenExternalWBFile = async (file: File, linkedFilePath?: string) => {
    try {
      setIsStandaloneExternalSession(true);
      isStandaloneExternalSessionRef.current = true;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoded = await decodeWBFile(bytes);
      const wbHash = await computePDFContentHash(bytes);
      const existing = await boardStore.findExistingWBBoard(linkedFilePath, wbHash);
      if (existing) {
        await openBoard(existing.id, false);
        return;
      }

      const displayName = file.name.replace(/\.wb$/i, '').trim() || 'Board';
      const locationKey = `ext:wb:${wbHash}`;

      flushPendingFileLocations();
      drawingStore.flushAutoSave();
      setSelectedTrashId(null);
      setCurrentBoardId(null);
      currentBoardIdRef.current = null;
      const pending: PendingExternalFile = {
        kind: 'wb',
        displayName,
        locationKey,
        sourceHash: wbHash,
        ...(linkedFilePath ? { linkedFilePath } : {}),
      };
      setPendingExternalFile(pending);
      pendingExternalFileRef.current = pending;
      setWorkspaceSessionKey(locationKey);
      drawingStore.loadSaveData(decoded);
      if (decoded.pdfDocument) {
        setShowPDFSidebar(Boolean(drawingStore.getSnapshot().appSettings.defaultShowPDFSidebar));
      }
      setShowWelcome(false);
      setSettingsTool(null);
      setShowScenes(false);
      setActivePDFSubBar('none');
      setShowMore(false);
      setIsCustomizing(false);
      applyInitialBoardViewportLocation(locationKey, decoded);
    } catch {
      drawingStore.setError('Could not read .wb file. Ensure it is a valid Whiteboard (.wb) file.');
    }
  };

  const finishImportPDFBytes = async (
    bytes: Uint8Array,
    fileName: string,
    sessionPassword?: string,
    folderId?: string
  ) => {
    const pdfHash = await computePDFContentHash(bytes);
    const existingMatch = await boardStore.findExistingPDFBoardByHash(pdfHash, bytes.byteLength);
    if (existingMatch) {
      if (sessionPassword) {
        setPDFSessionPassword(bytesToBase64(bytes), sessionPassword);
      }
      const freshIndex = await boardStore.loadIndex();
      let nextFolders = freshIndex.folders;
      if (folderId) {
        const target = nextFolders.find((f) => f.id === folderId);
        if (target && !target.boardIds.includes(existingMatch.id)) {
          nextFolders = nextFolders.map((f) =>
            f.id === folderId
              ? { ...f, boardIds: [existingMatch.id, ...f.boardIds] }
              : { ...f, boardIds: f.boardIds.filter((bid) => bid !== existingMatch.id) }
          );
          await persistIndex(freshIndex.boards, nextFolders);
        }
      }
      setBoards(freshIndex.boards);
      setFolders(nextFolders);
      boardsRef.current = freshIndex.boards;
      foldersRef.current = nextFolders;
      await openBoard(existingMatch.id);
      return;
    }

    const pageSizes = await extractPDFPageSizes(bytes, sessionPassword);
    if (pageSizes.length === 0) {
      drawingStore.setError('This PDF contains no pages.');
      return;
    }
    const pdfDataBase64 = bytesToBase64(bytes);
    if (sessionPassword) {
      setPDFSessionPassword(pdfDataBase64, sessionPassword);
    }
    const appSettings = drawingStore.getSnapshot().appSettings;

    // Transparently migrate any legacy unimported entry matching this file into a normal local Tissue
    const legacyExisting = boardsRef.current.find(
      (b) =>
        b.isUnimported &&
        b.linkedPDFName === fileName &&
        b.pdfPageCount === pageSizes.length
    );
    if (legacyExisting) {
      const loaded = (await boardStore.loadBoard(legacyExisting.id)) ?? {
        strokes: [],
        placedImages: [],
        fills: [],
        shapes: [],
        textLabels: [],
        scenes: [],
      };
      const migratedPdf: PDFCanvasDocument = {
        ...loaded.pdfDocument,
        pdfDataBase64,
        pageSizes,
        pageGap: loaded.pdfDocument?.pageGap ?? PDF_DEFAULT_PAGE_GAP,
        scrollMode: loaded.pdfDocument?.scrollMode ?? appSettings.defaultPDFScrollMode ?? 'continuous',
        appearance: loaded.pdfDocument?.appearance ?? appSettings.defaultPDFAppearance ?? 'original',
      };
      delete migratedPdf.isUnimported;
      delete migratedPdf.linkedFileName;
      const rehydrated: SaveData = {
        ...loaded,
        pdfDocument: migratedPdf,
      };
      await boardStore.saveBoard(legacyExisting.id, rehydrated);
      await boardStore.deletePDFHandle(legacyExisting.id);
      await boardStore.invalidateThumbnails(legacyExisting.id);
      const now = Date.now();
      const updatedBoards = boardsRef.current.map((b) => {
        if (b.id !== legacyExisting.id) return b;
        const copy: BoardMeta = {
          ...b,
          modified: now,
          lastOpened: now,
          sourcePDFHash: pdfHash,
        };
        delete copy.isUnimported;
        delete copy.linkedPDFName;
        return copy;
      });
      await persistIndex(updatedBoards, foldersRef.current);
      setPendingExternalFile(null);
      pendingExternalFileRef.current = null;
      setWorkspaceSessionKey(legacyExisting.id);
      setCurrentBoardId(legacyExisting.id);
      currentBoardIdRef.current = legacyExisting.id;
      drawingStore.loadSaveData(rehydrated);
      setShowPDFSidebar(Boolean(appSettings.defaultShowPDFSidebar));
      setShowWelcome(false);
      drawingStore.requestFitPDFPage();
      syncBrowserBoardUrl(legacyExisting.id, 'push');
      return;
    }

    const pdfDocument: PDFCanvasDocument = {
      pdfDataBase64,
      pageSizes,
      pageGap: PDF_DEFAULT_PAGE_GAP,
      scrollMode: appSettings.defaultPDFScrollMode ?? 'continuous',
      appearance: appSettings.defaultPDFAppearance ?? 'original',
    };
    const baseName = fileName.replace(/\.pdf$/i, '') || 'PDF Board';
    await createBoard(
      folderId,
      {
        strokes: [],
        placedImages: [],
        fills: [],
        shapes: [],
        textLabels: [],
        scenes: [],
        pdfDocument,
      },
      baseName,
      { sourcePDFHash: pdfHash }
    );
  };

  const handleImportPDFFile = async (file: File, folderId?: string) => {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      diagnosticsLogger.log('info', 'pdf:open', `Opening PDF (${bytes.byteLength} bytes)`);
      const { checkAndUnlockPDF } = await import('./engine/pdfFormsAndSecurity');
      const check = await checkAndUnlockPDF(bytes);
      if (check.status === 'password_required') {
        diagnosticsLogger.log('info', 'pdf:open', 'PDF requires user password');
        setPendingLockedPDF({ bytes, fileName: file.name });
        setPdfUnlockError(null);
        return;
      }
      if (check.status === 'error') {
        diagnosticsLogger.log('error', 'pdf:open', `checkAndUnlockPDF failed: ${check.message}`);
        drawingStore.setError(check.message || 'Could not read PDF file.');
        return;
      }
      await finishImportPDFBytes(check.bytes, file.name, undefined, folderId);
      diagnosticsLogger.log('info', 'pdf:open', `Opened PDF successfully (${check.pageCount} pages)`);
    } catch (err) {
      diagnosticsLogger.log(
        'error',
        'pdf:open',
        err instanceof Error ? err.message : String(err),
        err instanceof Error ? err.stack : undefined
      );
      drawingStore.setError('Could not read PDF file. Ensure it is a valid PDF.');
    }
  };

  const handleCreateMarkdown = async (folderId?: string) => {
    const appSettings = drawingStore.getSnapshot().appSettings;
    const existingMdCount = boardsRef.current.filter((b) => b.isMarkdown).length;
    const baseName = existingMdCount === 0 ? 'Untitled' : `Untitled ${existingMdCount + 1}`;
    const starterSource = `# ${baseName}\n\n`;
    const mdDoc: MarkdownDocument = {
      source: starterSource,
      fileName: `${baseName}.md`,
      viewMode: appSettings.defaultMarkdownViewMode ?? 'read',
      fontSize: 16,
      fontFamily: 'sans',
      pageWidth: 'comfortable',
      warmPaper: appSettings.isWarmPaper,
    };
    await createBoard(
      folderId,
      {
        strokes: [],
        placedImages: [],
        fills: [],
        shapes: [],
        textLabels: [],
        scenes: [],
        markdownDocument: mdDoc,
      },
      baseName
    );
  };

  const handleImportMarkdownFile = async (
    file: File,
    linkedFilePath?: string,
    webHandle?: WebFileSystemFileHandle,
    folderId?: string
  ) => {
    try {
      const text = await file.text();
      const contentHash = await computePDFContentHash(new TextEncoder().encode(text));
      const existing = await boardStore.findExistingMarkdownBoard(linkedFilePath, contentHash);
      if (existing) {
        if (linkedFilePath) {
          const loaded = await boardStore.loadBoard(existing.id);
          if (loaded?.markdownDocument && loaded.markdownDocument.source !== text) {
            await boardStore.saveBoard(existing.id, {
              ...loaded,
              markdownDocument: { ...loaded.markdownDocument, source: text, linkedFilePath },
            });
          }
        }
        if (folderId) {
          const target = foldersRef.current.find((f) => f.id === folderId);
          if (target && !target.boardIds.includes(existing.id)) {
            const nextFolders = foldersRef.current.map((f) =>
              f.id === folderId
                ? { ...f, boardIds: [existing.id, ...f.boardIds] }
                : { ...f, boardIds: f.boardIds.filter((bid) => bid !== existing.id) }
            );
            await persistIndex(boardsRef.current, nextFolders);
          }
        }
        if (webHandle) registerMarkdownWebHandle(existing.id, webHandle);
        await openBoard(existing.id);
        return;
      }

      const appSettings = drawingStore.getSnapshot().appSettings;
      const baseName = file.name.replace(/\.(md|markdown)$/i, '').trim() || 'Markdown';
      const mdDoc: MarkdownDocument = {
        source: text,
        fileName: file.name,
        viewMode: appSettings.defaultMarkdownViewMode ?? 'read',
        fontSize: 16,
        fontFamily: 'sans',
        pageWidth: 'comfortable',
        warmPaper: appSettings.isWarmPaper,
        ...(linkedFilePath ? { linkedFilePath } : {}),
      };
      const newId = await createBoard(
        folderId,
        {
          strokes: [],
          placedImages: [],
          fills: [],
          shapes: [],
          textLabels: [],
          scenes: [],
          markdownDocument: mdDoc,
        },
        baseName,
        {
          isMarkdown: true,
          markdownWordCount: computeMarkdownWordCount(text),
          sourceMarkdownHash: contentHash,
          ...(linkedFilePath ? { linkedMarkdownPath: linkedFilePath } : {}),
        }
      );
      if (webHandle && newId) {
        registerMarkdownWebHandle(newId, webHandle);
      }
    } catch {
      drawingStore.setError('Could not read Markdown file.');
    }
  };

  const handleImportWBFileRef = useRef(handleImportWBFile);
  handleImportWBFileRef.current = handleImportWBFile;
  const handleImportPDFFileRef = useRef(handleImportPDFFile);
  handleImportPDFFileRef.current = handleImportPDFFile;
  const handleImportMarkdownFileRef = useRef(handleImportMarkdownFile);
  handleImportMarkdownFileRef.current = handleImportMarkdownFile;
  const handleOpenExternalWBFileRef = useRef(handleOpenExternalWBFile);
  handleOpenExternalWBFileRef.current = handleOpenExternalWBFile;
  const handleOpenExternalPDFFileRef = useRef(handleOpenExternalPDFFile);
  handleOpenExternalPDFFileRef.current = handleOpenExternalPDFFile;
  const handleOpenExternalMarkdownFileRef = useRef(handleOpenExternalMarkdownFile);
  handleOpenExternalMarkdownFileRef.current = handleOpenExternalMarkdownFile;
  const handleCreateMarkdownRef = useRef(handleCreateMarkdown);
  handleCreateMarkdownRef.current = handleCreateMarkdown;
  const selectedTrashIdRef = useRef(selectedTrashId);
  selectedTrashIdRef.current = selectedTrashId;
  const libraryReadyRef = useRef(libraryReady);
  libraryReadyRef.current = libraryReady;

  const enqueueDroppedBatch = useCallback(
    (
      batch: ExtractedDropBatch,
      options?: { folderId?: string; canvasDropPoint?: { x: number; y: number } }
    ) => {
      const run = async () => {
        if (batch.entries.length === 0) {
          if (batch.skippedDirectories > 0) {
            drawingStore.setError(
              'Folders cannot be dropped directly. Drop .wb, .pdf, .md, or image files.'
            );
          }
          return;
        }

        const docEntries = batch.entries.filter(
          (entry) => entry.kind === 'wb' || entry.kind === 'pdf' || entry.kind === 'markdown'
        );
        const imageEntries = batch.entries.filter((entry) => entry.kind === 'image');
        const unsupportedEntries = batch.entries.filter((entry) => entry.kind === 'unsupported');

        const canPlaceImagesBefore =
          !showWelcomeRef.current &&
          (currentBoardIdRef.current !== null || pendingExternalFileRef.current !== null) &&
          selectedTrashIdRef.current === null &&
          !drawingStore.getSnapshot().markdownDocument;

        for (const entry of docEntries) {
          if (entry.kind === 'wb') {
            await handleImportWBFileRef.current(entry.file, options?.folderId, entry.linkedFilePath);
          } else if (entry.kind === 'pdf') {
            await handleImportPDFFileRef.current(entry.file, options?.folderId);
          } else if (entry.kind === 'markdown') {
            const webHandle = entry.webHandlePromise ? await entry.webHandlePromise : undefined;
            await handleImportMarkdownFileRef.current(
              entry.file,
              entry.linkedFilePath,
              webHandle,
              options?.folderId
            );
          }
        }

        let placedImageCount = 0;
        const canPlaceImagesAfter =
          !showWelcomeRef.current && drawingStore.getSnapshot().markdownDocument === null;
        if (imageEntries.length > 0 && (docEntries.length === 0 ? canPlaceImagesBefore : canPlaceImagesAfter)) {
          for (let i = 0; i < imageEntries.length; i++) {
            await drawingStore.addImageFromBlob(
              imageEntries[i].file,
              i,
              options?.canvasDropPoint
            );
            placedImageCount += 1;
          }
        } else if (imageEntries.length > 0 && docEntries.length === 0) {
          drawingStore.setError(
            'Open a Board or PDF canvas to drop images, or drop .wb, .pdf, or .md files to open.'
          );
          return;
        }

        if (unsupportedEntries.length > 0 || batch.skippedDirectories > 0) {
          if (docEntries.length === 0 && placedImageCount === 0) {
            drawingStore.setError(
              'Unsupported file type. Drop .wb, .pdf, .md, or image files.'
            );
          } else {
            drawingStore.setError(
              'Skipped unsupported item(s). Supported types: .wb, .pdf, .md, and images.'
            );
          }
        }
      };

      fileDropQueueRef.current = fileDropQueueRef.current.then(run, run);
    },
    []
  );

  const handleDropExternalFiles = useCallback(
    (
      dataTransfer: DataTransfer | null | undefined,
      options?: { folderId?: string; canvasDropPoint?: { x: number; y: number } }
    ) => {
      if (!libraryReadyRef.current) return;
      const batch = extractDroppedEntries(dataTransfer);
      enqueueDroppedBatch(batch, options);
    },
    [enqueueDroppedBatch]
  );

  // Window-wide drag-and-drop support (Web/PWA + Electron Desktop) across every workspace & screen
  useEffect(() => {
    let dragDepth = 0;
    const clearDragState = () => {
      dragDepth = 0;
      setIsExternalFileDragActive(false);
    };

    const onDragEnter = (e: DragEvent) => {
      if (!isExternalFileDrag(e.dataTransfer)) return;
      dragDepth += 1;
      setIsExternalFileDragActive(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!isExternalFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
      setIsExternalFileDragActive(true);
    };

    const onDragLeave = (e: DragEvent) => {
      if (dragDepth > 0) dragDepth -= 1;
      if (dragDepth === 0 || !e.relatedTarget) {
        setIsExternalFileDragActive(false);
      }
    };

    const onDropCapture = (e: DragEvent) => {
      if (isExternalFileDrag(e.dataTransfer)) {
        e.preventDefault();
      }
      clearDragState();
    };

    const onDropBubble = (e: DragEvent) => {
      if (isDropEventHandled(e)) return;
      if (!isExternalFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      markDropEventHandled(e);
      handleDropExternalFiles(e.dataTransfer);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDropCapture, { capture: true });
    window.addEventListener('drop', onDropBubble);
    window.addEventListener('dragend', clearDragState);
    window.addEventListener('blur', clearDragState);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDropCapture, { capture: true });
      window.removeEventListener('drop', onDropBubble);
      window.removeEventListener('dragend', clearDragState);
      window.removeEventListener('blur', clearDragState);
    };
  }, [handleDropExternalFiles]);

  // Desktop OS file-open integration (double-click / Open With / CLI args for .wb, .pdf, & .md)
  // and PWA Launch Handler (`window.launchQueue`) integration once IndexedDB library is ready.
  useEffect(() => {
    if (!libraryReady) return;

    const isMarkdownFileName = (name: string, type?: string): boolean => {
      const low = name.toLowerCase();
      return low.endsWith('.md') || low.endsWith('.markdown') || type === 'text/markdown';
    };

    const openIncomingFile = async (
      file: File,
      linkedFilePath?: string,
      webHandle?: WebFileSystemFileHandle,
      isExternalLaunch = true
    ) => {
      if (isExternalLaunch) {
        if (file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf') {
          await handleOpenExternalPDFFileRef.current(file, linkedFilePath);
        } else if (isMarkdownFileName(file.name, file.type)) {
          await handleOpenExternalMarkdownFileRef.current(file, linkedFilePath, webHandle);
        } else if (file.name.toLowerCase().endsWith('.wb')) {
          await handleOpenExternalWBFileRef.current(file, linkedFilePath);
        }
        return;
      }
      if (file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf') {
        await handleImportPDFFileRef.current(file);
      } else if (isMarkdownFileName(file.name, file.type)) {
        await handleImportMarkdownFileRef.current(file, linkedFilePath, webHandle);
      } else if (file.name.toLowerCase().endsWith('.wb')) {
        await handleImportWBFileRef.current(file, undefined, linkedFilePath);
      }
    };

    const payloadToFile = (payload: DesktopOpenFilePayload): File => {
      const low = payload.name.toLowerCase();
      const mimeType = low.endsWith('.pdf')
        ? 'application/pdf'
        : low.endsWith('.md') || low.endsWith('.markdown')
          ? 'text/markdown'
          : 'application/octet-stream';
      const raw = ArrayBuffer.isView(payload.bytes)
        ? new Uint8Array(payload.bytes.buffer, payload.bytes.byteOffset, payload.bytes.byteLength)
        : new Uint8Array(payload.bytes as ArrayBufferLike);
      const copy = new Uint8Array(raw.byteLength);
      copy.set(raw);
      return new File([copy.buffer], payload.name, { type: mimeType });
    };

    const desktop = getDesktopBridge();
    let unsubscribeOpenFile: (() => void) | undefined;
    if (desktop) {
      unsubscribeOpenFile = desktop.onOpenFile((payload) => {
        void openIncomingFile(
          payloadToFile(payload),
          payload.filePath,
          undefined,
          payload.isExternalLaunch !== false
        ).finally(() => setIsResolvingInitialUrl(false));
      });
      void desktop
        .consumePendingFiles()
        .then(async (pending) => {
          for (const payload of pending) {
            await openIncomingFile(
              payloadToFile(payload),
              payload.filePath,
              undefined,
              payload.isExternalLaunch !== false
            );
          }
        })
        .finally(() => setIsResolvingInitialUrl(false));
    } else if (isExternalLaunchFromLocation(window.location.search)) {
      setIsResolvingInitialUrl(false);
    }

    const win = window as unknown as {
      launchQueue?: {
        setConsumer: (
          consumer: (launchParams: {
            files?: Array<WebFileSystemFileHandle>;
          }) => void | Promise<void>
        ) => void;
      };
    };
    if (win.launchQueue?.setConsumer) {
      win.launchQueue.setConsumer(async (launchParams) => {
        if (!launchParams.files || launchParams.files.length === 0) return;
        for (const handle of launchParams.files) {
          try {
            const file = await handle.getFile();
            await openIncomingFile(file, undefined, handle, true);
          } catch {
            // ignore unreadable handle
          }
        }
      });
    }

    return () => {
      unsubscribeOpenFile?.();
    };
  }, [libraryReady]);

  // Desktop auto-update status subscription
  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop) return;
    let active = true;
    void desktop.getUpdateStatus().then((status) => {
      if (active) setDesktopUpdateStatus(status);
    });
    const unsubscribe = desktop.onUpdateStatus((status) => {
      setDesktopUpdateStatus(status);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const handleUnlockPendingPDF = async (password: string) => {
    if (!pendingLockedPDF) return;
    setIsUnlockingPDF(true);
    setPdfUnlockError(null);
    try {
      const { checkAndUnlockPDF } = await import('./engine/pdfFormsAndSecurity');
      const res = await checkAndUnlockPDF(pendingLockedPDF.bytes, password);
      if (res.status === 'ok') {
        const target = pendingLockedPDF;
        setPendingLockedPDF(null);
        setIsUnlockingPDF(false);
        if (target.isExternalLaunch) {
          const lockedHash = await computePDFContentHash(target.bytes);
          await finishExternalPDFBytes(
            res.bytes,
            target.fileName,
            res.password ?? password,
            target.linkedFilePath,
            lockedHash
          );
        } else {
          await finishImportPDFBytes(res.bytes, target.fileName, res.password ?? password);
        }
      } else if (res.status === 'password_required') {
        setIsUnlockingPDF(false);
        setPdfUnlockError('Incorrect password. Please try again.');
      } else {
        setIsUnlockingPDF(false);
        setPdfUnlockError(res.message || 'Could not unlock PDF.');
      }
    } catch {
      setIsUnlockingPDF(false);
      setPdfUnlockError('Could not unlock PDF.');
    }
  };

  // MARK: - Phase 1–5 PDF Action Handlers

  const currentPDFEditableState = (): PDFEditableState | null => {
    const snap = drawingStore.getSnapshot();
    if (!snap.pdfDocument) return null;
    return {
      pdfDocument: snap.pdfDocument,
      strokes: snap.strokes,
      placedImages: snap.placedImages,
      fills: snap.fills,
      shapes: snap.shapes,
      textLabels: snap.textLabels,
    };
  };

  const handleRotatePDFPages = async (indices: number[], clockwise: boolean) => {
    const editable = currentPDFEditableState();
    if (!editable) return;
    const { rotatePDFPages } = await import('./engine/pdfPageEditor');
    const res = await rotatePDFPages(indices, clockwise, editable);
    if (res) drawingStore.applyPDFPageEdit(res);
  };

  const handleDeletePDFPages = async (indices: number[]) => {
    const editable = currentPDFEditableState();
    if (!editable) return;
    const { deletePDFPages } = await import('./engine/pdfPageEditor');
    const res = await deletePDFPages(indices, editable);
    if (res) drawingStore.applyPDFPageEdit(res);
    else drawingStore.setError('A PDF must keep at least one page.');
  };

  const handleReorderPDFPages = async (newOrder: number[]) => {
    const editable = currentPDFEditableState();
    if (!editable) return;
    const { reorderPDFPages } = await import('./engine/pdfPageEditor');
    const res = await reorderPDFPages(newOrder, editable);
    if (res) drawingStore.applyPDFPageEdit(res);
  };

  const handleInsertBlankPDFPage = async (insertIndex: number) => {
    const editable = currentPDFEditableState();
    if (!editable) return;
    const { insertBlankPDFPage } = await import('./engine/pdfPageEditor');
    const res = await insertBlankPDFPage(insertIndex, editable);
    if (res) drawingStore.applyPDFPageEdit(res);
  };

  const handleMergeOtherPDF = async (otherBytes: Uint8Array, insertIndex: number) => {
    const editable = currentPDFEditableState();
    if (!editable) return;
    const { mergePDFPages } = await import('./engine/pdfPageEditor');
    const res = await mergePDFPages(otherBytes, insertIndex, editable);
    if (res) drawingStore.applyPDFPageEdit(res);
    else drawingStore.setError('Could not merge selected PDF.');
  };

  const handleExtractSelectedPDFPages = async (indices: number[]) => {
    const doc = drawingStore.getSnapshot().pdfDocument;
    if (!doc?.pdfDataBase64) return;
    const { extractPDFPages } = await import('./engine/pdfPageEditor');
    const extracted = await extractPDFPages(indices, doc.pdfDataBase64);
    if (!extracted) {
      drawingStore.setError('Could not extract selected pages.');
      return;
    }
    const suffix = indices.map((i) => i + 1).slice(0, 4).join('-');
    downloadBlobLocal(
      new Blob([extracted.buffer as ArrayBuffer], { type: 'application/pdf' }),
      `${currentBoardName}-pages-${suffix}.pdf`
    );
  };

  const handleCropPDFPages = async (indices: number[], cropRect: PDFNormalizedRect) => {
    const editable = currentPDFEditableState();
    if (!editable) return;
    const { cropPDFPages } = await import('./engine/pdfPageEditor');
    const res = await cropPDFPages(indices, cropRect, editable);
    if (res) drawingStore.applyPDFPageEdit(res);
  };

  const buildAnnotatedPDFBytesForCurrent = async (): Promise<Uint8Array | null> => {
    const data = drawingStore.exportSaveData();
    if (!data.pdfDocument || !data.pdfDocument.pdfDataBase64) return null;
    const expPresets = drawingStore.exportPresets;
    const { exportAnnotatedPDFBytes } = await import('./engine/pdfExport');
    return await exportAnnotatedPDFBytes({
      pdfDocument: data.pdfDocument,
      strokes: data.strokes,
      placedImages: data.placedImages,
      fills: data.fills,
      shapes: data.shapes ?? [],
      textLabels: data.textLabels ?? [],
      ...expPresets,
      isDarkMode: drawingStore.exportIsDarkMode,
      isWarmPaper: drawingStore.exportIsWarmPaper,
    });
  };

  const handleExportFilteredPDF = async (filter: PDFExportFilter, bakeRedactions: boolean) => {
    const doc = drawingStore.getSnapshot().pdfDocument;
    if (!doc) return;
    setIsExportingFilteredPDF(true);
    setExportStatusMessage('Preparing annotated PDF…');
    try {
      const baseBytes = await buildAnnotatedPDFBytesForCurrent();
      if (!baseBytes) {
        drawingStore.setError('Could not export PDF.');
        return;
      }
      const { applyExportFiltersAndRedactions } = await import('./engine/pdfExportFiltersAndOCR');
      const processed = await applyExportFiltersAndRedactions(baseBytes, {
        filter,
        redactions: doc.redactions ?? [],
        bakeRedactions,
        onProgress: (done, total) => setExportStatusMessage(`Processing page ${done} of ${total}…`),
      });
      const suffix = filter === 'none' ? '' : `-${filter}`;
      downloadBlobLocal(
        new Blob([processed.buffer as ArrayBuffer], { type: 'application/pdf' }),
        `${currentBoardName}${suffix}.pdf`
      );
      setShowPDFExportOptions(false);
    } catch {
      drawingStore.setError('Filtered PDF export failed.');
    } finally {
      setIsExportingFilteredPDF(false);
      setExportStatusMessage(null);
    }
  };

  const handleProtectAndExportPDF = async (options: PDFSecurityOptions) => {
    setShowProtectExport(false);
    try {
      const baseBytes = await buildAnnotatedPDFBytesForCurrent();
      if (!baseBytes) {
        drawingStore.setError('Could not export PDF.');
        return;
      }
      const { encryptPDFBytesWeb } = await import('./engine/pdfFormsAndSecurity');
      const res = await encryptPDFBytesWeb(baseBytes, options);
      downloadBlobLocal(
        new Blob([res.bytes.buffer as ArrayBuffer], { type: 'application/pdf' }),
        `${currentBoardName}-protected.pdf`
      );
      if (!res.encrypted && res.note) {
        drawingStore.setError(res.note);
      }
    } catch {
      drawingStore.setError('Could not export protected PDF.');
    }
  };

  const handlePrintCurrentPDF = async () => {
    if (!drawingStore.getSnapshot().pdfDocument) return;
    setIsPrintingPDF(true);
    try {
      const bytes = await buildAnnotatedPDFBytesForCurrent();
      if (!bytes) {
        drawingStore.setError('Could not prepare PDF for printing.');
        return;
      }
      const { printPDFBytes } = await import('./engine/pdfExportFiltersAndOCR');
      const ok = await printPDFBytes(bytes, currentBoardName);
      if (!ok) {
        drawingStore.setError('Browser blocked the print dialog. Allow popups or export the PDF first.');
      }
    } finally {
      setIsPrintingPDF(false);
    }
  };

  const handleOpenFilePicker = async () => {
    // In Electron Desktop (Windows/Linux), `window.showOpenFilePicker` is defined by Chromium
    // but unimplemented in Electron and immediately rejects with `AbortError`.
    // Always use Electron's native `dialog.showOpenDialog` IPC bridge on desktop.
    const desktop = getDesktopBridge();
    if (desktop && typeof desktop.openFileDialog === 'function') {
      try {
        const payloads = await desktop.openFileDialog();
        for (const payload of payloads) {
          const low = payload.name.toLowerCase();
          const mimeType = low.endsWith('.pdf')
            ? 'application/pdf'
            : low.endsWith('.md') || low.endsWith('.markdown')
              ? 'text/markdown'
              : 'application/octet-stream';
          const raw = ArrayBuffer.isView(payload.bytes)
            ? new Uint8Array(payload.bytes.buffer, payload.bytes.byteOffset, payload.bytes.byteLength)
            : new Uint8Array(payload.bytes as ArrayBufferLike);
          const copy = new Uint8Array(raw.byteLength);
          copy.set(raw);
          const file = new File([copy.buffer], payload.name, { type: mimeType });
          if (low.endsWith('.pdf') || file.type === 'application/pdf') {
            await handleImportPDFFile(file);
          } else if (low.endsWith('.md') || low.endsWith('.markdown')) {
            await handleImportMarkdownFile(file, payload.filePath);
          } else if (low.endsWith('.wb')) {
            await handleImportWBFile(file, undefined, payload.filePath);
          }
        }
        return;
      } catch {
        // Fall through to standard <input type="file">
      }
    }

    const win = window as unknown as {
      showOpenFilePicker?: (opts: unknown) => Promise<Array<WebFileSystemFileHandle>>;
    };
    const isStandardHttp =
      typeof window !== 'undefined' &&
      (window.location.protocol === 'https:' || window.location.protocol === 'http:');
    if (isStandardHttp && typeof win.showOpenFilePicker === 'function') {
      try {
        const [handle] = await win.showOpenFilePicker({
          multiple: false,
          types: [
            {
              description: 'Whiteboard, PDF, or Markdown',
              accept: {
                'application/pdf': ['.pdf'],
                'text/markdown': ['.md', '.markdown'],
                'application/octet-stream': ['.wb'],
              },
            },
          ],
        });
        if (!handle) return;
        const file = await handle.getFile();
        const low = file.name.toLowerCase();
        if (low.endsWith('.pdf') || file.type === 'application/pdf') {
          await handleImportPDFFile(file);
        } else if (low.endsWith('.md') || low.endsWith('.markdown') || file.type === 'text/markdown') {
          await handleImportMarkdownFile(file, undefined, handle);
        } else {
          await handleImportWBFile(file);
        }
        return;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        // Fall through to standard <input type="file">
      }
    }
    wbInputRef.current?.click();
  };

  const handleExportWB = async (overrideBoardId?: string) => {
    const data = overrideBoardId
      ? (await boardStore.loadBoard(overrideBoardId)) ?? {
          strokes: [],
          placedImages: [],
          fills: [],
          scenes: [],
        }
      : drawingStore.exportSaveData();
    if (data.pdfDocument && !data.pdfDocument.pdfDataBase64) {
      drawingStore.setError('PDF data is missing for this board. Re-open the original PDF file to restore it.');
      return;
    }
    const name = overrideBoardId
      ? boardsRef.current.find((b) => b.id === overrideBoardId)?.name ?? 'Board'
      : currentBoardName;
    const binary = await encodeWBBinary(data);
    downloadBlobLocal(new Blob([new Uint8Array(binary)], { type: 'application/octet-stream' }), `${name}.wb`);
  };

  const handleExportPNG = async (overrideBoardId?: string) => {
    const data = overrideBoardId
      ? await boardStore.loadBoard(overrideBoardId)
      : drawingStore.exportSaveData();
    const name = overrideBoardId
      ? boardsRef.current.find((b) => b.id === overrideBoardId)?.name ?? 'Board'
      : currentBoardName;
    if (!data) return;
    if (data.pdfDocument) {
      if (!data.pdfDocument.pdfDataBase64) {
        drawingStore.setError('PDF data is missing for this board. Re-open the original PDF file to restore it.');
        return;
      }
      const snap = drawingStore.getSnapshot();
      const blob = await renderPDFPageImageBlob({
        pdfDocument: data.pdfDocument,
        pageIndex: overrideBoardId ? 0 : snap.currentPDFPageIndex,
        strokes: data.strokes,
        placedImages: data.placedImages,
        fills: data.fills,
        shapes: data.shapes ?? [],
        textLabels: data.textLabels ?? [],
        penPresets: snap.penSettings.lightPresets,
        sharpiePresets: snap.sharpieSettings.lightPresets,
        highlighterPresets: snap.highlighterSettings.lightPresets,
        fillPresets: snap.fillSettings.lightPresets,
        shapePresets: snap.shapeSettings.lightPresets,
        textPresets: snap.textSettings.lightPresets,
        format: 'image/png',
        scale: 2.5,
      });
      if (!blob) {
        drawingStore.setError('Could not render PDF page to PNG.');
        return;
      }
      downloadBlobLocal(blob, `${name}.png`);
      return;
    }
    const expPresets = drawingStore.exportPresets;
    const blob = await renderPNGBlob({
      strokes: data.strokes,
      placedImages: data.placedImages,
      fills: data.fills,
      shapes: data.shapes ?? [],
      textLabels: data.textLabels ?? [],
      ...expPresets,
      isDarkMode: drawingStore.exportIsDarkMode,
      isWarmPaper: drawingStore.exportIsWarmPaper,
    });
    if (!blob) {
      drawingStore.setError('Nothing on this board to export.');
      return;
    }
    downloadBlobLocal(blob, `${name}.png`);
  };

  const handleExportJPEG = async (overrideBoardId?: string) => {
    const data = overrideBoardId
      ? await boardStore.loadBoard(overrideBoardId)
      : drawingStore.exportSaveData();
    const name = overrideBoardId
      ? boardsRef.current.find((b) => b.id === overrideBoardId)?.name ?? 'Board'
      : currentBoardName;
    if (!data) return;
    if (data.pdfDocument) {
      if (!data.pdfDocument.pdfDataBase64) {
        drawingStore.setError('PDF data is missing for this board. Re-open the original PDF file to restore it.');
        return;
      }
      const snap = drawingStore.getSnapshot();
      const blob = await renderPDFPageImageBlob({
        pdfDocument: data.pdfDocument,
        pageIndex: overrideBoardId ? 0 : snap.currentPDFPageIndex,
        strokes: data.strokes,
        placedImages: data.placedImages,
        fills: data.fills,
        shapes: data.shapes ?? [],
        textLabels: data.textLabels ?? [],
        penPresets: snap.penSettings.lightPresets,
        sharpiePresets: snap.sharpieSettings.lightPresets,
        highlighterPresets: snap.highlighterSettings.lightPresets,
        fillPresets: snap.fillSettings.lightPresets,
        shapePresets: snap.shapeSettings.lightPresets,
        textPresets: snap.textSettings.lightPresets,
        format: 'image/jpeg',
        scale: 2.5,
      });
      if (!blob) {
        drawingStore.setError('Could not render PDF page to JPEG.');
        return;
      }
      downloadBlobLocal(blob, `${name}.jpg`);
      return;
    }
    const expPresets = drawingStore.exportPresets;
    const blob = await renderJPEGBlob({
      strokes: data.strokes,
      placedImages: data.placedImages,
      fills: data.fills,
      shapes: data.shapes ?? [],
      textLabels: data.textLabels ?? [],
      ...expPresets,
      isDarkMode: drawingStore.exportIsDarkMode,
      isWarmPaper: drawingStore.exportIsWarmPaper,
    });
    if (!blob) {
      drawingStore.setError('Nothing on this board to export.');
      return;
    }
    downloadBlobLocal(blob, `${name}.jpg`);
  };

  const handleExportPDF = async (overrideBoardId?: string) => {
    const data = overrideBoardId
      ? await boardStore.loadBoard(overrideBoardId)
      : drawingStore.exportSaveData();
    const name = overrideBoardId
      ? boardsRef.current.find((b) => b.id === overrideBoardId)?.name ?? 'Board'
      : currentBoardName;
    if (!data) {
      drawingStore.setError('Nothing on this board to export.');
      return;
    }
    if (data.markdownDocument) {
      const md = data.markdownDocument;
      const { exportMarkdownAsPDF } = await import('./engine/markdownExport');
      await exportMarkdownAsPDF({
        source: md.source,
        title: name,
        fontSize: md.fontSize,
        fontFamily: md.fontFamily,
        pageWidth: md.pageWidth,
        theme: 'light',
        embeddedAssets: md.embeddedAssets,
      });
      return;
    }
    if (data.pdfDocument && !data.pdfDocument.pdfDataBase64) {
      drawingStore.setError('PDF data is missing for this board. Re-open the original PDF file to restore it.');
      return;
    }
    const expPresets = drawingStore.exportPresets;
    const { exportAnnotatedPDFBytes, exportCanvasPDFBytes } = await import('./engine/pdfExport');
    const bytes = data.pdfDocument
      ? await exportAnnotatedPDFBytes({
          pdfDocument: data.pdfDocument,
          strokes: data.strokes,
          placedImages: data.placedImages,
          fills: data.fills,
          shapes: data.shapes ?? [],
          textLabels: data.textLabels ?? [],
          ...expPresets,
          isDarkMode: drawingStore.exportIsDarkMode,
          isWarmPaper: drawingStore.exportIsWarmPaper,
        })
      : await exportCanvasPDFBytes({
          strokes: data.strokes,
          placedImages: data.placedImages,
          fills: data.fills,
          shapes: data.shapes ?? [],
          textLabels: data.textLabels ?? [],
          ...expPresets,
          isDarkMode: drawingStore.exportIsDarkMode,
          isWarmPaper: drawingStore.exportIsWarmPaper,
        });
    if (!bytes) {
      drawingStore.setError('Nothing on this board to export.');
      return;
    }
    downloadBlobLocal(new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' }), `${name}.pdf`);
  };

  const handleExportBoardMarkdown = async (overrideBoardId?: string) => {
    const data = overrideBoardId
      ? await boardStore.loadBoard(overrideBoardId)
      : drawingStore.exportSaveData();
    const name = overrideBoardId
      ? boardsRef.current.find((b) => b.id === overrideBoardId)?.name ?? 'Document'
      : currentBoardName;
    if (!data?.markdownDocument) return;
    const { exportMarkdownAsMD } = await import('./engine/markdownExport');
    exportMarkdownAsMD(data.markdownDocument.source, name);
  };

  const handleExportBoardHTML = async (overrideBoardId?: string) => {
    const data = overrideBoardId
      ? await boardStore.loadBoard(overrideBoardId)
      : drawingStore.exportSaveData();
    const name = overrideBoardId
      ? boardsRef.current.find((b) => b.id === overrideBoardId)?.name ?? 'Document'
      : currentBoardName;
    if (!data?.markdownDocument) return;
    const md = data.markdownDocument;
    // Dynamically ensure KaTeX CSS is loaded in `document.styleSheets` before off-screen HTML export
    // (when MarkdownWorkspace has not mounted yet).
    const [, { exportMarkdownAsHTML }] = await Promise.all([
      import('katex/dist/katex.min.css'),
      import('./engine/markdownExport'),
    ]);
    exportMarkdownAsHTML({
      source: md.source,
      title: name,
      fontSize: md.fontSize,
      fontFamily: md.fontFamily,
      pageWidth: md.pageWidth,
      theme: state.appSettings.isDarkMode ? 'dark' : md.warmPaper ? 'warmPaper' : 'light',
      embeddedAssets: md.embeddedAssets,
    });
  };

  const handleExportScenesPDF = async (overrideBoardId?: string) => {
    const data = overrideBoardId
      ? await boardStore.loadBoard(overrideBoardId)
      : drawingStore.exportSaveData();
    const name = overrideBoardId
      ? boardsRef.current.find((b) => b.id === overrideBoardId)?.name ?? 'Board'
      : currentBoardName;
    if (!data) {
      drawingStore.setError('Add at least one scene to export a slide deck PDF.');
      return;
    }
    const expPresets = drawingStore.exportPresets;
    const { exportScenesPDFBytes } = await import('./engine/pdfExport');
    const bytes = await exportScenesPDFBytes({
      scenes: data.scenes,
      strokes: data.strokes,
      placedImages: data.placedImages,
      fills: data.fills,
      shapes: data.shapes ?? [],
      textLabels: data.textLabels ?? [],
      ...expPresets,
      isDarkMode: drawingStore.exportIsDarkMode,
      isWarmPaper: drawingStore.exportIsWarmPaper,
    });
    if (!bytes) {
      drawingStore.setError('Add at least one scene to export a slide deck PDF.');
      return;
    }
    downloadBlobLocal(new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' }), `${name}-Scenes.pdf`);
  };

  const handleExportSingleScenePDF = async (sceneId?: string) => {
    const data = drawingStore.exportSaveData();
    const activeSceneId = drawingStore.getSnapshot().activeSceneId;
    const targetScene =
      (sceneId ? data.scenes.find((s) => s.id === sceneId) : undefined) ??
      (activeSceneId ? data.scenes.find((s) => s.id === activeSceneId) : undefined) ??
      data.scenes[0];
    if (!targetScene) {
      drawingStore.setError('Add at least one scene to export.');
      return;
    }
    const expPresets = drawingStore.exportPresets;
    const { exportScenesPDFBytes } = await import('./engine/pdfExport');
    const bytes = await exportScenesPDFBytes({
      scenes: [targetScene],
      strokes: data.strokes,
      placedImages: data.placedImages,
      fills: data.fills,
      shapes: data.shapes ?? [],
      textLabels: data.textLabels ?? [],
      ...expPresets,
      isDarkMode: drawingStore.exportIsDarkMode,
      isWarmPaper: drawingStore.exportIsWarmPaper,
    });
    if (!bytes) {
      drawingStore.setError('Could not export scene.');
      return;
    }
    const safeScene = targetScene.name.replace(/\//g, '-');
    downloadBlobLocal(
      new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' }),
      `${currentBoardName}-${safeScene}.pdf`
    );
  };

  const hasMarkdownDoc = state.markdownDocument !== null;

  // Keep mutable UI flags & handlers in a ref so global window listeners stay
  // registered stably across drawing, tool switches, PDF scrolling, and modal toggles.
  const windowListenersRef = useRef({
    showWelcome,
    isTabbedMode,
    showHelp,
    showAbout,
    showSettings,
    showClearConfirm,
    showRenameTissue,
    showImageCaptionModal,
    showSignatureModal,
    showContactSheet,
    showSlideshow,
    showPageOrganizer,
    showPDFInspector,
    showPDFDigitalSignModal,
    showProtectExport,
    showPDFExportOptions,
    hasPendingLockedPDF: pendingLockedPDF !== null,
    showPDFSearch,
    showScenes,
    activePDFSubBar,
    showMore,
    isCustomizing,
    handleExportWB,
    handleOpenFilePicker,
    closeBoard,
    handleOpenPDFInspectorTab,
    handleOpenPDFFind,
    handlePrintCurrentPDF,
    handleRotatePDFPages,
  });
  windowListenersRef.current = {
    showWelcome,
    isTabbedMode,
    showHelp,
    showAbout,
    showSettings,
    showClearConfirm,
    showRenameTissue,
    showImageCaptionModal,
    showSignatureModal,
    showContactSheet,
    showSlideshow,
    showPageOrganizer,
    showPDFInspector,
    showPDFDigitalSignModal,
    showProtectExport,
    showPDFExportOptions,
    hasPendingLockedPDF: pendingLockedPDF !== null,
    showPDFSearch,
    showScenes,
    activePDFSubBar,
    showMore,
    isCustomizing,
    handleExportWB,
    handleOpenFilePicker,
    closeBoard,
    handleOpenPDFInspectorTab,
    handleOpenPDFFind,
    handlePrintCurrentPDF,
    handleRotatePDFPages,
  };

  // Canvas clipboard handling (copy/cut/paste with Tissue Box priority over stale OS images)
  useEffect(() => {
    if (showWelcome || hasMarkdownDoc) return;
    const isEditableTarget = (target: EventTarget | null): boolean =>
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      (target instanceof HTMLElement && target.isContentEditable);

    const onBlur = () => {
      drawingStore.markWindowBlurredForClipboard();
    };
    const onCopy = (e: ClipboardEvent) => {
      if (isEditableTarget(e.target) || drawingStore.getSnapshot().isEditingText) return;
      if (!drawingStore.hasSelection) return;
      const payload = drawingStore.copySelected();
      if (payload && e.clipboardData) {
        e.preventDefault();
        e.clipboardData.setData('text/plain', payload);
      }
    };
    const onCut = (e: ClipboardEvent) => {
      if (isEditableTarget(e.target) || drawingStore.getSnapshot().isEditingText) return;
      if (!drawingStore.hasSelection) return;
      const payload = drawingStore.cutSelected();
      if (payload && e.clipboardData) {
        e.preventDefault();
        e.clipboardData.setData('text/plain', payload);
      }
    };
    const onPaste = async (e: ClipboardEvent) => {
      if (isEditableTarget(e.target) || drawingStore.getSnapshot().isEditingText) return;
      const plain = e.clipboardData?.getData('text/plain') ?? '';
      if (plain.startsWith(TISSUE_BOX_CLIPBOARD_PREFIX)) {
        if (drawingStore.pasteFromSerialized(plain)) {
          e.preventDefault();
          return;
        }
      }
      if (drawingStore.shouldPreferInternalClipboard()) {
        if (drawingStore.pasteInternal()) {
          e.preventDefault();
          return;
        }
      }
      const items = Array.from(e.clipboardData?.items ?? []);
      const imgItem = items.find((it) => it.type.startsWith('image/'));
      if (imgItem) {
        const blob = imgItem.getAsFile();
        if (blob) {
          e.preventDefault();
          await drawingStore.addImageFromBlob(blob);
          return;
        }
      }
      if (drawingStore.pasteInternal()) {
        e.preventDefault();
      }
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('copy', onCopy);
    window.addEventListener('cut', onCut);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('copy', onCopy);
      window.removeEventListener('cut', onCut);
      window.removeEventListener('paste', onPaste);
    };
  }, [showWelcome, hasMarkdownDoc]);

  // Global Ctrl/⌘+, Settings, Ctrl/⌘+Alt+S Toggle Library Sidebar & Ctrl/⌘+Shift+N New Markdown shortcuts
  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      const ctx = windowListenersRef.current;
      if ((e.metaKey || e.ctrlKey) && e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
        if (ctx.isTabbedMode) {
          e.preventDefault();
          setTabbedSidebarVisible((v) => !v);
        }
      } else if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === ',') {
        e.preventDefault();
        setShowSettings((prev) => !prev);
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
        if (!ctx.showWelcome || ctx.isTabbedMode) {
          e.preventDefault();
          void handleCreateMarkdownRef.current();
        }
      } else if (e.key === 'Escape' && ctx.showSettings) {
        e.preventDefault();
        setShowSettings(false);
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, []);

  // Dedicated capture-phase Tab listener to hide/show toolbar cleanly in Web & WebView
  // before browser focus traversal or button handlers consume the Tab keypress.
  useEffect(() => {
    if (showWelcome || hasMarkdownDoc) {
      return;
    }

    const isTypingTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (target.isContentEditable) return true;
      return Boolean(target.closest('[contenteditable="true"], [contenteditable=""]'));
    };

    const onTabCapture = (e: KeyboardEvent) => {
      const isTab = e.key === 'Tab' || e.code === 'Tab' || e.keyCode === 9;
      if (!isTab || e.metaKey || e.ctrlKey || e.altKey) return;
      const ctx = windowListenersRef.current;
      const snap = drawingStore.getSnapshot();
      if (
        ctx.showWelcome ||
        snap.markdownDocument !== null ||
        ctx.showHelp ||
        ctx.showAbout ||
        ctx.showSettings ||
        ctx.showClearConfirm ||
        ctx.showRenameTissue ||
        ctx.showImageCaptionModal ||
        ctx.showSignatureModal ||
        ctx.showContactSheet ||
        ctx.showSlideshow ||
        ctx.showPageOrganizer ||
        ctx.showPDFInspector ||
        ctx.showPDFDigitalSignModal ||
        ctx.showProtectExport ||
        ctx.showPDFExportOptions ||
        ctx.hasPendingLockedPDF ||
        snap.editingShapeLabelId !== null ||
        snap.showCanvasWalkthrough ||
        snap.isEditingText
      ) {
        return;
      }
      const isInsideSidebar = (node: EventTarget | null): boolean =>
        node instanceof HTMLElement &&
        Boolean(node.closest('.tabbed-sidebar, .tabbed-resize-handle, .tabbed-divider-toggle'));
      if (isTypingTarget(e.target) || isTypingTarget(document.activeElement)) return;
      if (isInsideSidebar(e.target) || isInsideSidebar(document.activeElement)) return;

      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;

      const activeEl = document.activeElement;
      if (
        activeEl instanceof HTMLElement &&
        activeEl !== document.body &&
        !isTypingTarget(activeEl)
      ) {
        activeEl.blur();
      }
      drawingStore.toggleToolbarVisibility();
    };

    window.addEventListener('keydown', onTabCapture, { capture: true });
    return () => window.removeEventListener('keydown', onTabCapture, { capture: true });
  }, [showWelcome, hasMarkdownDoc]);

  // Canvas keyboard shortcuts (stable listener reading live store snapshot & UI refs)
  useEffect(() => {
    if (showWelcome || hasMarkdownDoc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const ctx = windowListenersRef.current;
      const snap = drawingStore.getSnapshot();
      if (
        ctx.showWelcome ||
        snap.markdownDocument !== null ||
        ctx.showHelp ||
        ctx.showAbout ||
        ctx.showSettings ||
        ctx.showClearConfirm ||
        ctx.showRenameTissue ||
        ctx.showImageCaptionModal ||
        ctx.showSignatureModal ||
        ctx.showContactSheet ||
        ctx.showSlideshow ||
        ctx.showPageOrganizer ||
        ctx.showPDFInspector ||
        ctx.showPDFDigitalSignModal ||
        ctx.showProtectExport ||
        ctx.showPDFExportOptions ||
        ctx.hasPendingLockedPDF ||
        snap.editingShapeLabelId !== null ||
        snap.showCanvasWalkthrough
      ) {
        return;
      }
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }
      if (
        e.target instanceof HTMLElement &&
        e.target.closest('.tabbed-sidebar, .tabbed-resize-handle, .tabbed-divider-toggle')
      ) {
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      if (mod && !e.altKey) {
        if (key === 'z') {
          e.preventDefault();
          if (e.shiftKey) drawingStore.redo();
          else drawingStore.undo();
          return;
        }
        if (key === 's') {
          e.preventDefault();
          ctx.handleExportWB();
          return;
        }
        if (key === 'o') {
          e.preventDefault();
          void ctx.handleOpenFilePicker();
          return;
        }
        if (key === 'w') {
          e.preventDefault();
          ctx.closeBoard();
          return;
        }
        if (key === 'c') {
          if (!snap.isEditingText && drawingStore.hasSelection) {
            e.preventDefault();
            drawingStore.copySelected();
          }
          return;
        }
        if (key === 'x' && !e.shiftKey) {
          if (!snap.isEditingText && drawingStore.hasSelection) {
            e.preventDefault();
            drawingStore.cutSelected();
          }
          return;
        }
        if (key === 'v' && !e.shiftKey) {
          if (!snap.isEditingText && drawingStore.shouldPreferInternalClipboard()) {
            e.preventDefault();
            drawingStore.pasteInternal();
          }
          return;
        }
        if (key === 'i') {
          e.preventDefault();
          if (snap.pdfDocument) {
            if (ctx.showPDFInspector) {
              setShowPDFInspector(false);
            } else {
              ctx.handleOpenPDFInspectorTab('general');
            }
          } else {
            imageInputRef.current?.click();
          }
          return;
        }
        if (snap.pdfDocument && key === 'k' && e.shiftKey) {
          e.preventDefault();
          setShowPDFDigitalSignModal(true);
          return;
        }
        if (snap.pdfDocument && key === 'f') {
          e.preventDefault();
          ctx.handleOpenPDFFind(false);
          return;
        }
        if (snap.pdfDocument && key === 'd') {
          e.preventDefault();
          drawingStore.toggleBookmarkCurrentPDFPage();
          return;
        }
        if (snap.pdfDocument && key === 'p') {
          e.preventDefault();
          void ctx.handlePrintCurrentPDF();
          return;
        }
        if (snap.pdfDocument && key === 'r') {
          e.preventDefault();
          void ctx.handleRotatePDFPages([snap.currentPDFPageIndex], !e.shiftKey);
          return;
        }
        if (key === '=' || key === '+' || e.code === 'NumpadAdd') {
          if (snap.selectedImageIds.length > 0) {
            e.preventDefault();
            drawingStore.resizeSelectedImages(1.25);
          } else if (snap.pdfDocument) {
            e.preventDefault();
            if (!snap.isPDFZoomLocked) {
              drawingStore.zoomInPDF();
            }
          }
          return;
        }
        if (key === '-' || e.code === 'NumpadSubtract') {
          if (snap.selectedImageIds.length > 0) {
            e.preventDefault();
            drawingStore.resizeSelectedImages(0.8);
          } else if (snap.pdfDocument) {
            e.preventDefault();
            if (!snap.isPDFZoomLocked) {
              drawingStore.zoomOutPDF();
            }
          }
          return;
        }
        if ((key === '0' || e.code === 'Numpad0') && snap.pdfDocument) {
          e.preventDefault();
          if (!snap.isPDFZoomLocked) {
            drawingStore.setPDFZoomMode('free');
          }
          return;
        }
        if (snap.pdfDocument && key === '\\') {
          e.preventDefault();
          setShowPDFSidebar((v) => !v);
          return;
        }
        if (snap.pdfDocument && key === 'g') {
          e.preventDefault();
          if (!snap.isToolbarVisible) {
            drawingStore.toggleToolbarVisible();
          }
          setPdfPageJumpFocusTrigger((n) => n + 1);
          return;
        }
        if (key === '[' || e.code === 'BracketLeft') {
          if (!snap.isEditingText && drawingStore.hasSelection) {
            e.preventDefault();
            drawingStore.sendSelectedToBack();
            return;
          }
          if (snap.pdfDocument) {
            e.preventDefault();
            drawingStore.goBackPDFHistory();
          }
          return;
        }
        if (key === ']' || e.code === 'BracketRight') {
          if (!snap.isEditingText && drawingStore.hasSelection) {
            e.preventDefault();
            drawingStore.bringSelectedToFront();
            return;
          }
          if (snap.pdfDocument) {
            e.preventDefault();
            drawingStore.goForwardPDFHistory();
          }
          return;
        }
        if (snap.pdfDocument && key === 'l') {
          e.preventDefault();
          drawingStore.togglePDFZoomLock();
          return;
        }
        return;
      }

      if (mod && e.altKey && !e.shiftKey) {
        if (!snap.isEditingText && drawingStore.hasSelection) {
          if (key === '[' || e.code === 'BracketLeft') {
            e.preventDefault();
            drawingStore.sendSelectedBackward();
            return;
          }
          if (key === ']' || e.code === 'BracketRight') {
            e.preventDefault();
            drawingStore.bringSelectedForward();
            return;
          }
        }
        return;
      }

      if (!mod && !e.altKey) {
        if (e.key === 'Escape') {
          if (snap.isEditingText) {
            e.preventDefault();
            drawingStore.commitTextEditing();
            return;
          }
          if (ctx.showPDFSearch) {
            setShowPDFSearch(false);
            setPdfSearchQuery('');
            drawingStore.setPDFSearchState([], 0);
            return;
          }
          if (snap.activePDFOverlayTool !== 'none') {
            drawingStore.setActivePDFOverlayTool('none');
            return;
          }
          if (snap.activePDFStickyNoteId) {
            drawingStore.setActivePDFStickyNoteId(null);
            return;
          }
          if (ctx.isCustomizing) {
            setIsCustomizing(false);
            return;
          }
          if (ctx.activePDFSubBar !== 'none') {
            setActivePDFSubBar('none');
            return;
          }
          if (ctx.showScenes) {
            setShowScenes(false);
            return;
          }
          if (ctx.showMore) {
            setShowMore(false);
            return;
          }
          if (
            isSelectionTool(snap.currentTool) &&
            (drawingStore.hasAnySelectionOrLasso || snap.showQuickMenu)
          ) {
            e.preventDefault();
            drawingStore.clearLassoSelection();
            return;
          }
          if (snap.showQuickMenu) {
            drawingStore.setQuickMenu(false);
            return;
          }
        }
        if (e.key === 'Backspace' || e.key === 'Delete') {
          if (drawingStore.hasSelection) {
            e.preventDefault();
            drawingStore.deleteSelected();
          }
          return;
        }
        const selectToolWithMoreOptions = (tool: Tool) => {
          const prevTool = drawingStore.getSnapshot().currentTool;
          drawingStore.selectTool(tool);
          const canonical: Tool = isSelectionTool(tool) ? 'pointer' : tool;
          if (isSelectionTool(prevTool) && isSelectionTool(tool)) {
            setSettingsTool((cur) => (cur && isSelectionTool(cur) ? 'pointer' : cur));
            return;
          }
          const isUnpinned = !snap.pinnedToolbarItems.includes(canonical);
          setSettingsTool(
            canonical !== 'text' && (isUnpinned || snap.appSettings.revealSettingsOnSingleTap)
              ? canonical
              : null
          );
        };
        if (key === 'v' && !e.shiftKey && !snap.isEditingText) {
          selectToolWithMoreOptions('pointer');
          return;
        }
        if (key === 'h' && !e.shiftKey && !snap.isEditingText) {
          ctx.closeBoard();
          return;
        }
        if (key === 'b' && !e.shiftKey && !snap.isEditingText) {
          if (!snap.pdfDocument) {
            drawingStore.cycleCanvasBackground();
          }
          return;
        }
        if (key === 'q' && !e.shiftKey && !snap.isEditingText) {
          if (snap.pdfDocument && !snap.isPDFAnnotationMode) return;
          e.preventDefault();
          setShowScenes(false);
          setActivePDFSubBar('none');
          setShowMore(false);
          setRadialPalette((prev) => {
            if (prev.open) return { ...prev, open: false };
            const pos = lastPointerPosRef.current ?? {
              x: window.innerWidth / 2,
              y: window.innerHeight / 2,
            };
            return { open: true, x: pos.x, y: pos.y, flickGesture: false };
          });
          return;
        }
        if (key === 'p') {
          selectToolWithMoreOptions('pen');
          return;
        }
        if (key === 's') {
          selectToolWithMoreOptions(e.shiftKey ? 'select' : 'sharpie');
          return;
        }
        if (key === 'm' && !e.shiftKey && !snap.isEditingText) {
          selectToolWithMoreOptions('highlighter');
          return;
        }
        if (key === 'f') {
          selectToolWithMoreOptions('fill');
          return;
        }
        if (key === 'r') {
          selectToolWithMoreOptions('shape');
          return;
        }
        if (key === 't') {
          selectToolWithMoreOptions('text');
          return;
        }
        if (key === 'e') {
          selectToolWithMoreOptions('eraser');
          return;
        }
        if (key === 'x' && e.shiftKey) {
          if (!snap.pdfDocument) {
            drawingStore.addScene();
          }
          return;
        }
        if (e.key === ',' && !e.shiftKey) {
          if (snap.pdfDocument) drawingStore.previousPDFPage();
          else drawingStore.goToPreviousScene();
          return;
        }
        if (e.key === '.' && !e.shiftKey) {
          if (snap.pdfDocument) drawingStore.nextPDFPage();
          else drawingStore.goToNextScene();
          return;
        }
        if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
          e.preventDefault();
          if (snap.pdfDocument) {
            if (e.key === 'ArrowLeft' && snap.pdfDocument.scrollMode === 'continuousHorizontal') {
              drawingStore.panViewportBy(220, 0);
            } else {
              drawingStore.previousPDFPage();
            }
          } else if (snap.scenes.length > 1) {
            drawingStore.goToPreviousScene();
          } else {
            drawingStore.panViewportBy(120, 0);
          }
          return;
        }
        if (e.key === 'ArrowRight' || e.key === 'PageDown') {
          e.preventDefault();
          if (snap.pdfDocument) {
            if (e.key === 'ArrowRight' && snap.pdfDocument.scrollMode === 'continuousHorizontal') {
              drawingStore.panViewportBy(-220, 0);
            } else {
              drawingStore.nextPDFPage();
            }
          } else if (snap.scenes.length > 1) {
            drawingStore.goToNextScene();
          } else {
            drawingStore.panViewportBy(-120, 0);
          }
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (snap.pdfDocument) {
            if (
              snap.pdfDocument.scrollMode === 'singlePage' ||
              snap.pdfDocument.scrollMode === 'twoPage' ||
              snap.pdfDocument.scrollMode === 'continuousHorizontal'
            ) {
              drawingStore.previousPDFPage();
            } else {
              drawingStore.panViewportBy(0, 200);
            }
          } else {
            drawingStore.panViewportBy(0, 120);
          }
          return;
        }
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (snap.pdfDocument) {
            if (
              snap.pdfDocument.scrollMode === 'singlePage' ||
              snap.pdfDocument.scrollMode === 'twoPage' ||
              snap.pdfDocument.scrollMode === 'continuousHorizontal'
            ) {
              drawingStore.nextPDFPage();
            } else {
              drawingStore.panViewportBy(0, -200);
            }
          } else {
            drawingStore.panViewportBy(0, -120);
          }
          return;
        }
        if (e.key === 'Home' && snap.pdfDocument) {
          e.preventDefault();
          drawingStore.goToPDFPage(0, undefined, true);
          return;
        }
        if (e.key === 'End' && snap.pdfDocument && snap.pdfDocument.pageSizes.length > 0) {
          e.preventDefault();
          drawingStore.goToPDFPage(snap.pdfDocument.pageSizes.length - 1, undefined, true);
          return;
        }
        if (key === '0' && snap.currentTool === 'eraser') {
          drawingStore.setEraserSettings({ eraseTarget: 'all' });
          return;
        }
        if (/^[1-9]$/.test(key)) {
          const digit = Number(key);
          if (snap.currentTool === 'eraser') {
            if (digit === 1) drawingStore.setEraserSettings({ eraseTarget: 'pen' });
            else if (digit === 2) drawingStore.setEraserSettings({ eraseTarget: 'sharpie' });
            else if (digit === 3) drawingStore.setEraserSettings({ eraseTarget: 'fill' });
            else if (digit === 4) drawingStore.setEraserSettings({ eraseTarget: 'highlighter' });
            return;
          }
          const idx = digit - 1;
          if (snap.currentTool === 'pen') drawingStore.selectPenPreset(idx);
          else if (snap.currentTool === 'sharpie') drawingStore.selectSharpiePreset(idx);
          else if (snap.currentTool === 'highlighter') drawingStore.selectHighlighterPreset(idx);
          else if (snap.currentTool === 'fill') drawingStore.selectFillPreset(idx);
          else if (snap.currentTool === 'shape') drawingStore.selectShapePreset(idx);
          else if (snap.currentTool === 'text') drawingStore.selectTextPreset(idx);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showWelcome, hasMarkdownDoc]);

  return (
    <div
      className={`app-root ${state.appSettings.isDarkMode ? 'theme-dark' : ''}`}
      onPointerMove={(e) => {
        lastPointerPosRef.current = { x: e.clientX, y: e.clientY };
      }}
    >
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        className="sr-only"
        onChange={async (e) => {
          const files = Array.from(e.target.files ?? []);
          for (let i = 0; i < files.length; i++) {
            await drawingStore.addImageFromBlob(files[i], i);
          }
          e.target.value = '';
        }}
      />

      <input
        ref={wbInputRef}
        type="file"
        accept=".wb,.pdf,.md,.markdown,text/markdown,application/pdf,application/octet-stream,application/json"
        className="sr-only"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (file) {
            const low = file.name.toLowerCase();
            if (low.endsWith('.pdf') || file.type === 'application/pdf') {
              await handleImportPDFFile(file);
            } else if (low.endsWith('.md') || low.endsWith('.markdown') || file.type === 'text/markdown') {
              await handleImportMarkdownFile(file);
            } else {
              await handleImportWBFile(file);
            }
          }
          e.target.value = '';
        }}
      />

      {isResolvingInitialUrl ? null : !isTabbedMode && showWelcome ? (
        <WelcomeScreen
          boards={boards}
          folders={folders}
          trashedBoards={trashedBoards}
          thumbnails={thumbnails}
          viewMode={viewMode}
          onChangeViewMode={handleChangeViewMode}
          themeMode={state.appSettings.themeMode}
          onCycleThemeMode={() => drawingStore.cycleThemeMode()}
          onCreateBoard={(folderId) => createBoard(folderId)}
          onCreateMarkdown={(folderId) => void handleCreateMarkdown(folderId)}
          onOpenBoard={(id) => openBoard(id)}
          onOpenWBFile={() => void handleOpenFilePicker()}
          onDropFiles={(dt, folderId) => handleDropExternalFiles(dt, { folderId })}
          onRenameBoard={renameBoard}
          onTogglePinBoard={togglePinBoard}
          onMoveBoardToFolder={moveBoardToFolder}
          onExportBoardPNG={(id) => handleExportPNG(id)}
          onExportBoardJPEG={(id) => handleExportJPEG(id)}
          onExportBoardPDF={(id) => handleExportPDF(id)}
          onExportBoardScenesPDF={(id) => handleExportScenesPDF(id)}
          onExportBoardMarkdown={(id) => void handleExportBoardMarkdown(id)}
          onExportBoardHTML={(id) => void handleExportBoardHTML(id)}
          onExportBoardWB={(id) => handleExportWB(id)}
          onTrashBoard={trashBoard}
          onRestoreTrash={(tid) => void restoreTrash(tid)}
          onPermanentDeleteTrash={permDeleteTrash}
          onEmptyTrash={emptyTrash}
          onCreateFolder={createFolder}
          onRenameFolder={renameFolder}
          onDeleteFolder={deleteFolder}
          onShowHelp={() => setShowHelp(true)}
          onShowAbout={() => setShowAbout(true)}
          onShowSettings={() => setShowSettings(true)}
        />
      ) : (() => {
        const selectedTrashEntry = selectedTrashId
          ? trashedBoards.find((t) => t.id === selectedTrashId) ?? null
          : null;

        const renderWorkspaceDetail = () => {
          if (isTabbedMode && selectedTrashEntry) {
            return (
              <TabbedTrashDetail
                entry={selectedTrashEntry}
                onRestore={() => void restoreTrash(selectedTrashEntry.id, true)}
                onDeletePermanently={() => void permDeleteTrash(selectedTrashEntry.id)}
              />
            );
          }
          if (isTabbedMode && (showWelcome || !currentBoardId)) {
            return (
              <TabbedEmptyDetail
                hasBoards={boards.length > 0}
                onCreateBoard={() => void createBoard(undefined)}
                onCreateMarkdown={() => void handleCreateMarkdown(undefined)}
                onOpenFile={() => void handleOpenFilePicker()}
              />
            );
          }
          if (state.markdownDocument && activeDocumentLocationKey) {
            return (
              <Suspense fallback={null}>
                <MarkdownWorkspace
                  key={workspaceSessionKey}
                  boardId={activeDocumentLocationKey}
                  boardName={currentBoardName}
                  document={state.markdownDocument}
                  isDarkMode={state.appSettings.isDarkMode}
                  doubleClickToEdit={state.appSettings.markdownDoubleClickToEdit !== false}
                  isStandaloneExternal={isStandaloneExternalSession}
                  onClose={() => closeBoard()}
                  onExportWB={() => void handleExportWB()}
                  onOpenFilePicker={() => void handleOpenFilePicker()}
                  onRenameBoard={() => {
                    if (currentBoardId) setShowRenameTissue(true);
                  }}
                />
              </Suspense>
            );
          }
          return (
            <>
          <div className="canvas-workspace-shell">
            {state.pdfDocument && showPDFSidebar && (
              <PDFSidebar
                outline={pdfOutline}
                outlineLoading={pdfOutlineLoading}
                searchQuery={pdfSearchQuery}
                onClose={() => setShowPDFSidebar(false)}
                onOpenFind={() => handleOpenPDFFind(false)}
              />
            )}

            <div className="canvas-workspace-pane">
              <CanvasStage
                key={workspaceSessionKey}
                boardId={activeDocumentLocationKey}
                showPDFSidebar={showPDFSidebar}
                onAutoCollapsePDFSidebar={() => setShowPDFSidebar(false)}
                onBeginDraw={() => {
                  if (
                    state.pdfDocument ||
                    state.appSettings.autoHideToolOptionsOnDraw !== false
                  ) {
                    setSettingsTool(null);
                  }
                  setShowScenes(false);
                  setActivePDFSubBar('none');
                  setShowMore(false);
                  setRadialPalette((p) => (p.open ? { ...p, open: false } : p));
                }}
                onEditImageCaption={() => setShowImageCaptionModal(true)}
                onDropFiles={(dt, dropPt) =>
                  handleDropExternalFiles(dt, { canvasDropPoint: dropPt })
                }
                onOpenRadialPalette={(pos) => {
                  if (state.pdfDocument && !state.isPDFAnnotationMode) return;
                  setShowScenes(false);
                  setActivePDFSubBar('none');
                  setShowMore(false);
                  setRadialPalette({
                    open: true,
                    x: pos.x,
                    y: pos.y,
                    flickGesture: Boolean(pos.flickGesture),
                  });
                }}
              />

              {state.isToolbarVisible && !state.isToolbarTucked && (
                <div className={`toolbar-overlay dock-${state.appSettings.toolbarDockEdge}`}>
                  <Toolbar
                    settingsTool={settingsTool}
                    setSettingsTool={setSettingsTool}
                    showScenes={showScenes}
                    setShowScenes={setShowScenes}
                    showPDFSidebar={showPDFSidebar}
                    onTogglePDFSidebar={() => setShowPDFSidebar((v) => !v)}
                    activePDFSubBar={activePDFSubBar}
                    onTogglePDFSubBar={handleTogglePDFSubBar}
                    onClosePDFSubBar={() => setActivePDFSubBar('none')}
                    onTogglePDFAnnotate={handleTogglePDFAnnotate}
                    pageJumpFocusTrigger={pdfPageJumpFocusTrigger}
                    showPDFSearch={showPDFSearch}
                    onOpenPDFSearch={() => handleOpenPDFFind(true)}
                    onOpenSignatureModal={() => setShowSignatureModal(true)}
                    onOpenPageOrganizer={() => setShowPageOrganizer(true)}
                    onOpenSlideshow={() => setShowSlideshow(true)}
                    onRotateCurrentPage={() => void handleRotatePDFPages([state.currentPDFPageIndex], true)}
                    onOpenInspector={() => handleOpenPDFInspectorTab('general')}
                    pdfSignatureStatus={pdfSignatureReport?.overallStatus ?? null}
                    pdfSignatureCount={pdfSignatureReport?.signatures.length ?? 0}
                    onOpenDigitalSignatures={() => handleOpenPDFInspectorTab('signatures')}
                    onOpenDigitalSignModal={() => setShowPDFDigitalSignModal(true)}
                    onPrintPDF={() => void handlePrintCurrentPDF()}
                    onOpenExportOptions={() => setShowPDFExportOptions(true)}
                    showMore={showMore}
                    setShowMore={setShowMore}
                    isCustomizing={isCustomizing}
                    setIsCustomizing={setIsCustomizing}
                    hasActiveBoard={currentBoardId !== null}
                    onHome={closeBoard}
                    onImportImage={() => imageInputRef.current?.click()}
                    onOpenWB={() => void handleOpenFilePicker()}
                    onExportWB={() => handleExportWB()}
                    onExportPNG={() => handleExportPNG()}
                    onExportJPEG={() => handleExportJPEG()}
                    onExportPDF={() => handleExportPDF()}
                    onRenameTissue={() => setShowRenameTissue(true)}
                    onClearConfirm={() => setShowClearConfirm(true)}
                    onShowHelp={() => setShowHelp(true)}
                    onShowAbout={() => setShowAbout(true)}
                    onShowSettings={() => openSettingsTab('appearance')}
                    onShowToolbarSettings={() => openSettingsTab('toolbar')}
                  />

                  {state.pdfDocument &&
                    !isCustomizing &&
                    showPDFSearch &&
                    activePDFSubBar === 'none' &&
                    !state.isPDFAnnotationMode && (
                      <Suspense fallback={null}>
                        <PDFSearchBar
                          query={pdfSearchQuery}
                          matchCount={state.pdfSearchMatchCount}
                          activeMatchIndex={state.pdfActiveSearchMatchIndex}
                          isSearching={isPDFSearching}
                          focusTrigger={pdfSearchFocusTrigger}
                          onQueryChange={setPdfSearchQuery}
                          onNext={() => drawingStore.nextPDFSearchMatch()}
                          onPrev={() => drawingStore.prevPDFSearchMatch()}
                          onClose={() => {
                            setShowPDFSearch(false);
                            setPdfSearchQuery('');
                            drawingStore.setPDFSearchState([], 0);
                          }}
                        />
                      </Suspense>
                    )}

                  {!isCustomizing &&
                    (!state.pdfDocument ||
                      (state.isPDFAnnotationMode &&
                        activePDFSubBar === 'none' &&
                        !showPDFSearch)) && (
                      <SelectionPill mode="docked" onEditImageCaption={() => setShowImageCaptionModal(true)} />
                    )}
                  {!isCustomizing &&
                    (!state.pdfDocument ||
                      (state.isPDFAnnotationMode &&
                        activePDFSubBar === 'none' &&
                        !showPDFSearch)) &&
                    !(
                      isSelectionTool(state.currentTool) &&
                      state.hasAnySelection &&
                      !state.isEditingText
                    ) &&
                    settingsTool &&
                    settingsTool !== 'text' && (
                      <ToolSettingsPill tool={settingsTool} />
                    )}
                  {showScenes && !isCustomizing && !state.pdfDocument && (
                    <ScenesPopover
                      onClose={() => setShowScenes(false)}
                      onExportActiveScenePDF={(sceneId) => handleExportSingleScenePDF(sceneId)}
                      onExportScenesPDF={() => handleExportScenesPDF()}
                    />
                  )}
                </div>
              )}

              {state.isToolbarVisible && state.isToolbarTucked && (() => {
                const activeTool = state.currentTool;
                const toolIconMap: Record<Tool, IconName> = {
                  pen: 'pen',
                  sharpie: 'sharpie',
                  highlighter: 'highlighter',
                  fill: 'fill',
                  shape: 'shape',
                  text: 'text',
                  eraser: 'eraser',
                  pointer: 'pointer',
                  select: 'select',
                };
                const colorTool =
                  activeTool === 'pen'
                    ? drawingStore.activePenColor
                    : activeTool === 'sharpie'
                    ? drawingStore.activeSharpieColor
                    : activeTool === 'highlighter'
                    ? drawingStore.activeHighlighterColor
                    : activeTool === 'fill'
                    ? drawingStore.activeFillColor
                    : activeTool === 'shape'
                    ? drawingStore.activeShapeColor
                    : activeTool === 'text'
                    ? drawingStore.activeTextColor
                    : null;
                const displayColorTool = (() => {
                  if (!colorTool) return null;
                  const lum = 0.299 * colorTool.r + 0.587 * colorTool.g + 0.114 * colorTool.b;
                  const sat =
                    Math.max(colorTool.r, colorTool.g, colorTool.b) -
                    Math.min(colorTool.r, colorTool.g, colorTool.b);
                  if (!state.appSettings.isDarkMode && lum > 0.72) {
                    const targetLum = sat < 0.18 ? 0.45 : 0.62;
                    const scale = Math.min(1, targetLum / Math.max(lum, 0.01));
                    return {
                      ...colorTool,
                      r: colorTool.r * scale,
                      g: colorTool.g * scale,
                      b: colorTool.b * scale,
                    };
                  }
                  if (state.appSettings.isDarkMode && lum < 0.22) {
                    const t = (0.38 - lum) / Math.max(1 - lum, 0.01);
                    return {
                      ...colorTool,
                      r: colorTool.r + (1 - colorTool.r) * t,
                      g: colorTool.g + (1 - colorTool.g) * t,
                      b: colorTool.b + (1 - colorTool.b) * t,
                    };
                  }
                  return colorTool;
                })();
                const isEraserFiltered =
                  activeTool === 'eraser' && state.eraserSettings.eraseTarget !== 'all';

                return (
                  <button
                    type="button"
                    className={`glass-capsule toolbar-untuck-pill dock-${state.appSettings.toolbarDockEdge}`}
                    aria-label="Show Toolbar"
                    title="Show Toolbar"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => drawingStore.setToolbarTucked(false)}
                  >
                    <span
                      className="toolbar-untuck-tool-icon"
                      style={displayColorTool ? { color: colorToCss(displayColorTool) } : undefined}
                    >
                      <Icon name={toolIconMap[activeTool]} size={13} />
                      {isEraserFiltered && <span className="toolbar-eraser-filter-dot tiny" />}
                    </span>
                    <Icon
                      name={
                        state.appSettings.toolbarDockEdge === 'top'
                          ? 'chevronDown'
                          : state.appSettings.toolbarDockEdge === 'bottom'
                          ? 'chevronUp'
                          : state.appSettings.toolbarDockEdge === 'left'
                          ? 'chevronRight'
                          : 'chevronLeft'
                      }
                      size={14}
                    />
                  </button>
                );
              })()}

              {state.pdfDocument &&
                state.showPDFJumpHistoryPill &&
                (state.pdfBackStackLength > 0 || state.pdfForwardStackLength > 0) && (
                  <PDFReturnPill outline={pdfOutline} />
                )}

              <ZoomIndicatorPill showWelcome={showWelcome} />
            </div>
          </div>

          <RadialPalette
            open={radialPalette.open}
            anchor={{ x: radialPalette.x, y: radialPalette.y }}
            flickGesture={radialPalette.flickGesture}
            onOpenScenes={() => setShowScenes(true)}
            onClose={() => setRadialPalette((p) => (p.open ? { ...p, open: false, flickGesture: false } : p))}
          />

          {state.isToolbarVisible && <QuickSelectionMenu />}

          <Suspense fallback={null}>
            {state.pdfDocument && showSignatureModal && (
              <SignatureModal
                onSelectSignature={(sig: SavedSignature) => {
                  drawingStore.insertSavedSignature(sig);
                  setShowSignatureModal(false);
                }}
                onClose={() => setShowSignatureModal(false)}
              />
            )}

            {state.pdfDocument && showContactSheet && (
              <PDFContactSheet
                pdfDocument={state.pdfDocument}
                currentPageIndex={state.currentPDFPageIndex}
                onSelectPage={(idx) => {
                  drawingStore.goToPDFPage(idx, undefined, true);
                  setShowContactSheet(false);
                }}
                onToggleBookmark={(idx) => {
                  const existing = (state.pdfDocument?.bookmarks ?? []).find((b) => b.pageIndex === idx);
                  if (existing) drawingStore.deletePDFBookmark(existing.id);
                  else drawingStore.addPDFBookmark(idx, `Page ${idx + 1}`);
                }}
                onOrganizePages={() => {
                  setShowContactSheet(false);
                  setShowPageOrganizer(true);
                }}
                onClose={() => setShowContactSheet(false)}
              />
            )}

            {state.pdfDocument && showSlideshow && (() => {
              const snap = drawingStore.getSnapshot();
              return (
                <PDFSlideshow
                  pdfDocument={state.pdfDocument}
                  initialPageIndex={state.currentPDFPageIndex}
                  strokes={snap.strokes}
                  fills={snap.fills}
                  shapes={snap.shapes}
                  textLabels={snap.textLabels}
                  placedImages={snap.placedImages}
                  penPresets={drawingStore.exportPresets.penPresets}
                  sharpiePresets={drawingStore.exportPresets.sharpiePresets}
                  highlighterPresets={drawingStore.exportPresets.highlighterPresets}
                  fillPresets={drawingStore.exportPresets.fillPresets}
                  shapePresets={drawingStore.exportPresets.shapePresets}
                  textPresets={drawingStore.exportPresets.textPresets}
                  onPageChange={handleSlideshowPageChange}
                  onClose={handleCloseSlideshow}
                />
              );
            })()}

            {state.pdfDocument && showPageOrganizer && (
              <PDFPageOrganizer
                pdfDocument={state.pdfDocument}
                currentPageIndex={state.currentPDFPageIndex}
                boardName={currentBoardName}
                onRotate={handleRotatePDFPages}
                onDelete={handleDeletePDFPages}
                onReorder={handleReorderPDFPages}
                onInsertBlank={handleInsertBlankPDFPage}
                onMergePDF={handleMergeOtherPDF}
                onExtractPages={handleExtractSelectedPDFPages}
                onCropPages={handleCropPDFPages}
                onSelectPage={(idx) => {
                  drawingStore.goToPDFPage(idx, undefined, true);
                  setShowPageOrganizer(false);
                }}
                onClose={() => setShowPageOrganizer(false)}
              />
            )}

            {state.pdfDocument &&
              pdfSignatureReport &&
              pdfSignatureReport.signatures.length > 0 &&
              !isPDFSigBannerDismissed && (
                <PDFDigitalSignatureBanner
                  report={pdfSignatureReport}
                  dockEdge={state.appSettings.toolbarDockEdge}
                  onInspectSignatures={() => handleOpenPDFInspectorTab('signatures')}
                  onSignPDF={() => setShowPDFDigitalSignModal(true)}
                  onDismiss={() => setIsPDFSigBannerDismissed(true)}
                />
              )}

            {state.pdfDocument && showPDFInspector && (
              <PDFInspectorModal
                documentName={currentBoardName}
                info={pdfInspectorInfo}
                loading={pdfInspectorLoading}
                initialTab={pdfInspectorInitialTab}
                signatureReport={pdfSignatureReport}
                verifyingSignatures={isVerifyingPDFSignatures}
                counts={{
                  strokes: drawingStore.getSnapshot().strokes.length,
                  markups: state.pdfDocument.textMarkups?.length ?? 0,
                  stickyNotes: state.pdfDocument.stickyNotes?.length ?? 0,
                  bookmarks: state.pdfDocument.bookmarks?.length ?? 0,
                  redactions: state.pdfDocument.redactions?.length ?? 0,
                  formFields: state.pdfDocument.formFields?.length ?? 0,
                }}
                onSaveMetadata={(meta) => drawingStore.updatePDFMetadata(meta)}
                onOpenProtectExport={() => {
                  setShowPDFInspector(false);
                  setShowProtectExport(true);
                }}
                onReverifySignatures={() => setPdfSigVerifyNonce((n) => n + 1)}
                onTrustCertificate={(derB64, label) => void handleTrustSignatureCertificate(derB64, label)}
                onRemoveTrustedRoot={() => setPdfSigVerifyNonce((n) => n + 1)}
                onToggleBuiltInCCA={() => setPdfSigVerifyNonce((n) => n + 1)}
                onJumpToPage={(idx) => {
                  setShowPDFInspector(false);
                  drawingStore.goToPDFPage(idx, undefined, true);
                }}
                onOpenDigitalSign={() => {
                  setShowPDFInspector(false);
                  setShowPDFDigitalSignModal(true);
                }}
                onClose={() => setShowPDFInspector(false)}
              />
            )}

            {state.pdfDocument && showPDFDigitalSignModal && (() => {
              const snap = drawingStore.getSnapshot();
              return (
                <PDFDigitalSignModal
                  documentName={currentBoardName}
                  pageCount={state.pdfDocument.pageSizes.length}
                  currentPageIndex={state.currentPDFPageIndex}
                  unsignedFields={pdfSignatureReport?.unsignedFields ?? []}
                  hasUnsavedCanvasAnnotations={
                    snap.strokes.length > 0 ||
                    snap.placedImages.length > 0 ||
                    snap.fills.length > 0 ||
                    snap.shapes.length > 0 ||
                    snap.textLabels.length > 0 ||
                    (state.pdfDocument.textMarkups?.length ?? 0) > 0 ||
                    (state.pdfDocument.stickyNotes?.length ?? 0) > 0 ||
                    (state.pdfDocument.redactions?.length ?? 0) > 0 ||
                    (state.pdfDocument.formFields?.length ?? 0) > 0
                  }
                  hasExistingDigitalSignatures={(pdfSignatureReport?.signatures.length ?? 0) > 0}
                  onPerformSign={handlePerformDigitalSign}
                  onClose={() => setShowPDFDigitalSignModal(false)}
                />
              );
            })()}

            {state.pdfDocument && showProtectExport && (
              <PDFProtectExportModal
                onConfirm={(opts) => void handleProtectAndExportPDF(opts)}
                onCancel={() => setShowProtectExport(false)}
              />
            )}

            {state.pdfDocument && showPDFExportOptions && (() => {
              const redactions = state.pdfDocument.redactions ?? [];
              const redactedPages = new Set(redactions.map((r) => r.pageIndex)).size;
              const approxBaseBytes = Math.round((state.pdfDocument.pdfDataBase64.length * 3) / 4);
              return (
                <PDFExportOptionsModal
                  documentTitle={currentBoardName}
                  pageCount={state.pdfDocument.pageSizes.length}
                  baseByteCount={approxBaseBytes}
                  redactionCount={redactions.length}
                  redactedPageCount={redactedPages}
                  isExporting={isExportingFilteredPDF}
                  isPrinting={isPrintingPDF}
                  statusMessage={exportStatusMessage}
                  onExport={(filter, bake) => handleExportFilteredPDF(filter, bake)}
                  onPrint={() => handlePrintCurrentPDF()}
                  onClose={() => setShowPDFExportOptions(false)}
                />
              );
            })()}
          </Suspense>
            </>
          );
        };

        if (!isTabbedMode) {
          return renderWorkspaceDetail();
        }

        const sidebarNode = (
          <TabbedSidebar
            boards={boards}
            folders={folders}
            trashedBoards={trashedBoards}
            activeBoardId={showWelcome ? null : currentBoardId}
            selectedTrashId={selectedTrashId}
            viewMode={viewMode}
            onChangeViewMode={handleChangeViewMode}
            themeMode={state.appSettings.themeMode}
            onCycleThemeMode={() => drawingStore.cycleThemeMode()}
            onSelectBoard={(id) => {
              if (currentBoardId === id && !showWelcome && selectedTrashId === null) {
                if (isNarrowTabbedViewport) setTabbedSidebarVisible(false);
                return;
              }
              void openBoard(id, true);
            }}
            onOpenBoardInDedicatedWindow={(id) => void openBoardInDedicatedWindow(id)}
            onSelectTrash={(entry) => {
              drawingStore.flushAutoSave();
              setSelectedTrashId(entry.id);
              setShowWelcome(true);
              if (isNarrowTabbedViewport) setTabbedSidebarVisible(false);
            }}
            onCreateBoard={(folderId) => void createBoard(folderId)}
            onCreateMarkdown={(folderId) => void handleCreateMarkdown(folderId)}
            onOpenWBFile={() => void handleOpenFilePicker()}
            onDropFiles={(dt, folderId) => handleDropExternalFiles(dt, { folderId })}
            onRenameBoard={renameBoard}
            onTogglePinBoard={togglePinBoard}
            onMoveBoardToFolder={moveBoardToFolder}
            onExportBoardPNG={(id) => handleExportPNG(id)}
            onExportBoardJPEG={(id) => handleExportJPEG(id)}
            onExportBoardPDF={(id) => handleExportPDF(id)}
            onExportBoardScenesPDF={(id) => handleExportScenesPDF(id)}
            onExportBoardMarkdown={(id) => void handleExportBoardMarkdown(id)}
            onExportBoardHTML={(id) => void handleExportBoardHTML(id)}
            onExportBoardWB={(id) => handleExportWB(id)}
            onTrashBoard={trashBoard}
            onRestoreTrash={(tid) => void restoreTrash(tid, true)}
            onPermanentDeleteTrash={permDeleteTrash}
            onEmptyTrash={emptyTrash}
            onCreateFolder={createFolder}
            onRenameFolder={renameFolder}
            onDeleteFolder={deleteFolder}
            onShowHelp={() => setShowHelp(true)}
            onShowAbout={() => setShowAbout(true)}
            onShowSettings={() => setShowSettings(true)}
            width={tabbedSidebarWidth}
            isOverlay={isNarrowTabbedViewport}
            swipeLeftAction={state.appSettings.tabbedSwipeLeftAction}
            swipeLeftSecondaryAction={state.appSettings.tabbedSwipeLeftSecondaryAction}
            swipeRightAction={state.appSettings.tabbedSwipeRightAction}
            swipeRightSecondaryAction={state.appSettings.tabbedSwipeRightSecondaryAction}
          />
        );

        return (
          <div className="tabbed-shell">
            {tabbedSidebarVisible &&
              (isNarrowTabbedViewport ? (
                <>
                  <div
                    className="tabbed-overlay-backdrop"
                    aria-hidden="true"
                    onClick={() => setTabbedSidebarVisible(false)}
                  />
                  {sidebarNode}
                  <button
                    type="button"
                    className="tabbed-divider-toggle is-overlay"
                    title="Hide Library Sidebar"
                    aria-label="Hide Library Sidebar"
                    aria-expanded={true}
                    onClick={() => setTabbedSidebarVisible(false)}
                  >
                    <Icon name="chevronLeft" size={12} />
                  </button>
                </>
              ) : (
                <>
                  {sidebarNode}
                  <TabbedSidebarResizeHandle
                    width={tabbedSidebarWidth}
                    onChangeWidth={handleChangeTabbedSidebarWidth}
                    onCommitWidth={handleCommitTabbedSidebarWidth}
                    onToggleSidebar={() => setTabbedSidebarVisible(false)}
                  />
                </>
              ))}
            <main className="tabbed-detail-pane" aria-label="Document workspace">
              {renderWorkspaceDetail()}
              {!tabbedSidebarVisible && (
                <TabbedCollapsedSidebarToggle
                  onShowSidebar={() => setTabbedSidebarVisible(true)}
                />
              )}
            </main>
          </div>
        );
      })()}

      {showHelp && (
        <HelpModal
          onClose={() => setShowHelp(false)}
          onStartWalkthrough={() => drawingStore.startWalkthroughFromHelp(showWelcome)}
        />
      )}
      {showAbout && <AboutModal onClose={() => setShowAbout(false)} />}
      {showSettings && (
        <Suspense fallback={null}>
          <SettingsModal
            initialTab={settingsInitialTab}
            onClose={() => setShowSettings(false)}
          />
        </Suspense>
      )}

      {!isResolvingInitialUrl && !isTabbedMode && showWelcome && state.showWelcomeWalkthrough && (
        <Suspense fallback={null}>
          <WalkthroughOverlay
            mode="welcome"
            stepIndex={state.welcomeWalkthroughStep}
            onStepChange={(next) => drawingStore.setWelcomeWalkthroughStep(next)}
            onSkip={() => drawingStore.skipWelcomeWalkthrough()}
            onFinish={handleFinishWelcomeWalkthrough}
          />
        </Suspense>
      )}

      {!isResolvingInitialUrl && !showWelcome && !state.markdownDocument && state.showCanvasWalkthrough && (
        <Suspense fallback={null}>
          <WalkthroughOverlay
            mode="canvas"
            stepIndex={state.canvasWalkthroughStep}
            onStepChange={(next) => drawingStore.setCanvasWalkthroughStep(next)}
            onSkip={() => drawingStore.completeCanvasWalkthrough()}
            onFinish={() => drawingStore.completeCanvasWalkthrough()}
          />
        </Suspense>
      )}

      {showClearConfirm && (
        <ConfirmModal
          title={state.pdfDocument ? 'Clear Annotations?' : 'Clear Canvas?'}
          message={
            state.pdfDocument
              ? 'This will remove all annotations on this PDF while keeping the original PDF pages intact (undoable with Ctrl/⌘Z).'
              : 'This will permanently remove all strokes, fills, and images from this board (undoable with Ctrl/⌘Z).'
          }
          confirmLabel="Clear"
          onConfirm={() => {
            drawingStore.clearCanvas();
            setShowClearConfirm(false);
          }}
          onCancel={() => setShowClearConfirm(false)}
        />
      )}

      {showRenameTissue && currentBoardId && (
        <PromptModal
          title={state.markdownDocument ? 'Rename Markdown Document' : 'Rename Board'}
          placeholder={state.markdownDocument ? 'Document name' : 'Board name'}
          initialValue={currentBoardName}
          submitLabel="Rename"
          onSubmit={(name) => {
            renameBoard(currentBoardId, name);
            setShowRenameTissue(false);
          }}
          onCancel={() => setShowRenameTissue(false)}
        />
      )}

      {showImageCaptionModal && (
        <PromptModal
          title="Image Caption"
          placeholder="Caption (leave empty to remove)"
          initialValue={drawingStore.selectedImageCaption}
          submitLabel="Save"
          allowEmpty
          onSubmit={(caption) => {
            drawingStore.setSelectedImagesCaption(caption);
            setShowImageCaptionModal(false);
          }}
          onCancel={() => setShowImageCaptionModal(false)}
        />
      )}

      {state.editingShapeLabelId !== null && (() => {
        const editingShape = drawingStore
          .getSnapshot()
          .shapes.find((s) => s.id === state.editingShapeLabelId);
        const isConnector = editingShape ? isLineLikeShape(editingShape.kind) : false;
        return (
          <PromptModal
            key={state.editingShapeLabelId}
            title={isConnector ? 'Connector Label' : 'Shape Label'}
            placeholder="Label (leave empty to remove)"
            initialValue={drawingStore.selectedShapeLabel}
            submitLabel="Save"
            allowEmpty
            onSubmit={(label) => {
              drawingStore.setShapeLabel(state.editingShapeLabelId!, label);
            }}
            onCancel={() => drawingStore.closeShapeLabelEditor()}
          />
        );
      })()}

      {pendingLockedPDF && (
        <Suspense fallback={null}>
          <PDFPasswordUnlockModal
            documentName={pendingLockedPDF.fileName}
            errorMessage={pdfUnlockError}
            isUnlocking={isUnlockingPDF}
            onUnlock={(pw) => void handleUnlockPendingPDF(pw)}
            onCancel={() => {
              const wasExternal = Boolean(pendingLockedPDF.isExternalLaunch);
              setPendingLockedPDF(null);
              setPdfUnlockError(null);
              setIsUnlockingPDF(false);
              if (wasExternal && isStandaloneExternalSessionRef.current && !currentBoardIdRef.current && !pendingExternalFileRef.current) {
                closeBoard(false);
              }
            }}
          />
        </Suspense>
      )}

      {state.lastErrorMessage && (
        <div className="glass-capsule error-toast">
          <span>{state.lastErrorMessage}</span>
          <button
            type="button"
            className="row-icon-btn"
            onClick={() => drawingStore.setError(null)}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      )}

      {!state.lastErrorMessage &&
        desktopUpdateStatus &&
        (desktopUpdateStatus.state === 'downloaded' ||
          desktopUpdateStatus.state === 'available') &&
        updateToastDismissedVersion !== (desktopUpdateStatus.version ?? 'latest') && (() => {
          const desktop = getDesktopBridge();
          if (!desktop) return null;
          const isReady = desktopUpdateStatus.state === 'downloaded';
          const verLabel = desktopUpdateStatus.version ? `v${desktopUpdateStatus.version}` : 'new version';
          return (
            <div className="glass-capsule update-toast" role="status" aria-live="polite">
              <Icon name="download" size={14} className="update-toast-icon" />
              <span>
                {isReady
                  ? `Whiteboard ${verLabel} is ready to install.`
                  : `Whiteboard ${verLabel} is available.`}
              </span>
              {isReady ? (
                <button
                  type="button"
                  className="accent-chip-btn"
                  onClick={() => void desktop.quitAndInstallUpdate()}
                >
                  Restart &amp; Update
                </button>
              ) : (
                <button
                  type="button"
                  className="accent-chip-btn"
                  onClick={() => void desktop.downloadUpdate()}
                >
                  Download
                </button>
              )}
              <button
                type="button"
                className="row-icon-btn"
                title="Dismiss"
                onClick={() =>
                  setUpdateToastDismissedVersion(desktopUpdateStatus.version ?? 'latest')
                }
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          );
        })()}

      {isExternalFileDragActive && (
        <div className="window-file-drop-overlay" aria-hidden="true">
          <div className="window-file-drop-frame">
            <div className="glass-surface window-file-drop-pill">
              <Icon name="upload" size={20} />
              <div className="window-file-drop-copy">
                <div className="window-file-drop-title">Drop files to open</div>
                <div className="window-file-drop-subtitle">
                  {!showWelcome && currentBoardId && selectedTrashId === null && !state.markdownDocument
                    ? 'Supports .wb, .pdf, .md, and images onto canvas'
                    : 'Supports .wb, .pdf, and .md files'}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <FastTooltipLayer />
    </div>
  );
};

export default App;
