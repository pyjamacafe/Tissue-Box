import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Docked macOS Preview–Style PDF Sidebar (Thumbnails + ToC + Notes + Bookmarks + Search)

struct PDFSidebarView: View {
    enum Tab: String, CaseIterable {
        case pages = "Thumbnails"
        case contents = "Table of Contents"
        case annotations = "Annotations"
        case bookmarks = "Bookmarks"
        case search = "Search Results"

        var icon: String {
            switch self {
            case .pages: return "rectangle.grid.1x2"
            case .contents: return "list.bullet.indent"
            case .annotations: return "highlighter"
            case .bookmarks: return "bookmark"
            case .search: return "magnifyingglass"
            }
        }
    }

    var model: DrawingModel
    @State private var selectedTab: Tab = .pages
    @State private var showAnnotatedOnly: Bool = false
    @State private var searchText: String = ""
    @State private var expandedIds: Set<String> = []
    @State private var hoveredRowId: String? = nil

    private var pageCount: Int {
        model.pdfDocument?.pageCount ?? 0
    }

    private var activeOutlineId: String? {
        Self.findActiveOutlineId(in: model.pdfOutlineItems, currentPage: model.currentPDFPageIndex)
    }

    private var bookmarkedPageIndices: Set<Int> {
        Set((model.pdfDocument?.bookmarks ?? []).map(\.pageIndex))
    }

    private var annotatedPages: [DrawingModel.PDFPageAnnotationSummary] {
        let _ = model.committedRevision
        let _ = model.pdfRenderRevision
        return model.pdfAnnotatedPages()
    }

    var body: some View {
        let _ = model.pdfRenderRevision
        let _ = model.committedRevision
        let currentAnnotated = annotatedPages
        VStack(spacing: 0) {
            headerBar(annotatedPageCount: currentAnnotated.count)
            Divider().opacity(0.45)
            switch selectedTab {
            case .pages:
                pagesTabBody(annotatedPages: currentAnnotated)
            case .contents:
                contentsTabBody
            case .annotations:
                PDFAnnotationsListView(
                    annotatedPages: currentAnnotated,
                    textMarkups: model.pdfDocument?.textMarkups ?? [],
                    stickyNotes: model.pdfDocument?.stickyNotes ?? [],
                    redactions: model.pdfDocument?.redactions ?? [],
                    currentPageIndex: model.currentPDFPageIndex,
                    onSelectPage: { idx in model.goToPDFPage(idx, recordHistory: true) },
                    onDeleteMarkup: { id in model.deletePDFTextMarkup(id: id) },
                    onDeleteStickyNote: { id in model.deletePDFStickyNote(id: id) },
                    onDeleteRedaction: { id in model.deletePDFRedaction(id: id) }
                )
            case .bookmarks:
                PDFBookmarksListView(
                    bookmarks: model.pdfDocument?.bookmarks ?? [],
                    currentPageIndex: model.currentPDFPageIndex,
                    onSelectPage: { idx in model.goToPDFPage(idx, recordHistory: true) },
                    onAddBookmark: { idx in model.addPDFBookmark(pageIndex: idx) },
                    onRenameBookmark: { id, title in model.renamePDFBookmark(id: id, title: title) },
                    onDeleteBookmark: { id in model.deletePDFBookmark(id: id) }
                )
            case .search:
                PDFSearchResultsListView(
                    query: model.pdfSearchQuery,
                    matches: model.pdfSearchMatches,
                    activeMatchId: model.activePDFSearchMatchId,
                    isSearching: model.isPDFSearching,
                    onSelectMatch: { match in model.jumpToPDFSearchMatch(match) }
                )
            }
        }
        .frame(width: 248)
        .frame(maxHeight: .infinity)
        .background {
            ZStack {
                Rectangle().fill(.ultraThinMaterial)
                #if os(macOS)
                Color(nsColor: .windowBackgroundColor)
                    .opacity(model.appSettings.isDarkMode ? 0.52 : 0.64)
                #else
                Color(uiColor: .secondarySystemBackground)
                    .opacity(model.appSettings.isDarkMode ? 0.62 : 0.72)
                #endif
            }
            .ignoresSafeArea()
        }
        .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
        .defaultPointerOnContainer()
        .onChange(of: model.pdfSearchMatches.count) { _, count in
            if count > 0 && model.showPDFSearchBar {
                selectedTab = .search
            }
        }
        .onChange(of: model.showPDFSearchBar) { _, isOpen in
            if !isOpen && selectedTab == .search {
                selectedTab = .pages
            }
        }
        .onAppear {
            expandTopLevelIfNeeded()
        }
        .onChange(of: model.pdfOutlineItems) { _, newItems in
            if !newItems.isEmpty && expandedIds.isEmpty {
                expandTopLevelIfNeeded()
            }
        }
    }

