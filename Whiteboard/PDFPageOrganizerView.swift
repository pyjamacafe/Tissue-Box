import CoreGraphics
import PDFKit
import SwiftUI
import UniformTypeIdentifiers
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - PDF Page Organizer Sheet (Multi-Select, Drag-and-Drop, Rotate, Merge, Extract, Crop, Delete)

/// Decoupled SwiftUI modal sheet for visual PDF page organization on macOS and iPadOS.
@MainActor
struct PDFPageOrganizerView: View {
    let pdfDocument: PDFCanvasDocument
    let pdfCache: PDFCanvasCache?
    let currentPageIndex: Int
    let renderRevision: Int

    let onRotate: (Set<Int>, Bool) -> Void
    let onDelete: (Set<Int>) -> Void
    let onReorder: ([Int]) -> Void
    let onInsertBlank: (Int) -> Void
    let onMergePDF: (Data, Int) -> Void
    let onExtractPages: ([Int]) -> Void
    let onCropPages: (Set<Int>, PDFNormalizedRect) -> Void
    let onSelectPage: (Int) -> Void
    let onClose: () -> Void

    @State private var selectedPages: Set<Int> = []
    @State private var selectionAnchor: Int = 0
    @State private var isMultiSelectMode: Bool = false
    @State private var dropTargetIndex: Int? = nil
    @State private var thumbRefreshTick: Int = 0
    @State private var showMergeImporter: Bool = false
    @State private var showDeleteConfirm: Bool = false
    @State private var cropTargetPageIndex: Int? = nil
    @State private var statusBanner: String? = nil

    private let dragPayloadPrefix = "tb-pdf-page-"

    init(
        pdfDocument: PDFCanvasDocument,
        pdfCache: PDFCanvasCache?,
        currentPageIndex: Int,
        renderRevision: Int = 0,
        onRotate: @escaping (Set<Int>, Bool) -> Void,
        onDelete: @escaping (Set<Int>) -> Void,
        onReorder: @escaping ([Int]) -> Void,
        onInsertBlank: @escaping (Int) -> Void,
        onMergePDF: @escaping (Data, Int) -> Void,
        onExtractPages: @escaping ([Int]) -> Void,
        onCropPages: @escaping (Set<Int>, PDFNormalizedRect) -> Void,
        onSelectPage: @escaping (Int) -> Void,
        onClose: @escaping () -> Void
    ) {
        self.pdfDocument = pdfDocument
        self.pdfCache = pdfCache
        self.currentPageIndex = currentPageIndex
        self.renderRevision = renderRevision
        self.onRotate = onRotate
        self.onDelete = onDelete
        self.onReorder = onReorder
        self.onInsertBlank = onInsertBlank
        self.onMergePDF = onMergePDF
        self.onExtractPages = onExtractPages
        self.onCropPages = onCropPages
        self.onSelectPage = onSelectPage
        self.onClose = onClose
    }

    private var pageCount: Int { pdfDocument.pageCount }

    private var bookmarkedPages: Set<Int> {
        Set(pdfDocument.bookmarks.map(\.pageIndex))
    }

    private var validSelection: Set<Int> {
        Set(selectedPages.filter { $0 >= 0 && $0 < pageCount })
    }

    private var canDelete: Bool {
        !validSelection.isEmpty && validSelection.count < pageCount
    }

    private var canMoveLeft: Bool {
        guard let minIdx = validSelection.min(), pageCount > 1 else { return false }
        return minIdx > 0
    }

    private var canMoveRight: Bool {
        guard let maxIdx = validSelection.max(), pageCount > 1 else { return false }
        return maxIdx < pageCount - 1
    }

    private var insertTargetIndex: Int {
        guard pageCount > 0 else { return 0 }
        let anchor = validSelection.max() ?? pdfDocument.clampedPageIndex(currentPageIndex)
        return min(max(anchor + 1, 0), pageCount)
    }

    private let gridColumns: [GridItem] = [
        GridItem(.adaptive(minimum: 136, maximum: 176), spacing: 16, alignment: .top)
    ]

