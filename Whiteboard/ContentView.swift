import SwiftUI
import UniformTypeIdentifiers
#if os(macOS)
import AppKit
#endif
#if os(iOS)
import PhotosUI
import UIKit
#endif

struct ContentView: View {
    @Environment(DrawingModel.self) var model
    #if os(macOS)
    @Environment(UpdateManager.self) var updater
    #endif
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var systemColorScheme
    @Environment(\.openWindow) private var openWindow
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif
    @Environment(\.preferredPencilSqueezeAction) private var preferredPencilSqueezeAction
    @Environment(\.preferredPencilDoubleTapAction) private var preferredPencilDoubleTapAction
    @AppStorage("viewMode") private var viewModeRaw: String = WelcomeView.ViewMode.list.rawValue
    @AppStorage("tabbedLastBoardId") private var tabbedLastBoardId: String = ""
    @State private var settingsTool: Tool?
    @State private var showScenes: Bool = false
    @State private var activePDFSubBar: ActivePDFSubBar = .none
    @State private var isEditingPDFPageNumber: Bool = false
    @State private var pdfPageNumberDraft: String = ""
    @FocusState private var isPDFPageNumberFocused: Bool
    @State private var isCustomizingToolbar: Bool = false
    @State private var toolbarDropTargeted: Bool = false
    @State private var renamingSceneId: UUID?
    @State private var renameSceneText: String = ""
    @State private var showImporter = false
    @State private var showImageImporter = false
    #if os(iOS)
    @State private var showPhotosPicker = false
    @State private var selectedPhotoItems: [PhotosPickerItem] = []
    @State private var dictionarySheetTerm: DictionaryLookupSheetTerm? = nil
    #endif
    @State private var showingExporter = false
    @State private var showSettingsSidebar = false
    @State private var windowWidth: CGFloat = 1120
    @State private var windowHeight: CGFloat = 700
    @State private var showRenameTissue = false
    @State private var renameTissueText = ""
    @State private var showImageCaptionPrompt = false
    @State private var imageCaptionText = ""
    @State private var showShapeLabelPrompt = false
    @State private var shapeLabelText = ""
    @State private var shapeLabelTargetId: UUID? = nil
    @State private var exportFormat: ExportFormat = .wb
    @State private var exportSceneTarget: CanvasScene? = nil
    @State private var exportData: Data?
    @State private var exportName = "Untitled"
    @State private var exportType: UTType = .data
    @State private var isRootFileDragTargeted = false
    @State private var isCanvasFileDragTargeted = false
    @State private var isMarkdownFileDragTargeted = false
    @State private var selectionCustomColor: Color = .accentColor
    @State private var boardLoadRequestToken: UInt64 = 0
    @State private var exportRequestToken: UInt64 = 0
    @State private var toolbarDragOffset: CGSize = .zero
    @State private var toolbarDragAction: DrawingModel.ToolbarDragAction = .none
    @State private var dropTargetedToolbarItem: ToolbarItemID? = nil
    @State private var longPressArmedToolbarItem: ToolbarItemID? = nil
    @State private var suppressToolbarTapUntil: Date = .distantPast
    @State private var workspaceOverlaySize: CGSize = .zero

    private var isAnyFileDragTargeted: Bool {
        isRootFileDragTargeted || isCanvasFileDragTargeted || isMarkdownFileDragTargeted || model.isExternalFileDragTargeted
    }

    enum ExportFormat: String { case wb, png, jpeg, pdf, scenesPDF, singleScenePDF }
    enum ActivePDFSubBar: Equatable { case none, pages, viewOptions }

    private var isTabbedMode: Bool {
        !model.isDedicatedWindow
            && !model.isExternalFileSession
            && viewModeRaw == WelcomeView.ViewMode.tabbed.rawValue
    }

    private var isCompactTabbedOverlay: Bool {
        #if os(iOS)
        return horizontalSizeClass == .compact
        #else
        return false
        #endif
    }

    private func resetTransientWorkspaceOverlays() {
        settingsTool = nil
        showScenes = false
        showSettingsSidebar = false
        activePDFSubBar = .none
        isCustomizingToolbar = false
        longPressArmedToolbarItem = nil
        cancelPDFPageNumberInput()
        model.dismissPencilSqueezePalette()
    }

    private var canHandleToolbarTap: Bool {
        longPressArmedToolbarItem == nil && Date() >= suppressToolbarTapUntil
    }

    private func enterCustomizeToolbarMode() {
        guard !model.isPDFMode && !isCustomizingToolbar else { return }
        longPressArmedToolbarItem = nil
        toolbarDragOffset = .zero
        toolbarDragAction = .none
        #if os(iOS)
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        #endif
        withAnimation(.spring(response: 0.24, dampingFraction: 0.85)) {
            settingsTool = nil
            showScenes = false
            showSettingsSidebar = false
            isCustomizingToolbar = true
        }
    }

    private func loadBoardAsyncInTabbedMode(id boardId: String, closeCompactSidebar: Bool) {
        boardLoadRequestToken &+= 1
        let requestToken = boardLoadRequestToken
        resetTransientWorkspaceOverlays()
        if model.isEditingText { model.commitTextEditing() }
        model.flushLastLocations()
        model.flushAutoSave()
        tabbedLastBoardId = boardId
        if closeCompactSidebar && isCompactTabbedOverlay {
            withAnimation(.easeInOut(duration: 0.2)) {
                model.setTabbedSidebarVisible(false)
            }
        }
        let store = model.store
        Task { @MainActor in
            do {
                let saveData = try await store.loadBoardAsync(id: boardId)
                guard boardLoadRequestToken == requestToken,
                      isTabbedMode,
                      model.selectedTabbedTrashId == nil else { return }
                store.stashPreloadedBoard(saveData, for: boardId)
                model.loadBoard(id: boardId)
                model.showWelcome = false
            } catch {
                guard boardLoadRequestToken == requestToken else { return }
                model.lastErrorMessage = error.localizedDescription
            }
        }
    }

    private func selectBoardInTabbedMode(_ board: BoardMeta) {
        model.selectedTabbedTrashId = nil
        if model.currentBoardId == board.id && !model.showWelcome {
            boardLoadRequestToken &+= 1
            if isCompactTabbedOverlay {
                withAnimation(.easeInOut(duration: 0.2)) {
                    model.setTabbedSidebarVisible(false)
                }
            }
            return
        }
        loadBoardAsyncInTabbedMode(id: board.id, closeCompactSidebar: true)
    }

    private func openBoardInDedicatedWindow(_ board: BoardMeta) {
        model.flushAutoSave()
        openWindow(id: WhiteboardApp.dedicatedBoardWindowID, value: board.id)
    }

    private func ensureTabbedModeSelection() {
        let store = model.store
        Task { @MainActor in
            let entries = await store.cleanTrashAsync()
            model.trashedBoards = entries
        }
        guard model.selectedTabbedTrashId == nil else { return }
        if let cur = model.currentBoardId,
           model.boards.contains(where: { $0.id == cur }),
           !model.showWelcome {
            tabbedLastBoardId = cur
            return
        }
        let candidateId: String? = {
            if !tabbedLastBoardId.isEmpty,
               model.boards.contains(where: { $0.id == tabbedLastBoardId }) {
                return tabbedLastBoardId
            }
            if let cur = model.currentBoardId,
               model.boards.contains(where: { $0.id == cur }) {
                return cur
            }
            return TabbedSidebarSpec.buildRecentBoards(
                boards: model.boards,
                recentFileURLs: model.recentFiles,
                limit: 1
            ).first?.id ?? model.boards.sorted(by: { $0.modified > $1.modified }).first?.id
        }()
        if let id = candidateId {
            loadBoardAsyncInTabbedMode(id: id, closeCompactSidebar: false)
        } else {
            boardLoadRequestToken &+= 1
            model.currentBoardId = nil
            model.showWelcome = true
        }
    }

    private var canvasWindowTitle: String {
        if model.hasOpenDocument {
            return isTabbedMode ? "Whiteboard | \(model.activeDisplayTitle)" : "Board | \(model.activeDisplayTitle)"
        }
        return isTabbedMode ? "Whiteboard" : "Board"
    }

    @ViewBuilder
    private func tabbedSidebarView() -> some View {
        TabbedLibrarySidebarView(
            model: model,
            viewModeRaw: $viewModeRaw,
            onSelectBoard: { board in
                selectBoardInTabbedMode(board)
            },
            onOpenInDedicatedWindow: { board in
                openBoardInDedicatedWindow(board)
            },
            onCreateTissue: { folderId in
                boardLoadRequestToken &+= 1
                model.selectedTabbedTrashId = nil
                resetTransientWorkspaceOverlays()
                let newId = model.createQuickBoard(folderId: folderId)
                model.showWelcome = false
                if !newId.isEmpty { tabbedLastBoardId = newId }
                if isCompactTabbedOverlay {
                    withAnimation(.easeInOut(duration: 0.2)) {
                        model.setTabbedSidebarVisible(false)
                    }
                }
            },
            onCreateMarkdown: { folderId in
                boardLoadRequestToken &+= 1
                model.selectedTabbedTrashId = nil
                resetTransientWorkspaceOverlays()
                let newId = model.createNewMarkdownBoard(folderId: folderId)
                model.showWelcome = false
                if !newId.isEmpty { tabbedLastBoardId = newId }
                if isCompactTabbedOverlay {
                    withAnimation(.easeInOut(duration: 0.2)) {
                        model.setTabbedSidebarVisible(false)
                    }
                }
            },
            onOpenFile: {
                showImporter = true
            },
            onSelectTrashEntry: { entry in
                boardLoadRequestToken &+= 1
                model.flushAutoSave()
                resetTransientWorkspaceOverlays()
                model.selectedTabbedTrashId = entry.id
                model.showWelcome = true
                if isCompactTabbedOverlay {
                    withAnimation(.easeInOut(duration: 0.2)) {
                        model.setTabbedSidebarVisible(false)
                    }
                }
            },
            onBoardTrashed: { trashedId in
                if model.currentBoardId == nil || model.currentBoardId == trashedId {
                    if let nextId = TabbedSidebarSpec.nextBoardIdAfterTrashing(
                        trashedId: trashedId,
                        remainingBoards: model.boards,
                        recentFileURLs: model.recentFiles
                    ), let nextBoard = model.boards.first(where: { $0.id == nextId }) {
                        selectBoardInTabbedMode(nextBoard)
                    } else {
                        model.currentBoardId = nil
                        model.showWelcome = true
                    }
                }
            }
        )
    }

    @ViewBuilder
    private var workspaceView: some View {
        if model.isMarkdownMode {
            MarkdownWorkspaceView(model: model)
                .id(model.workspaceViewKey)
                .navigationTitle(canvasWindowTitle)
                .onDrop(of: ExternalFileDrop.documentDropUTTypes, isTargeted: $isMarkdownFileDragTargeted) { providers in
                    ExternalFileDrop.loadDroppedFiles(from: providers, allowImages: false) { payloads, unsupported in
                        model.handleDroppedFiles(payloads, unsupportedCount: unsupported, allowImages: false)
                    }
                }
        } else {
            ZStack {
                // Track outer window width separately from the canvas pane so toggling the sidebar never triggers auto-collapse.
                GeometryReader { outerGeo in
                    Color.clear
                        .onChange(of: outerGeo.size.width) { oldOuterW, newOuterW in
                            guard model.isPDFMode,
                                  model.showPDFSidebar,
                                  let pdf = model.pdfDocument else { return }
                            let sidebarTotalWidth: CGFloat = 249
                            let paneSize = CGSize(
                                width: max(0, newOuterW - sidebarTotalWidth),
                                height: max(1, outerGeo.size.height)
                            )
                            if pdf.shouldAutoCollapseSidebarOnHorizontalShrink(
                                pageIndex: model.currentPDFPageIndex,
                                zoomMode: model.pdfZoomMode,
                                isZoomLocked: model.isPDFZoomLocked,
                                currentOffset: model.currentViewportOffset,
                                currentScale: model.currentViewportScale,
                                previousOuterWidth: oldOuterW,
                                newOuterWidth: newOuterW,
                                newCanvasPaneSize: paneSize
                            ) {
                                model.showPDFSidebar = false
                            }
                        }
                }
                .allowsHitTesting(false)

                HStack(spacing: 0) {
                    // Docked macOS Preview–style Left PDF Sidebar (pushes canvas right cleanly)
                    if model.isPDFMode && model.showPDFSidebar {
                        PDFSidebarView(model: model)
                            .frame(maxHeight: .infinity)
                            .transition(.move(edge: .leading))
                        Divider()
                    }

                    // Right canvas pane: GeometryReader + CanvasView + all canvas-coordinate overlays stay 100% aligned
                    ZStack {
                        GeometryReader { geo in
                            Color.clear
                                .onAppear {
                                    windowWidth = geo.size.width
                                    windowHeight = geo.size.height
                                }
                                .onChange(of: geo.size) { _, newSize in
                                    windowWidth = newSize.width
                                    windowHeight = newSize.height
                                }
                        }
                        .allowsHitTesting(false)

                        CanvasView(model: model, onBeginDraw: {
                            showScenes = false
                            showSettingsSidebar = false
                            activePDFSubBar = .none
                            cancelPDFPageNumberInput()
                            if model.isPDFMode || model.appSettings.autoHideToolOptionsOnDraw {
                                settingsTool = nil
                            }
                            isCustomizingToolbar = false
                            model.dismissPencilSqueezePalette()
                        })
                        .id(model.workspaceViewKey)
                        .ignoresSafeArea()
                        .onPencilDoubleTap { value in
                            handlePencilDoubleTap(value)
                        }
                        .onPencilSqueeze { phase in
                            handlePencilSqueeze(phase)
                        }

                        dockedToolbarOverlay
                        ContentCanvasHUDAndOverlaysView(
                            model: model,
                            windowWidth: windowWidth,
                            windowHeight: windowHeight,
                            toolbarTooltipEdge: toolbarTooltipEdge,
                            isCustomizingToolbar: isCustomizingToolbar,
                            showScenes: $showScenes,
                            showSettingsSidebar: $showSettingsSidebar,
                            selectionCustomColor: $selectionCustomColor,
                            shapeLabelTargetId: $shapeLabelTargetId,
                            shapeLabelText: $shapeLabelText,
                            showShapeLabelPrompt: $showShapeLabelPrompt,
                            imageCaptionText: $imageCaptionText,
                            showImageCaptionPrompt: $showImageCaptionPrompt,
                            onLookUpTerm: { term in
                                #if os(macOS)
                                DictionaryLookup.presentMacOSLookup(term: term)
                                #else
                                dictionarySheetTerm = DictionaryLookupSheetTerm(term: term)
                                #endif
                            },
                            onPerformAction: { item in
                                performToolbarAction(for: item, isFromMoreMenu: true)
                            },
                            onCustomizeToolbar: {
                                enterCustomizeToolbarMode()
                            }
                        )
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .clipped()
                    .animation(.spring(response: 0.22, dampingFraction: 0.82), value: model.showPencilSqueezePalette)
                }
                .animation(.spring(response: 0.28, dampingFraction: 0.88), value: model.showPDFSidebar)

                pdfSlideshowOverlay
            }
            .navigationTitle(canvasWindowTitle)
            .onAppear {
                model.notifyEnteredCanvasForWalkthrough()
            }
            .overlayPreferenceValue(WalkthroughAnchorKey.self) { anchors in
                if model.showCanvasWalkthrough {
                    WalkthroughOverlayView(mode: .canvas, model: model, anchors: anchors)
                }
            }
            .onDrop(of: ExternalFileDrop.canvasDropUTTypes, isTargeted: $isCanvasFileDragTargeted) { providers in
                handleImageDrop(providers: providers)
            }
        }
    }

    @ViewBuilder
    private var pdfSlideshowOverlay: some View {
        if model.isPDFMode && model.showPDFSlideshow, let pdf = model.pdfDocument {
            PDFSlideshowView(
                pdfDocument: pdf,
                pdfCache: model.pdfCache,
                initialPageIndex: model.currentPDFPageIndex,
                appearance: pdf.appearance,
                strokes: model.strokes,
                fills: model.fills,
                shapes: model.shapes,
                textLabels: model.textLabels,
                placedImages: model.placedImages,
                penPresets: model.penPresets,
                sharpiePresets: model.sharpiePresets,
                highlighterPresets: model.highlighterPresets,
                fillPresets: model.fillPresets,
                shapePresets: model.shapePresets,
                textPresets: model.textPresets,
                onPageChange: { idx in model.currentPDFPageIndex = idx },
                onDismiss: { model.showPDFSlideshow = false }
            )
            .zIndex(60)
            .transition(.opacity)
        }
    }

    @ViewBuilder
    private var fileDragOverlay: some View {
        if isAnyFileDragTargeted {
            ZStack {
                Color.accentColor.opacity(0.08)
                    .ignoresSafeArea()
                RoundedRectangle(cornerRadius: 18)
                    .strokeBorder(
                        Color.accentColor.opacity(0.72),
                        style: StrokeStyle(lineWidth: 2, dash: [8, 6])
                    )
                    .padding(14)
                HStack(spacing: 12) {
                    Image(systemName: "arrow.down.doc.fill")
                        .font(.system(size: 20, weight: .semibold))
                        .foregroundColor(.accentColor)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Drop files to open")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundColor(.primary)
                        Text(!model.showWelcome && model.hasOpenDocument && model.selectedTabbedTrashId == nil && !model.isMarkdownMode
                             ? "Supports .wb, .pdf, .md, and images onto canvas"
                             : "Supports .wb, .pdf, and .md files")
                            .font(.system(size: 12))
                            .foregroundColor(.secondary)
                    }
                }
                .padding(.horizontal, 22)
                .padding(.vertical, 14)
                .liquidGlassSurface(cornerRadius: 16)
            }
            .allowsHitTesting(false)
            .transition(.opacity)
            .animation(.easeOut(duration: 0.14), value: isAnyFileDragTargeted)
        }
    }

    #if os(iOS)
    private var iOSShortcutsBackground: some View {
        ContentIOSShortcutsView(
            model: model,
            showSettingsSidebar: $showSettingsSidebar,
            isEditingPDFPageNumber: isEditingPDFPageNumber,
            activePDFSubBar: activePDFSubBar,
            showRenameTissue: showRenameTissue,
            showImageCaptionPrompt: showImageCaptionPrompt,
            showShapeLabelPrompt: showShapeLabelPrompt,
            cancelPDFPageNumberInput: cancelPDFPageNumberInput,
            clearActivePDFSubBar: { activePDFSubBar = .none },
            openImporter: { showImporter = true },
            openImageImporter: { showImageImporter = true }
        )
    }
    #endif

    @ViewBuilder
    private var tabbedRootDetailPane: some View {
        ZStack(alignment: .topLeading) {
            if let trashId = model.selectedTabbedTrashId,
               let entry = model.trashedBoards.first(where: { $0.id == trashId }) {
                TabbedTrashDetailView(
                    entry: entry,
                    isDark: model.appSettings.isDarkMode,
                    onRestore: {
                        if model.restoreBoard(id: entry.id) {
                            model.selectedTabbedTrashId = nil
                            if let restored = model.boards.first {
                                selectBoardInTabbedMode(restored)
                            }
                        }
                    },
                    onDeletePermanently: {
                        model.selectedTabbedTrashId = nil
                        model.permanentlyDeleteTrashedBoard(id: entry.id)
                    }
                )
            } else if model.hasOpenDocument && !model.showWelcome {
                workspaceView
            } else {
                TabbedEmptyDetailView(
                    isDark: model.appSettings.isDarkMode,
                    hasBoards: !model.boards.isEmpty,
                    onCreateTissue: {
                        model.selectedTabbedTrashId = nil
                        resetTransientWorkspaceOverlays()
                        let newId = model.createQuickBoard(folderId: nil)
                        model.showWelcome = false
                        if !newId.isEmpty { tabbedLastBoardId = newId }
                    },
                    onCreateMarkdown: {
                        model.selectedTabbedTrashId = nil
                        resetTransientWorkspaceOverlays()
                        let newId = model.createNewMarkdownBoard(folderId: nil)
                        model.showWelcome = false
                        if !newId.isEmpty { tabbedLastBoardId = newId }
                    },
                    onOpenFile: { showImporter = true }
                )
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .clipped()
    }

    @ViewBuilder
    private var rootContent: some View {
        if isTabbedMode {
            TabbedSplitLayoutContainer(
                isCompactOverlay: isCompactTabbedOverlay,
                isSidebarVisible: model.isTabbedSidebarVisible,
                isDark: model.appSettings.isDarkMode,
                onSetSidebarVisible: { visible in
                    model.setTabbedSidebarVisible(visible)
                },
                sidebar: model.isTabbedSidebarVisible ? tabbedSidebarView() : nil,
                detail: tabbedRootDetailPane
            )
        } else if model.showWelcome {
            WelcomeView(model: model, onStart: { model.showWelcome = false })
        } else {
            workspaceView
        }
    }

    var body: some View {
        @Bindable var model = model
        rootContent
            .overlay {
                fileDragOverlay
            }
            .onDrop(of: ExternalFileDrop.documentDropUTTypes, isTargeted: $isRootFileDragTargeted) { providers in
                ExternalFileDrop.loadDroppedFiles(from: providers, allowImages: false) { payloads, unsupported in
                    model.handleDroppedFiles(payloads, unsupportedCount: unsupported, allowImages: false)
                }
            }
            .preferredColorScheme(model.appSettings.preferredColorScheme)
            #if os(iOS) && !targetEnvironment(macCatalyst)
            .statusBarHidden()
            #endif
            #if os(iOS)
            .background(iOSShortcutsBackground)
            #endif
            #if os(iOS)
            .modifier(
                ContentViewFileIOAndSheetsModifier(
                    model: model,
                    showingExporter: $showingExporter,
                    exportData: $exportData,
                    exportType: $exportType,
                    exportName: $exportName,
                    showImporter: $showImporter,
                    showImageImporter: $showImageImporter,
                    showPhotosPicker: $showPhotosPicker,
                    selectedPhotoItems: $selectedPhotoItems,
                    dictionarySheetTerm: $dictionarySheetTerm
                )
            )
            #else
            .modifier(
                ContentViewFileIOAndSheetsModifier(
                    model: model,
                    showingExporter: $showingExporter,
                    exportData: $exportData,
                    exportType: $exportType,
                    exportName: $exportName,
                    showImporter: $showImporter,
                    showImageImporter: $showImageImporter
                )
            )
            #endif
            .modifier(
                ContentViewAlertsModifier(
                    model: model,
                    showRenameTissue: $showRenameTissue,
                    renameTissueText: $renameTissueText,
                    showImageCaptionPrompt: $showImageCaptionPrompt,
                    imageCaptionText: $imageCaptionText,
                    showShapeLabelPrompt: $showShapeLabelPrompt,
                    shapeLabelText: $shapeLabelText,
                    shapeLabelTargetId: $shapeLabelTargetId,
                    activeShapeLabelForPrompt: activeShapeLabelForPrompt
                )
            )
            .modifier(
                ContentViewObserversModifier(
                    model: model,
                    isTabbedMode: isTabbedMode,
                    isPDFPageNumberFocused: isPDFPageNumberFocused,
                    isEditingPDFPageNumber: isEditingPDFPageNumber,
                    tabbedLastBoardId: $tabbedLastBoardId,
                    showImporter: $showImporter,
                    showImageImporter: $showImageImporter,
                    settingsTool: $settingsTool,
                    activePDFSubBar: $activePDFSubBar,
                    boardLoadRequestToken: $boardLoadRequestToken,
                    shapeLabelTargetId: $shapeLabelTargetId,
                    shapeLabelText: $shapeLabelText,
                    showShapeLabelPrompt: $showShapeLabelPrompt,
                    exportFormat: $exportFormat,
                    exportAction: exportAction,
                    ensureTabbedModeSelection: ensureTabbedModeSelection,
                    beginEditingPDFPageNumber: beginEditingPDFPageNumber,
                    cancelPDFPageNumberInput: cancelPDFPageNumberInput,
                    exitPDFAnnotationMode: exitPDFAnnotationMode
                )
            )
    }

    private var activeShapeLabelForPrompt: String {
        if let id = shapeLabelTargetId,
           let shape = model.shapes.first(where: { $0.id == id }) {
            return shape.label ?? ""
        }
        return model.selectedShapeLabel
    }
    fileprivate static func toolColor(_ tool: Tool, model: DrawingModel) -> Color {
        switch tool {
        case .pen: return model.penColor
        case .sharpie: return model.sharpieColor
        case .highlighter: return model.highlighterColor
        case .fill: return model.fillColor
        case .shape: return model.shapeColor
        case .text: return model.textColor
        default: return Color.accentColor
        }
    }

    fileprivate static func colorLuminance(_ color: Color) -> CGFloat {
        #if os(iOS)
        let uiColor = UIColor(color)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard uiColor.getRed(&r, green: &g, blue: &b, alpha: &a) else { return 0.5 }
        return 0.299 * r + 0.587 * g + 0.114 * b
        #else
        let nsColor = NSColor(color)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard let converted = nsColor.usingColorSpace(.sRGB) else { return 0.5 }
        converted.getRed(&r, green: &g, blue: &b, alpha: &a)
        return 0.299 * r + 0.587 * g + 0.114 * b
        #endif
    }

    fileprivate static func toolHasStrokeColor(_ tool: Tool) -> Bool {
        switch tool {
        case .pen, .sharpie, .highlighter, .fill, .shape, .text: return true
        case .eraser, .pointer, .select: return false
        }
    }

    fileprivate static func strokeIconDisplayColor(for color: Color, isDark: Bool) -> Color {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 1
        #if os(iOS)
        guard UIColor(color).getRed(&r, green: &g, blue: &b, alpha: &a) else { return color }
        #else
        guard let converted = NSColor(color).usingColorSpace(.sRGB) else { return color }
        converted.getRed(&r, green: &g, blue: &b, alpha: &a)
        #endif
        let lum = 0.299 * r + 0.587 * g + 0.114 * b
        let sat = max(r, g, b) - min(r, g, b)
        if !isDark && lum > 0.72 {
            let targetLum: CGFloat = sat < 0.18 ? 0.45 : 0.62
            let scale = min(1.0, targetLum / max(lum, 0.01))
            return Color(red: r * scale, green: g * scale, blue: b * scale)
        }
        if isDark && lum < 0.22 {
            let t = (0.38 - lum) / max(1.0 - lum, 0.01)
            return Color(red: r + (1.0 - r) * t, green: g + (1.0 - g) * t, blue: b + (1.0 - b) * t)
        }
        return color
    }

    fileprivate static func toolbarItemID(for tool: Tool) -> ToolbarItemID? {
        switch tool {
        case .pen: return .pen
        case .sharpie: return .sharpie
        case .highlighter: return .highlighter
        case .fill: return .fill
        case .shape: return .shape
        case .text: return .text
        case .eraser: return .eraser
        case .pointer, .select: return .pointer
        }
    }

    fileprivate static func contrastingColor(for color: Color) -> Color {
        return colorLuminance(color) > 0.6 ? .black : .white
    }

    fileprivate static func toolTooltipInfo(for tool: Tool) -> (name: String, shortcut: String) {
        switch tool {
        case .pen: return ("Pen", "P")
        case .sharpie: return ("Sharpie", "S")
        case .highlighter: return ("Highlighter", "M")
        case .fill: return ("Fill", "F")
        case .shape: return ("Shapes", "R")
        case .text: return ("Text", "T")
        case .eraser: return ("Eraser", "E")
        case .pointer: return ("Select · Pointer", "V")
        case .select: return ("Select · Lasso", "⇧S")
        }
    }

    #if os(iOS)
    private let toolbarBtnMinW: CGFloat = 46
    private let toolbarBtnMinH: CGFloat = 44
    private let toolbarIconFont: Font = .title2
    private let toolbarNavBtnW: CGFloat = 34
    private let toolbarDividerH: CGFloat = 30
    private let toolbarPadH: CGFloat = 14
    private let toolbarPadV: CGFloat = 8
    private let toolbarSpacing: CGFloat = 10
    #else
    private let toolbarBtnMinW: CGFloat = 38
    private let toolbarBtnMinH: CGFloat = 36
    private let toolbarIconFont: Font = .title3
    private let toolbarNavBtnW: CGFloat = 26
    private let toolbarDividerH: CGFloat = 24
    private let toolbarPadH: CGFloat = 10
    private let toolbarPadV: CGFloat = 6
    private let toolbarSpacing: CGFloat = 8
    #endif

    private var toolbarTooltipEdge: Edge {
        switch model.appSettings.toolbarDockEdge {
        case .top: return .bottom
        case .bottom: return .top
        case .left: return .trailing
        case .right: return .leading
        }
    }

    private var toolbarTransitionEdge: Edge {
        switch model.appSettings.toolbarDockEdge {
        case .top: return .top
        case .bottom: return .bottom
        case .left: return .leading
        case .right: return .trailing
        }
    }

    private func tuckToolbar() {
        showScenes = false
        showSettingsSidebar = false
        isCustomizingToolbar = false
        settingsTool = nil
        activePDFSubBar = .none
        cancelPDFPageNumberInput()
        withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
            model.isToolbarTucked = true
        }
    }

    private func untuckToolbar() {
        withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
            model.isToolbarTucked = false
        }
    }