    // MARK: Header

    private func headerBar(annotatedPageCount: Int) -> some View {
        VStack(spacing: 8) {
            HStack(spacing: 6) {
                // Back / Forward Jump History (click to step, hold for stack menu)
                HStack(spacing: 3) {
                    let backHelp: String = {
                        if let target = model.pdfBackStack.last {
                            return "Back to p. \(target.pageIndex + 1) (⌘[) · Hold for history"
                        }
                        return "Back to Previous Jump (⌘[)"
                    }()
                    let forwardHelp: String = {
                        if let target = model.pdfForwardStack.last {
                            return "Forward to p. \(target.pageIndex + 1) (⌘]) · Hold for history"
                        }
                        return "Forward Jump (⌘])"
                    }()

                    PDFHistoryStackButton(
                        direction: .back,
                        stack: model.pdfBackStack,
                        outlineItems: model.pdfOutlineItems,
                        popoverEdge: .bottom,
                        tooltip: backHelp,
                        onStep: { model.goBackPDFHistory() },
                        onJumpToStackIndex: { idx in model.jumpBackPDFHistory(toStackIndex: idx) }
                    ) {
                        Image(systemName: "chevron.backward")
                            .font(.system(size: 11.5, weight: .semibold))
                            .frame(width: 24, height: 24)
                            .background(Color.primary.opacity(model.canGoBackPDFHistory ? 0.08 : 0.03))
                            .foregroundColor(model.canGoBackPDFHistory ? .primary : .secondary.opacity(0.4))
                            .clipShape(Circle())
                    }

                    PDFHistoryStackButton(
                        direction: .forward,
                        stack: model.pdfForwardStack,
                        outlineItems: model.pdfOutlineItems,
                        popoverEdge: .bottom,
                        tooltip: forwardHelp,
                        onStep: { model.goForwardPDFHistory() },
                        onJumpToStackIndex: { idx in model.jumpForwardPDFHistory(toStackIndex: idx) }
                    ) {
                        Image(systemName: "chevron.forward")
                            .font(.system(size: 11.5, weight: .semibold))
                            .frame(width: 24, height: 24)
                            .background(Color.primary.opacity(model.canGoForwardPDFHistory ? 0.08 : 0.03))
                            .foregroundColor(model.canGoForwardPDFHistory ? .primary : .secondary.opacity(0.4))
                            .clipShape(Circle())
                    }
                }

                Spacer(minLength: 4)

                Text(selectedTab.rawValue)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(.primary)
                    .lineLimit(1)

                Spacer(minLength: 4)

                Button(action: {
                    withAnimation(.spring(response: 0.28, dampingFraction: 0.88)) {
                        model.showPDFSidebar = false
                    }
                }) {
                    Image(systemName: "xmark")
                        .font(.system(size: 10.5, weight: .semibold))
                        .frame(width: 24, height: 24)
                        .background(Color.primary.opacity(0.08))
                        .foregroundColor(.secondary)
                        .clipShape(Circle())
                }
                .buttonStyle(.plain)
                .help("Hide Sidebar (⌘\\)")
                .pointingHand()
            }

            // Compact Preview-style view-mode icon switcher
            HStack(spacing: 2) {
                ForEach(Tab.allCases, id: \.self) { tab in
                    let isSelected = selectedTab == tab
                    let showBadgeDot = (tab == .annotations && annotatedPageCount > 0)
                        || (tab == .search && !model.pdfSearchMatches.isEmpty)
                    let tabHelp: String = {
                        if tab == .annotations && annotatedPageCount > 0 {
                            return "Annotations (\(annotatedPageCount) annotated \(annotatedPageCount == 1 ? "page" : "pages"))"
                        }
                        return tab.rawValue
                    }()
                    Button(action: { selectedTab = tab }) {
                        ZStack(alignment: .topTrailing) {
                            Image(systemName: tab.icon)
                                .font(.system(size: 12, weight: .semibold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 5.5)
                            if showBadgeDot {
                                Circle()
                                    .fill(tab == .annotations ? Color.orange : Color.accentColor)
                                    .frame(width: 5, height: 5)
                                    .padding(.top, 3)
                                    .padding(.trailing, 5)
                            }
                        }
                        .background(isSelected ? Color.accentColor.opacity(0.18) : Color.clear)
                        .foregroundColor(isSelected ? .accentColor : .primary.opacity(0.72))
                        .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .help(tabHelp)
                    .pointingHand()
                }
            }
            .padding(3)
            .background(Color.primary.opacity(0.06))
            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        }
        .padding(.horizontal, 12)
        .padding(.top, 10)
        .padding(.bottom, 9)
    }

    // MARK: Contents (ToC) Tab

    private var contentsTabBody: some View {
        VStack(spacing: 0) {
            if model.pdfOutlineItems.isEmpty {
                VStack(spacing: 12) {
                    Spacer()
                    Image(systemName: "list.bullet.rectangle")
                        .font(.system(size: 28, weight: .light))
                        .foregroundColor(.secondary.opacity(0.6))
                    Text("No Table of Contents")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(.primary)
                    Text("This PDF doesn't include embedded outline bookmarks.")
                        .font(.system(size: 11.5))
                        .foregroundColor(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 20)

                    HStack(spacing: 8) {
                        Button(action: { selectedTab = .pages }) {
                            Text("Browse Pages")
                                .font(.system(size: 12, weight: .semibold))
                                .padding(.horizontal, 12)
                                .padding(.vertical, 6)
                                .background(Color.accentColor.opacity(0.16))
                                .foregroundColor(.accentColor)
                                .clipShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .pointingHand()

                        Button(action: { model.focusPDFPageInput() }) {
                            Text("Go to Page…")
                                .font(.system(size: 12, weight: .medium))
                                .padding(.horizontal, 12)
                                .padding(.vertical, 6)
                                .background(Color.primary.opacity(0.08))
                                .foregroundColor(.primary)
                                .clipShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .pointingHand()
                    }
                    .padding(.top, 4)
                    Spacer()
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                // ToC Search Bar
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundColor(.secondary)
                    TextField("Filter contents…", text: $searchText)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12))
                    if !searchText.isEmpty {
                        Button(action: { searchText = "" }) {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 12))
                                .foregroundColor(.secondary)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 9)
                .padding(.vertical, 6)
                .background(Color.primary.opacity(0.06))
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .padding(.horizontal, 10)
                .padding(.vertical, 8)

                let rows = visibleOutlineRows
                if rows.isEmpty {
                    VStack(spacing: 6) {
                        Spacer()
                        Text("No matching sections")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundColor(.secondary)
                        Spacer()
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 2) {
                            ForEach(rows) { row in
                                outlineRowView(row)
                            }
                        }
                        .padding(.horizontal, 8)
                        .padding(.bottom, 12)
                    }
                }
            }
        }
    }

    private struct FlattenedOutlineRow: Identifiable {
        let id: String
        let item: PDFOutlineItem
        let depth: Int
        let hasChildren: Bool
        let isExpanded: Bool
    }

    private var visibleOutlineRows: [FlattenedOutlineRow] {
        let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        var out: [FlattenedOutlineRow] = []

        if query.isEmpty {
            func appendTree(_ items: [PDFOutlineItem], depth: Int) {
                for item in items {
                    let hasKids = !item.children.isEmpty
                    let isExp = expandedIds.contains(item.id)
                    out.append(FlattenedOutlineRow(
                        id: item.id,
                        item: item,
                        depth: depth,
                        hasChildren: hasKids,
                        isExpanded: isExp
                    ))
                    if hasKids && isExp {
                        appendTree(item.children, depth: depth + 1)
                    }
                }
            }
            appendTree(model.pdfOutlineItems, depth: 0)
        } else {
            func appendFiltered(_ items: [PDFOutlineItem], depth: Int) {
                for item in items {
                    if item.title.lowercased().contains(query) {
                        out.append(FlattenedOutlineRow(
                            id: item.id,
                            item: item,
                            depth: min(depth, 2),
                            hasChildren: false,
                            isExpanded: false
                        ))
                    }
                    appendFiltered(item.children, depth: depth + 1)
                }
            }
            appendFiltered(model.pdfOutlineItems, depth: 0)
        }
        return out
    }

    private func outlineRowView(_ row: FlattenedOutlineRow) -> some View {
        let isActive = row.id == activeOutlineId
        let isHovered = hoveredRowId == row.id
        let indent = CGFloat(min(row.depth, 5)) * 13

        return HStack(spacing: 4) {
            if row.hasChildren {
                Button(action: {
                    withAnimation(.easeOut(duration: 0.15)) {
                        if expandedIds.contains(row.id) {
                            expandedIds.remove(row.id)
                        } else {
                            expandedIds.insert(row.id)
                        }
                    }
                }) {
                    Image(systemName: row.isExpanded ? "chevron.down" : "chevron.right")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundColor(.secondary)
                        .frame(width: 18, height: 22)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .pointingHand()
            } else {
                Spacer().frame(width: 18)
            }

            Button(action: {
                if let pageIdx = row.item.pageIndex {
                    model.goToPDFPage(pageIdx, recordHistory: true)
                } else if row.hasChildren {
                    withAnimation(.easeOut(duration: 0.15)) {
                        if expandedIds.contains(row.id) {
                            expandedIds.remove(row.id)
                        } else {
                            expandedIds.insert(row.id)
                        }
                    }
                }
            }) {
                HStack(spacing: 6) {
                    Text(row.item.title)
                        .font(.system(size: row.depth == 0 ? 12.5 : 12, weight: isActive ? .semibold : (row.depth == 0 ? .medium : .regular)))
                        .foregroundColor(isActive ? .accentColor : .primary)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)

                    if let pageIdx = row.item.pageIndex {
                        Text("\(pageIdx + 1)")
                            .font(.system(size: 10.5, weight: isActive ? .semibold : .regular).monospacedDigit())
                            .foregroundColor(isActive ? .accentColor : .secondary)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(isActive ? Color.accentColor.opacity(0.14) : Color.clear)
                            .clipShape(Capsule())
                    }
                }
                .padding(.vertical, 5)
                .padding(.trailing, 6)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .pointingHand()
        }
        .padding(.leading, indent + 2)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(isActive ? Color.accentColor.opacity(0.12) : (isHovered ? Color.primary.opacity(0.06) : Color.clear))
        )
        .onHover { hovering in
            hoveredRowId = hovering ? row.id : (hoveredRowId == row.id ? nil : hoveredRowId)
        }
    }

    // MARK: Thumbnails Tab (Single Centered Column — macOS Preview Style)

    private func pagesTabBody(annotatedPages: [DrawingModel.PDFPageAnnotationSummary]) -> some View {
        let bookmarked = bookmarkedPageIndices
        let annotatedMap = Dictionary(uniqueKeysWithValues: annotatedPages.map { ($0.pageIndex, $0) })
        let filterActive = showAnnotatedOnly && !annotatedPages.isEmpty
        let visibleIndices: [Int] = filterActive ? annotatedPages.map(\.pageIndex) : Array(0..<pageCount)
        let scrollMode = model.pdfDocument?.scrollMode ?? .continuous
        let activeSpreadLeft = (model.currentPDFPageIndex / 2) * 2

        return VStack(spacing: 0) {
            if !annotatedPages.isEmpty {
                HStack(spacing: 4) {
                    Button(action: { showAnnotatedOnly = false }) {
                        Text("All (\(pageCount))")
                            .font(.system(size: 11, weight: !filterActive ? .semibold : .medium).monospacedDigit())
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 4.5)
                            .background(!filterActive ? Color.accentColor.opacity(0.18) : Color.clear)
                            .foregroundColor(!filterActive ? .accentColor : .secondary)
                            .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .pointingHand()

                    Button(action: { showAnnotatedOnly = true }) {
                        HStack(spacing: 4) {
                            Image(systemName: "scribble")
                                .font(.system(size: 10, weight: .semibold))
                            Text("Annotated (\(annotatedPages.count))")
                                .font(.system(size: 11, weight: filterActive ? .semibold : .medium).monospacedDigit())
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 4.5)
                        .background(filterActive ? Color.orange.opacity(0.18) : Color.clear)
                        .foregroundColor(filterActive ? .orange : .secondary)
                        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .pointingHand()
                }
                .padding(3)
                .background(Color.primary.opacity(0.06))
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .padding(.horizontal, 12)
                .padding(.top, 8)
                .padding(.bottom, 4)
            }

            ScrollViewReader { proxy in
                ScrollView(.vertical, showsIndicators: true) {
                    LazyVStack(alignment: .center, spacing: 16) {
                        ForEach(visibleIndices, id: \.self) { idx in
                            let isTileActive: Bool = (scrollMode == .twoPage)
                                ? (idx == activeSpreadLeft || idx == activeSpreadLeft + 1)
                                : (idx == model.currentPDFPageIndex)
                            sidebarThumbnailTile(
                                index: idx,
                                isActive: isTileActive,
                                isBookmarked: bookmarked.contains(idx),
                                annotationSummary: annotatedMap[idx]
                            )
                            .id(idx)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                }
                .onAppear {
                    if visibleIndices.contains(model.currentPDFPageIndex) {
                        proxy.scrollTo(model.currentPDFPageIndex, anchor: .center)
                    }
                }
                .onChange(of: model.currentPDFPageIndex) { _, newIdx in
                    guard visibleIndices.contains(newIdx) else { return }
                    if model.isPDFScrollingFast {
                        proxy.scrollTo(newIdx, anchor: .center)
                    } else {
                        withAnimation(.easeOut(duration: 0.16)) {
                            proxy.scrollTo(newIdx, anchor: .center)
                        }
                    }
                }
                .onChange(of: model.isPDFScrollingFast) { _, isFast in
                    if !isFast && visibleIndices.contains(model.currentPDFPageIndex) {
                        withAnimation(.easeOut(duration: 0.16)) {
                            proxy.scrollTo(model.currentPDFPageIndex, anchor: .center)
                        }
                    }
                }
            }
        }
    }

    private func sidebarThumbnailTile(
        index: Int,
        isActive: Bool,
        isBookmarked: Bool,
        annotationSummary: DrawingModel.PDFPageAnnotationSummary?
    ) -> some View {
        let thumb = model.pdfPageThumbnail(for: index)
        let aspect: CGFloat = {
            if let sz = model.pdfDocument?.pageSizes, sz.indices.contains(index), sz[index].y > 0 {
                return min(max(CGFloat(sz[index].x / sz[index].y), 0.55), 1.65)
            }
            return 0.77
        }()
        let thumbWidth: CGFloat = aspect >= 1.0 ? 184 : 150

        return Button(action: {
            model.goToPDFPage(index, recordHistory: true)
        }) {
            VStack(spacing: 6) {
                ZStack {
                    RoundedRectangle(cornerRadius: 5, style: .continuous)
                        .fill(model.pdfDocument?.appearance == .smartInvert ? Color(white: 0.12) : Color.white)
                        .aspectRatio(aspect, contentMode: .fit)
                        .frame(width: thumbWidth)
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
                        .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 5, style: .continuous)
                                .stroke(
                                    isActive ? Color.accentColor : Color.primary.opacity(0.16),
                                    lineWidth: isActive ? 2.5 : 0.75
                                )
                        )
                        .shadow(
                            color: .black.opacity(model.appSettings.isDarkMode ? 0.32 : 0.14),
                            radius: isActive ? 5 : 3,
                            y: 1.5
                        )
                        .overlay(alignment: .topLeading) {
                            if let summary = annotationSummary {
                                HStack(spacing: 2.5) {
                                    Image(systemName: "scribble")
                                        .font(.system(size: 9.5, weight: .bold))
                                    if summary.totalCount > 1 {
                                        Text("\(summary.totalCount)")
                                            .font(.system(size: 9.5, weight: .bold).monospacedDigit())
                                    }
                                }
                                .foregroundColor(.white)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 3)
                                .background(Color.orange)
                                .clipShape(Capsule())
                                .shadow(color: .black.opacity(0.22), radius: 2, y: 1)
                                .padding(6)
                                .help("Page \(index + 1): \(summary.summaryText)")
                            }
                        }
                        .overlay(alignment: .topTrailing) {
                            if isBookmarked {
                                Image(systemName: "bookmark.fill")
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .foregroundColor(.white)
                                    .padding(.horizontal, 5)
                                    .padding(.vertical, 4)
                                    .background(Color.accentColor)
                                    .clipShape(RoundedRectangle(cornerRadius: 4.5, style: .continuous))
                                    .shadow(color: .black.opacity(0.22), radius: 2, y: 1)
                                    .padding(6)
                            }
                        }
                }
                .padding(3)
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(isActive ? Color.accentColor.opacity(0.12) : Color.clear)
                )

                Text("\(index + 1)")
                    .font(.system(size: 11.5, weight: isActive ? .semibold : .medium).monospacedDigit())
                    .foregroundColor(isActive ? .white : .secondary)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 2)
                    .background(isActive ? Color.accentColor : Color.clear)
                    .clipShape(Capsule())
            }
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .pointingHand()
    }