    var body: some View {
        let _ = renderRevision
        let _ = thumbRefreshTick

        VStack(spacing: 0) {
            headerBar
            Divider().opacity(0.4)
            actionToolbar
            Divider().opacity(0.35)

            if let banner = statusBanner {
                HStack(spacing: 8) {
                    Image(systemName: "info.circle.fill")
                        .font(.system(size: 12))
                        .foregroundColor(.accentColor)
                    Text(banner)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(.primary)
                    Spacer()
                    Button(action: { statusBanner = nil }) {
                        Image(systemName: "xmark")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundColor(.secondary)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(Color.accentColor.opacity(0.09))
            }

            ScrollView {
                LazyVGrid(columns: gridColumns, spacing: 18) {
                    ForEach(0..<pageCount, id: \.self) { idx in
                        pageCard(index: idx)
                    }
                }
                .padding(18)
            }
            .liquidGlassSoftScrollEdges(.vertical)

            Divider().opacity(0.35)
            footerBar
        }
        #if os(macOS)
        .frame(minWidth: 740, idealWidth: 860, minHeight: 540, idealHeight: 650)
        #endif
        .onAppear {
            if selectedPages.isEmpty && pageCount > 0 {
                let initial = pdfDocument.clampedPageIndex(currentPageIndex)
                selectedPages = [initial]
                selectionAnchor = initial
            }
        }
        .onChange(of: pageCount) { _, newCount in
            guard newCount > 0 else {
                selectedPages = []
                return
            }
            let clamped = Set(selectedPages.filter { $0 >= 0 && $0 < newCount })
            if clamped.isEmpty {
                let fallback = min(max(currentPageIndex, 0), newCount - 1)
                selectedPages = [fallback]
                selectionAnchor = fallback
            } else {
                selectedPages = clamped
            }
        }
        .fileImporter(
            isPresented: $showMergeImporter,
            allowedContentTypes: [.pdf],
            allowsMultipleSelection: false
        ) { result in
            switch result {
            case .success(let urls):
                guard let url = urls.first else { return }
                let accessed = url.startAccessingSecurityScopedResource()
                defer {
                    if accessed { url.stopAccessingSecurityScopedResource() }
                }
                if let data = try? Data(contentsOf: url), !data.isEmpty {
                    let target = insertTargetIndex
                    onMergePDF(data, target)
                    statusBanner = "Inserted PDF after page \(target)."
                } else {
                    statusBanner = "Could not read selected PDF file."
                }
            case .failure(let error):
                statusBanner = error.localizedDescription
            }
        }
        .alert(
            "Delete \(validSelection.count == 1 ? "Page" : "\(validSelection.count) Pages")?",
            isPresented: $showDeleteConfirm
        ) {
            Button("Cancel", role: .cancel) {}
            Button("Delete", role: .destructive) {
                let targets = validSelection
                guard !targets.isEmpty, targets.count < pageCount else { return }
                let nextFocus = min(targets.min() ?? 0, max(0, pageCount - targets.count - 1))
                onDelete(targets)
                selectedPages = [nextFocus]
                selectionAnchor = nextFocus
            }
        } message: {
            Text("Annotations, highlights, and notes on the deleted \(validSelection.count == 1 ? "page" : "pages") will also be removed. You can undo this action.")
        }
        .sheet(isPresented: Binding(
            get: { cropTargetPageIndex != nil },
            set: { if !$0 { cropTargetPageIndex = nil } }
        )) {
            if let targetIdx = cropTargetPageIndex, targetIdx >= 0, targetIdx < pageCount {
                PDFCropView(
                    pdfDocument: pdfDocument,
                    pageIndex: targetIdx,
                    selectedPages: validSelection,
                    onApply: { indices, cropRect in
                        onCropPages(indices, cropRect)
                        cropTargetPageIndex = nil
                    },
                    onCancel: {
                        cropTargetPageIndex = nil
                    }
                )
            }
        }
    }

    // MARK: - Header

    private var headerBar: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Organize Pages")
                    .font(.system(size: 16, weight: .semibold))
                Text("\(pageCount) \(pageCount == 1 ? "page" : "pages") · \(validSelection.count) selected · Drag thumbnails to reorder")
                    .font(.system(size: 11.5))
                    .foregroundColor(.secondary)
            }

            Spacer()

            LiquidGlassContainer(spacing: 8) {
                HStack(spacing: 8) {
                    Button(action: { isMultiSelectMode.toggle() }) {
                        HStack(spacing: 5) {
                            Image(systemName: isMultiSelectMode ? "checkmark.circle.fill" : "checkmark.circle")
                                .font(.system(size: 12, weight: .semibold))
                            Text("Multi-Select")
                                .font(.system(size: 12, weight: .medium))
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .foregroundColor(isMultiSelectMode ? .accentColor : .primary)
                        .liquidGlassInteractiveCapsule(tint: isMultiSelectMode ? Color.accentColor.opacity(0.20) : nil)
                    }
                    .buttonStyle(.plain)
                    .pointingHand()

                    Button(action: {
                        if validSelection.count == pageCount {
                            let current = pdfDocument.clampedPageIndex(currentPageIndex)
                            selectedPages = [current]
                            selectionAnchor = current
                        } else {
                            selectedPages = Set(0..<pageCount)
                        }
                    }) {
                        Text(validSelection.count == pageCount ? "Select Current" : "Select All")
                            .font(.system(size: 12, weight: .medium))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .foregroundColor(.primary)
                            .liquidGlassInteractiveCapsule()
                    }
                    .buttonStyle(.plain)
                    .pointingHand()

                    Button("Done", action: onClose)
                        .liquidGlassProminentButton()
                        .controlSize(.small)
                        .pointingHand()
                }
            }
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 14)
    }

