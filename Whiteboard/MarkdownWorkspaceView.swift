import PDFKit
import SwiftUI
import UniformTypeIdentifiers
@preconcurrency import WebKit
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Formatting Actions

enum MarkdownFormatSnippet: String, CaseIterable, Identifiable {
    case bold, italic, strike, code, heading, link, bulletList, taskList, quote, codeBlock, table, math, mermaid

    var id: String { rawValue }

    var title: String {
        switch self {
        case .bold: return "Bold"
        case .italic: return "Italic"
        case .strike: return "Strikethrough"
        case .code: return "Inline Code"
        case .heading: return "Heading"
        case .link: return "Link"
        case .bulletList: return "Bullet List"
        case .taskList: return "Task Checkbox"
        case .quote: return "Blockquote"
        case .codeBlock: return "Code Block"
        case .table: return "Table"
        case .math: return "Math Block"
        case .mermaid: return "Mermaid Diagram"
        }
    }

    var systemImage: String {
        switch self {
        case .bold: return "bold"
        case .italic: return "italic"
        case .strike: return "strikethrough"
        case .code: return "chevron.left.forwardslash.chevron.right"
        case .heading: return "number"
        case .link: return "link"
        case .bulletList: return "list.bullet"
        case .taskList: return "checklist"
        case .quote: return "text.quote"
        case .codeBlock: return "curlybraces.square"
        case .table: return "tablecells"
        case .math: return "x.squareroot"
        case .mermaid: return "point.3.connected.trianglepath.dotted"
        }
    }

    /// Computes replacement string and caret offset inside the replacement.
    func apply(to selectedText: String) -> (replacement: String, cursorOffset: Int) {
        let sel = selectedText
        switch self {
        case .bold:
            let inner = sel.isEmpty ? "bold text" : sel
            return ("**\(inner)**", sel.isEmpty ? 2 : 2 + inner.utf16.count + 2)
        case .italic:
            let inner = sel.isEmpty ? "italic text" : sel
            return ("*\(inner)*", sel.isEmpty ? 1 : 1 + inner.utf16.count + 1)
        case .strike:
            let inner = sel.isEmpty ? "strikethrough" : sel
            return ("~~\(inner)~~", sel.isEmpty ? 2 : 2 + inner.utf16.count + 2)
        case .code:
            let inner = sel.isEmpty ? "code" : sel
            return ("`\(inner)`", sel.isEmpty ? 1 : 1 + inner.utf16.count + 1)
        case .heading:
            let inner = sel.isEmpty ? "Heading" : sel
            return ("## \(inner)", 3 + inner.utf16.count)
        case .link:
            let inner = sel.isEmpty ? "link text" : sel
            return ("[\(inner)](https://example.com)", inner.utf16.count + 3)
        case .bulletList:
            let inner = sel.isEmpty ? "List item" : sel
            return ("- \(inner)", 2 + inner.utf16.count)
        case .taskList:
            let inner = sel.isEmpty ? "Task item" : sel
            return ("- [ ] \(inner)", 6 + inner.utf16.count)
        case .quote:
            let inner = sel.isEmpty ? "Quoted note" : sel
            return ("> \(inner)", 2 + inner.utf16.count)
        case .codeBlock:
            let inner = sel.isEmpty ? "// code here" : sel
            let block = "```swift\n\(inner)\n```"
            return (block, 9 + inner.utf16.count)
        case .table:
            let tbl = "| Column A | Column B |\n| :--- | :--- |\n| Value 1 | Value 2 |"
            return (tbl, tbl.utf16.count)
        case .math:
            let inner = sel.isEmpty ? "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}" : sel
            let block = "$$\n\(inner)\n$$"
            return (block, 3 + inner.utf16.count)
        case .mermaid:
            let block = "```mermaid\nflowchart LR\n    A[Start] --> B[End]\n```"
            return (block, block.utf16.count)
        }
    }
}

fileprivate struct MarkdownPreviewStyle: Equatable {
    let isDarkMode: Bool
    let warmPaper: Bool
    let fontSize: Double
    let fontFamily: MarkdownFontFamily
    let pageWidth: MarkdownPageWidth

    var themeClass: String {
        if isDarkMode { return "theme-dark" }
        if warmPaper { return "theme-warm" }
        return "theme-light"
    }

    var fontStack: String {
        switch fontFamily {
        case .sans:
            return "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', system-ui, sans-serif"
        case .serif:
            return "'New York', 'Iowan Old Style', Georgia, 'Times New Roman', serif"
        case .mono:
            return "'SF Mono', ui-monospace, Menlo, Monaco, Consolas, monospace"
        }
    }

    var clampedFontSize: Double {
        min(max(fontSize, 12.0), 26.0)
    }

    var maxWidthCSS: String {
        pageWidth.maxWidthCSS
    }
}

// MARK: - Controllers for WKWebView & Text Editor

@MainActor
final class MarkdownWebViewController {
    weak var webView: WKWebView?
    var lastScrollY: Double = 0
    var pendingInitialRestore: FileLastLocation? = nil
    var onSearchResult: ((Int, Int) -> Void)?
    var onToggleTask: ((Int) -> Void)?
    var onCopyCode: ((Int) -> Void)?
    var onActiveHeading: ((String) -> Void)?
    var onHeadingNavigated: ((String) -> Void)?
    var onScrollRatio: ((Double) -> Void)?
    var onScrollPosition: ((Double, Double, Double) -> Void)?
    var onDoubleClickPreview: (() -> Void)?
    var onTextSelection: ((String, CGFloat, CGFloat, CGFloat) -> Void)?
    var onClearSelection: (() -> Void)?
    var onDropFilePayloads: (([DroppedFilePayload], Int) -> Void)?
    var onFileDragHover: ((Bool) -> Void)?

    func detachCallbacks() {
        onSearchResult = nil
        onToggleTask = nil
        onCopyCode = nil
        onActiveHeading = nil
        onHeadingNavigated = nil
        onScrollRatio = nil
        onScrollPosition = nil
        onDoubleClickPreview = nil
        onTextSelection = nil
        onClearSelection = nil
        onDropFilePayloads = nil
        onFileDragHover = nil
    }

    func clearSelection() {
        webView?.evaluateJavaScript("window.getSelection && window.getSelection().removeAllRanges();", completionHandler: nil)
    }

    func scrollToHeading(_ id: String) {
        guard let escaped = jsonStringLiteral(id) else { return }
        webView?.evaluateJavaScript("window.__tbScrollToHeading && window.__tbScrollToHeading(\(escaped));", completionHandler: nil)
    }

    func scrollToRatio(_ ratio: Double) {
        let clamped = min(max(ratio, 0), 1)
        webView?.evaluateJavaScript("window.__tbScrollToRatio && window.__tbScrollToRatio(\(clamped));", completionHandler: nil)
    }

    func search(_ query: String) {
        guard let escaped = jsonStringLiteral(query) else { return }
        webView?.evaluateJavaScript("window.__tbSearch && window.__tbSearch(\(escaped));", completionHandler: nil)
    }

    func searchNext() {
        webView?.evaluateJavaScript("window.__tbSearchNext && window.__tbSearchNext();", completionHandler: nil)
    }

    func searchPrev() {
        webView?.evaluateJavaScript("window.__tbSearchPrev && window.__tbSearchPrev();", completionHandler: nil)
    }

    func clearSearch() {
        webView?.evaluateJavaScript("window.__tbClearSearch && window.__tbClearSearch();", completionHandler: nil)
    }

    func captureScrollPosition(completion: @escaping @MainActor (Double) -> Void) {
        guard let webView else { completion(lastScrollY); return }
        webView.evaluateJavaScript("window.scrollY || 0") { value, _ in
            let y = (value as? Double) ?? (value as? NSNumber)?.doubleValue ?? 0
            Task { @MainActor in
                self.lastScrollY = y
                completion(y)
            }
        }
    }

    func restoreScrollPosition(_ y: Double) {
        guard y > 0 else { return }
        webView?.evaluateJavaScript("window.scrollTo(0, \(y));", completionHandler: nil)
    }

    func restoreInitialLocation(_ loc: FileLastLocation) {
        let ratio = min(max(loc.scrollRatio ?? 0, 0), 1)
        let yArg = loc.scrollTop.map { String($0) } ?? "null"
        let maxArg = loc.maxScroll.map { String($0) } ?? "null"
        webView?.evaluateJavaScript(
            "window.__tbRestoreScroll && window.__tbRestoreScroll(\(yArg), \(ratio), \(maxArg));",
            completionHandler: nil
        )
    }

    /// Incrementally updates theme class, font family/size, page width, and document title
    /// inside the persistent `WKWebView` shell without reloading HTML or losing scroll state.
    fileprivate func applyStyleIncrementally(
        _ style: MarkdownPreviewStyle,
        title: String,
        completion: @escaping @MainActor (Bool) -> Void
    ) {
        guard let webView,
              let themeLit = jsonStringLiteral(style.themeClass),
              let fontLit = jsonStringLiteral(style.fontStack),
              let widthLit = jsonStringLiteral(style.maxWidthCSS),
              let titleLit = jsonStringLiteral(title) else {
            completion(false)
            return
        }
        let fontSizePx = String(format: "%.1fpx", style.clampedFontSize)
        guard let sizeLit = jsonStringLiteral(fontSizePx) else {
            completion(false)
            return
        }
        let js = """
        (function(themeClass, fontStack, fontSizePx, maxWidth, docTitle) {
          var root = document.getElementById('md-root');
          if (!root) return false;
          document.documentElement.className = themeClass;
          document.documentElement.style.fontFamily = fontStack;
          document.body.style.fontFamily = fontStack;
          document.documentElement.style.fontSize = fontSizePx;
          document.body.style.fontSize = fontSizePx;
          root.style.maxWidth = maxWidth;
          if (docTitle) { document.title = docTitle; }
          return true;
        })(\(themeLit), \(fontLit), \(sizeLit), \(widthLit), \(titleLit));
        """
        webView.evaluateJavaScript(js) { result, error in
            let ok = (error == nil) && ((result as? Bool) == true || (result as? NSNumber)?.boolValue == true)
            Task { @MainActor in
                completion(ok)
            }
        }
    }

    /// Incrementally updates `#md-root` innerHTML + typography styles inside the persistent `WKWebView` shell,
    /// preserving scroll position, delegated DOM listeners (Copy/Look Up, task checkboxes, code copy), and active search highlights.
    fileprivate func applyBodyHTMLIncrementally(
        _ bodyHTML: String,
        style: MarkdownPreviewStyle,
        title: String,
        activeSearchQuery: String,
        completion: @escaping @MainActor (Bool) -> Void
    ) {
        guard let webView,
              let bodyLit = jsonStringLiteral(bodyHTML),
              let themeLit = jsonStringLiteral(style.themeClass),
              let fontLit = jsonStringLiteral(style.fontStack),
              let widthLit = jsonStringLiteral(style.maxWidthCSS),
              let titleLit = jsonStringLiteral(title),
              let queryLit = jsonStringLiteral(activeSearchQuery) else {
            completion(false)
            return
        }
        let fontSizePx = String(format: "%.1fpx", style.clampedFontSize)
        guard let sizeLit = jsonStringLiteral(fontSizePx) else {
            completion(false)
            return
        }
        let js = """
        (function(bodyHtml, themeClass, fontStack, fontSizePx, maxWidth, docTitle, searchQuery) {
          var root = document.getElementById('md-root');
          if (!root) return false;
          var prevScrollY = window.scrollY || 0;
          document.documentElement.className = themeClass;
          document.documentElement.style.fontFamily = fontStack;
          document.body.style.fontFamily = fontStack;
          document.documentElement.style.fontSize = fontSizePx;
          document.body.style.fontSize = fontSizePx;
          root.style.maxWidth = maxWidth;
          if (docTitle) { document.title = docTitle; }
          root.innerHTML = bodyHtml;
          var maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
          var targetY = Math.min(prevScrollY, maxScroll);
          if (Math.abs((window.scrollY || 0) - targetY) > 1) {
            window.scrollTo(0, targetY);
          }
          if (searchQuery && window.__tbSearch) {
            window.__tbSearch(searchQuery);
          }
          return true;
        })(\(bodyLit), \(themeLit), \(fontLit), \(sizeLit), \(widthLit), \(titleLit), \(queryLit));
        """
        webView.evaluateJavaScript(js) { result, error in
            let ok = (error == nil) && ((result as? Bool) == true || (result as? NSNumber)?.boolValue == true)
            Task { @MainActor in
                completion(ok)
            }
        }
    }

    func printCurrentDocument(html: String, baseURL: URL?, title: String) {
        Task { @MainActor in
            guard let data = await exportPaginatedPDF(html: html, baseURL: baseURL),
                  !data.isEmpty else { return }
            PDFPrintManager.printPDF(data: data, jobName: title)
        }
    }

    /// Static entry point for offscreen paginated PDF export (e.g. from Welcome screen).
    static func exportHTMLToPaginatedPDF(html: String, baseURL: URL?) async -> Data? {
        let loader = OffscreenMarkdownPDFExporter()
        return await loader.generatePaginatedPDF(html: html, baseURL: baseURL)
    }

    /// Exports a crisp, paginated US Letter multi-page PDF from rendered Markdown HTML
    /// (preserving LaTeX MathML, Mermaid SVGs, tables, alerts, and syntax highlighting).
    func exportPaginatedPDF(html: String, baseURL: URL?) async -> Data? {
        // Render asynchronously via WKWebView.pdf(configuration:) inside an offscreen print-ready
        // WKWebView so PDF always uses clean light print layout and NEVER triggers the macOS
        // synchronous NSPrintOperation / lockFocus hang on layer-backed WKWebViews.
        if let data = await Self.exportHTMLToPaginatedPDF(html: html, baseURL: baseURL) {
            return data
        }
        // Fallback to live webView createPDF sliced into US Letter pages
        guard let webView else { return nil }
        if let raw = try? await webView.pdf(configuration: WKPDFConfiguration()) {
            return await Task.detached(priority: .userInitiated) {
                Self.paginateVectorPDF(raw, blocks: [], headings: [], pageBackgroundRGB: (1, 1, 1))
            }.value
        }
        return nil
    }

    nonisolated struct PDFBlockMetric: Sendable {
        let top: Double
        let bottom: Double
        let isHeading: Bool
    }

    nonisolated struct PDFHeadingMetric: Sendable {
        let level: Int
        let title: String
        let top: Double
    }

    nonisolated static func computePageSlices(
        totalHeight: Double,
        sourcePageHeight: Double,
        blocks: [PDFBlockMetric],
        maxPages: Int = 500
    ) -> [(start: Double, end: Double)] {
        guard totalHeight > 0.5, sourcePageHeight > 1 else {
            return [(0, max(1, totalHeight))]
        }
        let sortedBlocks = blocks
            .filter { $0.bottom > $0.top && $0.top >= 0 && $0.top < totalHeight }
            .sorted { lhs, rhs in
                if lhs.top != rhs.top { return lhs.top < rhs.top }
                return lhs.bottom < rhs.bottom
            }

        var slices: [(start: Double, end: Double)] = []
        var cursor: Double = 0
        while cursor < totalHeight - 0.5 && slices.count < maxPages {
            let idealEnd = cursor + sourcePageHeight
            if idealEnd >= totalHeight - 0.5 {
                slices.append((cursor, totalHeight))
                break
            }

            let minEnd = cursor + sourcePageHeight * 0.55
            var chosenEnd = idealEnd

            // 1. Avoid orphan headings stranded in the bottom 14% of a page
            let orphanBandStart = max(minEnd, idealEnd - sourcePageHeight * 0.14)
            if let orphanHeading = sortedBlocks.first(where: {
                $0.isHeading && $0.top >= orphanBandStart && $0.top < idealEnd
            }) {
                chosenEnd = max(minEnd, orphanHeading.top - 4.0)
            } else {
                // 2. Avoid slicing through the middle of a short block (heading, code block, table row, diagram, paragraph)
                let straddling = sortedBlocks.filter {
                    $0.top < idealEnd && $0.bottom > idealEnd && ($0.bottom - $0.top) <= sourcePageHeight * 0.45
                }
                if let earliest = straddling.min(by: { $0.top < $1.top }), earliest.top >= minEnd {
                    chosenEnd = max(minEnd, earliest.top - 2.0)
                }
            }

            let minAdvance = min(16.0, totalHeight - cursor)
            let safeEnd = min(idealEnd, max(cursor + minAdvance, chosenEnd))
            slices.append((cursor, safeEnd))
            cursor = safeEnd
        }

        return slices.isEmpty ? [(0, totalHeight)] : slices
    }

    nonisolated static func paginateIfNeeded(_ rawPDFData: Data) -> Data {
        paginateVectorPDF(rawPDFData, blocks: [], headings: [], pageBackgroundRGB: (1, 1, 1))
    }

