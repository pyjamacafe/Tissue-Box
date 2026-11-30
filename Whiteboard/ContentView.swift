import SwiftUI
import UniformTypeIdentifiers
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
    @Environment(\.preferredPencilSqueezeAction) private var preferredPencilSqueezeAction
    @Environment(\.preferredPencilDoubleTapAction) private var preferredPencilDoubleTapAction
    @State private var hoveredTool: String?
    @State private var settingsTool: Tool?
    @State private var showSettings: Bool = false
    @State private var showScenes: Bool = false
    @State private var isCustomizingToolbar: Bool = false
    @State private var toolbarDropTargeted: Bool = false
    @State private var trayDropTargeted: Bool = false
    @State private var renamingSceneId: UUID?
    @State private var renameSceneText: String = ""
    @State private var showImporter = false
    @State private var showImageImporter = false
    #if os(iOS)
    @State private var showPhotosPicker = false
    @State private var selectedPhotoItems: [PhotosPickerItem] = []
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
    @State private var showZoomPill = false
    @State private var zoomHideWorkItem: DispatchWorkItem?
    @State private var exportFormat: ExportFormat = .wb
    @State private var exportSceneTarget: CanvasScene? = nil
    @State private var exportData: Data?
    @State private var exportName = "Untitled"
    @State private var exportType: UTType = .data

    enum ExportFormat: String { case wb, png, jpeg, pdf, scenesPDF, singleScenePDF }

    private var canvasWindowTitle: String {
        if let id = model.currentBoardId,
           let board = model.boards.first(where: { $0.id == id }) {
            return "Tissue | \(board.name)"
        }
        return "Tissue"
    }

    var body: some View {
        @Bindable var model = model
        let content = Group {
            if model.showWelcome {
                WelcomeView(model: model, onStart: { model.showWelcome = false })
            } else {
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
                        showSettings = false
                        showScenes = false
                        isCustomizingToolbar = false
                        model.dismissPencilSqueezePalette()
                    })
                    .ignoresSafeArea()
                    .onPencilDoubleTap { value in
                        handlePencilDoubleTap(value)
                    }
                    .onPencilSqueeze { phase in
                        handlePencilSqueeze(phase)
                    }

                    dockedToolbarOverlay

                    // Floating Text Editing Bar directly above the active textbox (only while editing)
                    if model.isEditingText && model.editingTextScreenRect != .zero {
                        let rect = model.editingTextScreenRect
                        let barHalfW: CGFloat = 175
                        let barHalfH: CGFloat = 42
                        let clampedX = min(
                            max(rect.midX, barHalfW + 12),
                            max(barHalfW + 12, windowWidth - barHalfW - 12)
                        )
                        let showBelow = rect.minY < (barHalfH * 2 + 26)
                        let rawY = showBelow
                            ? rect.maxY + barHalfH + 12
                            : rect.minY - barHalfH - 12
                        let clampedY = min(
                            max(rawY, barHalfH + 12),
                            max(barHalfH + 12, windowHeight - barHalfH - 12)
                        )
                        ToolSettingsView(model: model, tool: .text)
                            .onTapGesture { }
                            .position(x: clampedX, y: clampedY)
                            .zIndex(30)
                            .transition(.opacity.combined(with: .scale(scale: 0.96)))
                    }

                    // Floating Image Options Bar directly above the selected imported image(s)
                    if let imgRect = selectedImageOverlayRect {
                        let pillHalfW: CGFloat = 185
                        let pillHalfH: CGFloat = 22
                        let clampedX = min(
                            max(imgRect.midX, pillHalfW + 12),
                            max(pillHalfW + 12, windowWidth - pillHalfW - 12)
                        )
                        // Leave vertical clearance above image for the rotation handle (~30pt)
                        let showBelow = imgRect.minY < (pillHalfH * 2 + 56)
                        let rawY = showBelow
                            ? imgRect.maxY + pillHalfH + 14
                            : imgRect.minY - pillHalfH - 38
                        let clampedY = min(
                            max(rawY, pillHalfH + 12),
                            max(pillHalfH + 12, windowHeight - pillHalfH - 12)
                        )
                        selectionActionPill
                            .position(x: clampedX, y: clampedY)
                            .zIndex(28)
                            .transition(.opacity.combined(with: .scale(scale: 0.96)))
                    }

                    // Collapsible PDF Sidebar (Table of Contents & Pages)
                    if model.isPDFMode && model.showPDFSidebar {
                        HStack(spacing: 0) {
                            PDFSidebarView(model: model)
                                .padding(.leading, model.appSettings.toolbarDockEdge == .left ? 76 : 14)
                                .padding(.top, model.appSettings.toolbarDockEdge == .top ? 76 : 16)
                                .padding(.bottom, model.appSettings.toolbarDockEdge == .bottom ? 76 : 16)
                            Spacer()
                        }
                        .zIndex(29)
                        .transition(.move(edge: .leading).combined(with: .opacity))
                    }

                    // Floating PDF Return Pill ("↩ Back to p. X" / "↪ Forward to p. Y")
                    if model.isPDFMode, let returnPill = model.pdfReturnPill {
                        VStack {
                            Spacer()
                            HStack {
                                Spacer()
                                PDFReturnPillView(model: model, pill: returnPill)
                                    .padding(.bottom, model.appSettings.toolbarDockEdge == .bottom ? 80 : 20)
                                Spacer()
                            }
                        }
                        .zIndex(30)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                    }

                    // Quick "Go to Page / Section" Palette (⌘G)
                    if model.isPDFMode && model.showPDFGoToPage {
                        PDFGoToPageOverlay(model: model)
                            .zIndex(45)
                            .transition(.opacity)
                    }

                    // Transient Zoom Indicator + Fit-to-Content pill (bottom-trailing)
                    if showZoomPill && model.isToolbarVisible {
                        VStack {
                            Spacer()
                            HStack {
                                Spacer()
                                zoomIndicatorPill
                                    .padding(.trailing, 16)
                                    .padding(.bottom, model.appSettings.toolbarDockEdge == .bottom ? 76 : 16)
                            }
                        }
                        .transition(.opacity.combined(with: .scale(scale: 0.92)))
                    }

                    #if os(iOS) && !targetEnvironment(macCatalyst)
                    if showSettingsSidebar {
                        HStack(spacing: 0) {
                            Color.black.opacity(0.001)
                                .contentShape(Rectangle())
                                .onTapGesture { showSettingsSidebar = false }
                            settingsSidebarContent
                                .frame(width: 300)
                                .clipShape(RoundedRectangle(cornerRadius: 20))
                                .liquidGlassSurface(cornerRadius: 20)
                                .padding(12)
                        }
                        .ignoresSafeArea()
                        .transition(.move(edge: .trailing))
                        .animation(.easeOut(duration: 0.25), value: showSettingsSidebar)
                    }
                    #endif

                    if model.showDeleteMenu {
                        HStack(spacing: 4) {
                            if !model.hasSelectedItems {
                                // Nothing selected — offer Paste
                                Button(action: { model.paste(); model.showDeleteMenu = false }) {
                                    Label("Paste", systemImage: "doc.on.clipboard")
                                        .font(.callout)
                                        .padding(.horizontal, 16)
                                        .padding(.vertical, 8)
                                }
                                .buttonStyle(.plain)
                            } else {
                                // Something selected — offer Copy and Delete
                                Button(action: { model.copySelected(); model.showDeleteMenu = false }) {
                                    Label("Copy", systemImage: "doc.on.doc")
                                        .font(.callout)
                                        .padding(.horizontal, 12)
                                        .padding(.vertical, 8)
                                }
                                .buttonStyle(.plain)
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
                        .onTapGesture { }  // prevent pass-through
                    }

                    // Freeform-style Floating Pencil Squeeze Ribbon Palette (iPadOS + macOS Sidecar)
                    if model.showPencilSqueezePalette {
                        let clampedPos = PencilSqueezePaletteView.clampedCenter(
                            for: model.pencilSqueezePaletteLocation,
                            in: CGSize(width: windowWidth, height: windowHeight)
                        )
                        PencilSqueezePaletteView(model: model) {
                            withAnimation(.spring(response: 0.2, dampingFraction: 0.85)) {
                                model.dismissPencilSqueezePalette()
                            }
                        }
                        .position(clampedPos)
                        .zIndex(32)
                        .transition(.opacity.combined(with: .scale(scale: 0.88)))
                    }
                }
                .animation(.spring(response: 0.22, dampingFraction: 0.82), value: model.showPencilSqueezePalette)
                .navigationTitle(canvasWindowTitle)
                .onAppear {
                    model.notifyEnteredCanvasForWalkthrough()
                }
                .overlayPreferenceValue(WalkthroughAnchorKey.self) { anchors in
                    if model.showCanvasWalkthrough {
                        WalkthroughOverlayView(mode: .canvas, model: model, anchors: anchors)
                    }
                }
                .onDrop(of: [.image, .fileURL], isTargeted: nil) { providers in
                    handleImageDrop(providers: providers)
                }
            }
        }

        return content
            .preferredColorScheme(model.appSettings.preferredColorScheme)
            .onChange(of: systemColorScheme) { _, newScheme in
                if model.appSettings.themeMode == .system {
                    model.updateSystemDarkMode(newScheme == .dark)
                }
            }
            .onAppear {
                model.updateSystemDarkMode(AppSettings.detectSystemIsDark())
            }
            #if os(iOS) && !targetEnvironment(macCatalyst)
            .statusBarHidden()
            #endif
            .onChange(of: scenePhase) { _, newPhase in
                if newPhase != .active {
                    model.flushAutoSave()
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
            #if os(iOS)
            .background(shortcutButtons)
            #endif
            .fileExporter(isPresented: $showingExporter, document: ExportDocument(data: exportData ?? Data()), contentType: exportType, defaultFilename: exportName) { result in
                if case .failure(let error) = result {
                    model.lastErrorMessage = "Export failed: \(error.localizedDescription)"
                }
            }
            .fileImporter(
                isPresented: $showImporter,
                allowedContentTypes: [ExportDocument.wbType, .pdf, .json, .data, .item]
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
            #endif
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
            #if os(macOS)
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
            #endif
            .animation(.easeOut(duration: 0.15), value: model.showDeleteMenu)
            .confirmationDialog("Clear Canvas?", isPresented: $model.showClearConfirmation, titleVisibility: .visible) {
                Button("Clear", role: .destructive) { model.clear() }
                Button("Cancel", role: .cancel) { }
            } message: {
                Text("This will permanently delete all strokes and images.")
            }
            .onChange(of: model.currentTool) { _, newTool in
                if newTool == .select {
                    settingsTool = nil
                } else if !model.pinnedToolbarItems.contains(where: { $0.associatedTool == newTool }) {
                    settingsTool = newTool
                } else if settingsTool != newTool {
                    settingsTool = model.appSettings.revealSettingsOnSingleTap ? newTool : nil
                }
            }
            .onChange(of: model.zoomDisplayScale) { _, _ in
                withAnimation(.easeOut(duration: 0.16)) { showZoomPill = true }
                zoomHideWorkItem?.cancel()
                let item = DispatchWorkItem {
                    withAnimation(.easeOut(duration: 0.25)) { showZoomPill = false }
                }
                zoomHideWorkItem = item
                DispatchQueue.main.asyncAfter(deadline: .now() + 2.0, execute: item)
            }
            .alert("Rename Tissue", isPresented: $showRenameTissue) {
                TextField("Tissue name", text: $renameTissueText)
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
            .onChange(of: model.editingShapeLabelId) { _, newId in
                guard let id = newId,
                      let shape = model.shapes.first(where: { $0.id == id }) else { return }
                shapeLabelTargetId = id
                shapeLabelText = shape.label ?? ""
                showShapeLabelPrompt = true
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

    private var activeShapeLabelForPrompt: String {
        if let id = shapeLabelTargetId,
           let shape = model.shapes.first(where: { $0.id == id }) {
            return shape.label ?? ""
        }
        return model.selectedShapeLabel
    }

    private var shortcutButtons: some View {
        VStack(spacing: 0) {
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
                if model.isEditingText {
                    model.commitTextEditing()
                } else if model.currentTool == .select {
                    model.clearLassoSelection()
                }
            }
            .keyboardShortcut(.escape, modifiers: [])
            Button("") { model.selectTool(.shape) }
                .keyboardShortcut("r", modifiers: [])
            Button("") { model.selectTool(.text) }
                .keyboardShortcut("t", modifiers: [])
            Button("") { model.copySelected() }
                .keyboardShortcut("c", modifiers: .command)
            Button("") { model.paste() }
                .keyboardShortcut("v", modifiers: .command)
            Button("") { model.save() }
                .keyboardShortcut("s", modifiers: .command)
            Button("") { showImporter = true }
                .keyboardShortcut("o", modifiers: .command)
            Button("") { model.closeBoard() }
                .keyboardShortcut("w", modifiers: .command)
            Button("") {
                if !model.showWelcome && !model.isEditingText && !showRenameTissue && !showImageCaptionPrompt && !showShapeLabelPrompt && !model.showHelp && !model.showAbout && !model.showSettingsSheet {
                    model.closeBoard()
                }
            }
            .keyboardShortcut("h", modifiers: [])
            Button("") {
                if !model.showWelcome && !model.isEditingText && !model.isPDFMode && !showRenameTissue && !showImageCaptionPrompt && !showShapeLabelPrompt && !model.showHelp && !model.showAbout && !model.showSettingsSheet {
                    model.cycleCanvasBackground()
                }
            }
            .keyboardShortcut("b", modifiers: [])
            Button("") { showImageImporter = true }
                .keyboardShortcut("i", modifiers: .command)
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
            Button("") {
                if model.isPDFMode && !model.showWelcome {
                    withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                        model.showPDFSidebar.toggle()
                    }
                }
            }
                .keyboardShortcut("\\", modifiers: .command)
            Button("") {
                if model.isPDFMode && !model.showWelcome {
                    model.showPDFGoToPage.toggle()
                }
            }
                .keyboardShortcut("g", modifiers: .command)
            Button("") {
                if model.isPDFMode && !model.showWelcome {
                    model.goBackPDFHistory()
                }
            }
                .keyboardShortcut("[", modifiers: .command)
            Button("") {
                if model.isPDFMode && !model.showWelcome {
                    model.goForwardPDFHistory()
                }
            }
                .keyboardShortcut("]", modifiers: .command)
            Button("") {
                if model.isPDFMode && !model.showWelcome {
                    model.togglePDFZoomLock()
                }
            }
                .keyboardShortcut("l", modifiers: .command)
            Button("") {
                let prior = model.currentTool
                model.selectTool(.eraser)
                switch prior {
                case .pen: model.eraserSettings.eraseTarget = .pen
                case .sharpie: model.eraserSettings.eraseTarget = .sharpie
                case .fill: model.eraserSettings.eraseTarget = .fill
                default: model.eraserSettings.eraseTarget = .all
                }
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
        }
        .hidden()
        .frame(width: 0, height: 0)
    }
    private func toolColor(_ tool: Tool) -> Color {
        switch tool {
        case .pen: return model.penColor
        case .sharpie: return model.sharpieColor
        case .fill: return model.fillColor
        case .shape: return model.shapeColor
        case .text: return model.textColor
        default: return Color.accentColor
        }
    }

    private func contrastingColor(for color: Color) -> Color {
        #if os(iOS)
        let uiColor = UIColor(color)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard uiColor.getRed(&r, green: &g, blue: &b, alpha: &a) else { return .white }
        let luminance = 0.299 * r + 0.587 * g + 0.114 * b
        return luminance > 0.6 ? .black : .white
        #else
        let nsColor = NSColor(color)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard let converted = nsColor.usingColorSpace(.sRGB) else { return .white }
        converted.getRed(&r, green: &g, blue: &b, alpha: &a)
        let luminance = 0.299 * r + 0.587 * g + 0.114 * b
        return luminance > 0.6 ? .black : .white
        #endif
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

    private func toolTooltipInfo(for tool: Tool) -> (name: String, shortcut: String) {
        switch tool {
        case .pen: return ("Pen", "P")
        case .sharpie: return ("Sharpie", "S")
        case .fill: return ("Fill", "F")
        case .shape: return ("Shapes", "R")
        case .text: return ("Text", "T")
        case .eraser: return ("Eraser", "E")
        case .select: return ("Select", "⇧S")
        }
    }

    private func toolButton(systemName: String, tool: Tool) -> some View {
        let isSelected = model.currentTool == tool
        let isHovered = hoveredTool == systemName
        let bg: Color = isSelected ? toolColor(tool) : isHovered ? Color.primary.opacity(0.12) : .clear
        let fg: Color = isSelected ? contrastingColor(for: bg) : isHovered ? .primary : .secondary
        let tip = toolTooltipInfo(for: tool)
        return Button(action: {}) {
            Image(systemName: systemName)
                .font(toolbarIconFont)
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .frame(minWidth: toolbarBtnMinW, minHeight: toolbarBtnMinH)
                .background(bg)
                .foregroundColor(fg)
                .clipShape(Capsule())
                .contentShape(Capsule())
                .scaleEffect(isHovered ? 1.07 : 1.0)
                .animation(.easeOut(duration: 0.12), value: isHovered)
                .pencilHoverEffect()
        }
        .onHover { hovering in
            hoveredTool = hovering ? systemName : nil
        }
        .fastTooltip(tip.name, shortcut: tip.shortcut, edge: toolbarTooltipEdge)
        .pointingHand()
        .highPriorityGesture(
            TapGesture().onEnded {
                let wasSelected = (model.currentTool == tool)
                showSettings = false
                let hasSubOptions = (tool != .select && tool != .text)
                if wasSelected {
                    settingsTool = (settingsTool == tool || !hasSubOptions) ? nil : tool
                } else {
                    model.selectTool(tool)
                    settingsTool = (model.appSettings.revealSettingsOnSingleTap && hasSubOptions) ? tool : nil
                }
            }
        )
    }

    private var hasActiveSelection: Bool {
        model.hasSelectedItems
    }

    private var selectedImageOverlayRect: CGRect? {
        _ = model.imageOverlayRevision
        guard model.isToolbarVisible,
              !isCustomizingToolbar,
              model.currentTool == .select,
              model.isImageOnlySelection,
              !model.isEditingText else { return nil }
        let safeScale = max(model.currentViewportScale, 0.01)
        let offset = model.currentViewportOffset
        var minX = CGFloat.infinity
        var minY = CGFloat.infinity
        var maxX = -CGFloat.infinity
        var maxY = -CGFloat.infinity
        for img in model.placedImages where model.selectedImageIds.contains(img.id) {
            let box = img.rotatedBoundingBox()
            minX = min(minX, box.minX * safeScale + offset.width)
            minY = min(minY, box.minY * safeScale + offset.height)
            maxX = max(maxX, box.maxX * safeScale + offset.width)
            maxY = max(maxY, box.maxY * safeScale + offset.height)
        }
        guard minX.isFinite, minY.isFinite else { return nil }
        return CGRect(x: minX, y: minY, width: max(0, maxX - minX), height: max(0, maxY - minY))
    }

    @ViewBuilder
    private var dockedToolbarOverlay: some View {
        let edge = model.appSettings.toolbarDockEdge
        let secondaryLayout = edge.isVertical
            ? AnyLayout(HStackLayout(alignment: .top, spacing: 8))
            : AnyLayout(VStackLayout(spacing: 6))
        let secondaryPanel: some View = secondaryLayout {
            if model.isToolbarVisible && model.isPDFMode && model.isPDFAnnotationMode && !isCustomizingToolbar {
                pdfAnnotationSubBar
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))
            }
            if model.isToolbarVisible && isCustomizingToolbar {
                customizeToolbarTray
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))
            } else if model.isToolbarVisible && model.currentTool == .select && hasActiveSelection && !model.isImageOnlySelection && !model.isEditingText {
                selectionActionPill
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))
            } else if model.isToolbarVisible, (!model.isPDFMode || model.isPDFAnnotationMode), let tool = settingsTool, tool != .select, tool != .text {
                ToolSettingsView(model: model, tool: tool)
                    .onTapGesture { }
            }
        }

        switch edge {
        case .top:
            VStack(spacing: 6) {
                if model.isToolbarVisible { toolbar }
                secondaryPanel
                Spacer()
            }
            .padding(.top, 12)
        case .bottom:
            VStack(spacing: 6) {
                Spacer()
                secondaryPanel
                if model.isToolbarVisible { toolbar }
            }
            .padding(.bottom, 14)
        case .left:
            HStack(alignment: .center, spacing: 8) {
                if model.isToolbarVisible { toolbar }
                VStack {
                    secondaryPanel
                    Spacer()
                }
                .padding(.top, 12)
                Spacer()
            }
            .padding(.leading, 12)
        case .right:
            HStack(alignment: .center, spacing: 8) {
                Spacer()
                VStack {
                    secondaryPanel
                    Spacer()
                }
                .padding(.top, 12)
                if model.isToolbarVisible { toolbar }
            }
            .padding(.trailing, 12)
        }
    }

    private var zoomIndicatorPill: some View {
        HStack(spacing: 6) {
            Button(action: { model.needsResetZoom = true }) {
                Text("\(Int((model.zoomDisplayScale * 100).rounded()))%")
                    .font(.system(size: 12, weight: .semibold).monospacedDigit())
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .help("Reset Zoom to 100%")
            .pointingHand()

            Divider().frame(height: 16)

            Button(action: { model.needsFitToContent = true }) {
                Image(systemName: "arrow.up.left.and.arrow.down.right")
                    .font(.system(size: 11, weight: .semibold))
                    .frame(width: 26, height: 26)
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .help(model.isPDFMode ? "Fit Page" : "Fit All Content")
            .pointingHand()
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .liquidGlassCapsule()
        .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
    }

    private var selectionActionPill: some View {
        HStack(spacing: 6) {
            Button(action: { model.copySelected() }) {
                Image(systemName: "doc.on.doc")
                    .font(.system(size: 13))
                    .frame(width: 28, height: 28)
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .help("Copy Selection")
            .pointingHand()
            .pencilHoverEffect()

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

            if !model.selectedStrokeIds.isEmpty || !model.selectedFillIds.isEmpty || !model.selectedShapeIds.isEmpty || !model.selectedTextIds.isEmpty {
                Divider().frame(height: 18)
                HStack(spacing: 4) {
                    ForEach(Array(model.penPresets.prefix(6).enumerated()), id: \.offset) { idx, color in
                        Button(action: { model.recolorSelected(to: color, presetIndex: idx) }) {
                            Circle()
                                .fill(color)
                                .frame(width: 16, height: 16)
                                .overlay(Circle().stroke(Color.primary.opacity(0.25), lineWidth: 0.75))
                                .frame(width: 22, height: 22)
                                .contentShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .help("Recolor Selection")
                        .pointingHand()
                        .pencilHoverEffect()
                    }
                }
            }

            if model.hasSelectedConnectors {
                Divider().frame(height: 18)
                HStack(spacing: 3) {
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

                Divider().frame(height: 18)
                HStack(spacing: 3) {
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

            if let singleShape = model.selectedSingleShape {
                Divider().frame(height: 18)
                let hasLabel = !(singleShape.label ?? "").isEmpty
                Button(action: {
                    shapeLabelTargetId = singleShape.id
                    shapeLabelText = singleShape.label ?? ""
                    showShapeLabelPrompt = true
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
                Divider().frame(height: 18)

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
                    imageCaptionText = model.selectedImageCaption
                    showImageCaptionPrompt = true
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

            Divider().frame(height: 18)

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
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .liquidGlassCapsule()
        .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
        .onTapGesture { }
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
        return layout {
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
                    }
                }

                if !displayedPinned.isEmpty {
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
                    actionToolbarButton(for: .home)
                        .walkthroughAnchor(.canvasHomeMore)
                    settingsMenu
                        .walkthroughAnchor(.canvasHomeMore)
                }
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, isVertical ? toolbarPadV : toolbarPadH)
        .padding(.vertical, isVertical ? toolbarPadH : toolbarPadV)
        .liquidGlassCapsule()
        .defaultPointerOnContainer()
        .overlay(
            Capsule()
                .stroke(
                    isCustomizingToolbar ? (toolbarDropTargeted ? Color.accentColor : Color.accentColor.opacity(0.4)) : Color.clear,
                    lineWidth: toolbarDropTargeted ? 2 : 1
                )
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
        .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
    }

    @ViewBuilder
    private func toolbarItemView(for item: ToolbarItemID) -> some View {
        if let tool = item.associatedTool {
            if tool == .pen || tool == .sharpie || tool == .fill {
                toolButton(systemName: item.systemImage, tool: tool)
                    .walkthroughAnchor(.canvasDrawingTools)
            } else if tool == .select {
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

    // MARK: - Dedicated PDF Reader Toolbar & Floating Annotation Sub-Bar

    @ViewBuilder
    private func pdfReaderToolbarContent(isVertical: Bool) -> some View {
        let appearance = model.pdfDocument?.appearance ?? .original

        pdfPagesToolbarGroup

        Button(action: {
            showSettings = false
            model.showPDFGoToPage = true
        }) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13.5, weight: .semibold))
                .frame(width: toolbarNavBtnW + 6, height: toolbarBtnMinH)
                .background(hoveredTool == "pdfGoTo" ? Color.primary.opacity(0.14) : .clear)
                .foregroundColor(.primary)
                .clipShape(Capsule())
                .contentShape(Capsule())
                .pencilHoverEffect()
        }
        .buttonStyle(.plain)
        .fastTooltip("Go to Page or Section", shortcut: "⌘G", edge: toolbarTooltipEdge)
        .onHover { hovering in hoveredTool = hovering ? "pdfGoTo" : nil }
        .pointingHand()

        Divider()
            .frame(width: isVertical ? toolbarDividerH : nil, height: isVertical ? nil : toolbarDividerH)

        // Compact PDF Zoom Control (- | 100% Fit | +)
        let zoomLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 1))
            : AnyLayout(HStackLayout(spacing: 1))
        zoomLayout {
            Button(action: {
                showSettings = false
                model.zoomOutPDF()
            }) {
                Image(systemName: "minus.magnifyingglass")
                    .font(.system(size: toolbarNavBtnW > 30 ? 14 : 12.5, weight: .semibold))
                    .frame(width: toolbarNavBtnW + 2, height: toolbarBtnMinH)
                    .background(hoveredTool == "pdfZoomOut" ? Color.primary.opacity(0.14) : .clear)
                    .foregroundColor(.primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .fastTooltip("Zoom Out", edge: toolbarTooltipEdge)
            .onHover { hovering in hoveredTool = hovering ? "pdfZoomOut" : nil }
            .pointingHand()

            if !isVertical {
                Button(action: {
                    showSettings = false
                    model.needsFitToContent = true
                }) {
                    Text("\(Int((model.zoomDisplayScale * 100).rounded()))%")
                        .font(.system(size: 11.5, weight: .semibold).monospacedDigit())
                        .lineLimit(1)
                        .padding(.horizontal, 7)
                        .frame(minWidth: 44, minHeight: toolbarBtnMinH)
                        .background(hoveredTool == "pdfFit" ? Color.primary.opacity(0.14) : .clear)
                        .foregroundColor(.primary)
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                        .pencilHoverEffect()
                }
                .buttonStyle(.plain)
                .fastTooltip("Fit Page", edge: toolbarTooltipEdge)
                .onHover { hovering in hoveredTool = hovering ? "pdfFit" : nil }
                .pointingHand()
            }

            Button(action: {
                showSettings = false
                model.zoomInPDF()
            }) {
                Image(systemName: "plus.magnifyingglass")
                    .font(.system(size: toolbarNavBtnW > 30 ? 14 : 12.5, weight: .semibold))
                    .frame(width: toolbarNavBtnW + 2, height: toolbarBtnMinH)
                    .background(hoveredTool == "pdfZoomIn" ? Color.primary.opacity(0.14) : .clear)
                    .foregroundColor(.primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .fastTooltip("Zoom In", edge: toolbarTooltipEdge)
            .onHover { hovering in hoveredTool = hovering ? "pdfZoomIn" : nil }
            .pointingHand()
        }

        Button(action: {
            showSettings = false
            model.cyclePDFAppearance()
        }) {
            Image(systemName: appearance.systemImage)
                .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13.5, weight: .semibold))
                .frame(width: toolbarNavBtnW + 6, height: toolbarBtnMinH)
                .background(hoveredTool == "pdfAppearance" ? Color.primary.opacity(0.14) : .clear)
                .foregroundColor(appearance == .original ? .primary : .accentColor)
                .clipShape(Capsule())
                .contentShape(Capsule())
                .pencilHoverEffect()
        }
        .buttonStyle(.plain)
        .fastTooltip("Paper: \(appearance.title)", edge: toolbarTooltipEdge)
        .onHover { hovering in hoveredTool = hovering ? "pdfAppearance" : nil }
        .pointingHand()

        Divider()
            .frame(width: isVertical ? toolbarDividerH : nil, height: isVertical ? nil : toolbarDividerH)

        Button(action: {
            showSettings = false
            withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                model.togglePDFAnnotationMode()
                if !model.isPDFAnnotationMode {
                    settingsTool = nil
                }
            }
        }) {
            Image(systemName: "scribble")
                .font(.system(size: toolbarNavBtnW > 30 ? 16 : 14.5, weight: .semibold))
                .frame(width: toolbarNavBtnW + 8, height: toolbarBtnMinH)
                .background(model.isPDFAnnotationMode ? Color.accentColor : (hoveredTool == "pdfAnnotate" ? Color.primary.opacity(0.14) : Color.primary.opacity(0.07)))
                .foregroundColor(model.isPDFAnnotationMode ? .white : .primary)
                .clipShape(Capsule())
                .contentShape(Capsule())
                .pencilHoverEffect()
        }
        .buttonStyle(.plain)
        .fastTooltip(model.isPDFAnnotationMode ? "Hide Annotation Tools" : "Annotate PDF", edge: toolbarTooltipEdge)
        .onHover { hovering in hoveredTool = hovering ? "pdfAnnotate" : nil }
        .pointingHand()

        Divider()
            .frame(width: isVertical ? toolbarDividerH : nil, height: isVertical ? nil : toolbarDividerH)

        actionToolbarButton(for: .home)
            .walkthroughAnchor(.canvasHomeMore)
        settingsMenu
            .walkthroughAnchor(.canvasHomeMore)
    }

    private var pdfAnnotationSubBar: some View {
        let isVertical = model.appSettings.toolbarDockEdge.isVertical
        let layout = isVertical
            ? AnyLayout(VStackLayout(spacing: 6))
            : AnyLayout(HStackLayout(spacing: 6))

        return layout {
            toolButton(systemName: "pencil.tip", tool: .pen)
            toolButton(systemName: "highlighter", tool: .sharpie)
            toolButton(systemName: "drop.fill", tool: .fill)
            toolButton(systemName: "square.on.circle", tool: .shape)
            toolButton(systemName: "textformat", tool: .text)
            toolButton(systemName: "eraser", tool: .eraser)
            toolButton(systemName: "lasso", tool: .select)

            Divider()
                .frame(width: isVertical ? 20 : nil, height: isVertical ? nil : 22)

            actionToolbarButton(for: .undo)
            actionToolbarButton(for: .redo)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, isVertical ? 6 : 10)
        .padding(.vertical, isVertical ? 10 : 5)
        .liquidGlassCapsule()
        .defaultPointerOnContainer()
        .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
    }

    private var pdfPagesToolbarGroup: some View {
        let pdf = model.pdfDocument
        let pageCount = pdf?.pageCount ?? 0
        let currentIdx = model.currentPDFPageIndex
        let isTwoPage = pdf?.scrollMode == .twoPage
        let spreadLeft = (currentIdx / 2) * 2
        let canPrev = isTwoPage ? spreadLeft > 0 : currentIdx > 0
        let canNext = isTwoPage ? (spreadLeft + 2 < pageCount) : (currentIdx + 1 < pageCount)

        return HStack(spacing: 2) {
            Button(action: {
                showSettings = false
                withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                    model.showPDFSidebar.toggle()
                }
            }) {
                Image(systemName: "sidebar.left")
                    .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13.5, weight: .semibold))
                    .frame(width: toolbarNavBtnW + 4, height: toolbarBtnMinH)
                    .background(hoveredTool == "pdfSidebar" || model.showPDFSidebar ? Color.primary.opacity(0.14) : .clear)
                    .foregroundColor(model.showPDFSidebar ? .accentColor : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .scaleEffect(hoveredTool == "pdfSidebar" ? 1.07 : 1.0)
                    .animation(.easeOut(duration: 0.12), value: hoveredTool == "pdfSidebar")
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .fastTooltip("Toggle Contents Sidebar", shortcut: "⌘\\", edge: toolbarTooltipEdge)
            .onHover { hovering in hoveredTool = hovering ? "pdfSidebar" : nil }
            .pointingHand()

            Button(action: {
                showSettings = false
                model.togglePDFZoomLock()
            }) {
                Image(systemName: model.isPDFZoomLocked ? "lock.fill" : "lock.open")
                    .font(.system(size: toolbarNavBtnW > 30 ? 14 : 12.5, weight: .semibold))
                    .frame(width: toolbarNavBtnW + 2, height: toolbarBtnMinH)
                    .background(hoveredTool == "pdfZoomLock" || model.isPDFZoomLocked ? Color.primary.opacity(0.14) : .clear)
                    .foregroundColor(model.isPDFZoomLocked ? .accentColor : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .scaleEffect(hoveredTool == "pdfZoomLock" ? 1.07 : 1.0)
                    .animation(.easeOut(duration: 0.12), value: hoveredTool == "pdfZoomLock")
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .fastTooltip(model.isPDFZoomLocked ? "Unlock PDF Zoom" : "Lock Zoom & 1-Finger Scroll", shortcut: "⌘L", edge: toolbarTooltipEdge)
            .onHover { hovering in hoveredTool = hovering ? "pdfZoomLock" : nil }
            .pointingHand()

            Button(action: {
                showSettings = false
                model.previousPDFPage()
            }) {
                Image(systemName: "chevron.left")
                    .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13, weight: .semibold))
                    .frame(width: toolbarNavBtnW, height: toolbarBtnMinH)
                    .background(hoveredTool == "prevPage" ? Color.primary.opacity(0.14) : .clear)
                    .foregroundColor(canPrev ? .primary : .secondary.opacity(0.45))
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .scaleEffect(hoveredTool == "prevPage" ? 1.07 : 1.0)
                    .animation(.easeOut(duration: 0.12), value: hoveredTool == "prevPage")
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .disabled(!canPrev)
            .fastTooltip("Previous Page", shortcut: ",", edge: toolbarTooltipEdge)
            .onHover { hovering in hoveredTool = hovering ? "prevPage" : nil }
            .pointingHand()

            pdfPagesMenu

            Button(action: {
                showSettings = false
                model.nextPDFPage()
            }) {
                Image(systemName: "chevron.right")
                    .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13, weight: .semibold))
                    .frame(width: toolbarNavBtnW, height: toolbarBtnMinH)
                    .background(hoveredTool == "nextPage" ? Color.primary.opacity(0.14) : .clear)
                    .foregroundColor(canNext ? .primary : .secondary.opacity(0.45))
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .scaleEffect(hoveredTool == "nextPage" ? 1.07 : 1.0)
                    .animation(.easeOut(duration: 0.12), value: hoveredTool == "nextPage")
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .disabled(!canNext)
            .fastTooltip("Next Page", shortcut: ".", edge: toolbarTooltipEdge)
            .onHover { hovering in hoveredTool = hovering ? "nextPage" : nil }
            .pointingHand()

            if model.isCurrentBoardUnimported, let bid = model.currentBoardId {
                Button(action: {
                    showSettings = false
                    model.importUnimportedBoard(id: bid)
                }) {
                    HStack(spacing: 4) {
                        Image(systemName: "square.and.arrow.down")
                            .font(.system(size: 12, weight: .semibold))
                        Text("Import")
                            .font(.system(size: 11.5, weight: .semibold))
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 9)
                    .padding(.vertical, 5)
                    .frame(minHeight: toolbarBtnMinH - 4)
                    .background(Color.accentColor.opacity(0.16))
                    .foregroundColor(.accentColor)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .fastTooltip("Import PDF into All Tissues", edge: toolbarTooltipEdge)
                .pointingHand()
                .padding(.leading, 4)
            }
        }
    }

    private var pdfPagesMenu: some View {
        #if os(iOS)
        let popoverArrowEdge: Edge = .top
        #else
        let popoverArrowEdge: Edge = .bottom
        #endif
        let pdf = model.pdfDocument
        let pageCount = pdf?.pageCount ?? 0
        let currentPageNum = min(max(model.currentPDFPageIndex + 1, 1), max(pageCount, 1))
        let pageBadgeText: String = {
            let total = max(pageCount, 1)
            if pdf?.scrollMode == .twoPage && pageCount > 1 {
                let left = (min(max(model.currentPDFPageIndex, 0), pageCount - 1) / 2) * 2
                let right = left + 1
                if right < pageCount {
                    return "\(left + 1)–\(right + 1) / \(total)"
                }
                return "\(left + 1) / \(total)"
            }
            return "\(currentPageNum) / \(total)"
        }()

        return Button(action: {
            showSettings = false
            showScenes.toggle()
        }) {
            HStack(spacing: 5) {
                Image(systemName: "doc.text")
                    .font(.system(size: 14, weight: .medium))
                Text(pageBadgeText)
                    .font(.system(size: 12, weight: .semibold).monospacedDigit())
                    .lineLimit(1)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .frame(minHeight: toolbarBtnMinH)
            .background(hoveredTool == "pdfPages" || showScenes ? Color.primary.opacity(0.14) : .clear)
            .foregroundColor(showScenes ? .accentColor : .primary)
            .clipShape(Capsule())
            .contentShape(Capsule())
            .scaleEffect(hoveredTool == "pdfPages" ? 1.05 : 1.0)
            .animation(.easeOut(duration: 0.12), value: hoveredTool == "pdfPages")
            .pencilHoverEffect()
        }
        .buttonStyle(.plain)
        .fastTooltip("Pages & PDF View Options", edge: toolbarTooltipEdge)
        .onHover { hovering in
            hoveredTool = hovering ? "pdfPages" : nil
        }
        .pointingHand()
        .popover(isPresented: $showScenes, attachmentAnchor: .rect(.bounds), arrowEdge: popoverArrowEdge) {
            pdfPagesPopoverContent
        }
    }

    private var pdfPagesPopoverContent: some View {
        let maxPopoverHeight = max(280, windowHeight - 130)
        let pdf = model.pdfDocument
        let pageCount = pdf?.pageCount ?? 0
        let currentIdx = model.currentPDFPageIndex
        let scrollMode = pdf?.scrollMode ?? .continuous
        let appearance = pdf?.appearance ?? .original
        let _ = model.pdfRenderRevision
        let cols = [
            GridItem(.flexible(minimum: 110), spacing: 10),
            GridItem(.flexible(minimum: 110), spacing: 10),
        ]

        return VStack(spacing: 0) {
            // Minimal Header: Pages + current/total pill + compact icon actions
            HStack(spacing: 8) {
                Label("Pages", systemImage: "doc.text")
                    .font(.system(size: 13, weight: .semibold))
                Text("\(min(currentIdx + 1, max(pageCount, 1))) / \(max(pageCount, 1))")
                    .font(.system(size: 11, weight: .semibold).monospacedDigit())
                    .foregroundColor(.secondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Color.primary.opacity(0.08))
                    .clipShape(Capsule())
                Spacer()
                Button(action: {
                    showScenes = false
                    model.showPDFGoToPage = true
                }) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 12, weight: .semibold))
                        .frame(width: 28, height: 28)
                        .background(Color.primary.opacity(0.08))
                        .foregroundColor(.primary)
                        .clipShape(Circle())
                }
                .buttonStyle(.plain)
                .help("Go to Page or Section (⌘G)")
                .pointingHand()
                Button(action: {
                    showScenes = false
                    exportFormat = .pdf
                    exportAction()
                }) {
                    Image(systemName: "square.and.arrow.up")
                        .font(.system(size: 12, weight: .semibold))
                        .frame(width: 28, height: 28)
                        .background(Color.accentColor.opacity(0.15))
                        .foregroundColor(.accentColor)
                        .clipShape(Circle())
                }
                .buttonStyle(.plain)
                .help("Export Annotated PDF (Lossless Vector)")
                .pointingHand()
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)

            // Contextual Unimported Banner (only shown when viewing an unimported PDF)
            if model.isCurrentBoardUnimported, let bid = model.currentBoardId {
                Divider().opacity(0.45)
                HStack(spacing: 8) {
                    Label("Unimported PDF", systemImage: "link")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(.orange)
                    Spacer()
                    Button(action: {
                        model.importUnimportedBoard(id: bid)
                    }) {
                        Text("Import")
                            .font(.system(size: 11.5, weight: .semibold))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 4)
                            .background(Color.orange.opacity(0.18))
                            .foregroundColor(.orange)
                            .clipShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .help("Import PDF into All Tissues")
                    .pointingHand()
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(Color.orange.opacity(0.08))
            }

            Divider().opacity(0.45)

            // Scroll Mode & Page Appearance controls
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Text("Layout")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundColor(.secondary)
                        .frame(width: 68, alignment: .leading)
                    HStack(spacing: 4) {
                        ForEach(PDFScrollMode.allCases, id: \.self) { mode in
                            let isActive = scrollMode == mode
                            Button(action: { model.setPDFScrollMode(mode) }) {
                                HStack(spacing: 4) {
                                    Image(systemName: mode.systemImage)
                                        .font(.system(size: 11))
                                    Text(mode.title)
                                        .font(.system(size: 11, weight: .medium))
                                        .lineLimit(1)
                                }
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 5)
                                .padding(.horizontal, 6)
                                .background(isActive ? Color.accentColor : Color.primary.opacity(0.06))
                                .foregroundColor(isActive ? .white : .primary)
                                .clipShape(RoundedRectangle(cornerRadius: 7))
                            }
                            .buttonStyle(.plain)
                            .pointingHand()
                        }
                    }
                }

                HStack(spacing: 6) {
                    Text("Appearance")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundColor(.secondary)
                        .frame(width: 68, alignment: .leading)
                    HStack(spacing: 4) {
                        ForEach(PDFPageAppearance.allCases, id: \.self) { appMode in
                            let isActive = appearance == appMode
                            Button(action: { model.setPDFAppearance(appMode) }) {
                                HStack(spacing: 3) {
                                    Image(systemName: appMode.systemImage)
                                        .font(.system(size: 10.5))
                                    Text(appMode == .smartInvert ? "Invert" : appMode.title)
                                        .font(.system(size: 10.5, weight: .medium))
                                        .lineLimit(1)
                                }
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 5)
                                .padding(.horizontal, 5)
                                .background(isActive ? Color.accentColor : Color.primary.opacity(0.06))
                                .foregroundColor(isActive ? .white : .primary)
                                .clipShape(RoundedRectangle(cornerRadius: 7))
                            }
                            .buttonStyle(.plain)
                            .pointingHand()
                        }
                    }
                }

                HStack(spacing: 6) {
                    Text("Edge")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundColor(.secondary)
                        .frame(width: 68, alignment: .leading)
                    HStack(spacing: 4) {
                        Button(action: { model.setPDFPageShadow(true) }) {
                            HStack(spacing: 4) {
                                Image(systemName: "square.on.square")
                                    .font(.system(size: 10.5))
                                Text("Shadow")
                                    .font(.system(size: 11, weight: .medium))
                                    .lineLimit(1)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 5)
                            .padding(.horizontal, 6)
                            .background(model.appSettings.showPDFPageShadow ? Color.accentColor : Color.primary.opacity(0.06))
                            .foregroundColor(model.appSettings.showPDFPageShadow ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 7))
                        }
                        .buttonStyle(.plain)
                        .pointingHand()

                        Button(action: { model.setPDFPageShadow(false) }) {
                            HStack(spacing: 4) {
                                Image(systemName: "square")
                                    .font(.system(size: 10.5))
                                Text("Border")
                                    .font(.system(size: 11, weight: .medium))
                                    .lineLimit(1)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 5)
                            .padding(.horizontal, 6)
                            .background(!model.appSettings.showPDFPageShadow ? Color.accentColor : Color.primary.opacity(0.06))
                            .foregroundColor(!model.appSettings.showPDFPageShadow ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 7))
                        }
                        .buttonStyle(.plain)
                        .pointingHand()
                    }
                }

                HStack(spacing: 6) {
                    Text("Zoom")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundColor(.secondary)
                        .frame(width: 68, alignment: .leading)
                    Button(action: { model.togglePDFZoomLock() }) {
                        HStack(spacing: 5) {
                            Image(systemName: model.isPDFZoomLocked ? "lock.fill" : "lock.open")
                                .font(.system(size: 11, weight: .semibold))
                            Text(model.isPDFZoomLocked ? "Locked · 1-Finger Scroll" : "Unlocked")
                                .font(.system(size: 11, weight: .medium))
                                .lineLimit(1)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 5)
                        .padding(.horizontal, 8)
                        .background(model.isPDFZoomLocked ? Color.accentColor : Color.primary.opacity(0.06))
                        .foregroundColor(model.isPDFZoomLocked ? .white : .primary)
                        .clipShape(RoundedRectangle(cornerRadius: 7))
                    }
                    .buttonStyle(.plain)
                    .pointingHand()
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)

            Divider().opacity(0.45)

            // Lazy scrollable page thumbnail grid
            ScrollViewReader { proxy in
                ScrollView(.vertical, showsIndicators: true) {
                    LazyVGrid(columns: cols, spacing: 10) {
                        ForEach(0..<pageCount, id: \.self) { idx in
                            pdfPageThumbnailTile(index: idx, isActive: idx == currentIdx)
                                .id(idx)
                        }
                    }
                    .padding(12)
                }
                .frame(maxHeight: max(180, maxPopoverHeight - 185))
                .onAppear {
                    proxy.scrollTo(currentIdx, anchor: .center)
                }
            }
        }
        .frame(width: 316)
        .preferredColorScheme(model.appSettings.isDarkMode ? .dark : .light)
        .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
    }

    private func pdfPageThumbnailTile(index: Int, isActive: Bool) -> some View {
        let thumb = model.pdfPageThumbnail(for: index)
        let aspect: CGFloat = {
            if let sz = model.pdfDocument?.pageSizes, sz.indices.contains(index), sz[index].y > 0 {
                return min(max(CGFloat(sz[index].x / sz[index].y), 0.55), 1.65)
            }
            return 0.77
        }()

        return Button(action: {
            model.goToPDFPage(index)
            showScenes = false
        }) {
            VStack(spacing: 5) {
                ZStack(alignment: .bottomTrailing) {
                    RoundedRectangle(cornerRadius: 6)
                        .fill(model.pdfDocument?.appearance == .smartInvert ? Color(white: 0.12) : Color.white)
                        .aspectRatio(aspect, contentMode: .fit)
                        .overlay {
                            if let thumb {
                                #if os(macOS)
                                Image(nsImage: thumb)
                                    .resizable()
                                    .aspectRatio(contentMode: .fit)
                                #else
                                Image(uiImage: thumb)
                                    .resizable()
                                    .aspectRatio(contentMode: .fit)
                                #endif
                            } else {
                                ProgressView()
                                    .controlSize(.small)
                            }
                        }
                        .clipShape(RoundedRectangle(cornerRadius: 6))
                        .overlay(
                            RoundedRectangle(cornerRadius: 6)
                                .stroke(isActive ? Color.accentColor : Color.primary.opacity(0.18), lineWidth: isActive ? 2.2 : 0.75)
                        )
                        .shadow(color: .black.opacity(0.10), radius: 3, y: 1)

                    Text("\(index + 1)")
                        .font(.system(size: 10, weight: .bold).monospacedDigit())
                        .foregroundColor(.white)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(isActive ? Color.accentColor : Color.black.opacity(0.62))
                        .clipShape(Capsule())
                        .padding(5)
                }
            }
            .padding(4)
            .background(
                RoundedRectangle(cornerRadius: 8)
                    .fill(isActive ? Color.accentColor.opacity(0.10) : Color.clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .pointingHand()
    }

    private var scenesToolbarGroup: some View {
        HStack(spacing: 2) {
            Button(action: {
                showSettings = false
                model.goToPreviousScene()
            }) {
                Image(systemName: "chevron.left")
                    .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13, weight: .semibold))
                    .frame(width: toolbarNavBtnW, height: toolbarBtnMinH)
                    .background(hoveredTool == "prevScene" ? Color.primary.opacity(0.14) : .clear)
                    .foregroundColor(model.scenes.isEmpty ? .secondary.opacity(0.45) : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .scaleEffect(hoveredTool == "prevScene" ? 1.07 : 1.0)
                    .animation(.easeOut(duration: 0.12), value: hoveredTool == "prevScene")
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .disabled(model.scenes.isEmpty)
            .fastTooltip("Previous Scene", shortcut: ",", edge: toolbarTooltipEdge)
            .onHover { hovering in hoveredTool = hovering ? "prevScene" : nil }
            .pointingHand()

            scenesMenu

            Button(action: {
                showSettings = false
                model.goToNextScene()
            }) {
                Image(systemName: "chevron.right")
                    .font(.system(size: toolbarNavBtnW > 30 ? 15 : 13, weight: .semibold))
                    .frame(width: toolbarNavBtnW, height: toolbarBtnMinH)
                    .background(hoveredTool == "nextScene" ? Color.primary.opacity(0.14) : .clear)
                    .foregroundColor(model.scenes.isEmpty ? .secondary.opacity(0.45) : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .scaleEffect(hoveredTool == "nextScene" ? 1.07 : 1.0)
                    .animation(.easeOut(duration: 0.12), value: hoveredTool == "nextScene")
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .disabled(model.scenes.isEmpty)
            .fastTooltip("Next Scene", shortcut: ".", edge: toolbarTooltipEdge)
            .onHover { hovering in hoveredTool = hovering ? "nextScene" : nil }
            .pointingHand()
        }
    }

    private func actionToolbarButton(for item: ToolbarItemID) -> some View {
        let isHovered = hoveredTool == item.rawValue
        let isActive = isToolbarItemActive(item)
        let isDisabled = isToolbarItemDisabled(item)
        let isDestructive = item == .clear

        return Button(action: {
            showSettings = false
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
                .scaleEffect(isHovered ? 1.07 : 1.0)
                .animation(.easeOut(duration: 0.12), value: isHovered)
                .pencilHoverEffect()
        }
        .buttonStyle(.plain)
        .disabled(isDisabled)
        .fastTooltip(dynamicTooltip(for: item), shortcut: shortcutLabel(for: item), edge: toolbarTooltipEdge)
        .onHover { hovering in
            hoveredTool = hovering ? item.rawValue : nil
        }
        .pointingHand()
    }

    private func customizingToolbarChip(for item: ToolbarItemID) -> some View {
        ZStack(alignment: .topTrailing) {
            Image(systemName: dynamicIcon(for: item))
                .font(toolbarIconFont)
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .frame(minWidth: toolbarBtnMinW, minHeight: toolbarBtnMinH)
                .background(Color.primary.opacity(0.10))
                .foregroundColor(.primary)
                .clipShape(Capsule())
                .contentShape(Capsule())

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
        .help("Drag to reorder or drop in tray below to move to More")
        .draggable(item.rawValue)
        .dropDestination(for: String.self) { payloads, _ in
            guard let raw = payloads.first, let dropped = ToolbarItemID(rawValue: raw) else { return false }
            withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                model.pinToolbarItem(dropped, before: item)
            }
            return true
        }
    }

    private var customizeToolbarTray: some View {
        let cols = [GridItem(.adaptive(minimum: 58, maximum: 68), spacing: 8)]
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("Customize Toolbar", systemImage: "slider.horizontal.3")
                    .font(.system(size: 13, weight: .semibold))
                Spacer()
                Button(action: cycleToolbarDockEdge) {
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

            Text("Drag icons onto the toolbar above to add or reorder · Drag icons down here to move to More")
                .font(.caption2)
                .foregroundColor(.secondary)

            let customizableUnpinned = model.unpinnedToolbarItems.filter { $0 != .home }
            if customizableUnpinned.isEmpty {
                Text("All tools are pinned to the toolbar. Drag any icon down here to unpin it.")
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 14)
            } else {
                ScrollView(.vertical, showsIndicators: true) {
                    LazyVGrid(columns: cols, spacing: 8) {
                        ForEach(customizableUnpinned) { item in
                            Button(action: {
                                withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                                    model.pinToolbarItem(item, before: nil)
                                }
                            }) {
                                VStack(spacing: 4) {
                                    Image(systemName: dynamicIcon(for: item))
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
                                .contentShape(Rectangle())
                                .pencilHoverEffect()
                            }
                            .buttonStyle(.plain)
                            .help("Drag or tap to add \(item.title) to toolbar")
                            .pointingHand()
                            .draggable(item.rawValue)
                        }
                    }
                }
                .frame(maxHeight: min(220, max(120, windowHeight - 220)))
            }
        }
        .padding(14)
        .frame(width: 360)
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

    private func cycleToolbarDockEdge() {
        let edges = ToolbarDockEdge.allCases
        if let idx = edges.firstIndex(of: model.appSettings.toolbarDockEdge) {
            withAnimation(.spring(response: 0.28, dampingFraction: 0.85)) {
                model.appSettings.toolbarDockEdge = edges[(idx + 1) % edges.count]
            }
        }
    }

    private func dynamicIcon(for item: ToolbarItemID) -> String {
        switch item {
        case .scenes:
            return model.isPDFMode ? "doc.text" : item.systemImage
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

    private func shortcutLabel(for item: ToolbarItemID) -> String? {
        switch item {
        case .pen: return "P"
        case .sharpie: return "S"
        case .fill: return "F"
        case .shape: return "R"
        case .text: return "T"
        case .eraser: return "E"
        case .select: return "⇧S"
        case .home: return "H"
        case .undo: return "⌘Z"
        case .redo: return "⌘⇧Z"
        case .copy: return "⌘C"
        case .paste: return "⌘V"
        case .importImage: return "⌘I"
        case .exportWB: return "⌘S"
        case .openFile: return "⌘O"
        case .clear: return model.hasSelectedItems ? "⌫" : nil
        default: return nil
        }
    }

    private func moreMenuLabel(for item: ToolbarItemID) -> String {
        switch item {
        case .scenes: return model.isPDFMode ? "Pages" : "Scenes"
        case .clear: return model.hasSelectedItems ? "Delete Selected" : "Clear Tissue"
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
        case .renameTissue: return "Rename Tissue"
        case .help: return "Help & Shortcuts"
        case .about: return "About"
        default: return item.title
        }
    }

    private func dynamicTooltip(for item: ToolbarItemID) -> String {
        let hasSelection = model.hasSelectedItems
        switch item {
        case .clear: return hasSelection ? "Delete Selected" : "Clear Tissue"
        case .darkMode: return model.appSettings.themeMode.toggleTooltip
        case .warmPaper: return model.appSettings.isWarmPaper ? "Switch to Crisp White Paper" : "Switch to Warm Café Napkin Paper"
        case .renameTissue: return "Rename Tissue"
        case .fitContent: return model.isPDFMode ? "Fit Page" : "Fit All Content"
        case .singleTapOptions: return "Show Options on Single Tap"
        case .pencilOnly: return "Draw with Apple Pencil Only"
        case .importPhoto: return "Import from Photos"
        case .importImage: return "Import Image File…"
        case .openFile: return "Open .wb File…"
        case .help: return "Help & Shortcuts"
        case .about: return "About Tissue Box"
        default: return item.title
        }
    }

    private func isToolbarItemActive(_ item: ToolbarItemID) -> Bool {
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

    private func isToolbarItemDisabled(_ item: ToolbarItemID) -> Bool {
        let hasSelection = model.hasSelectedItems
        let isEmptyCanvas = model.strokes.isEmpty && model.placedImages.isEmpty && model.fills.isEmpty && model.shapes.isEmpty && model.textLabels.isEmpty
        switch item {
        case .undo: return !model.canUndo
        case .redo: return !model.canRedo
        case .clear: return isEmptyCanvas
        case .copy: return !hasSelection
        case .renameTissue: return model.currentBoardId == nil
        default: return false
        }
    }

    private func performToolbarAction(for item: ToolbarItemID, closePopover: Bool = false) {
        let hasSelection = model.hasSelectedItems
        switch item {
        case .pen, .sharpie, .fill, .shape, .text, .eraser, .select:
            if let tool = item.associatedTool {
                let wasSelected = (model.currentTool == tool)
                let hasOptions = (tool != .select)
                let isInMoreMenu = closePopover || !model.pinnedToolbarItems.contains(item)
                if isInMoreMenu {
                    if !wasSelected {
                        model.selectTool(tool)
                    }
                    settingsTool = hasOptions ? tool : nil
                } else if wasSelected {
                    settingsTool = (settingsTool == tool || !hasOptions) ? nil : tool
                } else {
                    model.selectTool(tool)
                    settingsTool = (model.appSettings.revealSettingsOnSingleTap && hasOptions) ? tool : nil
                }
            }
            if closePopover { showSettings = false }
        case .scenes:
            if closePopover { showSettings = false }
            showScenes.toggle()
        case .home:
            if closePopover { showSettings = false }
            model.closeBoard()
        case .undo:
            model.undo()
        case .redo:
            model.redo()
        case .clear:
            if closePopover { showSettings = false }
            if hasSelection { model.deleteSelected() } else { model.showClearConfirmation = true }
        case .copy:
            model.copySelected()
            if closePopover { showSettings = false }
        case .paste:
            model.paste()
            if closePopover { showSettings = false }
        case .importPhoto:
            if closePopover { showSettings = false }
            #if os(iOS)
            showPhotosPicker = true
            #endif
        case .importImage:
            if closePopover { showSettings = false }
            showImageImporter = true
        case .center:
            model.needsRecenter = true
            if closePopover { showSettings = false }
        case .fitContent:
            model.needsFitToContent = true
            if closePopover { showSettings = false }
        case .darkMode:
            model.cycleThemeMode()
        case .warmPaper:
            if model.appSettings.isDarkMode { model.appSettings.isDarkMode = false }
            model.appSettings.isWarmPaper.toggle()
        case .renameTissue:
            if closePopover { showSettings = false }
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
            if closePopover { showSettings = false }
            exportFormat = .wb; exportAction()
        case .exportPNG:
            if closePopover { showSettings = false }
            exportFormat = .png; exportAction()
        case .exportJPEG:
            if closePopover { showSettings = false }
            exportFormat = .jpeg; exportAction()
        case .exportPDF:
            if closePopover { showSettings = false }
            exportFormat = .pdf; exportAction()
        case .openFile:
            if closePopover { showSettings = false }
            showImporter = true
        case .help:
            if closePopover { showSettings = false }
            model.showHelp = true
        case .about:
            if closePopover { showSettings = false }
            model.showAbout = true
        }
    }

    private func iconName(_ bg: CanvasBackground) -> String {
        switch bg {
        case .none: return "rectangle"
        case .grid: return "grid"
        case .dots: return "circle.grid.2x2"
        case .ruled: return "line.horizontal.3"
        }
    }

    #if os(iOS) && !targetEnvironment(macCatalyst)
    private var settingsSidebarContent: some View {
        @Bindable var model = model
        return NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    settingsGroup(title: nil, items: [
                        ("arrow.uturn.backward", "Undo", { model.undo() }, !model.canUndo),
                        ("arrow.uturn.forward", "Redo", { model.redo() }, !model.canRedo),
                        ("trash", !model.hasSelectedItems ? "Clear Canvas" : "Delete", { !model.hasSelectedItems ? (model.showClearConfirmation = true) : model.deleteSelected() }, model.strokes.isEmpty && model.placedImages.isEmpty && model.fills.isEmpty && model.shapes.isEmpty && model.textLabels.isEmpty),
                        ("doc.on.doc", "Copy", { model.copySelected() }, !model.hasSelectedItems),
                        ("doc.on.clipboard", "Paste", { model.paste() }, false),
                        ("photo", "Import Image", { showImageImporter = true }, false),
                        ("house", "Home", { model.closeBoard() }, false),
                    ] + (model.isPDFMode ? [] : [("viewfinder", "Center", { model.needsRecenter = true }, false)]))

                    Divider().padding(.horizontal)

                    settingsGroup(title: "Appearance", items: [])

                    Button(action: {
                        model.appSettings.isDarkMode.toggle()
                        showSettingsSidebar = false
                    }) {
                        HStack {
                            Image(systemName: model.appSettings.isDarkMode ? "sun.max.fill" : "moon.fill")
                                .frame(width: 24)
                            Text(model.appSettings.isDarkMode ? "Light Mode" : "Dark Mode")
                            Spacer()
                        }
                        .contentShape(Rectangle())
                        .padding(.horizontal, 8)
                        .padding(.vertical, 10)
                    }
                    .buttonStyle(.borderless)
                    .foregroundColor(.primary)

                    Toggle(isOn: $model.appSettings.revealSettingsOnSingleTap) {
                        Label("Reveal Options on Single Tap", systemImage: model.appSettings.revealSettingsOnSingleTap ? "hand.tap.fill" : "hand.tap")
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)

                    Toggle(isOn: $model.appSettings.pencilOnly) {
                        Label("Draw with Apple Pencil Only", systemImage: "applepencil")
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)

                    if !model.isPDFMode {
                        Picker("Background", selection: $model.appSettings.canvasBackground) {
                            ForEach(CanvasBackground.allCases, id: \.self) { bg in
                                Label(bg.rawValue.capitalized, systemImage: iconName(bg)).tag(bg)
                            }
                        }
                        .pickerStyle(.menu)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                    }

                    Divider().padding(.horizontal)

                    settingsGroup(title: "Defaults", items: [
                        ("bookmark", "Save Current as Defaults", { model.saveDefaults() }, false),
                    ])
                    if model.hasDefaults {
                        settingsGroup(title: nil, items: [
                            ("bookmark.fill", "Restore Defaults", { model.loadDefaults() }, false),
                            ("arrow.counterclockwise", "Reset to Factory", { model.resetToFactory() }, false),
                        ])
                    }

                    Divider().padding(.horizontal)

                    settingsGroup(title: "Export", items: [
                        ("square.and.arrow.down", "Save", { exportFormat = .wb; exportAction() }, false),
                        ("photo", "Export PNG", { exportFormat = .png; exportAction() }, false),
                        ("doc.richtext", "Export PDF", { exportFormat = .pdf; exportAction() }, false),
                        ("folder", "Open", { showImporter = true }, false),
                    ])

                    Divider().padding(.horizontal)

                    settingsGroup(title: nil, items: [
                        ("questionmark.circle", "Help", { model.showHelp = true }, false),
                        ("info.circle", "About Tissue Box", { model.showAbout = true }, false),
                    ])
                }
                .padding()
                .padding(.bottom, 60)
            }
            .scrollBounceBehavior(.basedOnSize)
            .navigationTitle("Settings")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { showSettingsSidebar = false }
                }
            }
        }
    }

    private func settingsGroup(title: String?, items: [(icon: String, label: String, action: () -> Void, disabled: Bool)]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if let title = title {
                Text(title)
                    .font(.caption).foregroundColor(.secondary)
                    .textCase(.uppercase)
                    .padding(.horizontal, 4)
                    .padding(.top, 16)
                    .padding(.bottom, 4)
            }
            ForEach(Array(items.enumerated()), id: \.offset) { idx, item in
                Button(action: {
                    item.action()
                    hideSidebarOnAction(item.label)
                }) {
                    HStack {
                        Image(systemName: item.icon)
                            .frame(width: 24)
                        Text(item.label)
                        Spacer()
                    }
                    .contentShape(Rectangle())
                    .padding(.horizontal, 8)
                    .padding(.vertical, 10)
                }
                .disabled(item.disabled)
                .foregroundColor(item.disabled ? .secondary : .primary)
                .buttonStyle(.borderless)
                .background(
                    RoundedRectangle(cornerRadius: 6)
                        .fill(Color.primary.opacity(0.06))
                        .padding(.horizontal, 2)
                        .opacity(0)
                )
            }
        }
    }

    private func hideSidebarOnAction(_ label: String) {
        // Don't hide for Undo/Redo/Delete since they don't change context
        if label == "Home" || label.hasPrefix("Export") || label == "Save" || label == "Open" || label == "Help" || label == "Save Current as Defaults" || label == "Restore Defaults" || label == "Reset to Factory" || label == "Center" || label == "Dark Mode" {
            showSettingsSidebar = false
        }
    }
    #endif

    // MARK: - Scenes Popover & Floating Navigator

    private var scenesMenu: some View {
        #if os(iOS)
        let popoverArrowEdge: Edge = .top
        #else
        let popoverArrowEdge: Edge = .bottom
        #endif
        let maxPopoverHeight = max(220, windowHeight - 130)

        return Button(action: {
            showSettings = false
            showScenes.toggle()
        }) {
            ZStack(alignment: .topTrailing) {
                Image(systemName: "rectangle.stack")
                    .font(toolbarIconFont)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 6)
                    .frame(minWidth: toolbarBtnMinW, minHeight: toolbarBtnMinH)
                    .background(hoveredTool == "scenes" || showScenes ? Color.primary.opacity(0.14) : .clear)
                    .foregroundColor(showScenes ? .accentColor : .primary)
                    .clipShape(Capsule())
                    .contentShape(Capsule())
                    .scaleEffect(hoveredTool == "scenes" ? 1.07 : 1.0)
                    .animation(.easeOut(duration: 0.12), value: hoveredTool == "scenes")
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
        .onHover { hovering in
            hoveredTool = hovering ? "scenes" : nil
        }
        .pointingHand()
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
                        Text("Bookmark regions of your tissue to jump between ideas like slides.")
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
                            .pencilHoverEffect()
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
                            .pencilHoverEffect()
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
                            .pencilHoverEffect()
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
                            .pencilHoverEffect()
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
        let maxPopoverHeight = max(240, windowHeight - 110)
        let popoverWidth: CGFloat = min(492, max(320, windowWidth - 28))
        let threeCols = [
            GridItem(.flexible(minimum: 118), spacing: 6),
            GridItem(.flexible(minimum: 118), spacing: 6),
            GridItem(.flexible(minimum: 118), spacing: 6),
        ]
        let fourCols = [
            GridItem(.flexible(minimum: 72), spacing: 6),
            GridItem(.flexible(minimum: 72), spacing: 6),
            GridItem(.flexible(minimum: 72), spacing: 6),
            GridItem(.flexible(minimum: 72), spacing: 6),
        ]

        let unpinnedSet = Set(model.unpinnedToolbarItems.filter { $0 != .home })
        let actionOrder: [ToolbarItemID] = model.isPDFMode
            ? [.copy, .paste, .fitContent, .openFile, .renameTissue]
            : [.copy, .paste, .center, .fitContent, .openFile, .renameTissue]
        let toolOrder: [ToolbarItemID] = [.pen, .sharpie, .fill, .eraser, .select, .scenes, .shape, .text, .undo, .redo, .clear, .importPhoto, .importImage]
        let exportOrder: [ToolbarItemID] = [.exportWB, .exportPNG, .exportJPEG, .exportPDF]
        let configTopOrder: [ToolbarItemID] = model.isPDFMode
            ? [.darkMode, .singleTapOptions, .pencilOnly]
            : [.darkMode, .warmPaper, .singleTapOptions, .pencilOnly]
        let configInfoOrder: [ToolbarItemID] = [.help, .about]

        let actionItems = actionOrder.filter { unpinnedSet.contains($0) }
        let toolItems = toolOrder.filter { unpinnedSet.contains($0) }
        let exportItems = exportOrder.filter { unpinnedSet.contains($0) }
        let configTopItems = configTopOrder.filter { unpinnedSet.contains($0) }
        let configInfoItems = configInfoOrder.filter { unpinnedSet.contains($0) }

        #if os(iOS)
        let popoverArrowEdge: Edge = .top
        #else
        let popoverArrowEdge: Edge = .bottom
        #endif

        return Button(action: { showSettings.toggle() }) {
            Image(systemName: "line.3.horizontal")
                .font(toolbarIconFont)
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .frame(minWidth: toolbarBtnMinW, minHeight: toolbarBtnMinH)
                .background(hoveredTool == "settings" || showSettings ? Color.primary.opacity(0.14) : .clear)
                .foregroundColor(.primary)
                .clipShape(Capsule())
                .contentShape(Capsule())
                .scaleEffect(hoveredTool == "settings" ? 1.07 : 1.0)
                .animation(.easeOut(duration: 0.12), value: hoveredTool == "settings")
                .pencilHoverEffect()
        }
        .buttonStyle(.plain)
        .fastTooltip("More Tools & Settings", edge: toolbarTooltipEdge)
        .onHover { hovering in
            hoveredTool = hovering ? "settings" : nil
        }
        .pointingHand()
        .popover(isPresented: $showSettings, attachmentAnchor: .rect(.bounds), arrowEdge: popoverArrowEdge) {
            ScrollView(.vertical, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 10) {
                    // 1. Actions
                    Text("ACTIONS")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundColor(.secondary)
                        .padding(.horizontal, 2)

                    LazyVGrid(columns: threeCols, spacing: 6) {
                        ForEach(actionItems) { item in
                            popoverMenuTile(
                                dynamicIcon(for: item),
                                label: moreMenuLabel(for: item),
                                shortcut: shortcutLabel(for: item),
                                isActive: isToolbarItemActive(item),
                                role: item == .clear ? .destructive : nil,
                                disabled: isToolbarItemDisabled(item)
                            ) {
                                performToolbarAction(for: item, closePopover: true)
                            }
                        }
                    }

                    Divider()

                    // 2. Tools
                    if !toolItems.isEmpty {
                        Text("TOOLS")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundColor(.secondary)
                            .padding(.horizontal, 2)

                        LazyVGrid(columns: threeCols, spacing: 6) {
                            ForEach(toolItems) { item in
                                popoverMenuTile(
                                    dynamicIcon(for: item),
                                    label: moreMenuLabel(for: item),
                                    shortcut: shortcutLabel(for: item),
                                    isActive: isToolbarItemActive(item),
                                    role: item == .clear ? .destructive : nil,
                                    disabled: isToolbarItemDisabled(item)
                                ) {
                                    performToolbarAction(for: item, closePopover: true)
                                }
                            }
                        }

                        Divider()
                    }

                    // 3. Export
                    if !exportItems.isEmpty {
                        Text("EXPORT")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundColor(.secondary)
                            .padding(.horizontal, 2)

                        LazyVGrid(columns: threeCols, spacing: 6) {
                            ForEach(exportItems) { item in
                                popoverMenuTile(
                                    dynamicIcon(for: item),
                                    label: moreMenuLabel(for: item),
                                    shortcut: shortcutLabel(for: item),
                                    isActive: isToolbarItemActive(item),
                                    disabled: isToolbarItemDisabled(item)
                                ) {
                                    performToolbarAction(for: item, closePopover: true)
                                }
                            }
                        }

                        Divider()
                    }

                    // 4. Configuration
                    Text("CONFIGURATION")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundColor(.secondary)
                        .padding(.horizontal, 2)

                    if !configTopItems.isEmpty {
                        LazyVGrid(columns: threeCols, spacing: 6) {
                            ForEach(configTopItems) { item in
                                popoverMenuTile(
                                    dynamicIcon(for: item),
                                    label: moreMenuLabel(for: item),
                                    shortcut: shortcutLabel(for: item),
                                    isActive: isToolbarItemActive(item),
                                    disabled: isToolbarItemDisabled(item)
                                ) {
                                    performToolbarAction(for: item, closePopover: true)
                                }
                            }
                        }
                    }

                    // Background sub-group inside Configuration (hidden in bounded PDF mode)
                    if !model.isPDFMode {
                        VStack(alignment: .leading, spacing: 5) {
                            Text("Background")
                                .font(.system(size: 10, weight: .medium))
                                .foregroundColor(.secondary.opacity(0.85))
                                .padding(.horizontal, 2)

                            LazyVGrid(columns: fourCols, spacing: 6) {
                                ForEach(CanvasBackground.allCases, id: \.self) { bg in
                                    popoverMenuTile(
                                        iconName(bg),
                                        label: bg == .none ? "Plain" : bg.rawValue.capitalized,
                                        isActive: model.appSettings.canvasBackground == bg
                                    ) {
                                        model.appSettings.canvasBackground = bg
                                    }
                                }
                            }
                        }
                    }

                    LazyVGrid(columns: threeCols, spacing: 6) {
                        popoverMenuTile("gearshape", label: "Settings", shortcut: "⌘,") {
                            showSettings = false
                            model.showSettingsSheet = true
                        }
                        popoverMenuTile("slider.horizontal.3", label: "Customize Toolbar") {
                            showSettings = false
                            settingsTool = nil
                            withAnimation(.easeOut(duration: 0.18)) {
                                isCustomizingToolbar = true
                            }
                        }
                        popoverMenuTile("rectangle.bottomthird.inset.filled", label: "Dock: \(model.appSettings.toolbarDockEdge.rawValue)") {
                            cycleToolbarDockEdge()
                        }
                        popoverMenuTile("bookmark", label: "Save Defaults") {
                            model.saveDefaults(); showSettings = false
                        }
                        if model.hasDefaults {
                            popoverMenuTile("bookmark.fill", label: "Restore Defaults") {
                                model.loadDefaults(); showSettings = false
                            }
                            popoverMenuTile("arrow.counterclockwise", label: "Factory Reset") {
                                model.resetToFactory(); showSettings = false
                            }
                        }
                        ForEach(configInfoItems) { item in
                            popoverMenuTile(
                                dynamicIcon(for: item),
                                label: moreMenuLabel(for: item),
                                shortcut: shortcutLabel(for: item),
                                isActive: isToolbarItemActive(item),
                                disabled: isToolbarItemDisabled(item)
                            ) {
                                performToolbarAction(for: item, closePopover: true)
                            }
                        }
                    }
                }
                .padding(12)
            }
            .frame(width: popoverWidth)
            .frame(maxHeight: maxPopoverHeight)
            .preferredColorScheme(model.appSettings.isDarkMode ? .dark : .light)
            .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
        }
    }

    private func popoverMenuTile(
        _ icon: String,
        label: String,
        shortcut: String? = nil,
        isActive: Bool = false,
        role: ButtonRole? = nil,
        disabled: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(role: role, action: action) {
            HStack(spacing: 8) {
                Image(systemName: icon)
                    .font(.system(size: 14, weight: .medium))
                    .frame(width: 18, alignment: .center)
                Text(label)
                    .font(.system(size: 12, weight: .medium))
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 2)
                if let shortcut {
                    Text(shortcut)
                        .font(.system(size: 10, weight: .medium).monospaced())
                        .foregroundColor(isActive ? .white.opacity(0.8) : .secondary.opacity(0.75))
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                isActive ? Color.accentColor :
                Color.primary.opacity(0.06)
            )
            .foregroundColor(
                disabled ? .secondary.opacity(0.45) :
                isActive ? .white :
                role == .destructive ? .red : .primary
            )
            .clipShape(RoundedRectangle(cornerRadius: 8))
            .contentShape(RoundedRectangle(cornerRadius: 8))
            .pencilHoverEffect()
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .pointingHand()
    }

    private func handleImageDrop(providers: [NSItemProvider]) -> Bool {
        var accepted = false
        for (idx, provider) in providers.enumerated() {
            if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                accepted = true
                provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in
                    guard let data else { return }
                    Task { @MainActor in
                        model.addImage(data: data, staggerIndex: idx)
                    }
                }
            } else if provider.canLoadObject(ofClass: URL.self) {
                accepted = true
                _ = provider.loadObject(ofClass: URL.self) { fileURL, _ in
                    guard let fileURL else { return }
                    let ext = fileURL.pathExtension.lowercased()
                    if ext == "wb" || ext == "pdf" {
                        Task { @MainActor in
                            model.openExternalFile(url: fileURL)
                        }
                        return
                    }
                    guard let utType = UTType(filenameExtension: fileURL.pathExtension),
                          utType.conforms(to: .image) else { return }
                    Task { @MainActor in
                        let shouldStop = fileURL.startAccessingSecurityScopedResource()
                        defer { if shouldStop { fileURL.stopAccessingSecurityScopedResource() } }
                        model.addImage(url: fileURL, staggerIndex: idx)
                    }
                }
            }
        }
        return accepted
    }

    private func handlePencilSqueeze(_ phase: PencilSqueezeGesturePhase) {
        guard case .ended(let value) = phase else { return }
        guard !model.showWelcome && !model.showAbout && !model.showHelp && !model.showSettingsSheet && !model.showCanvasWalkthrough else { return }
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
            showSettings = false
            showScenes = false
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
            model.switchToPreviousToolFromPencil()
        case .showContextualPalette, .showColorPalette, .showInkAttributes:
            showSettings = false
            showScenes = false
            isCustomizingToolbar = false
            withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                model.togglePencilSqueezePalette(
                    at: value.hoverPose?.location,
                    fallbackSize: CGSize(width: windowWidth, height: windowHeight)
                )
            }
        default:
            model.toggleEraserFromPencil()
        }
    }

    private func exportAction() {
        let (size, offset) = model.canvasBoundingRect()
        let baseName = model.currentBoardId.flatMap { id in model.boards.first(where: { $0.id == id })?.name } ?? "Untitled"
        switch exportFormat {
        case .wb:
            exportData = model.saveData()
            exportType = ExportDocument.wbType
            exportName = baseName.lowercased().hasSuffix(".wb") ? baseName : baseName + ".wb"
        case .png:
            exportData = model.pngData(size: size, offset: offset, scale: 4)
            exportType = .png
            exportName = baseName + ".png"
        case .jpeg:
            exportData = model.jpegData(size: size, offset: offset, scale: 4)
            exportType = .jpeg
            exportName = baseName + ".jpg"
        case .pdf:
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

extension View {
    /// Applies native iPadOS Apple Pencil / pointer hover highlight when available.
    @ViewBuilder
    func pencilHoverEffect() -> some View {
        #if os(iOS)
        self.hoverEffect(.highlight)
        #else
        self
        #endif
    }

    /// Applies native Apple Liquid Glass on macOS 26+ / iOS 26+, with a refined
    /// translucent material fallback on earlier OS versions and toolchains.
    @ViewBuilder
    func liquidGlassSurface(cornerRadius: CGFloat = 14) -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            self.glassEffect(.regular, in: .rect(cornerRadius: cornerRadius))
        } else {
            self
                .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: cornerRadius))
                .overlay(
                    RoundedRectangle(cornerRadius: cornerRadius)
                        .stroke(Color.primary.opacity(0.12), lineWidth: 0.5)
                )
                .shadow(color: .black.opacity(0.15), radius: 10, y: 3)
        }
        #else
        self
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: cornerRadius))
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius)
                    .stroke(Color.primary.opacity(0.12), lineWidth: 0.5)
            )
            .shadow(color: .black.opacity(0.15), radius: 10, y: 3)
        #endif
    }

    @ViewBuilder
    func liquidGlassCapsule() -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            self.glassEffect(.regular, in: .capsule)
        } else {
            self
                .background(.ultraThinMaterial, in: Capsule())
                .overlay(Capsule().stroke(Color.primary.opacity(0.12), lineWidth: 0.5))
                .shadow(color: .black.opacity(0.18), radius: 12, y: 4)
        }
        #else
        self
            .background(.ultraThinMaterial, in: Capsule())
            .overlay(Capsule().stroke(Color.primary.opacity(0.12), lineWidth: 0.5))
            .shadow(color: .black.opacity(0.18), radius: 12, y: 4)
        #endif
    }

    @ViewBuilder
    func liquidGlassInteractiveCapsule() -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            self.glassEffect(.regular.interactive(), in: .capsule)
        } else {
            self
                .background(.ultraThinMaterial, in: Capsule())
                .overlay(Capsule().stroke(Color.primary.opacity(0.12), lineWidth: 0.5))
        }
        #else
        self
            .background(.ultraThinMaterial, in: Capsule())
            .overlay(Capsule().stroke(Color.primary.opacity(0.12), lineWidth: 0.5))
        #endif
    }

    @ViewBuilder
    func liquidGlassProminentButton() -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            self.buttonStyle(.glassProminent)
        } else {
            self.buttonStyle(.borderedProminent)
        }
        #else
        self.buttonStyle(.borderedProminent)
        #endif
    }

    @ViewBuilder
    func liquidGlassButton() -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            self.buttonStyle(.glass)
        } else {
            self.buttonStyle(.bordered)
        }
        #else
        self.buttonStyle(.bordered)
        #endif
    }

    @ViewBuilder
    func defaultPointerOnContainer() -> some View {
        #if os(macOS)
        if #available(macOS 15.0, *) {
            self.pointerStyle(.default)
        } else {
            self
        }
        #else
        self
        #endif
    }

    func fastTooltip(_ label: String, shortcut: String? = nil, edge: Edge = .top) -> some View {
        modifier(FastTooltipModifier(label: label, shortcut: shortcut, edge: edge))
    }
}