    // MARK: - Action Toolbar

    private var actionToolbar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                toolbarActionButton(
                    icon: "rotate.left",
                    label: "Rotate Left",
                    enabled: !validSelection.isEmpty
                ) {
                    onRotate(validSelection, false)
                }

                toolbarActionButton(
                    icon: "rotate.right",
                    label: "Rotate Right",
                    enabled: !validSelection.isEmpty
                ) {
                    onRotate(validSelection, true)
                }

                Divider().frame(height: 22).opacity(0.45)

                toolbarActionButton(
                    icon: "arrow.left",
                    label: "Move Left",
                    enabled: canMoveLeft
                ) {
                    moveSelection(delta: -1)
                }

                toolbarActionButton(
                    icon: "arrow.right",
                    label: "Move Right",
                    enabled: canMoveRight
                ) {
                    moveSelection(delta: 1)
                }

                Divider().frame(height: 22).opacity(0.45)

                toolbarActionButton(
                    icon: "doc.badge.plus",
                    label: "Insert Blank",
                    enabled: pageCount > 0
                ) {
                    let target = insertTargetIndex
                    onInsertBlank(target)
                    selectedPages = [target]
                    selectionAnchor = target
                }

                toolbarActionButton(
                    icon: "doc.on.doc",
                    label: "Merge PDF…",
                    enabled: pageCount > 0
                ) {
                    showMergeImporter = true
                }

                toolbarActionButton(
                    icon: "square.and.arrow.up",
                    label: "Extract…",
                    enabled: !validSelection.isEmpty
                ) {
                    onExtractPages(validSelection.sorted())
                }

                toolbarActionButton(
                    icon: "crop",
                    label: "Crop…",
                    enabled: !validSelection.isEmpty
                ) {
                    cropTargetPageIndex = validSelection.min() ?? pdfDocument.clampedPageIndex(currentPageIndex)
                }

                Divider().frame(height: 22).opacity(0.45)

