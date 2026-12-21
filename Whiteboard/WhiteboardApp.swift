import SwiftUI
#if os(macOS)
import AppKit
#endif

// MARK: - Per-Window Active Model Registry & Focused Scene Value

private struct ActiveDrawingModelKey: FocusedValueKey {
    typealias Value = DrawingModel
}

extension FocusedValues {
    var activeDrawingModel: DrawingModel? {
        get { self[ActiveDrawingModelKey.self] }
        set { self[ActiveDrawingModelKey.self] = newValue }
    }
}

@MainActor
final class ActiveWindowRegistry {
    static let shared = ActiveWindowRegistry()

    private struct WeakSession {
        let id: UUID
        weak var model: DrawingModel?
    }

    private var sessions: [WeakSession] = []
    private(set) weak var activeModel: DrawingModel?

    private init() {}

    private func prune() {
        sessions.removeAll { $0.model == nil }
    }

    var windowCount: Int {
        prune()
        return sessions.count
    }

    var resolvedActiveModel: DrawingModel? {
        prune()
        if let activeModel { return activeModel }
        return sessions.last?.model
    }

    func register(id: UUID, model: DrawingModel) {
        prune()
        if !sessions.contains(where: { $0.id == id }) {
            sessions.append(WeakSession(id: id, model: model))
        }
        if activeModel == nil {
            activeModel = model
        }
    }

    func unregister(id: UUID) {
        let removedModel = sessions.first(where: { $0.id == id })?.model
        sessions.removeAll { $0.id == id || $0.model == nil }
        if let removedModel, activeModel === removedModel {
            activeModel = sessions.last?.model
        }
    }

    func markActive(_ model: DrawingModel) {
        prune()
        activeModel = model
    }
}

// MARK: - Application Entry Point

@main
struct WhiteboardApp: App {
    static let dedicatedBoardWindowID = "dedicated-board"

    #if os(macOS)
    @State private var updater = UpdateManager()
    #endif

    var body: some Scene {
        WindowGroup {
            #if os(macOS)
            WindowSessionView(updater: updater)
            #else
            WindowSessionView()
            #endif
        }
        #if os(macOS)
        .defaultSize(width: 1120, height: 740)
        .windowToolbarStyle(.unified)
        .handlesExternalEvents(matching: ["*"])
        #endif
        .commands {
            #if os(macOS)
            AppMenuCommands(updater: updater)
            #else
            AppMenuCommands()
            #endif
        }

        WindowGroup("Whiteboard", id: Self.dedicatedBoardWindowID, for: String.self) { $boardId in
            #if os(macOS)
            WindowSessionView(updater: updater, initialDedicatedBoardId: boardId)
            #else
            WindowSessionView(initialDedicatedBoardId: boardId)
            #endif
        }
        #if os(macOS)
        .defaultSize(width: 1020, height: 700)
        .windowToolbarStyle(.unified)
        #endif
    }
}

// MARK: - Per-Window Independent Session View

private struct WindowSessionView: View {
    @State private var model = DrawingModel()
    @State private var sessionId = UUID()
    @State private var acceptsLaunchExternalURL = true
    @State private var hasHandledExternalURL = false
    @State private var hasInitializedDedicatedBoard = false
    @State private var lastHandledURL: (path: String, date: Date)? = nil

    #if os(macOS)
    let updater: UpdateManager
    @State private var hostWindow: NSWindow?
    #endif
    var initialDedicatedBoardId: String? = nil

    #if os(macOS)
    private var externalEventMatches: Set<String> {
        if initialDedicatedBoardId != nil || model.isDedicatedWindow {
            return []
        }
        if !hasHandledExternalURL
            && acceptsLaunchExternalURL
            && ActiveWindowRegistry.shared.windowCount <= 1
            && (model.showWelcome || model.isTabbedModeActive) {
            return ["*"]
        }
        return []
    }

