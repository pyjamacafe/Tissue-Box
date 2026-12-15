import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Shared Markup Swatch Palette

enum PDFMarkupPalette {
    struct Swatch: Identifiable {
        let id: String
        let name: String
        let color: CodableColor
    }

    static let highlightSwatches: [Swatch] = [
        Swatch(id: "yellow", name: "Yellow", color: CodableColor(r: 1.0, g: 0.88, b: 0.20, a: 1.0)),
        Swatch(id: "green", name: "Green", color: CodableColor(r: 0.35, g: 0.85, b: 0.45, a: 1.0)),
        Swatch(id: "blue", name: "Blue", color: CodableColor(r: 0.30, g: 0.68, b: 1.0, a: 1.0)),
        Swatch(id: "pink", name: "Pink", color: CodableColor(r: 1.0, g: 0.48, b: 0.68, a: 1.0)),
        Swatch(id: "purple", name: "Purple", color: CodableColor(r: 0.72, g: 0.48, b: 1.0, a: 1.0)),
    ]

    static let defaultUnderlineColor = CodableColor(r: 0.0, g: 0.48, b: 1.0, a: 1.0)
    static let defaultStrikethroughColor = CodableColor(r: 0.94, g: 0.26, b: 0.24, a: 1.0)
}

// MARK: - Floating Liquid Glass PDF Search Bar (⌘F)

struct PDFSearchBarView: View {
    let query: String
    let matchCount: Int
    let activeMatchIndex: Int
    var isSearching: Bool = false
    var focusTrigger: Int = 0
    let onQueryChange: (String) -> Void
    let onNext: () -> Void
    let onPrev: () -> Void
    let onClose: () -> Void

    @FocusState private var isInputFocused: Bool

    private var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var hasMatches: Bool {
        matchCount > 0
    }

    private var matchCounterText: String? {
        guard !trimmedQuery.isEmpty else { return nil }
        if isSearching { return nil }
        if matchCount == 0 { return "No matches" }
        let clamped = min(max(activeMatchIndex, 0), matchCount - 1)
        return "\(clamped + 1) / \(matchCount)"
    }

    var body: some View {
        let queryBinding = Binding<String>(
            get: { query },
            set: { onQueryChange($0) }
        )

        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 13, weight: .semibold))
                .foregroundColor(trimmedQuery.isEmpty ? .secondary : .accentColor)

            TextField("Find in PDF…", text: queryBinding)
                .textFieldStyle(.plain)
                .font(.system(size: 13, weight: .medium))
                .frame(minWidth: 150, idealWidth: 200, maxWidth: 260)
                .focused($isInputFocused)
                .onSubmit {
                    if hasMatches {
                        onNext()
                    }
                }

            if !query.isEmpty {
                Button(action: { onQueryChange("") }) {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 13))
                        .foregroundColor(.secondary.opacity(0.8))
                }
                .buttonStyle(.plain)
                .help("Clear Search")
                .pointingHand()
            }

            if isSearching {
                ProgressView()
                    .controlSize(.small)
                    .frame(width: 18, height: 18)
            } else if let counter = matchCounterText {
                Text(counter)
                    .font(.system(size: 11, weight: .semibold).monospacedDigit())
                    .foregroundColor(hasMatches ? .secondary : Color.red.opacity(0.85))
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(
                        Capsule()
                            .fill(hasMatches ? Color.primary.opacity(0.07) : Color.red.opacity(0.10))
                    )
                    .fixedSize()
            }

            Divider()
                .frame(height: 16)
                .opacity(0.4)

            HStack(spacing: 2) {
                Button(action: onPrev) {
                    Image(systemName: "chevron.up")
                        .font(.system(size: 11.5, weight: .semibold))
                        .frame(width: 24, height: 24)
                        .background(Color.primary.opacity(hasMatches ? 0.07 : 0.02))
                        .foregroundColor(hasMatches ? .primary : .secondary.opacity(0.4))
                        .clipShape(Circle())
                }
                .buttonStyle(.plain)
                .disabled(!hasMatches)
                .help("Previous Match (⇧↩)")
                .pointingHand()

                Button(action: onNext) {
                    Image(systemName: "chevron.down")
                        .font(.system(size: 11.5, weight: .semibold))
                        .frame(width: 24, height: 24)
                        .background(Color.primary.opacity(hasMatches ? 0.07 : 0.02))
                        .foregroundColor(hasMatches ? .primary : .secondary.opacity(0.4))
                        .clipShape(Circle())
                }
                .buttonStyle(.plain)
                .disabled(!hasMatches)
                .help("Next Match (↩)")
                .pointingHand()
            }

            Button(action: onClose) {
                Image(systemName: "xmark")
                    .font(.system(size: 11, weight: .semibold))
                    .frame(width: 24, height: 24)
                    .background(Color.primary.opacity(0.08))
                    .foregroundColor(.secondary)
                    .clipShape(Circle())
            }
            .buttonStyle(.plain)
            .help("Close Find Bar (Esc)")
            .pointingHand()
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .liquidGlassSurface(cornerRadius: 14)
        .shadow(color: .black.opacity(0.18), radius: 16, y: 6)
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
                isInputFocused = true
            }
        }
        .onChange(of: focusTrigger) { _, _ in
            isInputFocused = true
        }
        .onKeyPress(.escape) {
            onClose()
            return .handled
        }
        .onKeyPress(keys: [.return]) { press in
            guard hasMatches else { return .ignored }
            if press.modifiers.contains(.shift) {
                onPrev()
            } else {
                onNext()
            }
            return .handled
        }
    }
}