                toolbarActionButton(
                    icon: "trash",
                    label: "Delete",
                    enabled: canDelete,
                    isDestructive: true
                ) {
                    showDeleteConfirm = true
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 10)
        }
        .background(Color.primary.opacity(0.03))
    }

    private func toolbarActionButton(
        icon: String,
        label: String,
        enabled: Bool,
        isDestructive: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: icon)
                    .font(.system(size: 12, weight: .semibold))
                Text(label)
                    .font(.system(size: 12, weight: .medium))
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(
                isDestructive
                    ? Color.red.opacity(enabled ? 0.14 : 0.05)
                    : Color.primary.opacity(enabled ? 0.075 : 0.03)
            )
            .foregroundColor(
                !enabled
                    ? .secondary.opacity(0.42)
                    : (isDestructive ? .red : .primary)
            )
            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .pointingHand()
    }

    // MARK: - Thumbnail Grid Tile

    private func pageCard(index: Int) -> some View {
        let isSelected = validSelection.contains(index)
        let isCurrent = index == currentPageIndex
        let isBookmarked = bookmarkedPages.contains(index)
        let isDropTarget = dropTargetIndex == index
        let thumb = pdfCache?.thumbnail(for: index, appearance: pdfDocument.appearance) {
            thumbRefreshTick &+= 1
        }
        let pageSize: CGSize = {
            if pdfDocument.pageSizes.indices.contains(index) {
                let p = pdfDocument.pageSizes[index]
                return CGSize(width: max(1, p.x), height: max(1, p.y))
            }
            return PDFPageEditor.defaultBlankPageSize
        }()
        let aspect = min(max(pageSize.width / pageSize.height, 0.55), 1.65)

        return VStack(spacing: 7) {
            ZStack {
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(pdfDocument.appearance == .smartInvert ? Color(white: 0.12) : Color.white)
                    .aspectRatio(aspect, contentMode: .fit)
                    .frame(maxHeight: 174)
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
                    .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                            .stroke(
                                isDropTarget
                                    ? Color.orange
                                    : (isSelected ? Color.accentColor : Color.primary.opacity(0.16)),
                                lineWidth: isDropTarget ? 3.0 : (isSelected ? 2.5 : 0.85)
                            )
                    )
                    .shadow(color: .black.opacity(isSelected ? 0.18 : 0.10), radius: isSelected ? 8 : 4, y: 2)
                    .overlay(alignment: .topLeading) {
                        Button(action: { togglePageSelection(index) }) {
                            Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundColor(isSelected ? .accentColor : .secondary.opacity(0.75))
                                .background(
                                    Circle()
                                        .fill(Color.white.opacity(0.9))
                                        .padding(2)
                                )
                                .padding(6)
                        }
                        .buttonStyle(.plain)
                        .pointingHand()
                    }
                    .overlay(alignment: .topTrailing) {
                        if isBookmarked {
                            Image(systemName: "bookmark.fill")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundColor(.orange)
                                .padding(5)
                                .background(
                                    Circle()
                                        .fill(Color.black.opacity(0.55))
                                )
                                .padding(6)
                        }
                    }
                    .overlay(alignment: .bottomLeading) {
                        if isCurrent {
                            Text("Current")
                                .font(.system(size: 9.5, weight: .bold))
                                .foregroundColor(.white)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Color.accentColor.opacity(0.92))
                                .clipShape(Capsule())
                                .padding(6)
                        }
                    }
            }
            .contentShape(Rectangle())
            .onTapGesture(count: 2) {
                onSelectPage(index)
                onClose()
            }
            .onTapGesture(count: 1) {
                handleCardTap(index: index)
            }
            .draggable("\(dragPayloadPrefix)\(index)")
            .dropDestination(for: String.self) { items, _ in
                dropTargetIndex = nil
                guard let payload = items.first,
                      payload.hasPrefix(dragPayloadPrefix),
                      let fromIdx = Int(payload.dropFirst(dragPayloadPrefix.count)),
                      fromIdx >= 0, fromIdx < pageCount,
                      fromIdx != index else {
                    return false
                }
                var order = Array(0..<pageCount)
                let moved = order.remove(at: fromIdx)
                order.insert(moved, at: index)
                selectedPages = [index]
                selectionAnchor = index
                onReorder(order)
                return true
            } isTargeted: { targeted in
                if targeted {
                    dropTargetIndex = index
                } else if dropTargetIndex == index {
                    dropTargetIndex = nil
                }
            }

            HStack(spacing: 4) {
                Text("Page \(index + 1)")
                    .font(.system(size: 11.5, weight: isSelected ? .semibold : .medium).monospacedDigit())
                    .foregroundColor(isSelected ? .accentColor : .primary)
                Text("· \(Int(pageSize.width.rounded()))×\(Int(pageSize.height.rounded()))")
                    .font(.system(size: 10).monospacedDigit())
                    .foregroundColor(.secondary)
            }
        }
        .padding(8)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(isSelected ? Color.accentColor.opacity(0.09) : Color.clear)
        )
    }

    // MARK: - Footer

    private var footerBar: some View {
        HStack {
            if validSelection.count == 1, let single = validSelection.first {
                Button(action: {
                    onSelectPage(single)
                    onClose()
                }) {
                    HStack(spacing: 5) {
                        Image(systemName: "arrow.right.circle")
                            .font(.system(size: 12, weight: .semibold))
                        Text("Jump to Page \(single + 1)")
                            .font(.system(size: 12, weight: .medium))
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Color.primary.opacity(0.07))
                    .foregroundColor(.primary)
                    .clipShape(Capsule())
                }
                .buttonStyle(.plain)
                .pointingHand()
            } else {
                Text("Tip: Double-click any page to jump directly to it.")
                    .font(.system(size: 11.5))
                    .foregroundColor(.secondary)
            }

            Spacer()

            if validSelection.count == pageCount && pageCount > 0 {
                Text("Keep at least 1 page to delete")
                    .font(.system(size: 11.5))
                    .foregroundColor(.secondary)
            }
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 10)
    }

    // MARK: - Selection & Reorder Logic

    private func togglePageSelection(_ index: Int) {
        if selectedPages.contains(index) {
            selectedPages.remove(index)
        } else {
            selectedPages.insert(index)
            selectionAnchor = index
        }
    }

    private func handleCardTap(index: Int) {
        #if os(macOS)
        let flags = NSEvent.modifierFlags
        let isCommand = flags.contains(.command)
        let isShift = flags.contains(.shift)
        #else
        let isCommand = false
        let isShift = false
        #endif

        if isShift {
            let lo = min(selectionAnchor, index)
            let hi = max(selectionAnchor, index)
            selectedPages.formUnion(lo...hi)
        } else if isCommand || isMultiSelectMode {
            togglePageSelection(index)
        } else {
            selectedPages = [index]
            selectionAnchor = index
        }
    }

    private func moveSelection(delta: Int) {
        guard pageCount > 1, !validSelection.isEmpty else { return }
        var order = Array(0..<pageCount)
        let sel = validSelection

        if delta < 0 {
            for i in 1..<pageCount {
                if sel.contains(order[i]) && !sel.contains(order[i - 1]) {
                    order.swapAt(i, i - 1)
                }
            }
        } else {
            for i in stride(from: pageCount - 2, through: 0, by: -1) {
                if sel.contains(order[i]) && !sel.contains(order[i + 1]) {
                    order.swapAt(i, i + 1)
                }
            }
        }

        if order != Array(0..<pageCount) {
            var newSelected: Set<Int> = []
            for (newIdx, oldIdx) in order.enumerated() where sel.contains(oldIdx) {
                newSelected.insert(newIdx)
            }
            selectedPages = newSelected
            if let first = newSelected.min() {
                selectionAnchor = first
            }
            onReorder(order)
        }
    }
}