    nonisolated static func paginateVectorPDF(
        _ rawPDFData: Data,
        blocks: [PDFBlockMetric],
        headings: [PDFHeadingMetric],
        pageBackgroundRGB: (CGFloat, CGFloat, CGFloat)
    ) -> Data {
        guard let doc = PDFDocument(data: rawPDFData), doc.pageCount == 1,
              let singlePage = doc.page(at: 0) else {
            return rawPDFData
        }
        let bounds = singlePage.bounds(for: .mediaBox)
        let letterW: CGFloat = 612
        let letterH: CGFloat = 792
        let margin: CGFloat = 36
        let contentW = letterW - margin * 2
        let contentH = letterH - margin * 2

        guard bounds.width > 1, bounds.height > 1 else {
            return rawPDFData
        }

        let scale = contentW / bounds.width
        let sourcePageH = Double(contentH / scale)
        let slices = computePageSlices(
            totalHeight: Double(bounds.height),
            sourcePageHeight: sourcePageH,
            blocks: blocks
        )

        let outData = NSMutableData()
        var mediaBox = CGRect(x: 0, y: 0, width: letterW, height: letterH)
        guard let consumer = CGDataConsumer(data: outData as CFMutableData),
              let ctx = CGContext(consumer: consumer, mediaBox: &mediaBox, nil) else {
            return rawPDFData
        }

        let bgColor = CGColor(
            red: pageBackgroundRGB.0,
            green: pageBackgroundRGB.1,
            blue: pageBackgroundRGB.2,
            alpha: 1
        )

        for slice in slices {
            let sliceH = CGFloat(max(0.5, slice.end - slice.start))
            let scaledSliceH = min(contentH, sliceH * scale)

            ctx.beginPDFPage(nil)
            ctx.setFillColor(bgColor)
            ctx.fill(mediaBox)

            ctx.saveGState()
            let clipRect = CGRect(
                x: margin,
                y: letterH - margin - scaledSliceH,
                width: contentW,
                height: scaledSliceH
            )
            ctx.clip(to: clipRect)

            // PDF coordinates have origin at bottom-left:
            // source pdfY = bounds.maxY - slice.start must map to destY = letterH - margin
            let translateY = (letterH - margin) - (bounds.maxY - CGFloat(slice.start)) * scale
            ctx.translateBy(x: margin - bounds.minX * scale, y: translateY)
            ctx.scaleBy(x: scale, y: scale)
            singlePage.draw(with: .mediaBox, to: ctx)
            ctx.restoreGState()
            ctx.endPDFPage()
        }
        // Attach hierarchical PDF Table of Contents bookmarks matching Markdown headings directly via CoreGraphics
        if !headings.isEmpty, !slices.isEmpty {
            final class OutlineBuilderNode {
                let level: Int
                let title: String
                let pageNumber: Int // 1-indexed per kCGPDFOutlineDestination
                let destRect: CGRect
                var children: [OutlineBuilderNode] = []

                init(level: Int, title: String, pageNumber: Int, destRect: CGRect) {
                    self.level = level
                    self.title = title
                    self.pageNumber = pageNumber
                    self.destRect = destRect
                }

                func toDictionary() -> [String: Any] {
                    var dict: [String: Any] = [
                        kCGPDFOutlineTitle as String: title,
                        kCGPDFOutlineDestination as String: pageNumber,
                        kCGPDFOutlineDestinationRect as String: destRect.dictionaryRepresentation,
                    ]
                    if !children.isEmpty {
                        dict[kCGPDFOutlineChildren as String] = children.map { $0.toDictionary() }
                    }
                    return dict
                }
            }

            var topLevel: [OutlineBuilderNode] = []
            var stack: [OutlineBuilderNode] = []
            for heading in headings {
                let sliceIndex = slices.firstIndex(where: {
                    heading.top >= $0.start - 1.0 && heading.top < $0.end
                }) ?? max(0, slices.count - 1)
                let sliceStart = slices[sliceIndex].start
                let offsetInPage = CGFloat(max(0, heading.top - sliceStart)) * scale
                let destY = max(margin, min(letterH - margin - 20, (letterH - margin) - offsetInPage - 20))
                let node = OutlineBuilderNode(
                    level: heading.level,
                    title: heading.title,
                    pageNumber: sliceIndex + 1,
                    destRect: CGRect(x: margin, y: destY, width: contentW, height: 24)
                )
                while let last = stack.last, last.level >= heading.level {
                    stack.removeLast()
                }
                if let parent = stack.last {
                    parent.children.append(node)
                } else {
                    topLevel.append(node)
                }
                stack.append(node)
            }
            if !topLevel.isEmpty {
                let outlineDict: [String: Any] = [
                    kCGPDFOutlineChildren as String: topLevel.map { $0.toDictionary() }
                ]
                CGPDFContextSetOutline(ctx, outlineDict as CFDictionary)
            }
        }

        ctx.closePDF()
        return outData as Data
    }

    private func jsonStringLiteral(_ value: String) -> String? {
        guard let data = try? JSONEncoder().encode(value),
              var str = String(data: data, encoding: .utf8) else { return nil }
        if str.contains("\u{2028}") {
            str = str.replacingOccurrences(of: "\u{2028}", with: "\\u2028")
        }
        if str.contains("\u{2029}") {
            str = str.replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        }
        return str
    }
}

/// Offscreen `WKWebView` runner that renders print-mode Markdown HTML asynchronously via
/// `WKWebView.pdf(configuration:)` and slices it into clean, block-aware US Letter pages.
/// Never calls synchronous AppKit `NSPrintOperation.run()` on a layer-backed `WKWebView`,
/// eliminating main-thread hangs on macOS and iPadOS.
@MainActor
private final class OffscreenMarkdownPDFExporter: NSObject, WKNavigationDelegate {
    private static let renderWidthPt: CGFloat = 720

    private var webView: WKWebView?
    private var continuation: CheckedContinuation<Data?, Never>?
    private var timeoutTask: Task<Void, Never>?
    private var hasStartedFinishing = false

    func generatePaginatedPDF(html: String, baseURL: URL?) async -> Data? {
        let config = WKWebViewConfiguration()
        // Use a non-zero offscreen frame matching our print column density (720px -> scaled 0.75x onto 540pt US Letter)
        let wv = WKWebView(frame: CGRect(x: 0, y: 0, width: Self.renderWidthPt, height: 1000), configuration: config)
        wv.navigationDelegate = self
        self.webView = wv

        return await withCheckedContinuation { cont in
            self.continuation = cont
            wv.loadHTMLString(html, baseURL: nil)

            // Safety timeout (8s) in case a slow remote image stalls navigation
            self.timeoutTask = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: 8_000_000_000)
                guard let self, !self.hasStartedFinishing else { return }
                self.beginAsyncPDFCapture()
            }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !hasStartedFinishing else { return }
        beginAsyncPDFCapture()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        finishWith(nil)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        finishWith(nil)
    }

    private func beginAsyncPDFCapture() {
        guard !hasStartedFinishing, continuation != nil, let wv = webView else { return }
        hasStartedFinishing = true
        timeoutTask?.cancel()
        timeoutTask = nil

        Task { @MainActor [weak self] in
            guard let self else { return }

            // 1. Apply clean print layout overrides (remove screen toolbar padding, hide interactive chrome),
            //    wait briefly for images/fonts (capped at 1.2s), and measure layout height + block break metrics.
            let measureJS = """
            (function() {
              try {
                var style = document.createElement('style');
                style.textContent = 'html, body { height: auto !important; min-height: 0 !important; margin: 0 !important; padding: 0 !important; } '
                  + '.md-article { max-width: 100% !important; padding: 2px 4px 12px 4px !important; margin: 0 !important; } '
                  + '.md-copy-btn, .md-heading-anchor { display: none !important; }';
                document.head.appendChild(style);
              } catch (e) {}
              var root = document.getElementById('md-root') || document.body;
              var totalH = Math.max(
                document.documentElement ? document.documentElement.scrollHeight : 0,
                document.body ? document.body.scrollHeight : 0,
                root ? Math.ceil(root.getBoundingClientRect().bottom) : 0,
                100
              );
              var blocks = [];
              var nodes = root ? root.querySelectorAll(':scope > *, li, tr') : [];
              for (var i = 0; i < nodes.length; i++) {
                var el = nodes[i];
                var r = el.getBoundingClientRect();
                if (r.height > 1 && r.bottom > 0) {
                  var tag = el.tagName ? el.tagName.toUpperCase() : '';
                  var isH = (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'H5' || tag === 'H6');
                  blocks.push([r.top + window.scrollY, r.bottom + window.scrollY, isH ? 1 : 0]);
                }
              }
              var headings = [];
              var hNodes = root ? root.querySelectorAll('h1, h2, h3, h4, h5, h6') : [];
              for (var j = 0; j < hNodes.length; j++) {
                var h = hNodes[j];
                var hr = h.getBoundingClientRect();
                var lvl = parseInt(h.tagName.substring(1), 10) || 1;
                var txt = (h.textContent || '').replace(/\\s+/g, ' ').trim();
                if (txt) headings.push([lvl, txt, hr.top + window.scrollY]);
              }
              var isWarm = document.documentElement && document.documentElement.classList.contains('theme-warm');
              return { height: totalH, blocks: blocks, headings: headings, isWarm: !!isWarm };
            })()
            """

            // Brief settle for WebKit layout, MathML metrics, and inline SVGs
            try? await Task.sleep(nanoseconds: 140_000_000)

            var docHeight: CGFloat = 1000
            var blocks: [MarkdownWebViewController.PDFBlockMetric] = []
            var headings: [MarkdownWebViewController.PDFHeadingMetric] = []
            var isWarm = false

            if let rawMetrics = try? await wv.evaluateJavaScript(measureJS) as? [String: Any] {
                if let h = rawMetrics["height"] as? Double, h.isFinite, h > 1 {
                    docHeight = CGFloat(min(h, 200_000))
                } else if let hNum = rawMetrics["height"] as? NSNumber {
                    docHeight = CGFloat(min(max(1, hNum.doubleValue), 200_000))
                }
                if let rawBlocks = rawMetrics["blocks"] as? [[Any]] {
                    blocks.reserveCapacity(rawBlocks.count)
                    for entry in rawBlocks where entry.count >= 3 {
                        if let t = (entry[0] as? NSNumber)?.doubleValue,
                           let b = (entry[1] as? NSNumber)?.doubleValue {
                            let isH = ((entry[2] as? NSNumber)?.intValue ?? 0) != 0
                            blocks.append(.init(top: t, bottom: b, isHeading: isH))
                        }
                    }
                }
                if let rawHeadings = rawMetrics["headings"] as? [[Any]] {
                    headings.reserveCapacity(rawHeadings.count)
                    for entry in rawHeadings where entry.count >= 3 {
                        if let lvl = (entry[0] as? NSNumber)?.intValue,
                           let title = entry[1] as? String,
                           let top = (entry[2] as? NSNumber)?.doubleValue {
                            headings.append(.init(level: lvl, title: title, top: top))
                        }
                    }
                }
                isWarm = (rawMetrics["isWarm"] as? Bool) ?? false
            }

            // 2. Capture full-document crisp vector PDF asynchronously in WebContent process
            let pdfConfig = WKPDFConfiguration()
            pdfConfig.rect = CGRect(x: 0, y: 0, width: Self.renderWidthPt, height: max(1, ceil(docHeight)))

            guard let rawPDF = try? await wv.pdf(configuration: pdfConfig), !rawPDF.isEmpty else {
                self.finishWith(nil)
                return
            }

            // 3. Slice into clean US Letter pages + attach heading outline off the main thread
            let bgRGB: (CGFloat, CGFloat, CGFloat) = isWarm
                ? (250.0 / 255.0, 246.0 / 255.0, 237.0 / 255.0)
                : (1.0, 1.0, 1.0)
            let capturedBlocks = blocks
            let capturedHeadings = headings
            let paginated = await Task.detached(priority: .userInitiated) {
                MarkdownWebViewController.paginateVectorPDF(
                    rawPDF,
                    blocks: capturedBlocks,
                    headings: capturedHeadings,
                    pageBackgroundRGB: bgRGB
                )
            }.value

            self.finishWith(paginated)
        }
    }

    private func finishWith(_ data: Data?) {
        timeoutTask?.cancel()
        timeoutTask = nil
        let cont = continuation
        continuation = nil
        if let wv = webView {
            wv.stopLoading()
            wv.navigationDelegate = nil
            wv.loadHTMLString("", baseURL: nil)
        }
        webView = nil
        cont?.resume(returning: data)
    }
}

@MainActor
final class MarkdownEditorController {
    #if os(macOS)
    weak var textView: NSTextView?
    weak var scrollView: NSScrollView?
    #else
    weak var textView: UITextView?
    #endif
    var isProgrammaticScroll = false
    var shouldFocusOnAttach = false

    func requestFocus() {
        #if os(macOS)
        if let tv = textView, let win = tv.window {
            shouldFocusOnAttach = false
            win.makeFirstResponder(tv)
        } else {
            shouldFocusOnAttach = true
        }
        #else
        if let tv = textView, tv.window != nil {
            shouldFocusOnAttach = false
            tv.becomeFirstResponder()
        } else {
            shouldFocusOnAttach = true
        }
        #endif
    }

    func consumePendingFocusIfNeeded() {
        guard shouldFocusOnAttach else { return }
        #if os(macOS)
        guard let tv = textView else { return }
        shouldFocusOnAttach = false
        DispatchQueue.main.async { [weak tv] in
            guard let tv, let win = tv.window else { return }
            win.makeFirstResponder(tv)
        }
        #else
        guard let tv = textView else { return }
        shouldFocusOnAttach = false
        DispatchQueue.main.async { [weak tv] in
            tv?.becomeFirstResponder()
        }
        #endif
    }

    func resignFocus() {
        shouldFocusOnAttach = false
        #if os(macOS)
        if let tv = textView, let win = tv.window, win.firstResponder === tv {
            win.makeFirstResponder(nil)
        }
        #else
        textView?.resignFirstResponder()
        #endif
    }

    func applySnippet(_ snippet: MarkdownFormatSnippet) {
        #if os(macOS)
        guard let tv = textView else { return }
        let range = tv.selectedRange()
        let nsStr = tv.string as NSString
        let selected = (range.location != NSNotFound && range.location + range.length <= nsStr.length)
            ? nsStr.substring(with: range)
            : ""
        let (replacement, cursorOff) = snippet.apply(to: selected)
        if tv.shouldChangeText(in: range, replacementString: replacement) {
            tv.replaceCharacters(in: range, with: replacement)
            tv.didChangeText()
            let newLoc = min(range.location + cursorOff, (tv.string as NSString).length)
            tv.setSelectedRange(NSRange(location: newLoc, length: 0))
            tv.window?.makeFirstResponder(tv)
        }
        #else
        guard let tv = textView else { return }
        let range = tv.selectedRange
        let nsStr = (tv.text ?? "") as NSString
        let selected = (range.location != NSNotFound && range.location + range.length <= nsStr.length)
            ? nsStr.substring(with: range)
            : ""
        let (replacement, cursorOff) = snippet.apply(to: selected)
        let updated = nsStr.replacingCharacters(in: range, with: replacement)
        tv.text = updated
        let newLoc = min(range.location + cursorOff, (updated as NSString).length)
        tv.selectedRange = NSRange(location: newLoc, length: 0)
        tv.delegate?.textViewDidChange?(tv)
        #endif
    }

    func scrollToRatio(_ ratio: Double) {
        let clamped = min(max(ratio, 0), 1)
        isProgrammaticScroll = true
        #if os(macOS)
        if let sv = scrollView, let docView = sv.documentView {
            let maxY = max(0, docView.bounds.height - sv.contentView.bounds.height)
            sv.contentView.scroll(to: NSPoint(x: 0, y: CGFloat(clamped) * maxY))
            sv.reflectScrolledClipView(sv.contentView)
        }
        #else
        if let tv = textView {
            let maxY = max(0, tv.contentSize.height - tv.bounds.height)
            tv.setContentOffset(CGPoint(x: 0, y: CGFloat(clamped) * maxY), animated: false)
        }
        #endif
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self] in
            self?.isProgrammaticScroll = false
        }
    }
}

// MARK: - Weak WKScriptMessageHandler Proxy (Prevents Retain Cycles)

private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: (any WKScriptMessageHandler)?

    init(target: any WKScriptMessageHandler) {
        self.target = target
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

// MARK: - Cross-Platform WKWebView Preview Wrapper

#if os(macOS)
private final class MarkdownDroppableWKWebView: WKWebView {
    var onDropFileURLs: (([URL], Int) -> Void)?
    var onFileDragHover: ((Bool) -> Void)?

    override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation {
        let allFiles = ExternalFileDrop.extractFileURLs(from: sender.draggingPasteboard)
        if !allFiles.isEmpty {
            let supported = ExternalFileDrop.extractSupportedDocumentURLs(from: sender.draggingPasteboard)
            onFileDragHover?(!supported.isEmpty)
            return supported.isEmpty ? [] : .copy
        }
        return super.draggingEntered(sender)
    }

    override func draggingUpdated(_ sender: any NSDraggingInfo) -> NSDragOperation {
        let allFiles = ExternalFileDrop.extractFileURLs(from: sender.draggingPasteboard)
        if !allFiles.isEmpty {
            let supported = ExternalFileDrop.extractSupportedDocumentURLs(from: sender.draggingPasteboard)
            onFileDragHover?(!supported.isEmpty)
            return supported.isEmpty ? [] : .copy
        }
        return super.draggingUpdated(sender)
    }

    override func draggingExited(_ sender: (any NSDraggingInfo)?) {
        onFileDragHover?(false)
        super.draggingExited(sender)
    }

    override func draggingEnded(_ sender: any NSDraggingInfo) {
        onFileDragHover?(false)
        super.draggingEnded(sender)
    }

    override func prepareForDragOperation(_ sender: any NSDraggingInfo) -> Bool {
        let allFiles = ExternalFileDrop.extractFileURLs(from: sender.draggingPasteboard)
        if !allFiles.isEmpty {
            return !ExternalFileDrop.extractSupportedDocumentURLs(from: sender.draggingPasteboard).isEmpty
        }
        return super.prepareForDragOperation(sender)
    }

    override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
        let allFiles = ExternalFileDrop.extractFileURLs(from: sender.draggingPasteboard)
        if !allFiles.isEmpty {
            onFileDragHover?(false)
            let supported = ExternalFileDrop.extractSupportedDocumentURLs(from: sender.draggingPasteboard)
            let unsupported = max(0, allFiles.count - supported.count)
            onDropFileURLs?(supported, unsupported)
            return !supported.isEmpty
        }
        return super.performDragOperation(sender)
    }
}