// MARK: - Floating Text Selection Action Pill (Copy + Highlight / Underline / Strikethrough)

struct PDFTextSelectionPopoverView: View {
    let selectedText: String
    var onCopy: (() -> Void)? = nil
    var onLookUp: ((String) -> Void)? = nil
    let onCreateMarkup: (PDFTextMarkupKind, CodableColor) -> Void
    let onDismiss: () -> Void

    @State private var didCopy = false

    private var lookupTerm: String? {
        DictionaryLookup.extractLookupTerm(from: selectedText)
    }

    var body: some View {
        HStack(spacing: 6) {
            // Copy button
            Button(action: copySelectionToPasteboard) {
                HStack(spacing: 4) {
                    Image(systemName: didCopy ? "checkmark" : "doc.on.doc")
                        .font(.system(size: 11.5, weight: .semibold))
                    Text(didCopy ? "Copied" : "Copy")
                        .font(.system(size: 12, weight: .semibold))
                }
                .foregroundColor(didCopy ? .green : .primary)
                .padding(.horizontal, 9)
                .padding(.vertical, 5)
                .background(Color.primary.opacity(0.07))
                .clipShape(Capsule())
            }
            .buttonStyle(.plain)
            .help("Copy Selected Text (⌘C)")
            .pointingHand()

            // Look Up button (offline Apple Dictionary on macOS / iPadOS)
            if let term = lookupTerm, let onLookUp {
                Button(action: { onLookUp(term) }) {
                    HStack(spacing: 4) {
                        Image(systemName: "book.closed")
                            .font(.system(size: 11.5, weight: .semibold))
                        Text("Look Up")
                            .font(.system(size: 12, weight: .semibold))
                    }
                    .foregroundColor(.primary)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 5)
                    .background(Color.primary.opacity(0.07))
                    .clipShape(Capsule())
                }
                .buttonStyle(.plain)
                .help("Look Up \"\(term)\"")
                .pointingHand()
            }

            Divider()
                .frame(height: 18)
                .opacity(0.35)

            // 5 Highlight Color Swatches
            HStack(spacing: 5) {
                ForEach(PDFMarkupPalette.highlightSwatches) { swatch in
                    Button(action: {
                        onCreateMarkup(.highlight, swatch.color)
                    }) {
                        Circle()
                            .fill(swatch.color.color)
                            .frame(width: 19, height: 19)
                            .overlay(
                                Circle()
                                    .strokeBorder(Color.primary.opacity(0.22), lineWidth: 1)
                            )
                            .shadow(color: swatch.color.color.opacity(0.35), radius: 2, y: 1)
                    }
                    .buttonStyle(.plain)
                    .help("Highlight \(swatch.name)")
                    .pointingHand()
                }
            }
            .padding(.horizontal, 2)

            Divider()
                .frame(height: 18)
                .opacity(0.35)

            // Underline
            Button(action: {
                onCreateMarkup(.underline, PDFMarkupPalette.defaultUnderlineColor)
            }) {
                Image(systemName: "underline")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundColor(.primary)
                    .frame(width: 26, height: 26)
                    .background(Color.primary.opacity(0.06))
                    .clipShape(Circle())
            }
            .buttonStyle(.plain)
            .help("Underline")
            .pointingHand()

            // Strikethrough
            Button(action: {
                onCreateMarkup(.strikethrough, PDFMarkupPalette.defaultStrikethroughColor)
            }) {
                Image(systemName: "strikethrough")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundColor(.primary)
                    .frame(width: 26, height: 26)
                    .background(Color.primary.opacity(0.06))
                    .clipShape(Circle())
            }
            .buttonStyle(.plain)
            .help("Strikethrough")
            .pointingHand()

            // Dismiss
            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundColor(.secondary)
                    .frame(width: 22, height: 22)
                    .background(Color.primary.opacity(0.07))
                    .clipShape(Circle())
            }
            .buttonStyle(.plain)
            .help("Dismiss Selection")
            .pointingHand()
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .clipShape(Capsule())
        .liquidGlassSurface(cornerRadius: 22)
        .shadow(color: .black.opacity(0.20), radius: 14, y: 6)
    }

    private func copySelectionToPasteboard() {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(selectedText, forType: .string)
        #else
        UIPasteboard.general.string = selectedText
        #endif
        onCopy?()
        withAnimation(.easeOut(duration: 0.15)) {
            didCopy = true
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.1) {
            withAnimation(.easeOut(duration: 0.15)) {
                didCopy = false
            }
        }
    }
}