    // MARK: Helpers

    private func expandTopLevelIfNeeded() {
        guard expandedIds.isEmpty else { return }
        for item in model.pdfOutlineItems.prefix(6) where !item.children.isEmpty {
            expandedIds.insert(item.id)
        }
    }

    static func findActiveOutlineId(in items: [PDFOutlineItem], currentPage: Int) -> String? {
        var bestId: String? = nil
        var bestPage: Int = -1

        func visit(_ list: [PDFOutlineItem]) {
            for item in list {
                if let p = item.pageIndex, p <= currentPage, p >= bestPage {
                    bestPage = p
                    bestId = item.id
                }
                visit(item.children)
            }
        }
        visit(items)
        return bestId
    }

    static func outlineTitle(forPage pageIndex: Int, in items: [PDFOutlineItem]) -> String? {
        var bestTitle: String? = nil
        var bestPage: Int = -1

        func visit(_ list: [PDFOutlineItem]) {
            for item in list {
                if let p = item.pageIndex, p <= pageIndex, p >= bestPage {
                    bestPage = p
                    bestTitle = item.title
                }
                visit(item.children)
            }
        }
        visit(items)
        return bestTitle
    }

    /// Parses `"42"` (1-based page), `"+10"`, or `"-5"` into a clamped 0-based page index.
    static func parsePageQuery(_ raw: String, currentPageIndex: Int, pageCount: Int) -> Int? {
        guard pageCount > 0 else { return nil }
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("+"), let delta = Int(s.dropFirst()) {
            return min(max(currentPageIndex + delta, 0), pageCount - 1)
        }
        if s.hasPrefix("-"), let delta = Int(s.dropFirst()) {
            return min(max(currentPageIndex - delta, 0), pageCount - 1)
        }
        if let oneBased = Int(s) {
            return min(max(oneBased - 1, 0), pageCount - 1)
        }
        return nil
    }
}

