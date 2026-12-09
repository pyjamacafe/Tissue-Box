import SwiftUI
import UniformTypeIdentifiers
#if os(macOS)
import AppKit
#endif

// MARK: - Pure Grouping & Persistence Helpers (unit-tested)

enum TabbedSidebarSpec {
    static let recentsGroupKey = "__recents__"
    static let unfiledGroupKey = "__unfiled__"
    static let trashGroupKey = "__trash__"

    static let defaultWidth: Double = 268
    static let minWidth: CGFloat = 210
    static let maxWidth: CGFloat = 440

    static func clampedWidth(_ value: Double) -> CGFloat {
        guard value.isFinite else { return CGFloat(defaultWidth) }
        return min(maxWidth, max(minWidth, CGFloat(value.rounded())))
    }

    static func defaultCollapsedKeys() -> Set<String> {
        [trashGroupKey]
    }

    static func decodeCollapsedKeys(from json: String) -> Set<String> {
        guard !json.isEmpty,
              let data = json.data(using: .utf8),
              let arr = try? JSONDecoder().decode([String].self, from: data) else {
            return defaultCollapsedKeys()
        }
        return Set(arr)
    }

    static func encodeCollapsedKeys(_ keys: Set<String>) -> String {
        guard let data = try? JSONEncoder().encode(Array(keys).sorted()),
              let str = String(data: data, encoding: .utf8) else {
            return "[\"\(trashGroupKey)\"]"
        }
        return str
    }

    struct FolderSection: Identifiable, Equatable {
        let id: String
        let folderId: String?
        let name: String
        let isUnfiled: Bool
        let boards: [BoardMeta]
    }

    static func sortBoards(
        _ boards: [BoardMeta],
        sortMode: WelcomeView.SortMode,
        ascending: Bool
    ) -> [BoardMeta] {
        boards.sorted { lhs, rhs in
            if lhs.isPinned != rhs.isPinned { return lhs.isPinned }
            let cmp: ComparisonResult
            switch sortMode {
            case .name, .folder:
                cmp = lhs.name.localizedStandardCompare(rhs.name)
            case .modified:
                if lhs.modified == rhs.modified {
                    cmp = lhs.name.localizedStandardCompare(rhs.name)
                } else {
                    cmp = lhs.modified < rhs.modified ? .orderedAscending : .orderedDescending
                }
            case .created:
                if lhs.created == rhs.created {
                    cmp = lhs.name.localizedStandardCompare(rhs.name)
                } else {
                    cmp = lhs.created < rhs.created ? .orderedAscending : .orderedDescending
                }
            case .kind:
                let lRank = lhs.pdfPageCount != nil ? 2 : (lhs.isMarkdown ? 1 : 0)
                let rRank = rhs.pdfPageCount != nil ? 2 : (rhs.isMarkdown ? 1 : 0)
                if lRank != rRank {
                    cmp = lRank < rRank ? .orderedAscending : .orderedDescending
                } else {
                    cmp = lhs.name.localizedStandardCompare(rhs.name)
                }
            }
            if cmp == .orderedSame {
                return lhs.name.localizedStandardCompare(rhs.name) == .orderedAscending
            }
            return ascending ? (cmp == .orderedAscending) : (cmp == .orderedDescending)
        }
    }

    static func buildRecentBoards(
        boards: [BoardMeta],
        recentFileURLs: [URL],
        limit: Int = 10
    ) -> [BoardMeta] {
        var byId: [String: BoardMeta] = [:]
        byId.reserveCapacity(boards.count)
        for board in boards { byId[board.id] = board }

        var seen = Set<String>()
        var result: [BoardMeta] = []

        for url in recentFileURLs {
            let id = url.deletingPathExtension().lastPathComponent
            guard !seen.contains(id), let board = byId[id] else { continue }
            seen.insert(id)
            result.append(board)
            if result.count >= limit { return result }
        }

        for board in boards.sorted(by: { $0.modified > $1.modified }) {
            guard !seen.contains(board.id) else { continue }
            seen.insert(board.id)
            result.append(board)
            if result.count >= limit { break }
        }
        return result
    }

    static func buildFolderSections(
        boards: [BoardMeta],
        folders: [BoardFolder],
        searchQuery: String,
        sortMode: WelcomeView.SortMode,
        ascending: Bool
    ) -> (folders: [FolderSection], unfiled: FolderSection) {
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        let isSearching = !trimmed.isEmpty

        var folderIdByBoardId: [String: String] = [:]
        for folder in folders {
            for bid in folder.boardIds where folderIdByBoardId[bid] == nil {
                folderIdByBoardId[bid] = folder.id
            }
        }

        let filteredBoards: [BoardMeta] = isSearching
            ? boards.filter { board in
                board.name.localizedCaseInsensitiveContains(trimmed)
                    || WelcomeView.boardKindLabel(board).localizedCaseInsensitiveContains(trimmed)
            }
            : boards

        var boardsByFolderId: [String: [BoardMeta]] = [:]
        var unfiledBoards: [BoardMeta] = []
        for board in filteredBoards {
            if let fid = folderIdByBoardId[board.id] {
                boardsByFolderId[fid, default: []].append(board)
            } else {
                unfiledBoards.append(board)
            }
        }

        var folderSections: [FolderSection] = []
        for folder in folders {
            let items = sortBoards(boardsByFolderId[folder.id] ?? [], sortMode: sortMode, ascending: ascending)
            let nameMatches = isSearching && folder.name.localizedCaseInsensitiveContains(trimmed)
            if isSearching && items.isEmpty && !nameMatches {
                continue
            }
            folderSections.append(
                FolderSection(
                    id: folder.id,
                    folderId: folder.id,
                    name: folder.name,
                    isUnfiled: false,
                    boards: items
                )
            )
        }

        folderSections.sort { a, b in
            if sortMode == .name || sortMode == .folder {
                let cmp = a.name.localizedStandardCompare(b.name)
                return ascending ? (cmp == .orderedAscending) : (cmp == .orderedDescending)
            }
            return a.name.localizedStandardCompare(b.name) == .orderedAscending
        }

        let sortedUnfiled = sortBoards(unfiledBoards, sortMode: sortMode, ascending: ascending)
        let unfiledSection = FolderSection(
            id: unfiledGroupKey,
            folderId: nil,
            name: "Unfiled",
            isUnfiled: true,
            boards: sortedUnfiled
        )
        return (folderSections, unfiledSection)
    }

    static func nextBoardIdAfterTrashing(
        trashedId: String,
        remainingBoards: [BoardMeta],
        recentFileURLs: [URL]
    ) -> String? {
        if let firstRecent = buildRecentBoards(boards: remainingBoards, recentFileURLs: recentFileURLs, limit: 1).first,
           firstRecent.id != trashedId {
            return firstRecent.id
        }
        return remainingBoards.first(where: { $0.id != trashedId })?.id
    }
}

// MARK: - Apple Notes–Style 2-Pane Tabbed Library Sidebar

struct TabbedLibrarySidebarView: View {
    var model: DrawingModel
    @Binding var viewModeRaw: String
    let onSelectBoard: (BoardMeta) -> Void
    let onOpenInDedicatedWindow: (BoardMeta) -> Void
    let onCreateTissue: (String?) -> Void
    let onCreateMarkdown: (String?) -> Void
    let onOpenFile: () -> Void
    let onSelectTrashEntry: (TrashEntry) -> Void
    let onBoardTrashed: (String) -> Void

    #if os(macOS)
    @Environment(UpdateManager.self) private var updater
    @State private var isHoveringUpdate = false
    #endif

