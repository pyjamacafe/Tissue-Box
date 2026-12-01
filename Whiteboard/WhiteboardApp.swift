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
    }
}

// MARK: - Per-Window Independent Session View

private struct WindowSessionView: View {
    @State private var model = DrawingModel()
    @State private var sessionId = UUID()
    @State private var acceptsLaunchExternalURL = true
    @State private var hasHandledExternalURL = false
    @State private var lastHandledURL: (path: String, date: Date)? = nil

    #if os(macOS)
    let updater: UpdateManager
    @State private var hostWindow: NSWindow?
    #endif

    #if os(macOS)
    private var externalEventMatches: Set<String> {
        if model.showWelcome
            && !hasHandledExternalURL
            && acceptsLaunchExternalURL
            && ActiveWindowRegistry.shared.windowCount <= 1 {
            return ["*"]
        }
        return []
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
            .onChange(of: model.showWelcome) { _, isWelcome in
                if !isWelcome {
                    acceptsLaunchExternalURL = false
                }
                setTitle()
            }
            .onChange(of: model.welcomeFolderName) { _, _ in setTitle() }
            .onAppear {
                ActiveWindowRegistry.shared.register(id: sessionId, model: model)
                ActiveWindowRegistry.shared.markActive(model)
                if ActiveWindowRegistry.shared.windowCount > 1 {
                    acceptsLaunchExternalURL = false
                } else {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                        acceptsLaunchExternalURL = false
                    }
                }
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
            .frame(minWidth: 800, minHeight: 560)
            .background(
                WindowAccessor(
                    sessionId: sessionId,
                    model: model,
                    onWindowResolved: { window in
                        hostWindow = window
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
        model.openExternalFile(url: url)
        setTitle()
    }

    #if os(macOS)
    private func setTitle(for window: NSWindow? = nil) {
        // On the Welcome screen, NavigationSplitView manages the unified titlebar
        // via .navigationTitle / .navigationSubtitle.
        guard !model.showWelcome else { return }
        let t: String
        if let id = model.currentBoardId,
           let board = model.boards.first(where: { $0.id == id }) {
            t = "Tissue | \(board.name)"
        } else {
            t = "Tissue"
        }
        let targetWindow = window ?? hostWindow
        DispatchQueue.main.async {
            targetWindow?.title = t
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
        let showPDFSidebar = activeModel?.showPDFSidebar ?? false
        let isCurrentBookmarked = activeModel?.isCurrentPDFPageBookmarked ?? false
        let isZoomLocked = activeModel?.isPDFZoomLocked ?? false
        let isToolbarVisible = activeModel?.isToolbarVisible ?? true

        CommandGroup(replacing: .appInfo) {
            Button("About Tissue Box") { activeModel?.showAbout = true }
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
        CommandGroup(after: .saveItem) {
            Button("Open…") { activeModel?.openCmd() }
                .keyboardShortcut("o", modifiers: .command)
            Button("Close Tissue") {
                guard let model = activeModel else { return }
                if !model.showWelcome {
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
        CommandMenu("PDF") {
            Button(showPDFSidebar ? "Hide Sidebar" : "Show Sidebar") {
                activeModel?.showPDFSidebar.toggle()
            }
                .keyboardShortcut("\\", modifiers: .command)
                .disabled(!isPDFMode)
            Button("Find in PDF…") { activeModel?.openPDFSearch() }
                .keyboardShortcut("f", modifiers: .command)
                .disabled(!isPDFMode)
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
        CommandMenu("Tools") {
            Button("Pen") { activeModel?.selectTool(.pen) }
                .keyboardShortcut("p", modifiers: [])
            Button("Sharpie") { activeModel?.selectTool(.sharpie) }
                .keyboardShortcut("s", modifiers: [])
            Button("Fill") { activeModel?.selectTool(.fill) }
                .keyboardShortcut("f", modifiers: [])
            Button("Shapes") { activeModel?.selectTool(.shape) }
                .keyboardShortcut("r", modifiers: [])
            Button("Text") { activeModel?.selectTool(.text) }
                .keyboardShortcut("t", modifiers: [])
            Button("Eraser") { activeModel?.selectTool(.eraser) }
                .keyboardShortcut("e", modifiers: [])
            Button("Pointer") { activeModel?.selectTool(.pointer) }
                .keyboardShortcut("v", modifiers: [])
            Button("Lasso") { activeModel?.selectTool(.select) }
                .keyboardShortcut("s", modifiers: [.shift])
            Divider()
            Button(isToolbarVisible ? "Hide Toolbar" : "Show Toolbar") {
                guard let model = activeModel else { return }
                if !model.isEditingText {
                    model.isToolbarVisible.toggle()
                }
            }
            .keyboardShortcut(.tab, modifiers: [])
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
            model.flushAutoSave()
            let otherVisibleWindows = NSApp.windows.filter { win in
                win !== sender
                    && win.isVisible
                    && win.sheetParent == nil
                    && win.parent == nil
                    && win.styleMask.contains(.titled)
                    && !(win is NSPanel)
            }
            if ActiveWindowRegistry.shared.windowCount > 1 || !otherVisibleWindows.isEmpty {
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