// MARK: - Quick "Go to Page / Section" Palette (⌘G)

struct PDFGoToPageOverlay: View {
    var model: DrawingModel
    @State private var query: String = ""
    @State private var selectedIndex: Int = 0
    @FocusState private var isInputFocused: Bool

    private var pageCount: Int {
        model.pdfDocument?.pageCount ?? 0
    }

    private struct JumpCandidate: Identifiable {
        let id: String
        let title: String
        let subtitle: String
        let pageIndex: Int
        let icon: String
    }

    private var candidates: [JumpCandidate] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        var results: [JumpCandidate] = []

        if let targetIdx = PDFSidebarView.parsePageQuery(trimmed, currentPageIndex: model.currentPDFPageIndex, pageCount: pageCount) {
            let isRelative = trimmed.hasPrefix("+") || trimmed.hasPrefix("-")
            results.append(JumpCandidate(
                id: "direct-\(targetIdx)",
                title: isRelative ? "Jump \(trimmed) → Page \(targetIdx + 1)" : "Jump to Page \(targetIdx + 1)",
                subtitle: "of \(pageCount)",
                pageIndex: targetIdx,
                icon: "arrow.right.circle.fill"
            ))
        }

        // Also match ToC headings
        let flat = Self.flattenOutline(model.pdfOutlineItems)
        let lower = trimmed.lowercased()
        let matchingOutline: [PDFOutlineItem]
        if lower.isEmpty {
            matchingOutline = Array(flat.prefix(8))
        } else {
            matchingOutline = Array(flat.filter { $0.title.lowercased().contains(lower) }.prefix(10))
        }