// MARK: - Interactive PDF Crop Sheet

/// Visual non-destructive CropBox editor with draggable corner handles and live dimensions.
@MainActor
struct PDFCropView: View {
    let pdfDocument: PDFCanvasDocument
    let pageIndex: Int
    let selectedPages: Set<Int>
    let onApply: (Set<Int>, PDFNormalizedRect) -> Void
    let onCancel: () -> Void

    @State private var cropRect = PDFNormalizedRect(x: 0.0, y: 0.0, width: 1.0, height: 1.0)
    @State private var dragStartCrop: PDFNormalizedRect? = nil
    @State private var previewImage: CGImage? = nil

    private let minCropFraction: Double = 0.05

    private var pageSize: CGSize {
        if pdfDocument.pageSizes.indices.contains(pageIndex) {
            let p = pdfDocument.pageSizes[pageIndex]
            return CGSize(width: max(1, p.x), height: max(1, p.y))
        }
        return PDFPageEditor.defaultBlankPageSize
    }

    private var isFullPage: Bool {
        cropRect.x <= 0.0005 && cropRect.y <= 0.0005 && cropRect.width >= 0.999 && cropRect.height >= 0.999
    }

    private var validSelectedPages: Set<Int> {
        let valid = Set(selectedPages.filter { $0 >= 0 && $0 < pdfDocument.pageCount })
        return valid.isEmpty ? [pageIndex] : valid
    }