/// Fast hover tooltip showing tool name and optional keyboard shortcut badge (~120ms delay).
private struct FastTooltipModifier: ViewModifier {
    let label: String
    let shortcut: String?
    let edge: Edge

    #if os(macOS)
    @State private var isVisible = false
    @State private var pendingWork: DispatchWorkItem?
    #endif

    func body(content: Content) -> some View {
        #if os(macOS)
        content
            .onHover { hovering in
                pendingWork?.cancel()
                pendingWork = nil
                if hovering {
                    let work = DispatchWorkItem {
                        withAnimation(.easeOut(duration: 0.1)) {
                            isVisible = true
                        }
                    }
                    pendingWork = work
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: work)
                } else {
                    isVisible = false
                }
            }
            .onDisappear {
                pendingWork?.cancel()
                pendingWork = nil
                isVisible = false
            }
            .overlay(alignment: overlayAlignment) {
                if isVisible {
                    tooltipPill
                        .alignmentGuide(horizontalGuide) { d in
                            switch edge {
                            case .leading: return d[.trailing] + 8
                            case .trailing: return d[.leading] - 8
                            default: return d[HorizontalAlignment.center]
                            }
                        }
                        .alignmentGuide(verticalGuide) { d in
                            switch edge {
                            case .top: return d[.bottom] + 8
                            case .bottom: return d[.top] - 8
                            default: return d[VerticalAlignment.center]
                            }
                        }
                        .allowsHitTesting(false)
                        .zIndex(100)
                        .transition(.opacity)
                }
            }
        #else
        content
        #endif
    }

    private var tooltipPill: some View {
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
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 7))
        .overlay(
            RoundedRectangle(cornerRadius: 7)
                .stroke(Color.primary.opacity(0.14), lineWidth: 0.5)
        )
        .shadow(color: .black.opacity(0.18), radius: 6, y: 2)
    }

    private var overlayAlignment: Alignment {
        switch edge {
        case .top: return .top
        case .bottom: return .bottom
        case .leading: return .leading
        case .trailing: return .trailing
        }
    }

    private var horizontalGuide: HorizontalAlignment {
        switch edge {
        case .leading: return .leading
        case .trailing: return .trailing
        default: return .center
        }
    }

    private var verticalGuide: VerticalAlignment {
        switch edge {
        case .top: return .top
        case .bottom: return .bottom
        default: return .center
        }
    }
}