        for item in matchingOutline {
            guard let pIdx = item.pageIndex else { continue }
            results.append(JumpCandidate(
                id: "toc-\(item.id)",
                title: item.title,
                subtitle: "Page \(pIdx + 1)",
                pageIndex: pIdx,
                icon: "bookmark"
            ))
        }

        return results
    }

    var body: some View {
        ZStack {
            Color.black.opacity(0.22)
                .ignoresSafeArea()
                .onTapGesture { dismiss() }

            VStack(spacing: 0) {
                HStack(spacing: 10) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundColor(.accentColor)

                    TextField("Go to page (e.g. 42, +10) or section…", text: $query)
                        .textFieldStyle(.plain)
                        .font(.system(size: 14, weight: .medium))
                        .focused($isInputFocused)
                        .onSubmit {
                            commitSelection()
                        }

                    Text("\(model.currentPDFPageIndex + 1) / \(max(pageCount, 1))")
                        .font(.system(size: 11, weight: .semibold).monospacedDigit())
                        .foregroundColor(.secondary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(Color.primary.opacity(0.07))
                        .clipShape(Capsule())

                    Button(action: dismiss) {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 15))
                            .foregroundColor(.secondary)
                    }
                    .buttonStyle(.plain)
                    .pointingHand()
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)

                let items = candidates
                if !items.isEmpty {
                    Divider().opacity(0.35)
                    ScrollView {
                        LazyVStack(spacing: 2) {
                            ForEach(Array(items.enumerated()), id: \.element.id) { idx, cand in
                                let isSel = idx == min(selectedIndex, items.count - 1)
                                Button(action: {
                                    model.goToPDFPage(cand.pageIndex, recordHistory: true)
                                    dismiss()
                                }) {
                                    HStack(spacing: 10) {
                                        Image(systemName: cand.icon)
                                            .font(.system(size: 12, weight: .semibold))
                                            .foregroundColor(isSel ? .accentColor : .secondary)
                                            .frame(width: 18)
                                        Text(cand.title)
                                            .font(.system(size: 13, weight: isSel ? .semibold : .regular))
                                            .foregroundColor(.primary)
                                            .lineLimit(1)
                                        Spacer()
                                        Text(cand.subtitle)
                                            .font(.system(size: 11, weight: .medium).monospacedDigit())
                                            .foregroundColor(.secondary)
                                    }
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 8)
                                    .background(
                                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                                            .fill(isSel ? Color.accentColor.opacity(0.15) : Color.clear)
                                    )
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .pointingHand()
                            }
                        }
                        .padding(6)
                    }
                    .frame(maxHeight: 260)
                }

                Divider().opacity(0.25)
                HStack(spacing: 12) {
                    Text("↵ Jump")
                    Text("↑↓ Navigate")
                    Text("Esc Close")
                    Spacer()
                    if model.canGoBackPDFHistory {
                        Text("⌘[ Back")
                    }
                }
                .font(.system(size: 10.5, weight: .medium))
                .foregroundColor(.secondary)
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
            }
            .frame(width: 400)
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .liquidGlassSurface(cornerRadius: 16)
            .shadow(color: .black.opacity(0.24), radius: 24, y: 12)
            .padding(.top, 80)
            .frame(maxHeight: .infinity, alignment: .top)
        }
        .onAppear {
            selectedIndex = 0
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
                isInputFocused = true
            }
        }
        .onChange(of: query) { _, _ in
            selectedIndex = 0
        }
        .onKeyPress(.escape) {
            dismiss()
            return .handled
        }
        .onKeyPress(.downArrow) {
            let count = candidates.count
            if count > 0 { selectedIndex = (selectedIndex + 1) % count }
            return .handled
        }
        .onKeyPress(.upArrow) {
            let count = candidates.count
            if count > 0 { selectedIndex = (selectedIndex - 1 + count) % count }
            return .handled
        }
    }

    private func commitSelection() {
        let items = candidates
        if !items.isEmpty {
            let idx = min(max(selectedIndex, 0), items.count - 1)
            model.goToPDFPage(items[idx].pageIndex, recordHistory: true)
            dismiss()
        }
    }

    private func dismiss() {
        model.showPDFGoToPage = false
    }

    private static func flattenOutline(_ items: [PDFOutlineItem]) -> [PDFOutlineItem] {
        var out: [PDFOutlineItem] = []
        func walk(_ list: [PDFOutlineItem]) {
            for item in list {
                if item.pageIndex != nil { out.append(item) }
                walk(item.children)
            }
        }
        walk(items)
        return out
    }
}