    @AppStorage("boardSort") private var sortRaw: String = WelcomeView.SortMode.modified.rawValue
    @AppStorage("boardSortAscending") private var sortAscending: Bool = false
    @AppStorage("tabbedCollapsedGroupsJSON") private var collapsedGroupsJSON: String = "[\"__trash__\"]"

    @State private var searchText: String = ""
    @State private var hoveredBoardRowKey: String? = nil
    @State private var hoveredGroupKey: String? = nil
    @State private var dropTargetedGroupKey: String? = nil
    @State private var openSwipeRowKey: String? = nil

    @State private var showNewFolderAlert: Bool = false
    @State private var newFolderName: String = ""
    @State private var renameFolderTarget: BoardFolder? = nil
    @State private var renameFolderText: String = ""
    @State private var renameBoardTarget: BoardMeta? = nil
    @State private var renameBoardText: String = ""
    @State private var showEmptyTrashAlert: Bool = false
    @State private var permanentDeleteTarget: TrashEntry? = nil

    @State private var showingExporter: Bool = false
    @State private var exportDocument = ExportDocument(data: Data())
    @State private var exportType: UTType = .png
    @State private var exportName: String = "Tissue.png"

    @State private var isHoveringSettings = false
    @State private var isHoveringHelp = false
    @State private var isHoveringAbout = false
    @State private var isHoveringTheme = false
    @State private var isHoveringNewFolder = false

    @FocusState private var searchFieldFocused: Bool

    private enum SidebarExportKind { case png, jpeg, pdf, scenesPDF, html, markdown, wb }