private struct MarkdownWebPreview: NSViewRepresentable {
    let bodyHTML: String
    let bodyVersion: Int
    let shellHTML: String
    let shellReloadVersion: Int
    let style: MarkdownPreviewStyle
    let title: String
    let activeSearchQuery: String
    let baseURL: URL?
    let controller: MarkdownWebViewController

    func makeCoordinator() -> Coordinator {
        Coordinator(controller: controller)
    }

    func makeNSView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        let userContent = WKUserContentController()
        userContent.add(WeakScriptMessageHandler(target: context.coordinator), name: "tissueMarkdown")
        config.userContentController = userContent
        let webView = MarkdownDroppableWKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.setValue(false, forKey: "drawsBackground")
        webView.registerForDraggedTypes([.fileURL])
        wireDropCallbacks(on: webView)
        controller.webView = webView
        if bodyVersion > 0 {
            let initialHTML = context.coordinator.fallbackFullHTML(
                bodyHTML: bodyHTML,
                style: style,
                title: title,
                baseURL: baseURL
            )
            context.coordinator.beginShellLoad(
                webView: webView,
                html: initialHTML,
                baseURL: baseURL,
                shellReloadVersion: shellReloadVersion,
                bodyVersion: bodyVersion,
                style: style,
                title: title
            )
        }
        return webView
    }

    func updateNSView(_ webView: WKWebView, context: Context) {
        controller.webView = webView
        if let droppable = webView as? MarkdownDroppableWKWebView {
            wireDropCallbacks(on: droppable)
        }
        context.coordinator.sync(
            webView: webView,
            bodyHTML: bodyHTML,
            bodyVersion: bodyVersion,
            shellHTML: shellHTML,
            shellReloadVersion: shellReloadVersion,
            style: style,
            title: title,
            activeSearchQuery: activeSearchQuery,
            baseURL: baseURL
        )
    }

    private func wireDropCallbacks(on webView: MarkdownDroppableWKWebView) {
        webView.onFileDragHover = { [weak controller] hovering in
            controller?.onFileDragHover?(hovering)
        }
        webView.onDropFileURLs = { [weak controller] urls, unsupported in
            let payloads = urls.compactMap { url -> DroppedFilePayload? in
                guard let kind = ExternalFileDrop.classify(url: url) else { return nil }
                return DroppedFilePayload(kind: kind, url: url, imageData: nil, isTemporaryCopy: false)
            }
            controller?.onDropFilePayloads?(payloads, unsupported)
        }
    }

    static func dismantleNSView(_ nsView: WKWebView, coordinator: Coordinator) {
        coordinator.controller.onFileDragHover?(false)
        nsView.stopLoading()
        nsView.configuration.userContentController.removeScriptMessageHandler(forName: "tissueMarkdown")
        nsView.navigationDelegate = nil
        nsView.loadHTMLString("", baseURL: nil)
        if coordinator.controller.webView === nsView {
            coordinator.controller.webView = nil
        }
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        struct PendingUpdate {
            let bodyHTML: String
            let bodyVersion: Int
            let style: MarkdownPreviewStyle
            let title: String
            let activeSearchQuery: String
            let baseURL: URL?
        }

        let controller: MarkdownWebViewController
        var isShellLoaded: Bool = false
        var hasRequestedShellLoad: Bool = false
        var lastShellReloadVersion: Int = -1
        var lastLoadedBaseURL: URL? = nil
        var lastAppliedBodyVersion: Int = -1
        var lastAppliedStyle: MarkdownPreviewStyle? = nil
        var lastAppliedTitle: String = ""
        var pendingRestoreScrollY: Double = 0
        var pendingUpdate: PendingUpdate? = nil

        init(controller: MarkdownWebViewController) {
            self.controller = controller
        }

        func beginShellLoad(
            webView: WKWebView,
            html: String,
            baseURL: URL?,
            shellReloadVersion: Int,
            bodyVersion: Int,
            style: MarkdownPreviewStyle,
            title: String
        ) {
            isShellLoaded = false
            hasRequestedShellLoad = true
            lastShellReloadVersion = shellReloadVersion
            lastLoadedBaseURL = baseURL
            lastAppliedBodyVersion = bodyVersion
            lastAppliedStyle = style
            lastAppliedTitle = title
            pendingUpdate = nil
            webView.loadHTMLString(html, baseURL: nil)
        }

        func fallbackFullHTML(bodyHTML: String, style: MarkdownPreviewStyle, title: String, baseURL: URL?) -> String {
            let opts = MarkdownRenderOptions(
                isDarkMode: style.isDarkMode,
                warmPaper: style.warmPaper,
                fontSize: style.fontSize,
                fontFamily: style.fontFamily,
                pageWidth: style.pageWidth,
                baseDirectoryURL: baseURL,
                embeddedAssets: nil,
                interactive: true,
                title: title
            )
            return MarkdownDocumentEngine.wrapInHTMLDocument(bodyHTML: bodyHTML, options: opts)
        }

        func sync(
            webView: WKWebView,
            bodyHTML: String,
            bodyVersion: Int,
            shellHTML: String,
            shellReloadVersion: Int,
            style: MarkdownPreviewStyle,
            title: String,
            activeSearchQuery: String,
            baseURL: URL?
        ) {
            guard bodyVersion > 0 else { return }

            let needsFullShellReload = !hasRequestedShellLoad
                || lastShellReloadVersion != shellReloadVersion
                || lastLoadedBaseURL != baseURL

            if needsFullShellReload {
                let htmlToLoad = fallbackFullHTML(bodyHTML: bodyHTML, style: style, title: title, baseURL: baseURL)
                let shouldPreserveScroll = hasRequestedShellLoad && lastLoadedBaseURL == baseURL && lastShellReloadVersion == shellReloadVersion
                if shouldPreserveScroll {
                    controller.captureScrollPosition { [weak self, weak webView] savedY in
                        guard let self, let webView else { return }
                        self.pendingRestoreScrollY = savedY
                        self.beginShellLoad(
                            webView: webView,
                            html: htmlToLoad,
                            baseURL: baseURL,
                            shellReloadVersion: shellReloadVersion,
                            bodyVersion: bodyVersion,
                            style: style,
                            title: title
                        )
                    }
                } else {
                    pendingRestoreScrollY = 0
                    beginShellLoad(
                        webView: webView,
                        html: htmlToLoad,
                        baseURL: baseURL,
                        shellReloadVersion: shellReloadVersion,
                        bodyVersion: bodyVersion,
                        style: style,
                        title: title
                    )
                }
                return
            }

            let bodyChanged = (lastAppliedBodyVersion != bodyVersion)
            let styleOrTitleChanged = (lastAppliedStyle != style || lastAppliedTitle != title)
            guard bodyChanged || styleOrTitleChanged else { return }

            if !isShellLoaded {
                pendingUpdate = PendingUpdate(
                    bodyHTML: bodyHTML,
                    bodyVersion: bodyVersion,
                    style: style,
                    title: title,
                    activeSearchQuery: activeSearchQuery,
                    baseURL: baseURL
                )
                return
            }

            lastAppliedBodyVersion = bodyVersion
            lastAppliedStyle = style
            lastAppliedTitle = title

            if bodyChanged {
                controller.applyBodyHTMLIncrementally(
                    bodyHTML,
                    style: style,
                    title: title,
                    activeSearchQuery: activeSearchQuery
                ) { [weak self, weak webView] ok in
                    guard !ok, let self, let webView else { return }
                    let full = self.fallbackFullHTML(bodyHTML: bodyHTML, style: style, title: title, baseURL: baseURL)
                    self.controller.captureScrollPosition { [weak self, weak webView] savedY in
                        guard let self, let webView else { return }
                        self.pendingRestoreScrollY = savedY
                        self.beginShellLoad(
                            webView: webView,
                            html: full,
                            baseURL: baseURL,
                            shellReloadVersion: shellReloadVersion,
                            bodyVersion: bodyVersion,
                            style: style,
                            title: title
                        )
                    }
                }
            } else {
                controller.applyStyleIncrementally(style, title: title) { [weak self, weak webView] ok in
                    guard !ok, let self, let webView else { return }
                    let full = self.fallbackFullHTML(bodyHTML: bodyHTML, style: style, title: title, baseURL: baseURL)
                    self.controller.captureScrollPosition { [weak self, weak webView] savedY in
                        guard let self, let webView else { return }
                        self.pendingRestoreScrollY = savedY
                        self.beginShellLoad(
                            webView: webView,
                            html: full,
                            baseURL: baseURL,
                            shellReloadVersion: shellReloadVersion,
                            bodyVersion: bodyVersion,
                            style: style,
                            title: title
                        )
                    }
                }
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            isShellLoaded = true
            if let pending = pendingUpdate {
                pendingUpdate = nil
                lastAppliedBodyVersion = pending.bodyVersion
                lastAppliedStyle = pending.style
                lastAppliedTitle = pending.title
                controller.applyBodyHTMLIncrementally(
                    pending.bodyHTML,
                    style: pending.style,
                    title: pending.title,
                    activeSearchQuery: pending.activeSearchQuery
                ) { _ in }
            }
            if let initial = controller.pendingInitialRestore {
                controller.pendingInitialRestore = nil
                pendingRestoreScrollY = 0
                controller.restoreInitialLocation(initial)
            } else if pendingRestoreScrollY > 0 {
                let y = pendingRestoreScrollY
                pendingRestoreScrollY = 0
                controller.restoreScrollPosition(y)
            }
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
        ) {
            if let url = navigationAction.request.url {
                if navigationAction.navigationType == .linkActivated,
                   let scheme = url.scheme?.lowercased(),
                   (scheme == "http" || scheme == "https" || scheme == "mailto") {
                    NSWorkspace.shared.open(url)
                    decisionHandler(.cancel)
                    return
                }
                if url.isFileURL,
                   ExternalFileDrop.documentExtensions.contains(url.pathExtension.lowercased()),
                   let kind = ExternalFileDrop.classify(url: url) {
                    let payload = DroppedFilePayload(kind: kind, url: url.standardizedFileURL, imageData: nil, isTemporaryCopy: false)
                    controller.onDropFilePayloads?([payload], 0)
                    decisionHandler(.cancel)
                    return
                }
            }
            decisionHandler(.allow)
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let dict = message.body as? [String: Any],
                  let type = dict["type"] as? String else { return }
            switch type {
            case "toggleTask":
                if let line = dict["line"] as? Int { controller.onToggleTask?(line) }
            case "copyCode":
                if let idx = dict["index"] as? Int { controller.onCopyCode?(idx) }
            case "activeHeading":
                if let id = dict["id"] as? String { controller.onActiveHeading?(id) }
            case "headingNavigated":
                if let id = dict["id"] as? String { controller.onHeadingNavigated?(id) }
            case "scrollRatio":
                if let ratio = (dict["ratio"] as? NSNumber)?.doubleValue {
                    let scrollY = (dict["scrollY"] as? NSNumber)?.doubleValue ?? 0
                    let maxScroll = (dict["maxScroll"] as? NSNumber)?.doubleValue ?? 0
                    controller.lastScrollY = scrollY
                    controller.onScrollRatio?(ratio)
                    controller.onScrollPosition?(ratio, scrollY, maxScroll)
                }
            case "searchResult":
                let total = dict["total"] as? Int ?? 0
                let current = dict["current"] as? Int ?? 0
                controller.onSearchResult?(current, total)
            case "doubleClickPreview":
                controller.onDoubleClickPreview?()
            case "textSelection":
                if let text = dict["text"] as? String,
                   let x = (dict["x"] as? NSNumber)?.doubleValue,
                   let top = (dict["top"] as? NSNumber)?.doubleValue,
                   let bottom = (dict["bottom"] as? NSNumber)?.doubleValue {
                    controller.onTextSelection?(text, CGFloat(x), CGFloat(top), CGFloat(bottom))
                }
            case "clearSelection":
                controller.onClearSelection?()
            default:
                break
            }
        }
    }
}
#else
private struct MarkdownWebPreview: UIViewRepresentable {
    let bodyHTML: String
    let bodyVersion: Int
    let shellHTML: String
    let shellReloadVersion: Int
    let style: MarkdownPreviewStyle
    let title: String
    let activeSearchQuery: String
    let baseURL: URL?
    let controller: MarkdownWebViewController

    func makeCoordinator() -> Coordinator {
        Coordinator(controller: controller)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        let userContent = WKUserContentController()
        userContent.add(WeakScriptMessageHandler(target: context.coordinator), name: "tissueMarkdown")
        config.userContentController = userContent
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.addInteraction(UIDropInteraction(delegate: context.coordinator))
        controller.webView = webView
        if bodyVersion > 0 {
            let initialHTML = context.coordinator.fallbackFullHTML(
                bodyHTML: bodyHTML,
                style: style,
                title: title,
                baseURL: baseURL
            )
            context.coordinator.beginShellLoad(
                webView: webView,
                html: initialHTML,
                baseURL: baseURL,
                shellReloadVersion: shellReloadVersion,
                bodyVersion: bodyVersion,
                style: style,
                title: title
            )
        }
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        controller.webView = webView
        context.coordinator.sync(
            webView: webView,
            bodyHTML: bodyHTML,
            bodyVersion: bodyVersion,
            shellHTML: shellHTML,
            shellReloadVersion: shellReloadVersion,
            style: style,
            title: title,
            activeSearchQuery: activeSearchQuery,
            baseURL: baseURL
        )
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        uiView.stopLoading()
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "tissueMarkdown")
        uiView.navigationDelegate = nil
        uiView.loadHTMLString("", baseURL: nil)
        if coordinator.controller.webView === uiView {
            coordinator.controller.webView = nil
        }
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler, UIDropInteractionDelegate {
        struct PendingUpdate {
            let bodyHTML: String
            let bodyVersion: Int
            let style: MarkdownPreviewStyle
            let title: String
            let activeSearchQuery: String
            let baseURL: URL?
        }

        let controller: MarkdownWebViewController
        var isShellLoaded: Bool = false
        var hasRequestedShellLoad: Bool = false
        var lastShellReloadVersion: Int = -1
        var lastLoadedBaseURL: URL? = nil
        var lastAppliedBodyVersion: Int = -1
        var lastAppliedStyle: MarkdownPreviewStyle? = nil
        var lastAppliedTitle: String = ""
        var pendingRestoreScrollY: Double = 0
        var pendingUpdate: PendingUpdate? = nil

        init(controller: MarkdownWebViewController) {
            self.controller = controller
        }

        func beginShellLoad(
            webView: WKWebView,
            html: String,
            baseURL: URL?,
            shellReloadVersion: Int,
            bodyVersion: Int,
            style: MarkdownPreviewStyle,
            title: String
        ) {
            isShellLoaded = false
            hasRequestedShellLoad = true
            lastShellReloadVersion = shellReloadVersion
            lastLoadedBaseURL = baseURL
            lastAppliedBodyVersion = bodyVersion
            lastAppliedStyle = style
            lastAppliedTitle = title
            pendingUpdate = nil
            webView.loadHTMLString(html, baseURL: nil)
        }

        func fallbackFullHTML(bodyHTML: String, style: MarkdownPreviewStyle, title: String, baseURL: URL?) -> String {
            let opts = MarkdownRenderOptions(
                isDarkMode: style.isDarkMode,
                warmPaper: style.warmPaper,
                fontSize: style.fontSize,
                fontFamily: style.fontFamily,
                pageWidth: style.pageWidth,
                baseDirectoryURL: baseURL,
                embeddedAssets: nil,
                interactive: true,
                title: title
            )
            return MarkdownDocumentEngine.wrapInHTMLDocument(bodyHTML: bodyHTML, options: opts)
        }

        func sync(
            webView: WKWebView,
            bodyHTML: String,
            bodyVersion: Int,
            shellHTML: String,
            shellReloadVersion: Int,
            style: MarkdownPreviewStyle,
            title: String,
            activeSearchQuery: String,
            baseURL: URL?
        ) {
            guard bodyVersion > 0 else { return }

            let needsFullShellReload = !hasRequestedShellLoad
                || lastShellReloadVersion != shellReloadVersion
                || lastLoadedBaseURL != baseURL

            if needsFullShellReload {
                let htmlToLoad = fallbackFullHTML(bodyHTML: bodyHTML, style: style, title: title, baseURL: baseURL)
                let shouldPreserveScroll = hasRequestedShellLoad && lastLoadedBaseURL == baseURL && lastShellReloadVersion == shellReloadVersion
                if shouldPreserveScroll {
                    controller.captureScrollPosition { [weak self, weak webView] savedY in
                        guard let self, let webView else { return }
                        self.pendingRestoreScrollY = savedY
                        self.beginShellLoad(
                            webView: webView,
                            html: htmlToLoad,
                            baseURL: baseURL,
                            shellReloadVersion: shellReloadVersion,
                            bodyVersion: bodyVersion,
                            style: style,
                            title: title
                        )
                    }
                } else {
                    pendingRestoreScrollY = 0
                    beginShellLoad(
                        webView: webView,
                        html: htmlToLoad,
                        baseURL: baseURL,
                        shellReloadVersion: shellReloadVersion,
                        bodyVersion: bodyVersion,
                        style: style,
                        title: title
                    )
                }
                return
            }

            let bodyChanged = (lastAppliedBodyVersion != bodyVersion)
            let styleOrTitleChanged = (lastAppliedStyle != style || lastAppliedTitle != title)
            guard bodyChanged || styleOrTitleChanged else { return }

            if !isShellLoaded {
                pendingUpdate = PendingUpdate(
                    bodyHTML: bodyHTML,
                    bodyVersion: bodyVersion,
                    style: style,
                    title: title,
                    activeSearchQuery: activeSearchQuery,
                    baseURL: baseURL
                )
                return
            }

            lastAppliedBodyVersion = bodyVersion
            lastAppliedStyle = style
            lastAppliedTitle = title

            if bodyChanged {
                controller.applyBodyHTMLIncrementally(
                    bodyHTML,
                    style: style,
                    title: title,
                    activeSearchQuery: activeSearchQuery
                ) { [weak self, weak webView] ok in
                    guard !ok, let self, let webView else { return }
                    let full = self.fallbackFullHTML(bodyHTML: bodyHTML, style: style, title: title, baseURL: baseURL)
                    self.controller.captureScrollPosition { [weak self, weak webView] savedY in
                        guard let self, let webView else { return }
                        self.pendingRestoreScrollY = savedY
                        self.beginShellLoad(
                            webView: webView,
                            html: full,
                            baseURL: baseURL,
                            shellReloadVersion: shellReloadVersion,
                            bodyVersion: bodyVersion,
                            style: style,
                            title: title
                        )
                    }
                }
            } else {
                controller.applyStyleIncrementally(style, title: title) { [weak self, weak webView] ok in
                    guard !ok, let self, let webView else { return }
                    let full = self.fallbackFullHTML(bodyHTML: bodyHTML, style: style, title: title, baseURL: baseURL)
                    self.controller.captureScrollPosition { [weak self, weak webView] savedY in
                        guard let self, let webView else { return }
                        self.pendingRestoreScrollY = savedY
                        self.beginShellLoad(
                            webView: webView,
                            html: full,
                            baseURL: baseURL,
                            shellReloadVersion: shellReloadVersion,
                            bodyVersion: bodyVersion,
                            style: style,
                            title: title
                        )
                    }
                }
            }
        }

        func dropInteraction(_ interaction: UIDropInteraction, canHandle session: any UIDropSession) -> Bool {
            ExternalFileDrop.hasSupportedDocumentProvider(session.items.map(\.itemProvider))
        }

        func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnter session: any UIDropSession) {
            controller.onFileDragHover?(true)
        }