// MARK: - Long-Press Jump History Stack Button (Sidebar & Floating Pill)

struct PDFHistoryStackButton<Label: View>: View {
    enum Direction { case back, forward }

    let direction: Direction
    let stack: [DrawingModel.PDFJumpLocation]
    let outlineItems: [PDFOutlineItem]
    let popoverEdge: Edge
    let tooltip: String
    let onStep: () -> Void
    let onJumpToStackIndex: (Int) -> Void
    @ViewBuilder let label: () -> Label

    @State private var showStackPopover = false

    private var isDisabled: Bool { stack.isEmpty }

    private var orderedEntries: [(stackIndex: Int, location: DrawingModel.PDFJumpLocation, step: Int)] {
        stack.indices.reversed().enumerated().map { offset, idx in
            (stackIndex: idx, location: stack[idx], step: offset + 1)
        }
    }

    var body: some View {
        label()
            .contentShape(Rectangle())
            .onTapGesture {
                guard !isDisabled else { return }
                onStep()
            }
            .highPriorityGesture(
                LongPressGesture(minimumDuration: 0.35)
                    .onEnded { _ in
                        guard !isDisabled else { return }
                        showStackPopover = true
                    }
            )
            .contextMenu {
                if !isDisabled {
                    ForEach(orderedEntries, id: \.stackIndex) { entry in
                        let section = PDFSidebarView.outlineTitle(forPage: entry.location.pageIndex, in: outlineItems)
                        Button {
                            onJumpToStackIndex(entry.stackIndex)
                        } label: {
                            if let section, !section.isEmpty {
                                Text("Page \(entry.location.pageIndex + 1) — \(section)")
                            } else {
                                Text("Page \(entry.location.pageIndex + 1)")
                            }
                        }
                    }
                }
            }
            .popover(isPresented: $showStackPopover, arrowEdge: popoverEdge) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 6) {
                        Image(systemName: direction == .back ? "arrow.uturn.backward" : "arrow.uturn.forward")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundColor(.accentColor)
                        Text(direction == .back ? "Back History" : "Forward History")
                            .font(.system(size: 12, weight: .semibold))
                        Spacer()
                        Text("\(stack.count)")
                            .font(.system(size: 10.5, weight: .semibold).monospacedDigit())
                            .foregroundColor(.secondary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1.5)
                            .background(Color.primary.opacity(0.07))
                            .clipShape(Capsule())
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)