    private enum CropHandle: CaseIterable {
        case topLeft, topRight, bottomRight, bottomLeft
    }

    var body: some View {
        VStack(spacing: 0) {
            // Header
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Crop Page \(pageIndex + 1)")
                        .font(.system(size: 16, weight: .semibold))
                    Text(readoutText)
                        .font(.system(size: 11.5).monospacedDigit())
                        .foregroundColor(.secondary)
                }
                Spacer()

                // Quick trim presets
                HStack(spacing: 6) {
                    presetButton("Trim 5%") { applySymmetricInset(0.05) }
                    presetButton("Trim 10%") { applySymmetricInset(0.10) }
                    presetButton("Reset", disabled: isFullPage) {
                        cropRect = PDFNormalizedRect(x: 0, y: 0, width: 1, height: 1)
                    }
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 14)

            Divider().opacity(0.35)

            // Interactive crop stage
            GeometryReader { geo in
                let stageW = max(120, geo.size.width - 40)
                let stageH = max(120, geo.size.height - 40)
                let scale = min(stageW / pageSize.width, stageH / pageSize.height)
                let displayW = max(60, pageSize.width * scale)
                let displayH = max(60, pageSize.height * scale)

                ZStack {
                    Color.primary.opacity(0.05)

                    ZStack(alignment: .topLeading) {
                        // Rendered PDF page backdrop
                        RoundedRectangle(cornerRadius: 4)
                            .fill(pdfDocument.appearance == .smartInvert ? Color(white: 0.12) : Color.white)
                            .overlay {
                                if let cgImg = previewImage {
                                    Image(decorative: cgImg, scale: 1.0)
                                        .resizable()
                                        .interpolation(.high)
                                        .aspectRatio(contentMode: .fill)
                                } else {
                                    ProgressView()
                                }
                            }
                            .clipShape(RoundedRectangle(cornerRadius: 4))
                            .shadow(color: .black.opacity(0.22), radius: 12, y: 4)

                        // Darkened mask outside crop box (even-odd fill)
                        let rx = CGFloat(cropRect.x) * displayW
                        let ry = CGFloat(cropRect.y) * displayH
                        let rw = CGFloat(cropRect.width) * displayW
                        let rh = CGFloat(cropRect.height) * displayH
                        let activeRect = CGRect(x: rx, y: ry, width: rw, height: rh)

                        Path { path in
                            path.addRect(CGRect(x: 0, y: 0, width: displayW, height: displayH))
                            path.addRect(activeRect)
                        }
                        .fill(Color.black.opacity(0.54), style: FillStyle(eoFill: true))
                        .allowsHitTesting(false)

                        // Rule-of-thirds guides + crisp crop frame
                        Path { path in
                            for frac in [1.0 / 3.0, 2.0 / 3.0] {
                                let vx = rx + rw * CGFloat(frac)
                                path.move(to: CGPoint(x: vx, y: ry))
                                path.addLine(to: CGPoint(x: vx, y: ry + rh))
                                let hy = ry + rh * CGFloat(frac)
                                path.move(to: CGPoint(x: rx, y: hy))
                                path.addLine(to: CGPoint(x: rx + rw, y: hy))
                            }
                        }
                        .stroke(Color.white.opacity(0.45), style: StrokeStyle(lineWidth: 0.75, dash: [4, 4]))
                        .allowsHitTesting(false)

                        // Draggable interior (moves crop box without resizing)
                        Rectangle()
                            .fill(Color.white.opacity(0.001))
                            .frame(width: max(16, rw), height: max(16, rh))
                            .overlay(
                                Rectangle()
                                    .stroke(Color.white, lineWidth: 2)
                                    .shadow(color: .black.opacity(0.45), radius: 2)
                            )
                            .position(x: rx + rw / 2, y: ry + rh / 2)
                            .gesture(
                                DragGesture(minimumDistance: 0, coordinateSpace: .named("pdfCropStage"))
                                    .onChanged { value in
                                        let start = dragStartCrop ?? cropRect
                                        if dragStartCrop == nil { dragStartCrop = start }
                                        let dx = Double(value.translation.width / displayW)
                                        let dy = Double(value.translation.height / displayH)
                                        let nx = min(max(start.x + dx, 0), 1.0 - start.width)
                                        let ny = min(max(start.y + dy, 0), 1.0 - start.height)
                                        cropRect = PDFNormalizedRect(x: nx, y: ny, width: start.width, height: start.height)
                                    }
                                    .onEnded { _ in
                                        dragStartCrop = nil
                                    }
                            )

                        // 4 corner resize handles
                        ForEach(CropHandle.allCases, id: \.self) { handle in
                            cornerHandleView(handle: handle, activeRect: activeRect, displayW: displayW, displayH: displayH)
                        }
                    }
                    .frame(width: displayW, height: displayH)
                    .coordinateSpace(name: "pdfCropStage")
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }

            Divider().opacity(0.35)

            // Footer action buttons
            HStack(spacing: 10) {
                Button(action: onCancel) {
                    Text("Cancel")
                        .font(.system(size: 12.5, weight: .medium))
                        .padding(.horizontal, 14)
                        .padding(.vertical, 7)
                        .background(Color.primary.opacity(0.08))
                        .foregroundColor(.primary)
                        .clipShape(Capsule())
                }
                .buttonStyle(.plain)
                .pointingHand()

                Spacer()

                if validSelectedPages.count > 1 {
                    Button(action: { onApply(validSelectedPages, cropRect) }) {
                        Text("Apply to \(validSelectedPages.count) Selected Pages")
                            .font(.system(size: 12.5, weight: .semibold))
                            .padding(.horizontal, 14)
                            .padding(.vertical, 7)
                            .background(Color.accentColor.opacity(isFullPage ? 0.35 : 0.18))
                            .foregroundColor(isFullPage ? .secondary : .accentColor)
                            .clipShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(isFullPage)
                    .pointingHand()
                }

                Button(action: { onApply([pageIndex], cropRect) }) {
                    Text("Apply to This Page")
                        .font(.system(size: 12.5, weight: .semibold))
                        .padding(.horizontal, 16)
                        .padding(.vertical, 7)
                        .background(isFullPage ? Color.primary.opacity(0.14) : Color.accentColor)
                        .foregroundColor(isFullPage ? .secondary : .white)
                        .clipShape(Capsule())
                }
                .buttonStyle(.plain)
                .disabled(isFullPage)
                .pointingHand()
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
        }
        #if os(macOS)
        .frame(minWidth: 560, idealWidth: 660, minHeight: 540, idealHeight: 620)
        #endif
        .task(id: "\(pageIndex)-\(pdfDocument.pdfData.count)-\(pdfDocument.appearance.rawValue)") {
            let data = pdfDocument.pdfData
            let idx = pageIndex
            let smartInvert = (pdfDocument.appearance == .smartInvert)
            let rendered = await Task.detached(priority: .userInitiated) {
                Self.renderPreviewCGImage(pdfData: data, pageIndex: idx, smartInvert: smartInvert)
            }.value
            previewImage = rendered
        }
    }

    private var readoutText: String {
        let wPt = Int((pageSize.width * CGFloat(cropRect.width)).rounded())
        let hPt = Int((pageSize.height * CGFloat(cropRect.height)).rounded())
        let wPct = Int((cropRect.width * 100).rounded())
        let hPct = Int((cropRect.height * 100).rounded())
        return "\(wPt) × \(hPt) pt (\(wPct)% × \(hPct)%)"
    }

    private func presetButton(_ title: String, disabled: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 11.5, weight: .medium))
                .padding(.horizontal, 9)
                .padding(.vertical, 5)
                .background(Color.primary.opacity(disabled ? 0.03 : 0.08))
                .foregroundColor(disabled ? .secondary.opacity(0.45) : .primary)
                .clipShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .pointingHand()
    }