    private func closeExternalSessionWindow(_ window: NSWindow? = nil) -> Bool {
        model.flushLastLocations()
        model.flushAutoSave(drainBackgroundQueue: true)
        let target = window ?? hostWindow ?? NSApp.keyWindow
        let otherVisibleWindows = NSApp.windows.filter { win in
            win !== target
                && win.isVisible
                && win.sheetParent == nil
                && win.parent == nil
                && win.styleMask.contains(.titled)
                && !(win is NSPanel)
        }
        if ActiveWindowRegistry.shared.windowCount > 1 || !otherVisibleWindows.isEmpty {
            target?.performClose(nil)
            return true
        }
        DispatchQueue.main.async {
            NSApp.terminate(nil)
        }
        return true
    }
    #endif

    var body: some View {
        ContentView()
            .environment(model)
            #if os(macOS)
            .environment(updater)
            #endif
            .focusedSceneValue(\.activeDrawingModel, model)
            .onChange(of: model.currentBoardId) { _, _ in setTitle() }
            .onChange(of: model.pendingExternalFile) { _, _ in setTitle() }
            .onChange(of: model.isExternalFileSession) { _, _ in setTitle() }
            .onChange(of: model.showWelcome) { _, isWelcome in
                if !isWelcome && !model.isTabbedModeActive {
                    acceptsLaunchExternalURL = false
                }
                setTitle()
            }
            .onChange(of: model.welcomeFolderName) { _, _ in setTitle() }
            .onChange(of: model.isTabbedModeActive) { _, _ in setTitle() }
            .onChange(of: model.selectedTabbedTrashId) { _, _ in setTitle() }
            .onAppear {
                ActiveWindowRegistry.shared.register(id: sessionId, model: model)
                ActiveWindowRegistry.shared.markActive(model)
                if let dedicatedId = initialDedicatedBoardId, !hasInitializedDedicatedBoard {
                    hasInitializedDedicatedBoard = true
                    acceptsLaunchExternalURL = false
                    model.isDedicatedWindow = true
                    model.loadBoards()
                    if model.boards.contains(where: { $0.id == dedicatedId }) {
                        model.loadBoard(id: dedicatedId)
                        model.showWelcome = false
                    } else {
                        model.isDedicatedWindow = false
                        model.showWelcome = true
                    }
                    #if os(macOS)
                    let currentHostWindow = hostWindow
                    model.onRequestCloseDedicatedWindow = { [weak currentHostWindow] in
                        let windowCount = ActiveWindowRegistry.shared.windowCount
                        guard windowCount > 1 else { return false }
                        let target = currentHostWindow ?? NSApp.keyWindow
                        target?.performClose(nil)
                        return target != nil
                    }
                    #endif
                } else if ActiveWindowRegistry.shared.windowCount > 1 {
                    acceptsLaunchExternalURL = false
                } else {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                        acceptsLaunchExternalURL = false
                    }
                }
                #if os(macOS)
                let externalHostWindow = hostWindow
                model.onRequestCloseExternalSession = { [weak externalHostWindow] in
                    closeExternalSessionWindow(externalHostWindow)
                }
                #endif
                setTitle()
                #if os(macOS)
                updater.checkOnLaunchIfNeeded()
                #endif
            }
            .onDisappear {
                model.flushAutoSave()
                ActiveWindowRegistry.shared.unregister(id: sessionId)
            }
            .onOpenURL { url in
                handleExternalURL(url)
            }
            #if os(macOS)
            .handlesExternalEvents(preferring: externalEventMatches, allowing: externalEventMatches)
            .frame(minWidth: 520, minHeight: 480)
            .background(
                WindowAccessor(
                    sessionId: sessionId,
                    model: model,
                    onWindowResolved: { window in
                        hostWindow = window
                        if model.isDedicatedWindow {
                            model.onRequestCloseDedicatedWindow = { [weak window] in
                                guard ActiveWindowRegistry.shared.windowCount > 1,
                                      let window else { return false }
                                window.performClose(nil)
                                return true
                            }
                        }
                        model.onRequestCloseExternalSession = { [weak window] in
                            closeExternalSessionWindow(window)
                        }
                        setTitle(for: window)
                    }
                )
            )
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.willTerminateNotification)) { _ in
                model.flushAutoSave(drainBackgroundQueue: true)
            }
            #endif
    }

    private func handleExternalURL(_ url: URL) {
        let normalizedPath = url.standardizedFileURL.path
        let now = Date()
        if let prev = lastHandledURL,
           prev.path == normalizedPath,
           now.timeIntervalSince(prev.date) < 0.3 {
            return
        }
        lastHandledURL = (normalizedPath, now)
        hasHandledExternalURL = true
        acceptsLaunchExternalURL = false
        ActiveWindowRegistry.shared.markActive(model)
        #if os(macOS)
        model.onRequestCloseExternalSession = { [weak hostWindow] in
            closeExternalSessionWindow(hostWindow)
        }
        #endif
        model.openDoubleClickedExternalFile(url: url)
        setTitle()
    }

    #if os(macOS)
    private func setTitle(for window: NSWindow? = nil) {
        // In Grid/List Welcome screen, NavigationSplitView manages the unified titlebar
        // via .navigationTitle / .navigationSubtitle.
        if model.isTabbedModeActive {
            let t: String
            if let trashId = model.selectedTabbedTrashId,
               let entry = model.trashedBoards.first(where: { $0.id == trashId }) {
                t = "Whiteboard | \(entry.name) (Deleted)"
            } else if !model.showWelcome, model.hasOpenDocument {
                t = "Whiteboard | \(model.activeDisplayTitle)"
            } else {
                t = "Whiteboard"
            }
            let targetWindow = window ?? hostWindow
            DispatchQueue.main.async {
                targetWindow?.title = t
                targetWindow?.subtitle = ""
            }
            return
        }
        guard !model.showWelcome else { return }
        let t: String
        if model.hasOpenDocument {
            t = "Board | \(model.activeDisplayTitle)"
        } else {
            t = "Board"
        }
        let targetWindow = window ?? hostWindow
        DispatchQueue.main.async {
            targetWindow?.title = t
            targetWindow?.subtitle = ""
        }
    }
    #else
    private func setTitle() {}
    #endif
}

