import SwiftUI
import UniformTypeIdentifiers
#if os(macOS)
import AppKit
#endif

struct WelcomeView: View {
    var model: DrawingModel
    let onStart: () -> Void
    #if os(macOS)
    @Environment(UpdateManager.self) private var updater
    @State private var isHoveringUpdate = false
    #endif

    enum SidebarSelection: Hashable {
        case all
        case recents
        case trash
        case folder(String)
    }

    enum ViewMode: String, CaseIterable { case list, thumbnails, tabbed }
    enum SortMode: String, CaseIterable {
        case name = "Name"
        case modified = "Date Modified"
        case created = "Date Created"
        case kind = "Kind"
        case folder = "Folder"

        var defaultAscending: Bool {
            switch self {
            case .modified, .created: return false
            case .name, .kind, .folder: return true
            }
        }
    }

    private struct UndoTrashToast: Equatable {
        let message: String
        let trashedIds: [String]
    }

    @AppStorage("viewMode") private var viewMode: ViewMode = .list
    @AppStorage("boardSort") private var sortRaw: String = SortMode.modified.rawValue
    @AppStorage("boardSortAscending") private var sortAscending: Bool = false
    @AppStorage("finderCollapsedFoldersJSON") private var collapsedFoldersJSON: String = "[]"

    // Persisted Finder-style List View column widths (shared via UserDefaults across sessions & windows)
    @AppStorage(FinderColumnSpec.nameStorageKey) private var nameColWidth: Double = FinderColumnSpec.nameDefault
    @AppStorage(FinderColumnSpec.modifiedStorageKey) private var modifiedColWidth: Double = FinderColumnSpec.modifiedDefault
    @AppStorage(FinderColumnSpec.createdStorageKey) private var createdColWidth: Double = FinderColumnSpec.createdDefault
    @AppStorage(FinderColumnSpec.kindStorageKey) private var kindColWidth: Double = FinderColumnSpec.kindDefault
    @AppStorage(FinderColumnSpec.folderStorageKey) private var folderColWidth: Double = FinderColumnSpec.folderDefault

    enum FinderColumnSpec {
        static let nameStorageKey = "finderListColWidth.name"
        static let modifiedStorageKey = "finderListColWidth.modified"
        static let createdStorageKey = "finderListColWidth.created"
        static let kindStorageKey = "finderListColWidth.kind"
        static let folderStorageKey = "finderListColWidth.folder"

        static let nameDefault: Double = 220
        static let modifiedDefault: Double = 140
        static let createdDefault: Double = 140
        static let kindDefault: Double = 80
        static let folderDefault: Double = 108

        static func defaultWidth(for column: SortMode) -> CGFloat {
            switch column {
            case .name: return CGFloat(nameDefault)
            case .modified: return CGFloat(modifiedDefault)
            case .created: return CGFloat(createdDefault)
            case .kind: return CGFloat(kindDefault)
            case .folder: return CGFloat(folderDefault)
            }
        }

        static func bounds(for column: SortMode) -> ClosedRange<CGFloat> {
            switch column {
            case .name: return 110...900
            case .modified: return 88...360
            case .created: return 88...360
            case .kind: return 56...240
            case .folder: return 68...340
            }
        }

        static func clamped(_ value: Double, for column: SortMode) -> CGFloat {
            guard value.isFinite else { return defaultWidth(for: column) }
            let range = bounds(for: column)
            return min(range.upperBound, max(range.lowerBound, CGFloat(value.rounded())))
        }
    }

    @State private var draggedListGroupDropKey: String? = nil

    /// Finder-style list selection state (single click, Cmd+click toggle, Shift+click range,
    /// Up/Down + Shift+Up/Down keyboard navigation, and Cmd+A select-all).
    nonisolated struct FinderListSelection: Equatable, Sendable {
        var selectedIds: Set<String> = []
        var anchorId: String? = nil
        var cursorId: String? = nil

        mutating func clear() {
            selectedIds.removeAll()
            anchorId = nil
            cursorId = nil
        }

        mutating func selectSingle(_ id: String) {
            selectedIds = [id]
            anchorId = id
            cursorId = id
        }

        mutating func selectAll(orderedIds: [String]) {
            selectedIds = Set(orderedIds)
            if anchorId == nil || !selectedIds.contains(anchorId!) {
                anchorId = orderedIds.first
            }
            if cursorId == nil || !selectedIds.contains(cursorId!) {
                cursorId = orderedIds.last
            }
        }

        mutating func prune(validIds: Set<String>) {
            selectedIds.formIntersection(validIds)
            if let a = anchorId, !validIds.contains(a) { anchorId = nil }
            if let c = cursorId, !validIds.contains(c) { cursorId = nil }
        }

        mutating func click(
            id: String,
            orderedIds: [String],
            toggleModifier: Bool,
            rangeModifier: Bool
        ) {
            if rangeModifier {
                let anchor = anchorId ?? cursorId ?? id
                if let aIdx = orderedIds.firstIndex(of: anchor),
                   let bIdx = orderedIds.firstIndex(of: id) {
                    let lo = min(aIdx, bIdx)
                    let hi = max(aIdx, bIdx)
                    let rangeSet = Set(orderedIds[lo...hi])
                    if toggleModifier {
                        selectedIds.formUnion(rangeSet)
                    } else {
                        selectedIds = rangeSet
                    }
                    anchorId = anchor
                    cursorId = id
                } else {
                    selectSingle(id)
                }
            } else if toggleModifier {
                if selectedIds.contains(id) {
                    selectedIds.remove(id)
                    if cursorId == id {
                        cursorId = orderedIds.first(where: { selectedIds.contains($0) })
                    }
                    if anchorId == id {
                        anchorId = cursorId
                    }
                } else {
                    selectedIds.insert(id)
                    anchorId = id
                    cursorId = id
                }
            } else {
                selectSingle(id)
            }
        }

        mutating func move(direction: Int, extend: Bool, orderedIds: [String]) {
            guard !orderedIds.isEmpty else { return }
            if selectedIds.isEmpty || cursorId == nil {
                let target = direction >= 0 ? orderedIds[0] : orderedIds[orderedIds.count - 1]
                selectSingle(target)
                return
            }
            let curIdx = cursorId.flatMap { orderedIds.firstIndex(of: $0) }
                ?? (direction >= 0 ? -1 : orderedIds.count)
            let nextIdx = max(0, min(orderedIds.count - 1, curIdx + (direction >= 0 ? 1 : -1)))
            let nextId = orderedIds[nextIdx]
            if extend {
                let anchor = anchorId ?? cursorId ?? nextId
                let aIdx = orderedIds.firstIndex(of: anchor) ?? nextIdx
                let lo = min(aIdx, nextIdx)
                let hi = max(aIdx, nextIdx)
                selectedIds = Set(orderedIds[lo...hi])
                anchorId = anchor
                cursorId = nextId
            } else {
                selectSingle(nextId)
            }
        }

        func orderedSelectedIds(in orderedIds: [String]) -> [String] {
            orderedIds.filter { selectedIds.contains($0) }
        }
    }

    @State private var listSelection = FinderListSelection()
    #if os(macOS)
    @State private var keyEventMonitor: Any? = nil
    #endif

    struct FolderBoardGroup: Identifiable {
        let id: String
        let folderId: String?
        let name: String
        let isUnfiled: Bool
        let boards: [BoardMeta]
    }

    static let unfiledGroupKey = "__unfiled__"

    private var collapsedListFolderKeys: Set<String> {
        guard let data = collapsedFoldersJSON.data(using: .utf8),
              let arr = try? JSONDecoder().decode([String].self, from: data) else {
            return []
        }
        return Set(arr)
    }

    private func toggleListFolderCollapsed(_ key: String) {
        var next = collapsedListFolderKeys
        if next.contains(key) {
            next.remove(key)
        } else {
            next.insert(key)
        }
        if let data = try? JSONEncoder().encode(Array(next).sorted()),
           let str = String(data: data, encoding: .utf8) {
            collapsedFoldersJSON = str
        }
    }

    @State private var columnVisibility: NavigationSplitViewVisibility = .all
    @State private var selection: SidebarSelection = .recents
    @State private var searchText = ""
    @State private var isSearchPresented = false

    @State private var showNewFolder = false
    @State private var newFolderName = ""
    @State private var showRenameFolder = false
    @State private var renameFolderId: String?
    @State private var renameFolderText = ""

    @State private var renamingId: String?
    @State private var renameText = ""
    @State private var pendingOpenBoardId: String?
    @State private var pendingOpenTask: DispatchWorkItem?

    @State private var hoveredBoard: String?
    @State private var hoveredSidebar: SidebarSelection?
    @State private var isHoveringSettings = false
    @State private var isHoveringHelp = false
    @State private var isHoveringAbout = false
    @State private var dropTargetedFolder: SidebarSelection?

    @State private var showEmptyTrashAlert = false
    @State private var permanentDeleteEntry: TrashEntry?

    @State private var undoToast: UndoTrashToast?
    @State private var toastDismissTask: DispatchWorkItem?

    @State private var showingWelcomeExporter = false
    @State private var welcomeExportDocument = ExportDocument(data: Data())
    @State private var welcomeExportType: UTType = .png
    @State private var welcomeExportName = "Tissue.png"

    private enum BoardExportKind { case png, jpeg, pdf, scenesPDF, html, markdown, wb }

    @FocusState private var renameFocused: Bool
    @FocusState private var contentFocused: Bool

    private var sortMode: SortMode { SortMode(rawValue: sortRaw) ?? .modified }
    private var isDark: Bool { model.appSettings.isDarkMode }

    private var activeFolderId: String? {
        if case .folder(let id) = selection { return id }
        return nil
    }

    private var sectionTitle: String {
        switch selection {
        case .all: return "All Tissues"
        case .recents: return "Recents"
        case .trash: return "Recently Deleted"
        case .folder(let id):
            return model.folders.first(where: { $0.id == id })?.name ?? "Folder"
        }
    }

    private func syncWelcomeFolderName(for sel: SidebarSelection) {
        switch sel {
        case .folder(let id):
            model.welcomeFolderName = model.folders.first(where: { $0.id == id })?.name
        case .recents:
            model.welcomeFolderName = "Recents"
        case .trash:
            model.welcomeFolderName = "Recently Deleted"
        case .all:
            model.welcomeFolderName = nil
        }
    }