    private func applySymmetricInset(_ inset: Double) {
        let clamped = min(max(inset, 0), 0.4)
        cropRect = PDFNormalizedRect(
            x: clamped,
            y: clamped,
            width: 1.0 - clamped * 2,
            height: 1.0 - clamped * 2
        )
    }

    private func cornerHandleView(
        handle: CropHandle,
        activeRect: CGRect,
        displayW: CGFloat,
        displayH: CGFloat
    ) -> some View {
        let pos: CGPoint = {
            switch handle {
            case .topLeft: return CGPoint(x: activeRect.minX, y: activeRect.minY)
            case .topRight: return CGPoint(x: activeRect.maxX, y: activeRect.minY)
            case .bottomRight: return CGPoint(x: activeRect.maxX, y: activeRect.maxY)
            case .bottomLeft: return CGPoint(x: activeRect.minX, y: activeRect.maxY)
            }
        }()

        return ZStack {
            Circle()
                .fill(Color.white)
                .frame(width: 16, height: 16)
                .overlay(Circle().stroke(Color.accentColor, lineWidth: 2.5))
                .shadow(color: .black.opacity(0.35), radius: 3, y: 1)
        }
        .frame(width: 34, height: 34)
        .contentShape(Rectangle())
        .position(pos)
        .gesture(
            DragGesture(minimumDistance: 0, coordinateSpace: .named("pdfCropStage"))
                .onChanged { value in
                    let start = dragStartCrop ?? cropRect
                    if dragStartCrop == nil { dragStartCrop = start }
                    let dx = Double(value.translation.width / displayW)
                    let dy = Double(value.translation.height / displayH)
                    cropRect = adjustedCrop(start: start, handle: handle, dx: dx, dy: dy)
                }
                .onEnded { _ in
                    dragStartCrop = nil
                }
        )
        .pointingHand()
    }