// MARK: - Window-Scoped Menu Bar Commands

private struct AppMenuCommands: Commands {
    @FocusedValue(\.activeDrawingModel) private var focusedModel: DrawingModel?
    #if os(macOS)
    let updater: UpdateManager
    #endif

    private var activeModel: DrawingModel? {
        focusedModel ?? ActiveWindowRegistry.shared.resolvedActiveModel
    }

    var body: some Commands {
        let isPDFMode = activeModel?.isPDFMode ?? false
        let isMarkdownMode = activeModel?.isMarkdownMode ?? false
        let isInWorkspace = !(activeModel?.showWelcome ?? true)
        let isActiveMarkdown = isMarkdownMode && isInWorkspace
        let isTabbedModeActive = activeModel?.isTabbedModeActive ?? false
        let isTabbedSidebarVisible = activeModel?.isTabbedSidebarVisible ?? true
        let isSidebarTyping = activeModel?.isSidebarTextInputFocused ?? false
        let disableCanvasTools = isActiveMarkdown || isSidebarTyping || !isInWorkspace
        let showPDFSidebar = activeModel?.showPDFSidebar ?? false
        let showMarkdownSidebar = activeModel?.showMarkdownSidebar ?? false
        let isCurrentBookmarked = activeModel?.isCurrentPDFPageBookmarked ?? false
        let isZoomLocked = activeModel?.isPDFZoomLocked ?? false
        let isToolbarVisible = activeModel?.isToolbarVisible ?? true
        let hasSelectedItems = activeModel?.hasSelectedItems ?? false
        let isEditingText = activeModel?.isEditingText ?? false
        let disableSelectionArrange = disableCanvasTools || isEditingText || !hasSelectedItems

        CommandGroup(replacing: .appInfo) {
            Button("About Whiteboard") { activeModel?.showAbout = true }
            #if os(macOS)
            Button("Check for Updates…") {
                updater.checkForUpdates(userInitiated: true)
            }
            #endif
        }
        CommandGroup(replacing: .appSettings) {
            Button("Settings…") { activeModel?.showSettingsSheet = true }
                .keyboardShortcut(",", modifiers: .command)
        }
        #if os(macOS)
        CommandGroup(replacing: .pasteboard) {
            let isTextResponderActive: () -> Bool = {
                if NSApp.keyWindow?.attachedSheet != nil { return true }
                if NSApp.keyWindow?.firstResponder is NSTextView { return true }
                return isActiveMarkdown || isEditingText || isSidebarTyping || !isInWorkspace
            }
            Button("Cut") {
                if isTextResponderActive() {
                    NSApp.sendAction(#selector(NSText.cut(_:)), to: nil, from: nil)
                } else {
                    activeModel?.cutSelected()
                }
            }
            .keyboardShortcut("x", modifiers: .command)

            Button("Copy") {
                if isTextResponderActive() {
                    NSApp.sendAction(#selector(NSText.copy(_:)), to: nil, from: nil)
                } else if let sel = activeModel?.activePDFTextSelection, !sel.text.isEmpty {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(sel.text, forType: .string)
                } else {
                    activeModel?.copySelected()
                }
            }
            .keyboardShortcut("c", modifiers: .command)

            Button("Paste") {
                if isTextResponderActive() {
                    NSApp.sendAction(#selector(NSText.paste(_:)), to: nil, from: nil)
                } else {
                    activeModel?.paste()
                }
            }
            .keyboardShortcut("v", modifiers: .command)

            Button("Delete") {
                if isTextResponderActive() {
                    NSApp.sendAction(#selector(NSText.delete(_:)), to: nil, from: nil)
                } else {
                    activeModel?.deleteSelected()
                }
            }

            Divider()

            Button("Select All") {
                NSApp.sendAction(#selector(NSResponder.selectAll(_:)), to: nil, from: nil)
            }
            .keyboardShortcut("a", modifiers: .command)
        }
        #endif
        CommandGroup(after: .newItem) {
            Button("New Markdown") {
                guard let model = activeModel else { return }
                model.selectedTabbedTrashId = nil
                model.createNewMarkdownBoard()
                model.showWelcome = false
            }
            .keyboardShortcut("n", modifiers: [.command, .shift])
        }
        CommandGroup(replacing: .saveItem) {
            Button("Save") {
                guard let model = activeModel else { return }
                if model.isMarkdownMode && !model.showWelcome {
                    model.markdownPendingSaveTrigger &+= 1
                } else {
                    model.save()
                }
            }
            .keyboardShortcut("s", modifiers: .command)
            Button("Open…") { activeModel?.openCmd() }
                .keyboardShortcut("o", modifiers: .command)
            Button(activeModel?.isExternalFileSession == true ? "Close Window" : "Close Board") {
                guard let model = activeModel else { return }
                if model.isExternalFileSession {
                    model.closeBoard()
                } else if model.isDedicatedWindow {
                    #if os(macOS)
                    if ActiveWindowRegistry.shared.windowCount > 1 {
                        NSApp.keyWindow?.performClose(nil)
                        return
                    }
                    #endif
                    model.closeBoard()
                } else if !model.showWelcome {
                    model.closeBoard()
                } else {
                    #if os(macOS)
                    NSApp.keyWindow?.performClose(nil)
                    #endif
                }
            }
            .keyboardShortcut("w", modifiers: .command)
        }
        CommandGroup(after: .saveItem) {
            if isActiveMarkdown {
                Button("Export PDF…") { activeModel?.markdownPendingExportPDFTrigger &+= 1 }
                Button("Export HTML…") { activeModel?.markdownPendingExportHTMLTrigger &+= 1 }
                Button("Export Markdown (.md)…") { activeModel?.markdownPendingExportMDTrigger &+= 1 }
                Button("Export Board File (.wb)…") { activeModel?.markdownPendingExportWBTrigger &+= 1 }
                Divider()
                Button("Print…") { activeModel?.markdownPendingPrintTrigger &+= 1 }
                    .keyboardShortcut("p", modifiers: .command)
            } else {
                Button("Export PNG") { activeModel?.exportPNG() }
                Button("Export JPEG") { activeModel?.exportJPEG() }
                Button("Export PDF") { activeModel?.exportPDF() }
                if isPDFMode {
                    Button("Export PDF with Options…") { activeModel?.showPDFExportOptions = true }
                    Divider()
                    Button("Print PDF…") { activeModel?.printCurrentPDF() }
                        .keyboardShortcut("p", modifiers: .command)
                }
            }
        }
        CommandMenu("Markdown") {
            Button("Read Mode") {
                activeModel?.updateMarkdownDocument({ $0.viewMode = .read }, isContentModification: false)
            }
            .disabled(!isActiveMarkdown)
            Button("Split Mode") {
                activeModel?.updateMarkdownDocument({ $0.viewMode = .split }, isContentModification: false)
            }
            .disabled(!isActiveMarkdown)
            Button("Edit Mode") {
                activeModel?.updateMarkdownDocument({ $0.viewMode = .edit }, isContentModification: false)
            }
            .disabled(!isActiveMarkdown)
            Divider()
            Button("Save as PDF…") {
                activeModel?.markdownPendingExportPDFTrigger &+= 1
            }
            .disabled(!isActiveMarkdown)
        }
        CommandMenu("PDF") {
            Button((isActiveMarkdown ? showMarkdownSidebar : showPDFSidebar) ? "Hide Sidebar" : "Show Sidebar") {
                guard let model = activeModel else { return }
                if model.isMarkdownMode && !model.showWelcome {
                    model.showMarkdownSidebar.toggle()
                } else if model.isPDFMode {
                    model.showPDFSidebar.toggle()
                }
            }
                .keyboardShortcut("\\", modifiers: .command)
                .disabled(!isPDFMode && !isActiveMarkdown)
            Button(isActiveMarkdown ? "Find in Document…" : "Find in PDF…") {
                guard let model = activeModel else { return }
                if model.isMarkdownMode && !model.showWelcome {
                    model.openMarkdownSearch()
                } else if model.isPDFMode {
                    model.openPDFSearch()
                }
            }
                .keyboardShortcut("f", modifiers: .command)
                .disabled(!isPDFMode && !isActiveMarkdown)
            Button("Go to Page…") { activeModel?.focusPDFPageInput() }
                .keyboardShortcut("g", modifiers: .command)
                .disabled(!isPDFMode)
            Button(isCurrentBookmarked ? "Remove Bookmark" : "Bookmark Page") {
                activeModel?.toggleBookmarkCurrentPDFPage()
            }
                .keyboardShortcut("d", modifiers: .command)
                .disabled(!isPDFMode)
            Button(isZoomLocked ? "Unlock Zoom" : "Lock Zoom") {
                activeModel?.togglePDFZoomLock()
            }
                .keyboardShortcut("l", modifiers: .command)
                .disabled(!isPDFMode)
            Divider()
            Button("Organize Pages…") { activeModel?.showPDFPageOrganizer = true }
                .disabled(!isPDFMode)
            Button("Contact Sheet") { activeModel?.showPDFContactSheet = true }
                .disabled(!isPDFMode)
            Button("Slideshow") { activeModel?.showPDFSlideshow = true }
                .disabled(!isPDFMode)
            Button("Rotate Page Right") {
                guard let model = activeModel else { return }
                model.rotatePDFPages([model.currentPDFPageIndex], clockwise: true)
            }
                .keyboardShortcut("r", modifiers: .command)
                .disabled(!isPDFMode)
            Button("Rotate Page Left") {
                guard let model = activeModel else { return }
                model.rotatePDFPages([model.currentPDFPageIndex], clockwise: false)
            }
                .keyboardShortcut("r", modifiers: [.command, .shift])
                .disabled(!isPDFMode)
            Divider()
            Button("Insert Signature…") { activeModel?.showPDFSignatureDrawer = true }
                .disabled(!isPDFMode)
            Button("Verify Digital Signatures…") { activeModel?.openPDFInspector(tab: .signatures) }
                .disabled(!isPDFMode)
            Button("Digitally Sign PDF (DSC)…") { activeModel?.showPDFDigitalSignSheet = true }
                .keyboardShortcut("k", modifiers: [.command, .shift])
                .disabled(!isPDFMode)
            Button("Document Inspector…") { activeModel?.openPDFInspector(tab: .general) }
                .keyboardShortcut("i", modifiers: .command)
                .disabled(!isPDFMode)
        }
        CommandMenu("View") {
            Button(isTabbedSidebarVisible ? "Hide Library Sidebar" : "Show Library Sidebar") {
                activeModel?.toggleTabbedSidebar()
            }
            .keyboardShortcut("s", modifiers: [.command, .option])
            .disabled(!isTabbedModeActive)
            Divider()
            Button("Grid View") {
                UserDefaults.standard.set(WelcomeView.ViewMode.thumbnails.rawValue, forKey: "viewMode")
            }
            .disabled(activeModel?.isDedicatedWindow ?? false)
            Button("List View") {
                UserDefaults.standard.set(WelcomeView.ViewMode.list.rawValue, forKey: "viewMode")
            }
            .disabled(activeModel?.isDedicatedWindow ?? false)
            Button("Tabbed View") {
                UserDefaults.standard.set(WelcomeView.ViewMode.tabbed.rawValue, forKey: "viewMode")
            }
            .disabled(activeModel?.isDedicatedWindow ?? false)
        }
        CommandMenu("Tools") {
            Button("Pen") { activeModel?.selectTool(.pen) }
                .keyboardShortcut("p", modifiers: [])
                .disabled(disableCanvasTools)
            Button("Sharpie") { activeModel?.selectTool(.sharpie) }
                .keyboardShortcut("s", modifiers: [])
                .disabled(disableCanvasTools)
            Button("Highlighter") { activeModel?.selectTool(.highlighter) }
                .keyboardShortcut("m", modifiers: [])
                .disabled(disableCanvasTools)
            Button("Fill") { activeModel?.selectTool(.fill) }
                .keyboardShortcut("f", modifiers: [])
                .disabled(disableCanvasTools)
            Button("Shapes") { activeModel?.selectTool(.shape) }
                .keyboardShortcut("r", modifiers: [])
                .disabled(disableCanvasTools)
            Button("Text") { activeModel?.selectTool(.text) }
                .keyboardShortcut("t", modifiers: [])
                .disabled(disableCanvasTools)
            Button("Eraser") { activeModel?.selectTool(.eraser) }
                .keyboardShortcut("e", modifiers: [])
                .disabled(disableCanvasTools)
            Button("Select — Pointer") { activeModel?.selectTool(.pointer) }
                .keyboardShortcut("v", modifiers: [])
                .disabled(disableCanvasTools)
            Button("Select — Lasso") { activeModel?.selectTool(.select) }
                .keyboardShortcut("s", modifiers: [.shift])
                .disabled(disableCanvasTools)
            Divider()
            Button(isToolbarVisible ? "Hide Toolbar" : "Show Toolbar") {
                guard let model = activeModel else { return }
                if !model.isEditingText && !model.isMarkdownMode && !model.isSidebarTextInputFocused {
                    model.isToolbarVisible.toggle()
                }
            }
            .keyboardShortcut(.tab, modifiers: [])
            .disabled(disableCanvasTools)
        }
        CommandMenu("Arrange") {
            Button("Bring to Front") { activeModel?.bringSelectedToFront() }
                .keyboardShortcut("]", modifiers: .command)
                .disabled(disableSelectionArrange)
            Button("Bring Forward") { activeModel?.bringSelectedForward() }
                .keyboardShortcut("]", modifiers: [.command, .option])
                .disabled(disableSelectionArrange)
            Button("Send Backward") { activeModel?.sendSelectedBackward() }
                .keyboardShortcut("[", modifiers: [.command, .option])
                .disabled(disableSelectionArrange)
            Button("Send to Back") { activeModel?.sendSelectedToBack() }
                .keyboardShortcut("[", modifiers: .command)
                .disabled(disableSelectionArrange)
            Divider()
            Button("Cut Selection") { activeModel?.cutSelected() }
                .disabled(disableSelectionArrange)
        }
    }
}

// MARK: - Per-Window macOS NSWindow Accessor

#if os(macOS)
private struct WindowAccessor: NSViewRepresentable {
    let sessionId: UUID
    let model: DrawingModel
    let onWindowResolved: (NSWindow) -> Void

    func makeNSView(context: Context) -> NSView {
        let view = WindowObservingNSView()
        let coordinator = context.coordinator
        view.onAttachToWindow = { window in
            DispatchQueue.main.async {
                if coordinator.attach(to: window) {
                    onWindowResolved(window)
                }
            }
        }
        DispatchQueue.main.async {
            if let window = view.window, coordinator.attach(to: window) {
                onWindowResolved(window)
            }
        }
        return view
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        guard let window = nsView.window else { return }
        if context.coordinator.attach(to: window) {
            DispatchQueue.main.async {
                onWindowResolved(window)
            }
        }
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(sessionId: sessionId, model: model)
    }

    private final class WindowObservingNSView: NSView {
        var onAttachToWindow: ((NSWindow) -> Void)?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let window {
                onAttachToWindow?(window)
            }
        }
    }

    final class Coordinator: NSObject, NSWindowDelegate {
        let sessionId: UUID
        let model: DrawingModel
        private weak var attachedWindow: NSWindow?

        init(sessionId: UUID, model: DrawingModel) {
            self.sessionId = sessionId
            self.model = model
        }

        @discardableResult
        func attach(to window: NSWindow) -> Bool {
            guard attachedWindow !== window else { return false }
            attachedWindow = window
            window.delegate = self
            window.contentMinSize = NSSize(width: 800, height: 560)
            if window.isKeyWindow || window.isMainWindow {
                ActiveWindowRegistry.shared.markActive(model)
            }
            return true
        }

        func windowDidBecomeKey(_ notification: Notification) {
            ActiveWindowRegistry.shared.markActive(model)
        }

        func windowDidBecomeMain(_ notification: Notification) {
            ActiveWindowRegistry.shared.markActive(model)
        }

        func windowWillClose(_ notification: Notification) {
            model.flushAutoSave()
            ActiveWindowRegistry.shared.unregister(id: sessionId)
        }

        func windowShouldClose(_ sender: NSWindow) -> Bool {
            model.flushLastLocations()
            model.flushAutoSave(drainBackgroundQueue: true)
            let otherVisibleWindows = NSApp.windows.filter { win in
                win !== sender
                    && win.isVisible
                    && win.sheetParent == nil
                    && win.parent == nil
                    && win.styleMask.contains(.titled)
                    && !(win is NSPanel)
            }
            if model.isExternalFileSession {
                if ActiveWindowRegistry.shared.windowCount > 1 || !otherVisibleWindows.isEmpty {
                    return true
                }
                DispatchQueue.main.async {
                    NSApp.terminate(nil)
                }
                return false
            }
            if ActiveWindowRegistry.shared.windowCount > 1 || !otherVisibleWindows.isEmpty {
                return true
            }
            if model.isTabbedModeActive {
                return true
            }
            if !model.showWelcome {
                model.closeBoard()
                return false
            }
            return true
        }
    }
}
#endif