    var body: some View {
        NavigationSplitView(columnVisibility: $columnVisibility) {
            sidebar
                .walkthroughAnchor(.welcomeSidebar)
                .navigationSplitViewColumnWidth(min: 220, ideal: 220, max: 260)
        } detail: {
            ZStack(alignment: .bottom) {
                mainContent
                    .walkthroughAnchor(.welcomeContent)
                    .frame(minWidth: 240, maxWidth: .infinity, maxHeight: .infinity)

                if let toast = undoToast {
                    undoToastView(toast)
                        .padding(.bottom, 20)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            #if os(macOS)
            .background(isDark ? Color(red: 18/255, green: 18/255, blue: 20/255) : Color(.windowBackgroundColor))
            #else
            .background(isDark ? Color.black : Color(.systemBackground))
            #endif
            .animation(.spring(response: 0.28, dampingFraction: 0.85), value: undoToast)
            .navigationTitle(sectionTitle)
            #if os(macOS)
            .navigationSubtitle(headerSubtitle)
            #endif
            .searchable(text: $searchText, isPresented: $isSearchPresented, placement: .toolbar, prompt: "Search")
            .toolbar {
                titlebarToolbarItems
            }
        }
        .navigationSplitViewStyle(.balanced)
        #if os(macOS)
        .background(SidebarNoAutoCollapseAccessor())
        #endif
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .foregroundColor(isDark ? .white : .primary)
        .colorScheme(isDark ? .dark : .light)
        .accentColor(isDark ? Color(red: 0.45, green: 0.78, blue: 1.0) : nil)
        .onAppear {
            model.loadTrash()
            syncWelcomeFolderName(for: selection)
            if ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil {
                model.prepareFirstLaunchOnboardingIfNeeded()
            }
            contentFocused = true
            #if os(macOS)
            installListKeyMonitor()
            #endif
        }
        .onDisappear {
            #if os(macOS)
            removeListKeyMonitor()
            #endif
        }
        .overlayPreferenceValue(WalkthroughAnchorKey.self) { anchors in
            if model.showWelcomeWalkthrough {
                WalkthroughOverlayView(mode: .welcome, model: model, anchors: anchors)
            }
        }
        .onDrop(
            of: ExternalFileDrop.documentDropUTTypes,
            isTargeted: Binding(
                get: { model.isExternalFileDragTargeted },
                set: { model.isExternalFileDragTargeted = $0 }
            )
        ) { providers in
            let targetFolderId = activeFolderId
            return ExternalFileDrop.loadDroppedFiles(from: providers, allowImages: false) { payloads, unsupported in
                model.handleDroppedFiles(
                    payloads,
                    unsupportedCount: unsupported,
                    folderId: targetFolderId,
                    allowImages: false
                )
            }
        }
        .onChange(of: selection) { _, newSelection in
            syncWelcomeFolderName(for: newSelection)
            listSelection.clear()
        }
        .onChange(of: viewMode) { _, _ in
            listSelection.clear()
        }
        .onChange(of: searchText) { _, _ in
            listSelection.prune(validIds: Set(visibleListBoardIds))
        }
        .background(welcomeKeyboardShortcuts)
        .alert("New Folder", isPresented: $showNewFolder) {
            TextField("Folder name", text: $newFolderName)
            Button("Create") {
                let name = newFolderName.trimmingCharacters(in: .whitespaces)
                if !name.isEmpty { model.createFolder(name: name) }
                newFolderName = ""
            }
            Button("Cancel", role: .cancel) { newFolderName = "" }
        } message: { Text("Enter a name for the new folder") }
        .alert("Rename Folder", isPresented: $showRenameFolder) {
            TextField("Folder name", text: $renameFolderText)
            Button("Rename") {
                let name = renameFolderText.trimmingCharacters(in: .whitespaces)
                if !name.isEmpty, let id = renameFolderId { model.renameFolder(id: id, to: name) }
                renameFolderId = nil
            }
            Button("Cancel", role: .cancel) { renameFolderId = nil }
        } message: { Text("Enter a new name for the folder") }
        .alert("Empty Trash?", isPresented: $showEmptyTrashAlert) {
            Button("Empty Trash", role: .destructive) { model.emptyTrash() }
            Button("Cancel", role: .cancel) { }
        } message: {
            Text("All \(model.trashedBoards.count) deleted tissues will be permanently removed. This cannot be undone.")
        }
        .alert("Delete Permanently?", isPresented: Binding(
            get: { permanentDeleteEntry != nil },
            set: { if !$0 { permanentDeleteEntry = nil } }
        )) {
            Button("Delete Permanently", role: .destructive) {
                if let entry = permanentDeleteEntry {
                    model.permanentlyDeleteTrashedBoard(id: entry.id)
                }
                permanentDeleteEntry = nil
            }
            Button("Cancel", role: .cancel) { permanentDeleteEntry = nil }
        } message: {
            Text("\"\(permanentDeleteEntry?.name ?? "")\" will be permanently deleted. This cannot be undone.")
        }
        .fileExporter(
            isPresented: $showingWelcomeExporter,
            document: welcomeExportDocument,
            contentType: welcomeExportType,
            defaultFilename: welcomeExportName
        ) { result in
            if case .failure(let error) = result {
                model.lastErrorMessage = "Export failed: \(error.localizedDescription)"
            }
        }
    }

    // MARK: - Keyboard Shortcuts

    private var welcomeKeyboardShortcuts: some View {
        Group {
            Button("") { createNewBoard() }
                .keyboardShortcut("n", modifiers: .command)
            Button("") { createNewMarkdownBoard() }
                .keyboardShortcut("n", modifiers: [.command, .shift])
            Button("") { isSearchPresented = true }
                .keyboardShortcut("f", modifiers: .command)
            Button("") { handleEscape() }
                .keyboardShortcut(.escape, modifiers: [])
        }
        .hidden()
        .frame(width: 0, height: 0)
    }

    private func handleEscape() {
        if renamingId != nil {
            renamingId = nil
            renameFocused = false
        } else if !listSelection.selectedIds.isEmpty {
            listSelection.clear()
        } else if !searchText.isEmpty || isSearchPresented {
            searchText = ""
            isSearchPresented = false
        }
    }

    #if os(macOS)
    private var isMacTextInputFocused: Bool {
        guard let responder = NSApp.keyWindow?.firstResponder else { return false }
        return responder is NSTextView
    }

    private func installListKeyMonitor() {
        removeListKeyMonitor()
        keyEventMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            guard viewMode == .list,
                  selection != .trash,
                  renamingId == nil,
                  !showNewFolder,
                  !showRenameFolder,
                  !showEmptyTrashAlert,
                  permanentDeleteEntry == nil,
                  !isMacTextInputFocused else {
                return event
            }
            let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            let visibleIds = visibleListBoardIds

            // Up Arrow (126) / Down Arrow (125)
            if event.keyCode == 126 || event.keyCode == 125 {
                let disallowed = flags.subtracting([.shift, .numericPad, .function])
                guard disallowed.isEmpty, !visibleIds.isEmpty else { return event }
                let direction = event.keyCode == 126 ? -1 : 1
                listSelection.move(
                    direction: direction,
                    extend: flags.contains(.shift),
                    orderedIds: visibleIds
                )
                return nil
            }

            // Return (36) / Keypad Enter (76) -> Rename selected single item
            if (event.keyCode == 36 || event.keyCode == 76) && flags.subtracting([.numericPad, .function]).isEmpty {
                if listSelection.selectedIds.count == 1,
                   let id = listSelection.selectedIds.first,
                   let board = displayedBoards.first(where: { $0.id == id }) {
                    startRename(board)
                    return nil
                }
            }

            // Cmd+A -> Select All visible list rows
            if event.keyCode == 0 && flags == .command && !visibleIds.isEmpty {
                listSelection.selectAll(orderedIds: visibleIds)
                return nil
            }

            // Cmd+Delete -> Move selected rows to Trash
            if event.keyCode == 51 && flags == .command && !listSelection.selectedIds.isEmpty {
                let targets = displayedBoards.filter { listSelection.selectedIds.contains($0.id) }
                if !targets.isEmpty {
                    trashBoards(targets)
                    listSelection.clear()
                    return nil
                }
            }

            return event
        }
    }

    private func removeListKeyMonitor() {
        if let monitor = keyEventMonitor {
            NSEvent.removeMonitor(monitor)
            keyEventMonitor = nil
        }
    }
    #endif

    // MARK: - Sidebar

    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 0) {
            // App brand header
            HStack(spacing: 10) {
                Image("logo")
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(width: 26, height: 26)
                Text("Tissue Box")
                    .font(.system(size: 18, weight: .bold, design: .rounded))
                Spacer()
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)
            .padding(.bottom, 12)

            ScrollView {
                VStack(alignment: .leading, spacing: 2) {
                    sidebarSectionLabel("Library")

                    sidebarRow(
                        target: .recents,
                        icon: "clock",
                        title: "Recents",
                        count: recentBoards.count
                    )

                    sidebarRow(
                        target: .all,
                        icon: "square.grid.2x2",
                        title: "All Tissues",
                        count: model.boards.count,
                        acceptsDrop: true,
                        onDropBoardIds: { ids in
                            let unpacked = ids.flatMap { $0.split(separator: "\n").map(String.init) }
                            for id in unpacked { model.moveBoard(boardId: id, toFolder: nil) }
                        }
                    )

                    sidebarRow(
                        target: .trash,
                        icon: "trash",
                        title: "Recently Deleted",
                        count: model.trashedBoards.count,
                        tint: model.trashedBoards.isEmpty ? nil : .secondary
                    )
                    .contextMenu {
                        Button(role: .destructive) {
                            showEmptyTrashAlert = true
                        } label: {
                            Label("Empty Recently Deleted", systemImage: "trash.slash")
                        }
                        .disabled(model.trashedBoards.isEmpty)
                    }

                    // Folders header with inline '+' button
                    HStack {
                        sidebarSectionLabel("Folders")
                        Spacer()
                        Button(action: { showNewFolder = true }) {
                            Image(systemName: "plus")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundColor(.secondary)
                                .frame(width: 22, height: 22)
                                .background(Color.primary.opacity(0.06))
                                .clipShape(RoundedRectangle(cornerRadius: 5))
                        }
                        .buttonStyle(.plain)
                        .help("New Folder")
                        .pointingHand()
                        .padding(.trailing, 8)
                        .padding(.top, 12)
                    }

                    if model.folders.isEmpty {
                        Text("No folders yet")
                            .font(.caption)
                            .foregroundColor(.secondary.opacity(0.75))
                            .padding(.horizontal, 16)
                            .padding(.vertical, 6)
                    } else {
                        ForEach(model.folders) { folder in
                            sidebarRow(
                                target: .folder(folder.id),
                                icon: "folder.fill",
                                title: folder.name,
                                count: model.boardIdsInFolder(folder.id).count,
                                tint: .accentColor,
                                acceptsDrop: true,
                                onDropBoardIds: { ids in
                                    let unpacked = ids.flatMap { $0.split(separator: "\n").map(String.init) }
                                    for id in unpacked { model.moveBoard(boardId: id, toFolder: folder.id) }
                                }
                            )
                            .contextMenu {
                                Button {
                                    renameFolderId = folder.id
                                    renameFolderText = folder.name
                                    showRenameFolder = true
                                } label: {
                                    Label("Rename", systemImage: "pencil")
                                }
                                Divider()
                                Button(role: .destructive) {
                                    if selection == .folder(folder.id) { selection = .all }
                                    model.deleteFolder(id: folder.id)
                                } label: {
                                    Label("Delete", systemImage: "trash")
                                }
                            }
                        }
                    }
                }
                .padding(.horizontal, 10)
                .padding(.bottom, 16)
            }

            #if os(macOS)
            if let update = updater.availableUpdate {
                Divider()
                    .padding(.horizontal, 12)
                sidebarUpdateButton(update)
                    .padding(.horizontal, 10)
                    .padding(.top, 10)
                    .padding(.bottom, 4)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            #endif

            Divider()
                .padding(.horizontal, 12)
            VStack(spacing: 4) {
                sidebarSettingsButton
                Divider()
                    .padding(.horizontal, 2)
                HStack(spacing: 4) {
                    Text("v\(appShortVersion)")
                        .font(.system(size: 11).monospacedDigit())
                        .foregroundColor(.secondary.opacity(0.7))
                        .padding(.leading, 8)
                    Spacer()
                    sidebarFooterIconButton(
                        icon: "questionmark.circle",
                        tooltip: "Help & Shortcuts",
                        isHovered: isHoveringHelp,
                        onHover: { isHoveringHelp = $0 },
                        action: { model.showHelp = true }
                    )
                    sidebarFooterIconButton(
                        icon: "info.circle",
                        tooltip: "About Tissue Box",
                        isHovered: isHoveringAbout,
                        onHover: { isHoveringAbout = $0 },
                        action: { model.showAbout = true }
                    )
                }
                .padding(.top, 2)
            }
            .padding(.horizontal, 10)
            .padding(.top, 6)
            .padding(.bottom, 8)
        }
        #if os(macOS)
        .animation(.easeOut(duration: 0.2), value: updater.availableUpdate?.version)
        #endif
    }