    private func adjustedCrop(
        start: PDFNormalizedRect,
        handle: CropHandle,
        dx: Double,
        dy: Double
    ) -> PDFNormalizedRect {
        var left = start.x
        var top = start.y
        var right = start.x + start.width
        var bottom = start.y + start.height

        switch handle {
        case .topLeft:
            left = min(max(0, start.x + dx), right - minCropFraction)
            top = min(max(0, start.y + dy), bottom - minCropFraction)
        case .topRight:
            right = max(min(1, right + dx), left + minCropFraction)
            top = min(max(0, start.y + dy), bottom - minCropFraction)
        case .bottomRight:
            right = max(min(1, right + dx), left + minCropFraction)
            bottom = max(min(1, bottom + dy), top + minCropFraction)
        case .bottomLeft:
            left = min(max(0, start.x + dx), right - minCropFraction)
            bottom = max(min(1, bottom + dy), top + minCropFraction)
        }

        return PDFNormalizedRect(x: left, y: top, width: right - left, height: bottom - top)
    }

    private nonisolated static func renderPreviewCGImage(
        pdfData: Data,
        pageIndex: Int,
        smartInvert: Bool
    ) -> CGImage? {
        guard !pdfData.isEmpty else { return nil }
        if let kitDoc = PDFCanvasCache.openUnlockedPDFKitDocument(from: pdfData),
           let kitPage = kitDoc.page(at: pageIndex) {
            let sz = PDFCanvasCache.effectivePageSize(for: kitPage)
            let maxDim: CGFloat = 1200
            let scale = min(maxDim / max(sz.width, sz.height, 1), 2.5)
            let pxW = max(2, Int((sz.width * scale).rounded()))
            let pxH = max(2, Int((sz.height * scale).rounded()))
            return PDFCanvasCache.renderPageCGImage(
                page: kitPage,
                pixelWidth: pxW,
                pixelHeight: pxH,
                smartInvert: smartInvert
            )
        }
        guard let doc = PDFCanvasCache.openUnlockedCGPDFDocument(from: pdfData),
              let page = doc.page(at: pageIndex + 1) else {
            return nil
        }
        let sz = PDFCanvasCache.effectivePageSize(for: page)
        let maxDim: CGFloat = 1200
        let scale = min(maxDim / max(sz.width, sz.height, 1), 2.5)
        let pxW = max(2, Int((sz.width * scale).rounded()))
        let pxH = max(2, Int((sz.height * scale).rounded()))
        return PDFCanvasCache.renderPageCGImage(
            page: page,
            pixelWidth: pxW,
            pixelHeight: pxH,
            smartInvert: smartInvert
        )
    }
}