        func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: any UIDropSession) -> UIDropProposal {
            UIDropProposal(operation: .copy)
        }

        func dropInteraction(_ interaction: UIDropInteraction, sessionDidExit session: any UIDropSession) {
            controller.onFileDragHover?(false)
        }

        func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnd session: any UIDropSession) {
            controller.onFileDragHover?(false)
        }

        func dropInteraction(_ interaction: UIDropInteraction, performDrop session: any UIDropSession) {
            controller.onFileDragHover?(false)
            let providers = session.items.map(\.itemProvider)
            _ = ExternalFileDrop.loadDroppedFiles(from: providers, allowImages: false) { [weak controller] payloads, unsupported in
                controller?.onDropFilePayloads?(payloads, unsupported)
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            isShellLoaded = true
            if let pending = pendingUpdate {
                pendingUpdate = nil
                lastAppliedBodyVersion = pending.bodyVersion
                lastAppliedStyle = pending.style
                lastAppliedTitle = pending.title
                controller.applyBodyHTMLIncrementally(
                    pending.bodyHTML,
                    style: pending.style,
                    title: pending.title,
                    activeSearchQuery: pending.activeSearchQuery
                ) { _ in }
            }
            if let initial = controller.pendingInitialRestore {
                controller.pendingInitialRestore = nil
                pendingRestoreScrollY = 0
                controller.restoreInitialLocation(initial)
            } else if pendingRestoreScrollY > 0 {
                let y = pendingRestoreScrollY
                pendingRestoreScrollY = 0
                controller.restoreScrollPosition(y)
            }
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
        ) {
            if navigationAction.navigationType == .linkActivated, let url = navigationAction.request.url {
                if let scheme = url.scheme?.lowercased(), (scheme == "http" || scheme == "https" || scheme == "mailto") {
                    UIApplication.shared.open(url)
                    decisionHandler(.cancel)
                    return
                }
            }
            decisionHandler(.allow)
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let dict = message.body as? [String: Any],
                  let type = dict["type"] as? String else { return }
            switch type {
            case "toggleTask":
                if let line = dict["line"] as? Int { controller.onToggleTask?(line) }
            case "copyCode":
                if let idx = dict["index"] as? Int { controller.onCopyCode?(idx) }
            case "activeHeading":
                if let id = dict["id"] as? String { controller.onActiveHeading?(id) }
            case "headingNavigated":
                if let id = dict["id"] as? String { controller.onHeadingNavigated?(id) }
            case "scrollRatio":
                if let ratio = (dict["ratio"] as? NSNumber)?.doubleValue {
                    let scrollY = (dict["scrollY"] as? NSNumber)?.doubleValue ?? 0
                    let maxScroll = (dict["maxScroll"] as? NSNumber)?.doubleValue ?? 0
                    controller.lastScrollY = scrollY
                    controller.onScrollRatio?(ratio)
                    controller.onScrollPosition?(ratio, scrollY, maxScroll)
                }
            case "searchResult":
                let total = dict["total"] as? Int ?? 0
                let current = dict["current"] as? Int ?? 0
                controller.onSearchResult?(current, total)
            case "doubleClickPreview":
                controller.onDoubleClickPreview?()
            case "textSelection":
                if let text = dict["text"] as? String,
                   let x = (dict["x"] as? NSNumber)?.doubleValue,
                   let top = (dict["top"] as? NSNumber)?.doubleValue,
                   let bottom = (dict["bottom"] as? NSNumber)?.doubleValue {
                    controller.onTextSelection?(text, CGFloat(x), CGFloat(top), CGFloat(bottom))
                }
            case "clearSelection":
                controller.onClearSelection?()
            default:
                break
            }
        }
    }
}
#endif

// MARK: - Cross-Platform Monospace Markdown Code Editor

private struct EditorThemeSignature: Equatable {
    let isDarkMode: Bool
    let warmPaper: Bool
    let fontSize: Double
}

#if os(macOS)
private final class MarkdownNSTextView: NSTextView {
    var onEscapeKey: (() -> Bool)?
    var onDropFileURLs: (([URL], Int) -> Void)?
    var onFileDragHover: ((Bool) -> Void)?

    override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation {
        let allFiles = ExternalFileDrop.extractFileURLs(from: sender.draggingPasteboard)
        if !allFiles.isEmpty {
            let supported = ExternalFileDrop.extractSupportedDocumentURLs(from: sender.draggingPasteboard)
            if !supported.isEmpty {
                onFileDragHover?(true)
                return .copy
            }
            return []
        }
        return super.draggingEntered(sender)
    }

    override func draggingUpdated(_ sender: any NSDraggingInfo) -> NSDragOperation {
        let allFiles = ExternalFileDrop.extractFileURLs(from: sender.draggingPasteboard)
        if !allFiles.isEmpty {
            let supported = ExternalFileDrop.extractSupportedDocumentURLs(from: sender.draggingPasteboard)
            if !supported.isEmpty {
                onFileDragHover?(true)
                return .copy
            }
            return []
        }
        return super.draggingUpdated(sender)
    }

    override func draggingExited(_ sender: (any NSDraggingInfo)?) {
        onFileDragHover?(false)
        super.draggingExited(sender)
    }

    override func draggingEnded(_ sender: any NSDraggingInfo) {
        onFileDragHover?(false)
        super.draggingEnded(sender)
    }

    override func prepareForDragOperation(_ sender: any NSDraggingInfo) -> Bool {
        let allFiles = ExternalFileDrop.extractFileURLs(from: sender.draggingPasteboard)
        if !allFiles.isEmpty {
            return !ExternalFileDrop.extractSupportedDocumentURLs(from: sender.draggingPasteboard).isEmpty
        }
        return super.prepareForDragOperation(sender)
    }

    override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
        let allFiles = ExternalFileDrop.extractFileURLs(from: sender.draggingPasteboard)
        if !allFiles.isEmpty {
            onFileDragHover?(false)
            let supported = ExternalFileDrop.extractSupportedDocumentURLs(from: sender.draggingPasteboard)
            let unsupported = max(0, allFiles.count - supported.count)
            onDropFileURLs?(supported, unsupported)
            return !supported.isEmpty
        }
        return super.performDragOperation(sender)
    }

    override func keyDown(with event: NSEvent) {
        let disallowed: NSEvent.ModifierFlags = [.command, .control, .option, .shift]
        if event.keyCode == 53,
           event.modifierFlags.intersection(disallowed).isEmpty,
           !hasMarkedText(),
           onEscapeKey?() == true {
            return
        }
        super.keyDown(with: event)
    }

    override func cancelOperation(_ sender: Any?) {
        if !hasMarkedText(), onEscapeKey?() == true {
            return
        }
        super.cancelOperation(sender)
    }
}

private struct MarkdownCodeEditor: NSViewRepresentable {
    @Binding var text: String
    let isDarkMode: Bool
    let warmPaper: Bool
    let fontSize: Double
    let controller: MarkdownEditorController
    let onScrollRatio: (Double) -> Void
    let onEscapeKey: () -> Bool
    let onDropFilePayloads: ([DroppedFilePayload], Int) -> Void
    let onFileDragHover: (Bool) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeNSView(context: Context) -> NSScrollView {
        let scrollView = NSScrollView()
        scrollView.hasVerticalScroller = true
        scrollView.hasHorizontalScroller = false
        scrollView.autohidesScrollers = true
        scrollView.borderType = .noBorder
        scrollView.drawsBackground = true

        let textView = MarkdownNSTextView()
        textView.onEscapeKey = onEscapeKey
        textView.onFileDragHover = onFileDragHover
        textView.onDropFileURLs = { urls, unsupported in
            let payloads = urls.compactMap { url -> DroppedFilePayload? in
                guard let kind = ExternalFileDrop.classify(url: url) else { return nil }
                return DroppedFilePayload(kind: kind, url: url, imageData: nil, isTemporaryCopy: false)
            }
            onDropFilePayloads(payloads, unsupported)
        }
        textView.isRichText = false
        textView.allowsUndo = true
        textView.isAutomaticQuoteSubstitutionEnabled = false
        textView.isAutomaticDashSubstitutionEnabled = false
        textView.isAutomaticTextReplacementEnabled = false
        textView.isAutomaticSpellingCorrectionEnabled = false
        textView.isEditable = true
        textView.isSelectable = true
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.autoresizingMask = [.width]
        textView.textContainerInset = NSSize(width: 24, height: 22)
        textView.textContainer?.widthTracksTextView = true
        textView.delegate = context.coordinator
        textView.string = text
        context.coordinator.lastSyncedText = text

        scrollView.documentView = textView
        let theme = EditorThemeSignature(isDarkMode: isDarkMode, warmPaper: warmPaper, fontSize: fontSize)
        applyTheme(to: textView, scrollView: scrollView)
        context.coordinator.lastAppliedTheme = theme

        controller.textView = textView
        controller.scrollView = scrollView
        controller.consumePendingFocusIfNeeded()

        scrollView.contentView.postsBoundsChangedNotifications = true
        NotificationCenter.default.addObserver(
            context.coordinator,
            selector: #selector(Coordinator.boundsDidChange(_:)),
            name: NSView.boundsDidChangeNotification,
            object: scrollView.contentView
        )

        return scrollView
    }

    func updateNSView(_ scrollView: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let textView = scrollView.documentView as? NSTextView else { return }
        if let mdTextView = textView as? MarkdownNSTextView {
            mdTextView.onEscapeKey = onEscapeKey
            mdTextView.onFileDragHover = onFileDragHover
            mdTextView.onDropFileURLs = { urls, unsupported in
                let payloads = urls.compactMap { url -> DroppedFilePayload? in
                    guard let kind = ExternalFileDrop.classify(url: url) else { return nil }
                    return DroppedFilePayload(kind: kind, url: url, imageData: nil, isTemporaryCopy: false)
                }
                onDropFilePayloads(payloads, unsupported)
            }
        }
        controller.textView = textView
        controller.scrollView = scrollView
        controller.consumePendingFocusIfNeeded()

        let theme = EditorThemeSignature(isDarkMode: isDarkMode, warmPaper: warmPaper, fontSize: fontSize)
        if context.coordinator.lastAppliedTheme != theme {
            applyTheme(to: textView, scrollView: scrollView)
            context.coordinator.lastAppliedTheme = theme
        }

        if !context.coordinator.isUpdatingFromTextView && text != context.coordinator.lastSyncedText {
            context.coordinator.lastSyncedText = text
            if textView.string != text {
                let sel = textView.selectedRange()
                textView.string = text
                let maxLoc = (text as NSString).length
                textView.setSelectedRange(NSRange(location: min(sel.location, maxLoc), length: 0))
            }
        }
    }

    static func dismantleNSView(_ nsView: NSScrollView, coordinator: Coordinator) {
        NotificationCenter.default.removeObserver(coordinator)
    }

    private func applyTheme(to textView: NSTextView, scrollView: NSScrollView) {
        let editorFontSize = CGFloat(min(max(fontSize - 1.5, 12), 22))
        textView.font = NSFont.monospacedSystemFont(ofSize: editorFontSize, weight: .regular)
        let bg: NSColor
        let fg: NSColor
        if isDarkMode {
            bg = NSColor(red: 0.095, green: 0.10, blue: 0.115, alpha: 1.0)
            fg = NSColor(red: 0.90, green: 0.92, blue: 0.95, alpha: 1.0)
        } else if warmPaper {
            bg = NSColor(red: 0.97, green: 0.95, blue: 0.90, alpha: 1.0)
            fg = NSColor(red: 0.17, green: 0.14, blue: 0.11, alpha: 1.0)
        } else {
            bg = NSColor(red: 0.985, green: 0.988, blue: 0.992, alpha: 1.0)
            fg = NSColor(red: 0.11, green: 0.12, blue: 0.15, alpha: 1.0)
        }
        scrollView.backgroundColor = bg
        textView.backgroundColor = bg
        textView.textColor = fg
        textView.insertionPointColor = fg
    }

    @MainActor
    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: MarkdownCodeEditor
        var isUpdatingFromTextView = false
        var lastSyncedText: String
        var lastAppliedTheme: EditorThemeSignature? = nil

        init(parent: MarkdownCodeEditor) {
            self.parent = parent
            self.lastSyncedText = parent.text
        }

        func textDidChange(_ notification: Notification) {
            guard let tv = notification.object as? NSTextView else { return }
            let updated = tv.string
            lastSyncedText = updated
            isUpdatingFromTextView = true
            parent.text = updated
            isUpdatingFromTextView = false
        }

        @objc func boundsDidChange(_ notification: Notification) {
            guard !parent.controller.isProgrammaticScroll,
                  let sv = parent.controller.scrollView,
                  let docView = sv.documentView else { return }
            let maxY = max(1, docView.bounds.height - sv.contentView.bounds.height)
            let ratio = Double(sv.contentView.bounds.origin.y / maxY)
            parent.onScrollRatio(min(max(ratio, 0), 1))
        }
    }
}
#else
private final class MarkdownUITextView: UITextView {
    var onEscapeKey: (() -> Bool)?

    override var keyCommands: [UIKeyCommand]? {
        var cmds = super.keyCommands ?? []
        if markedTextRange == nil {
            let esc = UIKeyCommand(
                input: UIKeyCommand.inputEscape,
                modifierFlags: [],
                action: #selector(handleEscapeKeyCommand)
            )
            esc.wantsPriorityOverSystemBehavior = true
            cmds.insert(esc, at: 0)
        }
        return cmds
    }

    @objc private func handleEscapeKeyCommand() {
        _ = onEscapeKey?()
    }
}

