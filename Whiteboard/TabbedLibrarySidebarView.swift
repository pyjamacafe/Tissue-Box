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

        // Strictly include only recently opened boards that were added to Tissue Box
        for url in recentFileURLs {
            let id = url.deletingPathExtension().lastPathComponent
            guard !seen.contains(id), let board = byId[id] else { continue }
            seen.insert(id)
            result.append(board)
            if result.count >= limit { return result }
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
    #endif

    @AppStorage("boardSort") private var sortRaw: String = WelcomeView.SortMode.modified.rawValue
    @AppStorage("boardSortAscending") private var sortAscending: Bool = false
    @AppStorage("tabbedCollapsedGroupsJSON") private var collapsedGroupsJSON: String = "[\"__trash__\"]"

    @State private var cachedCollapsedKeys: Set<String> = TabbedSidebarSpec.decodeCollapsedKeys(
        from: UserDefaults.standard.string(forKey: "tabbedCollapsedGroupsJSON") ?? "[\"__trash__\"]"
    )
    @State private var searchText: String = ""
    @State private var dropTargetedGroupKey: String? = nil
    @State private var activeSwipeRowKey: String? = nil
    @State private var swipeResetToken: Int = 0
    @State private var moveFolderPopoverRowKey: String? = nil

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

    @FocusState private var searchFieldFocused: Bool

    private enum SidebarExportKind { case png, jpeg, pdf, scenesPDF, html, markdown, wb }

    private var isDark: Bool { model.appSettings.isDarkMode }
    private var sortMode: WelcomeView.SortMode {
        WelcomeView.SortMode(rawValue: sortRaw) ?? .modified
    }
    private var isSearching: Bool {
        !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func isGroupCollapsed(_ key: String) -> Bool {
        if isSearching { return false }
        if key == TabbedSidebarSpec.trashGroupKey, model.selectedTabbedTrashId != nil {
            return false
        }
        return cachedCollapsedKeys.contains(key)
    }

    private func toggleGroup(_ key: String) {
        var next = cachedCollapsedKeys
        if next.contains(key) {
            next.remove(key)
        } else {
            next.insert(key)
        }
        let encoded = TabbedSidebarSpec.encodeCollapsedKeys(next)
        withAnimation(.easeInOut(duration: 0.16)) {
            cachedCollapsedKeys = next
            collapsedGroupsJSON = encoded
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

    private func resetAllSwipes() {
        activeSwipeRowKey = nil
        moveFolderPopoverRowKey = nil
        swipeResetToken &+= 1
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
        let recents: [BoardMeta] = isSearching ? [] : recentBoards
        let trashEntries: [TrashEntry] = filteredTrash
        let folderIdByBoardId: [String: String] = {
            var map: [String: String] = [:]
            for folder in model.folders {
                for bid in folder.boardIds where map[bid] == nil {
                    map[bid] = folder.id
                }
            }
            return map
        }()

        VStack(alignment: .leading, spacing: 0) {
            headerBar
            controlsBar
            searchBar

            Divider().opacity(isDark ? 0.28 : 0.45)

            ScrollView(.vertical, showsIndicators: false) {
                sidebarScrollGroupsContent(
                    folders: sections.folders,
                    unfiled: sections.unfiled,
                    recents: recents,
                    trashEntries: trashEntries,
                    folderIdByBoardId: folderIdByBoardId
                )
                .padding(.horizontal, 8)
                .padding(.vertical, 8)
            }
            .scrollIndicators(.hidden)
            .liquidGlassSoftScrollEdges(.vertical)

            Divider().opacity(isDark ? 0.28 : 0.45)

            footerBar
        }
        .liquidGlassSidebarSurface(isDark: isDark)
        .overlay(alignment: .trailing) {
            Rectangle()
                .fill(isDark ? Color.white.opacity(0.09) : Color.black.opacity(0.08))
                .frame(width: 1)
                .allowsHitTesting(false)
        }
        .foregroundColor(isDark ? .white : .primary)
        .onChange(of: searchFieldFocused) { _, focused in
            model.isSidebarTextInputFocused = focused
        }
        .modifier(TabbedSidebarObserversModifier(
            model: model,
            collapsedGroupsJSON: collapsedGroupsJSON,
            cachedCollapsedKeys: $cachedCollapsedKeys,
            searchText: searchText,
            sortRaw: sortRaw,
            sortAscending: sortAscending,
            onDropProviders: { providers in
                handleExternalFileDrop(providers, folderId: nil)
            },
            onResetSwipes: resetAllSwipes
        ))
        .modifier(TabbedSidebarAlertsAndExportModifier(
            model: model,
            showNewFolderAlert: $showNewFolderAlert,
            newFolderName: $newFolderName,
            renameFolderTarget: $renameFolderTarget,
            renameFolderText: $renameFolderText,
            renameBoardTarget: $renameBoardTarget,
            renameBoardText: $renameBoardText,
            showEmptyTrashAlert: $showEmptyTrashAlert,
            permanentDeleteTarget: $permanentDeleteTarget,
            showingExporter: $showingExporter,
            exportDocument: exportDocument,
            exportType: exportType,
            exportName: exportName
        ))
    }

    @ViewBuilder
    private func sidebarScrollGroupsContent(
        folders: [TabbedSidebarSpec.FolderSection],
        unfiled: TabbedSidebarSpec.FolderSection,
        recents: [BoardMeta],
        trashEntries: [TrashEntry],
        folderIdByBoardId: [String: String]
    ) -> some View {
        LazyVStack(alignment: .leading, spacing: 6) {
            // 1. Recents (hidden during active search to prevent duplicate hits)
            if !isSearching && !recents.isEmpty {
                collapsibleGroup(
                    key: TabbedSidebarSpec.recentsGroupKey,
                    icon: "clock",
                    iconColor: .accentColor,
                    title: "Recents",
                    count: recents.count,
                    folderId: nil,
                    acceptsDrop: false,
                    boards: recents,
                    folderIdByBoardId: folderIdByBoardId
                )
            }

            // 2. User Folders
            ForEach(folders) { folderSection in
                collapsibleGroup(
                    key: folderSection.id,
                    icon: "folder.fill",
                    iconColor: isDark ? Color(red: 0.45, green: 0.78, blue: 1.0) : Color(red: 0.18, green: 0.56, blue: 0.96),
                    title: folderSection.name,
                    count: folderSection.boards.count,
                    folderId: folderSection.folderId,
                    acceptsDrop: true,
                    boards: folderSection.boards,
                    folderIdByBoardId: folderIdByBoardId
                )
            }

            // 3. Unfiled
            if !unfiled.boards.isEmpty || !model.folders.isEmpty {
                collapsibleGroup(
                    key: TabbedSidebarSpec.unfiledGroupKey,
                    icon: "tray",
                    iconColor: .secondary,
                    title: "Unfiled",
                    count: unfiled.boards.count,
                    folderId: nil,
                    acceptsDrop: true,
                    boards: unfiled.boards,
                    folderIdByBoardId: folderIdByBoardId
                )
            }

            // Empty search state
            if isSearching
                && folders.allSatisfy({ $0.boards.isEmpty })
                && unfiled.boards.isEmpty
                && trashEntries.isEmpty {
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
            if !trashEntries.isEmpty || (!isSearching && !model.trashedBoards.isEmpty) {
                trashCollapsibleGroup(entries: trashEntries)
            }
        }
    }

    // MARK: - Header / Controls / Search

    private var headerBar: some View {
        HStack(alignment: .lastTextBaseline, spacing: 7) {
            Image("logo")
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(width: 22, height: 22)
                .offset(y: 2.5)
            Text("CafeScribble")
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
        boards: [BoardMeta],
        folderIdByBoardId: [String: String]
    ) -> some View {
        let collapsed = isGroupCollapsed(key)
        let isDropTarget = dropTargetedGroupKey == key

        VStack(alignment: .leading, spacing: 2) {
            SidebarHoverTracker { isHovered in
                collapsibleGroupHeader(
                    key: key,
                    icon: icon,
                    iconColor: iconColor,
                    title: title,
                    count: count,
                    folderId: folderId,
                    collapsed: collapsed,
                    isHovered: isHovered,
                    isDropTarget: isDropTarget
                )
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
                        boardEntryRow(
                            board: board,
                            groupKey: key,
                            currentFolderId: folderIdByBoardId[board.id]
                        )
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
    private func collapsibleGroupHeader(
        key: String,
        icon: String,
        iconColor: Color,
        title: String,
        count: Int,
        folderId: String?,
        collapsed: Bool,
        isHovered: Bool,
        isDropTarget: Bool
    ) -> some View {
        let bgFill: Color = isDropTarget
            ? Color.accentColor.opacity(0.18)
            : (isHovered ? groupTintColor : Color.clear)
        let borderStroke: Color = isDropTarget ? Color.accentColor : Color.clear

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
                .fill(bgFill)
                .overlay(
                    RoundedRectangle(cornerRadius: 6)
                        .stroke(borderStroke, lineWidth: 1.5)
                )
        )
    }

    @ViewBuilder
    private func swipeActionTray(
        actions: [TabbedSwipeAction],
        side: TabbedSwipeSide,
        board: BoardMeta,
        rowKey: String,
        revealedWidth: CGFloat,
        isFullSwipeArmed: Bool,
        closeAndRun: @escaping (@escaping () -> Void) -> Void
    ) -> some View {
        let revealProgress = min(1, max(0, (revealedWidth - 8) / 28))
        let hasMultiple = actions.count > 1
        HStack(spacing: 0) {
            ForEach(Array(actions.enumerated()), id: \.element.id) { index, action in
                let isPrimary = side == .leading ? (index == 0) : (index == actions.count - 1)
                let isCollapsed = hasMultiple && isFullSwipeArmed && !isPrimary
                TabbedSwipeActionTileLabel(
                    title: action.label(isPinned: board.isPinned),
                    systemImage: action.systemImage(isPinned: board.isPinned),
                    tint: action.tintColor,
                    revealProgress: revealProgress,
                    isFullSwipeArmed: isFullSwipeArmed && isPrimary,
                    isCollapsed: isCollapsed,
                    onTap: {
                        closeAndRun {
                            performBoardSwipeAction(action, on: board, rowKey: rowKey)
                        }
                    }
                )
            }
        }
    }

    @ViewBuilder
    private func moveToFolderPopover(for board: BoardMeta, currentFolderId: String?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Move \"\(board.name)\"")
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(.secondary)
                .lineLimit(1)
                .padding(.horizontal, 8)
                .padding(.top, 4)

            Divider()

            ForEach(model.folders) { folder in
                Button {
                    moveFolderPopoverRowKey = nil
                    model.moveBoard(boardId: board.id, toFolder: folder.id)
                } label: {
                    HStack {
                        Image(systemName: "folder")
                            .font(.system(size: 11.5))
                            .foregroundColor(.accentColor)
                        Text(folder.name)
                            .lineLimit(1)
                        Spacer(minLength: 12)
                        if currentFolderId == folder.id {
                            Image(systemName: "checkmark")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundColor(.accentColor)
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }

            if currentFolderId != nil {
                if !model.folders.isEmpty { Divider() }
                Button {
                    moveFolderPopoverRowKey = nil
                    model.moveBoard(boardId: board.id, toFolder: nil)
                } label: {
                    Label("Remove from Folder", systemImage: "tray")
                        .padding(.horizontal, 8)
                        .padding(.vertical, 5)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }

            if model.folders.isEmpty {
                Button {
                    moveFolderPopoverRowKey = nil
                    newFolderName = ""
                    showNewFolderAlert = true
                } label: {
                    Label("New Folder…", systemImage: "folder.badge.plus")
                        .padding(.horizontal, 8)
                        .padding(.vertical, 5)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(6)
        .frame(minWidth: 190, maxWidth: 250)
    }

    private func performBoardSwipeAction(_ action: TabbedSwipeAction, on board: BoardMeta, rowKey: String) {
        switch action {
        case .none:
            break
        case .moveToFolder:
            moveFolderPopoverRowKey = rowKey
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

    private func boardEntryRow(board: BoardMeta, groupKey: String, currentFolderId: String?) -> some View {
        let rowKey = "\(groupKey)::\(board.id)"
        let isSelected = model.selectedTabbedTrashId == nil
            && !model.showWelcome
            && model.currentBoardId == board.id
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
            leadingActionCount: leadingActions.count,
            trailingActionCount: trailingActions.count,
            cornerRadius: 7,
            activeRowKey: $activeSwipeRowKey,
            resetToken: swipeResetToken,
            onCommitFullSwipeLeading: {
                if let action = TabbedSwipeSpec.primaryAction(
                    for: .leading,
                    leadingActions: leadingActions,
                    trailingActions: trailingActions
                ) {
                    performBoardSwipeAction(action, on: board, rowKey: rowKey)
                }
            },
            onCommitFullSwipeTrailing: {
                if let action = TabbedSwipeSpec.primaryAction(
                    for: .trailing,
                    leadingActions: leadingActions,
                    trailingActions: trailingActions
                ) {
                    performBoardSwipeAction(action, on: board, rowKey: rowKey)
                }
            },
            leadingTray: { revealedWidth, isFullSwipeArmed, closeAndRun in
                swipeActionTray(
                    actions: leadingActions,
                    side: .leading,
                    board: board,
                    rowKey: rowKey,
                    revealedWidth: revealedWidth,
                    isFullSwipeArmed: isFullSwipeArmed,
                    closeAndRun: closeAndRun
                )
            },
            trailingTray: { revealedWidth, isFullSwipeArmed, closeAndRun in
                swipeActionTray(
                    actions: trailingActions,
                    side: .trailing,
                    board: board,
                    rowKey: rowKey,
                    revealedWidth: revealedWidth,
                    isFullSwipeArmed: isFullSwipeArmed,
                    closeAndRun: closeAndRun
                )
            }
        ) {
            SidebarHoverTracker { isHovered in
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

                    if isHovered && activeSwipeRowKey != rowKey {
                        Button {
                            resetAllSwipes()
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
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                        .fill(
                            isSelected
                                ? Color.accentColor
                                : (isHovered ? Color.primary.opacity(isDark ? 0.09 : 0.055) : Color.clear)
                        )
                )
                .contentShape(Rectangle())
                .onTapGesture(count: 2) {
                    resetAllSwipes()
                    onOpenInDedicatedWindow(board)
                }
                .simultaneousGesture(
                    TapGesture(count: 1).onEnded {
                        resetAllSwipes()
                        onSelectBoard(board)
                    }
                )
                .draggable(board.id)
                .help("\(board.name) — Click to open · Double-click for dedicated window")
            }
        }
        .id(rowKey)
        .popover(
            isPresented: Binding(
                get: { moveFolderPopoverRowKey == rowKey },
                set: { if !$0 && moveFolderPopoverRowKey == rowKey { moveFolderPopoverRowKey = nil } }
            ),
            arrowEdge: .trailing
        ) {
            moveToFolderPopover(for: board, currentFolderId: currentFolderId)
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

        return VStack(alignment: .leading, spacing: 2) {
            SidebarHoverTracker { isHovered in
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
                    TabbedSwipeRow(
                        rowKey: rowKey,
                        leadingActionCount: 1,
                        trailingActionCount: 1,
                        cornerRadius: 6.5,
                        activeRowKey: $activeSwipeRowKey,
                        resetToken: swipeResetToken,
                        onCommitFullSwipeLeading: {
                            if model.restoreBoard(id: entry.id) {
                                model.selectedTabbedTrashId = nil
                                if let restored = model.boards.first {
                                    onSelectBoard(restored)
                                }
                            }
                        },
                        onCommitFullSwipeTrailing: {
                            permanentDeleteTarget = entry
                        },
                        leadingTray: { revealedWidth, isFullSwipeArmed, closeAndRun in
                            let progress = min(1, max(0, (revealedWidth - 8) / 28))
                            TabbedSwipeActionTileLabel(
                                title: "Restore",
                                systemImage: "arrow.uturn.backward",
                                tint: Color(red: 0.14, green: 0.54, blue: 0.24),
                                revealProgress: progress,
                                isFullSwipeArmed: isFullSwipeArmed,
                                onTap: {
                                    closeAndRun {
                                        if model.restoreBoard(id: entry.id) {
                                            model.selectedTabbedTrashId = nil
                                            if let restored = model.boards.first {
                                                onSelectBoard(restored)
                                            }
                                        }
                                    }
                                }
                            )
                        },
                        trailingTray: { revealedWidth, isFullSwipeArmed, closeAndRun in
                            let progress = min(1, max(0, (revealedWidth - 8) / 28))
                            TabbedSwipeActionTileLabel(
                                title: "Delete",
                                systemImage: "trash",
                                tint: TabbedSwipeAction.trash.tintColor,
                                revealProgress: progress,
                                isFullSwipeArmed: isFullSwipeArmed,
                                onTap: {
                                    closeAndRun {
                                        permanentDeleteTarget = entry
                                    }
                                }
                            )
                        }
                    ) {
                        SidebarHoverTracker { rowHovered in
                            Button {
                                resetAllSwipes()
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
                                    RoundedRectangle(cornerRadius: 6.5, style: .continuous)
                                        .fill(
                                            isSelected
                                                ? Color.accentColor
                                                : (rowHovered ? Color.primary.opacity(isDark ? 0.08 : 0.05) : Color.clear)
                                        )
                                )
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .id(rowKey)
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
                SidebarHoverTracker { isHoveringUpdate in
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
                    .pointingHand()
                }
                .padding(.horizontal, 8)
                .padding(.top, 6)
            }
            #endif

            HStack(spacing: 4) {
                footerIconButton(icon: "folder.badge.plus", tooltip: "New Folder") {
                    newFolderName = ""
                    showNewFolderAlert = true
                }
                footerIconButton(
                    icon: model.appSettings.themeMode.systemImage,
                    tooltip: model.appSettings.themeMode.toggleTooltip
                ) {
                    model.cycleThemeMode()
                }
                Spacer()
                footerIconButton(icon: "questionmark.circle", tooltip: "Help") {
                    model.showHelp = true
                }
                footerIconButton(icon: "info.circle", tooltip: "About CafeScribble") {
                    model.showAbout = true
                }
                footerIconButton(icon: "gearshape", tooltip: "Settings (⌘,)") {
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
        action: @escaping () -> Void
    ) -> some View {
        SidebarHoverTracker { isHovered in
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
            .help(tooltip)
            .accessibilityLabel(tooltip)
            .pointingHand()
        }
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

    private static let mediumDateFormatter: DateFormatter = {
        let df = DateFormatter()
        df.dateStyle = .medium
        df.timeStyle = .none
        return df
    }()

    private static func compactRelativeDate(_ date: Date) -> String {
        let diff = Date().timeIntervalSince(date)
        if diff < 60 { return "Just now" }
        if diff < 3600 { return "\(Int(diff / 60))m ago" }
        if diff < 86400 { return "\(Int(diff / 3600))h ago" }
        return mediumDateFormatter.string(from: date)
    }
}

// MARK: - Isolated Per-Row / Per-Button Hover Tracker

/// Keeps hover state local to an individual row, header, or button so hovering
/// never invalidates `TabbedLibrarySidebarView.body` or re-sorts library sections.
private struct SidebarHoverTracker<Content: View>: View {
    @State private var isHovered: Bool = false
    @ViewBuilder let content: (Bool) -> Content

    var body: some View {
        content(isHovered)
            .onHover { hovering in
                if isHovered != hovering {
                    isHovered = hovering
                }
            }
    }
}

// MARK: - Isolated Resizable Tabbed Split Container

/// Isolates `@AppStorage("tabbedSidebarWidth")` and per-pixel resize drag width (`@State`)
/// from `ContentView.body`, committing to `UserDefaults` once on drag end or double-click reset.
struct TabbedSplitLayoutContainer<Sidebar: View, Detail: View>: View {
    let isCompactOverlay: Bool
    let isSidebarVisible: Bool
    let isDark: Bool
    let onSetSidebarVisible: (Bool) -> Void
    let sidebar: Sidebar?
    let detail: Detail

    @AppStorage("tabbedSidebarWidth") private var persistedSidebarWidth: Double = TabbedSidebarSpec.defaultWidth
    @State private var liveDragWidth: Double? = nil

    private var effectiveWidth: CGFloat {
        TabbedSidebarSpec.clampedWidth(liveDragWidth ?? persistedSidebarWidth)
    }

    var body: some View {
        let sidebarW = effectiveWidth

        Group {
            if isCompactOverlay {
                let overlayWidth = min(sidebarW, 300)
                ZStack(alignment: .leading) {
                    detail
                    if isSidebarVisible, let sidebar {
                        Color.black.opacity(0.28)
                            .ignoresSafeArea()
                            .onTapGesture {
                                withAnimation(.easeInOut(duration: 0.2)) {
                                    onSetSidebarVisible(false)
                                }
                            }
                            .transition(.opacity)
                            .zIndex(50)

                        sidebar
                            .frame(width: overlayWidth)
                            .frame(maxHeight: .infinity)
                            .shadow(color: .black.opacity(0.22), radius: 18, x: 4, y: 0)
                            .transition(.move(edge: .leading))
                            .zIndex(51)

                        TabbedSidebarDividerToggleButton(
                            isDark: isDark,
                            isExpanded: true
                        ) {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                onSetSidebarVisible(false)
                            }
                        }
                        .padding(.leading, overlayWidth - 9)
                        .transition(.opacity)
                        .zIndex(52)
                    } else {
                        TabbedCollapsedSidebarTogglePill(isDark: isDark) {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                onSetSidebarVisible(true)
                            }
                        }
                        .transition(.opacity)
                        .zIndex(45)
                    }
                }
            } else {
                ZStack(alignment: .leading) {
                    HStack(spacing: 0) {
                        if isSidebarVisible, let sidebar {
                            sidebar
                                .frame(width: sidebarW)
                                .frame(maxHeight: .infinity)
                                .transition(.move(edge: .leading))
                        }
                        detail
                    }

                    if isSidebarVisible {
                        TabbedSidebarResizeDivider(
                            currentWidth: liveDragWidth ?? persistedSidebarWidth,
                            isDark: isDark,
                            onWidthChange: { liveWidth in
                                liveDragWidth = liveWidth
                            },
                            onWidthCommit: { finalWidth in
                                persistedSidebarWidth = finalWidth
                                liveDragWidth = nil
                            },
                            onToggleSidebar: {
                                withAnimation(.easeInOut(duration: 0.2)) {
                                    onSetSidebarVisible(false)
                                }
                            }
                        )
                        .padding(.leading, sidebarW - TabbedSidebarResizeDivider.halfSpan)
                        .zIndex(45)
                    } else {
                        TabbedCollapsedSidebarTogglePill(isDark: isDark) {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                onSetSidebarVisible(true)
                            }
                        }
                        .zIndex(45)
                    }
                }
            }
        }
        .onDisappear {
            if let live = liveDragWidth {
                persistedSidebarWidth = live
                liveDragWidth = nil
            }
        }
    }
}

// MARK: - Resizable Split Divider & Centered Collapse Toggle

struct TabbedSidebarDividerToggleButton: View {
    let isDark: Bool
    let isExpanded: Bool
    let action: () -> Void
    @State private var isHovering: Bool = false

    var body: some View {
        Button(action: action) {
            Image(systemName: isExpanded ? "chevron.left" : "chevron.right")
                .font(.system(size: 10, weight: .semibold))
                .foregroundColor(isHovering ? .primary : .secondary)
                .frame(width: 18, height: 42)
                .liquidGlassInteractiveCapsule()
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

    let currentWidth: Double
    let isDark: Bool
    let onWidthChange: (Double) -> Void
    let onWidthCommit: (Double) -> Void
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
                            dragStartWidth = Double(TabbedSidebarSpec.clampedWidth(currentWidth))
                        }
                        let proposed = (dragStartWidth ?? TabbedSidebarSpec.defaultWidth) + Double(value.translation.width)
                        onWidthChange(Double(TabbedSidebarSpec.clampedWidth(proposed)))
                    }
                    .onEnded { value in
                        let start = dragStartWidth ?? Double(TabbedSidebarSpec.clampedWidth(currentWidth))
                        let finalWidth = Double(TabbedSidebarSpec.clampedWidth(start + Double(value.translation.width)))
                        dragStartWidth = nil
                        onWidthCommit(finalWidth)
                    }
            )
            .onTapGesture(count: 2) {
                withAnimation(.easeOut(duration: 0.16)) {
                    onWidthCommit(TabbedSidebarSpec.defaultWidth)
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

    var body: some View {
        Button(action: onShowSidebar) {
            Image(systemName: "chevron.right")
                .font(.system(size: 10, weight: .semibold))
                .foregroundColor(isHovering ? .primary : .secondary)
                .frame(width: isHovering ? 20 : 18, height: 46)
                .liquidGlassShape(tabShape, interactive: true)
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
                Text(hasBoards ? "Select an item to preview or edit" : "Your CafeScribble library is empty")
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

                LiquidGlassContainer(spacing: 10) {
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

                LiquidGlassContainer(spacing: 10) {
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

private struct TabbedSidebarObserversModifier: ViewModifier {
    var model: DrawingModel
    let collapsedGroupsJSON: String
    @Binding var cachedCollapsedKeys: Set<String>
    let searchText: String
    let sortRaw: String
    let sortAscending: Bool
    let onDropProviders: ([NSItemProvider]) -> Bool
    let onResetSwipes: () -> Void

    func body(content: Content) -> some View {
        content
            .onAppear {
                let decoded = TabbedSidebarSpec.decodeCollapsedKeys(from: collapsedGroupsJSON)
                if decoded != cachedCollapsedKeys {
                    cachedCollapsedKeys = decoded
                }
            }
            .onChange(of: collapsedGroupsJSON) { _, newJSON in
                let decoded = TabbedSidebarSpec.decodeCollapsedKeys(from: newJSON)
                if decoded != cachedCollapsedKeys {
                    cachedCollapsedKeys = decoded
                }
            }
            .onDrop(
                of: ExternalFileDrop.documentDropUTTypes,
                isTargeted: Binding(
                    get: { model.isExternalFileDragTargeted },
                    set: { model.isExternalFileDragTargeted = $0 }
                )
            ) { providers in
                onDropProviders(providers)
            }
            .onChange(of: model.currentBoardId) { _, _ in onResetSwipes() }
            .onChange(of: model.selectedTabbedTrashId) { _, _ in onResetSwipes() }
            .onChange(of: model.showWelcome) { _, _ in onResetSwipes() }
            .onChange(of: searchText) { _, _ in onResetSwipes() }
            .onChange(of: sortRaw) { _, _ in onResetSwipes() }
            .onChange(of: sortAscending) { _, _ in onResetSwipes() }
            .onDisappear {
                model.isSidebarTextInputFocused = false
                onResetSwipes()
            }
    }
}

private struct TabbedSidebarAlertsAndExportModifier: ViewModifier {
    var model: DrawingModel
    @Binding var showNewFolderAlert: Bool
    @Binding var newFolderName: String
    @Binding var renameFolderTarget: BoardFolder?
    @Binding var renameFolderText: String
    @Binding var renameBoardTarget: BoardMeta?
    @Binding var renameBoardText: String
    @Binding var showEmptyTrashAlert: Bool
    @Binding var permanentDeleteTarget: TrashEntry?
    @Binding var showingExporter: Bool
    let exportDocument: ExportDocument
    let exportType: UTType
    let exportName: String

    func body(content: Content) -> some View {
        content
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
}