    private var appShortVersion: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
    }

    private func sidebarFooterIconButton(
        icon: String,
        tooltip: String,
        isHovered: Bool,
        onHover: @escaping (Bool) -> Void,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 14))
                .foregroundColor(isHovered ? .primary : .secondary)
                .frame(width: 28, height: 26)
                .background(
                    RoundedRectangle(cornerRadius: 6)
                        .fill(isHovered ? Color.primary.opacity(0.08) : Color.clear)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover(perform: onHover)
        .pointingHand()
        .help(tooltip)
    }

    private var sidebarSettingsButton: some View {
        Button {
            model.showSettingsSheet = true
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "gearshape")
                    .font(.system(size: 13))
                    .foregroundColor(.secondary)
                    .frame(width: 18)
                Text("Settings")
                    .font(.system(size: 13, weight: .regular))
                    .foregroundColor(.primary)
                    .lineLimit(1)
                Spacer()
                #if os(macOS)
                Text("⌘,")
                    .font(.system(size: 11))
                    .foregroundColor(.secondary.opacity(0.65))
                #endif
            }
            .padding(.vertical, 7)
            .padding(.horizontal, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 7)
                    .fill(isHoveringSettings ? Color.primary.opacity(0.06) : Color.clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { isHoveringSettings = $0 }
        .pointingHand()
        .help("Global Settings, Defaults & Backup (⌘,)")
    }

    #if os(macOS)
    private func sidebarUpdateButton(_ update: ReleaseUpdateInfo) -> some View {
        let subtitle: String = {
            switch updater.state {
            case .downloading(_, let progress, _, _):
                return "Downloading… \(Int((progress * 100).rounded()))%"
            case .verifying:
                return "Verifying download…"
            case .installing:
                return "Installing & relaunching…"
            default:
                return "v\(update.version) · Click to update"
            }
        }()

        let isBusy: Bool = {
            switch updater.state {
            case .downloading, .verifying, .installing: return true
            default: return false
            }
        }()

        return Button {
            updater.presentAvailableUpdate()
        } label: {
            HStack(spacing: 9) {
                if isBusy {
                    ProgressView()
                        .controlSize(.small)
                        .frame(width: 18, height: 18)
                } else {
                    Image(systemName: "arrow.down.circle.fill")
                        .font(.system(size: 16))
                        .foregroundColor(.accentColor)
                        .frame(width: 18, height: 18)
                }

                VStack(alignment: .leading, spacing: 1) {
                    Text(isBusy ? "Updating Tissue Box" : "Update Available")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(.primary)
                        .lineLimit(1)
                    Text(subtitle)
                        .font(.system(size: 11))
                        .foregroundColor(.secondary)
                        .lineLimit(1)
                }

                Spacer(minLength: 4)

                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundColor(.secondary.opacity(0.75))
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 8)
                    .fill(Color.accentColor.opacity(isHoveringUpdate ? 0.18 : 0.11))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 8)
                    .stroke(Color.accentColor.opacity(isHoveringUpdate ? 0.45 : 0.25), lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(.plain)
        .onHover { isHoveringUpdate = $0 }
        .pointingHand()
        .help("View release notes and update to Tissue Box v\(update.version)")
    }
    #endif

    private func sidebarSectionLabel(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 11, weight: .semibold))
            .foregroundColor(.secondary)
            .textCase(.uppercase)
            .padding(.horizontal, 8)
            .padding(.top, 14)
            .padding(.bottom, 4)
    }

    @ViewBuilder
    private func sidebarRow(
        target: SidebarSelection,
        icon: String,
        title: String,
        count: Int,
        tint: Color? = nil,
        acceptsDrop: Bool = false,
        onDropBoardIds: (([String]) -> Void)? = nil
    ) -> some View {
        let isSelected = selection == target
        let isHovered = hoveredSidebar == target
        let isDropTarget = dropTargetedFolder == target

        let row = Button(action: { selection = target }) {
            HStack(spacing: 8) {
                Image(systemName: icon)
                    .font(.system(size: 13))
                    .foregroundColor(isSelected ? .accentColor : (tint ?? .secondary))
                    .frame(width: 18)
                Text(title)
                    .font(.system(size: 13, weight: isSelected ? .semibold : .regular))
                    .lineLimit(1)
                Spacer()
                if count > 0 {
                    Text("\(count)")
                        .font(.system(size: 11, weight: .medium).monospacedDigit())
                        .foregroundColor(isSelected ? .accentColor : .secondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1)
                        .background(isSelected ? Color.accentColor.opacity(0.14) : Color.primary.opacity(0.06))
                        .clipShape(Capsule())
                }
            }
            .padding(.vertical, 7)
            .padding(.horizontal, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 7)
                    .fill(
                        isDropTarget ? Color.accentColor.opacity(0.24) :
                        isSelected ? Color.accentColor.opacity(0.14) :
                        isHovered ? Color.primary.opacity(0.06) : Color.clear
                    )
            )
            .overlay(
                RoundedRectangle(cornerRadius: 7)
                    .stroke(isDropTarget ? Color.accentColor : Color.clear, lineWidth: 1.5)
            )
            .scaleEffect(isDropTarget ? 1.02 : 1.0)
            .animation(.easeOut(duration: 0.12), value: isDropTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hoveredSidebar = $0 ? target : nil }
        .pointingHand()

        if acceptsDrop, let onDropBoardIds {
            let targetFolderId: String? = {
                if case .folder(let fid) = target { return fid }
                return nil
            }()
            row.onDrop(
                of: ExternalFileDrop.folderDropUTTypes,
                isTargeted: Binding(
                    get: { dropTargetedFolder == target },
                    set: { targeted in
                        dropTargetedFolder = targeted ? target : (dropTargetedFolder == target ? nil : dropTargetedFolder)
                    }
                )
            ) { providers in
                if ExternalFileDrop.hasSupportedDocumentProvider(providers) {
                    return ExternalFileDrop.loadDroppedFiles(from: providers, allowImages: false) { payloads, unsupported in
                        model.handleDroppedFiles(
                            payloads,
                            unsupportedCount: unsupported,
                            folderId: targetFolderId,
                            allowImages: false
                        )
                    }
                }
                return ExternalFileDrop.loadPlainTextStrings(from: providers) { items in
                    let validIds = items
                        .flatMap { $0.split(separator: "\n").map(String.init) }
                        .filter { id in model.boards.contains(where: { $0.id == id }) }
                    guard !validIds.isEmpty else { return }
                    onDropBoardIds(validIds)
                }
            }
        } else {
            row
        }
    }

    // MARK: - Main Content

    private var mainContent: some View {
        VStack(spacing: 0) {
            if selection == .trash {
                trashContent
            } else {
                boardsContent
            }
        }
    }

    // MARK: - Unified Titlebar Toolbar

    @ToolbarContentBuilder
    private var titlebarToolbarItems: some ToolbarContent {
        if selection == .trash {
            if !model.trashedBoards.isEmpty {
                ToolbarItem(placement: .primaryAction) {
                    Button(role: .destructive, action: { showEmptyTrashAlert = true }) {
                        Label("Empty Trash", systemImage: "trash")
                    }
                    .pointingHand()
                }
            }

            ToolbarItem(placement: .automatic) {
                Button(action: { model.cycleThemeMode() }) {
                    Image(systemName: model.appSettings.themeMode.systemImage)
                }
                .help(model.appSettings.themeMode.toggleTooltip)
                .pointingHand()
            }
        } else {
            // Order: New (Tissue / Markdown), Open, Search, Theme toggle, then Sort & View
            ToolbarItem(placement: .automatic) {
                Menu {
                    Button(action: createNewBoard) {
                        Label("Tissue", systemImage: "scribble.variable")
                    }
                    Button(action: createNewMarkdownBoard) {
                        Label("Markdown", systemImage: "doc.text")
                    }
                } label: {
                    Label("New", systemImage: "plus")
                }
                .help("New (Tissue ⌘N · Markdown ⌘⇧N)")
                .pointingHand()
            }

            ToolbarItem(placement: .automatic) {
                Button(action: { model.pendingAction = .open }) {
                    Image(systemName: "folder")
                }
                .help("Open .wb, .pdf, or .md File…")
                .pointingHand()
            }

            #if compiler(>=6.2)
            if #available(macOS 26.0, iOS 26.0, *) {
                DefaultToolbarItem(kind: .search, placement: .automatic)
            }
            #endif

            ToolbarItem(placement: .automatic) {
                Button(action: { model.cycleThemeMode() }) {
                    Image(systemName: model.appSettings.themeMode.systemImage)
                }
                .help(model.appSettings.themeMode.toggleTooltip)
                .pointingHand()
            }

            ToolbarItem(placement: .automatic) {
                Menu {
                    ForEach([SortMode.name, .modified, .created, .kind], id: \.self) { mode in
                        Button {
                            toggleSortColumn(mode)
                        } label: {
                            HStack {
                                Text(mode.rawValue)
                                if sortMode == mode || (mode == .name && sortMode == .folder) {
                                    Image(systemName: sortAscending ? "chevron.up" : "chevron.down")
                                }
                            }
                        }
                    }
                } label: {
                    Image(systemName: "arrow.up.arrow.down")
                }
                .help("Sort: \(sortMode.rawValue) (\(sortAscending ? "Ascending" : "Descending"))")
                .pointingHand()
            }

            ToolbarItem(placement: .automatic) {
                Picker("View", selection: $viewMode) {
                    Image(systemName: "square.grid.2x2")
                        .tag(ViewMode.thumbnails)
                        .accessibilityLabel("Grid View")
                        .help("Grid View")
                    Image(systemName: "list.bullet")
                        .tag(ViewMode.list)
                        .accessibilityLabel("List View")
                        .help("List View")
                    Image(systemName: "sidebar.left")
                        .tag(ViewMode.tabbed)
                        .accessibilityLabel("Tabbed View")
                        .help("Tabbed View")
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .frame(width: 112)
                .help("View Mode (Grid · List · Tabbed)")
                .pointingHand()
            }
        }
    }

    private var headerSubtitle: String {
        if selection == .trash {
            let n = model.trashedBoards.count
            return n == 0 ? "No deleted tissues" : "\(n) \(n == 1 ? "item" : "items") · Auto-deleted after 30 days"
        }
        let n = displayedBoards.count
        let base = "\(n) \(n == 1 ? "tissue" : "tissues")"
        if viewMode == .list && listSelection.selectedIds.count > 1 {
            return "\(base) · \(listSelection.selectedIds.count) selected"
        }
        return base
    }

    // MARK: - Boards Grid / List

    private static let cardThumbHeight: CGFloat = 186
    private static let canvasCardWidth: CGFloat = 186
    private static let pdfCardWidth: CGFloat = 138
    private static let cardFooterHeight: CGFloat = 54
    private static let cardTotalHeight: CGFloat = cardThumbHeight + 1 + cardFooterHeight

    private var boardsContent: some View {
        Group {
            if displayedBoards.isEmpty {
                ScrollView {
                    emptyState
                }
            } else if viewMode == .thumbnails {
                ScrollView {
                    WrappingCardFlowLayout(horizontalSpacing: 18, verticalSpacing: 18) {
                        ForEach(displayedBoards) { board in
                            thumbnailCell(board)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 24)
                    .padding(.vertical, 20)
                }
            } else {
                finderListView
            }
        }
        .focusable()
        .focused($contentFocused)
        .focusEffectDisabled()
    }

    // MARK: - Thumbnail Cell

    private func thumbnailCell(_ board: BoardMeta) -> some View {
        let _ = model.thumbnailRevision
        let isPDF = board.pdfPageCount != nil
        let isMD = board.isMarkdown
        let isPortraitDoc = isPDF || isMD
        let cardWidth = isPortraitDoc ? Self.pdfCardWidth : Self.canvasCardWidth
        let thumbHeight = Self.cardThumbHeight
        let thumbRequestSize = isPortraitDoc ? CGSize(width: 276, height: 372) : CGSize(width: 372, height: 372)
        let img = model.thumbnail(for: board.id, size: thumbRequestSize)
        let isHovered = hoveredBoard == board.id
        let folderBadge = (selection == .all || selection == .recents) ? model.folderName(forBoardId: board.id) : nil

        return VStack(spacing: 0) {
            // Canvas cards: exact 1:1 square (186×186); PDF cards: vertical portrait (138×186).
            // Both card types share the exact same preview height (186) + divider (1) + footer (54) = 241pt.
            ZStack(alignment: .topTrailing) {
                Color.clear
                    .frame(width: cardWidth, height: thumbHeight)
                    .overlay {
                        if let img {
                            #if os(macOS)
                            Image(nsImage: img)
                                .resizable()
                                .scaledToFill()
                                .frame(width: cardWidth, height: thumbHeight, alignment: .top)
                                .clipped()
                            #else
                            Image(uiImage: img)
                                .resizable()
                                .scaledToFill()
                                .frame(width: cardWidth, height: thumbHeight, alignment: .top)
                                .clipped()
                            #endif
                        } else {
                            BlankCanvasPreview(
                                background: model.appSettings.canvasBackground,
                                isDarkMode: isDark,
                                isWarmPaper: model.appSettings.isWarmPaper
                            )
                        }
                    }
                    .clipped()

                if board.isPinned {
                    Image(systemName: "pin.fill")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundColor(.orange)
                        .padding(5)
                        .background(.ultraThinMaterial, in: Circle())
                        .padding(8)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                }

                if let pages = board.pdfPageCount {
                    pdfBadgePill(pageCount: pages)
                        .padding(8)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
                } else if board.isMarkdown {
                    markdownBadgePill(wordCount: board.markdownWordCount)
                        .padding(8)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
                }

                // Clean overflow menu (revealed on hover on macOS, always subtly visible on iOS)
                #if os(macOS)
                let showMenuButton = isHovered
                #else
                let showMenuButton = true
                #endif

                if showMenuButton && renamingId != board.id {
                    Menu {
                        boardContextMenu(board)
                    } label: {
                        Image(systemName: "ellipsis")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundColor(.primary)
                            .frame(width: 26, height: 26)
                            .liquidGlassInteractiveCapsule()
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()
                    .padding(8)
                    .transition(.opacity)
                }
            }
            .frame(width: cardWidth, height: thumbHeight)

            Rectangle()
                .fill(Color.primary.opacity(isDark ? 0.12 : 0.08))
                .frame(height: 1)

            // Fixed-height metadata footer so Canvas and PDF cards match heights identically
            HStack(alignment: .center, spacing: 4) {
                VStack(alignment: .leading, spacing: 3) {
                    if renamingId == board.id {
                        TextField("Name", text: $renameText)
                            .textFieldStyle(.roundedBorder)
                            .font(.system(size: 12.5))
                            .focused($renameFocused)
                            .onSubmit { finishRename(board.id) }
                    } else {
                        Text(board.name)
                            .font(.system(size: 13, weight: .semibold))
                            .lineLimit(1)
                            .truncationMode(.tail)

                        HStack(spacing: 5) {
                            Text(relativeDate(board.modified))
                                .font(.system(size: 11))
                                .foregroundColor(.secondary)
                                .lineLimit(1)

                            if let folderBadge {
                                folderPill(folderBadge)
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if renamingId != board.id {
                    Button {
                        trashBoards([board])
                    } label: {
                        Image(systemName: "trash")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundColor(.red.opacity(isHovered ? 0.9 : 0.6))
                            .frame(width: 24, height: 24)
                            .background(isHovered ? Color.red.opacity(0.10) : Color.clear)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help("Move to Trash")
                    .pointingHand()
                }
            }
            .padding(.horizontal, 10)
            .frame(width: cardWidth, height: Self.cardFooterHeight)
        }
        .frame(width: cardWidth, height: Self.cardTotalHeight)
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(isDark ? Color(red: 30/255, green: 30/255, blue: 34/255) : Color.white)
                .shadow(
                    color: .black.opacity(isDark ? (isHovered ? 0.45 : 0.22) : (isHovered ? 0.16 : 0.06)),
                    radius: isHovered ? 12 : 4,
                    y: isHovered ? 5 : 2
                )
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(
                    isHovered ? Color.primary.opacity(isDark ? 0.24 : 0.18) :
                    Color.primary.opacity(isDark ? 0.12 : 0.08),
                    lineWidth: 1
                )
        )
        .animation(.easeOut(duration: 0.15), value: isHovered)
        .contentShape(Rectangle())
        .onTapGesture {
            handleBoardTap(board)
        }
        .draggable(board.id)
        .onHover { hovering in
            hoveredBoard = hovering ? board.id : nil
        }
        .pointingHand()
        .contextMenu { boardContextMenu(board) }
    }

    // MARK: - Finder-Style List View

    private static let finderActionsColWidth: CGFloat = 152

    private func columnWidth(for column: SortMode) -> CGFloat {
        switch column {
        case .name: return FinderColumnSpec.clamped(nameColWidth, for: .name)
        case .modified: return FinderColumnSpec.clamped(modifiedColWidth, for: .modified)
        case .created: return FinderColumnSpec.clamped(createdColWidth, for: .created)
        case .kind: return FinderColumnSpec.clamped(kindColWidth, for: .kind)
        case .folder: return FinderColumnSpec.clamped(folderColWidth, for: .folder)
        }
    }

    private func columnWidthBinding(for column: SortMode) -> Binding<CGFloat> {
        Binding(
            get: { columnWidth(for: column) },
            set: { newValue in
                let clamped = Double(FinderColumnSpec.clamped(Double(newValue), for: column))
                switch column {
                case .name: nameColWidth = clamped
                case .modified: modifiedColWidth = clamped
                case .created: createdColWidth = clamped
                case .kind: kindColWidth = clamped
                case .folder: folderColWidth = clamped
                }
            }
        )
    }

    private var finderHeaderBackground: Color {
        #if os(macOS)
        return isDark ? Color(red: 22/255, green: 22/255, blue: 25/255) : Color(.windowBackgroundColor)
        #else
        return isDark ? Color(red: 18/255, green: 18/255, blue: 20/255) : Color(.systemBackground)
        #endif
    }

    private var groupedDisplayedBoards: [FolderBoardGroup] {
        Self.groupBoardsByFolder(
            displayedBoards,
            folders: model.folders,
            by: sortMode,
            ascending: sortAscending
        )
    }

    private var visibleListBoardIds: [String] {
        let collapsed = collapsedListFolderKeys
        return groupedDisplayedBoards.flatMap { group in
            collapsed.contains(group.id) ? [] : group.boards.map(\.id)
        }
    }

    private var finderListView: some View {
        GeometryReader { geo in
            let nameW = columnWidth(for: .name)
            let modifiedW = columnWidth(for: .modified)
            let createdW = columnWidth(for: .created)
            let kindW = columnWidth(for: .kind)
            // 6 HStack children (4 data cols + Spacer + actions) => 5 gaps of 10pt
            let totalTableWidth = 18 + nameW + modifiedW + createdW + kindW + Self.finderActionsColWidth + 50 + 18
            let contentWidth = max(geo.size.width, totalTableWidth)
            let groups = groupedDisplayedBoards
            let collapsedKeys = collapsedListFolderKeys

            ScrollView([.horizontal, .vertical]) {
                LazyVStack(spacing: 0, pinnedViews: [.sectionHeaders]) {
                    Section {
                        Color.clear.frame(height: 6)
                        ForEach(Array(groups.enumerated()), id: \.element.id) { groupIdx, group in
                            let isCollapsed = collapsedKeys.contains(group.id)
                            finderFolderGroupHeaderRow(
                                group,
                                isCollapsed: isCollapsed,
                                isFirst: groupIdx == 0
                            )
                            .padding(.horizontal, 10)

                            if !isCollapsed {
                                ForEach(Array(group.boards.enumerated()), id: \.element.id) { index, board in
                                    finderBoardRow(
                                        board,
                                        rowIndex: index,
                                        nameWidth: nameW,
                                        modifiedWidth: modifiedW,
                                        createdWidth: createdW,
                                        kindWidth: kindW
                                    )
                                    .padding(.horizontal, 10)
                                }
                            }
                        }
                        Color.clear.frame(height: 10)
                    } header: {
                        VStack(spacing: 0) {
                            HStack(spacing: 10) {
                                finderResizableColumnHeader(.name, width: nameW)
                                finderResizableColumnHeader(.modified, width: modifiedW)
                                finderResizableColumnHeader(.created, width: createdW)
                                finderResizableColumnHeader(.kind, width: kindW)

                                Spacer(minLength: 0)

                                HStack {
                                    Spacer(minLength: 0)
                                    Text("Export")
                                        .font(.system(size: 11, weight: .semibold))
                                        .foregroundColor(.secondary)
                                        .padding(.trailing, 2)
                                }
                                .frame(width: Self.finderActionsColWidth)
                            }
                            .padding(.horizontal, 18)
                            .frame(height: 29)
                            .background(finderHeaderBackground)

                            Divider().opacity(0.6)
                        }
                    }
                }
                .frame(width: contentWidth, alignment: .leading)
            }
        }
    }

    private func finderFolderGroupHeaderRow(
        _ group: FolderBoardGroup,
        isCollapsed: Bool,
        isFirst: Bool
    ) -> some View {
        let isDropTarget = draggedListGroupDropKey == group.id
        let rowFill: Color = {
            if isDropTarget {
                return Color.accentColor.opacity(isDark ? 0.28 : 0.20)
            }
            if group.isUnfiled {
                return isDark ? Color.white.opacity(0.068) : Color.black.opacity(0.045)
            }
            return Color.accentColor.opacity(isDark ? 0.15 : 0.09)
        }()
        let rowBorder: Color = {
            if isDropTarget {
                return Color.accentColor
            }
            if group.isUnfiled {
                return isDark ? Color.white.opacity(0.11) : Color.black.opacity(0.075)
            }
            return Color.accentColor.opacity(isDark ? 0.28 : 0.18)
        }()
        return Button {
            withAnimation(.easeInOut(duration: 0.14)) {
                toggleListFolderCollapsed(group.id)
            }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: isCollapsed ? "chevron.right" : "chevron.down")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundColor(group.isUnfiled ? .secondary : .accentColor.opacity(0.85))
                    .frame(width: 12, alignment: .center)

                Image(systemName: group.isUnfiled ? "square.grid.2x2" : "folder.fill")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundColor(group.isUnfiled ? .secondary.opacity(0.78) : .accentColor)

                Text(group.name)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(.primary)
                    .lineLimit(1)
                    .truncationMode(.tail)

                Text("\(group.boards.count)")
                    .font(.system(size: 10.5, weight: .semibold).monospacedDigit())
                    .foregroundColor(group.isUnfiled ? .secondary : .accentColor)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .background(
                        Capsule()
                            .fill(
                                group.isUnfiled
                                    ? (isDark ? Color.white.opacity(0.10) : Color.black.opacity(0.07))
                                    : Color.accentColor.opacity(isDark ? 0.22 : 0.14)
                            )
                    )

                Spacer(minLength: 0)
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 5)
            .frame(maxWidth: .infinity, minHeight: 29, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 7)
                    .fill(rowFill)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 7)
                    .stroke(rowBorder, lineWidth: isDropTarget ? 1.5 : 1)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.top, isFirst ? 0 : 8)
        .padding(.bottom, 2)
        .pointingHand()
        .onDrop(
            of: ExternalFileDrop.folderDropUTTypes,
            isTargeted: Binding(
                get: { draggedListGroupDropKey == group.id },
                set: { targeted in
                    draggedListGroupDropKey = targeted ? group.id : (draggedListGroupDropKey == group.id ? nil : draggedListGroupDropKey)
                }
            )
        ) { providers in
            draggedListGroupDropKey = nil
            if ExternalFileDrop.hasSupportedDocumentProvider(providers) {
                return ExternalFileDrop.loadDroppedFiles(from: providers, allowImages: false) { payloads, unsupported in
                    model.handleDroppedFiles(
                        payloads,
                        unsupportedCount: unsupported,
                        folderId: group.folderId,
                        allowImages: false
                    )
                }
            }
            return ExternalFileDrop.loadPlainTextStrings(from: providers) { items in
                let unpacked = items
                    .flatMap { $0.split(separator: "\n").map(String.init) }
                    .filter { id in model.boards.contains(where: { $0.id == id }) }
                guard !unpacked.isEmpty else { return }
                for boardId in unpacked {
                    model.moveBoard(boardId: boardId, toFolder: group.folderId)
                }
            }
        }
    }

    private func finderResizableColumnHeader(_ column: SortMode, width: CGFloat) -> some View {
        let isActive = sortMode == column || (column == .name && sortMode == .folder)
        let bounds = FinderColumnSpec.bounds(for: column)
        return HStack(spacing: 0) {
            Button {
                toggleSortColumn(column)
            } label: {
                HStack(spacing: 4) {
                    Text(column.rawValue)
                        .font(.system(size: 11, weight: isActive ? .bold : .semibold))
                        .foregroundColor(isActive ? .primary : .secondary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Spacer(minLength: 2)
                    if isActive {
                        Image(systemName: sortAscending ? "chevron.up" : "chevron.down")
                            .font(.system(size: 8.5, weight: .bold))
                            .foregroundColor(.accentColor)
                    }
                }
                .padding(.trailing, 2)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Sort by \(column.rawValue)")
            .pointingHand()

            FinderColumnResizeHandle(
                width: columnWidthBinding(for: column),
                minWidth: bounds.lowerBound,
                maxWidth: bounds.upperBound,
                defaultWidth: FinderColumnSpec.defaultWidth(for: column),
                isDark: isDark
            )
        }
        .frame(width: width, height: 29, alignment: .leading)
    }

    private func toggleSortColumn(_ column: SortMode) {
        if sortMode == column {
            sortAscending.toggle()
        } else {
            sortRaw = column.rawValue
            sortAscending = column.defaultAscending
        }
    }

    private func finderBoardRow(
        _ board: BoardMeta,
        rowIndex: Int,
        nameWidth: CGFloat,
        modifiedWidth: CGFloat,
        createdWidth: CGFloat,
        kindWidth: CGFloat
    ) -> some View {
        let isPDF = board.pdfPageCount != nil
        let isMD = board.isMarkdown
        let isSelected = listSelection.selectedIds.contains(board.id)
        let isHovered = hoveredBoard == board.id
        let kindLabel = Self.boardKindLabel(board)
        let rowFill: Color = {
            if isSelected {
                return Color.accentColor.opacity(isDark ? 0.34 : 0.19)
            }
            if isHovered {
                return Color.accentColor.opacity(isDark ? 0.14 : 0.09)
            }
            if rowIndex % 2 == 1 {
                return isDark ? Color.white.opacity(0.038) : Color.black.opacity(0.034)
            }
            return .clear
        }()
        let dragPayload: String = {
            if isSelected && listSelection.selectedIds.count > 1 {
                return listSelection.orderedSelectedIds(in: visibleListBoardIds).joined(separator: "\n")
            }
            return board.id
        }()

        return HStack(spacing: 10) {
            // Name column (indented under collapsible folder group)
            HStack(spacing: 7) {
                ZStack {
                    RoundedRectangle(cornerRadius: 4)
                        .fill(
                            isPDF
                                ? Color.red.opacity(isDark ? 0.22 : 0.12)
                                : (isMD
                                    ? Color.indigo.opacity(isDark ? 0.26 : 0.13)
                                    : Color.accentColor.opacity(isDark ? 0.20 : 0.12))
                        )
                        .frame(width: 19, height: 19)
                    Image(systemName: isPDF ? "doc.richtext" : (isMD ? "doc.text" : "pencil.tip"))
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundColor(
                            isPDF
                                ? (isDark ? Color(red: 1.0, green: 0.45, blue: 0.42) : Color(red: 0.80, green: 0.17, blue: 0.15))
                                : (isMD
                                    ? (isDark ? Color(red: 0.62, green: 0.66, blue: 1.0) : Color(red: 0.30, green: 0.34, blue: 0.82))
                                    : .accentColor)
                        )
                }

                if board.isPinned {
                    Image(systemName: "pin.fill")
                        .font(.system(size: 9.5))
                        .foregroundColor(.orange)
                }

                if renamingId == board.id {
                    TextField("Name", text: $renameText)
                        .textFieldStyle(.roundedBorder)
                        .controlSize(.small)
                        .focused($renameFocused)
                        .onSubmit { finishRename(board.id) }
                    Button("Save") { finishRename(board.id) }
                        .liquidGlassProminentButton()
                        .controlSize(.mini)
                    Button("Cancel") { renamingId = nil; renameFocused = false }
                        .liquidGlassButton()
                        .controlSize(.mini)
                } else {
                    Text(board.name)
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundColor(.primary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .help(board.name)
                }
            }
            .padding(.leading, 20)
            .frame(width: nameWidth, alignment: .leading)

            // Date Modified column
            Text(relativeDate(board.modified))
                .font(.system(size: 11.5).monospacedDigit())
                .foregroundColor(.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(width: modifiedWidth, alignment: .leading)

            // Date Created column
            Text(relativeDate(board.created))
                .font(.system(size: 11.5).monospacedDigit())
                .foregroundColor(.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(width: createdWidth, alignment: .leading)

            // Kind column
            Text(kindLabel)
                .font(.system(size: 11.5, weight: (isPDF || isMD) ? .semibold : .regular).monospacedDigit())
                .foregroundColor(
                    isPDF
                        ? (isDark ? Color(red: 1.0, green: 0.48, blue: 0.45) : Color(red: 0.78, green: 0.18, blue: 0.16))
                        : (isMD
                            ? (isDark ? Color(red: 0.65, green: 0.69, blue: 1.0) : Color(red: 0.30, green: 0.34, blue: 0.82))
                            : .secondary)
                )
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(width: kindWidth, alignment: .leading)

            Spacer(minLength: 0)

            // Compact icon-only export actions
            HStack(spacing: 4) {
                Spacer(minLength: 0)
                if isMD {
                    FinderExportIconButton(systemName: "doc.richtext", tooltip: "Export PDF", isDark: isDark) {
                        exportBoard(board, kind: .pdf)
                    }
                    FinderExportIconButton(systemName: "globe", tooltip: "Export HTML", isDark: isDark) {
                        exportBoard(board, kind: .html)
                    }
                    FinderExportIconButton(systemName: "doc.text", tooltip: "Export Markdown (.md)", isDark: isDark) {
                        exportBoard(board, kind: .markdown)
                    }
                    FinderExportIconButton(systemName: "square.and.arrow.down", tooltip: "Save Tissue File (.wb)", isDark: isDark) {
                        exportBoard(board, kind: .wb)
                    }
                } else {
                    FinderExportIconButton(systemName: "photo", tooltip: "Export PNG", isDark: isDark) {
                        exportBoard(board, kind: .png)
                    }
                    FinderExportIconButton(systemName: "photo.fill", tooltip: "Export JPEG", isDark: isDark) {
                        exportBoard(board, kind: .jpeg)
                    }
                    FinderExportIconButton(systemName: "doc.richtext", tooltip: "Export PDF", isDark: isDark) {
                        exportBoard(board, kind: .pdf)
                    }
                    if !isPDF {
                        FinderExportIconButton(systemName: "rectangle.stack", tooltip: "Export Scenes (PDF)", isDark: isDark) {
                            exportBoard(board, kind: .scenesPDF)
                        }
                    }
                    FinderExportIconButton(systemName: "square.and.arrow.down", tooltip: "Save Tissue File (.wb)", isDark: isDark) {
                        exportBoard(board, kind: .wb)
                    }
                }
            }
            .frame(width: Self.finderActionsColWidth, alignment: .trailing)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .frame(minHeight: 30)
        .background(
            RoundedRectangle(cornerRadius: 6)
                .fill(rowFill)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 6)
                .stroke(isSelected ? Color.accentColor.opacity(isDark ? 0.65 : 0.45) : Color.clear, lineWidth: 1)
        )
        .contentShape(Rectangle())
        .simultaneousGesture(
            TapGesture(count: 2).onEnded {
                guard renamingId != board.id else { return }
                listSelection.selectSingle(board.id)
                openBoard(board)
            }
        )
        .onTapGesture(count: 1) {
            guard renamingId != board.id else { return }
            #if os(macOS)
            let flags = NSEvent.modifierFlags
            let isCmd = flags.contains(.command)
            let isShift = flags.contains(.shift)
            #else
            let isCmd = false
            let isShift = false
            #endif
            listSelection.click(
                id: board.id,
                orderedIds: visibleListBoardIds,
                toggleModifier: isCmd,
                rangeModifier: isShift
            )
        }
        .draggable(dragPayload)
        .onHover { hovering in
            hoveredBoard = hovering ? board.id : nil
        }
        .pointingHand()
        .contextMenu { finderRowContextMenu(board) }
    }

    private func pdfBadgePill(pageCount: Int) -> some View {
        HStack(spacing: 3) {
            Image(systemName: "doc.richtext")
                .font(.system(size: 9, weight: .semibold))
            Text(pageCount == 1 ? "PDF · 1p" : "PDF · \(pageCount)p")
                .font(.system(size: 10, weight: .semibold).monospacedDigit())
                .lineLimit(1)
        }
        .foregroundColor(isDark ? .white : Color(red: 0.75, green: 0.14, blue: 0.14))
        .padding(.horizontal, 6)
        .padding(.vertical, 2.5)
        .background(
            Capsule()
                .fill(isDark ? Color(red: 0.78, green: 0.22, blue: 0.22).opacity(0.85) : Color.white.opacity(0.92))
        )
        .overlay(
            Capsule()
                .stroke(Color.red.opacity(isDark ? 0.35 : 0.25), lineWidth: 0.5)
        )
    }

    private func markdownBadgePill(wordCount: Int?) -> some View {
        HStack(spacing: 3) {
            Image(systemName: "doc.text")
                .font(.system(size: 9, weight: .semibold))
            Text(wordCount.map { $0 > 0 ? "MD · \($0)w" : "MD" } ?? "MD")
                .font(.system(size: 10, weight: .semibold).monospacedDigit())
                .lineLimit(1)
        }
        .foregroundColor(isDark ? .white : Color(red: 0.26, green: 0.30, blue: 0.78))
        .padding(.horizontal, 6)
        .padding(.vertical, 2.5)
        .background(
            Capsule()
                .fill(isDark ? Color(red: 0.34, green: 0.38, blue: 0.86).opacity(0.88) : Color.white.opacity(0.92))
        )
        .overlay(
            Capsule()
                .stroke(Color.indigo.opacity(isDark ? 0.40 : 0.28), lineWidth: 0.5)
        )
    }

    private func folderPill(_ name: String) -> some View {
        HStack(spacing: 3) {
            Image(systemName: "folder.fill")
                .font(.system(size: 9))
            Text(name)
                .font(.system(size: 10, weight: .medium))
                .lineLimit(1)
        }
        .foregroundColor(.secondary)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(Color.primary.opacity(0.07))
        .clipShape(Capsule())
    }

    // MARK: - Recently Deleted View

    private var trashContent: some View {
        ScrollView {
            if model.trashedBoards.isEmpty {
                VStack(spacing: 12) {
                    Image(systemName: "trash")
                        .font(.system(size: 40))
                        .foregroundColor(.secondary.opacity(0.6))
                    Text("Trash is Empty")
                        .font(.title3.weight(.semibold))
                    Text("Deleted tissues stay here for 30 days before being permanently removed.")
                        .font(.caption)
                        .foregroundColor(.secondary)
                        .multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity)
                .padding(.top, 90)
                .padding(.horizontal, 32)
            } else {
                VStack(spacing: 6) {
                    ForEach(model.trashedBoards) { entry in
                        HStack(spacing: 12) {
                            Image(systemName: "doc.richtext")
                                .font(.system(size: 18))
                                .foregroundColor(.secondary)
                                .frame(width: 36, height: 36)
                                .background(Color.primary.opacity(0.06))
                                .clipShape(RoundedRectangle(cornerRadius: 8))

                            VStack(alignment: .leading, spacing: 2) {
                                Text(entry.name)
                                    .font(.system(size: 14, weight: .medium))
                                Text("Deleted \(relativeDate(entry.deletedAt)) · \(daysRemainingText(since: entry.deletedAt))")
                                    .font(.system(size: 11))
                                    .foregroundColor(.secondary)
                            }

                            Spacer()

                            Button("Restore") {
                                if model.restoreBoard(id: entry.id) {
                                    model.loadTrash()
                                }
                            }
                            .liquidGlassButton()
                            .controlSize(.small)
                            .pointingHand()

                            Button(role: .destructive) {
                                permanentDeleteEntry = entry
                            } label: {
                                Image(systemName: "trash")
                                    .font(.system(size: 12))
                            }
                            .liquidGlassButton()
                            .controlSize(.small)
                            .help("Delete Permanently")
                            .pointingHand()
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(isDark ? Color.white.opacity(0.04) : Color.primary.opacity(0.03))
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .overlay(
                            RoundedRectangle(cornerRadius: 10)
                                .stroke(Color.primary.opacity(0.08), lineWidth: 0.5)
                        )
                    }
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 18)
            }
        }
    }

    private func daysRemainingText(since deletedAt: Date) -> String {
        let elapsedDays = Int(Date().timeIntervalSince(deletedAt) / (24 * 3600))
        let remaining = max(1, 30 - elapsedDays)
        return "\(remaining) \(remaining == 1 ? "day" : "days") left"
    }

    // MARK: - Context Menu

    @ViewBuilder
    private func finderRowContextMenu(_ board: BoardMeta) -> some View {
        let targets: [BoardMeta] = {
            if listSelection.selectedIds.contains(board.id) && listSelection.selectedIds.count > 1 {
                let ids = listSelection.selectedIds
                return displayedBoards.filter { ids.contains($0.id) }
            }
            return [board]
        }()

        if targets.count > 1 {
            let count = targets.count
            let allPinned = targets.allSatisfy(\.isPinned)
            Text("\(count) items selected")
            Divider()
            Button {
                for target in targets {
                    if target.isPinned == allPinned {
                        model.togglePinBoard(id: target.id)
                    }
                }
            } label: {
                Label(allPinned ? "Unpin \(count) Items" : "Pin \(count) Items", systemImage: allPinned ? "pin.slash" : "pin")
            }
            Menu {
                Button {
                    for target in targets {
                        model.moveBoard(boardId: target.id, toFolder: nil)
                    }
                } label: {
                    Label("All Tissues", systemImage: "square.grid.2x2")
                }
                if !model.folders.isEmpty { Divider() }
                ForEach(model.folders) { folder in
                    Button {
                        for target in targets {
                            model.moveBoard(boardId: target.id, toFolder: folder.id)
                        }
                    } label: {
                        Label(folder.name, systemImage: "folder")
                    }
                }
            } label: {
                Label("Move \(count) Items to Folder", systemImage: "folder")
            }
            Divider()
            Button(role: .destructive) {
                trashBoards(targets)
                listSelection.clear()
            } label: {
                Label("Move \(count) Items to Trash", systemImage: "trash")
            }
        } else {
            boardContextMenu(board)
        }
    }

    @ViewBuilder
    private func boardContextMenu(_ board: BoardMeta) -> some View {
        Button { openBoard(board) } label: {
            Label("Open", systemImage: "arrow.up.right.square")
        }
        Button { startRename(board) } label: {
            Label("Rename", systemImage: "pencil")
        }
        Button { model.togglePinBoard(id: board.id) } label: {
            Label(board.isPinned ? "Unpin" : "Pin", systemImage: board.isPinned ? "pin.slash" : "pin")
        }
        Menu {
            Button {
                model.moveBoard(boardId: board.id, toFolder: nil)
            } label: {
                Label("All Tissues", systemImage: "square.grid.2x2")
            }
            if !model.folders.isEmpty { Divider() }
            ForEach(model.folders) { folder in
                Button {
                    model.moveBoard(boardId: board.id, toFolder: folder.id)
                } label: {
                    Label(folder.name, systemImage: "folder")
                }
            }
        } label: {
            Label("Move to Folder", systemImage: "folder")
        }
        Menu {
            if board.isMarkdown {
                Button { exportBoard(board, kind: .pdf) } label: {
                    Label("PDF", systemImage: "doc.richtext")
                }
                Button { exportBoard(board, kind: .html) } label: {
                    Label("HTML", systemImage: "globe")
                }
                Button { exportBoard(board, kind: .markdown) } label: {
                    Label("Markdown (.md)", systemImage: "doc.text")
                }
                Button { exportBoard(board, kind: .wb) } label: {
                    Label("Tissue File (.wb)", systemImage: "square.and.arrow.down")
                }
            } else {
                Button { exportBoard(board, kind: .png) } label: {
                    Label("PNG", systemImage: "photo")
                }
                Button { exportBoard(board, kind: .jpeg) } label: {
                    Label("JPEG", systemImage: "photo.fill")
                }
                Button { exportBoard(board, kind: .pdf) } label: {
                    Label("PDF", systemImage: "doc.richtext")
                }
                if board.pdfPageCount == nil {
                    Button { exportBoard(board, kind: .scenesPDF) } label: {
                        Label("Scenes (PDF)", systemImage: "rectangle.stack")
                    }
                }
                Button { exportBoard(board, kind: .wb) } label: {
                    Label("Tissue File (.wb)", systemImage: "square.and.arrow.down")
                }
            }
        } label: {
            Label("Export", systemImage: "square.and.arrow.up")
        }
        Divider()
        Button(role: .destructive) { trashBoards([board]) } label: {
            Label("Move to Trash", systemImage: "trash")
        }
    }

    // MARK: - Undo Toast

    private func undoToastView(_ toast: UndoTrashToast) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "trash")
                .font(.system(size: 13))
                .foregroundColor(.secondary)
            Text(toast.message)
                .font(.system(size: 13, weight: .medium))
            Button("Undo") {
                toastDismissTask?.cancel()
                for id in toast.trashedIds {
                    model.restoreBoard(id: id)
                }
                model.loadTrash()
                undoToast = nil
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            .pointingHand()
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .liquidGlassCapsule()
    }

    private func showUndoToast(message: String, trashedIds: [String]) {
        toastDismissTask?.cancel()
        undoToast = UndoTrashToast(message: message, trashedIds: trashedIds)
        let task = DispatchWorkItem { undoToast = nil }
        toastDismissTask = task
        DispatchQueue.main.asyncAfter(deadline: .now() + 4.5, execute: task)
    }

    // MARK: - Empty State

    private var emptyStateIcon: String {
        if !searchText.isEmpty { return "magnifyingglass" }
        switch selection {
        case .folder: return "folder"
        case .recents: return "clock"
        case .all, .trash: return "square.and.pencil"
        }
    }

    private var emptyStateTitle: String {
        if !searchText.isEmpty { return "No results for \"\(searchText)\"" }
        switch selection {
        case .folder: return "\(sectionTitle) is empty"
        case .recents: return "No recent tissues"
        case .all, .trash: return "Pull out your first tissue"
        }
    }

    private var emptyStateSubtitle: String {
        if !searchText.isEmpty {
            return selection == .all
                ? "Check the spelling or try a different keyword."
                : "No matches in \(sectionTitle). Try another keyword or search across All Tissues."
        }
        switch selection {
        case .folder:
            return "Create a new tissue here, or drag existing tissues from All Tissues onto \"\(sectionTitle)\" in the sidebar."
        case .recents:
            return "Tissues, PDFs, and Markdown documents you open or edit will show up here for quick access."
        case .all, .trash:
            return "Sketch ideas quickly like on a café napkin, write Markdown notes, or open an existing .wb, .pdf, or .md file."
        }
    }

    private var emptyState: some View {
        VStack(spacing: 16) {
            ZStack {
                Circle()
                    .fill(Color.accentColor.opacity(isDark ? 0.14 : 0.10))
                    .frame(width: 68, height: 68)
                Image(systemName: emptyStateIcon)
                    .font(.system(size: 28, weight: .medium))
                    .foregroundColor(.accentColor)
            }

            VStack(spacing: 6) {
                Text(emptyStateTitle)
                    .font(.system(size: 18, weight: .semibold, design: .rounded))
                    .multilineTextAlignment(.center)
                Text(emptyStateSubtitle)
                    .font(.system(size: 13))
                    .foregroundColor(.secondary)
                    .multilineTextAlignment(.center)
                    .lineSpacing(2)
                    .frame(maxWidth: 340)
            }

            HStack(spacing: 10) {
                if !searchText.isEmpty {
                    Button(action: { searchText = "" }) {
                        Label("Clear Search", systemImage: "xmark.circle")
                            .font(.system(size: 13, weight: .medium))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                    }
                    .liquidGlassProminentButton()
                    .pointingHand()

                    if selection != .all {
                        Button(action: { selection = .all }) {
                            Text("Search All Tissues")
                                .font(.system(size: 13, weight: .medium))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                        }
                        .liquidGlassButton()
                        .pointingHand()
                    }
                } else {
                    Menu {
                        Button(action: createNewBoard) {
                            Label("Tissue", systemImage: "scribble.variable")
                        }
                        Button(action: createNewMarkdownBoard) {
                            Label("Markdown", systemImage: "doc.text")
                        }
                    } label: {
                        Label("New", systemImage: "plus")
                            .font(.system(size: 13, weight: .semibold))
                            .padding(.horizontal, 12)
                            .padding(.vertical, 5)
                    }
                    .menuStyle(.button)
                    .liquidGlassProminentButton()
                    .pointingHand()

                    if selection == .all || (selection == .recents && model.boards.isEmpty) {
                        Button(action: { model.pendingAction = .open }) {
                            Label("Open File…", systemImage: "folder")
                                .font(.system(size: 13, weight: .medium))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                        }
                        .liquidGlassButton()
                        .pointingHand()
                    } else {
                        Button(action: { selection = .all }) {
                            Label("Browse All Tissues", systemImage: "square.grid.2x2")
                                .font(.system(size: 13, weight: .medium))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                        }
                        .liquidGlassButton()
                        .pointingHand()
                    }
                }
            }
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 32)
        .padding(.top, 96)
    }

    // MARK: - Interactions

    private func createNewBoard() {
        model.createQuickBoard(folderId: activeFolderId)
        onStart()
    }

    private func createNewMarkdownBoard() {
        model.createNewMarkdownBoard(folderId: activeFolderId)
        onStart()
    }

    private func openBoard(_ board: BoardMeta) {
        pendingOpenTask?.cancel()
        pendingOpenTask = nil
        pendingOpenBoardId = nil
        model.loadBoard(id: board.id)
        onStart()
    }

    private func handleBoardTap(_ board: BoardMeta) {
        if renamingId == board.id { return }
        if pendingOpenBoardId == board.id {
            pendingOpenTask?.cancel()
            pendingOpenTask = nil
            pendingOpenBoardId = nil
            startRename(board)
            return
        }
        pendingOpenTask?.cancel()
        pendingOpenBoardId = board.id
        let work = DispatchWorkItem {
            pendingOpenTask = nil
            pendingOpenBoardId = nil
            openBoard(board)
        }
        pendingOpenTask = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.24, execute: work)
    }

    private func trashBoards(_ boardsToTrash: [BoardMeta]) {
        guard !boardsToTrash.isEmpty else { return }
        let ids = boardsToTrash.map(\.id)
        for board in boardsToTrash {
            model.trashBoard(id: board.id, name: board.name)
        }
        let msg = boardsToTrash.count == 1
            ? "Moved \"\(boardsToTrash[0].name)\" to Trash"
            : "Moved \(boardsToTrash.count) tissues to Trash"
        showUndoToast(message: msg, trashedIds: ids)
    }

    private func exportBoard(_ board: BoardMeta, kind: BoardExportKind) {
        let safeBase = board.name.replacingOccurrences(of: "/", with: "-")
        switch kind {
        case .png:
            guard let data = model.pngData(forBoardId: board.id) else {
                model.lastErrorMessage = "Nothing on \"\(board.name)\" to export."
                return
            }
            welcomeExportDocument = ExportDocument(data: data)
            welcomeExportType = .png
            welcomeExportName = "\(safeBase).png"
        case .jpeg:
            guard let data = model.jpegData(forBoardId: board.id) else {
                model.lastErrorMessage = "Nothing on \"\(board.name)\" to export."
                return
            }
            welcomeExportDocument = ExportDocument(data: data)
            welcomeExportType = .jpeg
            welcomeExportName = "\(safeBase).jpg"
        case .pdf:
            if board.isMarkdown {
                guard let (html, baseURL) = model.markdownExportHTMLAndBaseURL(forBoardId: board.id, forPrint: true) else {
                    model.lastErrorMessage = "Nothing in \"\(board.name)\" to export."
                    return
                }
                Task { @MainActor in
                    guard let data = await MarkdownWebViewController.exportHTMLToPaginatedPDF(html: html, baseURL: baseURL),
                          !data.isEmpty else {
                        model.lastErrorMessage = "Failed to export \"\(board.name)\" as PDF."
                        return
                    }
                    welcomeExportDocument = ExportDocument(data: data)
                    welcomeExportType = .pdf
                    welcomeExportName = "\(safeBase).pdf"
                    showingWelcomeExporter = true
                }
                return
            }
            guard let data = model.pdfData(forBoardId: board.id) else {
                model.lastErrorMessage = "Nothing on \"\(board.name)\" to export."
                return
            }
            welcomeExportDocument = ExportDocument(data: data)
            welcomeExportType = .pdf
            welcomeExportName = "\(safeBase).pdf"
        case .html:
            guard let data = model.markdownHTMLData(forBoardId: board.id) else {
                model.lastErrorMessage = "Failed to export \"\(board.name)\" as HTML."
                return
            }
            welcomeExportDocument = ExportDocument(data: data)
            welcomeExportType = .html
            welcomeExportName = "\(safeBase).html"
        case .markdown:
            guard let data = model.markdownSourceData(forBoardId: board.id) else {
                model.lastErrorMessage = "Failed to export \"\(board.name)\" as .md."
                return
            }
            welcomeExportDocument = ExportDocument(data: data)
            welcomeExportType = ExportDocument.markdownType
            welcomeExportName = safeBase.lowercased().hasSuffix(".md") ? safeBase : "\(safeBase).md"
        case .scenesPDF:
            guard let data = model.scenesPDFData(forBoardId: board.id) else {
                model.lastErrorMessage = "Add at least one scene to \"\(board.name)\" to export scenes as PDF."
                return
            }
            welcomeExportDocument = ExportDocument(data: data)
            welcomeExportType = .pdf
            welcomeExportName = "\(safeBase)-Scenes.pdf"
        case .wb:
            guard let data = model.wbData(forBoardId: board.id) else {
                model.lastErrorMessage = "Failed to export \"\(board.name)\" as .wb."
                return
            }
            welcomeExportDocument = ExportDocument(data: data)
            welcomeExportType = ExportDocument.wbType
            welcomeExportName = "\(safeBase).wb"
        }
        showingWelcomeExporter = true
    }

    // MARK: - Computed Data

    private var recentBoards: [BoardMeta] {
        var byId: [String: BoardMeta] = [:]
        byId.reserveCapacity(model.boards.count)
        for board in model.boards {
            byId[board.id] = board
        }

        var seen = Set<String>()
        var result: [BoardMeta] = []

        // Include recently opened boards first (persisted across launches)
        for url in model.recentFiles {
            let id = url.deletingPathExtension().lastPathComponent
            guard !seen.contains(id), let board = byId[id] else { continue }
            seen.insert(id)
            result.append(board)
            if result.count >= 12 { break }
        }

        // Fill with most recently modified boards so Recents is never unexpectedly empty
        // when boards exist (e.g. freshly seeded starter tissue, imported PDFs, or restored tissues).
        if result.count < 12 {
            for board in model.boards.sorted(by: { $0.modified > $1.modified }) {
                guard !seen.contains(board.id) else { continue }
                seen.insert(board.id)
                result.append(board)
                if result.count >= 12 { break }
            }
        }
        return result
    }

    static func boardKindLabel(_ board: BoardMeta) -> String {
        if let pages = board.pdfPageCount {
            return pages > 0 ? "PDF · \(pages)p" : "PDF"
        }
        if board.isMarkdown {
            return "Markdown"
        }
        return "Tissue"
    }

    private static func compareFolderNames(_ lf: String, _ rf: String, ascending: Bool) -> ComparisonResult {
        if !lf.isEmpty && rf.isEmpty { return .orderedAscending }
        if lf.isEmpty && !rf.isEmpty { return .orderedDescending }
        if lf.isEmpty && rf.isEmpty { return .orderedSame }
        let cmp = lf.localizedStandardCompare(rf)
        if cmp == .orderedSame { return .orderedSame }
        return ascending ? cmp : (cmp == .orderedAscending ? .orderedDescending : .orderedAscending)
    }

    private static func compareBoardsByColumn(
        _ lhs: BoardMeta,
        _ rhs: BoardMeta,
        by mode: SortMode,
        ascending: Bool
    ) -> ComparisonResult {
        let comparison: ComparisonResult
        switch mode {
        case .name, .folder:
            comparison = lhs.name.localizedStandardCompare(rhs.name)
        case .created:
            if lhs.created < rhs.created { comparison = .orderedAscending }
            else if lhs.created > rhs.created { comparison = .orderedDescending }
            else { comparison = .orderedSame }
        case .modified:
            if lhs.modified < rhs.modified { comparison = .orderedAscending }
            else if lhs.modified > rhs.modified { comparison = .orderedDescending }
            else { comparison = .orderedSame }
        case .kind:
            let lRank = lhs.pdfPageCount != nil ? 2 : (lhs.isMarkdown ? 1 : 0)
            let rRank = rhs.pdfPageCount != nil ? 2 : (rhs.isMarkdown ? 1 : 0)
            if lRank != rRank {
                comparison = lRank < rRank ? .orderedAscending : .orderedDescending
            } else if let lp = lhs.pdfPageCount, let rp = rhs.pdfPageCount, lp != rp {
                comparison = lp < rp ? .orderedAscending : .orderedDescending
            } else {
                comparison = .orderedSame
            }
        }
        if comparison != .orderedSame {
            return ascending ? comparison : (comparison == .orderedAscending ? .orderedDescending : .orderedAscending)
        }
        return lhs.name.localizedStandardCompare(rhs.name)
    }

    static func sortBoards(
        _ boards: [BoardMeta],
        folderName: (String) -> String?,
        by mode: SortMode,
        ascending: Bool
    ) -> [BoardMeta] {
        boards.sorted { lhs, rhs in
            if lhs.isPinned != rhs.isPinned { return lhs.isPinned }

            if mode == .name || mode == .folder {
                let lf = folderName(lhs.id) ?? ""
                let rf = folderName(rhs.id) ?? ""
                let folderCmp = compareFolderNames(lf, rf, ascending: ascending)
                if folderCmp != .orderedSame {
                    return folderCmp == .orderedAscending
                }
                let nameCmp = lhs.name.localizedStandardCompare(rhs.name)
                if nameCmp != .orderedSame {
                    return ascending ? (nameCmp == .orderedAscending) : (nameCmp == .orderedDescending)
                }
                return lhs.id < rhs.id
            }

            let colCmp = compareBoardsByColumn(lhs, rhs, by: mode, ascending: ascending)
            return colCmp == .orderedAscending
        }
    }

    static func groupBoardsByFolder(
        _ boards: [BoardMeta],
        folders: [BoardFolder],
        by mode: SortMode,
        ascending: Bool
    ) -> [FolderBoardGroup] {
        var folderByBoardId: [String: BoardFolder] = [:]
        for folder in folders {
            for bid in folder.boardIds where folderByBoardId[bid] == nil {
                folderByBoardId[bid] = folder
            }
        }

        var bucketOrder: [String] = []
        var bucketMeta: [String: (folderId: String?, name: String, isUnfiled: Bool)] = [:]
        var bucketBoards: [String: [BoardMeta]] = [:]

        for board in boards {
            let f = folderByBoardId[board.id]
            let key = f?.id ?? Self.unfiledGroupKey
            if bucketBoards[key] == nil {
                bucketOrder.append(key)
                bucketMeta[key] = (folderId: f?.id, name: f?.name ?? "Unfiled", isUnfiled: f == nil)
                bucketBoards[key] = []
            }
            bucketBoards[key]?.append(board)
        }

        var groups: [FolderBoardGroup] = bucketOrder.compactMap { key in
            guard let meta = bucketMeta[key], let items = bucketBoards[key] else { return nil }
            let sortedItems = items.sorted { lhs, rhs in
                if lhs.isPinned != rhs.isPinned { return lhs.isPinned }
                return compareBoardsByColumn(lhs, rhs, by: mode, ascending: ascending) == .orderedAscending
            }
            return FolderBoardGroup(
                id: key,
                folderId: meta.folderId,
                name: meta.name,
                isUnfiled: meta.isUnfiled,
                boards: sortedItems
            )
        }

        groups.sort { a, b in
            if mode == .name || mode == .folder {
                let cmp = compareFolderNames(
                    a.isUnfiled ? "" : a.name,
                    b.isUnfiled ? "" : b.name,
                    ascending: ascending
                )
                return cmp == .orderedAscending
            }
            if let aLead = a.boards.first, let bLead = b.boards.first {
                let leadCmp = compareBoardsByColumn(aLead, bLead, by: mode, ascending: ascending)
                if leadCmp != .orderedSame {
                    return leadCmp == .orderedAscending
                }
            }
            return compareFolderNames(a.isUnfiled ? "" : a.name, b.isUnfiled ? "" : b.name, ascending: true) == .orderedAscending
        }

        return groups
    }

    private var displayedBoards: [BoardMeta] {
        let base: [BoardMeta]
        switch selection {
        case .all:
            base = model.boards
        case .recents:
            base = recentBoards
        case .folder(let folderId):
            let ids = Set(model.boardIdsInFolder(folderId))
            base = model.boards.filter { ids.contains($0.id) }
        case .trash:
            base = []
        }

        let q = searchText.trimmingCharacters(in: .whitespaces)
        let filtered = q.isEmpty ? base : base.filter { $0.name.localizedCaseInsensitiveContains(q) }
        return Self.sortBoards(
            filtered,
            folderName: { model.folderName(forBoardId: $0) },
            by: sortMode,
            ascending: sortAscending
        )
    }

    // MARK: - Helpers

    private func relativeDate(_ date: Date) -> String {
        let cal = Calendar.current
        if cal.isDateInToday(date) {
            return "Today, " + date.formatted(date: .omitted, time: .shortened)
        }
        if cal.isDateInYesterday(date) {
            return "Yesterday, " + date.formatted(date: .omitted, time: .shortened)
        }
        return date.formatted(date: .abbreviated, time: .shortened)
    }

    private func startRename(_ board: BoardMeta) {
        renamingId = board.id
        renameText = board.name
        DispatchQueue.main.async { renameFocused = true }
    }

    private func finishRename(_ id: String) {
        let name = renameText.trimmingCharacters(in: .whitespaces)
        if !name.isEmpty { model.renameBoard(id: id, to: name) }
        renamingId = nil
        renameFocused = false
    }
}

// MARK: - Finder Inline Export Icon Button

private struct FinderExportIconButton: View {
    let systemName: String
    let tooltip: String
    let isDark: Bool
    let action: () -> Void

    @State private var isHovered = false

    var body: some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundColor(isHovered ? .white : .secondary)
                .frame(width: 25, height: 22)
                .background(
                    RoundedRectangle(cornerRadius: 5)
                        .fill(
                            isHovered
                                ? Color.accentColor
                                : (isDark ? Color.white.opacity(0.07) : Color.black.opacity(0.045))
                        )
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(tooltip)
        .help(tooltip)
        .onHover { isHovered = $0 }
        .pointingHand()
    }
}

// MARK: - Finder Column Resize Handle

private struct FinderColumnResizeHandle: View {
    @Binding var width: CGFloat
    let minWidth: CGFloat
    let maxWidth: CGFloat
    let defaultWidth: CGFloat
    let isDark: Bool

    @State private var isHovered = false
    @State private var dragStartWidth: CGFloat?

    var body: some View {
        let active = isHovered || dragStartWidth != nil
        ZStack {
            Color.clear
            Rectangle()
                .fill(active ? Color.accentColor : Color.primary.opacity(isDark ? 0.14 : 0.10))
                .frame(width: active ? 2 : 0.75, height: active ? 18 : 14)
                .clipShape(Capsule())
        }
        .frame(width: 10, height: 29)
        .contentShape(Rectangle())
        .onHover { isHovered = $0 }
        .columnResizeCursor()
        .gesture(
            DragGesture(minimumDistance: 1, coordinateSpace: .global)
                .onChanged { value in
                    let base = dragStartWidth ?? width
                    if dragStartWidth == nil { dragStartWidth = base }
                    let proposed = base + value.translation.width
                    width = min(maxWidth, max(minWidth, proposed.rounded()))
                }
                .onEnded { _ in
                    dragStartWidth = nil
                }
        )
        .onTapGesture(count: 2) {
            width = defaultWidth
        }
        .help("Drag to resize column (double-click to reset)")
    }
}

#if os(macOS)
/// Keeps the macOS `NavigationSplitView` sidebar open at its normal width when the window is resized
/// narrower, letting the detail pane shrink so files/tissues wrap onto multiple rows cleanly.
private struct SidebarNoAutoCollapseAccessor: NSViewRepresentable {
    func makeNSView(context: Context) -> HelperNSView {
        HelperNSView()
    }

    func updateNSView(_ nsView: HelperNSView, context: Context) {
        nsView.configureEnclosingSplitView()
    }

    final class HelperNSView: NSView {
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            configureEnclosingSplitView()
        }

        func configureEnclosingSplitView() {
            DispatchQueue.main.async { [weak self] in
                guard let window = self?.window,
                      let rootVC = window.contentViewController,
                      let splitVC = Self.findSplitViewController(in: rootVC),
                      splitVC.splitViewItems.count >= 2
                else { return }

                let sidebarItem = splitVC.splitViewItems[0]
                if sidebarItem.canCollapseFromWindowResize {
                    sidebarItem.canCollapseFromWindowResize = false
                }
                if sidebarItem.holdingPriority < .defaultHigh {
                    sidebarItem.holdingPriority = .defaultHigh
                }

                let detailItem = splitVC.splitViewItems[1]
                if detailItem.minimumThickness > 220 || detailItem.minimumThickness == NSSplitViewItem.unspecifiedDimension {
                    detailItem.minimumThickness = 220
                }
                if detailItem.holdingPriority > .defaultLow {
                    detailItem.holdingPriority = .defaultLow
                }
            }
        }

        private static func findSplitViewController(in vc: NSViewController) -> NSSplitViewController? {
            if let split = vc as? NSSplitViewController {
                return split
            }
            for child in vc.children {
                if let found = findSplitViewController(in: child) {
                    return found
                }
            }
            return nil
        }
    }
}
#endif

// MARK: - Wrapping Variable-Width Card Flow Layout

/// Lays out variable-width icon cards (square Canvas cards + vertical portrait PDF cards of identical height)
/// left-to-right in wrapping rows with consistent spacing.
private struct WrappingCardFlowLayout: Layout {
    var horizontalSpacing: CGFloat = 18
    var verticalSpacing: CGFloat = 18

    func sizeThatFits(
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) -> CGSize {
        guard !subviews.isEmpty else {
            return CGSize(width: proposal.width ?? 0, height: 0)
        }
        // Treat proposal.width == 0 (minimum-size query) as 0 so SwiftUI/NSSplitView knows the grid
        // can narrow to a single card per row instead of reporting all cards on one wide horizontal line.
        let availableWidth: CGFloat
        if let proposed = proposal.width, proposed.isFinite, proposed >= 0 {
            availableWidth = proposed
        } else {
            availableWidth = .infinity
        }
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowHeight: CGFloat = 0
        var maxRowWidth: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > availableWidth + 0.5 {
                maxRowWidth = max(maxRowWidth, x - horizontalSpacing)
                x = 0
                y += rowHeight + verticalSpacing
                rowHeight = 0
            }
            x += size.width + horizontalSpacing
            rowHeight = max(rowHeight, size.height)
        }
        maxRowWidth = max(maxRowWidth, max(0, x - horizontalSpacing))
        let totalHeight = y + rowHeight
        let finalWidth = (availableWidth.isFinite && availableWidth > 0) ? availableWidth : maxRowWidth
        return CGSize(width: finalWidth, height: totalHeight)
    }

    func placeSubviews(
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) {
        guard !subviews.isEmpty else { return }
        let maxX = bounds.maxX
        var x = bounds.minX
        var y = bounds.minY
        var rowHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > bounds.minX && x + size.width > maxX + 0.5 {
                x = bounds.minX
                y += rowHeight + verticalSpacing
                rowHeight = 0
            }
            subview.place(
                at: CGPoint(x: x, y: y),
                anchor: .topLeading,
                proposal: ProposedViewSize(width: size.width, height: size.height)
            )
            x += size.width + horizontalSpacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}

// MARK: - Miniature Blank Canvas Preview

/// Renders a subtle miniature paper pattern (grid, dots, ruled, or plain)
/// matching the user's current canvas background & theme for empty boards.
private struct BlankCanvasPreview: View {
    let background: CanvasBackground
    let isDarkMode: Bool
    var isWarmPaper: Bool = false
    var compact: Bool = false

    var body: some View {
        Canvas { context, size in
            let bg = isDarkMode
                ? Color(red: 14/255, green: 14/255, blue: 16/255)
                : (isWarmPaper ? Color(red: 250/255, green: 245/255, blue: 235/255) : Color.white)
            let fg = isDarkMode ? Color.white.opacity(0.10) : Color.black.opacity(0.08)
            context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(bg))

            let spacing: CGFloat = compact ? 8 : 14
            switch background {
            case .none:
                break
            case .grid:
                var path = Path()
                var x = spacing
                while x < size.width {
                    path.move(to: CGPoint(x: x, y: 0))
                    path.addLine(to: CGPoint(x: x, y: size.height))
                    x += spacing
                }
                var y = spacing
                while y < size.height {
                    path.move(to: CGPoint(x: 0, y: y))
                    path.addLine(to: CGPoint(x: size.width, y: y))
                    y += spacing
                }
                context.stroke(path, with: .color(fg), lineWidth: 0.5)
            case .dots:
                var path = Path()
                let r: CGFloat = compact ? 0.6 : 0.9
                var x = spacing
                while x < size.width {
                    var y = spacing
                    while y < size.height {
                        path.addEllipse(in: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
                        y += spacing
                    }
                    x += spacing
                }
                context.fill(path, with: .color(fg))
            case .ruled:
                var path = Path()
                var y = spacing
                while y < size.height {
                    path.move(to: CGPoint(x: 0, y: y))
                    path.addLine(to: CGPoint(x: size.width, y: y))
                    y += spacing
                }
                context.stroke(path, with: .color(fg), lineWidth: 0.5)
            }
        }
    }
}

extension View {
    func pointingHand() -> some View {
        modifier(PointingHandModifier())
    }

    func columnResizeCursor() -> some View {
        modifier(ColumnResizeCursorModifier())
    }
}

private struct ColumnResizeCursorModifier: ViewModifier {
    @State private var isPushed = false

    func body(content: Content) -> some View {
        #if os(macOS)
        if #available(macOS 15.0, *) {
            content.pointerStyle(.columnResize)
        } else {
            content
                .onHover { hovering in
                    if hovering && !isPushed {
                        NSCursor.resizeLeftRight.push()
                        isPushed = true
                    } else if !hovering && isPushed {
                        NSCursor.pop()
                        isPushed = false
                    }
                }
                .onDisappear {
                    if isPushed {
                        NSCursor.pop()
                        isPushed = false
                    }
                }
        }
        #else
        content
        #endif
    }
}

private struct PointingHandModifier: ViewModifier {
    @State private var isPushed = false

    func body(content: Content) -> some View {
        #if os(macOS)
        if #available(macOS 15.0, *) {
            content.pointerStyle(.link)
        } else {
            content
                .onHover { hovering in
                    if hovering && !isPushed {
                        NSCursor.pointingHand.push()
                        isPushed = true
                    } else if !hovering && isPushed {
                        NSCursor.pop()
                        isPushed = false
                    }
                }
                .onDisappear {
                    if isPushed {
                        NSCursor.pop()
                        isPushed = false
                    }
                }
        }
        #else
        content
        #endif
    }
}