// MARK: - Sidebar Tab: Bookmarks List (⌘D)

struct PDFBookmarksListView: View {
    let bookmarks: [PDFBookmark]
    let currentPageIndex: Int
    let onSelectPage: (Int) -> Void
    let onAddBookmark: (Int) -> Void
    let onRenameBookmark: (String, String) -> Void
    let onDeleteBookmark: (String) -> Void

    @State private var editingBookmarkId: String? = nil
    @State private var editingTitle: String = ""
    @State private var hoveredId: String? = nil
    @FocusState private var isRenameFocused: Bool

    private var sortedBookmarks: [PDFBookmark] {
        bookmarks.sorted { a, b in
            if a.pageIndex != b.pageIndex {
                return a.pageIndex < b.pageIndex
            }
            return a.createdAt < b.createdAt
        }
    }

    private var isCurrentPageBookmarked: Bool {
        bookmarks.contains { $0.pageIndex == currentPageIndex }
    }

    var body: some View {
        VStack(spacing: 0) {
            // Top action bar: "+ Bookmark Current Page"
            Button(action: { onAddBookmark(currentPageIndex) }) {
                HStack(spacing: 6) {
                    Image(systemName: isCurrentPageBookmarked ? "bookmark.fill" : "plus.circle.fill")
                        .font(.system(size: 12, weight: .semibold))
                    Text("Bookmark Page \(currentPageIndex + 1)")
                        .font(.system(size: 12, weight: .semibold).monospacedDigit())
                    Spacer()
                    Text("⌘D")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundColor(.accentColor.opacity(0.8))
                }
                .foregroundColor(.accentColor)
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(Color.accentColor.opacity(0.13))
                .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .help("Add Bookmark for Current Page (⌘D)")
            .pointingHand()

            if sortedBookmarks.isEmpty {
                VStack(spacing: 10) {
                    Spacer()
                    Image(systemName: "bookmark")
                        .font(.system(size: 28, weight: .light))
                        .foregroundColor(.secondary.opacity(0.6))
                    Text("No Bookmarks Yet")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(.primary)
                    Text("Press ⌘D or click above to save pages for quick access.")
                        .font(.system(size: 11.5))
                        .foregroundColor(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 20)
                    Spacer()
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVStack(spacing: 4) {
                        ForEach(sortedBookmarks) { bookmark in
                            bookmarkRow(bookmark)
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.bottom, 12)
                }
            }
        }
    }

    @ViewBuilder
    private func bookmarkRow(_ bookmark: PDFBookmark) -> some View {
        let isEditing = editingBookmarkId == bookmark.id
        let isActive = bookmark.pageIndex == currentPageIndex
        let isHovered = hoveredId == bookmark.id

        HStack(spacing: 8) {
            Image(systemName: "bookmark.fill")
                .font(.system(size: 11, weight: .semibold))
                .foregroundColor(isActive ? .accentColor : .orange)
                .frame(width: 16)

            if isEditing {
                TextField("Bookmark title", text: $editingTitle)
                    .textFieldStyle(.plain)
                    .font(.system(size: 12, weight: .medium))
                    .focused($isRenameFocused)
                    .onSubmit { commitRename(for: bookmark) }
                    .onKeyPress(.escape) {
                        cancelRename()
                        return .handled
                    }

                Button(action: { commitRename(for: bookmark) }) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 13))
                        .foregroundColor(.accentColor)
                }
                .buttonStyle(.plain)
                .help("Save Title")
                .pointingHand()

                Button(action: cancelRename) {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 13))
                        .foregroundColor(.secondary)
                }
                .buttonStyle(.plain)
                .help("Cancel Rename")
                .pointingHand()
            } else {
                Button(action: { onSelectPage(bookmark.pageIndex) }) {
                    HStack(spacing: 6) {
                        Text(bookmark.title.isEmpty ? "Page \(bookmark.pageIndex + 1)" : bookmark.title)
                            .font(.system(size: 12, weight: isActive ? .semibold : .medium))
                            .foregroundColor(isActive ? .accentColor : .primary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)

                        Text("p. \(bookmark.pageIndex + 1)")
                            .font(.system(size: 10.5, weight: .semibold).monospacedDigit())
                            .foregroundColor(isActive ? .accentColor : .secondary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(isActive ? Color.accentColor.opacity(0.14) : Color.primary.opacity(0.06))
                            .clipShape(Capsule())
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .pointingHand()

                if isHovered {
                    HStack(spacing: 3) {
                        Button(action: { beginRename(for: bookmark) }) {
                            Image(systemName: "pencil")
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundColor(.secondary)
                                .frame(width: 22, height: 22)
                                .background(Color.primary.opacity(0.07))
                                .clipShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .help("Rename Bookmark")
                        .pointingHand()

                        Button(action: { onDeleteBookmark(bookmark.id) }) {
                            Image(systemName: "trash")
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundColor(.red.opacity(0.85))
                                .frame(width: 22, height: 22)
                                .background(Color.red.opacity(0.10))
                                .clipShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .help("Delete Bookmark")
                        .pointingHand()
                    }
                }
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 7)
        .background(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(isActive ? Color.accentColor.opacity(0.11) : (isHovered ? Color.primary.opacity(0.06) : Color.clear))
        )
        .onHover { hovering in
            hoveredId = hovering ? bookmark.id : (hoveredId == bookmark.id ? nil : hoveredId)
        }
        .contextMenu {
            Button(action: { beginRename(for: bookmark) }) {
                Label("Rename", systemImage: "pencil")
            }
            Button(role: .destructive, action: { onDeleteBookmark(bookmark.id) }) {
                Label("Delete Bookmark", systemImage: "trash")
            }
        }
    }

    private func beginRename(for bookmark: PDFBookmark) {
        editingBookmarkId = bookmark.id
        editingTitle = bookmark.title
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.04) {
            isRenameFocused = true
        }
    }

    private func commitRename(for bookmark: PDFBookmark) {
        let trimmed = editingTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        let finalTitle = trimmed.isEmpty ? "Page \(bookmark.pageIndex + 1)" : trimmed
        onRenameBookmark(bookmark.id, finalTitle)
        editingBookmarkId = nil
        editingTitle = ""
    }

    private func cancelRename() {
        editingBookmarkId = nil
        editingTitle = ""
    }
}

// MARK: - Sidebar Tab: Annotations List (Markups + Sticky Notes + Redactions)

struct PDFAnnotationsListView: View {
    enum Filter: String, CaseIterable {
        case all = "All"
        case markups = "Markups"
        case notes = "Notes"
        case redactions = "Redactions"
    }

    var annotatedPages: [DrawingModel.PDFPageAnnotationSummary] = []
    let textMarkups: [PDFTextMarkup]
    var stickyNotes: [PDFStickyNote] = []
    var redactions: [PDFRedaction] = []
    let currentPageIndex: Int
    let onSelectPage: (Int) -> Void
    let onDeleteMarkup: (String) -> Void
    var onDeleteStickyNote: (String) -> Void = { _ in }
    var onDeleteRedaction: (String) -> Void = { _ in }

    @State private var selectedFilter: Filter = .all
    @State private var hoveredId: String? = nil

    private enum AnnotationRowKind {
        case markup(PDFTextMarkup)
        case stickyNote(PDFStickyNote)
        case redaction(PDFRedaction)
    }

    private struct AnnotationEntry: Identifiable {
        let id: String
        let pageIndex: Int
        let sortOrder: Double
        let badgeTitle: String
        let iconName: String
        let dotColor: Color
        let previewText: String
        let secondaryNote: String?
        let kind: AnnotationRowKind
    }

    private var filteredEntries: [AnnotationEntry] {
        var list: [AnnotationEntry] = []

        if selectedFilter == .all || selectedFilter == .markups {
            for m in textMarkups {
                let quote = (m.quotedText ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let note = (m.note ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                list.append(AnnotationEntry(
                    id: "markup-\(m.id)",
                    pageIndex: m.pageIndex,
                    sortOrder: m.rects.first?.y ?? 0,
                    badgeTitle: m.kind.title,
                    iconName: m.kind.systemImage,
                    dotColor: m.color.color,
                    previewText: quote.isEmpty ? "\(m.kind.title) on page \(m.pageIndex + 1)" : quote,
                    secondaryNote: note.isEmpty ? nil : note,
                    kind: .markup(m)
                ))
            }
        }

        if selectedFilter == .all || selectedFilter == .notes {
            for n in stickyNotes {
                let body = n.text.trimmingCharacters(in: .whitespacesAndNewlines)
                list.append(AnnotationEntry(
                    id: "note-\(n.id)",
                    pageIndex: n.pageIndex,
                    sortOrder: n.y,
                    badgeTitle: n.style == .callout ? "Callout" : "Note",
                    iconName: n.style == .callout ? "text.bubble" : "note.text",
                    dotColor: n.color.color,
                    previewText: body.isEmpty ? "Empty note" : body,
                    secondaryNote: nil,
                    kind: .stickyNote(n)
                ))
            }
        }

        if selectedFilter == .all || selectedFilter == .redactions {
            for r in redactions {
                let label = (r.label ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                list.append(AnnotationEntry(
                    id: "redaction-\(r.id)",
                    pageIndex: r.pageIndex,
                    sortOrder: r.rect.y,
                    badgeTitle: "Redaction",
                    iconName: "eye.slash.fill",
                    dotColor: Color.primary.opacity(0.85),
                    previewText: label.isEmpty ? "Redacted region" : label,
                    secondaryNote: nil,
                    kind: .redaction(r)
                ))
            }
        }

        return list.sorted { a, b in
            if a.pageIndex != b.pageIndex {
                return a.pageIndex < b.pageIndex
            }
            return a.sortOrder < b.sortOrder
        }
    }

    private var groupedByPage: [(pageIndex: Int, items: [AnnotationEntry])] {
        let grouped = Dictionary(grouping: filteredEntries, by: \.pageIndex)
        return grouped.keys.sorted().map { pageIdx in
            (pageIndex: pageIdx, items: grouped[pageIdx] ?? [])
        }
    }

    private var totalCount: Int {
        textMarkups.count + stickyNotes.count + redactions.count
    }

    var body: some View {
        VStack(spacing: 0) {
            // Compact filter chips when document has annotations
            if totalCount > 0 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 4) {
                        ForEach(Filter.allCases, id: \.self) { filter in
                            let isSelected = selectedFilter == filter
                            let count = countForFilter(filter)
                            if filter == .all || count > 0 {
                                Button(action: { selectedFilter = filter }) {
                                    HStack(spacing: 4) {
                                        Text(filter.rawValue)
                                        Text("\(count)")
                                            .font(.system(size: 10, weight: .semibold).monospacedDigit())
                                            .opacity(0.75)
                                    }
                                    .font(.system(size: 11, weight: isSelected ? .semibold : .medium))
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 4)
                                    .background(isSelected ? Color.accentColor.opacity(0.18) : Color.primary.opacity(0.06))
                                    .foregroundColor(isSelected ? .accentColor : .secondary)
                                    .clipShape(Capsule())
                                }
                                .buttonStyle(.plain)
                                .pointingHand()
                            }
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                }
            }

            if filteredEntries.isEmpty && annotatedPages.isEmpty {
                VStack(spacing: 10) {
                    Spacer()
                    Image(systemName: "highlighter")
                        .font(.system(size: 28, weight: .light))
                        .foregroundColor(.secondary.opacity(0.6))
                    Text("No Annotations")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(.primary)
                    Text("Draw, highlight, or add notes on any PDF page — annotated pages will be tracked here for quick return.")
                        .font(.system(size: 11.5))
                        .foregroundColor(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 20)
                    Spacer()
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 10) {
                        if !annotatedPages.isEmpty {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    Image(systemName: "scribble")
                                        .font(.system(size: 10, weight: .semibold))
                                        .foregroundColor(.orange)
                                    Text("Annotated Pages")
                                        .font(.system(size: 11, weight: .bold))
                                        .foregroundColor(.secondary)
                                    Text("\(annotatedPages.count)")
                                        .font(.system(size: 10, weight: .semibold).monospacedDigit())
                                        .foregroundColor(.orange)
                                        .padding(.horizontal, 5)
                                        .padding(.vertical, 1)
                                        .background(Color.orange.opacity(0.14))
                                        .clipShape(Capsule())
                                    Spacer()
                                }
                                .padding(.horizontal, 6)
                                .padding(.top, 6)

                                ForEach(annotatedPages) { summary in
                                    let isCurrent = summary.pageIndex == currentPageIndex
                                    Button(action: { onSelectPage(summary.pageIndex) }) {
                                        HStack(spacing: 8) {
                                            Text("Page \(summary.pageIndex + 1)")
                                                .font(.system(size: 12, weight: isCurrent ? .bold : .semibold).monospacedDigit())
                                                .foregroundColor(isCurrent ? .accentColor : .primary)
                                            Text(summary.summaryText)
                                                .font(.system(size: 11))
                                                .foregroundColor(.secondary)
                                                .lineLimit(1)
                                                .truncationMode(.tail)
                                            Spacer(minLength: 4)
                                            Text("\(summary.totalCount)")
                                                .font(.system(size: 10, weight: .semibold).monospacedDigit())
                                                .foregroundColor(isCurrent ? .accentColor : .secondary)
                                                .padding(.horizontal, 6)
                                                .padding(.vertical, 1.5)
                                                .background(isCurrent ? Color.accentColor.opacity(0.14) : Color.primary.opacity(0.06))
                                                .clipShape(Capsule())
                                        }
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 6.5)
                                        .background(
                                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                                .fill(isCurrent ? Color.accentColor.opacity(0.11) : Color.primary.opacity(0.035))
                                        )
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .pointingHand()
                                }
                            }
                        }

                        if !filteredEntries.isEmpty {
                            if !annotatedPages.isEmpty {
                                Divider().opacity(0.35).padding(.horizontal, 6)
                            }
                            ForEach(groupedByPage, id: \.pageIndex) { group in
                                VStack(alignment: .leading, spacing: 4) {
                                    // Page group header
                                    HStack(spacing: 6) {
                                        Text("Page \(group.pageIndex + 1)")
                                            .font(.system(size: 11, weight: .bold).monospacedDigit())
                                            .foregroundColor(group.pageIndex == currentPageIndex ? .accentColor : .secondary)
                                        Text("\(group.items.count)")
                                            .font(.system(size: 10, weight: .semibold).monospacedDigit())
                                            .foregroundColor(.secondary)
                                            .padding(.horizontal, 5)
                                            .padding(.vertical, 1)
                                            .background(Color.primary.opacity(0.06))
                                            .clipShape(Capsule())
                                        Spacer()
                                    }
                                    .padding(.horizontal, 6)
                                    .padding(.top, 2)

                                    ForEach(group.items) { entry in
                                        annotationRow(entry)
                                    }
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.bottom, 14)
                }
            }
        }
    }

    private func countForFilter(_ filter: Filter) -> Int {
        switch filter {
        case .all: return totalCount
        case .markups: return textMarkups.count
        case .notes: return stickyNotes.count
        case .redactions: return redactions.count
        }
    }

    private func annotationRow(_ entry: AnnotationEntry) -> some View {
        let isHovered = hoveredId == entry.id

        return HStack(alignment: .top, spacing: 8) {
            Button(action: { onSelectPage(entry.pageIndex) }) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 5) {
                        Circle()
                            .fill(entry.dotColor)
                            .frame(width: 8, height: 8)
                            .overlay(
                                Circle()
                                    .strokeBorder(Color.primary.opacity(0.18), lineWidth: 0.75)
                            )

                        HStack(spacing: 3) {
                            Image(systemName: entry.iconName)
                                .font(.system(size: 9.5, weight: .semibold))
                            Text(entry.badgeTitle)
                                .font(.system(size: 10, weight: .semibold))
                        }
                        .foregroundColor(.secondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1.5)
                        .background(Color.primary.opacity(0.06))
                        .clipShape(Capsule())

                        Spacer()
                    }

                    Text(entry.previewText)
                        .font(.system(size: 12))
                        .foregroundColor(.primary)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)

                    if let note = entry.secondaryNote {
                        Text(note)
                            .font(.system(size: 11))
                            .foregroundColor(.secondary)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .pointingHand()

            Button(action: { deleteEntry(entry) }) {
                Image(systemName: "trash")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundColor(.red.opacity(0.85))
                    .frame(width: 22, height: 22)
                    .background(Color.red.opacity(0.10))
                    .clipShape(Circle())
            }
            .buttonStyle(.plain)
            .opacity(isHovered ? 1 : 0.35)
            .help("Delete \(entry.badgeTitle)")
            .pointingHand()
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 7)
        .background(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(isHovered ? Color.primary.opacity(0.07) : Color.primary.opacity(0.03))
        )
        .onHover { hovering in
            hoveredId = hovering ? entry.id : (hoveredId == entry.id ? nil : hoveredId)
        }
    }

    private func deleteEntry(_ entry: AnnotationEntry) {
        switch entry.kind {
        case .markup(let m):
            onDeleteMarkup(m.id)
        case .stickyNote(let n):
            onDeleteStickyNote(n.id)
        case .redaction(let r):
            onDeleteRedaction(r.id)
        }
    }
}

// MARK: - Sidebar Tab: Full-Text Search Results List

struct PDFSearchResultsListView: View {
    let query: String
    let matches: [PDFSearchMatch]
    let activeMatchId: String?
    var isSearching: Bool = false
    let onSelectMatch: (PDFSearchMatch) -> Void

    @State private var hoveredId: String? = nil

    private var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var groupedByPage: [(pageIndex: Int, matches: [PDFSearchMatch])] {
        let grouped = Dictionary(grouping: matches, by: \.pageIndex)
        return grouped.keys.sorted().map { pageIdx in
            (pageIndex: pageIdx, matches: grouped[pageIdx] ?? [])
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            if isSearching {
                VStack(spacing: 10) {
                    Spacer()
                    ProgressView()
                    Text("Searching PDF…")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(.secondary)
                    Spacer()
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if trimmedQuery.isEmpty {
                VStack(spacing: 10) {
                    Spacer()
                    Image(systemName: "doc.text.magnifyingglass")
                        .font(.system(size: 28, weight: .light))
                        .foregroundColor(.secondary.opacity(0.6))
                    Text("Search Full Text")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(.primary)
                    Text("Press ⌘F to search across every page of this PDF.")
                        .font(.system(size: 11.5))
                        .foregroundColor(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 20)
                    Spacer()
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if matches.isEmpty {
                VStack(spacing: 10) {
                    Spacer()
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 26, weight: .light))
                        .foregroundColor(.secondary.opacity(0.6))
                    Text("No Matches Found")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(.primary)
                    Text("No occurrences of “\(trimmedQuery)” were found in this document.")
                        .font(.system(size: 11.5))
                        .foregroundColor(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 20)
                    Spacer()
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                // Summary header
                HStack {
                    Text("\(matches.count) \(matches.count == 1 ? "match" : "matches") across \(groupedByPage.count) \(groupedByPage.count == 1 ? "page" : "pages")")
                        .font(.system(size: 11, weight: .medium).monospacedDigit())
                        .foregroundColor(.secondary)
                    Spacer()
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 7)

                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 10) {
                        ForEach(groupedByPage, id: \.pageIndex) { group in
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    Text("Page \(group.pageIndex + 1)")
                                        .font(.system(size: 11, weight: .bold).monospacedDigit())
                                        .foregroundColor(.secondary)
                                    Text("\(group.matches.count)")
                                        .font(.system(size: 10, weight: .semibold).monospacedDigit())
                                        .foregroundColor(.secondary)
                                        .padding(.horizontal, 5)
                                        .padding(.vertical, 1)
                                        .background(Color.primary.opacity(0.06))
                                        .clipShape(Capsule())
                                    Spacer()
                                }
                                .padding(.horizontal, 6)

                                ForEach(group.matches) { match in
                                    searchMatchRow(match)
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.bottom, 14)
                }
            }
        }
    }

    private func searchMatchRow(_ match: PDFSearchMatch) -> some View {
        let isActive = match.id == activeMatchId
        let isHovered = hoveredId == match.id
        let fillColor: Color = isActive
            ? Color.orange.opacity(0.16)
            : (isHovered ? Color.primary.opacity(0.06) : Color.primary.opacity(0.03))
        let borderColor: Color = isActive ? Color.orange.opacity(0.75) : Color.clear

        return Button(action: { onSelectMatch(match) }) {
            Text(highlightedSnippet(match.snippet, query: trimmedQuery))
                .font(.system(size: 11.5))
                .foregroundColor(.secondary)
                .lineLimit(3)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 9)
                .padding(.vertical, 7)
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(fillColor)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(borderColor, lineWidth: 1.2)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .pointingHand()
        .onHover { hovering in
            hoveredId = hovering ? match.id : (hoveredId == match.id ? nil : hoveredId)
        }
    }

    private func highlightedSnippet(_ snippet: String, query: String) -> AttributedString {
        var attr = AttributedString(snippet)
        guard !query.isEmpty else { return attr }

        var searchStart = snippet.startIndex
        while searchStart < snippet.endIndex,
              let range = snippet.range(
                  of: query,
                  options: [.caseInsensitive, .diacriticInsensitive],
                  range: searchStart..<snippet.endIndex
              ) {
            if let attrRange = Range(range, in: attr) {
                attr[attrRange].font = .system(size: 11.5, weight: .bold)
                attr[attrRange].foregroundColor = .primary
                attr[attrRange].backgroundColor = Color.orange.opacity(0.24)
            }
            searchStart = range.upperBound
        }
        return attr
    }
}