    private func toolButton(systemName: String, tool: Tool) -> some View {
        ContentToolButton(
            model: model,
            systemName: systemName,
            tool: tool,
            settingsTool: $settingsTool,
            toolbarIconFont: toolbarIconFont,
            toolbarBtnMinW: toolbarBtnMinW,
            toolbarBtnMinH: toolbarBtnMinH,
            toolbarTooltipEdge: toolbarTooltipEdge,
            canHandleTap: { canHandleToolbarTap }
        )
    }

    private var hasActiveSelection: Bool {
        model.hasSelectedItems
    }

    @ViewBuilder
    private var dockedSecondaryPanel: some View {
        let edge = model.appSettings.toolbarDockEdge
        let secondaryLayout = edge.isVertical
            ? AnyLayout(HStackLayout(alignment: .center, spacing: 8))
            : AnyLayout(VStackLayout(spacing: 6))

        secondaryLayout {
            if model.isToolbarVisible && isCustomizingToolbar {
                customizeToolbarTray
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))
            } else if model.isToolbarVisible && model.isPDFMode && model.showPDFSearchBar {
                PDFSearchBarView(
                    query: model.pdfSearchQuery,
                    matchCount: model.pdfSearchMatches.count,
                    activeMatchIndex: model.pdfActiveSearchMatchIndex,
                    isSearching: model.isPDFSearching,
                    focusTrigger: model.pdfSearchFocusTrigger,
                    onQueryChange: { q in model.runPDFSearch(q) },
                    onNext: { model.nextPDFSearchMatch() },
                    onPrev: { model.prevPDFSearchMatch() },
                    onClose: { model.closePDFSearch() }
                )
                .defaultPointerOnContainer()
                .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
                .transition(.opacity.combined(with: .scale(scale: 0.96)))
            } else if model.isToolbarVisible && model.isPDFMode && activePDFSubBar == .pages {
                pdfPagesSubBar
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))
            } else if model.isToolbarVisible && model.isPDFMode && activePDFSubBar == .viewOptions {
                pdfViewOptionsSubBar
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))
            } else if model.isToolbarVisible && (!model.isPDFMode || model.isPDFAnnotationMode) && model.currentTool.isSelectionTool && hasActiveSelection && model.isActivelyTransformingSelection && !model.isEditingText {
                selectionActionPill
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))
            } else if model.isToolbarVisible && model.isPDFMode && model.isPDFAnnotationMode {
                let pdfSubStack = edge.isVertical
                    ? AnyLayout(HStackLayout(alignment: .center, spacing: 6))
                    : AnyLayout(VStackLayout(spacing: 6))
                pdfSubStack {
                    pdfAnnotationSubBar
                        .transition(.opacity.combined(with: .scale(scale: 0.96)))
                    if let tool = settingsTool, tool != .text {
                        ToolSettingsView(
                            model: model,
                            tool: tool,
                            maxWidth: edge.isVertical ? nil : max(240, windowWidth - 28),
                            isVertical: edge.isVertical,
                            maxHeight: edge.isVertical ? max(220, windowHeight - 96) : nil
                        )
                        .onTapGesture { }
                    }
                }
            } else if model.isToolbarVisible, !model.isPDFMode, let tool = settingsTool, tool != .text {
                ToolSettingsView(
                    model: model,
                    tool: tool,
                    maxWidth: edge.isVertical ? nil : max(240, windowWidth - 28),
                    isVertical: edge.isVertical,
                    maxHeight: edge.isVertical ? max(220, windowHeight - 96) : nil
                )
                .onTapGesture { }
            }
        }
    }

    private var dockedToolbarOverlay: some View {
        let edge = model.appSettings.toolbarDockEdge
        let isReversed = (edge == .bottom || edge == .right)
        let containerLayout = edge.isVertical
            ? AnyLayout(HStackLayout(alignment: .center, spacing: 8))
            : AnyLayout(VStackLayout(spacing: 6))
        let showToolbarChrome = model.isToolbarVisible && !model.isToolbarTucked
        let showUntuckPill = model.isToolbarVisible && model.isToolbarTucked
        let transitionEdge = toolbarTransitionEdge

        return ZStack {
            if showToolbarChrome {
                containerLayout {
                    if isReversed {
                        Spacer()
                        LiquidGlassContainer(spacing: 8) {
                            containerLayout {
                                dockedSecondaryPanel
                                toolbar
                            }
                        }
                    } else {
                        LiquidGlassContainer(spacing: 8) {
                            containerLayout {
                                toolbar
                                dockedSecondaryPanel
                            }
                        }
                        Spacer()
                    }
                }
                .padding(.top, edge == .top ? 12 : 0)
                .padding(.bottom, edge == .bottom ? 14 : 0)
                .padding(.leading, edge == .left ? 12 : 0)
                .padding(.trailing, edge == .right ? 12 : 0)
                .transition(.move(edge: transitionEdge).combined(with: .opacity))
            }

            if showUntuckPill {
                let activeItem = Self.toolbarItemID(for: model.currentTool)
                let activeColor: Color? = Self.toolHasStrokeColor(model.currentTool)
                    ? Self.strokeIconDisplayColor(for: Self.toolColor(model.currentTool, model: model), isDark: model.appSettings.isDarkMode)
                    : nil
                ToolbarUntuckPill(
                    dockEdge: edge,
                    isDark: model.appSettings.isDarkMode,
                    avoidLeftSidebarPill: isTabbedMode && !model.isTabbedSidebarVisible,
                    activeToolIcon: activeItem.map { Self.dynamicIcon(for: $0, model: model) } ?? "pencil.tip",
                    activeToolColor: activeColor,
                    eraserFiltered: model.currentTool == .eraser && model.eraserSettings.eraseTarget != .all,
                    onUntuck: untuckToolbar
                )
                .transition(.move(edge: transitionEdge).combined(with: .opacity))
            }
        }
        .coordinateSpace(name: "toolbarOverlaySpace")
        .background(
            GeometryReader { geo in
                Color.clear
                    .onAppear { workspaceOverlaySize = geo.size }
                    .onChange(of: geo.size) { _, newSize in
                        workspaceOverlaySize = newSize
                    }
            }
        )
        .animation(.spring(response: 0.28, dampingFraction: 0.86), value: model.isToolbarTucked)
        .animation(.spring(response: 0.24, dampingFraction: 0.88), value: model.isToolbarVisible)
    }

    private var selectionActionPill: some View {
        let isVertical = model.appSettings.toolbarDockEdge.isVertical
        return ContentSelectionActionPillView(
            model: model,
            toolbarTooltipEdge: toolbarTooltipEdge,
            selectionCustomColor: $selectionCustomColor,
            isVertical: isVertical,
            maxHeight: isVertical ? max(220, windowHeight - 96) : nil,
            onEditShapeLabel: { targetId, label in
                shapeLabelTargetId = targetId
                shapeLabelText = label
                showShapeLabelPrompt = true
            },
            onEditImageCaption: { caption in
                imageCaptionText = caption
                showImageCaptionPrompt = true
            }
        )
    }

    private var toolbar: some View {
        let isVertical = model.appSettings.toolbarDockEdge.isVertical
        let layout = isVertical
            ? AnyLayout(VStackLayout(spacing: toolbarSpacing))
            : AnyLayout(HStackLayout(spacing: toolbarSpacing))

        let displayedPinned = model.pinnedToolbarItems.filter { item in
            if item == .home { return false }
            if model.isPDFMode && (item == .center || item == .warmPaper) { return false }
            return true
        }
        let transientActiveItem: ToolbarItemID? = {
            guard !model.isPDFMode && !isCustomizingToolbar,
                  let activeID = Self.toolbarItemID(for: model.currentTool),
                  !displayedPinned.contains(activeID) else { return nil }
            return activeID
        }()
        let isArmedTuck: Bool = {
            if case .tuck = toolbarDragAction { return true }
            return false
        }()

        let barContent = layout {
            if model.isPDFMode && !isCustomizingToolbar {
                pdfReaderToolbarContent(isVertical: isVertical)
            } else {
                ForEach(Array(displayedPinned.enumerated()), id: \.element.id) { idx, item in
                    if item == .scenes && idx > 0 {
                        Divider()
                            .frame(width: isVertical ? toolbarDividerH : nil, height: isVertical ? nil : toolbarDividerH)
                    }
                    if isCustomizingToolbar {
                        customizingToolbarChip(for: item)
                    } else {
                        toolbarItemView(for: item)
                            .modifier(
                                ToolbarLongPressCustomizeModifier(
                                    item: item,
                                    enabled: !model.isPDFMode && !isCustomizingToolbar && item != .home,
                                    armedItem: $longPressArmedToolbarItem,
                                    onBeginCustomize: enterCustomizeToolbarMode,
                                    onSuppressTap: {
                                        suppressToolbarTapUntil = Date().addingTimeInterval(0.2)
                                    }
                                )
                            )
                    }
                }

                if let transientItem = transientActiveItem {
                    ContentTransientToolButton(
                        model: model,
                        item: transientItem,
                        isVertical: isVertical,
                        toolbarIconFont: toolbarIconFont,
                        toolbarBtnMinH: toolbarBtnMinH,
                        toolbarTooltipEdge: toolbarTooltipEdge,
                        settingsTool: $settingsTool
                    )
                }

                if !displayedPinned.isEmpty || transientActiveItem != nil {
                    Divider()
                        .frame(width: isVertical ? toolbarDividerH : nil, height: isVertical ? nil : toolbarDividerH)
                }

                if isCustomizingToolbar {
                    Button("Done") {
                        withAnimation(.easeOut(duration: 0.18)) {
                            isCustomizingToolbar = false
                        }
                    }
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 12)
                    .frame(height: toolbarBtnMinH)
                    .background(Color.accentColor)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .buttonStyle(.plain)
                    .pointingHand()
                    .pencilHoverEffect()
                } else {
                    settingsMenu
                        .walkthroughAnchor(.canvasHomeMore)
                    Divider()
                        .frame(width: isVertical ? toolbarDividerH : nil, height: isVertical ? nil : toolbarDividerH)
                    actionToolbarButton(for: .home)
                        .walkthroughAnchor(.canvasHomeMore)
                }
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, isVertical ? toolbarPadV : toolbarPadH)
        .padding(.vertical, isVertical ? toolbarPadH : toolbarPadV)

        let toolbarCore = ViewThatFits(in: isVertical ? .vertical : .horizontal) {
            barContent
                .fixedSize()
                .liquidGlassCapsule()
            ScrollView(isVertical ? .vertical : .horizontal, showsIndicators: false) {
                barContent
            }
            .frame(
                maxWidth: isVertical ? nil : max(240, windowWidth - 28),
                maxHeight: isVertical ? max(220, windowHeight - 96) : nil
            )
            .liquidGlassCapsule()
        }
        .overlay {
            if isCustomizingToolbar {
                Capsule()
                    .stroke(
                        toolbarDropTargeted ? Color.accentColor : Color.accentColor.opacity(0.45),
                        lineWidth: toolbarDropTargeted ? 2 : 1
                    )
            }
        }
        .defaultPointerOnContainer()
        .offset(toolbarDragOffset)
        .scaleEffect(isArmedTuck ? 0.96 : 1.0)
        .opacity(isArmedTuck ? 0.65 : 1.0)
        .animation(.easeOut(duration: 0.12), value: isArmedTuck)
        .simultaneousGesture(
            DragGesture(minimumDistance: 12, coordinateSpace: .named("toolbarOverlaySpace"))
                .onChanged { value in
                    guard !isCustomizingToolbar && longPressArmedToolbarItem == nil else {
                        toolbarDragOffset = .zero
                        toolbarDragAction = .none
                        return
                    }
                    toolbarDragOffset = value.translation
                    let nextAction = DrawingModel.evaluateToolbarDragAction(
                        dockEdge: model.appSettings.toolbarDockEdge,
                        translation: value.translation,
                        pointerLocation: value.location,
                        containerSize: workspaceOverlaySize
                    )
                    if nextAction != toolbarDragAction {
                        toolbarDragAction = nextAction
                        #if os(iOS)
                        if nextAction != .none {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        }
                        #endif
                    }
                }
                .onEnded { value in
                    guard !isCustomizingToolbar && longPressArmedToolbarItem == nil else {
                        toolbarDragOffset = .zero
                        toolbarDragAction = .none
                        return
                    }
                    let finalAction = DrawingModel.evaluateToolbarDragAction(
                        dockEdge: model.appSettings.toolbarDockEdge,
                        translation: value.translation,
                        pointerLocation: value.location,
                        containerSize: workspaceOverlaySize
                    )
                    toolbarDragAction = .none
                    switch finalAction {
                    case .tuck(let targetEdge):
                        if model.appSettings.toolbarDockEdge != targetEdge {
                            model.appSettings.toolbarDockEdge = targetEdge
                        }
                        toolbarDragOffset = .zero
                        tuckToolbar()
                    case .dock(let targetEdge):
                        withAnimation(.spring(response: 0.28, dampingFraction: 0.84)) {
                            model.appSettings.toolbarDockEdge = targetEdge
                            toolbarDragOffset = .zero
                        }
                    case .none:
                        withAnimation(.spring(response: 0.28, dampingFraction: 0.82)) {
                            toolbarDragOffset = .zero
                        }
                    }
                }
        )
        .dropDestination(for: String.self) { payloads, _ in
            guard isCustomizingToolbar, let raw = payloads.first, let item = ToolbarItemID(rawValue: raw) else {
                return false
            }
            withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                model.pinToolbarItem(item, before: nil)
            }
            return true
        } isTargeted: { targeted in
            toolbarDropTargeted = targeted
        }

        #if os(macOS)
        return toolbarCore
            .contextMenu {
                if !model.isPDFMode {
                    Button {
                        withAnimation(.easeOut(duration: 0.18)) {
                            isCustomizingToolbar.toggle()
                            settingsTool = nil
                        }
                    } label: {
                        Label(isCustomizingToolbar ? "Finish Customizing Toolbar" : "Customize Toolbar…", systemImage: "slider.horizontal.3")
                    }

                    Button {
                        model.requestedSettingsTab = "toolbar"
                        model.showSettingsSheet = true
                    } label: {
                        Label("Toolbar Settings…", systemImage: "gearshape")
                    }

                    Divider()
                }

                Menu("Dock Position") {
                    ForEach(ToolbarDockEdge.allCases, id: \.self) { edge in
                        Button {
                            withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                                model.appSettings.toolbarDockEdge = edge
                            }
                        } label: {
                            if model.appSettings.toolbarDockEdge == edge {
                                Label(edge.rawValue, systemImage: "checkmark")
                            } else {
                                Text(edge.rawValue)
                            }
                        }
                    }
                }

                Button {
                    tuckToolbar()
                } label: {
                    Label("Tuck Toolbar", systemImage: "chevron.up.square")
                }

                if !model.isPDFMode {
                    Divider()
                    Button {
                        model.resetToolbarLayout()
                    } label: {
                        Label("Reset Default Toolbar", systemImage: "arrow.counterclockwise")
                    }
                }
            }
            .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
            .padding(.horizontal, isVertical ? 0 : 14)
            .padding(.vertical, isVertical ? 48 : 0)
        #else
        return toolbarCore
            .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
            .padding(.horizontal, isVertical ? 0 : 14)
            .padding(.vertical, isVertical ? 48 : 0)
        #endif
    }

    @ViewBuilder
    private func toolbarItemView(for item: ToolbarItemID) -> some View {
        if let tool = item.associatedTool {
            if tool == .pen || tool == .sharpie || tool == .highlighter || tool == .fill {
                toolButton(systemName: item.systemImage, tool: tool)
                    .walkthroughAnchor(.canvasDrawingTools)
            } else if tool.isSelectionTool {
                toolButton(systemName: item.systemImage, tool: tool)
                    .walkthroughAnchor(.canvasSelectTool)
            } else {
                toolButton(systemName: item.systemImage, tool: tool)
            }
        } else if item == .scenes {
            if model.isPDFMode {
                pdfPagesToolbarGroup
            } else {
                scenesToolbarGroup
                    .walkthroughAnchor(.canvasScenesGroup)
            }
        } else {
            actionToolbarButton(for: item)
        }
    }

    // MARK: - Dedicated PDF Reader Toolbar & Floating Sub-Bars

    private func exitPDFAnnotationMode() {
        model.setPDFAnnotationMode(false)
        settingsTool = nil
        model.activePDFOverlayTool = .none
        model.activePDFRedactionDrag = nil
        model.dismissPencilSqueezePalette()
    }

    private func togglePDFPagesSubBar() {
        cancelPDFPageNumberInput()
        withAnimation(.spring(response: 0.24, dampingFraction: 0.86)) {
            if activePDFSubBar == .pages {
                activePDFSubBar = .none
            } else {
                activePDFSubBar = .pages
                settingsTool = nil
                if model.showPDFSearchBar {
                    model.closePDFSearch()
                }
                if model.isPDFAnnotationMode {
                    exitPDFAnnotationMode()
                }
            }
        }
    }

    private func togglePDFViewOptionsSubBar() {
        cancelPDFPageNumberInput()
        withAnimation(.spring(response: 0.24, dampingFraction: 0.86)) {
            if activePDFSubBar == .viewOptions {
                activePDFSubBar = .none
            } else {
                activePDFSubBar = .viewOptions
                settingsTool = nil
                if model.showPDFSearchBar {
                    model.closePDFSearch()
                }
                if model.isPDFAnnotationMode {
                    exitPDFAnnotationMode()
                }
            }
        }
    }

    private func togglePDFFindSubBar() {
        cancelPDFPageNumberInput()
        withAnimation(.spring(response: 0.24, dampingFraction: 0.86)) {
            if model.showPDFSearchBar {
                model.closePDFSearch()
            } else {
                activePDFSubBar = .none
                settingsTool = nil
                if model.isPDFAnnotationMode {
                    exitPDFAnnotationMode()
                }
                model.openPDFSearch()
            }
        }
    }

    private func togglePDFAnnotateSubBar() {
        cancelPDFPageNumberInput()
        withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
            if model.isPDFAnnotationMode {
                exitPDFAnnotationMode()
            } else {
                activePDFSubBar = .none
                if model.showPDFSearchBar {
                    model.closePDFSearch()
                }
                model.setPDFAnnotationMode(true)
            }
        }
    }

    private func beginEditingPDFPageNumber() {
        let pageCount = max(model.pdfDocument?.pageCount ?? 1, 1)
        let currentPageNum = min(max(model.currentPDFPageIndex + 1, 1), pageCount)
        pdfPageNumberDraft = "\(currentPageNum)"
        isEditingPDFPageNumber = true
        DispatchQueue.main.async {
            isPDFPageNumberFocused = true
            #if os(macOS)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) {
                if isPDFPageNumberFocused {
                    NSApp.sendAction(#selector(NSText.selectAll(_:)), to: nil, from: nil)
                }
            }
            #endif
        }
    }

    private func commitPDFPageNumberInput() {
        let pageCount = model.pdfDocument?.pageCount ?? 0
        if pageCount > 0,
           let target = PDFSidebarView.parsePageQuery(
               pdfPageNumberDraft,
               currentPageIndex: model.currentPDFPageIndex,
               pageCount: pageCount
           ) {
            model.goToPDFPage(target, recordHistory: true)
        }
        isEditingPDFPageNumber = false
        isPDFPageNumberFocused = false
    }

    private func cancelPDFPageNumberInput() {
        if isEditingPDFPageNumber {
            isEditingPDFPageNumber = false
        }
        if isPDFPageNumberFocused {
            isPDFPageNumberFocused = false
        }
    }

    @ViewBuilder
    private var pdfReaderLeftToolsCluster: some View {
        ToolbarHoverTracker { isHovered in
            Button(action: togglePDFPagesSubBar) {
                Image(systemName: "doc.on.doc")
                    .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13.5, weight: .semibold))
                    .frame(width: toolbarNavBtnW + 6, height: toolbarBtnMinH)
                    .background(
                        activePDFSubBar == .pages
                            ? Color.accentColor.opacity(0.18)
                            : (isHovered ? Color.primary.opacity(0.14) : .clear)
                    )
                    .foregroundColor(activePDFSubBar == .pages ? .accentColor : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .fastTooltip("Pages", edge: toolbarTooltipEdge)
            .pointingHand()
        }

        ToolbarHoverTracker { isHovered in
            Button(action: togglePDFViewOptionsSubBar) {
                Image(systemName: "eye")
                    .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13.5, weight: .semibold))
                    .frame(width: toolbarNavBtnW + 6, height: toolbarBtnMinH)
                    .background(
                        activePDFSubBar == .viewOptions
                            ? Color.accentColor.opacity(0.18)
                            : (isHovered ? Color.primary.opacity(0.14) : .clear)
                    )
                    .foregroundColor(activePDFSubBar == .viewOptions ? .accentColor : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .fastTooltip("View Options", edge: toolbarTooltipEdge)
            .pointingHand()
        }

        ToolbarHoverTracker { isHovered in
            Button(action: togglePDFFindSubBar) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13.5, weight: .semibold))
                    .frame(width: toolbarNavBtnW + 6, height: toolbarBtnMinH)
                    .background(
                        model.showPDFSearchBar
                            ? Color.accentColor.opacity(0.18)
                            : (isHovered ? Color.primary.opacity(0.14) : .clear)
                    )
                    .foregroundColor(model.showPDFSearchBar ? .accentColor : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .fastTooltip("Find in PDF", shortcut: "⌘F", edge: toolbarTooltipEdge)
            .pointingHand()
        }
    }

    @ViewBuilder
    private func pdfReaderZoomCluster(isVertical: Bool) -> some View {
        PDFZoomClusterView(
            model: model,
            isVertical: isVertical,
            toolbarNavBtnW: toolbarNavBtnW,
            toolbarBtnMinH: toolbarBtnMinH,
            toolbarTooltipEdge: toolbarTooltipEdge
        )
    }

    @ViewBuilder
    private var pdfReaderRightActionsCluster: some View {
        ToolbarHoverTracker { isHovered in
            Button(action: togglePDFAnnotateSubBar) {
                Image(systemName: "scribble")
                    .font(.system(size: toolbarNavBtnW > 30 ? 16 : 14.5, weight: .semibold))
                    .frame(width: toolbarNavBtnW + 8, height: toolbarBtnMinH)
                    .background(model.isPDFAnnotationMode ? Color.accentColor : (isHovered ? Color.primary.opacity(0.14) : Color.primary.opacity(0.07)))
                    .foregroundColor(model.isPDFAnnotationMode ? .white : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .fastTooltip(model.isPDFAnnotationMode ? "Hide Annotation Tools" : "Annotate PDF", edge: toolbarTooltipEdge)
            .pointingHand()
        }

        Divider()
            .frame(
                width: model.appSettings.toolbarDockEdge.isVertical ? toolbarDividerH : nil,
                height: model.appSettings.toolbarDockEdge.isVertical ? nil : toolbarDividerH
            )

        ToolbarHoverTracker { isHovered in
            Button(action: {
                activePDFSubBar = .none
                model.printCurrentPDF()
            }) {
                Image(systemName: "printer")
                    .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13.5, weight: .semibold))
                    .frame(width: toolbarNavBtnW + 6, height: toolbarBtnMinH)
                    .background(isHovered ? Color.primary.opacity(0.14) : .clear)
                    .foregroundColor(.primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .fastTooltip("Print PDF", shortcut: "⌘P", edge: toolbarTooltipEdge)
            .pointingHand()
        }

        ToolbarHoverTracker { isHovered in
            Button(action: {
                activePDFSubBar = .none
                model.showPDFExportOptions = true
            }) {
                Image(systemName: "square.and.arrow.up")
                    .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13.5, weight: .semibold))
                    .frame(width: toolbarNavBtnW + 6, height: toolbarBtnMinH)
                    .background(isHovered ? Color.primary.opacity(0.14) : .clear)
                    .foregroundColor(.primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .fastTooltip("Export PDF…", edge: toolbarTooltipEdge)
            .pointingHand()
        }

        actionToolbarButton(for: .home)
            .walkthroughAnchor(.canvasHomeMore)
    }

    @ViewBuilder
    private func pdfReaderToolbarContent(isVertical: Bool) -> some View {
        pdfSidebarToggleButton
        Divider()
            .frame(width: isVertical ? toolbarDividerH : nil, height: isVertical ? nil : toolbarDividerH)
        pdfReaderLeftToolsCluster
        Divider()
            .frame(width: isVertical ? toolbarDividerH : nil, height: isVertical ? nil : toolbarDividerH)
        pdfPageNavControls
        Divider()
            .frame(width: isVertical ? toolbarDividerH : nil, height: isVertical ? nil : toolbarDividerH)
        pdfReaderZoomCluster(isVertical: isVertical)
        Divider()
            .frame(width: isVertical ? toolbarDividerH : nil, height: isVertical ? nil : toolbarDividerH)
        pdfReaderRightActionsCluster
    }

    private var pdfPagesSubBar: some View {
        ContentPDFPagesSubBarView(
            model: model,
            activePDFSubBar: $activePDFSubBar,
            toolbarNavBtnW: toolbarNavBtnW,
            toolbarBtnMinW: toolbarBtnMinW,
            toolbarBtnMinH: toolbarBtnMinH,
            toolbarTooltipEdge: toolbarTooltipEdge
        )
    }

    private var pdfViewOptionsSubBar: some View {
        ContentPDFViewOptionsSubBarView(
            model: model,
            activePDFSubBar: $activePDFSubBar,
            toolbarNavBtnW: toolbarNavBtnW,
            toolbarBtnMinW: toolbarBtnMinW,
            toolbarBtnMinH: toolbarBtnMinH,
            toolbarTooltipEdge: toolbarTooltipEdge
        )
    }

    private var pdfAnnotationSubBar: some View {
        ContentPDFAnnotationSubBarView(
            model: model,
            settingsTool: $settingsTool,
            toolbarNavBtnW: toolbarNavBtnW,
            toolbarBtnMinW: toolbarBtnMinW,
            toolbarBtnMinH: toolbarBtnMinH,
            toolbarIconFont: toolbarIconFont,
            toolbarTooltipEdge: toolbarTooltipEdge
        )
    }

    private var pdfSidebarToggleButton: some View {
        ToolbarHoverTracker { isHovered in
            Button(action: {
                withAnimation(.spring(response: 0.28, dampingFraction: 0.88)) {
                    model.showPDFSidebar.toggle()
                }
            }) {
                Image(systemName: "sidebar.left")
                    .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13.5, weight: .semibold))
                    .frame(width: toolbarNavBtnW + 4, height: toolbarBtnMinH)
                    .background(
                        model.showPDFSidebar
                            ? Color.accentColor.opacity(0.18)
                            : (isHovered ? Color.primary.opacity(0.14) : .clear)
                    )
                    .foregroundColor(model.showPDFSidebar ? .accentColor : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .freeformToolbarToolDepth(
                        isActive: model.showPDFSidebar,
                        isHovered: isHovered,
                        activeColor: .accentColor,
                        isDark: model.appSettings.isDarkMode
                    )
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .fastTooltip("Toggle Sidebar", shortcut: "⌘\\", edge: toolbarTooltipEdge)
            .pointingHand()
        }
    }

    private var pdfPageNavControls: some View {
        let pdf = model.pdfDocument
        let pageCount = pdf?.pageCount ?? 0
        let currentIdx = model.currentPDFPageIndex
        let isTwoPage = pdf?.scrollMode == .twoPage
        let spreadLeft = (currentIdx / 2) * 2
        let canPrev = isTwoPage ? spreadLeft > 0 : currentIdx > 0
        let canNext = isTwoPage ? (spreadLeft + 2 < pageCount) : (currentIdx + 1 < pageCount)
        let isVertical = model.appSettings.toolbarDockEdge.isVertical
        let navLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 2))
            : AnyLayout(HStackLayout(spacing: 2))

        return navLayout {
            ToolbarHoverTracker(enabled: canPrev) { isHovered in
                Button(action: {
                    cancelPDFPageNumberInput()
                    model.previousPDFPage()
                }) {
                    Image(systemName: isVertical ? "chevron.up" : "chevron.left")
                        .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13, weight: .semibold))
                        .frame(width: toolbarNavBtnW, height: isVertical ? 26 : toolbarBtnMinH)
                        .background(isHovered ? Color.primary.opacity(0.14) : .clear)
                        .foregroundColor(canPrev ? .primary : .secondary.opacity(0.45))
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                        .freeformToolbarToolDepth(
                            isActive: false,
                            isHovered: isHovered,
                            activeColor: nil,
                            isDark: model.appSettings.isDarkMode,
                            isDisabled: !canPrev
                        )
                        .pencilHoverEffect()
                }
                .buttonStyle(.plain)
                .disabled(!canPrev)
                .fastTooltip("Previous Page", shortcut: ",", edge: toolbarTooltipEdge)
                .pointingHand()
            }

            pdfInlinePageNumberControl

            ToolbarHoverTracker(enabled: canNext) { isHovered in
                Button(action: {
                    cancelPDFPageNumberInput()
                    model.nextPDFPage()
                }) {
                    Image(systemName: isVertical ? "chevron.down" : "chevron.right")
                        .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13, weight: .semibold))
                        .frame(width: toolbarNavBtnW, height: isVertical ? 26 : toolbarBtnMinH)
                        .background(isHovered ? Color.primary.opacity(0.14) : .clear)
                        .foregroundColor(canNext ? .primary : .secondary.opacity(0.45))
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                        .freeformToolbarToolDepth(
                            isActive: false,
                            isHovered: isHovered,
                            activeColor: nil,
                            isDark: model.appSettings.isDarkMode,
                            isDisabled: !canNext
                        )
                        .pencilHoverEffect()
                }
                .buttonStyle(.plain)
                .disabled(!canNext)
                .fastTooltip("Next Page", shortcut: ".", edge: toolbarTooltipEdge)
                .pointingHand()
            }
        }
    }

    private var pdfPagesToolbarGroup: some View {
        HStack(spacing: 2) {
            pdfSidebarToggleButton
            pdfPageNavControls
        }
    }

    @ViewBuilder
    private var pdfInlinePageNumberControl: some View {
        let pdf = model.pdfDocument
        let pageCount = max(pdf?.pageCount ?? 1, 1)
        let currentPageNum = min(max(model.currentPDFPageIndex + 1, 1), pageCount)
        let pageBadgeText: String = {
            if pdf?.scrollMode == .twoPage && pageCount > 1 {
                let left = (min(max(model.currentPDFPageIndex, 0), pageCount - 1) / 2) * 2
                let right = left + 1
                if right < pageCount {
                    return "\(left + 1)–\(right + 1) / \(pageCount)"
                }
                return "\(left + 1) / \(pageCount)"
            }
            return "\(currentPageNum) / \(pageCount)"
        }()

        if isEditingPDFPageNumber {
            HStack(spacing: 4) {
                TextField("", text: $pdfPageNumberDraft)
                    .textFieldStyle(.plain)
                    .font(.system(size: 12, weight: .semibold).monospacedDigit())
                    .multilineTextAlignment(.center)
                    #if os(iOS)
                    .keyboardType(.numberPad)
                    #endif
                    .focused($isPDFPageNumberFocused)
                    .frame(width: max(30, CGFloat(String(pageCount).count) * 9 + 14))
                    .padding(.horizontal, 4)
                    .padding(.vertical, 3)
                    .background(Color.primary.opacity(0.10))
                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .stroke(Color.accentColor.opacity(0.8), lineWidth: 1.25)
                    )
                    .onSubmit {
                        commitPDFPageNumberInput()
                    }
                    .onKeyPress(.escape) {
                        cancelPDFPageNumberInput()
                        return .handled
                    }
                Text("/ \(pageCount)")
                    .font(.system(size: 12, weight: .semibold).monospacedDigit())
                    .foregroundColor(.secondary)
                    .lineLimit(1)
            }
            .padding(.horizontal, 6)
            .frame(minHeight: toolbarBtnMinH)
        } else {
            ToolbarHoverTracker { isHovered in
                Button(action: {
                    beginEditingPDFPageNumber()
                }) {
                    Text(pageBadgeText)
                        .font(.system(size: 12, weight: .semibold).monospacedDigit())
                        .lineLimit(1)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 6)
                        .frame(minHeight: toolbarBtnMinH)
                        .background(isHovered ? Color.primary.opacity(0.14) : .clear)
                        .foregroundColor(.primary)
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                        .pencilHoverEffect()
                }
                .buttonStyle(.plain)
                .fastTooltip("Jump to Page", shortcut: "⌘G", edge: toolbarTooltipEdge)
                .pointingHand()
            }
        }
    }

    private var scenesToolbarGroup: some View {
        let hasScenes = !model.scenes.isEmpty
        let isVertical = model.appSettings.toolbarDockEdge.isVertical
        let groupLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 2))
            : AnyLayout(HStackLayout(spacing: 2))

        return groupLayout {
            ToolbarHoverTracker(enabled: hasScenes) { isHovered in
                Button(action: {
                    guard canHandleToolbarTap else { return }
                    model.goToPreviousScene()
                }) {
                    Image(systemName: isVertical ? "chevron.up" : "chevron.left")
                        .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13, weight: .semibold))
                        .frame(width: toolbarNavBtnW, height: isVertical ? 26 : toolbarBtnMinH)
                        .background(isHovered ? Color.primary.opacity(0.14) : .clear)
                        .foregroundColor(hasScenes ? .primary : .secondary.opacity(0.45))
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                        .freeformToolbarToolDepth(
                            isActive: false,
                            isHovered: isHovered,
                            activeColor: nil,
                            isDark: model.appSettings.isDarkMode,
                            isDisabled: !hasScenes
                        )
                        .pencilHoverEffect()
                }
                .buttonStyle(.plain)
                .disabled(!hasScenes)
                .fastTooltip("Previous Scene", shortcut: ",", edge: toolbarTooltipEdge)
                .pointingHand()
            }

            scenesMenu

            ToolbarHoverTracker(enabled: hasScenes) { isHovered in
                Button(action: {
                    guard canHandleToolbarTap else { return }
                    model.goToNextScene()
                }) {
                    Image(systemName: isVertical ? "chevron.down" : "chevron.right")
                        .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13, weight: .semibold))
                        .frame(width: toolbarNavBtnW, height: isVertical ? 26 : toolbarBtnMinH)
                        .background(isHovered ? Color.primary.opacity(0.14) : .clear)
                        .foregroundColor(hasScenes ? .primary : .secondary.opacity(0.45))
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                        .freeformToolbarToolDepth(
                            isActive: false,
                            isHovered: isHovered,
                            activeColor: nil,
                            isDark: model.appSettings.isDarkMode,
                            isDisabled: !hasScenes
                        )
                        .pencilHoverEffect()
                }
                .buttonStyle(.plain)
                .disabled(!hasScenes)
                .fastTooltip("Next Scene", shortcut: ".", edge: toolbarTooltipEdge)
                .pointingHand()
            }
        }
    }

    private func actionToolbarButton(for item: ToolbarItemID) -> some View {
        let isActive = isToolbarItemActive(item)
        let isDisabled = isToolbarItemDisabled(item)
        let isDestructive = item == .clear

        return ToolbarHoverTracker(enabled: !isDisabled) { isHovered in
            Button(action: {
                guard item == .home || canHandleToolbarTap else { return }
                performToolbarAction(for: item)
            }) {
                Image(systemName: dynamicIcon(for: item))
                    .font(toolbarIconFont)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 6)
                    .frame(minWidth: toolbarBtnMinW, minHeight: toolbarBtnMinH)
                    .background(
                        isActive ? Color.accentColor :
                        isHovered ? Color.primary.opacity(0.14) : .clear
                    )
                    .foregroundColor(
                        isDisabled ? .secondary.opacity(0.45) :
                        isActive ? .white :
                        isDestructive ? .red : .primary
                    )
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .freeformToolbarToolDepth(
                        isActive: isActive,
                        isHovered: isHovered,
                        activeColor: .accentColor,
                        isDark: model.appSettings.isDarkMode,
                        isDisabled: isDisabled
                    )
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .disabled(isDisabled)
            .fastTooltip(dynamicTooltip(for: item), shortcut: shortcutLabel(for: item), edge: toolbarTooltipEdge)
            .pointingHand()
        }
    }

    private func customizingToolbarChip(for item: ToolbarItemID) -> some View {
        let isVertical = model.appSettings.toolbarDockEdge.isVertical
        let isDropTarget = dropTargetedToolbarItem == item
        return ZStack(alignment: .topTrailing) {
            Image(systemName: dynamicIcon(for: item))
                .font(toolbarIconFont)
                .frame(width: toolbarBtnMinW, height: toolbarBtnMinH)
                .background(Color.primary.opacity(0.10))
                .foregroundColor(.primary)
                .clipShape(Capsule())
                .contentShape(Capsule())
                .overlay(alignment: isVertical ? .top : .leading) {
                    if isDropTarget {
                        Capsule()
                            .fill(Color.accentColor)
                            .frame(width: isVertical ? 26 : 3, height: isVertical ? 3 : 24)
                            .offset(x: isVertical ? 0 : -5, y: isVertical ? -5 : 0)
                    }
                }

            Button(action: {
                withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                    model.unpinToolbarItem(item)
                }
            }) {
                Image(systemName: "minus.circle.fill")
                    .font(.system(size: 13))
                    .foregroundStyle(.white, .red)
            }
            .buttonStyle(.plain)
            .offset(x: 3, y: -3)
            .help("Move \(item.title) to More")
            .pointingHand()
        }
        .help("Drag to reorder or drop in tray to move to More")
        .draggable(item.rawValue)
        .dropDestination(for: String.self) { payloads, _ in
            dropTargetedToolbarItem = nil
            guard let raw = payloads.first, let dropped = ToolbarItemID(rawValue: raw) else { return false }
            withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                model.pinToolbarItem(dropped, before: item)
            }
            return true
        } isTargeted: { targeted in
            dropTargetedToolbarItem = targeted ? item : (dropTargetedToolbarItem == item ? nil : dropTargetedToolbarItem)
        }
    }

    private var customizeToolbarTray: some View {
        ContentCustomizeToolbarTrayView(
            model: model,
            windowHeight: windowHeight,
            onCycleDockEdge: cycleToolbarDockEdge
        )
    }

    private func cycleToolbarDockEdge() {
        let edges = ToolbarDockEdge.allCases
        if let idx = edges.firstIndex(of: model.appSettings.toolbarDockEdge) {
            withAnimation(.spring(response: 0.28, dampingFraction: 0.85)) {
                model.appSettings.toolbarDockEdge = edges[(idx + 1) % edges.count]
            }
        }
    }

    fileprivate static func dynamicIcon(for item: ToolbarItemID, model: DrawingModel) -> String {
        switch item {
        case .home:
            return "xmark"
        case .scenes:
            return model.isPDFMode ? "doc.text" : item.systemImage
        case .pointer:
            return model.lastSelectionTool == .select ? "lasso" : "cursorarrow"
        case .darkMode:
            return model.appSettings.themeMode.systemImage
        case .warmPaper:
            return model.appSettings.isWarmPaper ? "cup.and.saucer.fill" : "cup.and.saucer"
        case .singleTapOptions:
            return model.appSettings.revealSettingsOnSingleTap ? "hand.tap.fill" : "hand.tap"
        default:
            return item.systemImage
        }
    }

    private func dynamicIcon(for item: ToolbarItemID) -> String {
        Self.dynamicIcon(for: item, model: model)
    }

    fileprivate static func shortcutLabel(for item: ToolbarItemID, model: DrawingModel) -> String? {
        if item == .clear {
            return model.hasSelectedItems ? "⌫" : nil
        }
        return item.shortcutLabel
    }

    private func shortcutLabel(for item: ToolbarItemID) -> String? {
        Self.shortcutLabel(for: item, model: model)
    }

    fileprivate static func moreMenuLabel(for item: ToolbarItemID, model: DrawingModel) -> String {
        switch item {
        case .scenes: return model.isPDFMode ? "Pages" : "Scenes"
        case .pointer: return "Select"
        case .clear: return model.hasSelectedItems ? "Delete Selected" : "Clear Board"
        case .darkMode: return "Theme: \(model.appSettings.themeMode.rawValue)"
        case .warmPaper: return model.appSettings.isWarmPaper ? "Crisp Paper" : "Warm Paper"
        case .singleTapOptions: return "Single-Tap Options"
        case .pencilOnly: return "Pencil Only"
        case .importPhoto: return "Import Photo"
        case .importImage: return "Import Image"
        case .openFile: return "Open .wb"
        case .exportWB: return "Save .wb"
        case .exportPNG: return "Export PNG"
        case .exportJPEG: return "Export JPEG"
        case .exportPDF: return "Export PDF"
        case .fitContent: return model.isPDFMode ? "Fit Page" : "Fit Content"
        case .renameTissue: return "Rename Board"
        case .help: return "Help & Shortcuts"
        case .about: return "About"
        default: return item.title
        }
    }

    private func moreMenuLabel(for item: ToolbarItemID) -> String {
        Self.moreMenuLabel(for: item, model: model)
    }

    private func dynamicTooltip(for item: ToolbarItemID) -> String {
        let hasSelection = model.hasSelectedItems
        switch item {
        case .home: return model.isPDFMode ? "Close PDF" : "Close Board"
        case .clear: return hasSelection ? "Delete Selected" : "Clear Board"
        case .darkMode: return model.appSettings.themeMode.toggleTooltip
        case .warmPaper: return model.appSettings.isWarmPaper ? "Switch to Crisp White Paper" : "Switch to Warm Café Napkin Paper"
        case .renameTissue: return "Rename Board"
        case .fitContent: return model.isPDFMode ? "Fit Page" : "Fit All Content"
        case .singleTapOptions: return "Show Options on Single Tap"
        case .pencilOnly: return "Draw with Apple Pencil Only"
        case .importPhoto: return "Import from Photos"
        case .importImage: return "Import Image File…"
        case .openFile: return "Open .wb File…"
        case .help: return "Help & Shortcuts"
        case .about: return "About Whiteboard"
        default: return item.title
        }
    }

    fileprivate static func isToolbarItemActive(_ item: ToolbarItemID, model: DrawingModel) -> Bool {
        if let tool = item.associatedTool {
            return model.currentTool == tool
        }
        switch item {
        case .warmPaper: return model.appSettings.isWarmPaper && !model.appSettings.isDarkMode
        case .singleTapOptions: return model.appSettings.revealSettingsOnSingleTap
        case .pencilOnly: return model.appSettings.pencilOnly
        default: return false
        }
    }

    private func isToolbarItemActive(_ item: ToolbarItemID) -> Bool {
        Self.isToolbarItemActive(item, model: model)
    }

    fileprivate static func isToolbarItemDisabled(_ item: ToolbarItemID, model: DrawingModel) -> Bool {
        let hasSelection = model.hasSelectedItems
        let isEmptyCanvas = model.strokes.isEmpty && model.placedImages.isEmpty && model.fills.isEmpty && model.shapes.isEmpty && model.textLabels.isEmpty
        switch item {
        case .undo: return !model.canUndo
        case .redo: return !model.canRedo
        case .clear: return isEmptyCanvas
        case .cut, .copy, .bringToFront, .sendToBack: return !hasSelection
        case .renameTissue: return model.currentBoardId == nil
        default: return false
        }
    }

    private func isToolbarItemDisabled(_ item: ToolbarItemID) -> Bool {
        Self.isToolbarItemDisabled(item, model: model)
    }

    private func performToolbarAction(for item: ToolbarItemID, isFromMoreMenu: Bool = false) {
        let hasSelection = model.hasSelectedItems
        switch item {
        case .pen, .sharpie, .highlighter, .fill, .shape, .text, .eraser, .pointer, .select:
            if let tool = item.associatedTool {
                let isSel = tool.isSelectionTool
                let canonicalTool: Tool = isSel ? .pointer : tool
                let targetTool: Tool = isSel ? model.lastSelectionTool : tool
                let wasSelected = (isSel ? model.currentTool.isSelectionTool : model.currentTool == tool) && model.activePDFOverlayTool == .none
                let hasOptions = (canonicalTool != .text)
                let canonicalItem: ToolbarItemID = isSel ? .pointer : item
                let isInMoreMenu = isFromMoreMenu || !model.pinnedToolbarItems.contains(canonicalItem)
                if isInMoreMenu {
                    if !wasSelected {
                        model.selectTool(targetTool)
                    }
                    settingsTool = hasOptions ? canonicalTool : nil
                } else if wasSelected {
                    settingsTool = (settingsTool == canonicalTool || !hasOptions) ? nil : canonicalTool
                } else {
                    model.selectTool(targetTool)
                    settingsTool = (model.appSettings.revealSettingsOnSingleTap && hasOptions) ? canonicalTool : nil
                }
            }
        case .scenes:
            showScenes.toggle()
        case .home:
            model.closeBoard()
        case .undo:
            model.undo()
        case .redo:
            model.redo()
        case .clear:
            if hasSelection { model.deleteSelected() } else { model.showClearConfirmation = true }
        case .cut:
            model.cutSelected()
        case .copy:
            model.copySelected()
        case .paste:
            model.paste()
        case .bringToFront:
            model.bringSelectedToFront()
        case .sendToBack:
            model.sendSelectedToBack()
        case .importPhoto:
            #if os(iOS)
            showPhotosPicker = true
            #endif
        case .importImage:
            showImageImporter = true
        case .center:
            model.needsRecenter = true
        case .fitContent:
            model.needsFitToContent = true
        case .darkMode:
            model.cycleThemeMode()
        case .warmPaper:
            if model.appSettings.isDarkMode { model.appSettings.isDarkMode = false }
            model.appSettings.isWarmPaper.toggle()
        case .renameTissue:
            if let id = model.currentBoardId,
               let board = model.boards.first(where: { $0.id == id }) {
                renameTissueText = board.name
                showRenameTissue = true
            }
        case .singleTapOptions:
            model.appSettings.revealSettingsOnSingleTap.toggle()
        case .pencilOnly:
            model.appSettings.pencilOnly.toggle()
        case .exportWB:
            exportFormat = .wb; exportAction()
        case .exportPNG:
            exportFormat = .png; exportAction()
        case .exportJPEG:
            exportFormat = .jpeg; exportAction()
        case .exportPDF:
            exportFormat = .pdf; exportAction()
        case .openFile:
            showImporter = true
        case .help:
            model.showHelp = true
        case .about:
            model.showAbout = true
        }
    }

    fileprivate static func iconName(_ bg: CanvasBackground) -> String {
        switch bg {
        case .none: return "rectangle"
        case .grid: return "grid"
        case .dots: return "circle.grid.2x2"
        case .ruled: return "line.horizontal.3"
        }
    }

    private func iconName(_ bg: CanvasBackground) -> String {
        Self.iconName(bg)
    }

    #if os(iOS) && !targetEnvironment(macCatalyst)
    // `settingsSidebarContent` moved into `ContentIOSSettingsSidebarView` inside `ContentCanvasHUDAndOverlaysView`.
    #endif

    // MARK: - Scenes Popover & Floating Navigator

    private var scenesMenu: some View {
        #if os(iOS)
        let popoverArrowEdge: Edge = .top
        #else
        let popoverArrowEdge: Edge = .bottom
        #endif
        let maxPopoverHeight = max(220, windowHeight - 130)

        return ToolbarHoverTracker { isHovered in
            Button(action: {
                guard canHandleToolbarTap else { return }
                showScenes.toggle()
            }) {
                ZStack(alignment: .topTrailing) {
                    Image(systemName: "rectangle.stack")
                        .font(toolbarIconFont)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 6)
                        .frame(minWidth: toolbarBtnMinW, minHeight: toolbarBtnMinH)
                        .background(isHovered || showScenes ? Color.primary.opacity(0.14) : .clear)
                        .foregroundColor(showScenes ? .accentColor : .primary)
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                        .freeformToolbarToolDepth(
                            isActive: showScenes,
                            isHovered: isHovered,
                            activeColor: .accentColor,
                            isDark: model.appSettings.isDarkMode
                        )
                        .pencilHoverEffect()

                    if !model.scenes.isEmpty {
                        Text("\(model.scenes.count)")
                            .font(.system(size: 9, weight: .bold).monospacedDigit())
                            .foregroundColor(.white)
                            .padding(.horizontal, 4)
                            .padding(.vertical, 1)
                            .background(Color.accentColor)
                            .clipShape(Capsule())
                            .offset(x: 2, y: -1)
                    }
                }
            }
            .buttonStyle(.plain)
            .fastTooltip("Scenes", shortcut: "⇧X", edge: toolbarTooltipEdge)
            .pointingHand()
        }
        .popover(isPresented: $showScenes, attachmentAnchor: .rect(.bounds), arrowEdge: popoverArrowEdge) {
            VStack(spacing: 0) {
                // Header
                HStack(spacing: 6) {
                    Text("Scenes")
                        .font(.system(size: 13, weight: .semibold))
                    Spacer()
                    if !model.scenes.isEmpty {
                        if let active = model.activeScene {
                            Button(action: {
                                showScenes = false
                                exportSceneTarget = active
                                exportFormat = .singleScenePDF
                                exportAction()
                            }) {
                                Image(systemName: "square.and.arrow.up")
                                    .font(.system(size: 12, weight: .medium))
                                    .frame(width: 26, height: 24)
                                    .background(Color.primary.opacity(0.08))
                                    .foregroundColor(.primary)
                                    .clipShape(Capsule())
                            }
                            .buttonStyle(.plain)
                            .help("Export Active Scene (\(active.name)) as PDF")
                            .pointingHand()
                        }

                        Button(action: {
                            showScenes = false
                            exportSceneTarget = nil
                            exportFormat = .scenesPDF
                            exportAction()
                        }) {
                            Image(systemName: "doc.richtext")
                                .font(.system(size: 12, weight: .medium))
                                .frame(width: 26, height: 24)
                                .background(Color.primary.opacity(0.08))
                                .foregroundColor(.primary)
                                .clipShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .help("Export All Scenes as Multi-Page PDF")
                        .pointingHand()
                    }
                    Button(action: { model.addScene() }) {
                        Label("Add", systemImage: "plus")
                            .font(.system(size: 12, weight: .medium))
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(Color.accentColor.opacity(0.16))
                            .foregroundColor(.accentColor)
                            .clipShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .help("Save Current View as Scene")
                    .pointingHand()
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)

                Divider().opacity(0.45)

                if model.scenes.isEmpty {
                    VStack(spacing: 8) {
                        Image(systemName: "rectangle.stack")
                            .font(.system(size: 24))
                            .foregroundColor(.secondary.opacity(0.7))
                        Text("No Scenes Yet")
                            .font(.system(size: 13, weight: .semibold))
                        Text("Bookmark regions of your board to jump between ideas like slides.")
                            .font(.caption)
                            .foregroundColor(.secondary)
                            .multilineTextAlignment(.center)
                        Button(action: { model.addScene() }) {
                            Label("Add Current View", systemImage: "plus")
                                .font(.caption.weight(.semibold))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                        }
                        .liquidGlassProminentButton()
                        .pointingHand()
                        .padding(.top, 2)
                    }
                    .padding(16)
                } else {
                    let listHeight = min(CGFloat(model.scenes.count) * 48 + 12, maxPopoverHeight - 50)
                    List {
                        ForEach(Array(model.scenes.enumerated()), id: \.element.id) { index, scene in
                            sceneRow(scene: scene, index: index)
                                .listRowBackground(Color.clear)
                                .listRowSeparator(.hidden)
                                .listRowInsets(EdgeInsets(top: 2, leading: 8, bottom: 2, trailing: 8))
                                .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                                    Button(role: .destructive) {
                                        model.deleteScene(id: scene.id)
                                    } label: {
                                        Label("Delete", systemImage: "trash")
                                    }
                                }
                                .swipeActions(edge: .leading, allowsFullSwipe: true) {
                                    Button {
                                        renameSceneText = scene.name
                                        renamingSceneId = scene.id
                                    } label: {
                                        Label("Rename", systemImage: "pencil")
                                    }
                                    .tint(.accentColor)
                                }
                        }
                        .onMove { source, destination in
                            model.moveScenes(fromOffsets: source, toOffset: destination)
                        }
                    }
                    .listStyle(.plain)
                    .scrollContentBackground(.hidden)
                    .frame(height: max(56, listHeight))
                }
            }
            .frame(width: 308)
            .preferredColorScheme(model.appSettings.isDarkMode ? .dark : .light)
            .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
        }
    }

    private func sceneRow(scene: CanvasScene, index: Int) -> some View {
        let _ = model.sceneThumbnailRevision
        let thumb = model.sceneThumbnail(for: scene)
        let isActive = model.activeSceneId == scene.id
        return HStack(spacing: 8) {
            // Lazy mini-thumbnail preview (rendered off-main-thread only when popover opens)
            ZStack(alignment: .bottomLeading) {
                Group {
                    if let thumb {
                        #if os(macOS)
                        Image(nsImage: thumb).resizable().aspectRatio(contentMode: .fill)
                        #else
                        Image(uiImage: thumb).resizable().aspectRatio(contentMode: .fill)
                        #endif
                    } else {
                        Color.primary.opacity(0.06)
                    }
                }
                .frame(width: 44, height: 33)
                .clipShape(RoundedRectangle(cornerRadius: 5))
                .overlay(
                    RoundedRectangle(cornerRadius: 5)
                        .stroke(isActive ? Color.accentColor : Color.primary.opacity(0.15), lineWidth: isActive ? 1.5 : 0.5)
                )

                Text("\(index + 1)")
                    .font(.system(size: 9, weight: .bold).monospacedDigit())
                    .foregroundColor(.white)
                    .padding(.horizontal, 4)
                    .padding(.vertical, 1)
                    .background(isActive ? Color.accentColor : Color.black.opacity(0.55))
                    .clipShape(Capsule())
                    .padding(2)
            }

            if renamingSceneId == scene.id {
                TextField("Scene name", text: $renameSceneText)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12))
                    .onSubmit {
                        model.renameScene(id: scene.id, to: renameSceneText)
                        renamingSceneId = nil
                    }
                Button(action: {
                    model.renameScene(id: scene.id, to: renameSceneText)
                    renamingSceneId = nil
                }) {
                    Image(systemName: "checkmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(.accentColor)
                        .frame(width: 24, height: 24)
                        .background(Color.accentColor.opacity(0.12))
                        .clipShape(RoundedRectangle(cornerRadius: 6))
                }
                .buttonStyle(.plain)
                .help("Save Name")
                .pointingHand()
            } else {
                Button(action: {
                    model.goToScene(scene)
                    showScenes = false
                }) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(scene.name)
                            .font(.system(size: 12.5, weight: isActive ? .semibold : .regular))
                            .foregroundColor(.primary)
                            .lineLimit(1)
                        Text("\(Int((scene.cgScale * 100).rounded()))%")
                            .font(.system(size: 10).monospacedDigit())
                            .foregroundColor(.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .pointingHand()

                HStack(spacing: 2) {
                    Button(action: {
                        showScenes = false
                        exportSceneTarget = scene
                        exportFormat = .singleScenePDF
                        exportAction()
                    }) {
                        Image(systemName: "square.and.arrow.up")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundColor(.secondary)
                            .frame(width: 24, height: 24)
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .help("Export Scene as PDF")
                    .pointingHand()

                    Button(action: {
                        model.updateSceneToCurrentView(id: scene.id)
                    }) {
                        Image(systemName: "viewfinder")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundColor(.secondary)
                            .frame(width: 24, height: 24)
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .help("Update to Current View")
                    .pointingHand()

                    Button(action: {
                        renameSceneText = scene.name
                        renamingSceneId = scene.id
                    }) {
                        Image(systemName: "pencil")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundColor(.secondary)
                            .frame(width: 24, height: 24)
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .help("Rename Scene")
                    .pointingHand()

                    Button(role: .destructive, action: {
                        model.deleteScene(id: scene.id)
                    }) {
                        Image(systemName: "trash")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundColor(.red.opacity(0.85))
                            .frame(width: 24, height: 24)
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .help("Delete Scene")
                    .pointingHand()
                }
            }
        }
        .contextMenu {
            if index > 0 {
                Button {
                    model.moveScene(id: scene.id, direction: -1)
                } label: {
                    Label("Move Up", systemImage: "arrow.up")
                }
            }
            if index < model.scenes.count - 1 {
                Button {
                    model.moveScene(id: scene.id, direction: 1)
                } label: {
                    Label("Move Down", systemImage: "arrow.down")
                }
            }
            Button {
                model.updateSceneToCurrentView(id: scene.id)
            } label: {
                Label("Update to Current View", systemImage: "viewfinder")
            }
            Button {
                renameSceneText = scene.name
                renamingSceneId = scene.id
            } label: {
                Label("Rename", systemImage: "pencil")
            }
            Divider()
            Button(role: .destructive) {
                model.deleteScene(id: scene.id)
            } label: {
                Label("Delete", systemImage: "trash")
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .background(
            RoundedRectangle(cornerRadius: 8)
                .fill(isActive ? Color.accentColor.opacity(0.12) : Color.primary.opacity(0.03))
        )
    }

    private var settingsMenu: some View {
        ContentMoreToggleButton(
            showSettingsSidebar: $showSettingsSidebar,
            showScenes: $showScenes,
            isCustomizingToolbar: $isCustomizingToolbar,
            isDark: model.appSettings.isDarkMode,
            toolbarIconFont: toolbarIconFont,
            toolbarBtnMinW: toolbarBtnMinW,
            toolbarBtnMinH: toolbarBtnMinH,
            toolbarTooltipEdge: toolbarTooltipEdge
        )
    }

    private func handleImageDrop(providers: [NSItemProvider]) -> Bool {
        ExternalFileDrop.loadDroppedFiles(from: providers, allowImages: true) { payloads, unsupported in
            model.handleDroppedFiles(payloads, unsupportedCount: unsupported, allowImages: true)
        }
    }

    private func handlePencilSqueeze(_ phase: PencilSqueezeGesturePhase) {
        guard case .ended(let value) = phase else { return }
        guard !model.showWelcome && !model.showAbout && !model.showHelp && !model.showSettingsSheet && !model.showCanvasWalkthrough else { return }
        // Radial palette must NEVER open in PDF Reading Mode — only in Canvas Mode or PDF Annotation Mode.
        guard !(model.isPDFMode && !model.isPDFAnnotationMode) else {
            model.dismissPencilSqueezePalette()
            return
        }
        switch preferredPencilSqueezeAction {
        case .ignore:
            return
        case .switchEraser:
            model.dismissPencilSqueezePalette()
            model.toggleEraserFromPencil()
        case .switchPrevious:
            model.dismissPencilSqueezePalette()
            model.switchToPreviousToolFromPencil()
        default:
            showScenes = false
            showSettingsSidebar = false
            activePDFSubBar = .none
            isCustomizingToolbar = false
            #if os(iOS)
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            #endif
            withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                model.togglePencilSqueezePalette(
                    at: value.hoverPose?.location,
                    fallbackSize: CGSize(width: windowWidth, height: windowHeight)
                )
            }
        }
    }

    private func handlePencilDoubleTap(_ value: PencilDoubleTapGestureValue) {
        guard !model.showWelcome && !model.showAbout && !model.showHelp && !model.showSettingsSheet && !model.showCanvasWalkthrough else { return }
        switch preferredPencilDoubleTapAction {
        case .ignore:
            return
        case .switchPrevious:
            guard !(model.isPDFMode && !model.isPDFAnnotationMode) else { return }
            model.switchToPreviousToolFromPencil()
        case .showContextualPalette, .showColorPalette, .showInkAttributes:
            guard !(model.isPDFMode && !model.isPDFAnnotationMode) else {
                model.dismissPencilSqueezePalette()
                return
            }
            showScenes = false
            activePDFSubBar = .none
            isCustomizingToolbar = false
            withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                model.togglePencilSqueezePalette(
                    at: value.hoverPose?.location,
                    fallbackSize: CGSize(width: windowWidth, height: windowHeight)
                )
            }
        default:
            guard !(model.isPDFMode && !model.isPDFAnnotationMode) else { return }
            model.toggleEraserFromPencil()
        }
    }

    private func exportAction() {
        if model.isMarkdownMode {
            switch exportFormat {
            case .pdf:
                model.markdownPendingExportPDFTrigger &+= 1
                return
            case .wb:
                model.markdownPendingExportWBTrigger &+= 1
                return
            default:
                model.markdownPendingExportPDFTrigger &+= 1
                return
            }
        }
        let (size, offset) = model.canvasBoundingRect()
        let baseName = model.hasOpenDocument ? model.activeDisplayTitle : "Untitled"
        switch exportFormat {
        case .wb:
            exportRequestToken &+= 1
            let token = exportRequestToken
            if model.isEditingText { model.commitTextEditing() }
            let snapshot = SaveData(
                strokes: model.strokes,
                placedImages: model.placedImages,
                fills: model.fills,
                scenes: model.scenes,
                shapes: model.shapes,
                textLabels: model.textLabels,
                pdfDocument: model.pdfDocument,
                markdownDocument: model.markdownDocument
            )
            let targetName = baseName.lowercased().hasSuffix(".wb") ? baseName : baseName + ".wb"
            Task { @MainActor in
                let encoded = await Task.detached(priority: .userInitiated) { () -> Data? in
                    var portable = snapshot
                    if var pdf = portable.pdfDocument {
                        if pdf.pdfData.isEmpty, (pdf.linkedBookmarkData != nil || pdf.linkedFilePath != nil) {
                            if let resolved = BoardStore.readLinkedPDFData(bookmarkData: pdf.linkedBookmarkData, filePath: pdf.linkedFilePath) {
                                pdf.pdfData = resolved
                            }
                        }
                        pdf.linkedFilePath = nil
                        pdf.linkedBookmarkData = nil
                        portable.pdfDocument = pdf
                    }
                    return try? WBBinaryCodec.encode(portable)
                }.value
                guard exportRequestToken == token else { return }
                guard let encoded else {
                    model.lastErrorMessage = "Failed to generate export data."
                    return
                }
                exportData = encoded
                exportType = ExportDocument.wbType
                exportName = targetName
                showingExporter = true
            }
            return
        case .png:
            exportData = model.pngData(size: size, offset: offset, scale: 4)
            exportType = .png
            exportName = baseName + ".png"
        case .jpeg:
            exportData = model.jpegData(size: size, offset: offset, scale: 4)
            exportType = .jpeg
            exportName = baseName + ".jpg"
        case .pdf:
            if let pdf = model.pdfDocument {
                exportRequestToken &+= 1
                let token = exportRequestToken
                let basePDF = StrokeRenderer.annotatedPDFData(
                    pdfDocument: pdf,
                    strokes: model.strokes,
                    placedImages: model.placedImages,
                    fills: model.fills,
                    shapes: model.shapes,
                    textLabels: model.textLabels,
                    penPresets: model.penSettings.lightPresets,
                    sharpiePresets: model.sharpieSettings.lightPresets,
                    highlighterPresets: model.highlighterSettings.lightPresets,
                    fillPresets: model.fillSettings.lightPresets,
                    shapePresets: model.shapeSettings.lightPresets,
                    textPresets: model.textSettings.lightPresets
                )
                guard let basePDF else {
                    model.lastErrorMessage = "Failed to generate export data."
                    return
                }
                let formFields = pdf.formFields
                let metadata = pdf.metadata
                let redactions = pdf.redactions
                Task { @MainActor in
                    let data = await PDFExportFilterEngine.exportProcessedPDFAsync(
                        basePDFData: basePDF,
                        formFields: formFields,
                        metadata: metadata,
                        filter: .none,
                        redactions: redactions,
                        bakeRedactions: true,
                        security: PDFSecurityOptions()
                    )
                    guard exportRequestToken == token else { return }
                    guard let data else {
                        model.lastErrorMessage = "Failed to generate export data."
                        return
                    }
                    exportData = data
                    exportType = .pdf
                    exportName = baseName + ".pdf"
                    showingExporter = true
                }
                return
            }
            exportData = model.pdfData(size: size, offset: offset)
            exportType = .pdf
            exportName = baseName + ".pdf"
        case .scenesPDF:
            exportData = model.scenesPDFData()
            exportType = .pdf
            exportName = baseName + "-Scenes.pdf"
        case .singleScenePDF:
            let target = exportSceneTarget ?? model.activeScene
            if let target {
                exportData = model.scenePDFData(for: target)
                exportType = .pdf
                let safeScene = target.name.replacingOccurrences(of: "/", with: "-")
                exportName = "\(baseName)-\(safeScene).pdf"
            } else {
                exportData = nil
            }
        }
        guard exportData != nil else {
            model.lastErrorMessage = "Failed to generate export data."
            return
        }
        showingExporter = true
    }

}

private struct PDFFeatureSheetsModifier: ViewModifier {
    @Bindable var model: DrawingModel
    @Binding var exportData: Data?
    @Binding var exportType: UTType
    @Binding var exportName: String
    @Binding var showingExporter: Bool
    @State private var isExportingAdvancedPDF = false
    @State private var advancedExportToken: UInt64 = 0

    private var activeDocumentTitle: String {
        model.hasOpenDocument ? model.activeDisplayTitle : "Document"
    }

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: $model.showPDFSignatureDrawer) {
                PDFSignatureDrawerView(
                    onInsertSignature: { sig in
                        model.showPDFSignatureDrawer = false
                        model.insertSavedSignature(sig)
                    },
                    onDismiss: { model.showPDFSignatureDrawer = false }
                )
                .preferredColorScheme(model.appSettings.preferredColorScheme)
            }
            .sheet(isPresented: $model.showPDFContactSheet) {
                if let pdf = model.pdfDocument {
                    PDFContactSheetView(
                        pdfDocument: pdf,
                        pdfCache: model.pdfCache,
                        currentPageIndex: model.currentPDFPageIndex,
                        appearance: pdf.appearance,
                        annotationCountForPage: { pIdx in
                            pdf.textMarkups.filter { $0.pageIndex == pIdx }.count
                                + pdf.stickyNotes.filter { $0.pageIndex == pIdx }.count
                                + pdf.redactions.filter { $0.pageIndex == pIdx }.count
                        },
                        onSelectPage: { pIdx in
                            model.showPDFContactSheet = false
                            model.goToPDFPage(pIdx, recordHistory: true)
                        },
                        onToggleBookmark: { pIdx in
                            if let existing = pdf.bookmarks.first(where: { $0.pageIndex == pIdx }) {
                                model.deletePDFBookmark(id: existing.id)
                            } else {
                                model.addPDFBookmark(pageIndex: pIdx)
                            }
                        },
                        onOrganizePages: { _ in
                            model.showPDFContactSheet = false
                            model.showPDFPageOrganizer = true
                        },
                        onDismiss: { model.showPDFContactSheet = false }
                    )
                    .preferredColorScheme(model.appSettings.preferredColorScheme)
                }
            }
            .sheet(isPresented: $model.showPDFPageOrganizer) {
                if let pdf = model.pdfDocument {
                    PDFPageOrganizerView(
                        pdfDocument: pdf,
                        pdfCache: model.pdfCache,
                        currentPageIndex: model.currentPDFPageIndex,
                        renderRevision: model.pdfRenderRevision,
                        onRotate: { indices, cw in model.rotatePDFPages(indices, clockwise: cw) },
                        onDelete: { indices in model.deletePDFPages(indices) },
                        onReorder: { order in model.reorderPDFPages(order) },
                        onInsertBlank: { idx in model.insertBlankPDFPage(at: idx) },
                        onMergePDF: { otherData, idx in model.mergePDFPages(otherPDFData: otherData, insertAt: idx) },
                        onExtractPages: { indices in
                            if let extracted = PDFPageEditor.extractPages(indices, from: pdf.pdfData) {
                                exportData = extracted
                                exportType = .pdf
                                exportName = "\(activeDocumentTitle)-Extracted.pdf"
                                model.showPDFPageOrganizer = false
                                showingExporter = true
                            }
                        },
                        onCropPages: { indices, rect in model.cropPDFPages(indices, cropRect: rect) },
                        onSelectPage: { idx in
                            model.showPDFPageOrganizer = false
                            model.goToPDFPage(idx, recordHistory: true)
                        },
                        onClose: { model.showPDFPageOrganizer = false }
                    )
                    .preferredColorScheme(model.appSettings.preferredColorScheme)
                }
            }
            .sheet(isPresented: $model.showPDFInspector) {
                if let pdf = model.pdfDocument {
                    let counts = PDFInspectorAnnotationCounts(
                        strokes: model.strokes.count,
                        markups: pdf.textMarkups.count,
                        stickyNotes: pdf.stickyNotes.count,
                        bookmarks: pdf.bookmarks.count,
                        redactions: pdf.redactions.count,
                        formFields: pdf.formFields.count
                    )
                    PDFInspectorSheetHost(
                        documentName: activeDocumentTitle,
                        pdfData: pdf.pdfData,
                        pageCount: pdf.pageCount,
                        overrideMetadata: pdf.metadata,
                        counts: counts,
                        initialTab: model.pdfInspectorInitialTab,
                        signatureReport: model.pdfSignatureReport,
                        onSaveMetadata: { meta in model.updatePDFMetadata(meta) },
                        onOpenProtectExport: {
                            model.showPDFInspector = false
                            model.showPDFExportOptions = true
                        },
                        onReverifySignatures: { model.reverifyPDFSignatures() },
                        onTrustCertificate: { der, label in
                            model.trustPDFSignatureCertificate(der, label: label)
                        },
                        onRemoveTrustedRoot: { fp in
                            model.removeTrustedPDFRoot(fingerprint: fp)
                        },
                        onToggleBuiltInCCA: { _ in
                            model.reverifyPDFSignatures()
                        },
                        onJumpToPage: { pageIdx in
                            model.showPDFInspector = false
                            model.goToPDFPage(pageIdx, recordHistory: true)
                        },
                        onOpenDigitalSign: {
                            model.showPDFInspector = false
                            model.showPDFDigitalSignSheet = true
                        },
                        onDismiss: { model.showPDFInspector = false }
                    )
                    .preferredColorScheme(model.appSettings.preferredColorScheme)
                }
            }
            .sheet(isPresented: $model.showPDFDigitalSignSheet) {
                if let pdf = model.pdfDocument {
                    let docName = activeDocumentTitle
                    PDFDigitalSignSheetView(
                        documentName: docName,
                        pageCount: pdf.pageCount,
                        currentPageIndex: model.currentPDFPageIndex,
                        unsignedFields: model.pdfSignatureReport.unsignedFields,
                        hasUnsavedCanvasAnnotations: model.hasUnsavedPDFAnnotationsForSigning(),
                        hasExistingDigitalSignatures: model.pdfSignatureReport.hasSignatures,
                        onPerformSign: { request, flattenFirst, exportToFile in
                            let signedData = try await model.digitallySignCurrentPDF(
                                request: request,
                                flattenAnnotationsFirst: flattenFirst
                            )
                            model.applySignedPDFData(signedData, flattenedAnnotations: flattenFirst)
                            model.showPDFDigitalSignSheet = false
                            if exportToFile {
                                exportData = signedData
                                exportType = .pdf
                                exportName = docName + "-Signed.pdf"
                                showingExporter = true
                            }
                        },
                        onDismiss: { model.showPDFDigitalSignSheet = false }
                    )
                    .preferredColorScheme(model.appSettings.preferredColorScheme)
                }
            }
            .sheet(isPresented: $model.showPDFExportOptions) {
                if let pdf = model.pdfDocument {
                    let docName = activeDocumentTitle
                    PDFExportOptionsSheet(
                        documentTitle: docName,
                        pageCount: pdf.pageCount,
                        baseByteCount: pdf.pdfData.count,
                        redactionCount: pdf.redactions.count,
                        redactedPageCount: Set(pdf.redactions.map(\.pageIndex)).count,
                        isBusy: isExportingAdvancedPDF,
                        onExport: { filter, bakeRedactions, security in
                            guard !isExportingAdvancedPDF else { return }
                            isExportingAdvancedPDF = true
                            advancedExportToken &+= 1
                            let token = advancedExportToken
                            let basePDF = StrokeRenderer.annotatedPDFData(
                                pdfDocument: pdf,
                                strokes: model.strokes,
                                placedImages: model.placedImages,
                                fills: model.fills,
                                shapes: model.shapes,
                                textLabels: model.textLabels,
                                penPresets: model.penSettings.lightPresets,
                                sharpiePresets: model.sharpieSettings.lightPresets,
                                highlighterPresets: model.highlighterSettings.lightPresets,
                                fillPresets: model.fillSettings.lightPresets,
                                shapePresets: model.shapeSettings.lightPresets,
                                textPresets: model.textSettings.lightPresets
                            )
                            guard let basePDF else {
                                isExportingAdvancedPDF = false
                                model.lastErrorMessage = "Failed to generate export data."
                                return
                            }
                            let formFields = pdf.formFields
                            let metadata = pdf.metadata
                            let redactions = pdf.redactions
                            Task { @MainActor in
                                let data = await PDFExportFilterEngine.exportProcessedPDFAsync(
                                    basePDFData: basePDF,
                                    formFields: formFields,
                                    metadata: metadata,
                                    filter: filter,
                                    redactions: redactions,
                                    bakeRedactions: bakeRedactions,
                                    security: security
                                )
                                guard advancedExportToken == token else { return }
                                isExportingAdvancedPDF = false
                                if let data {
                                    exportData = data
                                    exportType = .pdf
                                    exportName = docName + ".pdf"
                                    model.showPDFExportOptions = false
                                    showingExporter = true
                                } else {
                                    model.lastErrorMessage = "Failed to generate export data."
                                }
                            }
                        },
                        onPrint: {
                            model.showPDFExportOptions = false
                            model.printCurrentPDF()
                        },
                        onClose: {
                            advancedExportToken &+= 1
                            isExportingAdvancedPDF = false
                            model.showPDFExportOptions = false
                        }
                    )
                    .preferredColorScheme(model.appSettings.preferredColorScheme)
                }
            }
            .sheet(isPresented: Binding(
                get: { model.pendingLockedPDFData != nil },
                set: { if !$0 { model.cancelPendingPDFUnlock() } }
            )) {
                PDFPasswordUnlockSheet(
                    documentName: model.pendingLockedPDFName ?? "Protected PDF",
                    errorMessage: model.pdfUnlockError,
                    onUnlock: { pw in model.unlockPendingPDF(with: pw) },
                    onCancel: { model.cancelPendingPDFUnlock() }
                )
                .preferredColorScheme(model.appSettings.preferredColorScheme)
            }
    }
}

/// Caches `PDFDocumentInfo` across SwiftUI re-renders of the Inspector sheet and parses PDF metadata
/// asynchronously off `@MainActor`, avoiding repeated synchronous `PDFDocument(data:)` parses on UI updates.
private struct PDFInspectorSheetHost: View {
    let documentName: String
    let pdfData: Data
    let pageCount: Int
    let overrideMetadata: PDFDocumentMetadata?
    let counts: PDFInspectorAnnotationCounts
    let initialTab: PDFInspectorSheetView.Tab
    let signatureReport: PDFSignatureVerificationReport
    let onSaveMetadata: (PDFDocumentMetadata) -> Void
    let onOpenProtectExport: () -> Void
    let onReverifySignatures: () -> Void
    let onTrustCertificate: (Data, String) -> Void
    let onRemoveTrustedRoot: (String) -> Void
    let onToggleBuiltInCCA: (Bool) -> Void
    let onJumpToPage: (Int) -> Void
    let onOpenDigitalSign: () -> Void
    let onDismiss: () -> Void

    @State private var info: PDFDocumentInfo

    init(
        documentName: String,
        pdfData: Data,
        pageCount: Int,
        overrideMetadata: PDFDocumentMetadata?,
        counts: PDFInspectorAnnotationCounts,
        initialTab: PDFInspectorSheetView.Tab,
        signatureReport: PDFSignatureVerificationReport,
        onSaveMetadata: @escaping (PDFDocumentMetadata) -> Void,
        onOpenProtectExport: @escaping () -> Void,
        onReverifySignatures: @escaping () -> Void,
        onTrustCertificate: @escaping (Data, String) -> Void,
        onRemoveTrustedRoot: @escaping (String) -> Void,
        onToggleBuiltInCCA: @escaping (Bool) -> Void,
        onJumpToPage: @escaping (Int) -> Void,
        onOpenDigitalSign: @escaping () -> Void,
        onDismiss: @escaping () -> Void
    ) {
        self.documentName = documentName
        self.pdfData = pdfData
        self.pageCount = pageCount
        self.overrideMetadata = overrideMetadata
        self.counts = counts
        self.initialTab = initialTab
        self.signatureReport = signatureReport
        self.onSaveMetadata = onSaveMetadata
        self.onOpenProtectExport = onOpenProtectExport
        self.onReverifySignatures = onReverifySignatures
        self.onTrustCertificate = onTrustCertificate
        self.onRemoveTrustedRoot = onRemoveTrustedRoot
        self.onToggleBuiltInCCA = onToggleBuiltInCCA
        self.onJumpToPage = onJumpToPage
        self.onOpenDigitalSign = onOpenDigitalSign
        self.onDismiss = onDismiss
        _info = State(initialValue: PDFDocumentInfo(
            metadata: overrideMetadata ?? PDFDocumentMetadata(),
            pageCount: pageCount,
            fileSizeBytes: pdfData.count
        ))
    }

    private struct InspectionKey: Equatable {
        let fingerprint: PDFDataFingerprint
        let overrideMetadata: PDFDocumentMetadata?
    }

    var body: some View {
        let key = InspectionKey(fingerprint: PDFDataFingerprint(pdfData), overrideMetadata: overrideMetadata)
        PDFInspectorSheetView(
            documentName: documentName,
            info: info,
            counts: counts,
            initialTab: initialTab,
            signatureReport: signatureReport,
            onSaveMetadata: onSaveMetadata,
            onOpenProtectExport: onOpenProtectExport,
            onReverifySignatures: onReverifySignatures,
            onTrustCertificate: onTrustCertificate,
            onRemoveTrustedRoot: onRemoveTrustedRoot,
            onToggleBuiltInCCA: onToggleBuiltInCCA,
            onJumpToPage: onJumpToPage,
            onOpenDigitalSign: onOpenDigitalSign,
            onDismiss: onDismiss
        )
        .task(id: key) {
            let dataSnapshot = pdfData
            let metaSnapshot = overrideMetadata
            let computed = await Task.detached(priority: .userInitiated) {
                PDFFormAndSecurityEngine.inspectDocument(pdfData: dataSnapshot, overrideMetadata: metaSnapshot)
            }.value
            if !Task.isCancelled {
                info = computed
            }
        }
    }
}

private struct PencilCapsuleHoverModifier: ViewModifier {
    func body(content: Content) -> some View {
        #if os(iOS)
        content
            .contentShape(.hoverEffect, Capsule())
            .hoverEffect(.highlight)
        #else
        content
        #endif
    }
}

private struct PencilCircleHoverModifier: ViewModifier {
    func body(content: Content) -> some View {
        #if os(iOS)
        content
            .contentShape(.hoverEffect, Circle())
            .hoverEffect(.highlight)
        #else
        content
        #endif
    }
}

private struct PencilRoundedHoverModifier: ViewModifier {
    let cornerRadius: CGFloat

    func body(content: Content) -> some View {
        #if os(iOS)
        content
            .contentShape(.hoverEffect, RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .hoverEffect(.highlight)
        #else
        content
        #endif
    }
}

extension View {
    /// Applies native iPadOS Apple Pencil / pointer hover highlight matched to a capsule/circular control.
    func pencilHoverEffect() -> some View {
        modifier(PencilCapsuleHoverModifier())
    }

    /// Applies native iPadOS hover highlight matched cleanly to a `Circle`.
    func pencilHoverEffectCircle() -> some View {
        modifier(PencilCircleHoverModifier())
    }

    /// Applies native iPadOS hover highlight matched cleanly to a continuous `RoundedRectangle`.
    func pencilHoverEffect(cornerRadius: CGFloat) -> some View {
        modifier(PencilRoundedHoverModifier(cornerRadius: cornerRadius))
    }

    func defaultPointerOnContainer() -> some View {
        #if os(macOS)
        self.pointerStyle(.default)
        #else
        self
        #endif
    }

    func fastTooltip(_ label: String, shortcut: String? = nil, edge: Edge = .top) -> some View {
        modifier(FastTooltipModifier(label: label, shortcut: shortcut, edge: edge))
    }
}

private struct ContentViewFileIOAndSheetsModifier: ViewModifier {
    @Bindable var model: DrawingModel
    #if os(macOS)
    @Environment(UpdateManager.self) var updater
    #endif
    @Binding var showingExporter: Bool
    @Binding var exportData: Data?
    @Binding var exportType: UTType
    @Binding var exportName: String
    @Binding var showImporter: Bool
    @Binding var showImageImporter: Bool
    #if os(iOS)
    @Binding var showPhotosPicker: Bool
    @Binding var selectedPhotoItems: [PhotosPickerItem]
    @Binding var dictionarySheetTerm: DictionaryLookupSheetTerm?
    #endif

    func body(content: Content) -> some View {
        let withFileIO = content
            .fileExporter(isPresented: $showingExporter, document: ExportDocument(data: exportData ?? Data()), contentType: exportType, defaultFilename: exportName) { result in
                if case .failure(let error) = result {
                    model.lastErrorMessage = "Export failed: \(error.localizedDescription)"
                }
            }
            .fileImporter(
                isPresented: $showImporter,
                allowedContentTypes: {
                    var types: [UTType] = [ExportDocument.wbType, ExportDocument.markdownType, .pdf, .json, .plainText, .data, .item]
                    if let md = UTType(filenameExtension: "md") { types.append(md) }
                    if let markdown = UTType(filenameExtension: "markdown") { types.append(markdown) }
                    return types
                }()
            ) { result in
                switch result {
                case .success(let url):
                    model.openExternalFile(url: url)
                case .failure(let error):
                    model.lastErrorMessage = "Import failed: \(error.localizedDescription)"
                }
            }
            .fileImporter(isPresented: $showImageImporter, allowedContentTypes: [.image], allowsMultipleSelection: true) { result in
                switch result {
                case .success(let urls):
                    for (idx, url) in urls.enumerated() {
                        let shouldStop = url.startAccessingSecurityScopedResource()
                        defer { if shouldStop { url.stopAccessingSecurityScopedResource() } }
                        model.addImage(url: url, staggerIndex: idx)
                    }
                case .failure(let error):
                    model.lastErrorMessage = "Image import failed: \(error.localizedDescription)"
                }
            }

        #if os(iOS)
        let withPlatformPickers = withFileIO
            .photosPicker(isPresented: $showPhotosPicker, selection: $selectedPhotoItems, maxSelectionCount: 10, matching: .images)
            .onChange(of: selectedPhotoItems) { _, items in
                guard !items.isEmpty else { return }
                let toLoad = items
                selectedPhotoItems = []
                Task { @MainActor in
                    for (idx, item) in toLoad.enumerated() {
                        if let data = try? await item.loadTransferable(type: Data.self) {
                            model.addImage(data: data, staggerIndex: idx)
                        }
                    }
                }
            }
            .sheet(item: $dictionarySheetTerm) { item in
                SystemDictionaryReferenceSheet(term: item.term)
                    .ignoresSafeArea()
            }
        #else
        let withPlatformPickers = withFileIO
        #endif

        let withCommonSheets = withPlatformPickers
            .sheet(isPresented: $model.showHelp) {
                HelpView(onStartWalkthrough: {
                    model.startWalkthroughFromHelp()
                })
                .preferredColorScheme(model.appSettings.preferredColorScheme)
            }
            .sheet(isPresented: $model.showAbout) {
                AboutView()
                    .preferredColorScheme(model.appSettings.preferredColorScheme)
            }
            .sheet(isPresented: $model.showSettingsSheet) {
                SettingsView()
                    .preferredColorScheme(model.appSettings.preferredColorScheme)
            }
            .modifier(
                PDFFeatureSheetsModifier(
                    model: model,
                    exportData: $exportData,
                    exportType: $exportType,
                    exportName: $exportName,
                    showingExporter: $showingExporter
                )
            )

        #if os(macOS)
        return withCommonSheets
            .sheet(isPresented: Binding(
                get: { updater.showUpdateSheet },
                set: { updater.showUpdateSheet = $0 }
            )) {
                UpdateSheetView(
                    updater: updater,
                    onBeforeQuit: { model.flushAutoSave(drainBackgroundQueue: true) }
                )
                .preferredColorScheme(model.appSettings.preferredColorScheme)
            }
        #else
        return withCommonSheets
        #endif
    }
}

private struct ContentViewAlertsModifier: ViewModifier {
    @Bindable var model: DrawingModel
    @Binding var showRenameTissue: Bool
    @Binding var renameTissueText: String
    @Binding var showImageCaptionPrompt: Bool
    @Binding var imageCaptionText: String
    @Binding var showShapeLabelPrompt: Bool
    @Binding var shapeLabelText: String
    @Binding var shapeLabelTargetId: UUID?
    let activeShapeLabelForPrompt: String

    func body(content: Content) -> some View {
        content
            .animation(.easeOut(duration: 0.15), value: model.showDeleteMenu)
            .confirmationDialog("Clear Canvas?", isPresented: $model.showClearConfirmation, titleVisibility: .visible) {
                Button("Clear", role: .destructive) { model.clear() }
                Button("Cancel", role: .cancel) { }
            } message: {
                Text("This will permanently delete all strokes and images.")
            }
            .alert("Rename Board", isPresented: $showRenameTissue) {
                TextField("Board name", text: $renameTissueText)
                Button("Rename") {
                    let trimmed = renameTissueText.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty, let id = model.currentBoardId {
                        model.renameBoard(id: id, to: trimmed)
                    }
                }
                Button("Cancel", role: .cancel) { }
            }
            .alert("Image Caption", isPresented: $showImageCaptionPrompt) {
                TextField("Caption (leave empty to remove)", text: $imageCaptionText)
                Button("Save") {
                    model.setSelectedImagesCaption(imageCaptionText)
                }
                if !model.selectedImageCaption.isEmpty {
                    Button("Clear", role: .destructive) {
                        model.setSelectedImagesCaption("")
                    }
                }
                Button("Cancel", role: .cancel) { }
            } message: {
                Text("Displayed in tiny monospace text below the image")
            }
            .alert("Shape Label", isPresented: $showShapeLabelPrompt) {
                TextField("Label (leave empty to remove)", text: $shapeLabelText)
                Button("Save") {
                    if let id = shapeLabelTargetId {
                        model.setShapeLabel(shapeLabelText, for: id)
                    } else {
                        model.setSelectedShapeLabel(shapeLabelText)
                    }
                    shapeLabelTargetId = nil
                    model.editingShapeLabelId = nil
                }
                if !activeShapeLabelForPrompt.isEmpty {
                    Button("Clear", role: .destructive) {
                        if let id = shapeLabelTargetId {
                            model.setShapeLabel("", for: id)
                        } else {
                            model.setSelectedShapeLabel("")
                        }
                        shapeLabelTargetId = nil
                        model.editingShapeLabelId = nil
                    }
                }
                Button("Cancel", role: .cancel) {
                    shapeLabelTargetId = nil
                    model.editingShapeLabelId = nil
                }
            } message: {
                Text("Centered inside shapes or along connector paths")
            }
            .alert("Error", isPresented: Binding(
                get: { model.lastErrorMessage != nil },
                set: { if !$0 { model.lastErrorMessage = nil } }
            )) {
                Button("OK", role: .cancel) { model.lastErrorMessage = nil }
            } message: {
                Text(model.lastErrorMessage ?? "")
            }
    }
}

private struct ContentViewObserversModifier: ViewModifier {
    var model: DrawingModel
    let isTabbedMode: Bool
    let isPDFPageNumberFocused: Bool
    let isEditingPDFPageNumber: Bool
    @Binding var tabbedLastBoardId: String
    @Binding var showImporter: Bool
    @Binding var showImageImporter: Bool
    @Binding var settingsTool: Tool?
    @Binding var activePDFSubBar: ContentView.ActivePDFSubBar
    @Binding var boardLoadRequestToken: UInt64
    @Binding var shapeLabelTargetId: UUID?
    @Binding var shapeLabelText: String
    @Binding var showShapeLabelPrompt: Bool
    @Binding var exportFormat: ContentView.ExportFormat
    let exportAction: () -> Void
    let ensureTabbedModeSelection: () -> Void
    let beginEditingPDFPageNumber: () -> Void
    let cancelPDFPageNumberInput: () -> Void
    let exitPDFAnnotationMode: () -> Void

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var systemColorScheme

    func body(content: Content) -> some View {
        let boardObservers = content
            .onAppear {
                model.updateSystemDarkMode(AppSettings.detectSystemIsDark())
                model.isTabbedModeActive = isTabbedMode
                if isTabbedMode {
                    ensureTabbedModeSelection()
                }
            }
            .onChange(of: systemColorScheme) { _, newScheme in
                if model.appSettings.themeMode == .system {
                    model.updateSystemDarkMode(newScheme == .dark)
                }
            }
            .onChange(of: isTabbedMode) { _, active in
                model.isTabbedModeActive = active
                if active {
                    model.setTabbedSidebarVisible(true)
                    ensureTabbedModeSelection()
                } else if !model.isDedicatedWindow && !model.isExternalFileSession {
                    boardLoadRequestToken &+= 1
                    model.flushAutoSave()
                    model.selectedTabbedTrashId = nil
                    model.isSidebarTextInputFocused = false
                    model.showWelcome = true
                }
            }
            .onChange(of: model.currentBoardId) { _, newId in
                if let newId, !newId.isEmpty {
                    tabbedLastBoardId = newId
                }
                activePDFSubBar = .none
                cancelPDFPageNumberInput()
            }
            .onChange(of: model.boards) { _, updatedBoards in
                if isTabbedMode,
                   let cur = model.currentBoardId,
                   !updatedBoards.contains(where: { $0.id == cur }) {
                    model.currentBoardId = nil
                    model.showWelcome = true
                }
            }
            .onChange(of: scenePhase) { _, newPhase in
                if newPhase != .active {
                    model.flushLastLocations()
                    model.flushAutoSave()
                    model.setAppSceneActive(false)
                    if newPhase == .background {
                        model.handleMemoryPressure(level: .background)
                    }
                } else {
                    model.setAppSceneActive(true)
                }
            }
            .onChange(of: model.pendingAction) { _, newValue in
                guard let newValue else { return }
                switch newValue {
                case .open:
                    showImporter = true
                case .importImage:
                    showImageImporter = true
                case .export(let format):
                    switch format {
                    case .png: exportFormat = .png
                    case .jpeg: exportFormat = .jpeg
                    case .pdf: exportFormat = .pdf
                    }
                    exportAction()
                }
                model.pendingAction = nil
            }

        return boardObservers
            .onChange(of: model.currentTool) { oldTool, newTool in
                let canonicalTool: Tool = newTool.isSelectionTool ? .pointer : newTool
                if oldTool.isSelectionTool && newTool.isSelectionTool {
                    if settingsTool?.isSelectionTool == true {
                        settingsTool = .pointer
                    }
                    return
                }
                if !model.pinnedToolbarItems.contains(where: { $0.associatedTool == canonicalTool }) {
                    settingsTool = canonicalTool != .text ? canonicalTool : nil
                } else if settingsTool != canonicalTool {
                    settingsTool = (model.appSettings.revealSettingsOnSingleTap && canonicalTool != .text) ? canonicalTool : nil
                }
            }
            .onChange(of: model.pdfPageInputFocusTrigger) { _, _ in
                if model.isPDFMode && !model.showWelcome {
                    beginEditingPDFPageNumber()
                }
            }
            .onChange(of: model.showPDFSearchBar) { _, isOpen in
                if isOpen {
                    activePDFSubBar = .none
                    settingsTool = nil
                    if model.isPDFAnnotationMode {
                        exitPDFAnnotationMode()
                    }
                }
            }
            .onChange(of: model.isPDFAnnotationMode) { _, isAnnotating in
                if isAnnotating {
                    activePDFSubBar = .none
                    if model.showPDFSearchBar {
                        model.closePDFSearch()
                    }
                } else {
                    settingsTool = nil
                    model.activePDFOverlayTool = .none
                    model.activePDFRedactionDrag = nil
                    model.dismissPencilSqueezePalette()
                }
            }
            .onChange(of: isPDFPageNumberFocused) { wasFocused, isFocused in
                if wasFocused && !isFocused && isEditingPDFPageNumber {
                    cancelPDFPageNumberInput()
                }
            }
            .onChange(of: model.editingShapeLabelId) { _, newId in
                guard let id = newId,
                      let shape = model.shapes.first(where: { $0.id == id }) else { return }
                shapeLabelTargetId = id
                shapeLabelText = shape.label ?? ""
                showShapeLabelPrompt = true
            }
    }
}

/// Isolates per-button pointer hover state into its own leaf view so hovering toolbar
/// buttons never mutates `@State` on `ContentView` or invalidates `ContentView.body`.
private struct ToolbarHoverTracker<Content: View>: View {
    let enabled: Bool
    @State private var isHovered: Bool = false
    @ViewBuilder let content: (Bool) -> Content

    init(enabled: Bool = true, @ViewBuilder content: @escaping (Bool) -> Content) {
        self.enabled = enabled
        self.content = content
    }

    var body: some View {
        content(isHovered && enabled)
            .onHover { hovering in
                let next = hovering && enabled
                if isHovered != next {
                    isHovered = next
                }
            }
            .onChange(of: enabled) { _, newEnabled in
                if !newEnabled && isHovered {
                    isHovered = false
                }
            }
    }
}

/// Fast hover tooltip showing tool name and optional keyboard shortcut badge (~120ms delay).
/// On macOS, renders inside a click-through floating `NSPanel` anchored directly below the live
/// mouse pointer (`NSEvent.mouseLocation`) so it never covers the hovered icon and is never
/// clipped or obscured by sibling toolbar buttons or sub-toolbars.
private struct FastTooltipModifier: ViewModifier {
    let label: String
    let shortcut: String?
    let edge: Edge

    #if os(macOS)
    @Environment(\.colorScheme) private var colorScheme
    @State private var tooltipID = UUID()
    #endif

    func body(content: Content) -> some View {
        #if os(macOS)
        content
            .onHover { hovering in
                if hovering {
                    FastTooltipWindowController.shared.scheduleShow(
                        token: tooltipID,
                        label: label,
                        shortcut: shortcut,
                        colorScheme: colorScheme
                    )
                } else {
                    FastTooltipWindowController.shared.scheduleHide(token: tooltipID)
                }
            }
            .onChange(of: label) { _, newLabel in
                FastTooltipWindowController.shared.updateIfShowing(
                    token: tooltipID,
                    label: newLabel,
                    shortcut: shortcut,
                    colorScheme: colorScheme
                )
            }
            .onDisappear {
                FastTooltipWindowController.shared.hideImmediately(ifMatching: tooltipID)
            }
        #else
        content
        #endif
    }
}

#if os(macOS)
private struct FastTooltipPillView: View {
    let label: String
    let shortcut: String?

    var body: some View {
        HStack(spacing: 5) {
            Text(label)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundColor(.primary)
            if let shortcut, !shortcut.isEmpty {
                Text(shortcut)
                    .font(.system(size: 10, weight: .semibold).monospaced())
                    .foregroundColor(.secondary)
                    .padding(.horizontal, 4)
                    .padding(.vertical, 1)
                    .background(Color.primary.opacity(0.09), in: RoundedRectangle(cornerRadius: 4))
            }
        }
        .fixedSize()
        .padding(.horizontal, 9)
        .padding(.vertical, 5)
        .liquidGlassSurface(cornerRadius: 9)
        .padding(8)
    }
}

@MainActor
private final class FastTooltipWindowController {
    static let shared = FastTooltipWindowController()

    private var panel: NSPanel?
    private var activeToken: UUID?
    private var isVisible = false
    private var showWork: DispatchWorkItem?
    private var hideWork: DispatchWorkItem?
    private var dismissMonitor: Any?

    private init() {}

    func scheduleShow(token: UUID, label: String, shortcut: String?, colorScheme: ColorScheme) {
        hideWork?.cancel()
        hideWork = nil
        showWork?.cancel()
        showWork = nil
        activeToken = token

        // Gliding directly between adjacent toolbar icons switches instantaneously (0ms).
        if isVisible {
            present(token: token, label: label, shortcut: shortcut, colorScheme: colorScheme)
            return
        }

        let work = DispatchWorkItem { [weak self] in
            guard let self, self.activeToken == token else { return }
            self.present(token: token, label: label, shortcut: shortcut, colorScheme: colorScheme)
        }
        showWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: work)
    }

    func updateIfShowing(token: UUID, label: String, shortcut: String?, colorScheme: ColorScheme) {
        guard isVisible, activeToken == token else { return }
        present(token: token, label: label, shortcut: shortcut, colorScheme: colorScheme)
    }

    func scheduleHide(token: UUID) {
        guard activeToken == token else { return }
        showWork?.cancel()
        showWork = nil
        guard isVisible else {
            activeToken = nil
            return
        }
        hideWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.activeToken == token else { return }
            self.hideImmediately()
        }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.06, execute: work)
    }

    func hideImmediately(ifMatching token: UUID? = nil) {
        if let token, activeToken != token { return }
        showWork?.cancel()
        showWork = nil
        hideWork?.cancel()
        hideWork = nil
        activeToken = nil
        isVisible = false
        panel?.orderOut(nil)
        removeDismissMonitor()
    }

    private func present(token: UUID, label: String, shortcut: String?, colorScheme: ColorScheme) {
        guard activeToken == token else { return }

        let targetPanel = ensurePanel()
        targetPanel.appearance = NSAppearance(named: colorScheme == .dark ? .darkAqua : .aqua)

        let rootView = FastTooltipPillView(label: label, shortcut: shortcut)
            .preferredColorScheme(colorScheme)
        let hosting = NSHostingView(rootView: rootView)
        hosting.translatesAutoresizingMaskIntoConstraints = true
        let fitting = hosting.fittingSize
        let panelW = ceil(max(fitting.width, 32))
        let panelH = ceil(max(fitting.height, 24))
        hosting.frame = NSRect(x: 0, y: 0, width: panelW, height: panelH)
        targetPanel.contentView = hosting

        let mouse = NSEvent.mouseLocation
        let screenFrame = (NSScreen.screens.first(where: { $0.frame.contains(mouse) }) ?? NSScreen.main)?.visibleFrame
            ?? NSRect(x: 0, y: 0, width: 1440, height: 900)

        let shadowPad: CGFloat = 8
        let cursorClearance: CGFloat = 22

        // Place visible pill top 22pt below the mouse pointer hot spot (AppKit Y increases upward).
        var originX = mouse.x - panelW / 2
        var originY = (mouse.y - cursorClearance) + shadowPad - panelH

        // Flip above the pointer only when the cursor is at the very bottom edge of the screen.
        if originY + shadowPad < screenFrame.minY + 6 {
            originY = (mouse.y + 12) - shadowPad
        }
        originX = max(
            screenFrame.minX + 6 - shadowPad,
            min(originX, screenFrame.maxX - panelW - 6 + shadowPad)
        )

        targetPanel.setFrame(
            NSRect(x: originX.rounded(), y: originY.rounded(), width: panelW, height: panelH),
            display: true
        )
        targetPanel.orderFrontRegardless()
        isVisible = true
        installDismissMonitorIfNeeded()
    }

    private func ensurePanel() -> NSPanel {
        if let panel { return panel }
        let p = NSPanel(
            contentRect: .zero,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        p.ignoresMouseEvents = true
        p.hidesOnDeactivate = true
        p.level = NSWindow.Level(rawValue: NSWindow.Level.popUpMenu.rawValue + 2)
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
        panel = p
        return p
    }

    private func installDismissMonitorIfNeeded() {
        guard dismissMonitor == nil else { return }
        dismissMonitor = NSEvent.addLocalMonitorForEvents(
            matching: [.leftMouseDown, .rightMouseDown, .scrollWheel, .keyDown]
        ) { [weak self] event in
            self?.hideImmediately()
            return event
        }
    }

    private func removeDismissMonitor() {
        if let monitor = dismissMonitor {
            NSEvent.removeMonitor(monitor)
            dismissMonitor = nil
        }
    }
}
#endif