private struct MarkdownCodeEditor: UIViewRepresentable {
    @Binding var text: String
    let isDarkMode: Bool
    let warmPaper: Bool
    let fontSize: Double
    let controller: MarkdownEditorController
    let onScrollRatio: (Double) -> Void
    let onEscapeKey: () -> Bool
    let onDropFilePayloads: ([DroppedFilePayload], Int) -> Void
    let onFileDragHover: (Bool) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> UITextView {
        let tv = MarkdownUITextView()
        tv.onEscapeKey = onEscapeKey
        tv.autocorrectionType = .no
        tv.autocapitalizationType = .none
        tv.smartQuotesType = .no
        tv.smartDashesType = .no
        tv.smartInsertDeleteType = .no
        tv.textContainerInset = UIEdgeInsets(top: 20, left: 20, bottom: 80, right: 20)
        tv.alwaysBounceVertical = true
        tv.delegate = context.coordinator
        tv.textDropDelegate = context.coordinator
        tv.addInteraction(UIDropInteraction(delegate: context.coordinator))
        tv.text = text
        context.coordinator.lastSyncedText = text
        let theme = EditorThemeSignature(isDarkMode: isDarkMode, warmPaper: warmPaper, fontSize: fontSize)
        applyTheme(to: tv)
        context.coordinator.lastAppliedTheme = theme
        controller.textView = tv
        controller.consumePendingFocusIfNeeded()
        return tv
    }

    func updateUIView(_ tv: UITextView, context: Context) {
        context.coordinator.parent = self
        if let mdTextView = tv as? MarkdownUITextView {
            mdTextView.onEscapeKey = onEscapeKey
        }
        controller.textView = tv
        controller.consumePendingFocusIfNeeded()

        let theme = EditorThemeSignature(isDarkMode: isDarkMode, warmPaper: warmPaper, fontSize: fontSize)
        if context.coordinator.lastAppliedTheme != theme {
            applyTheme(to: tv)
            context.coordinator.lastAppliedTheme = theme
        }

        if !context.coordinator.isUpdatingFromTextView && text != context.coordinator.lastSyncedText {
            context.coordinator.lastSyncedText = text
            if tv.text != text {
                let sel = tv.selectedRange
                tv.text = text
                let maxLoc = (text as NSString).length
                tv.selectedRange = NSRange(location: min(sel.location, maxLoc), length: 0)
            }
        }
    }

    private func applyTheme(to tv: UITextView) {
        let editorFontSize = CGFloat(min(max(fontSize - 1.5, 12), 22))
        tv.font = UIFont.monospacedSystemFont(ofSize: editorFontSize, weight: .regular)
        if isDarkMode {
            tv.backgroundColor = UIColor(red: 0.095, green: 0.10, blue: 0.115, alpha: 1.0)
            tv.textColor = UIColor(red: 0.90, green: 0.92, blue: 0.95, alpha: 1.0)
        } else if warmPaper {
            tv.backgroundColor = UIColor(red: 0.97, green: 0.95, blue: 0.90, alpha: 1.0)
            tv.textColor = UIColor(red: 0.17, green: 0.14, blue: 0.11, alpha: 1.0)
        } else {
            tv.backgroundColor = UIColor(red: 0.985, green: 0.988, blue: 0.992, alpha: 1.0)
            tv.textColor = UIColor(red: 0.11, green: 0.12, blue: 0.15, alpha: 1.0)
        }
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate, UITextDropDelegate, UIDropInteractionDelegate {
        var parent: MarkdownCodeEditor
        var isUpdatingFromTextView = false
        var lastSyncedText: String
        var lastAppliedTheme: EditorThemeSignature? = nil

        init(parent: MarkdownCodeEditor) {
            self.parent = parent
            self.lastSyncedText = parent.text
        }

        func textDroppableView(_ textDroppableView: UIView & UITextDroppable, proposalForDrop drop: any UITextDropRequest) -> UITextDropProposal {
            let providers = drop.dropSession.items.map(\.itemProvider)
            if ExternalFileDrop.hasSupportedDocumentProvider(providers) {
                let proposal = UITextDropProposal(operation: .copy)
                proposal.dropPerformer = .view
                return proposal
            }
            return UITextDropProposal(operation: drop.isSameView ? .move : .copy)
        }

        func dropInteraction(_ interaction: UIDropInteraction, canHandle session: any UIDropSession) -> Bool {
            ExternalFileDrop.hasSupportedDocumentProvider(session.items.map(\.itemProvider))
        }

        func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnter session: any UIDropSession) {
            parent.onFileDragHover(true)
        }

        func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: any UIDropSession) -> UIDropProposal {
            UIDropProposal(operation: .copy)
        }

        func dropInteraction(_ interaction: UIDropInteraction, sessionDidExit session: any UIDropSession) {
            parent.onFileDragHover(false)
        }

        func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnd session: any UIDropSession) {
            parent.onFileDragHover(false)
        }

        func dropInteraction(_ interaction: UIDropInteraction, performDrop session: any UIDropSession) {
            parent.onFileDragHover(false)
            let providers = session.items.map(\.itemProvider)
            let onDrop = parent.onDropFilePayloads
            _ = ExternalFileDrop.loadDroppedFiles(from: providers, allowImages: false) { payloads, unsupported in
                onDrop(payloads, unsupported)
            }
        }

        func textViewDidChange(_ textView: UITextView) {
            let updated = textView.text ?? ""
            lastSyncedText = updated
            isUpdatingFromTextView = true
            parent.text = updated
            isUpdatingFromTextView = false
        }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            guard !parent.controller.isProgrammaticScroll else { return }
            let maxY = max(1, scrollView.contentSize.height - scrollView.bounds.height)
            let ratio = Double(scrollView.contentOffset.y / maxY)
            parent.onScrollRatio(min(max(ratio, 0), 1))
        }
    }
}
#endif

// MARK: - Main Markdown Workspace View

struct MarkdownWorkspaceView: View {
    var model: DrawingModel

    enum SidebarTab: String, CaseIterable {
        case outline = "Outline"
        case bookmarks = "Bookmarks"
        case info = "Document Info"

        var icon: String {
            switch self {
            case .outline: return "list.bullet.indent"
            case .bookmarks: return "bookmark"
            case .info: return "info.circle"
            }
        }
    }

    @State private var webController = MarkdownWebViewController()
    @State private var editorController = MarkdownEditorController()

    @State private var renderedHTML: String = ""
    @State private var renderedBodyHTML: String = ""
    @State private var renderedBodyVersion: Int = 0
    @State private var shellReloadVersion: Int = 0
    @State private var parseResult: MarkdownParseResult = MarkdownParseResult(
        bodyHTML: "",
        outline: [],
        frontmatter: [],
        stats: MarkdownStats(wordCount: 0, characterCount: 0, lineCount: 0, readingTimeMinutes: 0, headingCount: 0, codeBlockCount: 0, tableCount: 0),
        codeBlocks: []
    )
    @State private var renderTask: Task<Void, Never>?
    @State private var renderRevision: Int = 0
    @State private var previewNeedsRebuild: Bool = false
    @State private var lastParsedSource: String? = nil
    @State private var lastParsedBaseURL: URL? = nil
    @State private var lastParsedEmbeddedAssets: [String: String]? = nil
    @State private var searchDebounceTask: Task<Void, Never>?
    @State private var sidebarTab: SidebarTab = .outline
    @State private var outlineFilter: String = ""
    @State private var mountedBoardId: String? = nil
    @State private var showTypographyPopover: Bool = false
    @State private var searchQuery: String = ""
    @State private var searchCurrent: Int = 0
    @State private var searchTotal: Int = 0
    @FocusState private var isSearchFieldFocused: Bool

    @State private var isExportingPDF: Bool = false
    @State private var showingFileExporter: Bool = false
    @State private var exportDoc = ExportDocument(data: Data())
    @State private var exportContentType: UTType = .data
    @State private var exportFilename: String = "Document"
    @State private var isLinkingExportedMD: Bool = false
    @State private var lastOuterWidth: CGFloat = 1120
    @State private var previewSelection: MarkdownPreviewSelection? = nil
    @State private var latestMarkdownLocation: FileLastLocation? = nil
    #if os(iOS)
    @State private var dictionarySheetTerm: DictionaryLookupSheetTerm? = nil
    #endif

    private var doc: MarkdownDocument {
        model.markdownDocument ?? MarkdownDocument()
    }

    private var isDark: Bool { model.appSettings.isDarkMode }

    private var currentBoardName: String {
        if model.hasOpenDocument {
            return model.activeDisplayTitle
        }
        return doc.fileName?.replacingOccurrences(of: ".md", with: "") ?? "Untitled Markdown"
    }

    private var baseDirectoryURL: URL? {
        if let path = doc.linkedFilePath, !path.isEmpty {
            return URL(fileURLWithPath: path).deletingLastPathComponent()
        }
        return nil
    }

    private var surfaceBackgroundColor: Color {
        if isDark {
            return Color(red: 0.082, green: 0.09, blue: 0.102)
        } else if doc.warmPaper {
            return Color(red: 0.98, green: 0.965, blue: 0.933)
        } else {
            return Color.white
        }
    }

    @ViewBuilder
    private var floatingChromeOverlays: some View {
        LiquidGlassContainer(spacing: 8) {
            VStack(spacing: 8) {
                floatingToolbar

                if showTypographyPopover {
                    floatingTypographySubToolbar
                        .transition(.move(edge: .top).combined(with: .opacity))
                }

                if model.showMarkdownSearch {
                    floatingSearchCapsule
                        .transition(.move(edge: .top).combined(with: .opacity))
                }

                if model.markdownDiskConflictContent != nil {
                    diskConflictBanner
                        .transition(.move(edge: .top).combined(with: .opacity))
                }

                Spacer(minLength: 0)
            }
        }
        .padding(.top, 12)
        .padding(.horizontal, 14)

        if let toast = model.markdownStatusToast {
            VStack {
                Spacer()
                HStack(spacing: 6) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(.accentColor)
                    Text(toast)
                        .font(.system(size: 12.5, weight: .medium))
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .liquidGlassCapsule()
                .padding(.bottom, 18)
            }
            .transition(.move(edge: .bottom).combined(with: .opacity))
            .allowsHitTesting(false)
        }

        if isExportingPDF {
            VStack {
                Spacer()
                HStack(spacing: 8) {
                    ProgressView()
                        .controlSize(.small)
                    Text("Preparing PDF…")
                        .font(.system(size: 12.5, weight: .medium))
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 9)
                .liquidGlassCapsule()
                .padding(.bottom, 22)
            }
            .transition(.opacity)
        }
    }

