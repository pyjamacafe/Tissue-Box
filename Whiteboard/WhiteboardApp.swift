import SwiftUI

@main
struct WhiteboardApp: App {
    @State private var model = DrawingModel()
    #if os(macOS)
    @State private var updater = UpdateManager()
    #endif

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environment(model)
                #if os(macOS)
                .environment(updater)
                #endif
                .onChange(of: model.currentBoardId) { _, _ in setTitle() }
                .onChange(of: model.showWelcome) { _, _ in setTitle() }
                .onChange(of: model.welcomeFolderName) { _, _ in setTitle() }
                .onAppear {
                    setTitle()
                    #if os(macOS)
                    updater.checkOnLaunchIfNeeded()
                    #endif
                }
                .onOpenURL { url in
                    model.openExternalFile(url: url)
                }
                #if os(macOS)
                .frame(minWidth: 800, minHeight: 560)
                .background(WindowAccessor(model: model))
                .onReceive(NotificationCenter.default.publisher(for: NSApplication.willTerminateNotification)) { _ in
                    model.flushAutoSave(drainBackgroundQueue: true)
                }
                #endif
        }
        #if os(macOS)
        .defaultSize(width: 1120, height: 740)
        .windowToolbarStyle(.unified)
        #endif
        .commands {
            CommandGroup(replacing: .appInfo) {
                Button("About Tissue Box") { model.showAbout = true }
                #if os(macOS)
                Button("Check for Updates…") {
                    updater.checkForUpdates(userInitiated: true)
                }
                #endif
            }
            CommandGroup(replacing: .appSettings) {
                Button("Settings…") { model.showSettingsSheet = true }
                    .keyboardShortcut(",", modifiers: .command)
            }
            CommandGroup(after: .saveItem) {
                Button("Open…") { model.openCmd() }
                    .keyboardShortcut("o", modifiers: .command)
                Button("Close Tissue") { model.closeBoard() }
                    .keyboardShortcut("w", modifiers: .command)
            }
            CommandGroup(after: .saveItem) {
                Button("Export PNG") { model.exportPNG() }
                Button("Export JPEG") { model.exportJPEG() }
                Button("Export PDF") { model.exportPDF() }
                if model.isPDFMode {
                    Button("Export PDF with Options…") { model.showPDFExportOptions = true }
                    Divider()
                    Button("Print PDF…") { model.printCurrentPDF() }
                        .keyboardShortcut("p", modifiers: .command)
                }
            }
            CommandMenu("PDF") {
                Button(model.showPDFSidebar ? "Hide Sidebar" : "Show Sidebar") {
                    model.showPDFSidebar.toggle()
                }
                    .keyboardShortcut("\\", modifiers: .command)
                    .disabled(!model.isPDFMode)
                Button("Find in PDF…") { model.openPDFSearch() }
                    .keyboardShortcut("f", modifiers: .command)
                    .disabled(!model.isPDFMode)
                Button("Go to Page…") { model.focusPDFPageInput() }
                    .keyboardShortcut("g", modifiers: .command)
                    .disabled(!model.isPDFMode)
                Button(model.isCurrentPDFPageBookmarked ? "Remove Bookmark" : "Bookmark Page") {
                    model.toggleBookmarkCurrentPDFPage()
                }
                    .keyboardShortcut("d", modifiers: .command)
                    .disabled(!model.isPDFMode)
                Button(model.isPDFZoomLocked ? "Unlock Zoom" : "Lock Zoom") {
                    model.togglePDFZoomLock()
                }
                    .keyboardShortcut("l", modifiers: .command)
                    .disabled(!model.isPDFMode)
                Divider()
                Button("Organize Pages…") { model.showPDFPageOrganizer = true }
                    .disabled(!model.isPDFMode)
                Button("Contact Sheet") { model.showPDFContactSheet = true }
                    .disabled(!model.isPDFMode)
                Button("Slideshow") { model.showPDFSlideshow = true }
                    .disabled(!model.isPDFMode)
                Button("Rotate Page Right") { model.rotatePDFPages([model.currentPDFPageIndex], clockwise: true) }
                    .keyboardShortcut("r", modifiers: .command)
                    .disabled(!model.isPDFMode)
                Button("Rotate Page Left") { model.rotatePDFPages([model.currentPDFPageIndex], clockwise: false) }
                    .keyboardShortcut("r", modifiers: [.command, .shift])
                    .disabled(!model.isPDFMode)
                Divider()
                Button("Insert Signature…") { model.showPDFSignatureDrawer = true }
                    .disabled(!model.isPDFMode)
                Button("Document Inspector…") { model.showPDFInspector = true }
                    .keyboardShortcut("i", modifiers: .command)
                    .disabled(!model.isPDFMode)
            }
            CommandMenu("Tools") {
                Button("Pen") { model.selectTool(.pen) }
                    .keyboardShortcut("p", modifiers: [])
                Button("Sharpie") { model.selectTool(.sharpie) }
                    .keyboardShortcut("s", modifiers: [])
                Button("Fill") { model.selectTool(.fill) }
                    .keyboardShortcut("f", modifiers: [])
                Button("Shapes") { model.selectTool(.shape) }
                    .keyboardShortcut("r", modifiers: [])
                Button("Text") { model.selectTool(.text) }
                    .keyboardShortcut("t", modifiers: [])
                Button("Eraser") { model.selectTool(.eraser) }
                    .keyboardShortcut("e", modifiers: [])
                Button("Pointer") { model.selectTool(.pointer) }
                    .keyboardShortcut("v", modifiers: [])
                Button("Lasso") { model.selectTool(.select) }
                    .keyboardShortcut("s", modifiers: [.shift])
                Divider()
                Button(model.isToolbarVisible ? "Hide Toolbar" : "Show Toolbar") {
                    if !model.isEditingText {
                        model.isToolbarVisible.toggle()
                    }
                }
                .keyboardShortcut(.tab, modifiers: [])
            }
        }
    }

    private func setTitle() {
        #if os(macOS)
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
        DispatchQueue.main.async {
            NSApp.windows.first?.title = t
        }
        #endif
    }
}


#if os(macOS)
struct WindowAccessor: NSViewRepresentable {
    let model: DrawingModel
    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        DispatchQueue.main.async {
            guard let window = view.window else { return }
            window.delegate = context.coordinator
            window.contentMinSize = NSSize(width: 800, height: 560)
        }
        return view
    }
    func updateNSView(_ nsView: NSView, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(model: model) }
    class Coordinator: NSObject, NSWindowDelegate {
        let model: DrawingModel
        init(model: DrawingModel) { self.model = model }
        func windowShouldClose(_ sender: NSWindow) -> Bool {
            model.flushAutoSave()
            if !model.showWelcome { model.closeBoard(); return false }
            return true
        }
    }
}
#endif