// MARK: - Extracted Nominal Subviews (Bounds Generic Type Depth for iPadOS 1 MB Stack)

#if os(iOS)
private struct ContentIOSShortcutsView: View {
    var model: DrawingModel
    @Binding var showSettingsSidebar: Bool
    let isEditingPDFPageNumber: Bool
    let activePDFSubBar: ContentView.ActivePDFSubBar
    let showRenameTissue: Bool
    let showImageCaptionPrompt: Bool
    let showShapeLabelPrompt: Bool
    let cancelPDFPageNumberInput: () -> Void
    let clearActivePDFSubBar: () -> Void
    let openImporter: () -> Void
    let openImageImporter: () -> Void

    var body: some View {
        Group {
            if model.isSidebarTextInputFocused {
                EmptyView()
            } else if model.isMarkdownMode && !model.showWelcome {
                Group {
                    Button("") { model.markdownPendingSaveTrigger &+= 1 }
                        .keyboardShortcut("s", modifiers: .command)
                    Button("") { model.openMarkdownSearch() }
                        .keyboardShortcut("f", modifiers: .command)
                    Button("") {
                        withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                            model.showMarkdownSidebar.toggle()
                        }
                    }
                        .keyboardShortcut("\\", modifiers: .command)
                    Button("") { model.markdownPendingPrintTrigger &+= 1 }
                        .keyboardShortcut("p", modifiers: .command)
                    Button("") { model.closeBoard() }
                        .keyboardShortcut("w", modifiers: .command)
                    Button("") { openImporter() }
                        .keyboardShortcut("o", modifiers: .command)
                }
                .hidden()
            } else {
                VStack(spacing: 0) {
                    navigationShortcutButtons
                    editingShortcutButtons
                    pdfAndToolShortcutButtons
                }
                .hidden()
                .frame(width: 0, height: 0)
            }
        }
    }

    @ViewBuilder
    private var navigationShortcutButtons: some View {
        Group {
            Button("") {
                if !model.isEditingText {
                    model.isToolbarVisible.toggle()
                }
            }
                .keyboardShortcut(.tab, modifiers: [])
            Button("") { model.undo() }
                .keyboardShortcut("z", modifiers: .command)
            Button("") { model.redo() }
                .keyboardShortcut("z", modifiers: [.command, .shift])
            Button("") { model.deleteSelected() }
                .keyboardShortcut(.delete, modifiers: [])
            Button("") {
                if showSettingsSidebar {
                    withAnimation(.spring(response: 0.28, dampingFraction: 0.88)) {
                        showSettingsSidebar = false
                    }
                } else if isEditingPDFPageNumber {
                    cancelPDFPageNumberInput()
                } else if model.showPDFSearchBar {
                    model.closePDFSearch()
                } else if activePDFSubBar != .none {
                    clearActivePDFSubBar()
                } else if model.isEditingText {
                    model.commitTextEditing()
                } else if model.activePDFOverlayTool != .none {
                    model.activePDFOverlayTool = .none
                    model.activePDFRedactionDrag = nil
                } else if model.currentTool.isSelectionTool {
                    model.clearLassoSelection()
                }
            }
            .keyboardShortcut(.escape, modifiers: [])
            Button("") { model.selectTool(.pointer) }
                .keyboardShortcut("v", modifiers: [])
            Button("") { model.selectTool(.highlighter) }
                .keyboardShortcut("m", modifiers: [])
            Button("") { model.selectTool(.shape) }
                .keyboardShortcut("r", modifiers: [])
            Button("") { model.selectTool(.text) }
                .keyboardShortcut("t", modifiers: [])
            Button("") {
                guard !model.isEditingText && !model.showWelcome else { return }
                if model.isPDFMode { model.previousPDFPage() } else { model.goToPreviousScene() }
            }
                .keyboardShortcut(.leftArrow, modifiers: [])
            Button("") {
                guard !model.isEditingText && !model.showWelcome else { return }
                if model.isPDFMode { model.nextPDFPage() } else { model.goToNextScene() }
            }
                .keyboardShortcut(.rightArrow, modifiers: [])
            Button("") {
                guard !model.isEditingText && !model.showWelcome else { return }
                if model.isPDFMode { model.previousPDFPage() } else { model.goToPreviousScene() }
            }
                .keyboardShortcut(.upArrow, modifiers: [])
            Button("") {
                guard !model.isEditingText && !model.showWelcome else { return }
                if model.isPDFMode { model.nextPDFPage() } else { model.goToNextScene() }
            }
                .keyboardShortcut(.downArrow, modifiers: [])
        }
    }

    @ViewBuilder
    private var editingShortcutButtons: some View {
        Group {
            Button("") {
                if let sel = model.activePDFTextSelection, !sel.text.isEmpty {
                    UIPasteboard.general.string = sel.text
                    return
                }
                model.copySelected()
            }
                .keyboardShortcut("c", modifiers: .command)
            Button("") {
                if !model.isEditingText && !model.isMarkdownMode && model.hasSelectedItems {
                    model.cutSelected()
                }
            }
                .keyboardShortcut("x", modifiers: .command)
            Button("") { model.paste() }
                .keyboardShortcut("v", modifiers: .command)
            Button("") {
                if model.isMarkdownMode && !model.showWelcome {
                    model.markdownPendingSaveTrigger &+= 1
                } else {
                    model.save()
                }
            }
                .keyboardShortcut("s", modifiers: .command)
            Button("") { openImporter() }
                .keyboardShortcut("o", modifiers: .command)
            Button("") { model.closeBoard() }
                .keyboardShortcut("w", modifiers: .command)
            Button("") {
                if !model.showWelcome && !model.isMarkdownMode && !model.isEditingText && !showRenameTissue && !showImageCaptionPrompt && !showShapeLabelPrompt && !model.showHelp && !model.showAbout && !model.showSettingsSheet {
                    model.closeBoard()
                }
            }
            .keyboardShortcut("h", modifiers: [])
            Button("") {
                if !model.showWelcome && !model.isMarkdownMode && !model.isEditingText && !model.isPDFMode && !showRenameTissue && !showImageCaptionPrompt && !showShapeLabelPrompt && !model.showHelp && !model.showAbout && !model.showSettingsSheet {
                    model.cycleCanvasBackground()
                }
            }
            .keyboardShortcut("b", modifiers: [])
            Button("") {
                if model.isPDFMode && !model.showWelcome {
                    model.openPDFInspector(tab: .general)
                } else {
                    openImageImporter()
                }
            }
                .keyboardShortcut("i", modifiers: .command)
            Button("") {
                if model.isPDFMode && !model.showWelcome {
                    model.showPDFDigitalSignSheet = true
                }
            }
                .keyboardShortcut("k", modifiers: [.command, .shift])
            Button("") {
                if !model.isPDFMode {
                    model.addScene()
                }
            }
                .keyboardShortcut("x", modifiers: .shift)
            Button("") {
                if model.isPDFMode {
                    model.previousPDFPage()
                } else {
                    model.goToPreviousScene()
                }
            }
                .keyboardShortcut(",", modifiers: [])
            Button("") {
                if model.isPDFMode {
                    model.nextPDFPage()
                } else {
                    model.goToNextScene()
                }
            }
                .keyboardShortcut(".", modifiers: [])
        }
    }

    @ViewBuilder
    private var pdfAndToolShortcutButtons: some View {
        Group {
            Button("") {
                if model.isPDFMode && !model.showWelcome {
                    withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                        model.showPDFSidebar.toggle()
                    }
                } else if model.isMarkdownMode && !model.showWelcome {
                    withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                        model.showMarkdownSidebar.toggle()
                    }
                }
            }
                .keyboardShortcut("\\", modifiers: .command)
            Button("") {
                if model.isPDFMode && !model.showWelcome {
                    model.openPDFSearch()
                } else if model.isMarkdownMode && !model.showWelcome {
                    model.openMarkdownSearch()
                }
            }
                .keyboardShortcut("f", modifiers: .command)
            Button("") {
                if model.isPDFMode && !model.showWelcome { model.toggleBookmarkCurrentPDFPage() }
            }
                .keyboardShortcut("d", modifiers: .command)
            Button("") {
                if model.isPDFMode && !model.showWelcome { model.rotatePDFPages([model.currentPDFPageIndex], clockwise: true) }
            }
                .keyboardShortcut("r", modifiers: .command)
            Button("") {
                if model.isPDFMode && !model.showWelcome {
                    model.printCurrentPDF()
                } else if model.isMarkdownMode && !model.showWelcome {
                    model.markdownPendingPrintTrigger &+= 1
                }
            }
                .keyboardShortcut("p", modifiers: .command)
            Button("") {
                if model.isPDFMode && !model.showWelcome {
                    model.focusPDFPageInput()
                }
            }
                .keyboardShortcut("g", modifiers: .command)
            Button("") {
                if model.hasSelectedItems && !model.showWelcome && !model.isEditingText {
                    model.sendSelectedToBack()
                } else if model.isPDFMode && !model.showWelcome {
                    model.goBackPDFHistory()
                }
            }
                .keyboardShortcut("[", modifiers: .command)
            Button("") {
                if model.hasSelectedItems && !model.showWelcome && !model.isEditingText {
                    model.bringSelectedToFront()
                } else if model.isPDFMode && !model.showWelcome {
                    model.goForwardPDFHistory()
                }
            }
                .keyboardShortcut("]", modifiers: .command)
            Button("") {
                if model.hasSelectedItems && !model.showWelcome && !model.isEditingText {
                    model.sendSelectedBackward()
                }
            }
                .keyboardShortcut("[", modifiers: [.command, .option])
            Button("") {
                if model.hasSelectedItems && !model.showWelcome && !model.isEditingText {
                    model.bringSelectedForward()
                }
            }
                .keyboardShortcut("]", modifiers: [.command, .option])
            Button("") {
                if !model.showWelcome && !model.isMarkdownMode {
                    model.toggleZoomLock()
                }
            }
                .keyboardShortcut("l", modifiers: .command)
            Button("") {
                if model.isPDFMode && !model.showWelcome && model.selectedImageIds.isEmpty {
                    model.zoomInPDF()
                }
            }
                .keyboardShortcut("=", modifiers: .command)
            Button("") {
                if model.isPDFMode && !model.showWelcome && model.selectedImageIds.isEmpty {
                    model.zoomOutPDF()
                }
            }
                .keyboardShortcut("-", modifiers: .command)
            Button("") {
                if model.isPDFMode && !model.showWelcome {
                    model.setPDFZoomMode(.free)
                }
            }
                .keyboardShortcut("0", modifiers: .command)
            Button("") {
                model.selectTool(.eraser)
            }
            .keyboardShortcut("e", modifiers: [])
            Button("") {
                if model.currentTool == .eraser { model.eraserSettings.eraseTarget = .all }
            }
            .keyboardShortcut("0", modifiers: [])
            Button("") {
                if model.currentTool == .eraser { model.eraserSettings.eraseTarget = .pen }
            }
            .keyboardShortcut("1", modifiers: [])
            Button("") {
                if model.currentTool == .eraser { model.eraserSettings.eraseTarget = .sharpie }
            }
            .keyboardShortcut("2", modifiers: [])
            Button("") {
                if model.currentTool == .eraser { model.eraserSettings.eraseTarget = .fill }
            }
            .keyboardShortcut("3", modifiers: [])
            Button("") {
                if model.currentTool == .eraser { model.eraserSettings.eraseTarget = .highlighter }
            }
            .keyboardShortcut("4", modifiers: [])
        }
    }
}
#endif