    var body: some View {
        ZStack {
            surfaceBackgroundColor.ignoresSafeArea()

            // Outer width monitor for responsive sidebar auto-collapse (< 760pt)
            GeometryReader { outerGeo in
                Color.clear
                    .onAppear {
                        lastOuterWidth = outerGeo.size.width
                        if outerGeo.size.width < 760 && model.showMarkdownSidebar {
                            model.showMarkdownSidebar = false
                        }
                    }
                    .onChange(of: outerGeo.size.width) { oldW, newW in
                        lastOuterWidth = newW
                        if newW < 760 && newW < oldW && model.showMarkdownSidebar {
                            withAnimation(.spring(response: 0.28, dampingFraction: 0.88)) {
                                model.showMarkdownSidebar = false
                            }
                        }
                    }
            }
            .allowsHitTesting(false)

            HStack(spacing: 0) {
                if model.showMarkdownSidebar {
                    sidebarView
                        .frame(maxHeight: .infinity)
                        .transition(.move(edge: .leading))
                    Divider()
                }

                // Main Content Pane (Read / Split / Edit)
                ZStack(alignment: .top) {
                    workspaceContentPane
                        .frame(maxWidth: .infinity, maxHeight: .infinity)

                    floatingChromeOverlays
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .animation(.spring(response: 0.28, dampingFraction: 0.88), value: model.showMarkdownSidebar)
            .animation(.spring(response: 0.24, dampingFraction: 0.86), value: showTypographyPopover)
            .animation(.spring(response: 0.24, dampingFraction: 0.86), value: model.showMarkdownSearch)
            .animation(.spring(response: 0.24, dampingFraction: 0.86), value: model.markdownDiskConflictContent != nil)
            .animation(.easeInOut(duration: 0.2), value: model.markdownStatusToast)
        }
        .colorScheme(isDark ? .dark : .light)
        .defaultPointerOnContainer()
        .onKeyPress(.escape) {
            handleEscapeKey() ? .handled : .ignored
        }
        .modifier(
            MarkdownWorkspaceLifecycleModifier(
                model: model,
                doc: doc,
                mountedBoardId: $mountedBoardId,
                latestMarkdownLocation: $latestMarkdownLocation,
                previewNeedsRebuild: $previewNeedsRebuild,
                renderedHTML: $renderedHTML,
                renderTask: $renderTask,
                searchDebounceTask: $searchDebounceTask,
                previewSelection: $previewSelection,
                renderedBodyVersion: renderedBodyVersion,
                webController: webController,
                editorController: editorController,
                wireWebControllerCallbacks: wireWebControllerCallbacks,
                rebuildRenderedHTML: { immediate, forceShell in
                    rebuildRenderedHTML(immediate: immediate, forceFullShellReload: forceShell)
                },
                rebuildForStyleChange: rebuildRenderedHTMLForStyleChange
            )
        )
        .modifier(
            MarkdownWorkspaceTriggersAndExportModifier(
                model: model,
                showingFileExporter: $showingFileExporter,
                exportDoc: exportDoc,
                exportContentType: exportContentType,
                exportFilename: exportFilename,
                isLinkingExportedMD: $isLinkingExportedMD,
                onFocusSearch: { isSearchFieldFocused = true },
                printDocument: printDocument,
                handleSaveCommand: handleSaveCommand,
                exportAsPDF: exportAsPDF,
                exportAsHTML: exportAsHTML,
                exportAsMarkdown: { exportAsMarkdown(linkAfterSave: false) },
                exportAsWB: exportAsWB
            )
        )
        #if os(iOS)
        .sheet(item: $dictionarySheetTerm) { item in
            SystemDictionaryReferenceSheet(term: item.term)
                .ignoresSafeArea()
        }
        #endif
    }

    // MARK: - Main Workspace Panes (Read / Split / Edit)

    @ViewBuilder
    private var previewPaneWithSelectionOverlay: some View {
        GeometryReader { geo in
            ZStack(alignment: .topLeading) {
                MarkdownWebPreview(
                    bodyHTML: renderedBodyHTML,
                    bodyVersion: renderedBodyVersion,
                    shellHTML: renderedHTML,
                    shellReloadVersion: shellReloadVersion,
                    style: MarkdownPreviewStyle(
                        isDarkMode: isDark,
                        warmPaper: doc.warmPaper,
                        fontSize: doc.fontSize,
                        fontFamily: doc.fontFamily,
                        pageWidth: doc.pageWidth
                    ),
                    title: currentBoardName,
                    activeSearchQuery: model.showMarkdownSearch ? searchQuery : "",
                    baseURL: baseDirectoryURL,
                    controller: webController
                )

                if let sel = previewSelection {
                    let popoverHalfW = min(148, max(80, geo.size.width * 0.5 - 12))
                    let popoverHalfH: CGFloat = 24
                    let clampedX = min(
                        max(sel.x, popoverHalfW + 12),
                        max(popoverHalfW + 12, geo.size.width - popoverHalfW - 12)
                    )
                    let showBelow = sel.top < 118
                    let rawY = showBelow
                        ? sel.bottom + popoverHalfH + 10
                        : sel.top - popoverHalfH - 10
                    let clampedY = min(
                        max(rawY, popoverHalfH + 12),
                        max(popoverHalfH + 12, geo.size.height - popoverHalfH - 12)
                    )

                    MarkdownSelectionPopoverView(
                        selectedText: sel.text,
                        canSwitchToEdit: doc.viewMode == .read,
                        onLookUp: { term in
                            #if os(macOS)
                            DictionaryLookup.presentMacOSLookup(term: term, in: webController.webView?.window)
                            #else
                            dictionarySheetTerm = DictionaryLookupSheetTerm(term: term)
                            #endif
                        },
                        onSwitchToEdit: {
                            webController.clearSelection()
                            previewSelection = nil
                            model.updateMarkdownDocument({ $0.viewMode = .edit }, isContentModification: false)
                            editorController.requestFocus()
                        },
                        onDismiss: {
                            webController.clearSelection()
                            previewSelection = nil
                        }
                    )
                    .position(x: clampedX, y: clampedY)
                    .zIndex(40)
                    .transition(.opacity.combined(with: .scale(scale: 0.94)))
                }
            }
            .animation(.easeOut(duration: 0.14), value: previewSelection != nil)
        }
    }

    @ViewBuilder
    private var workspaceContentPane: some View {
        switch doc.viewMode {
        case .read:
            previewPaneWithSelectionOverlay
                .ignoresSafeArea(edges: .bottom)

        case .edit:
            VStack(spacing: 0) {
                Color.clear.frame(height: 62)
                formattingBar
                Divider().opacity(0.5)
                editorView
            }

        case .split:
            #if os(macOS)
            HSplitView {
                VStack(spacing: 0) {
                    Color.clear.frame(height: 62)
                    formattingBar
                    Divider().opacity(0.5)
                    editorView
                }
                .frame(minWidth: 260, idealWidth: 460)

                previewPaneWithSelectionOverlay
                    .frame(minWidth: 260, idealWidth: 480)
            }
            #else
            HStack(spacing: 0) {
                VStack(spacing: 0) {
                    Color.clear.frame(height: 62)
                    formattingBar
                    Divider().opacity(0.5)
                    editorView
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                Divider()

                previewPaneWithSelectionOverlay
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            #endif
        }
    }

    private var editorView: some View {
        let binding = Binding<String>(
            get: { model.markdownDocument?.source ?? "" },
            set: { newValue in
                model.updateMarkdownDocument({ $0.source = newValue }, markDiskDirty: true)
            }
        )
        return MarkdownCodeEditor(
            text: binding,
            isDarkMode: isDark,
            warmPaper: doc.warmPaper,
            fontSize: doc.fontSize,
            controller: editorController,
            onScrollRatio: { ratio in
                let boardId = model.activeLocationBoardId ?? mountedBoardId
                let prev = latestMarkdownLocation
                let next = FileLastLocation.markdown(
                    scrollRatio: doc.viewMode == .edit ? ratio : (prev?.scrollRatio ?? ratio),
                    scrollTop: doc.viewMode == .edit ? nil : prev?.scrollTop,
                    maxScroll: doc.viewMode == .edit ? nil : prev?.maxScroll,
                    editorScrollRatio: ratio
                )
                latestMarkdownLocation = next
                model.fileLocationStore.scheduleSave(next, for: boardId)
                if doc.viewMode == .split {
                    webController.scrollToRatio(ratio)
                }
            },
            onEscapeKey: {
                handleEscapeKey()
            },
            onDropFilePayloads: { payloads, unsupported in
                model.handleDroppedFiles(payloads, unsupportedCount: unsupported, allowImages: false)
            },
            onFileDragHover: { hovering in
                model.isExternalFileDragTargeted = hovering
            }
        )
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: - Formatting Toolbar (Split / Edit Modes)

    private var formattingBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                ForEach(MarkdownFormatSnippet.allCases) { snippet in
                    Button {
                        editorController.applySnippet(snippet)
                    } label: {
                        Image(systemName: snippet.systemImage)
                            .font(.system(size: 12.5, weight: .medium))
                            .frame(width: 28, height: 26)
                            .foregroundColor(.primary.opacity(0.85))
                            .background(Color.primary.opacity(0.05))
                            .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .help(snippet.title)
                    .pointingHand()
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
        }
        .background(isDark ? Color.white.opacity(0.03) : Color.black.opacity(0.02))
    }

    // MARK: - Floating Glass Capsule Toolbar

    @ViewBuilder
    private var floatingToolbarLeftCluster: some View {
        HStack(spacing: 4) {
            toolbarIconButton(
                systemName: "sidebar.left",
                isActive: model.showMarkdownSidebar,
                tooltip: "Toggle Sidebar (⌘\\)"
            ) {
                withAnimation(.spring(response: 0.28, dampingFraction: 0.88)) {
                    model.showMarkdownSidebar.toggle()
                }
            }

            Divider().frame(height: 18).opacity(0.5)

            toolbarIconButton(
                systemName: "textformat.size",
                isActive: showTypographyPopover,
                tooltip: "Typography & Reading Theme"
            ) {
                withAnimation(.spring(response: 0.24, dampingFraction: 0.86)) {
                    showTypographyPopover.toggle()
                }
            }

            toolbarIconButton(
                systemName: "magnifyingglass",
                isActive: model.showMarkdownSearch,
                tooltip: "Find in Document (⌘F)"
            ) {
                toggleSearchBar()
            }
        }
    }

    @ViewBuilder
    private var floatingToolbarModePicker: some View {
        HStack(spacing: 2) {
            ForEach(MarkdownViewMode.allCases, id: \.self) { mode in
                let selected = doc.viewMode == mode
                let shortcut = mode == .read ? "⌘1" : (mode == .split ? "⌘2" : "⌘3")
                Button {
                    model.updateMarkdownDocument({ $0.viewMode = mode }, isContentModification: false)
                } label: {
                    Image(systemName: mode.systemImage)
                        .font(.system(size: 12.5, weight: .semibold))
                        .frame(width: 30, height: 26)
                        .background(selected ? Color.accentColor.opacity(0.20) : Color.clear)
                        .foregroundColor(selected ? .accentColor : .primary.opacity(0.75))
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .help("\(mode.title) (\(shortcut))")
                .accessibilityLabel(mode.title)
                .pointingHand()
            }
        }
        .padding(2)
        .background(Color.primary.opacity(0.06))
        .clipShape(Capsule())
    }

    @ViewBuilder
    private func floatingToolbarRightCluster(isCompact: Bool) -> some View {
        HStack(spacing: 4) {
            if !isCompact {
                toolbarIconButton(
                    systemName: "chevron.backward",
                    isActive: false,
                    isEnabled: !model.markdownHeadingBackStack.isEmpty,
                    tooltip: "Previous Heading"
                ) {
                    navigateHeadingBack()
                }
                toolbarIconButton(
                    systemName: "chevron.forward",
                    isActive: false,
                    isEnabled: !model.markdownHeadingForwardStack.isEmpty,
                    tooltip: "Next Heading"
                ) {
                    navigateHeadingForward()
                }
            }

            toolbarIconButton(
                systemName: isActiveHeadingBookmarked ? "bookmark.fill" : "bookmark",
                isActive: isActiveHeadingBookmarked,
                tooltip: isActiveHeadingBookmarked ? "Remove Heading Bookmark" : "Bookmark Current Section"
            ) {
                toggleCurrentHeadingBookmark()
            }

            Button {
                handleSaveCommand()
            } label: {
                HStack(spacing: 4) {
                    if doc.isLinkedToDisk {
                        Circle()
                            .fill(model.markdownHasUnsavedDiskEdits ? Color.orange : Color.green)
                            .frame(width: 6.5, height: 6.5)
                    }
                    Image(systemName: doc.isLinkedToDisk ? "arrow.down.doc" : "square.and.arrow.down")
                        .font(.system(size: 13, weight: .semibold))
                }
                .padding(.horizontal, 8)
                .frame(height: 28)
                .background(model.markdownHasUnsavedDiskEdits ? Color.orange.opacity(0.16) : Color.clear)
                .foregroundColor(model.markdownHasUnsavedDiskEdits ? .orange : .primary)
                .clipShape(Capsule())
            }
            .buttonStyle(.plain)
            .help(saveTooltip)
            .pointingHand()

            Button {
                exportAsPDF()
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "doc.richtext")
                        .font(.system(size: 13, weight: .semibold))
                    if !isCompact {
                        Text(isExportingPDF ? "Saving…" : "Save as PDF")
                            .font(.system(size: 12, weight: .semibold))
                    }
                }
                .padding(.horizontal, isCompact ? 8 : 11)
                .frame(height: 28)
                .background(Color.accentColor.opacity(0.16))
                .foregroundColor(.accentColor)
                .clipShape(Capsule())
            }
            .buttonStyle(.plain)
            .disabled(isExportingPDF)
            .help("Save document as a paginated PDF file")
            .accessibilityLabel("Save as PDF")
            .pointingHand()

            if !isCompact {
                toolbarIconButton(
                    systemName: "printer",
                    isActive: false,
                    tooltip: "Print (⌘P)"
                ) {
                    printDocument()
                }
            }

            Menu {
                Button { exportAsPDF() } label: {
                    Label("Save as PDF…", systemImage: "doc.richtext")
                }
                Button { exportAsHTML() } label: {
                    Label("Export HTML…", systemImage: "globe")
                }
                Button { exportAsMarkdown(linkAfterSave: !doc.isLinkedToDisk) } label: {
                    Label(doc.isLinkedToDisk ? "Save Copy as .md…" : "Save as .md File…", systemImage: "doc.text")
                }
                Button { exportAsWB() } label: {
                    Label("Export Tissue File (.wb)…", systemImage: "square.and.arrow.down")
                }
                Divider()
                Button { printDocument() } label: {
                    Label("Print…", systemImage: "printer")
                }
            } label: {
                Image(systemName: "square.and.arrow.up")
                    .font(.system(size: 13.5, weight: .semibold))
                    .frame(width: 30, height: 28)
                    .foregroundColor(.primary)
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .help("Export Document")
            .pointingHand()

            Divider().frame(height: 18).opacity(0.5)

            toolbarIconButton(
                systemName: "xmark",
                isActive: false,
                tooltip: model.isExternalFileSession ? "Close Window (⌘W)" : "Close to Library (⌘W)"
            ) {
                model.closeBoard()
            }
        }
    }

    private var floatingToolbar: some View {
        let isCompact = lastOuterWidth < 820

        return HStack(spacing: isCompact ? 6 : 10) {
            floatingToolbarLeftCluster
            Divider().frame(height: 18).opacity(0.5)
            floatingToolbarModePicker
            Divider().frame(height: 18).opacity(0.5)
            floatingToolbarRightCluster(isCompact: isCompact)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .liquidGlassCapsule()
    }

    private var saveTooltip: String {
        if doc.isLinkedToDisk {
            return model.markdownHasUnsavedDiskEdits
                ? "Save changes back to linked file on disk (⌘S)"
                : "Linked & live-reloading from disk (⌘S to save)"
        }
        return "Save as .md file on disk (⌘S)"
    }

    private func toolbarIconButton(
        systemName: String,
        isActive: Bool,
        isEnabled: Bool = true,
        tooltip: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: 13.5, weight: .semibold))
                .frame(width: 28, height: 28)
                .background(isActive ? Color.accentColor.opacity(0.18) : Color.clear)
                .foregroundColor(
                    !isEnabled ? .secondary.opacity(0.4) : (isActive ? .accentColor : .primary)
                )
                .clipShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(!isEnabled)
        .help(tooltip)
        .pointingHand()
    }

    // MARK: - Floating Typography & Reading Theme Sub-Toolbar

    private var floatingTypographySubToolbar: some View {
        let barRow = HStack(spacing: 8) {
            // Theme pills: Light / Warm / Dark
            HStack(spacing: 2) {
                themeSubToolbarButton(title: "Light", icon: "sun.max", isSelected: !isDark && !doc.warmPaper) {
                    model.setThemeMode(.light)
                    model.updateMarkdownDocument({ $0.warmPaper = false }, isContentModification: false)
                }
                themeSubToolbarButton(title: "Warm", icon: "doc.plaintext", isSelected: !isDark && doc.warmPaper) {
                    model.setThemeMode(.light)
                    model.updateMarkdownDocument({ $0.warmPaper = true }, isContentModification: false)
                }
                themeSubToolbarButton(title: "Dark", icon: "moon.fill", isSelected: isDark) {
                    model.setThemeMode(.dark)
                    model.updateMarkdownDocument({ $0.warmPaper = false }, isContentModification: false)
                }
            }
            .padding(2)
            .background(Color.primary.opacity(0.06))
            .clipShape(Capsule())

            Divider().frame(height: 16).opacity(0.5)

            // Font Family: Sans / Serif / Mono
            HStack(spacing: 2) {
                ForEach(MarkdownFontFamily.allCases, id: \.self) { fam in
                    let selected = doc.fontFamily == fam
                    Button {
                        model.updateMarkdownDocument({ $0.fontFamily = fam }, isContentModification: false)
                    } label: {
                        Text(fam.title)
                            .font(.system(size: 11.5, weight: selected ? .semibold : .medium))
                            .lineLimit(1)
                            .padding(.horizontal, 8)
                            .frame(height: 24)
                            .background(selected ? Color.accentColor.opacity(0.20) : Color.clear)
                            .foregroundColor(selected ? .accentColor : .primary.opacity(0.8))
                            .clipShape(Capsule())
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .pointingHand()
                }
            }
            .padding(2)
            .background(Color.primary.opacity(0.06))
            .clipShape(Capsule())

            Divider().frame(height: 16).opacity(0.5)

            // Font Size Stepper (12...26pt)
            HStack(spacing: 4) {
                Button {
                    model.updateMarkdownDocument({ $0.fontSize = max(12, $0.fontSize - 1) }, isContentModification: false)
                } label: {
                    Text("A−")
                        .font(.system(size: 11, weight: .semibold))
                        .frame(width: 26, height: 24)
                        .background(Color.primary.opacity(0.07))
                        .foregroundColor(doc.fontSize <= 12 ? .secondary.opacity(0.4) : .primary)
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .disabled(doc.fontSize <= 12)
                .help("Decrease font size")
                .pointingHand()

                Text("\(Int(doc.fontSize))pt")
                    .font(.system(size: 11.5, weight: .semibold).monospacedDigit())
                    .foregroundColor(.primary)
                    .frame(minWidth: 30)

                Button {
                    model.updateMarkdownDocument({ $0.fontSize = min(26, $0.fontSize + 1) }, isContentModification: false)
                } label: {
                    Text("A+")
                        .font(.system(size: 12, weight: .semibold))
                        .frame(width: 26, height: 24)
                        .background(Color.primary.opacity(0.07))
                        .foregroundColor(doc.fontSize >= 26 ? .secondary.opacity(0.4) : .primary)
                        .clipShape(Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .disabled(doc.fontSize >= 26)
                .help("Increase font size")
                .pointingHand()
            }

            Divider().frame(height: 16).opacity(0.5)

            // Reading Width: Narrow / Normal / Wide
            HStack(spacing: 2) {
                ForEach(MarkdownPageWidth.allCases, id: \.self) { w in
                    let selected = doc.pageWidth == w
                    let shortLabel: String = (w == .comfortable) ? "Normal" : w.title
                    Button {
                        model.updateMarkdownDocument({ $0.pageWidth = w }, isContentModification: false)
                    } label: {
                        Text(shortLabel)
                            .font(.system(size: 11.5, weight: selected ? .semibold : .medium))
                            .lineLimit(1)
                            .padding(.horizontal, 8)
                            .frame(height: 24)
                            .background(selected ? Color.accentColor.opacity(0.20) : Color.clear)
                            .foregroundColor(selected ? .accentColor : .primary.opacity(0.8))
                            .clipShape(Capsule())
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .pointingHand()
                }
            }
            .padding(2)
            .background(Color.primary.opacity(0.06))
            .clipShape(Capsule())

            Button {
                withAnimation(.spring(response: 0.24, dampingFraction: 0.86)) {
                    showTypographyPopover = false
                }
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundColor(.secondary)
                    .frame(width: 22, height: 22)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .help("Hide Typography Bar")
            .pointingHand()
        }
        return ViewThatFits(in: .horizontal) {
            barRow
            ScrollView(.horizontal, showsIndicators: false) {
                barRow
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .liquidGlassCapsule()
    }

    private func themeSubToolbarButton(title: String, icon: String, isSelected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Image(systemName: icon)
                    .font(.system(size: 11, weight: .semibold))
                Text(title)
                    .font(.system(size: 11.5, weight: isSelected ? .semibold : .medium))
                    .lineLimit(1)
            }
            .padding(.horizontal, 8)
            .frame(height: 24)
            .background(isSelected ? Color.accentColor.opacity(0.20) : Color.clear)
            .foregroundColor(isSelected ? .accentColor : .primary.opacity(0.8))
            .clipShape(Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .help("\(title) reading theme")
        .pointingHand()
    }

    // MARK: - Floating Search Capsule (⌘F)

    private var floatingSearchCapsule: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(.secondary)

            TextField("Find in document…", text: $searchQuery)
                .textFieldStyle(.plain)
                .font(.system(size: 12.5))
                .frame(width: 190)
                .focused($isSearchFieldFocused)
                .onChange(of: searchQuery) { _, newVal in
                    searchDebounceTask?.cancel()
                    if newVal.isEmpty {
                        searchDebounceTask = nil
                        webController.clearSearch()
                    } else {
                        searchDebounceTask = Task { @MainActor in
                            try? await Task.sleep(nanoseconds: 120_000_000)
                            guard !Task.isCancelled else { return }
                            searchDebounceTask = nil
                            webController.search(newVal)
                        }
                    }
                }
                .onSubmit {
                    if let pending = searchDebounceTask {
                        pending.cancel()
                        searchDebounceTask = nil
                        webController.search(searchQuery)
                    } else {
                        webController.searchNext()
                    }
                }

            if !searchQuery.isEmpty {
                Text(searchTotal > 0 ? "\(searchCurrent) / \(searchTotal)" : "0 / 0")
                    .font(.system(size: 11, weight: .medium).monospacedDigit())
                    .foregroundColor(.secondary)
                    .frame(minWidth: 38, alignment: .trailing)
            }

            Button { webController.searchPrev() } label: {
                Image(systemName: "chevron.up")
                    .font(.system(size: 11, weight: .semibold))
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .disabled(searchTotal == 0)
            .pointingHand()

            Button { webController.searchNext() } label: {
                Image(systemName: "chevron.down")
                    .font(.system(size: 11, weight: .semibold))
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .disabled(searchTotal == 0)
            .pointingHand()

            Button { closeSearchBar() } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 10.5, weight: .semibold))
                    .frame(width: 22, height: 22)
                    .background(Color.primary.opacity(0.08))
                    .clipShape(Circle())
            }
            .buttonStyle(.plain)
            .pointingHand()
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .liquidGlassCapsule()
    }

    // MARK: - External Disk Conflict Banner

    private var diskConflictBanner: some View {
        HStack(spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundColor(.orange)
                .font(.system(size: 13))
            Text("File changed on disk")
                .font(.system(size: 12.5, weight: .semibold))
            Button("Reload") {
                model.resolveMarkdownConflictReload()
            }
            .liquidGlassProminentButton()
            .controlSize(.small)
            .pointingHand()

            Button("Keep Mine") {
                model.resolveMarkdownConflictKeepMine()
            }
            .liquidGlassButton()
            .controlSize(.small)
            .pointingHand()
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 7)
        .liquidGlassCapsule()
    }

    // MARK: - Collapsible Left Sidebar (Outline / Bookmarks / Info)

    private var sidebarView: some View {
        let canGoBack = !model.markdownHeadingBackStack.isEmpty
        let canGoForward = !model.markdownHeadingForwardStack.isEmpty
        return VStack(spacing: 0) {
            VStack(spacing: 8) {
                HStack(spacing: 6) {
                    // Back / Forward heading jump history (matches PDFSidebarView header)
                    HStack(spacing: 3) {
                        Button {
                            navigateHeadingBack()
                        } label: {
                            Image(systemName: "chevron.backward")
                                .font(.system(size: 11.5, weight: .semibold))
                                .frame(width: 24, height: 24)
                                .background(Color.primary.opacity(canGoBack ? 0.08 : 0.03))
                                .foregroundColor(canGoBack ? .primary : .secondary.opacity(0.4))
                                .clipShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .disabled(!canGoBack)
                        .help("Previous Heading")
                        .pointingHand()

                        Button {
                            navigateHeadingForward()
                        } label: {
                            Image(systemName: "chevron.forward")
                                .font(.system(size: 11.5, weight: .semibold))
                                .frame(width: 24, height: 24)
                                .background(Color.primary.opacity(canGoForward ? 0.08 : 0.03))
                                .foregroundColor(canGoForward ? .primary : .secondary.opacity(0.4))
                                .clipShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .disabled(!canGoForward)
                        .help("Next Heading")
                        .pointingHand()
                    }

                    Spacer(minLength: 4)

                    Text(sidebarTab.rawValue)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(.primary)
                        .lineLimit(1)

                    Spacer(minLength: 4)

                    Button {
                        withAnimation(.spring(response: 0.28, dampingFraction: 0.88)) {
                            model.showMarkdownSidebar = false
                        }
                    } label: {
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

                // Compact Preview-style icon switcher (matches PDFSidebarView cleanly with zero text wrapping)
                HStack(spacing: 2) {
                    ForEach(SidebarTab.allCases, id: \.self) { tab in
                        let selected = sidebarTab == tab
                        let showBadgeDot = (tab == .bookmarks && !doc.bookmarks.isEmpty)
                        let tabHelp: String = {
                            if tab == .bookmarks && !doc.bookmarks.isEmpty {
                                return "Bookmarks (\(doc.bookmarks.count))"
                            }
                            return tab.rawValue
                        }()
                        Button { sidebarTab = tab } label: {
                            ZStack(alignment: .topTrailing) {
                                Image(systemName: tab.icon)
                                    .font(.system(size: 12.5, weight: .semibold))
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 5.5)
                                if showBadgeDot {
                                    Circle()
                                        .fill(Color.accentColor)
                                        .frame(width: 5, height: 5)
                                        .padding(.top, 3)
                                        .padding(.trailing, 8)
                                }
                            }
                            .background(selected ? Color.accentColor.opacity(0.18) : Color.clear)
                            .foregroundColor(selected ? .accentColor : .primary.opacity(0.72))
                            .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
                            .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
                        }
                        .buttonStyle(.plain)
                        .help(tabHelp)
                        .accessibilityLabel(tabHelp)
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

            Divider().opacity(0.45)

            switch sidebarTab {
            case .outline:
                outlineTabBody
            case .bookmarks:
                bookmarksTabBody
            case .info:
                infoTabBody
            }
        }
        .frame(width: 248)
        .frame(maxHeight: .infinity)
        .liquidGlassSidebarSurface(isDark: isDark)
    }

    private var outlineTabBody: some View {
        let items = parseResult.outline
        let filtered: [MarkdownOutlineItem] = outlineFilter.trimmingCharacters(in: .whitespaces).isEmpty
            ? items
            : items.filter { $0.text.localizedCaseInsensitiveContains(outlineFilter) }

        return VStack(spacing: 0) {
            if items.isEmpty {
                VStack(spacing: 10) {
                    Spacer()
                    Image(systemName: "list.bullet.indent")
                        .font(.system(size: 26, weight: .light))
                        .foregroundColor(.secondary.opacity(0.6))
                    Text("No Headings")
                        .font(.system(size: 13, weight: .semibold))
                    Text("Add # headings to build an interactive outline.")
                        .font(.system(size: 11.5))
                        .foregroundColor(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 20)
                    Spacer()
                }
            } else {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 11))
                        .foregroundColor(.secondary)
                    TextField("Filter outline…", text: $outlineFilter)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12))
                    if !outlineFilter.isEmpty {
                        Button { outlineFilter = "" } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 11.5))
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

                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        ForEach(filtered) { item in
                            let isActive = model.markdownActiveHeadingId == item.id
                            Button {
                                jumpToHeading(item.id)
                            } label: {
                                HStack(spacing: 6) {
                                    Text(item.text)
                                        .font(.system(size: item.level == 1 ? 12.5 : 12, weight: item.level <= 2 ? .semibold : .regular))
                                        .foregroundColor(isActive ? .accentColor : .primary.opacity(item.level <= 2 ? 0.92 : 0.78))
                                        .lineLimit(2)
                                        .multilineTextAlignment(.leading)
                                    Spacer(minLength: 4)
                                }
                                .padding(.leading, CGFloat(max(0, item.level - 1)) * 12 + 8)
                                .padding(.trailing, 8)
                                .padding(.vertical, 6)
                                .background(isActive ? Color.accentColor.opacity(0.14) : Color.clear)
                                .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .pointingHand()
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.bottom, 16)
                }
                .liquidGlassSoftScrollEdges(.vertical)
            }
        }
    }

    private var bookmarksTabBody: some View {
        let bookmarks = doc.bookmarks
        return VStack(spacing: 0) {
            Button {
                toggleCurrentHeadingBookmark()
            } label: {
                Label(
                    isActiveHeadingBookmarked ? "Remove Current Bookmark" : "Bookmark Current Section",
                    systemImage: isActiveHeadingBookmarked ? "bookmark.slash" : "bookmark.fill"
                )
                .font(.system(size: 12, weight: .semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.85)
                .padding(.horizontal, 10)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 7)
                .background(Color.accentColor.opacity(0.14))
                .foregroundColor(.accentColor)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            .buttonStyle(.plain)
            .padding(10)
            .pointingHand()

            if bookmarks.isEmpty {
                VStack(spacing: 8) {
                    Spacer()
                    Image(systemName: "bookmark")
                        .font(.system(size: 26, weight: .light))
                        .foregroundColor(.secondary.opacity(0.6))
                    Text("No Bookmarks")
                        .font(.system(size: 13, weight: .semibold))
                    Text("Save key headings to jump back quickly.")
                        .font(.system(size: 11.5))
                        .foregroundColor(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 20)
                    Spacer()
                }
            } else {
                ScrollView {
                    LazyVStack(spacing: 4) {
                        ForEach(bookmarks) { bm in
                            HStack(spacing: 6) {
                                Button {
                                    jumpToHeading(bm.headingId)
                                } label: {
                                    HStack(spacing: 6) {
                                        Image(systemName: "bookmark.fill")
                                            .font(.system(size: 10.5))
                                            .foregroundColor(.accentColor)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(bm.title)
                                                .font(.system(size: 12, weight: .medium))
                                                .foregroundColor(.primary)
                                                .lineLimit(1)
                                            Text("Line \(bm.line)")
                                                .font(.system(size: 10.5).monospacedDigit())
                                                .foregroundColor(.secondary)
                                        }
                                        Spacer()
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .pointingHand()

                                Button {
                                    model.updateMarkdownDocument { d in
                                        d.bookmarks.removeAll { $0.id == bm.id }
                                    }
                                } label: {
                                    Image(systemName: "trash")
                                        .font(.system(size: 11))
                                        .foregroundColor(.secondary)
                                        .frame(width: 22, height: 22)
                                }
                                .buttonStyle(.plain)
                                .help("Delete Bookmark")
                                .pointingHand()
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .background(Color.primary.opacity(0.04))
                            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.bottom, 16)
                }
                .liquidGlassSoftScrollEdges(.vertical)
            }
        }
    }

    private var infoTabBody: some View {
        let stats = parseResult.stats
        return ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                // Document stats grid
                VStack(alignment: .leading, spacing: 8) {
                    Text("Statistics")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundColor(.secondary)
                    LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 8) {
                        statCard(label: "Words", value: "\(stats.wordCount)")
                        statCard(label: "Read Time", value: stats.readingTimeMinutes == 0 ? "<1 min" : "\(stats.readingTimeMinutes) min")
                        statCard(label: "Lines", value: "\(stats.lineCount)")
                        statCard(label: "Characters", value: "\(stats.characterCount)")
                        statCard(label: "Headings", value: "\(stats.headingCount)")
                        statCard(label: "Code / Tables", value: "\(stats.codeBlockCount) / \(stats.tableCount)")
                    }
                }

                // Linked File & Live Reload Status
                VStack(alignment: .leading, spacing: 8) {
                    Text("File & Live Sync")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundColor(.secondary)
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(doc.isLinkedToDisk ? (model.markdownHasUnsavedDiskEdits ? Color.orange : Color.green) : Color.secondary.opacity(0.5))
                                .frame(width: 7, height: 7)
                            Text(
                                doc.isLinkedToDisk
                                    ? (model.markdownHasUnsavedDiskEdits ? "Unsaved changes (live-linked)" : "Live-reloading from disk")
                                    : "Stored in Tissue Box library"
                            )
                            .font(.system(size: 11.5, weight: .medium))
                        }

                        if let path = doc.linkedFilePath, !path.isEmpty {
                            Text(path)
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundColor(.secondary)
                                .lineLimit(3)
                                .textSelection(.enabled)
                            #if os(macOS)
                            Button {
                                NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
                            } label: {
                                Label("Reveal in Finder", systemImage: "folder")
                                    .font(.system(size: 11.5, weight: .medium))
                            }
                            .liquidGlassButton()
                            .controlSize(.small)
                            .pointingHand()
                            #endif
                        } else {
                            Button {
                                exportAsMarkdown(linkAfterSave: true)
                            } label: {
                                Label("Save & Link .md on Disk…", systemImage: "link.badge.plus")
                                    .font(.system(size: 11.5, weight: .medium))
                            }
                            .liquidGlassButton()
                            .controlSize(.small)
                            .pointingHand()
                        }
                    }
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.primary.opacity(0.045))
                    .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                }

                // YAML Frontmatter
                if !parseResult.frontmatter.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Frontmatter")
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundColor(.secondary)
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(parseResult.frontmatter) { entry in
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(entry.key)
                                        .font(.system(size: 10.5, weight: .semibold))
                                        .foregroundColor(.secondary)
                                    Text(entry.value)
                                        .font(.system(size: 11.5))
                                        .foregroundColor(.primary)
                                        .textSelection(.enabled)
                                }
                                if entry.id != parseResult.frontmatter.last?.id {
                                    Divider().opacity(0.4)
                                }
                            }
                        }
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.primary.opacity(0.045))
                        .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                    }
                }
            }
            .padding(12)
        }
        .liquidGlassSoftScrollEdges(.vertical)
    }

    private func statCard(label: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value)
                .font(.system(size: 14, weight: .bold).monospacedDigit())
                .foregroundColor(.primary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            Text(label)
                .font(.system(size: 10.5))
                .foregroundColor(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.045))
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    // MARK: - Actions & Bridge Callbacks

    private var isActiveHeadingBookmarked: Bool {
        guard let activeId = model.markdownActiveHeadingId ?? parseResult.outline.first?.id else { return false }
        return doc.bookmarks.contains { $0.headingId == activeId }
    }

    private func wireWebControllerCallbacks() {
        let modelRef = model
        let editorRef = editorController
        let webRef = webController
        webRef.onToggleTask = { [weak modelRef] line in
            guard let modelRef, let current = modelRef.markdownDocument?.source else { return }
            let toggled = MarkdownDocumentEngine.toggleTaskCheckbox(in: current, atOneBasedLine: line)
            if toggled != current {
                modelRef.updateMarkdownDocument({ $0.source = toggled }, markDiskDirty: true)
            }
        }
        webRef.onCopyCode = { [weak modelRef] index in
            guard let modelRef, parseResult.codeBlocks.indices.contains(index) else { return }
            let code = parseResult.codeBlocks[index]
            #if os(macOS)
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(code, forType: .string)
            #else
            UIPasteboard.general.string = code
            #endif
            modelRef.showMarkdownToast("Copied code to clipboard")
        }
        webRef.onActiveHeading = { [weak modelRef] id in
            guard let modelRef else { return }
            if modelRef.markdownActiveHeadingId != id {
                modelRef.markdownActiveHeadingId = id
            }
        }
        webRef.onHeadingNavigated = { [weak modelRef] id in
            guard let modelRef else { return }
            if let prev = modelRef.markdownActiveHeadingId, prev != id {
                modelRef.markdownHeadingBackStack.append(prev)
                modelRef.markdownHeadingForwardStack.removeAll()
            }
            modelRef.markdownActiveHeadingId = id
        }
        webRef.onScrollRatio = { [weak modelRef, weak editorRef] ratio in
            if modelRef?.markdownDocument?.viewMode == .split {
                editorRef?.scrollToRatio(ratio)
            }
        }
        webRef.onScrollPosition = { [weak modelRef] ratio, scrollY, maxScroll in
            guard let modelRef else { return }
            let boardId = modelRef.activeLocationBoardId ?? mountedBoardId
            let next = FileLastLocation.markdown(
                scrollRatio: ratio,
                scrollTop: scrollY,
                maxScroll: maxScroll,
                editorScrollRatio: latestMarkdownLocation?.editorScrollRatio
            )
            latestMarkdownLocation = next
            modelRef.fileLocationStore.scheduleSave(next, for: boardId)
        }
        webRef.onSearchResult = { current, total in
            searchCurrent = current
            searchTotal = total
        }
        webRef.onDoubleClickPreview = { [weak modelRef, weak webRef, weak editorRef] in
            guard let modelRef,
                  modelRef.appSettings.markdownDoubleClickToEdit,
                  modelRef.markdownDocument?.viewMode == .read else { return }
            previewSelection = nil
            webRef?.clearSelection()
            modelRef.updateMarkdownDocument({ $0.viewMode = .edit }, isContentModification: false)
            editorRef?.requestFocus()
        }
        webRef.onTextSelection = { text, x, top, bottom in
            previewSelection = MarkdownPreviewSelection(text: text, x: x, top: top, bottom: bottom)
        }
        webRef.onClearSelection = {
            previewSelection = nil
        }
        webRef.onDropFilePayloads = { [weak modelRef] payloads, unsupported in
            modelRef?.handleDroppedFiles(payloads, unsupportedCount: unsupported, allowImages: false)
        }
        webRef.onFileDragHover = { [weak modelRef] hovering in
            modelRef?.isExternalFileDragTargeted = hovering
        }
    }

    @discardableResult
    private func handleEscapeKey() -> Bool {
        if previewSelection != nil {
            webController.clearSelection()
            previewSelection = nil
            return true
        }
        if model.showMarkdownSearch {
            closeSearchBar()
            return true
        }
        if showTypographyPopover {
            showTypographyPopover = false
            return true
        }
        if model.appSettings.markdownDoubleClickToEdit,
           model.markdownDocument?.viewMode == .edit {
            editorController.resignFocus()
            model.updateMarkdownDocument({ $0.viewMode = .read }, isContentModification: false)
            return true
        }
        return false
    }

    private func currentRenderOptions() -> MarkdownRenderOptions {
        MarkdownRenderOptions(
            isDarkMode: isDark,
            warmPaper: doc.warmPaper,
            fontSize: doc.fontSize,
            fontFamily: doc.fontFamily,
            pageWidth: doc.pageWidth,
            baseDirectoryURL: baseDirectoryURL,
            embeddedAssets: doc.embeddedAssets,
            interactive: true,
            title: currentBoardName
        )
    }

    private func commitRenderedResult(
        parsed: MarkdownParseResult,
        shellHTML: String?,
        forceFullShellReload: Bool,
        source: String,
        baseURL: URL?,
        embeddedAssets: [String: String]?
    ) {
        if let shellHTML {
            renderedHTML = shellHTML
        }
        if forceFullShellReload || shellReloadVersion == 0 {
            shellReloadVersion &+= 1
        }
        renderedBodyHTML = parsed.bodyHTML
        renderedBodyVersion &+= 1
        parseResult = parsed
        lastParsedSource = source
        lastParsedBaseURL = baseURL
        lastParsedEmbeddedAssets = embeddedAssets
        previewNeedsRebuild = false
        if model.markdownActiveHeadingId == nil {
            model.markdownActiveHeadingId = parsed.outline.first?.id
        }
    }

    private func rebuildRenderedHTMLForStyleChange() {
        guard doc.viewMode != .edit else {
            renderTask?.cancel()
            renderTask = nil
            previewNeedsRebuild = true
            return
        }
        // When the persistent WKWebView shell is already loaded for the current source,
        // `MarkdownWebPreview` observes `MarkdownPreviewStyle` directly and updates CSS
        // theme/font/width variables incrementally via `evaluateJavaScript` — zero re-parse and zero HTML reload.
        if !previewNeedsRebuild,
           renderedBodyVersion > 0,
           lastParsedSource == doc.source,
           lastParsedBaseURL == baseDirectoryURL,
           lastParsedEmbeddedAssets == doc.embeddedAssets {
            return
        }
        rebuildRenderedHTML(immediate: true)
    }

    private func rebuildRenderedHTML(immediate: Bool, forceFullShellReload: Bool = false) {
        renderTask?.cancel()
        renderTask = nil
        guard doc.viewMode != .edit else {
            previewNeedsRebuild = true
            return
        }

        renderRevision &+= 1
        let targetRevision = renderRevision
        let sourceSnapshot = doc.source
        let baseURLSnapshot = baseDirectoryURL
        let assetsSnapshot = doc.embeddedAssets
        let options = currentRenderOptions()
        let needsFullShell = forceFullShellReload || renderedHTML.isEmpty || (lastParsedBaseURL != baseURLSnapshot)

        if immediate {
            let parsed = MarkdownDocumentEngine.parse(
                sourceSnapshot,
                baseDirectoryURL: options.baseDirectoryURL,
                embeddedAssets: options.embeddedAssets,
                interactive: options.interactive
            )
            let shell = needsFullShell ? MarkdownDocumentEngine.wrapInHTMLDocument(bodyHTML: parsed.bodyHTML, options: options) : nil
            commitRenderedResult(
                parsed: parsed,
                shellHTML: shell,
                forceFullShellReload: needsFullShell,
                source: sourceSnapshot,
                baseURL: baseURLSnapshot,
                embeddedAssets: assetsSnapshot
            )
        } else {
            renderTask = Task { @MainActor in
                try? await Task.sleep(nanoseconds: 220_000_000)
                guard !Task.isCancelled, renderRevision == targetRevision, doc.viewMode != .edit else { return }
                let (parsed, shell) = await Task.detached(priority: .userInitiated) {
                    let p = MarkdownDocumentEngine.parse(
                        sourceSnapshot,
                        baseDirectoryURL: options.baseDirectoryURL,
                        embeddedAssets: options.embeddedAssets,
                        interactive: options.interactive
                    )
                    let s = needsFullShell ? MarkdownDocumentEngine.wrapInHTMLDocument(bodyHTML: p.bodyHTML, options: options) : nil
                    return (p, s)
                }.value
                guard !Task.isCancelled, renderRevision == targetRevision, doc.viewMode != .edit else { return }
                commitRenderedResult(
                    parsed: parsed,
                    shellHTML: shell,
                    forceFullShellReload: needsFullShell,
                    source: sourceSnapshot,
                    baseURL: baseURLSnapshot,
                    embeddedAssets: assetsSnapshot
                )
            }
        }
    }

    private func jumpToHeading(_ id: String) {
        if let prev = model.markdownActiveHeadingId, prev != id {
            model.markdownHeadingBackStack.append(prev)
            model.markdownHeadingForwardStack.removeAll()
        }
        model.markdownActiveHeadingId = id
        if doc.viewMode == .edit {
            model.updateMarkdownDocument({ $0.viewMode = .split }, isContentModification: false)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                webController.scrollToHeading(id)
            }
        } else {
            webController.scrollToHeading(id)
        }
    }

    private func navigateHeadingBack() {
        guard let target = model.markdownHeadingBackStack.popLast() else { return }
        if let cur = model.markdownActiveHeadingId {
            model.markdownHeadingForwardStack.append(cur)
        }
        model.markdownActiveHeadingId = target
        webController.scrollToHeading(target)
    }

    private func navigateHeadingForward() {
        guard let target = model.markdownHeadingForwardStack.popLast() else { return }
        if let cur = model.markdownActiveHeadingId {
            model.markdownHeadingBackStack.append(cur)
        }
        model.markdownActiveHeadingId = target
        webController.scrollToHeading(target)
    }

    private func toggleCurrentHeadingBookmark() {
        let targetItem = parseResult.outline.first(where: { $0.id == model.markdownActiveHeadingId })
            ?? parseResult.outline.first
        guard let item = targetItem else {
            model.showMarkdownToast("Add a heading to bookmark")
            return
        }
        if let existingIdx = doc.bookmarks.firstIndex(where: { $0.headingId == item.id }) {
            model.updateMarkdownDocument { $0.bookmarks.remove(at: existingIdx) }
            model.showMarkdownToast("Removed bookmark")
        } else {
            let bm = MarkdownBookmark(headingId: item.id, title: item.text, line: item.line)
            model.updateMarkdownDocument { $0.bookmarks.append(bm) }
            model.showMarkdownToast("Bookmarked \"\(item.text)\"")
        }
    }

    private func toggleSearchBar() {
        if model.showMarkdownSearch {
            closeSearchBar()
        } else {
            if doc.viewMode == .edit {
                model.updateMarkdownDocument({ $0.viewMode = .split }, isContentModification: false)
            }
            model.showMarkdownSearch = true
            isSearchFieldFocused = true
        }
    }

    private func closeSearchBar() {
        searchDebounceTask?.cancel()
        searchDebounceTask = nil
        model.showMarkdownSearch = false
        searchQuery = ""
        searchCurrent = 0
        searchTotal = 0
        webController.clearSearch()
    }

    private func handleSaveCommand() {
        if doc.isLinkedToDisk {
            _ = model.saveMarkdownToDisk()
        } else {
            exportAsMarkdown(linkAfterSave: true)
        }
    }

    private func printDocument() {
        let printOptions = MarkdownRenderOptions(
            isDarkMode: false,
            warmPaper: false,
            fontSize: doc.fontSize,
            fontFamily: doc.fontFamily,
            pageWidth: .comfortable,
            baseDirectoryURL: baseDirectoryURL,
            embeddedAssets: doc.embeddedAssets,
            interactive: false,
            title: currentBoardName
        )
        let built = MarkdownDocumentEngine.buildHTMLDocument(source: doc.source, options: printOptions)
        webController.printCurrentDocument(html: built.html, baseURL: baseDirectoryURL, title: currentBoardName)
    }

    private func exportAsPDF() {
        guard !isExportingPDF else { return }
        isExportingPDF = true
        let rawBase = currentBoardName.replacingOccurrences(of: "/", with: "-")
        let strippedBase: String
        if rawBase.lowercased().hasSuffix(".markdown") {
            strippedBase = String(rawBase.dropLast(9))
        } else if rawBase.lowercased().hasSuffix(".md") {
            strippedBase = String(rawBase.dropLast(3))
        } else {
            strippedBase = rawBase
        }
        let safeBase = strippedBase.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Document" : strippedBase
        let printOptions = MarkdownRenderOptions(
            isDarkMode: false,
            warmPaper: doc.warmPaper,
            fontSize: doc.fontSize,
            fontFamily: doc.fontFamily,
            pageWidth: .comfortable,
            baseDirectoryURL: baseDirectoryURL,
            embeddedAssets: doc.embeddedAssets,
            interactive: false,
            title: currentBoardName
        )
        let built = MarkdownDocumentEngine.buildHTMLDocument(source: doc.source, options: printOptions)

        Task { @MainActor in
            let pdfData = await webController.exportPaginatedPDF(html: built.html, baseURL: baseDirectoryURL)
            isExportingPDF = false
            guard let pdfData, !pdfData.isEmpty else {
                model.lastErrorMessage = "Failed to generate PDF from Markdown document."
                return
            }
            isLinkingExportedMD = false
            exportDoc = ExportDocument(data: pdfData)
            exportContentType = .pdf
            exportFilename = "\(safeBase).pdf"
            showingFileExporter = true
        }
    }

    private func exportAsHTML() {
        let safeBase = currentBoardName.replacingOccurrences(of: "/", with: "-")
        let opts = MarkdownRenderOptions(
            isDarkMode: isDark,
            warmPaper: doc.warmPaper,
            fontSize: doc.fontSize,
            fontFamily: doc.fontFamily,
            pageWidth: doc.pageWidth,
            baseDirectoryURL: baseDirectoryURL,
            embeddedAssets: doc.embeddedAssets,
            interactive: false,
            title: currentBoardName
        )
        let built = MarkdownDocumentEngine.buildHTMLDocument(source: doc.source, options: opts)
        guard let data = built.html.data(using: .utf8) else { return }
        isLinkingExportedMD = false
        exportDoc = ExportDocument(data: data)
        exportContentType = .html
        exportFilename = "\(safeBase).html"
        showingFileExporter = true
    }

    private func exportAsMarkdown(linkAfterSave: Bool) {
        let safeBase = currentBoardName.replacingOccurrences(of: "/", with: "-")
        let data = Data(doc.source.utf8)
        isLinkingExportedMD = linkAfterSave
        exportDoc = ExportDocument(data: data)
        exportContentType = ExportDocument.markdownType
        exportFilename = safeBase.lowercased().hasSuffix(".md") ? safeBase : "\(safeBase).md"
        showingFileExporter = true
    }

    private func exportAsWB() {
        guard let data = model.saveData() else {
            model.lastErrorMessage = "Failed to encode .wb document."
            return
        }
        let safeBase = currentBoardName.replacingOccurrences(of: "/", with: "-")
        isLinkingExportedMD = false
        exportDoc = ExportDocument(data: data)
        exportContentType = ExportDocument.wbType
        exportFilename = "\(safeBase).wb"
        showingFileExporter = true
    }
}

// MARK: - Floating Markdown Preview Selection Action Pill (Copy · Look Up · Edit)

private struct MarkdownPreviewSelection: Equatable {
    let text: String
    let x: CGFloat
    let top: CGFloat
    let bottom: CGFloat
}

private struct MarkdownSelectionPopoverView: View {
    let selectedText: String
    let canSwitchToEdit: Bool
    let onLookUp: (String) -> Void
    let onSwitchToEdit: () -> Void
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

            // Look Up button (offline Apple Dictionary)
            if let term = lookupTerm {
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

            if canSwitchToEdit {
                Divider()
                    .frame(height: 18)
                    .opacity(0.35)

                Button(action: onSwitchToEdit) {
                    HStack(spacing: 4) {
                        Image(systemName: "square.and.pencil")
                            .font(.system(size: 11.5, weight: .semibold))
                        Text("Edit")
                            .font(.system(size: 12, weight: .semibold))
                    }
                    .foregroundColor(.primary)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 5)
                    .background(Color.primary.opacity(0.07))
                    .clipShape(Capsule())
                }
                .buttonStyle(.plain)
                .help("Edit Markdown")
                .pointingHand()
            }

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
        .liquidGlassCapsule()
    }

    private func copySelectionToPasteboard() {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(selectedText, forType: .string)
        #else
        UIPasteboard.general.string = selectedText
        #endif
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

private struct MarkdownWorkspaceLifecycleModifier: ViewModifier {
    var model: DrawingModel
    let doc: MarkdownDocument
    @Binding var mountedBoardId: String?
    @Binding var latestMarkdownLocation: FileLastLocation?
    @Binding var previewNeedsRebuild: Bool
    @Binding var renderedHTML: String
    @Binding var renderTask: Task<Void, Never>?
    @Binding var searchDebounceTask: Task<Void, Never>?
    @Binding var previewSelection: MarkdownPreviewSelection?
    let renderedBodyVersion: Int
    let webController: MarkdownWebViewController
    let editorController: MarkdownEditorController
    let wireWebControllerCallbacks: () -> Void
    let rebuildRenderedHTML: (_ immediate: Bool, _ forceFullShellReload: Bool) -> Void
    let rebuildForStyleChange: () -> Void

    func body(content: Content) -> some View {
        content
            .onAppear {
                let boardId = model.activeLocationBoardId
                mountedBoardId = boardId
                wireWebControllerCallbacks()
                if let saved = model.fileLocationStore.location(for: boardId), saved.kind == .markdown {
                    latestMarkdownLocation = saved
                    webController.pendingInitialRestore = saved
                    if doc.viewMode == .edit || doc.viewMode == .split {
                        let targetRatio = saved.editorScrollRatio ?? saved.scrollRatio ?? 0
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
                            editorController.scrollToRatio(targetRatio)
                        }
                    }
                }
                if doc.viewMode == .edit {
                    previewNeedsRebuild = true
                } else {
                    rebuildRenderedHTML(true, false)
                }
                model.startMarkdownFileWatcherIfLinked()
            }
            .onChange(of: model.currentBoardId) { oldId, newId in
                if let newId, !newId.isEmpty {
                    mountedBoardId = newId
                    if let loc = latestMarkdownLocation {
                        model.fileLocationStore.save(loc, for: newId)
                    }
                }
                if oldId != nil && newId != oldId {
                    if doc.viewMode == .edit {
                        renderTask?.cancel()
                        renderTask = nil
                        previewNeedsRebuild = true
                        renderedHTML = ""
                    } else {
                        rebuildRenderedHTML(true, true)
                    }
                }
            }
            .onDisappear {
                webController.detachCallbacks()
                renderTask?.cancel()
                renderTask = nil
                searchDebounceTask?.cancel()
                searchDebounceTask = nil
                if let loc = latestMarkdownLocation, let id = model.activeLocationBoardId ?? mountedBoardId {
                    model.fileLocationStore.save(loc, for: id)
                }
                model.fileLocationStore.flush()
                if model.activeLocationBoardId == mountedBoardId || model.showWelcome {
                    model.stopMarkdownFileWatcher()
                    model.flushAutoSave()
                }
            }
            .onChange(of: doc.source) { _, _ in
                rebuildRenderedHTML(false, false)
            }
            .onChange(of: doc.viewMode) { oldMode, newMode in
                if newMode == .edit {
                    renderTask?.cancel()
                    renderTask = nil
                    previewSelection = nil
                } else if oldMode == .edit || previewNeedsRebuild || renderedBodyVersion == 0 {
                    rebuildRenderedHTML(true, false)
                }
                if let latest = latestMarkdownLocation {
                    if newMode == .read || newMode == .split {
                        webController.pendingInitialRestore = latest
                        webController.restoreInitialLocation(latest)
                    }
                    if newMode == .edit || newMode == .split {
                        let targetRatio = latest.editorScrollRatio ?? latest.scrollRatio ?? 0
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) {
                            editorController.scrollToRatio(targetRatio)
                        }
                    }
                }
            }
            .onChange(of: doc.fontSize) { _, _ in rebuildForStyleChange() }
            .onChange(of: doc.fontFamily) { _, _ in rebuildForStyleChange() }
            .onChange(of: doc.pageWidth) { _, _ in rebuildForStyleChange() }
            .onChange(of: doc.warmPaper) { _, _ in rebuildForStyleChange() }
            .onChange(of: model.appSettings.isDarkMode) { _, _ in rebuildForStyleChange() }
    }
}

private struct MarkdownWorkspaceTriggersAndExportModifier: ViewModifier {
    var model: DrawingModel
    @Binding var showingFileExporter: Bool
    let exportDoc: ExportDocument
    let exportContentType: UTType
    let exportFilename: String
    @Binding var isLinkingExportedMD: Bool
    let onFocusSearch: () -> Void
    let printDocument: () -> Void
    let handleSaveCommand: () -> Void
    let exportAsPDF: () -> Void
    let exportAsHTML: () -> Void
    let exportAsMarkdown: () -> Void
    let exportAsWB: () -> Void

    func body(content: Content) -> some View {
        content
            .onChange(of: model.markdownSearchFocusTrigger) { _, _ in
                onFocusSearch()
            }
            .onChange(of: model.markdownPendingPrintTrigger) { _, _ in
                guard model.markdownPendingPrintTrigger > 0 else { return }
                printDocument()
            }
            .onChange(of: model.markdownPendingSaveTrigger) { _, _ in
                guard model.markdownPendingSaveTrigger > 0 else { return }
                handleSaveCommand()
            }
            .onChange(of: model.markdownPendingExportPDFTrigger) { _, _ in
                guard model.markdownPendingExportPDFTrigger > 0 else { return }
                exportAsPDF()
            }
            .onChange(of: model.markdownPendingExportHTMLTrigger) { _, _ in
                guard model.markdownPendingExportHTMLTrigger > 0 else { return }
                exportAsHTML()
            }
            .onChange(of: model.markdownPendingExportMDTrigger) { _, _ in
                guard model.markdownPendingExportMDTrigger > 0 else { return }
                exportAsMarkdown()
            }
            .onChange(of: model.markdownPendingExportWBTrigger) { _, _ in
                guard model.markdownPendingExportWBTrigger > 0 else { return }
                exportAsWB()
            }
            .fileExporter(
                isPresented: $showingFileExporter,
                document: exportDoc,
                contentType: exportContentType,
                defaultFilename: exportFilename
            ) { result in
                switch result {
                case .success(let savedURL):
                    if isLinkingExportedMD {
                        isLinkingExportedMD = false
                        model.linkMarkdownToURL(savedURL)
                    } else {
                        model.showMarkdownToast("Saved \(savedURL.lastPathComponent)")
                    }
                case .failure(let error):
                    isLinkingExportedMD = false
                    model.lastErrorMessage = "Export failed: \(error.localizedDescription)"
                }
            }
    }
}