    private var isDark: Bool { model.appSettings.isDarkMode }
    private var sortMode: WelcomeView.SortMode {
        WelcomeView.SortMode(rawValue: sortRaw) ?? .modified
    }
    private var isSearching: Bool {
        !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var collapsedKeys: Set<String> {
        TabbedSidebarSpec.decodeCollapsedKeys(from: collapsedGroupsJSON)
    }

    private func isGroupCollapsed(_ key: String) -> Bool {
        if isSearching { return false }
        if key == TabbedSidebarSpec.trashGroupKey, model.selectedTabbedTrashId != nil {
            return false
        }
        return collapsedKeys.contains(key)
    }

    private func toggleGroup(_ key: String) {
        var next = collapsedKeys
        if next.contains(key) {
            next.remove(key)
        } else {
            next.insert(key)
        }
        withAnimation(.easeInOut(duration: 0.16)) {
            collapsedGroupsJSON = TabbedSidebarSpec.encodeCollapsedKeys(next)
        }
    }

    private func toggleSortColumn(_ mode: WelcomeView.SortMode) {
        if sortMode == mode || (mode == .name && sortMode == .folder) {
            sortAscending.toggle()
        } else {
            sortRaw = mode.rawValue
            sortAscending = mode.defaultAscending
        }
    }

    private var recentBoards: [BoardMeta] {
        TabbedSidebarSpec.buildRecentBoards(
            boards: model.boards,
            recentFileURLs: model.recentFiles,
            limit: 10
        )
    }

    private var filteredTrash: [TrashEntry] {
        let trimmed = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        let sorted = model.trashedBoards.sorted { $0.deletedAt > $1.deletedAt }
        guard !trimmed.isEmpty else { return sorted }
        return sorted.filter { $0.name.localizedCaseInsensitiveContains(trimmed) }
    }

    private var sidebarBackground: Color {
        isDark
            ? Color(red: 0.095, green: 0.098, blue: 0.11)
            : Color(red: 0.955, green: 0.957, blue: 0.968)
    }

    private var groupTintColor: Color {
        isDark ? Color.white.opacity(0.045) : Color.black.opacity(0.035)
    }

    var body: some View {
        let sections = TabbedSidebarSpec.buildFolderSections(
            boards: model.boards,
            folders: model.folders,
            searchQuery: searchText,
            sortMode: sortMode,
            ascending: sortAscending
        )

        VStack(alignment: .leading, spacing: 0) {
            headerBar
            controlsBar
            searchBar

            Divider().opacity(isDark ? 0.28 : 0.45)

            ScrollView(.vertical, showsIndicators: false) {
                LazyVStack(alignment: .leading, spacing: 6) {
                    // 1. Recents (hidden during active search to prevent duplicate hits)
                    if !isSearching && !recentBoards.isEmpty {
                        collapsibleGroup(
                            key: TabbedSidebarSpec.recentsGroupKey,
                            icon: "clock",
                            iconColor: .accentColor,
                            title: "Recents",
                            count: recentBoards.count,
                            folderId: nil,
                            acceptsDrop: false,
                            boards: recentBoards
                        )
                    }

                    // 2. User Folders
                    ForEach(sections.folders) { folderSection in
                        collapsibleGroup(
                            key: folderSection.id,
                            icon: "folder.fill",
                            iconColor: isDark ? Color(red: 0.45, green: 0.78, blue: 1.0) : Color(red: 0.18, green: 0.56, blue: 0.96),
                            title: folderSection.name,
                            count: folderSection.boards.count,
                            folderId: folderSection.folderId,
                            acceptsDrop: true,
                            boards: folderSection.boards
                        )
                    }

                    // 3. Unfiled
                    if !sections.unfiled.boards.isEmpty || !model.folders.isEmpty {
                        collapsibleGroup(
                            key: TabbedSidebarSpec.unfiledGroupKey,
                            icon: "tray",
                            iconColor: .secondary,
                            title: "Unfiled",
                            count: sections.unfiled.boards.count,
                            folderId: nil,
                            acceptsDrop: true,
                            boards: sections.unfiled.boards
                        )
                    }

                    // Empty search state
                    if isSearching
                        && sections.folders.allSatisfy({ $0.boards.isEmpty })
                        && sections.unfiled.boards.isEmpty
                        && filteredTrash.isEmpty {
                        VStack(spacing: 6) {
                            Image(systemName: "magnifyingglass")
                                .font(.system(size: 20))
                                .foregroundColor(.secondary.opacity(0.65))
                            Text("No matching items")
                                .font(.system(size: 12.5, weight: .medium))
                                .foregroundColor(.secondary)
                            Button("Clear Search") {
                                searchText = ""
                            }
                            .font(.system(size: 11.5))
                            .buttonStyle(.plain)
                            .foregroundColor(.accentColor)
                            .pointingHand()
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 28)
                    }

                    // 4. Recently Deleted
                    if !filteredTrash.isEmpty || (!isSearching && !model.trashedBoards.isEmpty) {
                        trashCollapsibleGroup(entries: filteredTrash)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 8)
            }
            .scrollIndicators(.hidden)

            Divider().opacity(isDark ? 0.28 : 0.45)

            footerBar
        }
        .background(sidebarBackground)
        .overlay(alignment: .trailing) {
            Rectangle()
                .fill(isDark ? Color.white.opacity(0.09) : Color.black.opacity(0.08))
                .frame(width: 1)
                .allowsHitTesting(false)
        }
        .foregroundColor(isDark ? .white : .primary)
        .onDrop(
            of: ExternalFileDrop.documentDropUTTypes,
            isTargeted: Binding(
                get: { model.isExternalFileDragTargeted },
                set: { model.isExternalFileDragTargeted = $0 }
            )
        ) { providers in
            handleExternalFileDrop(providers, folderId: nil)
        }
        .onChange(of: searchFieldFocused) { _, focused in
            model.isSidebarTextInputFocused = focused
        }
        .onChange(of: model.currentBoardId) { _, _ in
            openSwipeRowKey = nil
        }
        .onDisappear {
            model.isSidebarTextInputFocused = false
            openSwipeRowKey = nil
        }
        .alert("New Folder", isPresented: $showNewFolderAlert) {
            TextField("Folder name", text: $newFolderName)
            Button("Cancel", role: .cancel) { newFolderName = "" }
            Button("Create") {
                let trimmed = newFolderName.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    model.createFolder(name: trimmed)
                }
                newFolderName = ""
            }
        }
        .alert("Rename Folder", isPresented: Binding(
            get: { renameFolderTarget != nil },
            set: { if !$0 { renameFolderTarget = nil } }
        )) {
            TextField("Folder name", text: $renameFolderText)
            Button("Cancel", role: .cancel) { renameFolderTarget = nil }
            Button("Rename") {
                if let folder = renameFolderTarget {
                    let trimmed = renameFolderText.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty {
                        model.renameFolder(id: folder.id, to: trimmed)
                    }
                }
                renameFolderTarget = nil
            }
        }
        .alert("Rename Item", isPresented: Binding(
            get: { renameBoardTarget != nil },
            set: { if !$0 { renameBoardTarget = nil } }
        )) {
            TextField("Title", text: $renameBoardText)
            Button("Cancel", role: .cancel) { renameBoardTarget = nil }
            Button("Rename") {
                if let board = renameBoardTarget {
                    let trimmed = renameBoardText.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty {
                        model.renameBoard(id: board.id, to: trimmed)
                    }
                }
                renameBoardTarget = nil
            }
        }
        .alert("Empty Recently Deleted?", isPresented: $showEmptyTrashAlert) {
            Button("Cancel", role: .cancel) {}
            Button("Empty Trash", role: .destructive) {
                model.selectedTabbedTrashId = nil
                model.emptyTrash()
            }
        } message: {
            Text("This permanently deletes \(model.trashedBoards.count) item(s) and cannot be undone.")
        }
        .alert("Delete Permanently?", isPresented: Binding(
            get: { permanentDeleteTarget != nil },
            set: { if !$0 { permanentDeleteTarget = nil } }
        )) {
            Button("Cancel", role: .cancel) { permanentDeleteTarget = nil }
            Button("Delete", role: .destructive) {
                if let entry = permanentDeleteTarget {
                    if model.selectedTabbedTrashId == entry.id {
                        model.selectedTabbedTrashId = nil
                    }
                    model.permanentlyDeleteTrashedBoard(id: entry.id)
                }
                permanentDeleteTarget = nil
            }
        } message: {
            if let entry = permanentDeleteTarget {
                Text("\"\(entry.name)\" will be permanently deleted.")
            }
        }
        .fileExporter(
            isPresented: $showingExporter,
            document: exportDocument,
            contentType: exportType,
            defaultFilename: exportName
        ) { result in
            if case .failure(let error) = result {
                model.lastErrorMessage = "Export failed: \(error.localizedDescription)"
            }
        }
    }

    // MARK: - Header / Controls / Search

    private var headerBar: some View {
        HStack(spacing: 8) {
            Image("logo")
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(width: 21, height: 21)
            Text("Tissue Box")
                .font(.system(size: 14.5, weight: .bold, design: .rounded))
                .lineLimit(1)
            Spacer(minLength: 4)
        }
        .padding(.horizontal, 12)
        .padding(.top, 12)
        .padding(.bottom, 8)
    }

    private var controlsBar: some View {
        HStack(spacing: 6) {
            // 3-way View Switcher (Grid · List · Tabbed)
            HStack(spacing: 1) {
                viewModeSegmentButton(mode: .thumbnails, icon: "square.grid.2x2", label: "Grid View")
                viewModeSegmentButton(mode: .list, icon: "list.bullet", label: "List View")
                viewModeSegmentButton(mode: .tabbed, icon: "sidebar.left", label: "Tabbed View")
            }
            .padding(2)
            .background(Color.primary.opacity(isDark ? 0.1 : 0.06))
            .clipShape(RoundedRectangle(cornerRadius: 7))

            Spacer(minLength: 2)

            // Sort menu
            Menu {
                ForEach([WelcomeView.SortMode.modified, .created, .name, .kind], id: \.self) { mode in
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
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundColor(.primary)
                    .frame(width: 26, height: 24)
                    .background(Color.primary.opacity(0.06))
                    .clipShape(RoundedRectangle(cornerRadius: 6))
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .help("Sort: \(sortMode.rawValue) (\(sortAscending ? "Ascending" : "Descending"))")
            .accessibilityLabel("Sort items")
            .pointingHand()

            // Open file
            Button(action: onOpenFile) {
                Image(systemName: "folder")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(.primary)
                    .frame(width: 26, height: 24)
                    .background(Color.primary.opacity(0.06))
                    .clipShape(RoundedRectangle(cornerRadius: 6))
            }
            .buttonStyle(.plain)
            .help("Open .wb, .pdf, or .md File… (⌘O)")
            .accessibilityLabel("Open file")
            .pointingHand()

            // New menu
            Menu {
                Button { onCreateTissue(nil) } label: {
                    Label("New Tissue", systemImage: "scribble.variable")
                }
                Button { onCreateMarkdown(nil) } label: {
                    Label("New Markdown", systemImage: "doc.text")
                }
                Divider()
                Button {
                    newFolderName = ""
                    showNewFolderAlert = true
                } label: {
                    Label("New Folder…", systemImage: "folder.badge.plus")
                }
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(.white)
                    .frame(width: 26, height: 24)
                    .background(Color.accentColor)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .help("New Tissue, Markdown, or Folder")
            .accessibilityLabel("New item")
            .pointingHand()
        }
        .padding(.horizontal, 10)
        .padding(.bottom, 8)
    }

    private func viewModeSegmentButton(mode: WelcomeView.ViewMode, icon: String, label: String) -> some View {
        let isActive = viewModeRaw == mode.rawValue
        return Button {
            viewModeRaw = mode.rawValue
        } label: {
            Image(systemName: icon)
                .font(.system(size: 11.5, weight: isActive ? .semibold : .regular))
                .foregroundColor(isActive ? (isDark ? .white : .primary) : .secondary)
                .frame(width: 26, height: 20)
                .background(
                    RoundedRectangle(cornerRadius: 5)
                        .fill(isActive ? (isDark ? Color.white.opacity(0.18) : Color.white) : Color.clear)
                        .shadow(color: isActive ? Color.black.opacity(isDark ? 0.25 : 0.08) : .clear, radius: 1, y: 0.5)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(label)
        .accessibilityLabel(label)
        .pointingHand()
    }

    private var searchBar: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 11.5))
                .foregroundColor(.secondary)
            TextField("Search notes & tissues…", text: $searchText)
                .textFieldStyle(.plain)
                .font(.system(size: 12.5))
                .focused($searchFieldFocused)
            if !searchText.isEmpty {
                Button {
                    searchText = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 12))
                        .foregroundColor(.secondary.opacity(0.8))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
                .pointingHand()
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(Color.primary.opacity(isDark ? 0.09 : 0.055))
        .clipShape(RoundedRectangle(cornerRadius: 7))
        .padding(.horizontal, 10)
        .padding(.bottom, 8)
    }

    // MARK: - Collapsible Groups

    @ViewBuilder
    private func collapsibleGroup(
        key: String,
        icon: String,
        iconColor: Color,
        title: String,
        count: Int,
        folderId: String?,
        acceptsDrop: Bool,
        boards: [BoardMeta]
    ) -> some View {
        let collapsed = isGroupCollapsed(key)
        let isDropTarget = dropTargetedGroupKey == key
        let isHovered = hoveredGroupKey == key

        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 5) {
                Button {
                    toggleGroup(key)
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundColor(.secondary)
                            .rotationEffect(.degrees(collapsed ? 0 : 90))
                            .frame(width: 12)
                        Image(systemName: icon)
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundColor(iconColor)
                            .frame(width: 15)
                        Text(title)
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundColor(.primary.opacity(0.86))
                            .lineLimit(1)
                            .truncationMode(.tail)
                        Spacer(minLength: 4)
                        Text("\(count)")
                            .font(.system(size: 10.5, weight: .medium).monospacedDigit())
                            .foregroundColor(.secondary)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(Color.primary.opacity(0.06))
                            .clipShape(Capsule())
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .pointingHand()

                if let folderId, isHovered {
                    Menu {
                        Button { onCreateTissue(folderId) } label: {
                            Label("New Tissue in Folder", systemImage: "scribble.variable")
                        }
                        Button { onCreateMarkdown(folderId) } label: {
                            Label("New Markdown in Folder", systemImage: "doc.text")
                        }
                    } label: {
                        Image(systemName: "plus")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundColor(.secondary)
                            .frame(width: 18, height: 18)
                            .background(Color.primary.opacity(0.08))
                            .clipShape(RoundedRectangle(cornerRadius: 4))
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()
                    .help("New item in \"\(title)\"")
                    .pointingHand()
                }
            }
            .padding(.horizontal, 7)
            .padding(.vertical, 5)
            .background(
                RoundedRectangle(cornerRadius: 6)
                    .fill(isDropTarget ? Color.accentColor.opacity(0.18) : (isHovered ? groupTintColor : Color.clear))
                    .overlay(
                        RoundedRectangle(cornerRadius: 6)
                            .stroke(isDropTarget ? Color.accentColor : Color.clear, lineWidth: 1.5)
                    )
            )
            .onHover { hovering in
                hoveredGroupKey = hovering ? key : (hoveredGroupKey == key ? nil : hoveredGroupKey)
            }
            .contextMenu {
                if let folderId, let folder = model.folders.first(where: { $0.id == folderId }) {
                    Button { onCreateTissue(folderId) } label: {
                        Label("New Tissue in Folder", systemImage: "scribble.variable")
                    }
                    Button { onCreateMarkdown(folderId) } label: {
                        Label("New Markdown in Folder", systemImage: "doc.text")
                    }
                    Divider()
                    Button {
                        renameFolderTarget = folder
                        renameFolderText = folder.name
                    } label: {
                        Label("Rename Folder…", systemImage: "pencil")
                    }
                    Button(role: .destructive) {
                        model.deleteFolder(id: folder.id)
                    } label: {
                        Label("Delete Folder", systemImage: "trash")
                    }
                } else if key == TabbedSidebarSpec.unfiledGroupKey {
                    Button { onCreateTissue(nil) } label: {
                        Label("New Unfiled Tissue", systemImage: "scribble.variable")
                    }
                    Button { onCreateMarkdown(nil) } label: {
                        Label("New Unfiled Markdown", systemImage: "doc.text")
                    }
                }
            }

            if !collapsed {
                if boards.isEmpty {
                    Text(folderId != nil ? "Empty folder" : "No unfiled items")
                        .font(.system(size: 11))
                        .foregroundColor(.secondary.opacity(0.7))
                        .padding(.leading, 28)
                        .padding(.vertical, 4)
                } else {
                    ForEach(boards) { board in
                        boardEntryRow(board: board, groupKey: key)
                    }
                }
            }
        }
        .onDrop(
            of: ExternalFileDrop.folderDropUTTypes,
            isTargeted: Binding(
                get: { dropTargetedGroupKey == key },
                set: { targeted in
                    guard acceptsDrop else { return }
                    dropTargetedGroupKey = targeted ? key : (dropTargetedGroupKey == key ? nil : dropTargetedGroupKey)
                }
            )
        ) { providers in
            dropTargetedGroupKey = nil
            if ExternalFileDrop.hasSupportedDocumentProvider(providers) {
                return handleExternalFileDrop(providers, folderId: acceptsDrop ? folderId : nil)
            }
            guard acceptsDrop else { return false }
            return ExternalFileDrop.loadPlainTextStrings(from: providers) { items in
                let ids = items
                    .flatMap { $0.split(separator: "\n").map(String.init) }
                    .filter { id in model.boards.contains(where: { $0.id == id }) }
                guard !ids.isEmpty else { return }
                for id in ids {
                    model.moveBoard(boardId: id, toFolder: folderId)
                }
            }
        }
    }

    @ViewBuilder
    private func boardSwipeActionButton(
        action: TabbedSwipeAction,
        board: BoardMeta,
        close: @escaping () -> Void
    ) -> some View {
        let label = action.label(isPinned: board.isPinned)
        let icon = action.systemImage(isPinned: board.isPinned)
        if action == .moveToFolder {
            Menu {
                let currentFolderId = model.folders.first(where: { $0.boardIds.contains(board.id) })?.id
                ForEach(model.folders) { folder in
                    Button {
                        close()
                        model.moveBoard(boardId: board.id, toFolder: folder.id)
                    } label: {
                        HStack {
                            Text(folder.name)
                            if currentFolderId == folder.id {
                                Image(systemName: "checkmark")
                            }
                        }
                    }
                }
                if currentFolderId != nil {
                    if !model.folders.isEmpty { Divider() }
                    Button {
                        close()
                        model.moveBoard(boardId: board.id, toFolder: nil)
                    } label: {
                        Label("Remove from Folder", systemImage: "tray")
                    }
                }
                if model.folders.isEmpty {
                    Button("New Folder…") {
                        close()
                        newFolderName = ""
                        showNewFolderAlert = true
                    }
                }
            } label: {
                TabbedSwipeActionTileLabel(title: label, systemImage: icon, tint: action.tintColor)
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize(horizontal: true, vertical: false)
            .accessibilityLabel("\(label) \(board.name)")
            .help("Move \(board.name) to folder")
            .pointingHand()
        } else {
            Button(role: action == .trash ? .destructive : nil) {
                close()
                performBoardSwipeAction(action, on: board)
            } label: {
                TabbedSwipeActionTileLabel(title: label, systemImage: icon, tint: action.tintColor)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(label) \(board.name)")
            .help(label)
            .pointingHand()
        }
    }

    private func performBoardSwipeAction(_ action: TabbedSwipeAction, on board: BoardMeta) {
        switch action {
        case .none, .moveToFolder:
            break
        case .trash:
            let trashedId = board.id
            model.trashBoard(id: board.id, name: board.name)
            onBoardTrashed(trashedId)
        case .pin:
            model.togglePinBoard(id: board.id)
        case .rename:
            renameBoardTarget = board
            renameBoardText = board.name
        case .openWindow:
            onOpenInDedicatedWindow(board)
        case .exportPDF:
            exportBoard(board, kind: .pdf)
        }
    }

    private func boardEntryRow(board: BoardMeta, groupKey: String) -> some View {
        let rowKey = "\(groupKey)::\(board.id)"
        let isSelected = model.selectedTabbedTrashId == nil
            && !model.showWelcome
            && model.currentBoardId == board.id
        let isHovered = hoveredBoardRowKey == rowKey
        let leadingActions = TabbedSwipeSpec.resolveActions(
            side: .leading,
            primary: model.appSettings.tabbedSwipeRightAction,
            secondary: model.appSettings.tabbedSwipeRightSecondaryAction
        )
        let trailingActions = TabbedSwipeSpec.resolveActions(
            side: .trailing,
            primary: model.appSettings.tabbedSwipeLeftAction,
            secondary: model.appSettings.tabbedSwipeLeftSecondaryAction
        )

        let kindIcon: String = board.pdfPageCount != nil
            ? "doc.richtext"
            : (board.isMarkdown ? "doc.text" : "scribble.variable")
        let kindTint: Color = board.pdfPageCount != nil
            ? Color(red: 0.92, green: 0.34, blue: 0.28)
            : (board.isMarkdown
                ? Color(red: 0.24, green: 0.56, blue: 0.96)
                : Color(red: 0.58, green: 0.42, blue: 0.94))

        return TabbedSwipeRow(
            rowKey: rowKey,
            leadingWidth: CGFloat(leadingActions.count) * TabbedSwipeSpec.actionButtonWidth,
            trailingWidth: CGFloat(trailingActions.count) * TabbedSwipeSpec.actionButtonWidth,
            cornerRadius: 7,
            maskBackground: sidebarBackground,
            openRowKey: $openSwipeRowKey,
            leadingTray: { close in
                HStack(spacing: 0) {
                    ForEach(leadingActions) { action in
                        boardSwipeActionButton(action: action, board: board, close: close)
                    }
                }
            },
            trailingTray: { close in
                HStack(spacing: 0) {
                    ForEach(trailingActions) { action in
                        boardSwipeActionButton(action: action, board: board, close: close)
                    }
                }
            }
        ) {
            HStack(spacing: 8) {
                ZStack {
                    RoundedRectangle(cornerRadius: 5.5)
                        .fill(isSelected ? Color.white.opacity(0.22) : kindTint.opacity(isDark ? 0.2 : 0.13))
                        .frame(width: 24, height: 24)
                    Image(systemName: kindIcon)
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundColor(isSelected ? .white : kindTint)
                }

                VStack(alignment: .leading, spacing: 1.5) {
                    HStack(spacing: 4) {
                        if board.isPinned {
                            Image(systemName: "pin.fill")
                                .font(.system(size: 9))
                                .foregroundColor(isSelected ? .white.opacity(0.9) : .orange)
                        }
                        Text(board.name)
                            .font(.system(size: 12.5, weight: isSelected ? .semibold : .medium))
                            .foregroundColor(isSelected ? .white : .primary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }

                    HStack(spacing: 4) {
                        Text(Self.compactRelativeDate(board.modified))
                        Text("·")
                        Text(Self.subtitleKind(board))
                    }
                    .font(.system(size: 10.5))
                    .foregroundColor(isSelected ? .white.opacity(0.8) : .secondary)
                    .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if isHovered && openSwipeRowKey != rowKey {
                    Button {
                        onOpenInDedicatedWindow(board)
                    } label: {
                        Image(systemName: "arrow.up.right.square")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundColor(isSelected ? .white.opacity(0.92) : .secondary)
                            .frame(width: 22, height: 22)
                            .background(isSelected ? Color.white.opacity(0.16) : Color.primary.opacity(0.08))
                            .clipShape(RoundedRectangle(cornerRadius: 5))
                    }
                    .buttonStyle(.plain)
                    .help("Open in Dedicated Window")
                    .accessibilityLabel("Open \(board.name) in dedicated window")
                    .pointingHand()
                }
            }
            .padding(.leading, 18)
            .padding(.trailing, 8)
            .padding(.vertical, 6)
            .background(
                RoundedRectangle(cornerRadius: openSwipeRowKey == rowKey ? 0 : 7)
                    .fill(
                        isSelected
                            ? Color.accentColor
                            : (isHovered ? Color.primary.opacity(isDark ? 0.09 : 0.055) : Color.clear)
                    )
            )
            .contentShape(Rectangle())
            .onTapGesture(count: 2) {
                openSwipeRowKey = nil
                onOpenInDedicatedWindow(board)
            }
            .simultaneousGesture(
                TapGesture(count: 1).onEnded {
                    openSwipeRowKey = nil
                    onSelectBoard(board)
                }
            )
            .onHover { hovering in
                hoveredBoardRowKey = hovering ? rowKey : (hoveredBoardRowKey == rowKey ? nil : hoveredBoardRowKey)
            }
            .draggable(board.id)
            .help("\(board.name) — Click to open · Double-click for dedicated window")
        }
        .contextMenu {
            Button {
                onSelectBoard(board)
            } label: {
                Label("Open in Pane", systemImage: "rectangle.righthalf.inset.filled")
            }
            Button {
                onOpenInDedicatedWindow(board)
            } label: {
                Label("Open in Dedicated Window", systemImage: "macwindow.badge.plus")
            }
            Divider()
            Button {
                model.togglePinBoard(id: board.id)
            } label: {
                Label(board.isPinned ? "Unpin" : "Pin", systemImage: board.isPinned ? "pin.slash" : "pin")
            }
            Button {
                renameBoardTarget = board
                renameBoardText = board.name
            } label: {
                Label("Rename…", systemImage: "pencil")
            }
            Menu {
                let currentFolderId = model.folders.first(where: { $0.boardIds.contains(board.id) })?.id
                ForEach(model.folders) { folder in
                    Button {
                        model.moveBoard(boardId: board.id, toFolder: folder.id)
                    } label: {
                        HStack {
                            Text(folder.name)
                            if currentFolderId == folder.id {
                                Image(systemName: "checkmark")
                            }
                        }
                    }
                }
                if currentFolderId != nil {
                    if !model.folders.isEmpty { Divider() }
                    Button {
                        model.moveBoard(boardId: board.id, toFolder: nil)
                    } label: {
                        Label("Remove from Folder", systemImage: "tray")
                    }
                }
                if model.folders.isEmpty {
                    Button("New Folder…") {
                        newFolderName = ""
                        showNewFolderAlert = true
                    }
                }
            } label: {
                Label("Move to Folder", systemImage: "folder")
            }
            Menu {
                if board.isMarkdown {
                    Button { exportBoard(board, kind: .pdf) } label: { Label("PDF…", systemImage: "doc.richtext") }
                    Button { exportBoard(board, kind: .html) } label: { Label("HTML…", systemImage: "globe") }
                    Button { exportBoard(board, kind: .markdown) } label: { Label("Markdown (.md)…", systemImage: "doc.text") }
                    Button { exportBoard(board, kind: .wb) } label: { Label("Tissue (.wb)…", systemImage: "square.and.arrow.down") }
                } else {
                    Button { exportBoard(board, kind: .png) } label: { Label("PNG…", systemImage: "photo") }
                    Button { exportBoard(board, kind: .jpeg) } label: { Label("JPEG…", systemImage: "photo") }
                    Button { exportBoard(board, kind: .pdf) } label: { Label("PDF…", systemImage: "doc.richtext") }
                    if board.pdfPageCount == nil {
                        Button { exportBoard(board, kind: .scenesPDF) } label: { Label("Scenes PDF…", systemImage: "rectangle.stack") }
                    }
                    Button { exportBoard(board, kind: .wb) } label: { Label("Tissue (.wb)…", systemImage: "square.and.arrow.down") }
                }
            } label: {
                Label("Export", systemImage: "square.and.arrow.up")
            }
            Divider()
            Button(role: .destructive) {
                let trashedId = board.id
                model.trashBoard(id: board.id, name: board.name)
                onBoardTrashed(trashedId)
            } label: {
                Label("Move to Recently Deleted", systemImage: "trash")
            }
        }
        .pointingHand()
    }

    private func trashCollapsibleGroup(entries: [TrashEntry]) -> some View {
        let key = TabbedSidebarSpec.trashGroupKey
        let collapsed = isGroupCollapsed(key)
        let isHovered = hoveredGroupKey == key

        return VStack(alignment: .leading, spacing: 2) {
            Button {
                toggleGroup(key)
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundColor(.secondary)
                        .rotationEffect(.degrees(collapsed ? 0 : 90))
                        .frame(width: 12)
                    Image(systemName: "trash")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(.secondary)
                        .frame(width: 15)
                    Text("Recently Deleted")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundColor(.secondary)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Text("\(entries.count)")
                        .font(.system(size: 10.5, weight: .medium).monospacedDigit())
                        .foregroundColor(.secondary)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(Color.primary.opacity(0.06))
                        .clipShape(Capsule())
                }
                .padding(.horizontal, 7)
                .padding(.vertical, 5)
                .background(
                    RoundedRectangle(cornerRadius: 6)
                        .fill(isHovered ? groupTintColor : Color.clear)
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hovering in
                hoveredGroupKey = hovering ? key : (hoveredGroupKey == key ? nil : hoveredGroupKey)
            }
            .contextMenu {
                Button(role: .destructive) {
                    showEmptyTrashAlert = true
                } label: {
                    Label("Empty Recently Deleted", systemImage: "trash.slash")
                }
                .disabled(model.trashedBoards.isEmpty)
            }
            .pointingHand()

            if !collapsed {
                ForEach(entries) { entry in
                    let isSelected = model.selectedTabbedTrashId == entry.id
                    let rowKey = "trash::\(entry.id)"
                    let rowHovered = hoveredBoardRowKey == rowKey
                    TabbedSwipeRow(
                        rowKey: rowKey,
                        leadingWidth: TabbedSwipeSpec.actionButtonWidth,
                        trailingWidth: TabbedSwipeSpec.actionButtonWidth,
                        cornerRadius: 6.5,
                        maskBackground: sidebarBackground,
                        openRowKey: $openSwipeRowKey,
                        leadingTray: { close in
                            Button {
                                close()
                                if model.restoreBoard(id: entry.id) {
                                    model.selectedTabbedTrashId = nil
                                    if let restored = model.boards.first {
                                        onSelectBoard(restored)
                                    }
                                }
                            } label: {
                                TabbedSwipeActionTileLabel(
                                    title: "Restore",
                                    systemImage: "arrow.uturn.backward",
                                    tint: Color(red: 0.14, green: 0.54, blue: 0.24)
                                )
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Restore \(entry.name)")
                            .pointingHand()
                        },
                        trailingTray: { close in
                            Button(role: .destructive) {
                                close()
                                permanentDeleteTarget = entry
                            } label: {
                                TabbedSwipeActionTileLabel(
                                    title: "Delete",
                                    systemImage: "trash",
                                    tint: TabbedSwipeAction.trash.tintColor
                                )
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Delete \(entry.name) permanently")
                            .pointingHand()
                        }
                    ) {
                        Button {
                            openSwipeRowKey = nil
                            onSelectTrashEntry(entry)
                        } label: {
                            HStack(spacing: 8) {
                                Image(systemName: "doc")
                                    .font(.system(size: 11.5))
                                    .foregroundColor(isSelected ? .white : .secondary)
                                    .frame(width: 20)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(entry.name)
                                        .font(.system(size: 12, weight: isSelected ? .semibold : .regular))
                                        .foregroundColor(isSelected ? .white : .secondary)
                                        .lineLimit(1)
                                    Text("Deleted \(Self.compactRelativeDate(entry.deletedAt))")
                                        .font(.system(size: 10))
                                        .foregroundColor(isSelected ? .white.opacity(0.8) : .secondary.opacity(0.75))
                                        .lineLimit(1)
                                }
                                Spacer(minLength: 2)
                            }
                            .padding(.leading, 20)
                            .padding(.trailing, 8)
                            .padding(.vertical, 5)
                            .background(
                                RoundedRectangle(cornerRadius: openSwipeRowKey == rowKey ? 0 : 6.5)
                                    .fill(
                                        isSelected
                                            ? Color.accentColor
                                            : (rowHovered ? Color.primary.opacity(isDark ? 0.08 : 0.05) : Color.clear)
                                    )
                            )
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .onHover { hovering in
                            hoveredBoardRowKey = hovering ? rowKey : (hoveredBoardRowKey == rowKey ? nil : hoveredBoardRowKey)
                        }
                    }
                    .contextMenu {
                        Button {
                            if model.restoreBoard(id: entry.id) {
                                model.selectedTabbedTrashId = nil
                                if let restored = model.boards.first {
                                    onSelectBoard(restored)
                                }
                            }
                        } label: {
                            Label("Restore", systemImage: "arrow.uturn.backward")
                        }
                        Button(role: .destructive) {
                            permanentDeleteTarget = entry
                        } label: {
                            Label("Delete Permanently…", systemImage: "trash.slash")
                        }
                    }
                    .pointingHand()
                }
            }
        }
        .padding(.top, 4)
    }

    // MARK: - Footer

    private var footerBar: some View {
        VStack(alignment: .leading, spacing: 6) {
            #if os(macOS)
            if let release = updater.availableUpdate {
                Button {
                    updater.presentAvailableUpdate()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "arrow.down.circle.fill")
                            .font(.system(size: 12))
                            .foregroundColor(.accentColor)
                        Text("Update v\(release.version)")
                            .font(.system(size: 11.5, weight: .semibold))
                            .lineLimit(1)
                        Spacer()
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .background(
                        RoundedRectangle(cornerRadius: 6)
                            .fill(Color.accentColor.opacity(isHoveringUpdate ? 0.18 : 0.12))
                    )
                }
                .buttonStyle(.plain)
                .onHover { isHoveringUpdate = $0 }
                .pointingHand()
                .padding(.horizontal, 8)
                .padding(.top, 6)
            }
            #endif

            HStack(spacing: 4) {
                footerIconButton(icon: "folder.badge.plus", tooltip: "New Folder", isHovered: isHoveringNewFolder) {
                    isHoveringNewFolder = $0
                } action: {
                    newFolderName = ""
                    showNewFolderAlert = true
                }
                footerIconButton(
                    icon: model.appSettings.themeMode.systemImage,
                    tooltip: model.appSettings.themeMode.toggleTooltip,
                    isHovered: isHoveringTheme
                ) {
                    isHoveringTheme = $0
                } action: {
                    model.cycleThemeMode()
                }
                Spacer()
                footerIconButton(icon: "questionmark.circle", tooltip: "Help", isHovered: isHoveringHelp) {
                    isHoveringHelp = $0
                } action: {
                    model.showHelp = true
                }
                footerIconButton(icon: "info.circle", tooltip: "About Tissue Box", isHovered: isHoveringAbout) {
                    isHoveringAbout = $0
                } action: {
                    model.showAbout = true
                }
                footerIconButton(icon: "gearshape", tooltip: "Settings (⌘,)", isHovered: isHoveringSettings) {
                    isHoveringSettings = $0
                } action: {
                    model.showSettingsSheet = true
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
        }
    }

    private func footerIconButton(
        icon: String,
        tooltip: String,
        isHovered: Bool,
        onHover: @escaping (Bool) -> Void,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 13))
                .foregroundColor(isHovered ? .primary : .secondary)
                .frame(width: 26, height: 24)
                .background(
                    RoundedRectangle(cornerRadius: 5.5)
                        .fill(isHovered ? Color.primary.opacity(0.08) : Color.clear)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover(perform: onHover)
        .help(tooltip)
        .accessibilityLabel(tooltip)
        .pointingHand()
    }

    // MARK: - Helpers

    private func handleExternalFileDrop(_ providers: [NSItemProvider], folderId: String? = nil) -> Bool {
        ExternalFileDrop.loadDroppedFiles(from: providers, allowImages: false) { payloads, unsupported in
            model.handleDroppedFiles(
                payloads,
                unsupportedCount: unsupported,
                folderId: folderId,
                allowImages: false
            )
        }
    }

    private func exportBoard(_ board: BoardMeta, kind: SidebarExportKind) {
        if model.currentBoardId == board.id {
            model.flushAutoSave()
        }
        let safeBase = board.name.replacingOccurrences(of: "/", with: "-")
        switch kind {
        case .png:
            guard let data = model.pngData(forBoardId: board.id) else {
                model.lastErrorMessage = "Nothing on \"\(board.name)\" to export."
                return
            }
            exportDocument = ExportDocument(data: data)
            exportType = .png
            exportName = "\(safeBase).png"
        case .jpeg:
            guard let data = model.jpegData(forBoardId: board.id) else {
                model.lastErrorMessage = "Nothing on \"\(board.name)\" to export."
                return
            }
            exportDocument = ExportDocument(data: data)
            exportType = .jpeg
            exportName = "\(safeBase).jpg"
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
                    exportDocument = ExportDocument(data: data)
                    exportType = .pdf
                    exportName = "\(safeBase).pdf"
                    showingExporter = true
                }
                return
            }
            guard let data = model.pdfData(forBoardId: board.id) else {
                model.lastErrorMessage = "Nothing on \"\(board.name)\" to export."
                return
            }
            exportDocument = ExportDocument(data: data)
            exportType = .pdf
            exportName = "\(safeBase).pdf"
        case .html:
            guard let data = model.markdownHTMLData(forBoardId: board.id) else {
                model.lastErrorMessage = "Failed to export \"\(board.name)\" as HTML."
                return
            }
            exportDocument = ExportDocument(data: data)
            exportType = .html
            exportName = "\(safeBase).html"
        case .markdown:
            guard let data = model.markdownSourceData(forBoardId: board.id) else {
                model.lastErrorMessage = "Failed to export \"\(board.name)\" as .md."
                return
            }
            exportDocument = ExportDocument(data: data)
            exportType = ExportDocument.markdownType
            exportName = safeBase.lowercased().hasSuffix(".md") ? safeBase : "\(safeBase).md"
        case .scenesPDF:
            guard let data = model.scenesPDFData(forBoardId: board.id) else {
                model.lastErrorMessage = "Add at least one scene to \"\(board.name)\" to export scenes as PDF."
                return
            }
            exportDocument = ExportDocument(data: data)
            exportType = .pdf
            exportName = "\(safeBase)-Scenes.pdf"
        case .wb:
            guard let data = model.wbData(forBoardId: board.id) else {
                model.lastErrorMessage = "Failed to export \"\(board.name)\" as .wb."
                return
            }
            exportDocument = ExportDocument(data: data)
            exportType = ExportDocument.wbType
            exportName = "\(safeBase).wb"
        }
        showingExporter = true
    }

    private static func subtitleKind(_ board: BoardMeta) -> String {
        if let pages = board.pdfPageCount {
            return pages > 0 ? "PDF · \(pages)p" : "PDF"
        }
        if board.isMarkdown {
            if let wc = board.markdownWordCount, wc > 0 {
                return "MD · \(wc)w"
            }
            return "Markdown"
        }
        return "Tissue"
    }

    private static func compactRelativeDate(_ date: Date) -> String {
        let diff = Date().timeIntervalSince(date)
        if diff < 60 { return "Just now" }
        if diff < 3600 { return "\(Int(diff / 60))m ago" }
        if diff < 86400 { return "\(Int(diff / 3600))h ago" }
        let df = DateFormatter()
        df.dateStyle = .medium
        df.timeStyle = .none
        return df.string(from: date)
    }
}

// MARK: - Resizable Split Divider & Centered Collapse Toggle

struct TabbedSidebarDividerToggleButton: View {
    let isDark: Bool
    let isExpanded: Bool
    let action: () -> Void
    @State private var isHovering: Bool = false

    private var fillColor: Color {
        if isDark {
            return isHovering
                ? Color(red: 0.21, green: 0.215, blue: 0.24)
                : Color(red: 0.145, green: 0.15, blue: 0.17)
        } else {
            return isHovering
                ? Color.white
                : Color(red: 0.975, green: 0.977, blue: 0.984)
        }
    }

    private var borderColor: Color {
        if isDark {
            return Color.white.opacity(isHovering ? 0.24 : 0.13)
        } else {
            return Color.black.opacity(isHovering ? 0.18 : 0.1)
        }
    }

    var body: some View {
        Button(action: action) {
            Image(systemName: isExpanded ? "chevron.left" : "chevron.right")
                .font(.system(size: 10, weight: .semibold))
                .foregroundColor(isHovering ? .primary : .secondary)
                .frame(width: 18, height: 42)
                .background(
                    Capsule()
                        .fill(fillColor)
                )
                .overlay(
                    Capsule()
                        .strokeBorder(borderColor, lineWidth: 0.75)
                )
                .shadow(color: .black.opacity(isDark ? 0.34 : (isHovering ? 0.14 : 0.08)), radius: isHovering ? 5 : 3, y: 1)
                .scaleEffect(isHovering ? 1.04 : 1.0)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .animation(.easeOut(duration: 0.12), value: isHovering)
        .onHover { isHovering = $0 }
        .help(isExpanded ? "Hide Library Sidebar (⌥⌘S)" : "Show Library Sidebar (⌥⌘S)")
        .accessibilityLabel(isExpanded ? "Hide Library Sidebar" : "Show Library Sidebar")
        .pointingHand()
    }
}

struct TabbedSidebarResizeDivider: View {
    static let spanWidth: CGFloat = 20
    static let halfSpan: CGFloat = 10

    @Binding var width: Double
    let isDark: Bool
    let onToggleSidebar: () -> Void

    @State private var dragStartWidth: Double? = nil
    @State private var isHoveringTop: Bool = false
    @State private var isHoveringBottom: Bool = false
    @State private var cursorPushed: Bool = false

    private var isResizeActive: Bool {
        isHoveringTop || isHoveringBottom || dragStartWidth != nil
    }

    private func syncResizeCursor() {
        #if os(macOS)
        let wantResize = isHoveringTop || isHoveringBottom
        if wantResize && !cursorPushed {
            NSCursor.resizeLeftRight.push()
            cursorPushed = true
        } else if !wantResize && cursorPushed {
            NSCursor.pop()
            cursorPushed = false
        }
        #endif
    }

    private func resizeSegment(isTop: Bool) -> some View {
        Color.clear
            .frame(width: 8)
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
            .onHover { hovering in
                if isTop {
                    isHoveringTop = hovering
                } else {
                    isHoveringBottom = hovering
                }
                syncResizeCursor()
            }
            .gesture(
                DragGesture(minimumDistance: 1, coordinateSpace: .global)
                    .onChanged { value in
                        if dragStartWidth == nil {
                            dragStartWidth = Double(TabbedSidebarSpec.clampedWidth(width))
                        }
                        let proposed = (dragStartWidth ?? TabbedSidebarSpec.defaultWidth) + Double(value.translation.width)
                        width = Double(TabbedSidebarSpec.clampedWidth(proposed))
                    }
                    .onEnded { _ in
                        dragStartWidth = nil
                    }
            )
            .onTapGesture(count: 2) {
                withAnimation(.easeOut(duration: 0.16)) {
                    width = TabbedSidebarSpec.defaultWidth
                }
            }
            .help("Drag to resize sidebar · Double-click to reset")
    }

    var body: some View {
        ZStack {
            if isResizeActive {
                Rectangle()
                    .fill(Color.accentColor.opacity(0.65))
                    .frame(width: 2)
                    .allowsHitTesting(false)
            }

            VStack(spacing: 0) {
                resizeSegment(isTop: true)
                TabbedSidebarDividerToggleButton(
                    isDark: isDark,
                    isExpanded: true,
                    action: onToggleSidebar
                )
                .padding(.vertical, 4)
                resizeSegment(isTop: false)
            }
        }
        .frame(width: Self.spanWidth)
        .frame(maxHeight: .infinity)
        .onDisappear {
            #if os(macOS)
            if cursorPushed {
                NSCursor.pop()
                cursorPushed = false
            }
            #endif
        }
    }
}

// MARK: - Mid-Edge Toggle Tab When Sidebar Is Hidden

struct TabbedCollapsedSidebarTogglePill: View {
    let isDark: Bool
    let onShowSidebar: () -> Void
    @State private var isHovering: Bool = false

    private var tabShape: UnevenRoundedRectangle {
        UnevenRoundedRectangle(
            topLeadingRadius: 0,
            bottomLeadingRadius: 0,
            bottomTrailingRadius: 10,
            topTrailingRadius: 10
        )
    }

    private var fillColor: Color {
        if isDark {
            return isHovering
                ? Color(red: 0.21, green: 0.215, blue: 0.24)
                : Color(red: 0.145, green: 0.15, blue: 0.17).opacity(0.94)
        } else {
            return isHovering
                ? Color.white
                : Color(red: 0.975, green: 0.977, blue: 0.984).opacity(0.95)
        }
    }

    private var borderColor: Color {
        if isDark {
            return Color.white.opacity(isHovering ? 0.24 : 0.13)
        } else {
            return Color.black.opacity(isHovering ? 0.18 : 0.1)
        }
    }

    var body: some View {
        Button(action: onShowSidebar) {
            Image(systemName: "chevron.right")
                .font(.system(size: 10, weight: .semibold))
                .foregroundColor(isHovering ? .primary : .secondary)
                .frame(width: isHovering ? 20 : 18, height: 46)
                .background(tabShape.fill(fillColor))
                .overlay(
                    tabShape
                        .strokeBorder(borderColor, lineWidth: 0.75)
                        .padding(.leading, -1)
                        .clipped()
                )
                .shadow(color: .black.opacity(isDark ? 0.34 : (isHovering ? 0.14 : 0.08)), radius: isHovering ? 5 : 3, x: 1, y: 1)
                .contentShape(tabShape)
        }
        .buttonStyle(.plain)
        .animation(.easeOut(duration: 0.12), value: isHovering)
        .onHover { isHovering = $0 }
        .help("Show Library Sidebar (⌥⌘S)")
        .accessibilityLabel("Show Library Sidebar")
        .pointingHand()
    }
}

// MARK: - Right-Pane Empty & Trash Detail States

struct TabbedEmptyDetailView: View {
    let isDark: Bool
    let hasBoards: Bool
    let onCreateTissue: () -> Void
    let onCreateMarkdown: () -> Void
    let onOpenFile: () -> Void

    var body: some View {
        ZStack {
            (isDark ? Color(red: 0.06, green: 0.062, blue: 0.072) : Color(red: 0.985, green: 0.986, blue: 0.992))
                .ignoresSafeArea()
            VStack(spacing: 14) {
                Image("logo")
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(width: 48, height: 48)
                    .opacity(0.85)
                Text(hasBoards ? "Select an item to preview or edit" : "Your Tissue Box is empty")
                    .font(.system(size: 17, weight: .semibold, design: .rounded))
                    .foregroundColor(.primary)
                Text(
                    hasBoards
                        ? "Click any entry in the sidebar to edit it here, or double-click to open a dedicated window."
                        : "Create a new sketch tissue, write a Markdown note, or open a .wb, .pdf, or .md file."
                )
                .font(.system(size: 13))
                .foregroundColor(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 340)

                HStack(spacing: 10) {
                    Button(action: onCreateTissue) {
                        Label("New Tissue", systemImage: "scribble.variable")
                            .font(.system(size: 13, weight: .semibold))
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                    }
                    .liquidGlassProminentButton()
                    .pointingHand()

                    Button(action: onCreateMarkdown) {
                        Label("New Markdown", systemImage: "doc.text")
                            .font(.system(size: 13, weight: .medium))
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                    }
                    .liquidGlassButton()
                    .pointingHand()

                    Button(action: onOpenFile) {
                        Label("Open…", systemImage: "folder")
                            .font(.system(size: 13, weight: .medium))
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                    }
                    .liquidGlassButton()
                    .pointingHand()
                }
                .padding(.top, 4)
            }
            .padding(32)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct TabbedTrashDetailView: View {
    let entry: TrashEntry
    let isDark: Bool
    let onRestore: () -> Void
    let onDeletePermanently: () -> Void

    @State private var confirmDelete = false

    private var daysRemaining: Int {
        let elapsed = Int(Date().timeIntervalSince(entry.deletedAt) / 86_400)
        return max(0, 30 - elapsed)
    }

    var body: some View {
        ZStack {
            (isDark ? Color(red: 0.06, green: 0.062, blue: 0.072) : Color(red: 0.985, green: 0.986, blue: 0.992))
                .ignoresSafeArea()
            VStack(spacing: 14) {
                Image(systemName: "trash.circle.fill")
                    .font(.system(size: 46))
                    .foregroundColor(.secondary.opacity(0.65))
                Text(entry.name)
                    .font(.system(size: 18, weight: .semibold, design: .rounded))
                    .foregroundColor(.primary)
                    .lineLimit(2)
                    .multilineTextAlignment(.center)
                Text("Moved to Recently Deleted · Auto-deleted in \(daysRemaining) \(daysRemaining == 1 ? "day" : "days")")
                    .font(.system(size: 12.5))
                    .foregroundColor(.secondary)
                Text("Restore this item to view or edit it.")
                    .font(.system(size: 12.5))
                    .foregroundColor(.secondary.opacity(0.85))

                HStack(spacing: 10) {
                    Button(action: onRestore) {
                        Label("Restore", systemImage: "arrow.uturn.backward")
                            .font(.system(size: 13, weight: .semibold))
                            .padding(.horizontal, 16)
                            .padding(.vertical, 8)
                    }
                    .liquidGlassProminentButton()
                    .pointingHand()

                    Button(role: .destructive) {
                        confirmDelete = true
                    } label: {
                        Label("Delete Permanently", systemImage: "trash.slash")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundColor(.red)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                    }
                    .liquidGlassButton()
                    .pointingHand()
                }
                .padding(.top, 4)
            }
            .padding(32)
            .frame(maxWidth: 420)
            .liquidGlassSurface(cornerRadius: 18)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .alert("Delete Permanently?", isPresented: $confirmDelete) {
            Button("Cancel", role: .cancel) {}
            Button("Delete", role: .destructive, action: onDeletePermanently)
        } message: {
            Text("\"\(entry.name)\" will be permanently deleted and cannot be undone.")
        }
    }
}