private struct ContentSelectionActionPillView: View {
    var model: DrawingModel
    let toolbarTooltipEdge: Edge
    @Binding var selectionCustomColor: Color
    var isVertical: Bool = false
    var maxHeight: CGFloat? = nil
    let onEditShapeLabel: (UUID, String) -> Void
    let onEditImageCaption: (String) -> Void
    #if os(macOS)
    @State private var selectionColorPanelOwnerID = UUID()
    #endif

    private var selDivider: some View {
        Divider()
            .frame(width: isVertical ? 18 : nil, height: isVertical ? nil : 18)
    }

    private var selectionRecolorPresets: [Color] {
        if !model.selectedStrokeIds.isEmpty
            && model.selectedFillIds.isEmpty
            && model.selectedShapeIds.isEmpty
            && model.selectedTextIds.isEmpty {
            let selectedStrokes = model.strokes.filter { model.selectedStrokeIds.contains($0.id) }
            if !selectedStrokes.isEmpty && selectedStrokes.allSatisfy(\.isHighlighter) {
                return model.highlighterPresets
            }
            if !selectedStrokes.isEmpty && selectedStrokes.allSatisfy(\.isSharpie) {
                return model.sharpiePresets
            }
        }
        if !model.selectedFillIds.isEmpty && model.selectedStrokeIds.isEmpty && model.selectedShapeIds.isEmpty && model.selectedTextIds.isEmpty {
            return model.fillPresets
        }
        if !model.selectedShapeIds.isEmpty && model.selectedStrokeIds.isEmpty && model.selectedFillIds.isEmpty && model.selectedTextIds.isEmpty {
            return model.shapePresets
        }
        if !model.selectedTextIds.isEmpty && model.selectedStrokeIds.isEmpty && model.selectedFillIds.isEmpty && model.selectedShapeIds.isEmpty {
            return model.textPresets
        }
        return model.penPresets
    }