                    Divider().opacity(0.45)

                    ScrollView {
                        LazyVStack(spacing: 2) {
                            ForEach(orderedEntries, id: \.stackIndex) { entry in
                                let section = PDFSidebarView.outlineTitle(forPage: entry.location.pageIndex, in: outlineItems)
                                Button {
                                    showStackPopover = false
                                    onJumpToStackIndex(entry.stackIndex)
                                } label: {
                                    HStack(spacing: 8) {
                                        Text("p. \(entry.location.pageIndex + 1)")
                                            .font(.system(size: 12, weight: .semibold).monospacedDigit())
                                            .foregroundColor(.primary)
                                            .frame(minWidth: 42, alignment: .leading)

                                        if let section, !section.isEmpty {
                                            Text(section)
                                                .font(.system(size: 11.5))
                                                .foregroundColor(.secondary)
                                                .lineLimit(1)
                                                .truncationMode(.tail)
                                        }

                                        Spacer(minLength: 4)

                                        Text(direction == .back ? "-\(entry.step)" : "+\(entry.step)")
                                            .font(.system(size: 10, weight: .medium).monospacedDigit())
                                            .foregroundColor(.secondary.opacity(0.75))
                                    }
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 6.5)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .pointingHand()
                            }
                        }
                        .padding(6)
                    }
                    .frame(maxHeight: 260)
                }
                .frame(width: 240)
            }
            .help(tooltip)
            .accessibilityAddTraits(.isButton)
            .pointingHand()
    }
}