    var body: some View {
        let outerLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 6))
            : AnyLayout(HStackLayout(spacing: 6))
        let pillContent = outerLayout {
            selectionClipboardCluster
            selectionRecolorCluster
            selectionConnectorCluster
            selectionImageAndTransformCluster
        }
        .padding(.horizontal, isVertical ? 5 : 10)
        .padding(.vertical, isVertical ? 10 : 5)

        return Group {
            if isVertical, let maxHeight {
                ViewThatFits(in: .vertical) {
                    pillContent
                        .fixedSize()
                        .liquidGlassCapsule()
                    ScrollView(.vertical, showsIndicators: false) {
                        pillContent
                    }
                    .frame(maxHeight: max(200, maxHeight))
                    .liquidGlassCapsule()
                }
            } else {
                pillContent
                    .liquidGlassCapsule()
            }
        }
        .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
        .onTapGesture { }
        #if os(macOS)
        .onDisappear {
            MacColorPanelCoordinator.shared.detach(owner: selectionColorPanelOwnerID)
        }
        #endif
    }

    @ViewBuilder
    private var selectionClipboardCluster: some View {
        Button(action: { model.cutSelected() }) {
            Image(systemName: "scissors")
                .font(.system(size: 13))
                .frame(width: 28, height: 28)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .fastTooltip("Cut Selection", shortcut: "⌘X", edge: toolbarTooltipEdge)
        .pointingHand()
        .pencilHoverEffect()

        Button(action: { model.copySelected() }) {
            Image(systemName: "doc.on.doc")
                .font(.system(size: 13))
                .frame(width: 28, height: 28)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .fastTooltip("Copy Selection", shortcut: "⌘C", edge: toolbarTooltipEdge)
        .pointingHand()
        .pencilHoverEffect()

        if model.canPasteFromRadialMenu {
            Button(action: { model.paste() }) {
                Image(systemName: "doc.on.clipboard")
                    .font(.system(size: 13))
                    .frame(width: 28, height: 28)
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .fastTooltip("Paste", shortcut: "⌘V", edge: toolbarTooltipEdge)
            .pointingHand()
            .pencilHoverEffect()
        }

        Button(action: { model.duplicateSelected() }) {
            Image(systemName: "plus.square.on.square")
                .font(.system(size: 13))
                .frame(width: 28, height: 28)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .help("Duplicate Selection")
        .pointingHand()
        .pencilHoverEffect()

        selDivider

        Button(action: { model.bringSelectedToFront() }) {
            Image(systemName: "square.2.layers.3d.top.filled")
                .font(.system(size: 13))
                .frame(width: 28, height: 28)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .fastTooltip("Bring to Front", shortcut: "⌘]", edge: toolbarTooltipEdge)
        .pointingHand()
        .pencilHoverEffect()

        Button(action: { model.sendSelectedToBack() }) {
            Image(systemName: "square.2.layers.3d.bottom.filled")
                .font(.system(size: 13))
                .frame(width: 28, height: 28)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .fastTooltip("Send to Back", shortcut: "⌘[", edge: toolbarTooltipEdge)
        .pointingHand()
        .pencilHoverEffect()
    }

    @ViewBuilder
    private var selectionRecolorCluster: some View {
        if !model.selectedStrokeIds.isEmpty || !model.selectedFillIds.isEmpty || !model.selectedShapeIds.isEmpty || !model.selectedTextIds.isEmpty {
            selDivider
            let swatches = selectionRecolorPresets
            let swatchLayout = isVertical
                ? AnyLayout(VStackLayout(spacing: 3))
                : AnyLayout(HStackLayout(spacing: 3))
            swatchLayout {
                ForEach(Array(swatches.enumerated()), id: \.offset) { idx, color in
                    Button(action: { model.recolorSelected(to: color, presetIndex: idx) }) {
                        Circle()
                            .fill(color)
                            .frame(width: 15, height: 15)
                            .overlay(Circle().stroke(Color.primary.opacity(0.25), lineWidth: 0.75))
                            .frame(width: 20, height: 20)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .help("Recolor Selection")
                    .pointingHand()
                    .pencilHoverEffectCircle()
                }
                #if os(macOS)
                Button {
                    MacColorPanelCoordinator.shared.present(
                        initialColor: selectionCustomColor,
                        supportsOpacity: false,
                        owner: selectionColorPanelOwnerID
                    ) { newColor in
                        selectionCustomColor = newColor
                        model.recolorSelected(to: newColor, presetIndex: -1)
                    }
                } label: {
                    Circle()
                        .fill(selectionCustomColor)
                        .frame(width: 15, height: 15)
                        .overlay(
                            Circle().strokeBorder(
                                AngularGradient(
                                    colors: [.red, .orange, .yellow, .green, .blue, .purple, .red],
                                    center: .center
                                ),
                                lineWidth: 1.5
                            )
                        )
                        .frame(width: 20, height: 20)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .help("Custom Recolor…")
                .pointingHand()
                .pencilHoverEffectCircle()
                #else
                ColorPicker(
                    "",
                    selection: Binding(
                        get: { selectionCustomColor },
                        set: { newColor in
                            selectionCustomColor = newColor
                            model.recolorSelected(to: newColor, presetIndex: -1)
                        }
                    ),
                    supportsOpacity: false
                )
                .labelsHidden()
                .frame(width: 20, height: 20)
                .opacity(0.02)
                .clipped()
                .clipShape(Circle())
                .overlay {
                    Circle()
                        .fill(selectionCustomColor)
                        .frame(width: 15, height: 15)
                        .overlay(
                            Circle().strokeBorder(
                                AngularGradient(
                                    colors: [.red, .orange, .yellow, .green, .blue, .purple, .red],
                                    center: .center
                                ),
                                lineWidth: 1.5
                            )
                        )
                        .allowsHitTesting(false)
                }
                .frame(width: 20, height: 20)
                .contentShape(Circle())
                .help("Custom Recolor…")
                .pointingHand()
                .pencilHoverEffectCircle()
                #endif
            }
        }
    }

    @ViewBuilder
    private var selectionConnectorCluster: some View {
        if model.hasSelectedConnectors {
            selDivider
            let connLayout = isVertical
                ? AnyLayout(VStackLayout(spacing: 3))
                : AnyLayout(HStackLayout(spacing: 3))
            connLayout {
                ForEach(ConnectorStyle.allCases) { style in
                    let isActive = model.activeSelectedConnectorStyle == style
                    Button(action: { model.setSelectedConnectorsStyle(style) }) {
                        Image(systemName: style.systemImage)
                            .font(.system(size: 12, weight: .medium))
                            .frame(width: 26, height: 26)
                            .background(isActive ? Color.accentColor : .clear)
                            .foregroundColor(isActive ? .white : .primary)
                            .clipShape(Capsule())
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .fastTooltip("\(style.title) Connector", edge: toolbarTooltipEdge)
                    .pointingHand()
                    .pencilHoverEffect()
                }
            }

            selDivider
            let capLayout = isVertical
                ? AnyLayout(VStackLayout(spacing: 3))
                : AnyLayout(HStackLayout(spacing: 3))
            capLayout {
                let startCap = model.activeSelectedStartArrowhead ?? .none
                let endCap = model.activeSelectedEndArrowhead ?? .none
                let dashStyle = model.activeSelectedStrokeDash ?? .solid

                Button(action: { model.cycleSelectedStartArrowhead() }) {
                    Image(systemName: startCap.startSystemImage)
                        .font(.system(size: 11, weight: .semibold))
                        .frame(width: 26, height: 26)
                        .background(startCap != .none ? Color.accentColor : .clear)
                        .foregroundColor(startCap != .none ? .white : .primary)
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .fastTooltip("Start Cap: \(startCap.title)", edge: toolbarTooltipEdge)
                .pointingHand()
                .pencilHoverEffect()

                Button(action: { model.swapSelectedConnectorDirection() }) {
                    Image(systemName: "arrow.left.arrow.right")
                        .font(.system(size: 11, weight: .medium))
                        .frame(width: 26, height: 26)
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .fastTooltip("Swap Direction", edge: toolbarTooltipEdge)
                .pointingHand()
                .pencilHoverEffect()

                Button(action: { model.cycleSelectedEndArrowhead() }) {
                    Image(systemName: endCap.systemImage)
                        .font(.system(size: 11, weight: .semibold))
                        .frame(width: 26, height: 26)
                        .background(endCap != .none ? Color.accentColor : .clear)
                        .foregroundColor(endCap != .none ? .white : .primary)
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .fastTooltip("End Cap: \(endCap.title)", edge: toolbarTooltipEdge)
                .pointingHand()
                .pencilHoverEffect()

                Button(action: { model.cycleSelectedStrokeDash() }) {
                    Image(systemName: dashStyle.systemImage)
                        .font(.system(size: 11, weight: .semibold))
                        .frame(width: 26, height: 26)
                        .background(dashStyle != .solid ? Color.accentColor : .clear)
                        .foregroundColor(dashStyle != .solid ? .white : .primary)
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .fastTooltip("Line Style: \(dashStyle.title)", edge: toolbarTooltipEdge)
                .pointingHand()
                .pencilHoverEffect()
            }
        }
    }

    @ViewBuilder
    private var selectionImageAndTransformCluster: some View {
        if let singleShape = model.selectedSingleShape {
            selDivider
            let hasLabel = !(singleShape.label ?? "").isEmpty
            Button(action: {
                onEditShapeLabel(singleShape.id, singleShape.label ?? "")
            }) {
                Image(systemName: "text.bubble")
                    .font(.system(size: 13, weight: .medium))
                    .frame(width: 28, height: 28)
                    .background(hasLabel ? Color.accentColor : .clear)
                    .foregroundColor(hasLabel ? .white : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .fastTooltip(hasLabel ? "Edit Label" : "Add Label", edge: toolbarTooltipEdge)
            .pointingHand()
            .pencilHoverEffect()
        }

        if !model.selectedImageIds.isEmpty {
            selDivider

            Button(action: { model.toggleSelectedImagesBorder() }) {
                Image(systemName: "square")
                    .font(.system(size: 13, weight: .medium))
                    .frame(width: 28, height: 28)
                    .background(model.selectedImagesHaveBorder ? Color.accentColor : .clear)
                    .foregroundColor(model.selectedImagesHaveBorder ? .white : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .fastTooltip(model.selectedImagesHaveBorder ? "Remove 1pt Border" : "Add 1pt Border", edge: toolbarTooltipEdge)
            .pointingHand()
            .pencilHoverEffect()

            Button(action: { model.toggleSelectedImagesBlurEdges() }) {
                Image(systemName: "square.dashed")
                    .font(.system(size: 13, weight: .medium))
                    .frame(width: 28, height: 28)
                    .background(model.selectedImagesHaveBlurEdges ? Color.accentColor : .clear)
                    .foregroundColor(model.selectedImagesHaveBlurEdges ? .white : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .fastTooltip(model.selectedImagesHaveBlurEdges ? "Disable Soft Edges" : "Blend / Blur Edges", edge: toolbarTooltipEdge)
            .pointingHand()
            .pencilHoverEffect()

            Button(action: {
                onEditImageCaption(model.selectedImageCaption)
            }) {
                Image(systemName: "captions.bubble")
                    .font(.system(size: 13, weight: .medium))
                    .frame(width: 28, height: 28)
                    .background(!model.selectedImageCaption.isEmpty ? Color.accentColor : .clear)
                    .foregroundColor(!model.selectedImageCaption.isEmpty ? .white : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .fastTooltip(model.selectedImageCaption.isEmpty ? "Add Caption" : "Edit Caption", edge: toolbarTooltipEdge)
            .pointingHand()
            .pencilHoverEffect()
        }

        selDivider

        Button(action: { model.transformSelected(scale: 0.85, rotation: 0) }) {
            Image(systemName: "minus.magnifyingglass")
                .font(.system(size: 13))
                .frame(width: 28, height: 28)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .help("Shrink Selection")
        .pointingHand()
        .pencilHoverEffect()

        Button(action: { model.transformSelected(scale: 1.15, rotation: 0) }) {
            Image(systemName: "plus.magnifyingglass")
                .font(.system(size: 13))
                .frame(width: 28, height: 28)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .help("Enlarge Selection")
        .pointingHand()
        .pencilHoverEffect()

        Button(action: { model.resetSelectionRotation() }) {
            Image(systemName: "arrow.counterclockwise")
                .font(.system(size: 13))
                .frame(width: 28, height: 28)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(!model.canResetSelectionRotation)
        .opacity(model.canResetSelectionRotation ? 1.0 : 0.35)
        .help(model.canResetSelectionRotation ? "Reset Rotation (\(model.activeRotationLabel) → 0°)" : "Reset Rotation")
        .pointingHand()
        .pencilHoverEffect()

        Divider().frame(height: 18)

        Button(role: .destructive, action: { model.deleteSelected() }) {
            Image(systemName: "trash")
                .font(.system(size: 13))
                .foregroundColor(.red)
                .frame(width: 28, height: 28)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .help("Delete Selection")
        .pointingHand()
        .pencilHoverEffect()
    }
}

private struct ContentPDFSubBarIconButton: View {
    let systemImage: String
    let isActive: Bool
    let tooltip: String
    var shortcut: String? = nil
    var isDisabled: Bool = false
    let toolbarNavBtnW: CGFloat
    let toolbarBtnMinW: CGFloat
    let toolbarBtnMinH: CGFloat
    let toolbarTooltipEdge: Edge
    let action: () -> Void

    var body: some View {
        ToolbarHoverTracker(enabled: !isDisabled) { isHovered in
            Button(action: action) {
                Image(systemName: systemImage)
                    .font(.system(size: toolbarNavBtnW > 30 ? 15.5 : 14, weight: .semibold))
                    .padding(.horizontal, 7)
                    .padding(.vertical, 6)
                    .frame(minWidth: toolbarBtnMinW, minHeight: toolbarBtnMinH)
                    .background(
                        isActive
                            ? Color.accentColor.opacity(0.20)
                            : (isHovered ? Color.primary.opacity(0.14) : Color.clear)
                    )
                    .foregroundColor(isActive ? .accentColor : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .disabled(isDisabled)
            .opacity(isDisabled ? 0.42 : 1.0)
            .fastTooltip(tooltip, shortcut: shortcut, edge: toolbarTooltipEdge)
            .pointingHand()
        }
    }
}

private struct ContentPDFPagesSubBarView: View {
    var model: DrawingModel
    @Binding var activePDFSubBar: ContentView.ActivePDFSubBar
    let toolbarNavBtnW: CGFloat
    let toolbarBtnMinW: CGFloat
    let toolbarBtnMinH: CGFloat
    let toolbarTooltipEdge: Edge

    var body: some View {
        let isVertical = model.appSettings.toolbarDockEdge.isVertical
        let layout = isVertical
            ? AnyLayout(VStackLayout(spacing: 6))
            : AnyLayout(HStackLayout(spacing: 6))

        layout {
            ContentPDFSubBarIconButton(
                systemImage: "rectangle.stack",
                isActive: false,
                tooltip: "Organize & Edit Pages",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) {
                activePDFSubBar = .none
                model.showPDFPageOrganizer = true
            }

            ContentPDFSubBarIconButton(
                systemImage: "rotate.right",
                isActive: false,
                tooltip: "Rotate Page 90°",
                shortcut: "⌘R",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) {
                model.rotatePDFPages([model.currentPDFPageIndex], clockwise: true)
            }

            ContentPDFSubBarIconButton(
                systemImage: model.isCurrentPDFPageBookmarked ? "bookmark.fill" : "bookmark",
                isActive: model.isCurrentPDFPageBookmarked,
                tooltip: model.isCurrentPDFPageBookmarked ? "Remove Bookmark" : "Bookmark Page",
                shortcut: "⌘D",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) {
                model.toggleBookmarkCurrentPDFPage()
            }

            ContentPDFSubBarIconButton(
                systemImage: "info.circle",
                isActive: false,
                tooltip: "Document Inspector",
                shortcut: "⌘I",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) {
                activePDFSubBar = .none
                model.openPDFInspector(tab: .general)
            }

            ContentPDFSubBarIconButton(
                systemImage: "checkmark.seal",
                isActive: false,
                tooltip: "Digitally Sign PDF (DSC)",
                shortcut: "⌘⇧K",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) {
                activePDFSubBar = .none
                model.showPDFDigitalSignSheet = true
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, isVertical ? 6 : 10)
        .padding(.vertical, isVertical ? 10 : 5)
        .liquidGlassCapsule()
        .defaultPointerOnContainer()
        .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
    }
}

private struct ContentPDFViewOptionsSubBarView: View {
    var model: DrawingModel
    @Binding var activePDFSubBar: ContentView.ActivePDFSubBar
    let toolbarNavBtnW: CGFloat
    let toolbarBtnMinW: CGFloat
    let toolbarBtnMinH: CGFloat
    let toolbarTooltipEdge: Edge

    var body: some View {
        let isVertical = model.appSettings.toolbarDockEdge.isVertical
        let layout = isVertical
            ? AnyLayout(VStackLayout(spacing: 6))
            : AnyLayout(HStackLayout(spacing: 6))
        let scrollMode = model.pdfDocument?.scrollMode ?? .continuous
        let appearance = model.pdfDocument?.appearance ?? .original
        let showShadow = model.appSettings.showPDFPageShadow

        layout {
            ContentPDFSubBarIconButton(
                systemImage: "rectangle.grid.1x2",
                isActive: scrollMode == .continuous,
                tooltip: "Continuous Scroll (Vertical)",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) { model.setPDFScrollMode(.continuous) }

            ContentPDFSubBarIconButton(
                systemImage: "rectangle.split.3x1",
                isActive: scrollMode == .continuousHorizontal,
                tooltip: "Continuous Scroll (Horizontal)",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) { model.setPDFScrollMode(.continuousHorizontal) }

            ContentPDFSubBarIconButton(
                systemImage: "book",
                isActive: scrollMode == .twoPage,
                tooltip: "Two Page",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) { model.setPDFScrollMode(.twoPage) }

            ContentPDFSubBarIconButton(
                systemImage: "rectangle",
                isActive: scrollMode == .singlePage,
                tooltip: "Single Page",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) { model.setPDFScrollMode(.singlePage) }

            Divider()
                .frame(width: isVertical ? 20 : nil, height: isVertical ? nil : 22)

            ContentPDFSubBarIconButton(
                systemImage: "sun.max",
                isActive: appearance == .original,
                tooltip: "Original",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) { model.setPDFAppearance(.original) }

            ContentPDFSubBarIconButton(
                systemImage: "circle.lefthalf.filled",
                isActive: appearance == .dim,
                tooltip: "Dim",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) { model.setPDFAppearance(.dim) }

            ContentPDFSubBarIconButton(
                systemImage: "moon.stars",
                isActive: appearance == .smartInvert,
                tooltip: "Smart Invert",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) { model.setPDFAppearance(.smartInvert) }

            Divider()
                .frame(width: isVertical ? 20 : nil, height: isVertical ? nil : 22)

            ContentPDFSubBarIconButton(
                systemImage: "shadow",
                isActive: showShadow,
                tooltip: "Page Shadow",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) { model.setPDFPageShadow(true) }

            ContentPDFSubBarIconButton(
                systemImage: "square",
                isActive: !showShadow,
                tooltip: "Page Border",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) { model.setPDFPageShadow(false) }

            Divider()
                .frame(width: isVertical ? 20 : nil, height: isVertical ? nil : 22)

            ContentPDFSubBarIconButton(
                systemImage: "play.rectangle",
                isActive: false,
                tooltip: "Present Slideshow",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) {
                activePDFSubBar = .none
                model.showPDFSlideshow = true
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, isVertical ? 6 : 10)
        .padding(.vertical, isVertical ? 10 : 5)
        .liquidGlassCapsule()
        .defaultPointerOnContainer()
        .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
    }
}

private struct ContentCustomizeToolbarTrayView: View {
    var model: DrawingModel
    let windowHeight: CGFloat
    let onCycleDockEdge: () -> Void
    @State private var trayDropTargeted: Bool = false

    private var dockDirectionHint: String {
        switch model.appSettings.toolbarDockEdge {
        case .top: return "above"
        case .bottom: return "below"
        case .left: return "to the left"
        case .right: return "to the right"
        }
    }

    var body: some View {
        let cols = [GridItem(.adaptive(minimum: 58, maximum: 68), spacing: 8)]
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("Customize Toolbar", systemImage: "slider.horizontal.3")
                    .font(.system(size: 13, weight: .semibold))
                Spacer()
                Button(action: onCycleDockEdge) {
                    Label(model.appSettings.toolbarDockEdge.rawValue, systemImage: "dock.rectangle")
                        .font(.caption.weight(.medium))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Color.primary.opacity(0.08))
                        .clipShape(Capsule())
                }
                .buttonStyle(.plain)
                .help("Dock Toolbar: Top / Bottom / Left / Right")
                .pointingHand()

                Button("Reset") {
                    withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                        model.resetToolbarLayout()
                        model.appSettings.toolbarDockEdge = .top
                    }
                }
                .font(.caption.weight(.medium))
                .foregroundColor(.secondary)
                .buttonStyle(.plain)
                .pointingHand()
            }

            // One-tap Toolbar Presets
            HStack(spacing: 6) {
                ForEach(ToolbarPreset.allCases) { preset in
                    let isActive = model.activeToolbarPreset == preset
                    Button {
                        withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                            model.applyToolbarPreset(preset)
                        }
                    } label: {
                        Text(preset.rawValue)
                            .font(.system(size: 11, weight: .semibold))
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                            .background(isActive ? Color.accentColor : Color.primary.opacity(0.08))
                            .foregroundColor(isActive ? .white : .primary)
                            .clipShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .pointingHand()
                }
            }

            Text("Drag icons onto the toolbar \(dockDirectionHint) to add or reorder · Drag icons here to move to More")
                .font(.caption2)
                .foregroundColor(.secondary)

            let customizableUnpinned = model.unpinnedToolbarItems.filter { $0 != .home }
            if customizableUnpinned.isEmpty {
                Text("All tools are pinned to the toolbar. Drag any icon here to unpin it.")
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 14)
            } else {
                ScrollView(.vertical, showsIndicators: true) {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(ToolbarItemCategory.allCases) { category in
                            let items = customizableUnpinned.filter { $0.category == category }
                            if !items.isEmpty {
                                VStack(alignment: .leading, spacing: 6) {
                                    Text(category.rawValue.uppercased())
                                        .font(.system(size: 10, weight: .semibold))
                                        .foregroundColor(.secondary)
                                        .padding(.horizontal, 2)
                                    LazyVGrid(columns: cols, spacing: 8) {
                                        ForEach(items) { item in
                                            Button(action: {
                                                withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                                                    model.pinToolbarItem(item, before: nil)
                                                }
                                            }) {
                                                VStack(spacing: 4) {
                                                    Image(systemName: ContentView.dynamicIcon(for: item, model: model))
                                                        .font(.system(size: 16))
                                                        .frame(width: 38, height: 34)
                                                        .background(Color.primary.opacity(0.08))
                                                        .clipShape(RoundedRectangle(cornerRadius: 8))
                                                    Text(item.title)
                                                        .font(.system(size: 9.5))
                                                        .foregroundColor(.secondary)
                                                        .lineLimit(1)
                                                }
                                                .frame(maxWidth: .infinity)
                                                .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                                .pencilHoverEffect(cornerRadius: 10)
                                            }
                                            .buttonStyle(.plain)
                                            .help("Drag or tap to add \(item.title) to toolbar")
                                            .pointingHand()
                                            .draggable(item.rawValue)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                .frame(maxHeight: min(240, max(120, windowHeight - 240)))
                .liquidGlassSoftScrollEdges(.vertical)
            }
        }
        .padding(14)
        .frame(width: 372)
        .liquidGlassSurface(cornerRadius: 16)
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .stroke(trayDropTargeted ? Color.accentColor : Color.clear, style: StrokeStyle(lineWidth: 2, dash: [6, 4]))
        )
        .dropDestination(for: String.self) { payloads, _ in
            guard let raw = payloads.first, let dropped = ToolbarItemID(rawValue: raw) else { return false }
            withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                model.unpinToolbarItem(dropped)
            }
            return true
        } isTargeted: { targeted in
            trayDropTargeted = targeted
        }
        .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
        .onTapGesture { }
    }
}

private struct ContentMoreSidebarView: View {
    var model: DrawingModel
    let onClose: () -> Void
    let onPerformAction: (ToolbarItemID) -> Void
    let onCustomizeToolbar: () -> Void

    private static let toolGridColumns = Array(repeating: GridItem(.flexible(), spacing: 6), count: 4)
    private static let editGridColumns = Array(repeating: GridItem(.flexible(), spacing: 6), count: 3)

    private func shortTitle(for item: ToolbarItemID) -> String {
        switch item {
        case .importPhoto: return "Photo"
        case .importImage: return "Image"
        case .bringToFront: return "Front"
        case .sendToBack: return "Back"
        case .fitContent: return "Fit"
        case .renameTissue: return "Rename"
        case .exportWB: return ".wb"
        case .exportPNG: return "PNG"
        case .exportJPEG: return "JPEG"
        case .exportPDF: return "PDF"
        case .select: return "Lasso"
        case .highlighter: return "Marker"
        default: return ContentView.moreMenuLabel(for: item, model: model)
        }
    }

    private func sectionHeader(_ title: String) -> some View {
        Text(title)
            .font(.system(size: 11, weight: .semibold))
            .foregroundColor(.secondary)
            .textCase(.uppercase)
            .tracking(0.5)
    }

    var body: some View {
        let unpinnedSet = Set(model.unpinnedToolbarItems.filter { $0 != .home })
        let topTools: [ToolbarItemID] = [.pen, .sharpie, .highlighter, .fill, .shape, .text, .eraser, .pointer, .scenes, .importPhoto, .importImage]
            .filter { unpinnedSet.contains($0) }
        let editItems: [ToolbarItemID] = [.undo, .redo, .cut, .copy, .paste, .bringToFront, .sendToBack]
            .filter { unpinnedSet.contains($0) }
        let hasClear = unpinnedSet.contains(.clear)
        let canvasActions: [ToolbarItemID] = [.center, .fitContent, .renameTissue]
            .filter { unpinnedSet.contains($0) }
        let hasOpen = unpinnedSet.contains(.openFile)
        let exportItems: [ToolbarItemID] = [.exportWB, .exportPNG, .exportJPEG, .exportPDF]
            .filter { unpinnedSet.contains($0) }

        return VStack(spacing: 0) {
            HStack {
                Text("More")
                    .font(.system(size: 17, weight: .semibold))
                Spacer()
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(.secondary)
                        .frame(width: 28, height: 28)
                        .background(Color.primary.opacity(0.08), in: Circle())
                        .contentShape(Circle())
                        .pencilHoverEffectCircle()
                }
                .buttonStyle(.plain)
                .help("Close (Esc)")
                .pointingHand()
            }
            .padding(.horizontal, 16)
            .padding(.top, 14)
            .padding(.bottom, 10)

            Divider()

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 18) {
                    if !topTools.isEmpty {
                        toolsSection(items: topTools)
                    }
                    if !editItems.isEmpty || hasClear {
                        editSection(items: editItems, hasClear: hasClear)
                    }
                    canvasSection(canvasActions: canvasActions)
                    if hasOpen || !exportItems.isEmpty {
                        fileExportSection(hasOpen: hasOpen, exportItems: exportItems)
                    }
                    quickOptionsSection
                    toolbarAndAppSection
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 14)
            }
            .liquidGlassSoftScrollEdges(.vertical)
        }
        .defaultPointerOnContainer()
        .onKeyPress(.escape) {
            onClose()
            return .handled
        }
    }

    private func toolsSection(items: [ToolbarItemID]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader("Tools & Insert")
            LazyVGrid(columns: Self.toolGridColumns, spacing: 6) {
                ForEach(items) { item in
                    let isActive = ContentView.isToolbarItemActive(item, model: model)
                    Button {
                        onClose()
                        onPerformAction(item)
                    } label: {
                        VStack(spacing: 4) {
                            Image(systemName: ContentView.dynamicIcon(for: item, model: model))
                                .font(.system(size: 15, weight: .medium))
                            Text(shortTitle(for: item))
                                .font(.system(size: 10, weight: .medium))
                                .lineLimit(1)
                                .minimumScaleFactor(0.8)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .background(isActive ? Color.accentColor : Color.primary.opacity(0.07))
                        .foregroundColor(isActive ? .white : .primary)
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .pencilHoverEffect(cornerRadius: 10)
                    }
                    .buttonStyle(.plain)
                    .pointingHand()
                }
            }
        }
    }

    private func editSection(items: [ToolbarItemID], hasClear: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader("Edit")
            if !items.isEmpty {
                LazyVGrid(columns: Self.editGridColumns, spacing: 6) {
                    ForEach(items) { item in
                        let disabled = ContentView.isToolbarItemDisabled(item, model: model)
                        let closesOnTap = (item == .cut || item == .copy || item == .paste)
                        Button {
                            if closesOnTap { onClose() }
                            onPerformAction(item)
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: ContentView.dynamicIcon(for: item, model: model))
                                    .font(.system(size: 12, weight: .medium))
                                Text(shortTitle(for: item))
                                    .font(.system(size: 11.5, weight: .medium))
                                    .lineLimit(1)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 7)
                            .background(Color.primary.opacity(0.07))
                            .foregroundColor(disabled ? .secondary.opacity(0.45) : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                            .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                            .pencilHoverEffect(cornerRadius: 9)
                        }
                        .buttonStyle(.plain)
                        .disabled(disabled)
                        .pointingHand()
                    }
                }
            }
            if hasClear {
                let disabled = ContentView.isToolbarItemDisabled(.clear, model: model)
                Button {
                    onClose()
                    onPerformAction(.clear)
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "trash")
                            .font(.system(size: 12.5, weight: .semibold))
                        Text(ContentView.moreMenuLabel(for: .clear, model: model))
                            .font(.system(size: 12.5, weight: .semibold))
                        Spacer()
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Color.red.opacity(disabled ? 0.05 : 0.12))
                    .foregroundColor(disabled ? .red.opacity(0.4) : .red)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .pencilHoverEffect(cornerRadius: 10)
                }
                .buttonStyle(.plain)
                .disabled(disabled)
                .pointingHand()
            }
        }
    }

    private func canvasSection(canvasActions: [ToolbarItemID]) -> some View {
        @Bindable var model = model
        return VStack(alignment: .leading, spacing: 10) {
            sectionHeader("Canvas")

            VStack(alignment: .leading, spacing: 6) {
                Text("Background")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(.secondary)
                HStack(spacing: 6) {
                    ForEach(CanvasBackground.allCases, id: \.self) { bg in
                        let isActive = model.appSettings.canvasBackground == bg
                        let label = bg == .none ? "Plain" : bg.rawValue.capitalized
                        Button {
                            model.appSettings.canvasBackground = bg
                        } label: {
                            VStack(spacing: 3) {
                                Image(systemName: ContentView.iconName(bg))
                                    .font(.system(size: 13.5, weight: .medium))
                                Text(label)
                                    .font(.system(size: 10, weight: .semibold))
                                    .lineLimit(1)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 7)
                            .background(isActive ? Color.accentColor : Color.primary.opacity(0.07))
                            .foregroundColor(isActive ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                            .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                            .pencilHoverEffect(cornerRadius: 9)
                        }
                        .buttonStyle(.plain)
                        .pointingHand()
                    }
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("Theme")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(.secondary)
                HStack(spacing: 6) {
                    ForEach(ThemeMode.allCases, id: \.self) { mode in
                        let isActive = model.appSettings.themeMode == mode
                        Button {
                            model.setThemeMode(mode)
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: mode.systemImage)
                                    .font(.system(size: 11.5, weight: .medium))
                                Text(mode.title)
                                    .font(.system(size: 11.5, weight: .semibold))
                                    .lineLimit(1)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 7)
                            .background(isActive ? Color.accentColor : Color.primary.opacity(0.07))
                            .foregroundColor(isActive ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                            .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                            .pencilHoverEffect(cornerRadius: 9)
                        }
                        .buttonStyle(.plain)
                        .pointingHand()
                    }
                }

                Toggle(isOn: Binding(
                    get: { model.appSettings.isWarmPaper && !model.appSettings.isDarkMode },
                    set: { enabled in
                        if enabled && model.appSettings.isDarkMode {
                            model.appSettings.isDarkMode = false
                        }
                        model.appSettings.isWarmPaper = enabled
                    }
                )) {
                    Label("Warm Paper", systemImage: "cup.and.saucer")
                        .font(.system(size: 12.5, weight: .medium))
                }
                .toggleStyle(.switch)
                .padding(.top, 2)
            }

            if !canvasActions.isEmpty {
                HStack(spacing: 6) {
                    ForEach(canvasActions) { item in
                        let disabled = ContentView.isToolbarItemDisabled(item, model: model)
                        Button {
                            if item == .renameTissue { onClose() }
                            onPerformAction(item)
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: ContentView.dynamicIcon(for: item, model: model))
                                    .font(.system(size: 12, weight: .medium))
                                Text(shortTitle(for: item))
                                    .font(.system(size: 11.5, weight: .medium))
                                    .lineLimit(1)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 7)
                            .background(Color.primary.opacity(0.07))
                            .foregroundColor(disabled ? .secondary.opacity(0.45) : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                            .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                            .pencilHoverEffect(cornerRadius: 9)
                        }
                        .buttonStyle(.plain)
                        .disabled(disabled)
                        .pointingHand()
                    }
                }
            }
        }
    }

    private func fileExportSection(hasOpen: Bool, exportItems: [ToolbarItemID]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader("File & Export")
            if hasOpen {
                Button {
                    onClose()
                    onPerformAction(.openFile)
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "folder")
                            .font(.system(size: 13, weight: .medium))
                        Text("Open .wb…")
                            .font(.system(size: 12.5, weight: .medium))
                        Spacer()
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Color.primary.opacity(0.07))
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .pencilHoverEffect(cornerRadius: 10)
                }
                .buttonStyle(.plain)
                .foregroundColor(.primary)
                .pointingHand()
            }
            if !exportItems.isEmpty {
                HStack(spacing: 6) {
                    ForEach(exportItems) { item in
                        Button {
                            onClose()
                            onPerformAction(item)
                        } label: {
                            Text(shortTitle(for: item))
                                .font(.system(size: 11.5, weight: .semibold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 7)
                                .background(Color.primary.opacity(0.07))
                                .foregroundColor(.primary)
                                .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                                .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                                .pencilHoverEffect(cornerRadius: 9)
                        }
                        .buttonStyle(.plain)
                        .pointingHand()
                    }
                }
            }
        }
    }

    private var quickOptionsSection: some View {
        @Bindable var model = model
        return VStack(alignment: .leading, spacing: 8) {
            sectionHeader("Quick Options")
            VStack(spacing: 6) {
                Toggle(isOn: $model.appSettings.enableShapeDetection) {
                    Label("Shape Detection", systemImage: "sparkles")
                        .font(.system(size: 12.5, weight: .medium))
                }
                .toggleStyle(.switch)

                Toggle(isOn: $model.appSettings.revealSettingsOnSingleTap) {
                    Label("Single-Tap Options", systemImage: "hand.tap")
                        .font(.system(size: 12.5, weight: .medium))
                }
                .toggleStyle(.switch)

                Toggle(isOn: $model.appSettings.autoHideToolOptionsOnDraw) {
                    Label("Auto-Hide Options", systemImage: "rectangle.compress.vertical")
                        .font(.system(size: 12.5, weight: .medium))
                }
                .toggleStyle(.switch)

                Toggle(isOn: $model.appSettings.pencilOnly) {
                    Label("Apple Pencil Only", systemImage: "applepencil")
                        .font(.system(size: 12.5, weight: .medium))
                }
                .toggleStyle(.switch)
            }

            HStack(spacing: 6) {
                Button {
                    model.saveDefaults()
                } label: {
                    Label("Save Defaults", systemImage: "bookmark")
                        .font(.system(size: 11.5, weight: .medium))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 7)
                        .background(Color.primary.opacity(0.07))
                        .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                        .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                        .pencilHoverEffect(cornerRadius: 9)
                }
                .buttonStyle(.plain)
                .foregroundColor(.primary)
                .pointingHand()

                if model.hasDefaults {
                    Button {
                        model.loadDefaults()
                    } label: {
                        Label("Restore", systemImage: "bookmark.fill")
                            .font(.system(size: 11.5, weight: .medium))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 7)
                            .background(Color.primary.opacity(0.07))
                            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                            .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                            .pencilHoverEffect(cornerRadius: 9)
                    }
                    .buttonStyle(.plain)
                    .foregroundColor(.primary)
                    .pointingHand()
                }
            }
            .padding(.top, 2)
        }
    }

    private var toolbarAndAppSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader("Toolbar & App")

            VStack(alignment: .leading, spacing: 5) {
                Text("Dock Position")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(.secondary)
                HStack(spacing: 5) {
                    ForEach(ToolbarDockEdge.allCases, id: \.self) { edge in
                        let isActive = model.appSettings.toolbarDockEdge == edge
                        Button {
                            withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                                model.appSettings.toolbarDockEdge = edge
                            }
                        } label: {
                            Text(edge.rawValue)
                                .font(.system(size: 11.5, weight: .semibold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 6)
                                .background(isActive ? Color.accentColor : Color.primary.opacity(0.07))
                                .foregroundColor(isActive ? .white : .primary)
                                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                .pencilHoverEffect(cornerRadius: 8)
                        }
                        .buttonStyle(.plain)
                        .pointingHand()
                    }
                }
            }

            Button {
                onClose()
                onCustomizeToolbar()
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "slider.horizontal.3")
                        .font(.system(size: 13, weight: .medium))
                        .frame(width: 18)
                    Text("Customize Toolbar…")
                        .font(.system(size: 12.5, weight: .medium))
                    Spacer()
                }
                .padding(.horizontal, 11)
                .padding(.vertical, 8)
                .background(Color.primary.opacity(0.07))
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .pencilHoverEffect(cornerRadius: 10)
            }
            .buttonStyle(.plain)
            .foregroundColor(.primary)
            .pointingHand()

            Button {
                onClose()
                model.requestedSettingsTab = nil
                model.showSettingsSheet = true
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "gearshape")
                        .font(.system(size: 13, weight: .medium))
                        .frame(width: 18)
                    Text("Settings…")
                        .font(.system(size: 12.5, weight: .medium))
                    Spacer()
                }
                .padding(.horizontal, 11)
                .padding(.vertical, 8)
                .background(Color.primary.opacity(0.07))
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .pencilHoverEffect(cornerRadius: 10)
            }
            .buttonStyle(.plain)
            .foregroundColor(.primary)
            .pointingHand()

            HStack(spacing: 6) {
                Button {
                    onClose()
                    model.showHelp = true
                } label: {
                    Label("Help", systemImage: "questionmark.circle")
                        .font(.system(size: 11.5, weight: .medium))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 7)
                        .background(Color.primary.opacity(0.07))
                        .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                        .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                        .pencilHoverEffect(cornerRadius: 9)
                }
                .buttonStyle(.plain)
                .foregroundColor(.primary)
                .pointingHand()

                Button {
                    onClose()
                    model.showAbout = true
                } label: {
                    Label("About", systemImage: "info.circle")
                        .font(.system(size: 11.5, weight: .medium))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 7)
                        .background(Color.primary.opacity(0.07))
                        .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                        .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                        .pencilHoverEffect(cornerRadius: 9)
                }
                .buttonStyle(.plain)
                .foregroundColor(.primary)
                .pointingHand()
            }
        }
    }
}

private struct ContentMoreToggleButton: View {
    @Binding var showSettingsSidebar: Bool
    @Binding var showScenes: Bool
    @Binding var isCustomizingToolbar: Bool
    let isDark: Bool
    let toolbarIconFont: Font
    let toolbarBtnMinW: CGFloat
    let toolbarBtnMinH: CGFloat
    let toolbarTooltipEdge: Edge

    var body: some View {
        ToolbarHoverTracker { isHovered in
            Button(action: {
                showScenes = false
                isCustomizingToolbar = false
                withAnimation(.spring(response: 0.28, dampingFraction: 0.88)) {
                    showSettingsSidebar.toggle()
                }
            }) {
                Image(systemName: "line.3.horizontal")
                    .font(toolbarIconFont)
                    .frame(width: toolbarBtnMinW, height: toolbarBtnMinH)
                    .background(
                        showSettingsSidebar
                            ? Color.accentColor.opacity(0.18)
                            : (isHovered ? Color.primary.opacity(0.14) : .clear)
                    )
                    .foregroundColor(showSettingsSidebar ? .accentColor : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .freeformToolbarToolDepth(
                        isActive: showSettingsSidebar,
                        isHovered: isHovered,
                        activeColor: .accentColor,
                        isDark: isDark
                    )
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .fastTooltip("More Tools & Options", edge: toolbarTooltipEdge)
            .accessibilityLabel("More Tools & Options")
            .pointingHand()
        }
    }
}

private struct ToolbarLongPressCustomizeModifier: ViewModifier {
    let item: ToolbarItemID
    let enabled: Bool
    @Binding var armedItem: ToolbarItemID?
    let onBeginCustomize: () -> Void
    let onSuppressTap: () -> Void
    @GestureState private var isArmed: Bool = false

    func body(content: Content) -> some View {
        let gesture = LongPressGesture(minimumDuration: 0.35, maximumDistance: 10)
            .sequenced(before: DragGesture(minimumDistance: 4, coordinateSpace: .named("toolbarOverlaySpace")))
            .updating($isArmed) { value, state, _ in
                if case .second(true, _) = value {
                    state = true
                }
            }
            .onChanged { value in
                switch value {
                case .first:
                    break
                case .second(true, nil):
                    if armedItem != item {
                        armedItem = item
                        #if os(iOS)
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        #endif
                    }
                case .second(true, .some(_)):
                    onBeginCustomize()
                case .second(false, _):
                    break
                }
            }
            .onEnded { value in
                if case .second(true, _) = value {
                    onSuppressTap()
                }
            }

        content
            .scaleEffect(isArmed ? 1.12 : 1.0)
            .animation(.spring(response: 0.2, dampingFraction: 0.72), value: isArmed)
            .simultaneousGesture(gesture, including: enabled ? .all : .subviews)
            .onChange(of: isArmed) { _, armed in
                if !armed && armedItem == item {
                    armedItem = nil
                }
            }
            .onDisappear {
                if armedItem == item {
                    armedItem = nil
                }
            }
    }
}

private struct ContentToolButton: View {
    var model: DrawingModel
    let systemName: String
    let tool: Tool
    @Binding var settingsTool: Tool?
    let toolbarIconFont: Font
    let toolbarBtnMinW: CGFloat
    let toolbarBtnMinH: CGFloat
    let toolbarTooltipEdge: Edge
    var canHandleTap: () -> Bool = { true }

    var body: some View {
        let isSelection = tool.isSelectionTool
        let canonicalSettingsTool: Tool = isSelection ? .pointer : tool
        let effectiveTool: Tool = isSelection ? model.lastSelectionTool : tool
        let iconName = isSelection ? (model.lastSelectionTool == .select ? "lasso" : "cursorarrow") : systemName
        let isSelected = (isSelection ? model.currentTool.isSelectionTool : model.currentTool == tool) && model.activePDFOverlayTool == .none
        let hasStrokeColor = ContentView.toolHasStrokeColor(tool)
        let selectedBg = ContentView.toolColor(tool, model: model)
        let isDark = model.appSettings.isDarkMode
        let isOptionsOpen = isSelected && settingsTool == canonicalSettingsTool && canonicalSettingsTool != .text
        let isEraserFiltered = tool == .eraser && model.eraserSettings.eraseTarget != .all
        let baseTip = ContentView.toolTooltipInfo(for: effectiveTool)
        let tipName = isEraserFiltered ? "\(baseTip.name) (\(model.eraserSettings.eraseTarget.rawValue) only)" : baseTip.name

        ToolbarHoverTracker { isHovered in
            let bg: Color = isSelected ? selectedBg : (isHovered ? Color.primary.opacity(0.14) : .clear)
            let fg: Color = isSelected
                ? ContentView.contrastingColor(for: bg)
                : (hasStrokeColor ? ContentView.strokeIconDisplayColor(for: selectedBg, isDark: isDark) : .primary)
            Button(action: {}) {
                ZStack(alignment: .topTrailing) {
                    Image(systemName: iconName)
                        .font(toolbarIconFont)
                        .frame(width: toolbarBtnMinW, height: toolbarBtnMinH)
                        .background(bg)
                        .foregroundColor(fg)
                        .clipShape(Capsule())
                        .overlay {
                            if isOptionsOpen {
                                Capsule()
                                    .stroke(Color.primary.opacity(isDark ? 0.45 : 0.3), lineWidth: 1.5)
                                    .padding(-2)
                            }
                        }
                        .contentShape(Capsule())
                        .freeformToolbarToolDepth(
                            isActive: isSelected,
                            isHovered: isHovered,
                            activeColor: isSelected ? selectedBg : nil,
                            isDark: isDark
                        )
                        .pencilHoverEffect()

                    if isEraserFiltered {
                        Circle()
                            .fill(Color.orange)
                            .frame(width: 8, height: 8)
                            .overlay(Circle().stroke(isDark ? Color(white: 0.16) : Color.white, lineWidth: 1.5))
                            .offset(x: -3, y: 3)
                    }
                }
            }
            .fastTooltip(tipName, shortcut: baseTip.shortcut, edge: toolbarTooltipEdge)
            .pointingHand()
            .highPriorityGesture(
                TapGesture().onEnded {
                    guard canHandleTap() else { return }
                    let wasSelected = (isSelection ? model.currentTool.isSelectionTool : model.currentTool == tool) && model.activePDFOverlayTool == .none
                    let hasSubOptions = (canonicalSettingsTool != .text)
                    if wasSelected {
                        settingsTool = (settingsTool == canonicalSettingsTool || !hasSubOptions) ? nil : canonicalSettingsTool
                    } else {
                        model.selectTool(effectiveTool)
                        settingsTool = (model.appSettings.revealSettingsOnSingleTap && hasSubOptions) ? canonicalSettingsTool : nil
                    }
                }
            )
        }
    }
}

private struct ContentTransientToolButton: View {
    var model: DrawingModel
    let item: ToolbarItemID
    let isVertical: Bool
    let toolbarIconFont: Font
    let toolbarBtnMinH: CGFloat
    let toolbarTooltipEdge: Edge
    @Binding var settingsTool: Tool?

    var body: some View {
        if let tool = item.associatedTool {
            let hasColor = ContentView.toolHasStrokeColor(tool)
            let toolColor = ContentView.strokeIconDisplayColor(
                for: ContentView.toolColor(tool, model: model),
                isDark: model.appSettings.isDarkMode
            )
            let canonicalTool: Tool = tool.isSelectionTool ? .pointer : tool
            let hasOptions = canonicalTool != .text
            let layout = isVertical
                ? AnyLayout(VStackLayout(spacing: 2))
                : AnyLayout(HStackLayout(spacing: 2))

            layout {
                Button {
                    if hasOptions {
                        settingsTool = settingsTool == canonicalTool ? nil : canonicalTool
                    }
                } label: {
                    Image(systemName: ContentView.dynamicIcon(for: item, model: model))
                        .font(toolbarIconFont)
                        .foregroundColor(hasColor ? toolColor : .accentColor)
                        .frame(width: 32, height: toolbarBtnMinH)
                }
                .buttonStyle(.plain)
                .fastTooltip("\(item.title) (unpinned — tap to toggle options)", edge: toolbarTooltipEdge)
                .pointingHand()

                Button {
                    withAnimation(.spring(response: 0.24, dampingFraction: 0.85)) {
                        model.pinToolbarItem(item, before: nil)
                    }
                } label: {
                    Image(systemName: "plus.circle.fill")
                        .font(.system(size: 13))
                        .foregroundColor(.accentColor)
                        .frame(width: 20, height: 20)
                }
                .buttonStyle(.plain)
                .help("Pin \(item.title) to Toolbar")
                .pointingHand()
            }
            .padding(.horizontal, isVertical ? 3 : 6)
            .padding(.vertical, isVertical ? 4 : 0)
            .background(Color.accentColor.opacity(0.10))
            .clipShape(Capsule())
            .overlay(
                Capsule()
                    .stroke(Color.accentColor, style: StrokeStyle(lineWidth: 1.2, dash: [4, 3]))
            )
        }
    }
}

private struct ContentPDFAnnotationSubBarView: View {
    var model: DrawingModel
    @Binding var settingsTool: Tool?
    let toolbarNavBtnW: CGFloat
    let toolbarBtnMinW: CGFloat
    let toolbarBtnMinH: CGFloat
    let toolbarIconFont: Font
    let toolbarTooltipEdge: Edge

    var body: some View {
        let isVertical = model.appSettings.toolbarDockEdge.isVertical
        let layout = isVertical
            ? AnyLayout(VStackLayout(spacing: 6))
            : AnyLayout(HStackLayout(spacing: 6))

        layout {
            ContentToolButton(
                model: model,
                systemName: "cursorarrow",
                tool: .pointer,
                settingsTool: $settingsTool,
                toolbarIconFont: toolbarIconFont,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            )
            Divider()
                .frame(width: isVertical ? 20 : nil, height: isVertical ? nil : 22)
            ContentToolButton(
                model: model,
                systemName: "pencil.tip",
                tool: .pen,
                settingsTool: $settingsTool,
                toolbarIconFont: toolbarIconFont,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            )
            ContentToolButton(
                model: model,
                systemName: "pencil.line",
                tool: .sharpie,
                settingsTool: $settingsTool,
                toolbarIconFont: toolbarIconFont,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            )
            ContentToolButton(
                model: model,
                systemName: "highlighter",
                tool: .highlighter,
                settingsTool: $settingsTool,
                toolbarIconFont: toolbarIconFont,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            )
            ContentToolButton(
                model: model,
                systemName: "drop.fill",
                tool: .fill,
                settingsTool: $settingsTool,
                toolbarIconFont: toolbarIconFont,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            )
            ContentToolButton(
                model: model,
                systemName: "square.on.circle",
                tool: .shape,
                settingsTool: $settingsTool,
                toolbarIconFont: toolbarIconFont,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            )
            ContentToolButton(
                model: model,
                systemName: "textformat",
                tool: .text,
                settingsTool: $settingsTool,
                toolbarIconFont: toolbarIconFont,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            )
            ContentToolButton(
                model: model,
                systemName: "eraser",
                tool: .eraser,
                settingsTool: $settingsTool,
                toolbarIconFont: toolbarIconFont,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            )

            Divider()
                .frame(width: isVertical ? 20 : nil, height: isVertical ? nil : 22)

            ContentPDFSubBarIconButton(
                systemImage: "note.text",
                isActive: model.activePDFOverlayTool == .stickyNote,
                tooltip: "Add Sticky Note (Click Page)",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) {
                settingsTool = nil
                model.activePDFOverlayTool = (model.activePDFOverlayTool == .stickyNote) ? .none : .stickyNote
            }

            ContentPDFSubBarIconButton(
                systemImage: "signature",
                isActive: false,
                tooltip: "Insert Signature",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) {
                settingsTool = nil
                model.showPDFSignatureDrawer = true
            }

            ContentPDFSubBarIconButton(
                systemImage: "rectangle.fill",
                isActive: model.activePDFOverlayTool == .redaction,
                tooltip: "Redact Area (Drag Rectangle)",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) {
                settingsTool = nil
                model.activePDFOverlayTool = (model.activePDFOverlayTool == .redaction) ? .none : .redaction
            }

            ContentPDFSubBarIconButton(
                systemImage: "plus.magnifyingglass",
                isActive: model.activePDFOverlayTool == .loupe,
                tooltip: "Add Magnifier Loupe (Click Page)",
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) {
                settingsTool = nil
                model.activePDFOverlayTool = (model.activePDFOverlayTool == .loupe) ? .none : .loupe
            }

            Divider()
                .frame(width: isVertical ? 20 : nil, height: isVertical ? nil : 22)

            ContentPDFSubBarIconButton(
                systemImage: "arrow.uturn.backward",
                isActive: false,
                tooltip: "Undo",
                shortcut: "⌘Z",
                isDisabled: !model.canUndo,
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) {
                model.undo()
            }

            ContentPDFSubBarIconButton(
                systemImage: "arrow.uturn.forward",
                isActive: false,
                tooltip: "Redo",
                shortcut: "⌘⇧Z",
                isDisabled: !model.canRedo,
                toolbarNavBtnW: toolbarNavBtnW,
                toolbarBtnMinW: toolbarBtnMinW,
                toolbarBtnMinH: toolbarBtnMinH,
                toolbarTooltipEdge: toolbarTooltipEdge
            ) {
                model.redo()
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, isVertical ? 6 : 10)
        .padding(.vertical, isVertical ? 10 : 5)
        .liquidGlassCapsule()
        .defaultPointerOnContainer()
        .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
    }
}

private struct PDFZoomClusterView: View {
    var model: DrawingModel
    let isVertical: Bool
    let toolbarNavBtnW: CGFloat
    let toolbarBtnMinH: CGFloat
    let toolbarTooltipEdge: Edge

    var body: some View {
        let isZoomLocked = model.isCanvasZoomLocked
        let zoomPct = Int((model.zoomDisplayScale * 100).rounded())
        let zoomModeTooltip: String = {
            if isZoomLocked { return "Zoom is locked (⌘L to unlock)" }
            switch model.pdfZoomMode {
            case .fitHeight: return "Fit Height (\(zoomPct)%) — Click for Fit Width"
            case .fitWidth: return "Fit Width (\(zoomPct)%) — Click for Free Zoom"
            case .free: return "Free Zoom (\(zoomPct)%) — Click for Fit Height"
            }
        }()
        let zoomLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 1))
            : AnyLayout(HStackLayout(spacing: 1))

        zoomLayout {
            ToolbarHoverTracker(enabled: !isZoomLocked) { isHovered in
                Button(action: {
                    model.zoomOutPDF()
                }) {
                    Image(systemName: "minus.magnifyingglass")
                        .font(.system(size: toolbarNavBtnW > 30 ? 14 : 12.5, weight: .semibold))
                        .frame(width: toolbarNavBtnW + 2, height: toolbarBtnMinH)
                        .background(isHovered ? Color.primary.opacity(0.14) : .clear)
                        .foregroundColor(.primary)
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                        .pencilHoverEffect()
                }
                .buttonStyle(.plain)
                .disabled(isZoomLocked)
                .opacity(isZoomLocked ? 0.42 : 1.0)
                .fastTooltip(
                    isZoomLocked ? "Zoom is locked (⌘L to unlock)" : "Zoom Out",
                    shortcut: isZoomLocked ? nil : "⌘-",
                    edge: toolbarTooltipEdge
                )
                .pointingHand()
            }

            ToolbarHoverTracker(enabled: !isZoomLocked) { isHovered in
                Button(action: {
                    model.cyclePDFZoomMode()
                }) {
                    Group {
                        switch model.pdfZoomMode {
                        case .fitHeight:
                            Image(systemName: "arrow.up.and.down")
                                .font(.system(size: toolbarNavBtnW > 30 ? 14 : 12.5, weight: .semibold))
                        case .fitWidth:
                            Image(systemName: "arrow.left.and.right")
                                .font(.system(size: toolbarNavBtnW > 30 ? 14 : 12.5, weight: .semibold))
                        case .free:
                            Text("\(zoomPct)%")
                                .font(.system(size: isVertical ? 10.5 : 11.5, weight: .semibold).monospacedDigit())
                                .lineLimit(1)
                        }
                    }
                    .padding(.horizontal, isVertical ? 4 : 7)
                    .frame(minWidth: isVertical ? toolbarNavBtnW + 2 : 46, minHeight: toolbarBtnMinH)
                    .background(
                        model.pdfZoomMode != .free
                            ? Color.accentColor.opacity(0.12)
                            : (isHovered ? Color.primary.opacity(0.14) : .clear)
                    )
                    .foregroundColor(model.pdfZoomMode != .free ? .accentColor : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .pencilHoverEffect()
                }
                .buttonStyle(.plain)
                .disabled(isZoomLocked)
                .opacity(isZoomLocked ? 0.42 : 1.0)
                .fastTooltip(zoomModeTooltip, edge: toolbarTooltipEdge)
                .pointingHand()
            }

            ToolbarHoverTracker(enabled: !isZoomLocked) { isHovered in
                Button(action: {
                    model.zoomInPDF()
                }) {
                    Image(systemName: "plus.magnifyingglass")
                        .font(.system(size: toolbarNavBtnW > 30 ? 14 : 12.5, weight: .semibold))
                        .frame(width: toolbarNavBtnW + 2, height: toolbarBtnMinH)
                        .background(isHovered ? Color.primary.opacity(0.14) : .clear)
                        .foregroundColor(.primary)
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                        .pencilHoverEffect()
                }
                .buttonStyle(.plain)
                .disabled(isZoomLocked)
                .opacity(isZoomLocked ? 0.42 : 1.0)
                .fastTooltip(
                    isZoomLocked ? "Zoom is locked (⌘L to unlock)" : "Zoom In",
                    shortcut: isZoomLocked ? nil : "⌘+",
                    edge: toolbarTooltipEdge
                )
                .pointingHand()
            }
        }

        ToolbarHoverTracker { isHovered in
            Button(action: {
                model.toggleZoomLock()
            }) {
                Image(systemName: isZoomLocked ? "lock.fill" : "lock.open")
                    .font(.system(size: toolbarNavBtnW > 30 ? 14.5 : 13, weight: .semibold))
                    .frame(width: toolbarNavBtnW + 6, height: toolbarBtnMinH)
                    .background(
                        isZoomLocked
                            ? Color.accentColor.opacity(0.18)
                            : (isHovered ? Color.primary.opacity(0.14) : .clear)
                    )
                    .foregroundColor(isZoomLocked ? .accentColor : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .freeformToolbarToolDepth(
                        isActive: isZoomLocked,
                        isHovered: isHovered,
                        activeColor: .accentColor,
                        isDark: model.appSettings.isDarkMode
                    )
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .fastTooltip(isZoomLocked ? "Unlock Zoom" : "Lock Zoom", shortcut: "⌘L", edge: toolbarTooltipEdge)
            .pointingHand()
        }
    }
}

private struct ContentCanvasHUDAndOverlaysView: View {
    var model: DrawingModel
    let windowWidth: CGFloat
    let windowHeight: CGFloat
    let toolbarTooltipEdge: Edge
    let isCustomizingToolbar: Bool
    @State private var selectionPillSize: CGSize = CGSize(width: 370, height: 42)
    @Binding var showScenes: Bool
    @Binding var showSettingsSidebar: Bool
    @Binding var selectionCustomColor: Color
    @Binding var shapeLabelTargetId: UUID?
    @Binding var shapeLabelText: String
    @Binding var showShapeLabelPrompt: Bool
    @Binding var imageCaptionText: String
    @Binding var showImageCaptionPrompt: Bool
    let onLookUpTerm: (String) -> Void
    let onPerformAction: (ToolbarItemID) -> Void
    let onCustomizeToolbar: () -> Void

    var body: some View {
        ZStack {
            textEditingBarOverlay
            selectedObjectBarOverlay
            pdfJumpHistoryOverlay
            pdfFeatureOverlays
            ZoomIndicatorOverlayView(model: model)
            moreSidebarOverlay
            deleteMenuOverlay
            pdfSignatureBannerOverlay
            pencilSqueezePaletteOverlay
        }
    }

    @ViewBuilder
    private var textEditingBarOverlay: some View {
        if model.isEditingText && model.editingTextScreenRect != .zero {
            let rect = model.editingTextScreenRect
            let barHalfW: CGFloat = 195
            let barHalfH: CGFloat = 46
            let clampedX = min(
                max(rect.midX, barHalfW + 12),
                max(barHalfW + 12, windowWidth - barHalfW - 12)
            )
            let showBelow = rect.minY < (barHalfH * 2 + 28)
            let rawY = showBelow
                ? rect.maxY + barHalfH + 18
                : rect.minY - barHalfH - 18
            let clampedY = min(
                max(rawY, barHalfH + 10),
                max(barHalfH + 10, windowHeight - barHalfH - 10)
            )
            ToolSettingsView(model: model, tool: .text)
                .onTapGesture { }
                .position(x: clampedX, y: clampedY)
                .zIndex(30)
                .transition(.opacity.combined(with: .scale(scale: 0.96)))
        }
    }

    private var selectedObjectOverlayRect: CGRect? {
        _ = model.imageOverlayRevision
        guard model.isToolbarVisible,
              !isCustomizingToolbar,
              (!model.isPDFMode || model.isPDFAnnotationMode),
              model.currentTool.isSelectionTool,
              model.hasSelectedItems,
              !model.isEditingText,
              !model.isActivelyTransformingSelection,
              let box = model.currentSelectionBoundsRect else { return nil }
        let safeScale = max(model.currentViewportScale, 0.01)
        let offset = model.currentViewportOffset
        return CGRect(
            x: box.minX * safeScale + offset.width,
            y: box.minY * safeScale + offset.height,
            width: max(0, box.width * safeScale),
            height: max(0, box.height * safeScale)
        )
    }

    @ViewBuilder
    private var selectedObjectBarOverlay: some View {
        if let selRect = selectedObjectOverlayRect {
            let pillHalfW = min(max(selectionPillSize.width * 0.5, 90), max(90, windowWidth * 0.5 - 12))
            let pillHalfH = max(selectionPillSize.height * 0.5, 20)
            let topClearance: CGFloat = (model.appSettings.toolbarDockEdge == .top && !model.isToolbarTucked) ? 68 : 14
            let bottomClearance: CGFloat = (model.appSettings.toolbarDockEdge == .bottom && !model.isToolbarTucked) ? 68 : 14
            let clampedX = min(
                max(selRect.midX, pillHalfW + 12),
                max(pillHalfW + 12, windowWidth - pillHalfW - 12)
            )
            let neededAbove = pillHalfH * 2 + 28 + topClearance
            let showBelow = selRect.minY < neededAbove
            let rawY = showBelow
                ? selRect.maxY + pillHalfH + 16
                : selRect.minY - pillHalfH - 34
            let minYBound = pillHalfH + topClearance
            let maxYBound = max(minYBound, windowHeight - pillHalfH - bottomClearance)
            let clampedY = min(max(rawY, minYBound), maxYBound)
            ContentSelectionActionPillView(
                model: model,
                toolbarTooltipEdge: toolbarTooltipEdge,
                selectionCustomColor: $selectionCustomColor,
                onEditShapeLabel: { targetId, label in
                    shapeLabelTargetId = targetId
                    shapeLabelText = label
                    showShapeLabelPrompt = true
                },
                onEditImageCaption: { caption in
                    imageCaptionText = caption
                    showImageCaptionPrompt = true
                }
            )
            .onGeometryChange(for: CGSize.self) { proxy in
                proxy.size
            } action: { newSize in
                if newSize.width > 10, newSize.height > 10,
                   abs(newSize.width - selectionPillSize.width) > 1 || abs(newSize.height - selectionPillSize.height) > 1 {
                    selectionPillSize = newSize
                }
            }
            .position(x: clampedX, y: clampedY)
            .zIndex(28)
            .transition(.opacity.combined(with: .scale(scale: 0.96)))
        }
    }

    @ViewBuilder
    private var pdfJumpHistoryOverlay: some View {
        if model.isPDFMode,
           model.showPDFJumpHistoryPill,
           model.canGoBackPDFHistory || model.canGoForwardPDFHistory {
            VStack {
                Spacer()
                HStack {
                    Spacer()
                    PDFReturnPillView(model: model)
                        .padding(.bottom, model.appSettings.toolbarDockEdge == .bottom ? 80 : 20)
                    Spacer()
                }
            }
            .zIndex(30)
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }

    @ViewBuilder
    private var moreSidebarOverlay: some View {
        if showSettingsSidebar && !model.isPDFMode {
            let isToolbarShowing = model.isToolbarVisible && !model.isToolbarTucked
            let edge = model.appSettings.toolbarDockEdge
            #if os(iOS)
            let rightClearance: CGFloat = 82
            #else
            let rightClearance: CGFloat = 70
            #endif
            let trailingPad: CGFloat = (edge == .right && isToolbarShowing) ? rightClearance : 12
            let topPad: CGFloat = (edge == .top && isToolbarShowing && windowWidth < 960) ? 78 : 12
            let bottomPad: CGFloat = (edge == .bottom && isToolbarShowing && windowWidth < 960) ? 78 : 12
            let sidebarWidth: CGFloat = min(304, max(248, windowWidth - 28))

            ZStack(alignment: .trailing) {
                Color.black.opacity(0.001)
                    .contentShape(Rectangle())
                    .onTapGesture {
                        withAnimation(.spring(response: 0.28, dampingFraction: 0.88)) {
                            showSettingsSidebar = false
                        }
                    }

                ContentMoreSidebarView(
                    model: model,
                    onClose: {
                        withAnimation(.spring(response: 0.28, dampingFraction: 0.88)) {
                            showSettingsSidebar = false
                        }
                    },
                    onPerformAction: onPerformAction,
                    onCustomizeToolbar: onCustomizeToolbar
                )
                .frame(width: sidebarWidth)
                .frame(maxHeight: .infinity)
                .liquidGlassSurface(cornerRadius: 20)
                .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
                .padding(.top, topPad)
                .padding(.bottom, bottomPad)
                .padding(.trailing, trailingPad)
                .transition(.move(edge: .trailing).combined(with: .opacity))
            }
            .zIndex(35)
        }
    }

    @ViewBuilder
    private var deleteMenuOverlay: some View {
        if model.showDeleteMenu {
            HStack(spacing: 4) {
                if !model.hasSelectedItems {
                    Button(action: { model.paste(); model.showDeleteMenu = false }) {
                        Label("Paste", systemImage: "doc.on.clipboard")
                            .font(.callout)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 8)
                    }
                    .buttonStyle(.plain)
                } else {
                    Button(action: { model.copySelected(); model.showDeleteMenu = false }) {
                        Label("Copy", systemImage: "doc.on.doc")
                            .font(.callout)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                    }
                    .buttonStyle(.plain)
                    if model.canPasteFromRadialMenu {
                        Button(action: { model.paste(); model.showDeleteMenu = false }) {
                            Label("Paste", systemImage: "doc.on.clipboard")
                                .font(.callout)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 8)
                        }
                        .buttonStyle(.plain)
                    }
                    if !model.selectedImageIds.isEmpty {
                        Button(action: { model.resizeSelectedImages(by: 0.8); model.showDeleteMenu = false }) {
                            Image(systemName: "minus.magnifyingglass")
                                .font(.callout)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 8)
                        }
                        .buttonStyle(.plain)
                        Button(action: { model.resizeSelectedImages(by: 1.25); model.showDeleteMenu = false }) {
                            Image(systemName: "plus.magnifyingglass")
                                .font(.callout)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 8)
                        }
                        .buttonStyle(.plain)
                    }
                    Button(role: .destructive) {
                        model.deleteSelected()
                        model.showDeleteMenu = false
                    } label: {
                        Label("Delete", systemImage: "trash")
                            .font(.callout)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                    }
                    .buttonStyle(.plain)
                }
            }
            .liquidGlassCapsule()
            .position(model.deleteMenuLocation)
            .transition(.opacity.combined(with: .scale(scale: 0.9)))
            .onTapGesture { }
        }
    }

    @ViewBuilder
    private var pdfSignatureBannerOverlay: some View {
        if model.isPDFMode && model.pdfSignatureReport.hasSignatures && !model.isPDFSignatureBannerDismissed {
            VStack {
                if model.appSettings.toolbarDockEdge != .bottom {
                    Spacer()
                }
                PDFDigitalSignatureBannerView(
                    report: model.pdfSignatureReport,
                    onInspectSignatures: {
                        model.openPDFInspector(tab: .signatures)
                    },
                    onSignPDF: {
                        model.showPDFDigitalSignSheet = true
                    },
                    onDismiss: {
                        withAnimation(.easeOut(duration: 0.18)) {
                            model.isPDFSignatureBannerDismissed = true
                        }
                    }
                )
                .padding(.horizontal, 16)
                .padding(model.appSettings.toolbarDockEdge == .bottom ? .top : .bottom, 16)
                if model.appSettings.toolbarDockEdge == .bottom {
                    Spacer()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .zIndex(28)
            .transition(.opacity.combined(with: .move(edge: model.appSettings.toolbarDockEdge == .bottom ? .top : .bottom)))
        }
    }

    @ViewBuilder
    private var pencilSqueezePaletteOverlay: some View {
        if model.showPencilSqueezePalette && (!model.isPDFMode || model.isPDFAnnotationMode) {
            let clampedPos = PencilSqueezePaletteView.clampedCenter(
                for: model.pencilSqueezePaletteLocation,
                in: CGSize(width: windowWidth, height: windowHeight)
            )
            PencilSqueezePaletteView(
                model: model,
                onOpenScenes: {
                    showScenes = true
                },
                onDismiss: {
                    withAnimation(.spring(response: 0.2, dampingFraction: 0.85)) {
                        model.dismissPencilSqueezePalette()
                    }
                }
            )
            .position(clampedPos)
            .zIndex(32)
            .transition(.opacity.combined(with: .scale(scale: 0.88)))
        }
    }

    @ViewBuilder
    private var pdfFeatureOverlays: some View {
        let _ = model.imageOverlayRevision
        if model.isPDFMode,
           !model.isDraggingPDFTextSelection,
           let pdf = model.pdfDocument,
           let textSel = model.activePDFTextSelection,
           !textSel.text.isEmpty {
            let safeScale = max(model.currentViewportScale, 0.01)
            let pr = pdf.pageRect(at: textSel.pageIndex)
            let selScreenRect: CGRect = {
                var minX = CGFloat.infinity
                var minY = CGFloat.infinity
                var maxX = -CGFloat.infinity
                var maxY = -CGFloat.infinity
                for nr in textSel.rects {
                    let cx = pr.minX + CGFloat(nr.x) * pr.width
                    let cy = pr.minY + CGFloat(nr.y) * pr.height
                    let cw = CGFloat(nr.width) * pr.width
                    let ch = CGFloat(nr.height) * pr.height
                    let sx = cx * safeScale + model.currentViewportOffset.width
                    let sy = cy * safeScale + model.currentViewportOffset.height
                    minX = min(minX, sx)
                    minY = min(minY, sy)
                    maxX = max(maxX, sx + cw * safeScale)
                    maxY = max(maxY, sy + ch * safeScale)
                }
                guard minX.isFinite, minY.isFinite else {
                    return CGRect(x: windowWidth / 2 - 40, y: windowHeight / 2 - 12, width: 80, height: 24)
                }
                return CGRect(x: minX, y: minY, width: max(1, maxX - minX), height: max(1, maxY - minY))
            }()
            let popoverHalfW: CGFloat = 215
            let popoverHalfH: CGFloat = 24
            let clampedX = min(
                max(selScreenRect.midX, popoverHalfW + 14),
                max(popoverHalfW + 14, windowWidth - popoverHalfW - 14)
            )
            let showBelow = selScreenRect.minY < (popoverHalfH * 2 + 16)
            let rawY = showBelow
                ? selScreenRect.maxY + popoverHalfH + 10
                : selScreenRect.minY - popoverHalfH - 10
            let clampedY = min(
                max(rawY, popoverHalfH + 10),
                max(popoverHalfH + 10, windowHeight - popoverHalfH - 12)
            )
            PDFTextSelectionPopoverView(
                selectedText: textSel.text,
                onLookUp: onLookUpTerm,
                onCreateMarkup: { kind, color in
                    model.addPDFTextMarkup(
                        pageIndex: textSel.pageIndex,
                        kind: kind,
                        rects: textSel.rects,
                        color: color,
                        quotedText: textSel.text
                    )
                },
                onDismiss: { model.activePDFTextSelection = nil }
            )
            .position(x: clampedX, y: clampedY)
            .zIndex(40)
            .transition(.opacity.combined(with: .scale(scale: 0.94)))
        }

        if model.isPDFMode,
           let activeNoteId = model.activePDFStickyNoteId,
           let activeNote = model.pdfDocument?.stickyNotes.first(where: { $0.id == activeNoteId }) {
            VStack {
                Spacer()
                PDFStickyNotePopoverView(
                    note: activeNote,
                    onUpdate: { updated in model.updatePDFStickyNote(updated) },
                    onDelete: { model.deletePDFStickyNote(id: activeNote.id) },
                    onDismiss: { model.activePDFStickyNoteId = nil }
                )
                .padding(.bottom, model.appSettings.toolbarDockEdge == .bottom ? 84 : 26)
            }
            .zIndex(36)
            .transition(.opacity.combined(with: .scale(scale: 0.94)))
        }

        if model.isPDFMode, let pdf = model.pdfDocument, !model.pdfFormWidgets.isEmpty, !model.isPDFAnnotationMode {
            let safeScale = max(model.currentViewportScale, 0.01)
            let visRect = CGRect(
                x: -model.currentViewportOffset.width / safeScale,
                y: -model.currentViewportOffset.height / safeScale,
                width: max(windowWidth, 1) / safeScale,
                height: max(windowHeight, 1) / safeScale
            )
            let visiblePages = pdf.visiblePageIndices(in: visRect, activeSinglePage: model.currentPDFPageIndex)
            PDFFormOverlayView(
                pdfDocument: pdf,
                widgets: model.pdfFormWidgets,
                storedFields: pdf.formFields,
                visiblePageIndices: visiblePages,
                viewportOffset: model.currentViewportOffset,
                viewportScale: safeScale,
                isInteractive: true,
                onUpdateField: { field in model.updatePDFFormField(field) }
            )
            .zIndex(18)
        }
    }
}

private struct ToolbarUntuckPill: View {
    let dockEdge: ToolbarDockEdge
    let isDark: Bool
    let avoidLeftSidebarPill: Bool
    let activeToolIcon: String
    let activeToolColor: Color?
    let eraserFiltered: Bool
    let onUntuck: () -> Void
    @State private var isHovering: Bool = false

    private var chevronName: String {
        switch dockEdge {
        case .top: return "chevron.down"
        case .bottom: return "chevron.up"
        case .left: return "chevron.right"
        case .right: return "chevron.left"
        }
    }

    private var tabShape: UnevenRoundedRectangle {
        let r: CGFloat = 10
        switch dockEdge {
        case .top:
            return UnevenRoundedRectangle(topLeadingRadius: 0, bottomLeadingRadius: r, bottomTrailingRadius: r, topTrailingRadius: 0)
        case .bottom:
            return UnevenRoundedRectangle(topLeadingRadius: r, bottomLeadingRadius: 0, bottomTrailingRadius: 0, topTrailingRadius: r)
        case .left:
            return UnevenRoundedRectangle(topLeadingRadius: 0, bottomLeadingRadius: 0, bottomTrailingRadius: r, topTrailingRadius: r)
        case .right:
            return UnevenRoundedRectangle(topLeadingRadius: r, bottomLeadingRadius: r, bottomTrailingRadius: 0, topTrailingRadius: 0)
        }
    }

    private var tabWidth: CGFloat {
        #if os(iOS)
        let short: CGFloat = isHovering ? 30 : 28
        let long: CGFloat = 78
        #else
        let short: CGFloat = isHovering ? 26 : 24
        let long: CGFloat = 68
        #endif
        return dockEdge.isVertical ? short : long
    }

    private var tabHeight: CGFloat {
        #if os(iOS)
        let short: CGFloat = isHovering ? 30 : 28
        let long: CGFloat = 78
        #else
        let short: CGFloat = isHovering ? 26 : 24
        let long: CGFloat = 68
        #endif
        return dockEdge.isVertical ? long : short
    }

    private var pillButton: some View {
        let layout = dockEdge.isVertical
            ? AnyLayout(VStackLayout(spacing: 4))
            : AnyLayout(HStackLayout(spacing: 5))
        return Button(action: onUntuck) {
            layout {
                ZStack(alignment: .topTrailing) {
                    Image(systemName: activeToolIcon)
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundColor(activeToolColor ?? .primary)
                    if eraserFiltered {
                        Circle()
                            .fill(Color.orange)
                            .frame(width: 5, height: 5)
                            .offset(x: 2, y: -1)
                    }
                }
                Image(systemName: chevronName)
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundColor(isHovering ? .primary : .secondary)
            }
            .frame(width: tabWidth, height: tabHeight)
            .liquidGlassShape(tabShape, interactive: true)
            .contentShape(tabShape)
            .pencilHoverEffect(shape: tabShape)
            .shadow(color: .black.opacity(isDark ? 0.35 : 0.14), radius: 6, y: 2)
        }
        .buttonStyle(.plain)
        .animation(.easeOut(duration: 0.12), value: isHovering)
        .onHover { isHovering = $0 }
        .simultaneousGesture(
            DragGesture(minimumDistance: 10)
                .onEnded { value in
                    let dx = value.translation.width
                    let dy = value.translation.height
                    let shouldUntuck: Bool
                    switch dockEdge {
                    case .top: shouldUntuck = dy >= 14
                    case .bottom: shouldUntuck = dy <= -14
                    case .left: shouldUntuck = dx >= 14
                    case .right: shouldUntuck = dx <= -14
                    }
                    if shouldUntuck {
                        onUntuck()
                    }
                }
        )
        .help("Show Toolbar")
        .accessibilityLabel("Show Toolbar")
        .pointingHand()
    }

    var body: some View {
        switch dockEdge {
        case .top:
            VStack(spacing: 0) {
                pillButton
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .bottom:
            VStack(spacing: 0) {
                Spacer(minLength: 0)
                pillButton
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .left:
            HStack(spacing: 0) {
                pillButton
                    .offset(y: avoidLeftSidebarPill ? -64 : 0)
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .right:
            HStack(spacing: 0) {
                Spacer(minLength: 0)
                pillButton
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

/// Isolated zoom HUD leaf view so high-frequency pinch/wheel updates never invalidate `ContentView.body`.
private struct ZoomIndicatorOverlayView: View {
    var model: DrawingModel
    @State private var showZoomPill = false
    @State private var zoomHideWorkItem: DispatchWorkItem?

    var body: some View {
        ZStack {
            if showZoomPill && model.appSettings.showZoomIndicator && !model.showWelcome && (model.isToolbarVisible || model.isToolbarTucked) {
                VStack {
                    Spacer()
                    HStack {
                        Spacer()
                        zoomIndicatorPill
                            .padding(.trailing, 16)
                            .padding(.bottom, (model.appSettings.toolbarDockEdge == .bottom && !model.isToolbarTucked) ? 76 : 16)
                    }
                }
                .transition(.opacity)
            }
        }
        .onChange(of: model.zoomDisplayScale) { _, _ in
            triggerZoomHUD()
        }
        .onChange(of: model.zoomHUDTriggerCount) { _, _ in
            triggerZoomHUD()
        }
        .onChange(of: model.appSettings.showZoomIndicator) { _, isEnabled in
            if !isEnabled {
                zoomHideWorkItem?.cancel()
                zoomHideWorkItem = nil
                showZoomPill = false
            }
        }
        .onDisappear {
            zoomHideWorkItem?.cancel()
            zoomHideWorkItem = nil
        }
    }

    private func triggerZoomHUD() {
        guard model.appSettings.showZoomIndicator else {
            zoomHideWorkItem?.cancel()
            zoomHideWorkItem = nil
            if showZoomPill {
                showZoomPill = false
            }
            return
        }
        if !showZoomPill {
            withAnimation(.easeOut(duration: 0.12)) { showZoomPill = true }
        }
        zoomHideWorkItem?.cancel()
        let item = DispatchWorkItem {
            withAnimation(.easeOut(duration: 0.18)) { showZoomPill = false }
        }
        zoomHideWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.2, execute: item)
    }

    private var zoomIndicatorPill: some View {
        let isZoomLocked = model.isCanvasZoomLocked
        let zoomPct = Int((model.zoomDisplayScale * 100).rounded())
        return HStack(spacing: 4) {
            Button(action: {
                guard !isZoomLocked else { return }
                model.needsResetZoom = true
            }) {
                Text("\(zoomPct)%")
                    .font(.system(size: 12, weight: .semibold).monospacedDigit())
                    .frame(minWidth: 44, alignment: .center)
                    .contentTransition(.identity)
                    .transaction { $0.animation = nil }
                    .padding(.horizontal, 6)
                    .padding(.vertical, 5)
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .disabled(isZoomLocked)
            .opacity(isZoomLocked ? 0.42 : 1.0)
            .help(isZoomLocked ? "Zoom is locked (⌘L to unlock)" : "Reset Zoom to 100%")
            .pointingHand()

            ToolbarHoverTracker { isHovered in
                Button(action: {
                    model.toggleZoomLock()
                }) {
                    Image(systemName: isZoomLocked ? "lock.fill" : "lock.open")
                        .font(.system(size: 11, weight: .semibold))
                        .frame(width: 26, height: 26)
                        .background(
                            isZoomLocked
                                ? Color.accentColor.opacity(0.18)
                                : (isHovered ? Color.primary.opacity(0.12) : .clear)
                        )
                        .foregroundColor(isZoomLocked ? .accentColor : .primary)
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                        .pencilHoverEffect()
                }
                .buttonStyle(.plain)
                .help(isZoomLocked ? "Unlock Zoom (⌘L)" : "Lock Zoom (⌘L)")
                .accessibilityLabel(isZoomLocked ? "Unlock Zoom" : "Lock Zoom")
                .pointingHand()
            }

            Divider().frame(height: 16)

            Button(action: {
                guard !isZoomLocked else { return }
                model.needsFitToContent = true
            }) {
                Image(systemName: "arrow.up.left.and.arrow.down.right")
                    .font(.system(size: 11, weight: .semibold))
                    .frame(width: 26, height: 26)
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .disabled(isZoomLocked)
            .opacity(isZoomLocked ? 0.42 : 1.0)
            .help(isZoomLocked ? "Zoom is locked (⌘L to unlock)" : (model.isPDFMode ? "Fit Page" : "Fit All Content"))
            .pointingHand()
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .liquidGlassCapsule()
        .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
    }
}