// MARK: - Floating Dual Back & Forward Jump History Pill ("↩ p. 14 | p. 92 ↪ ×")

struct PDFReturnPillView: View {
    var model: DrawingModel

    private var backTargetPage: Int? {
        model.pdfBackStack.last?.pageIndex
    }

    private var forwardTargetPage: Int? {
        model.pdfForwardStack.last?.pageIndex
    }

    var body: some View {
        let canBack = model.canGoBackPDFHistory
        let canForward = model.canGoForwardPDFHistory
        let backCount = model.pdfBackStack.count
        let forwardCount = model.pdfForwardStack.count

        HStack(spacing: 4) {
            // Back jump button (click to step, hold for stack menu)
            PDFHistoryStackButton(
                direction: .back,
                stack: model.pdfBackStack,
                outlineItems: model.pdfOutlineItems,
                popoverEdge: .top,
                tooltip: backTargetPage.map { "Back to p. \($0 + 1) (⌘[) · Hold for history" } ?? "No Back History (⌘[)",
                onStep: { model.goBackPDFHistory() },
                onJumpToStackIndex: { idx in model.jumpBackPDFHistory(toStackIndex: idx) }
            ) {
                HStack(spacing: 5) {
                    Image(systemName: "arrow.uturn.backward")
                        .font(.system(size: 11, weight: .semibold))
                    Text(backTargetPage.map { "p. \($0 + 1)" } ?? "Back")
                        .font(.system(size: 12, weight: .semibold).monospacedDigit())
                    if backCount > 1 {
                        Text("\(backCount)")
                            .font(.system(size: 9.5, weight: .bold).monospacedDigit())
                            .foregroundColor(.secondary)
                            .padding(.horizontal, 4.5)
                            .padding(.vertical, 1)
                            .background(Color.primary.opacity(0.08))
                            .clipShape(Capsule())
                    }
                }
                .foregroundColor(canBack ? .primary : .secondary.opacity(0.42))
                .padding(.leading, 11)
                .padding(.trailing, 7)
                .padding(.vertical, 7)
                .contentShape(Capsule())
            }

            Divider()
                .frame(height: 16)
                .opacity(0.45)

            // Forward jump button (click to step, hold for stack menu)
            PDFHistoryStackButton(
                direction: .forward,
                stack: model.pdfForwardStack,
                outlineItems: model.pdfOutlineItems,
                popoverEdge: .top,
                tooltip: forwardTargetPage.map { "Forward to p. \($0 + 1) (⌘]) · Hold for history" } ?? "No Forward History (⌘])",
                onStep: { model.goForwardPDFHistory() },
                onJumpToStackIndex: { idx in model.jumpForwardPDFHistory(toStackIndex: idx) }
            ) {
                HStack(spacing: 5) {
                    if forwardCount > 1 {
                        Text("\(forwardCount)")
                            .font(.system(size: 9.5, weight: .bold).monospacedDigit())
                            .foregroundColor(.secondary)
                            .padding(.horizontal, 4.5)
                            .padding(.vertical, 1)
                            .background(Color.primary.opacity(0.08))
                            .clipShape(Capsule())
                    }
                    Text(forwardTargetPage.map { "p. \($0 + 1)" } ?? "Forward")
                        .font(.system(size: 12, weight: .semibold).monospacedDigit())
                    Image(systemName: "arrow.uturn.forward")
                        .font(.system(size: 11, weight: .semibold))
                }
                .foregroundColor(canForward ? .primary : .secondary.opacity(0.42))
                .padding(.leading, 7)
                .padding(.trailing, 6)
                .padding(.vertical, 7)
                .contentShape(Capsule())
            }

            Button(action: {
                withAnimation(.easeOut(duration: 0.16)) {
                    model.dismissPDFReturnPill()
                }
            }) {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundColor(.secondary)
                    .frame(width: 22, height: 22)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .padding(.trailing, 5)
            .help("Dismiss")
            .pointingHand()
        }
        .liquidGlassSurface(cornerRadius: 999)
        .shadow(color: .black.opacity(0.16), radius: 10, y: 4)
    }
}
