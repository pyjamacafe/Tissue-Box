import CoreGraphics
import Foundation
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Markdown Document Data Structures

nonisolated struct MarkdownOutlineItem: Identifiable, Equatable, Sendable {
    let id: String
    let level: Int
    let text: String
    let line: Int
}

nonisolated struct MarkdownFrontmatterEntry: Identifiable, Equatable, Sendable {
    let id: String
    let key: String
    let value: String
}

nonisolated struct MarkdownStats: Equatable, Sendable {
    let wordCount: Int
    let characterCount: Int
    let lineCount: Int
    let readingTimeMinutes: Int
    let headingCount: Int
    let codeBlockCount: Int
    let tableCount: Int
}

nonisolated struct MarkdownParseResult: Equatable, Sendable {
    let bodyHTML: String
    let outline: [MarkdownOutlineItem]
    let frontmatter: [MarkdownFrontmatterEntry]
    let stats: MarkdownStats
    let codeBlocks: [String]
}

nonisolated struct MarkdownRenderOptions: Equatable, Sendable {
    var isDarkMode: Bool = false
    var warmPaper: Bool = false
    var fontSize: Double = 16.0
    var fontFamily: MarkdownFontFamily = .sans
    var pageWidth: MarkdownPageWidth = .comfortable
    var baseDirectoryURL: URL? = nil
    var embeddedAssets: [String: String]? = nil
    var interactive: Bool = true
    var title: String = "Markdown Document"
}

// MARK: - Thread-Safe Bounded Render Caches

private nonisolated final class MarkdownBoundedStringCache: @unchecked Sendable {
    private let cache = NSCache<NSString, NSString>()

    init(countLimit: Int, totalCostLimit: Int) {
        cache.countLimit = countLimit
        cache.totalCostLimit = totalCostLimit
    }

    func value(forKey key: String) -> String? {
        cache.object(forKey: key as NSString) as String?
    }

    func setValue(_ value: String, forKey key: String) {
        cache.setObject(value as NSString, forKey: key as NSString, cost: max(1, value.utf8.count))
    }

    func removeAll() {
        cache.removeAllObjects()
    }
}

// MARK: - Pure-Swift CommonMark + GFM Parser & HTML Document Builder

nonisolated enum MarkdownDocumentEngine {

    // Bounded, thread-safe caches for expensive preview/render artifacts:
    // - Local image disk read + base64 data URI (keyed by canonical path + size + mtime)
    // - Compiled LaTeX -> MathML output (keyed by display mode + source expression)
    // - Rendered Mermaid -> SVG HTML output (keyed by diagram source)
    private static let localImageDataURICache = MarkdownBoundedStringCache(
        countLimit: 48,
        totalCostLimit: 64 * 1024 * 1024
    )
    private static let mathMLCache = MarkdownBoundedStringCache(
        countLimit: 512,
        totalCostLimit: 8 * 1024 * 1024
    )
    private static let mermaidSVGCache = MarkdownBoundedStringCache(
        countLimit: 128,
        totalCostLimit: 16 * 1024 * 1024
    )

    private static func cachedRenderMathML(_ latex: String, display: Bool) -> String {
        let key = "\(display ? "D" : "I"):\(latex)"
        if let hit = mathMLCache.value(forKey: key) {
            return hit
        }
        let rendered = LaTeXMathMLConverter.render(latex, display: display)
        mathMLCache.setValue(rendered, forKey: key)
        return rendered
    }

    private static func cachedRenderMermaid(_ source: String) -> String {
        if let hit = mermaidSVGCache.value(forKey: source) {
            return hit
        }
        let rendered = MermaidSVGRenderer.render(source)
        mermaidSVGCache.setValue(rendered, forKey: source)
        return rendered
    }

    static func clearCaches() {
        localImageDataURICache.removeAll()
        mathMLCache.removeAll()
        mermaidSVGCache.removeAll()
    }

    // Hoisted constant inline delimiter tokens & sanitizer tag sets (avoids per-char heap allocations)
    private static let tokCloseLatexParen: [Character] = ["\\", ")"]
    private static let tokDoubleDollar: [Character] = ["$", "$"]
    private static let tokCloseBracket: [Character] = ["]"]
    private static let tokCommentOpen: [Character] = ["<", "!", "-", "-"]
    private static let tokCommentClose: [Character] = ["-", "-", ">"]
    private static let tokTripleStar: [Character] = ["*", "*", "*"]
    private static let tokTripleUnderscore: [Character] = ["_", "_", "_"]
    private static let tokDoubleStar: [Character] = ["*", "*"]
    private static let tokDoubleUnderscore: [Character] = ["_", "_"]
    private static let tokDoubleTilde: [Character] = ["~", "~"]
    private static let tokDoubleEquals: [Character] = ["=", "="]
    private static let tokHTTPSPrefix: [Character] = Array("https://")
    private static let tokHTTPPrefix: [Character] = Array("http://")
    private static let stripWithBodyTags: Set<String> = ["script", "iframe", "style", "object", "embed", "applet", "noscript"]
    private static let safeInlineHTMLTags: Set<String> = ["u", "sup", "sub", "kbd", "mark", "del", "s", "em", "strong", "b", "i"]

    // MARK: - Starter Template

    static let defaultStarterTemplate: String = """
    # Untitled Document

    Welcome to **CafeScribble Markdown** — write in clean Markdown with live preview, LaTeX math, and Mermaid diagrams.

    > [!TIP]
    > Switch between **Read**, **Split**, and **Edit** modes in the top bar, or click **Save as PDF** to save a paginated PDF copy.

    ## Quick Reference

    - [x] Headings, lists, tables, and task checklists
    - [x] Inline math like $E = mc^2$ and display equations
    - [ ] Add your own notes below

    $$
    \\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}
    $$

    ```mermaid
    flowchart LR
        A[Write Markdown] --> B{Preview Live}
        B -->|Export| C[PDF / HTML]
        B -->|Annotate| D[Sketch on PDF]
    ```
    """

    // MARK: - Public Entry Points

    /// Parses CommonMark + GFM source into strictly sanitized HTML, TOC outline, YAML frontmatter,
    /// document statistics, and extracted raw code blocks (for one-click Copy).
    static func parse(
        _ source: String,
        baseDirectoryURL: URL? = nil,
        embeddedAssets: [String: String]? = nil,
        interactive: Bool = true
    ) -> MarkdownParseResult {
        let normalized = source
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let allLines = normalized.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)

        // 1. Extract optional YAML frontmatter at top of document
        let (frontmatter, contentStartIdx) = extractFrontmatter(from: allLines)

        // 2. Pre-scan reference link definitions & footnote definitions outside code fences
        let preScan = prescanDefinitions(lines: allLines, startIndex: contentStartIdx)

        // 3. Parse block structure
        var context = ParseContext(
            refLinks: preScan.refLinks,
            footnoteDefs: preScan.footnoteDefs,
            baseDirectoryURL: baseDirectoryURL,
            embeddedAssets: embeddedAssets,
            interactive: interactive
        )

        var html = ""
        if !frontmatter.isEmpty {
            html += renderFrontmatterHTML(frontmatter)
        }

        html += parseBlocks(
            lines: allLines,
            startIndex: contentStartIdx,
            endIndex: allLines.count,
            skipLineIndices: preScan.definitionLineIndices,
            context: &context
        )

        // 4. Append rendered footnote section if any footnotes were referenced
        if !context.usedFootnotes.isEmpty {
            html += renderFootnotesSection(context: &context)
        }

        let stats = computeStats(
            source: normalized,
            lineCount: allLines.count,
            headingCount: context.outline.count,
            codeBlockCount: context.codeBlocks.count,
            tableCount: context.tableCount
        )

        return MarkdownParseResult(
            bodyHTML: html,
            outline: context.outline,
            frontmatter: frontmatter,
            stats: stats,
            codeBlocks: context.codeBlocks
        )
    }

    /// Builds a complete standalone HTML5 document shared across WKWebView preview, HTML export, Print, and PDF export.
    static func buildHTMLDocument(
        source: String,
        options: MarkdownRenderOptions
    ) -> (html: String, parsed: MarkdownParseResult) {
        let parsed = parse(
            source,
            baseDirectoryURL: options.baseDirectoryURL,
            embeddedAssets: options.embeddedAssets,
            interactive: options.interactive
        )
        let html = wrapInHTMLDocument(bodyHTML: parsed.bodyHTML, options: options)
        return (html, parsed)
    }

    /// Wraps already-parsed body HTML into a full themed standalone HTML5 document.
    static func wrapInHTMLDocument(bodyHTML: String, options: MarkdownRenderOptions) -> String {
        let clampedFont = min(max(options.fontSize, 12.0), 26.0)
        let themeClass: String
        if options.isDarkMode {
            themeClass = "theme-dark"
        } else if options.warmPaper {
            themeClass = "theme-warm"
        } else {
            themeClass = "theme-light"
        }

        let fontStack: String
        switch options.fontFamily {
        case .sans:
            fontStack = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', system-ui, sans-serif"
        case .serif:
            fontStack = "'New York', 'Iowan Old Style', Georgia, 'Times New Roman', serif"
        case .mono:
            fontStack = "'SF Mono', ui-monospace, Menlo, Monaco, Consolas, monospace"
        }

        let interactiveScript = options.interactive ? interactiveBridgeScript : ""

        return """
        <!DOCTYPE html>
        <html lang="en" class="\(themeClass)">
        <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>\(escapeHTML(options.title))</title>
        <style>
        \(documentCSS(fontStack: fontStack, fontSize: clampedFont, maxWidth: options.pageWidth.maxWidthCSS, interactive: options.interactive))
        </style>
        </head>
        <body>
        <article class="md-article" id="md-root">
        \(bodyHTML)
        </article>
        \(interactiveScript)
        </body>
        </html>
        """
    }

    /// Fast word count helper used for `BoardMeta.markdownWordCount` without full HTML rendering.
    static func quickWordCount(_ source: String) -> Int {
        var count = 0
        var inWord = false
        for scalar in source.unicodeScalars {
            if CharacterSet.alphanumerics.contains(scalar) {
                if !inWord {
                    count += 1
                    inWord = true
                }
            } else if scalar != "'" && scalar != "-" {
                inWord = false
            }
        }
        return count
    }

    /// Toggles a GFM task checkbox (`- [ ]` ↔ `- [x]`) on the given 1-based line number in Markdown source.
    static func toggleTaskCheckbox(in source: String, atOneBasedLine lineNumber: Int) -> String {
        let lineEnding = source.contains("\r\n") ? "\r\n" : "\n"
        var lines = source
            .replacingOccurrences(of: "\r\n", with: "\n")
            .split(separator: "\n", omittingEmptySubsequences: false)
            .map(String.init)
        let idx = lineNumber - 1
        guard lines.indices.contains(idx) else { return source }
        let line = lines[idx]

        // Match optional leading whitespace + optional blockquote `>` + list marker (-, *, +, 1.) + [ ] or [x]/[X]
        if let range = line.range(of: #"^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]"#, options: .regularExpression) {
            let matched = String(line[range])
            let toggled: String
            if matched.hasSuffix("[ ]") {
                toggled = String(matched.dropLast(3)) + "[x]"
            } else {
                toggled = String(matched.dropLast(3)) + "[ ]"
            }
            lines[idx] = line.replacingCharacters(in: range, with: toggled)
            return lines.joined(separator: lineEnding)
        }
        return source
    }

    /// Deterministic GitHub-style heading slug generator (`Hello World!` → `hello-world`).
    static func slugify(_ rawHeadingText: String) -> String {
        let plain = stripInlineMarkdownForPlainText(rawHeadingText)
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        var out = ""
        for ch in plain {
            if ch.isLetter || ch.isNumber || ch == "_" {
                out.append(ch)
            } else if ch == " " || ch == "-" {
                out.append("-")
            }
        }
        // Collapse repeated hyphens only from spaces if empty, preserve single hyphens cleanly
        while out.hasPrefix("-") { out.removeFirst() }
        while out.hasSuffix("-") { out.removeLast() }
        return out.isEmpty ? "section" : out
    }

    // MARK: - Context & Pre-Scan

    private struct RefLinkDef {
        let url: String
        let title: String?
    }

    private struct PreScanResult {
        var refLinks: [String: RefLinkDef] = [:]
        var footnoteDefs: [String: String] = [:]
        var definitionLineIndices: Set<Int> = []
    }

    private struct ParseContext {
        let refLinks: [String: RefLinkDef]
        let footnoteDefs: [String: String]
        let baseDirectoryURL: URL?
        let embeddedAssets: [String: String]?
        let interactive: Bool

        var slugCounts: [String: Int] = [:]
        var outline: [MarkdownOutlineItem] = []
        var codeBlocks: [String] = []
        var tableCount: Int = 0
        var usedFootnotes: [String] = []
        var footnoteIndexMap: [String: Int] = [:]

        mutating func nextSlug(for text: String) -> String {
            let base = MarkdownDocumentEngine.slugify(text)
            let prev = slugCounts[base] ?? 0
            slugCounts[base] = prev + 1
            return prev == 0 ? base : "\(base)-\(prev + 1)"
        }

        mutating func registerFootnote(_ key: String) -> Int {
            if let existing = footnoteIndexMap[key] { return existing }
            let idx = usedFootnotes.count + 1
            usedFootnotes.append(key)
            footnoteIndexMap[key] = idx
            return idx
        }
    }

    private static func extractFrontmatter(from lines: [String]) -> ([MarkdownFrontmatterEntry], Int) {
        guard !lines.isEmpty else { return ([], 0) }
        let first = lines[0].trimmingCharacters(in: .whitespaces)
        guard first == "---" else { return ([], 0) }

        var closeIdx: Int? = nil
        for i in 1..<lines.count {
            let t = lines[i].trimmingCharacters(in: .whitespaces)
            if t == "---" || t == "..." {
                closeIdx = i
                break
            }
        }
        guard let end = closeIdx, end > 1 else { return ([], 0) }

        var entries: [MarkdownFrontmatterEntry] = []
        var currentKey: String? = nil
        var currentVal: String = ""

        func flushEntry() {
            if let k = currentKey {
                let cleaned = cleanYAMLValue(currentVal)
                entries.append(MarkdownFrontmatterEntry(id: "\(entries.count)-\(k)", key: k, value: cleaned))
                currentKey = nil
                currentVal = ""
            }
        }

        for i in 1..<end {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty || trimmed.hasPrefix("#") { continue }

            // Indented YAML list item (`  - tag`)
            if (line.hasPrefix(" ") || line.hasPrefix("\t")) && trimmed.hasPrefix("- ") {
                let item = cleanYAMLValue(String(trimmed.dropFirst(2)))
                if currentKey != nil {
                    currentVal = currentVal.isEmpty ? item : "\(currentVal), \(item)"
                }
                continue
            }

            if let colon = line.firstIndex(of: ":") {
                let key = String(line[..<colon]).trimmingCharacters(in: .whitespaces)
                if !key.isEmpty && !key.contains(" ") {
                    flushEntry()
                    currentKey = key
                    currentVal = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
                    continue
                }
            }
            // Continuation line
            if currentKey != nil {
                currentVal = currentVal.isEmpty ? trimmed : "\(currentVal) \(trimmed)"
            }
        }
        flushEntry()

        guard !entries.isEmpty else { return ([], 0) }
        return (entries, end + 1)
    }

    private static func cleanYAMLValue(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.count >= 2 && ((s.hasPrefix("\"") && s.hasSuffix("\"")) || (s.hasPrefix("'") && s.hasSuffix("'"))) {
            s = String(s.dropFirst().dropLast())
        }
        if s.hasPrefix("[") && s.hasSuffix("]") {
            let inner = String(s.dropFirst().dropLast())
            s = inner.split(separator: ",").map { cleanYAMLValue(String($0)) }.joined(separator: ", ")
        }
        return s
    }

    private static func prescanDefinitions(lines: [String], startIndex: Int) -> PreScanResult {
        var res = PreScanResult()
        var inFenceChar: Character? = nil
        var inFenceLen = 0
        var i = startIndex

        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if let fc = inFenceChar {
                if isClosingFence(trimmed, char: fc, minLength: inFenceLen) {
                    inFenceChar = nil
                    inFenceLen = 0
                }
                i += 1
                continue
            }
            if let (fc, fl, _) = parseOpeningFence(trimmed) {
                inFenceChar = fc
                inFenceLen = fl
                i += 1
                continue
            }

            // Footnote definition: [^id]: content
            if trimmed.hasPrefix("[^"),
               let closeBracket = trimmed.range(of: "]:") {
                let key = String(trimmed[trimmed.index(trimmed.startIndex, offsetBy: 2)..<closeBracket.lowerBound])
                    .trimmingCharacters(in: .whitespaces)
                if !key.isEmpty && !key.contains(" ") {
                    var body = String(trimmed[closeBracket.upperBound...]).trimmingCharacters(in: .whitespaces)
                    res.definitionLineIndices.insert(i)
                    var j = i + 1
                    while j < lines.count {
                        let next = lines[j]
                        if next.hasPrefix("    ") || next.hasPrefix("\t") {
                            body += "\n" + next.trimmingCharacters(in: .whitespaces)
                            res.definitionLineIndices.insert(j)
                            j += 1
                        } else {
                            break
                        }
                    }
                    res.footnoteDefs[key] = body
                    i = j
                    continue
                }
            }

            // Reference link definition: [label]: url "optional title"
            if trimmed.hasPrefix("["),
               !trimmed.hasPrefix("[^"),
               let closeColon = trimmed.range(of: "]:") {
                let label = String(trimmed[trimmed.index(after: trimmed.startIndex)..<closeColon.lowerBound])
                    .trimmingCharacters(in: .whitespaces)
                    .lowercased()
                let rest = String(trimmed[closeColon.upperBound...]).trimmingCharacters(in: .whitespaces)
                if !label.isEmpty && !rest.isEmpty {
                    let (url, title) = parseLinkTargetAndTitle(rest)
                    if !url.isEmpty {
                        res.refLinks[label] = RefLinkDef(url: url, title: title)
                        res.definitionLineIndices.insert(i)
                    }
                }
            }

            i += 1
        }
        return res
    }

    // MARK: - Block Parser

    private static func parseBlocks(
        lines: [String],
        startIndex: Int,
        endIndex: Int,
        skipLineIndices: Set<Int>,
        context: inout ParseContext
    ) -> String {
        var html = ""
        var i = startIndex

        while i < endIndex {
            if skipLineIndices.contains(i) {
                i += 1
                continue
            }
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty {
                i += 1
                continue
            }

            // 1. Fenced code blocks (``` or ~~~)
            if let (fenceChar, fenceLen, infoString) = parseOpeningFence(trimmed) {
                let startLine = i + 1
                i += 1
                var codeLines: [String] = []
                while i < endIndex {
                    let curTrimmed = lines[i].trimmingCharacters(in: .whitespaces)
                    if isClosingFence(curTrimmed, char: fenceChar, minLength: fenceLen) {
                        i += 1
                        break
                    }
                    codeLines.append(lines[i])
                    i += 1
                }
                let lang = infoString.split(whereSeparator: \.isWhitespace).first.map { String($0).lowercased() } ?? ""
                let rawCode = codeLines.joined(separator: "\n")
                if lang == "math" || lang == "latex" || lang == "tex" {
                    let mathML = cachedRenderMathML(rawCode, display: true)
                    html += "<div class=\"md-math-display\" data-line=\"\(startLine)\">\(mathML)</div>\n"
                } else if lang == "mermaid" {
                    html += cachedRenderMermaid(rawCode) + "\n"
                } else {
                    html += renderCodeBlockHTML(lines: codeLines, rawCode: rawCode, language: lang.isEmpty ? nil : lang, startLine: startLine, context: &context)
                }
                continue
            }

            // 2. Display math blocks ($$ ... $$)
            if trimmed.hasPrefix("$$") {
                let startLine = i + 1
                let afterOpen = String(trimmed.dropFirst(2))
                if let closeRange = afterOpen.range(of: "$$"), !afterOpen.trimmingCharacters(in: .whitespaces).isEmpty {
                    let expr = String(afterOpen[..<closeRange.lowerBound])
                    let mathML = cachedRenderMathML(expr, display: true)
                    html += "<div class=\"md-math-display\" data-line=\"\(startLine)\">\(mathML)</div>\n"
                    i += 1
                    continue
                } else if afterOpen.trimmingCharacters(in: .whitespaces).isEmpty || !afterOpen.contains("$$") {
                    var mathLines: [String] = []
                    if !afterOpen.trimmingCharacters(in: .whitespaces).isEmpty {
                        mathLines.append(afterOpen)
                    }
                    i += 1
                    while i < endIndex {
                        let cur = lines[i]
                        let curTrim = cur.trimmingCharacters(in: .whitespaces)
                        if curTrim == "$$" {
                            i += 1
                            break
                        } else if let endR = cur.range(of: "$$") {
                            mathLines.append(String(cur[..<endR.lowerBound]))
                            i += 1
                            break
                        }
                        mathLines.append(cur)
                        i += 1
                    }
                    let expr = mathLines.joined(separator: "\n")
                    let mathML = cachedRenderMathML(expr, display: true)
                    html += "<div class=\"md-math-display\" data-line=\"\(startLine)\">\(mathML)</div>\n"
                    continue
                }
            }

            // 3. ATX Headings (# .. ######)
            if let (level, headingText) = parseATXHeading(trimmed) {
                let lineNum = i + 1
                let plainText = stripInlineMarkdownForPlainText(headingText)
                let slug = context.nextSlug(for: headingText)
                context.outline.append(MarkdownOutlineItem(id: slug, level: level, text: plainText, line: lineNum))
                let rendered = parseInline(headingText, context: &context)
                let anchor = context.interactive ? "<a class=\"md-heading-anchor\" href=\"#\(slug)\" aria-hidden=\"true\">#</a>" : ""
                html += "<h\(level) id=\"\(slug)\" data-line=\"\(lineNum)\">\(rendered)\(anchor)</h\(level)>\n"
                i += 1
                continue
            }

            // 4. Horizontal Rule (---, ***, ___)
            if isHorizontalRule(trimmed) {
                html += "<hr/>\n"
                i += 1
                continue
            }

            // 5. Blockquotes & GitHub Alerts
            if trimmed.hasPrefix(">") {
                let startIdx = i
                var quoteLines: [String] = []
                while i < endIndex {
                    let qt = lines[i].trimmingCharacters(in: .whitespaces)
                    if qt.hasPrefix(">") {
                        var stripped = String(qt.dropFirst())
                        if stripped.hasPrefix(" ") { stripped.removeFirst() }
                        quoteLines.append(stripped)
                        i += 1
                    } else if qt.isEmpty {
                        break
                    } else {
                        break
                    }
                }
                html += renderBlockquoteOrAlert(quoteLines: quoteLines, baseLineOffset: startIdx, context: &context)
                continue
            }

            // 6. GFM Table (header + alignment divider)
            if i + 1 < endIndex,
               !skipLineIndices.contains(i + 1),
               let alignments = parseTableSeparator(lines[i + 1]),
               line.contains("|") {
                let headerCells = splitTableRow(line)
                if !headerCells.isEmpty {
                    let startLine = i + 1
                    i += 2
                    var bodyRows: [[String]] = []
                    while i < endIndex && !skipLineIndices.contains(i) {
                        let rowTrim = lines[i].trimmingCharacters(in: .whitespaces)
                        if rowTrim.isEmpty || !lines[i].contains("|") || parseOpeningFence(rowTrim) != nil || parseATXHeading(rowTrim) != nil {
                            break
                        }
                        bodyRows.append(splitTableRow(lines[i]))
                        i += 1
                    }
                    context.tableCount += 1
                    html += renderTableHTML(header: headerCells, alignments: alignments, rows: bodyRows, startLine: startLine, context: &context)
                    continue
                }
            }

            // 7. Lists (bullet, numbered, task lists — with nesting)
            if parseListItem(line) != nil {
                let (listHTML, nextIdx) = parseList(lines: lines, startIndex: i, endIndex: endIndex, skipLineIndices: skipLineIndices, context: &context)
                html += listHTML
                i = nextIdx
                continue
            }

            // 8. Setext Heading (underline === or --- on next line)
            if i + 1 < endIndex && !skipLineIndices.contains(i + 1) {
                let nextTrim = lines[i + 1].trimmingCharacters(in: .whitespaces)
                if !nextTrim.isEmpty && (nextTrim.allSatisfy({ $0 == "=" }) || (nextTrim.count >= 3 && nextTrim.allSatisfy({ $0 == "-" }))) {
                    let level = nextTrim.first == "=" ? 1 : 2
                    let lineNum = i + 1
                    let plainText = stripInlineMarkdownForPlainText(trimmed)
                    let slug = context.nextSlug(for: trimmed)
                    context.outline.append(MarkdownOutlineItem(id: slug, level: level, text: plainText, line: lineNum))
                    let rendered = parseInline(trimmed, context: &context)
                    let anchor = context.interactive ? "<a class=\"md-heading-anchor\" href=\"#\(slug)\" aria-hidden=\"true\">#</a>" : ""
                    html += "<h\(level) id=\"\(slug)\" data-line=\"\(lineNum)\">\(rendered)\(anchor)</h\(level)>\n"
                    i += 2
                    continue
                }
            }

            // 9. Paragraph (collect contiguous lines until a block boundary)
            let paraLineNum = i + 1
            var paraLines: [String] = []
            while i < endIndex && !skipLineIndices.contains(i) {
                let cur = lines[i]
                let curTrim = cur.trimmingCharacters(in: .whitespaces)
                if curTrim.isEmpty { break }
                if !paraLines.isEmpty {
                    if parseOpeningFence(curTrim) != nil
                        || curTrim.hasPrefix("$$")
                        || parseATXHeading(curTrim) != nil
                        || isHorizontalRule(curTrim)
                        || curTrim.hasPrefix(">")
                        || parseListItem(cur) != nil {
                        break
                    }
                    // Table ahead?
                    if i + 1 < endIndex && parseTableSeparator(lines[i + 1]) != nil && cur.contains("|") {
                        break
                    }
                }
                paraLines.append(cur)
                i += 1
            }

            if !paraLines.isEmpty {
                var paraHTML = ""
                for (idx, pl) in paraLines.enumerated() {
                    let hardBreak = pl.hasSuffix("  ") || pl.hasSuffix("\\")
                    let content = hardBreak ? String(pl.dropLast(pl.hasSuffix("  ") ? 2 : 1)) : pl
                    paraHTML += parseInline(content.trimmingCharacters(in: .whitespaces), context: &context)
                    if idx + 1 < paraLines.count {
                        paraHTML += hardBreak ? "<br/>" : "\n"
                    }
                }
                html += "<p data-line=\"\(paraLineNum)\">\(paraHTML)</p>\n"
            }
        }

        return html
    }

    // MARK: - Block Helpers

    private static func parseOpeningFence(_ trimmed: String) -> (Character, Int, String)? {
        guard let first = trimmed.first, first == "`" || first == "~" else { return nil }
        var count = 0
        for ch in trimmed {
            if ch == first { count += 1 } else { break }
        }
        guard count >= 3 else { return nil }
        let info = String(trimmed.dropFirst(count)).trimmingCharacters(in: .whitespaces)
        // Backtick fences cannot contain backticks in their info string (CommonMark)
        if first == "`" && info.contains("`") { return nil }
        return (first, count, info)
    }

    private static func isClosingFence(_ trimmed: String, char: Character, minLength: Int) -> Bool {
        guard trimmed.count >= minLength else { return false }
        return trimmed.allSatisfy { $0 == char }
    }

    private static func parseATXHeading(_ trimmed: String) -> (Int, String)? {
        var level = 0
        for ch in trimmed {
            if ch == "#" { level += 1 } else { break }
        }
        guard (1...6).contains(level) else { return nil }
        let after = trimmed.dropFirst(level)
        guard after.isEmpty || after.first == " " || after.first == "\t" else { return nil }
        var text = String(after).trimmingCharacters(in: .whitespaces)
        // Strip optional closing ### sequence preceded by whitespace
        while text.hasSuffix("#") {
            let without = text.dropLast()
            if without.isEmpty || without.last == "#" || without.last == " " || without.last == "\t" {
                text = String(without)
            } else {
                break
            }
        }
        text = text.trimmingCharacters(in: .whitespaces)
        return (level, text)
    }

    private static func isHorizontalRule(_ trimmed: String) -> Bool {
        let stripped = trimmed.filter { $0 != " " && $0 != "\t" }
        guard stripped.count >= 3, let first = stripped.first else { return false }
        return (first == "-" || first == "*" || first == "_") && stripped.allSatisfy { $0 == first }
    }

    private static func renderFrontmatterHTML(_ entries: [MarkdownFrontmatterEntry]) -> String {
        var rows = ""
        for entry in entries {
            rows += "<div class=\"md-fm-row\"><span class=\"md-fm-key\">\(escapeHTML(entry.key))</span><span class=\"md-fm-val\">\(escapeHTML(entry.value))</span></div>"
        }
        return """
        <details class="md-frontmatter">
          <summary class="md-fm-summary">Document Properties (\(entries.count))</summary>
          <div class="md-fm-grid">\(rows)</div>
        </details>

        """
    }

    private static func renderCodeBlockHTML(
        lines: [String],
        rawCode: String,
        language: String?,
        startLine: Int,
        context: inout ParseContext
    ) -> String {
        let codeIdx = context.codeBlocks.count
        context.codeBlocks.append(rawCode)

        let tokenized = MarkdownTextEngine.tokenizeCodeBlock(lines, language: language)
        var linesHTML = ""
        for (idx, tokens) in tokenized.enumerated() {
            var content = ""
            for tok in tokens {
                let cls: String
                switch tok.kind {
                case .plain: cls = ""
                case .keyword: cls = "tok-kw"
                case .string: cls = "tok-str"
                case .comment: cls = "tok-cmt"
                case .number: cls = "tok-num"
                case .type: cls = "tok-type"
                case .annotation: cls = "tok-ann"
                }
                if cls.isEmpty {
                    content += escapeHTML(tok.text)
                } else {
                    content += "<span class=\"\(cls)\">\(escapeHTML(tok.text))</span>"
                }
            }
            linesHTML += "<span class=\"code-row\"><span class=\"code-ln\">\(idx + 1)</span><span class=\"code-txt\">\(content.isEmpty ? " " : content)</span></span>"
            if idx + 1 < tokenized.count { linesHTML += "\n" }
        }

        let badge = (language?.isEmpty == false) ? escapeHTML(language!) : "text"
        let copyBtn = context.interactive
            ? "<button type=\"button\" class=\"md-copy-btn\" data-copy-code=\"\(codeIdx)\" aria-label=\"Copy code\">Copy</button>"
            : ""
        return """
        <div class="md-code-block" data-code-index="\(codeIdx)" data-line="\(startLine)">
          <div class="md-code-header">
            <span class="md-code-lang">\(badge)</span>
            \(copyBtn)
          </div>
          <pre><code>\(linesHTML)</code></pre>
        </div>

        """
    }

    private static func renderBlockquoteOrAlert(
        quoteLines: [String],
        baseLineOffset: Int,
        context: inout ParseContext
    ) -> String {
        // Detect GitHub Alerts: [!NOTE], [!TIP], [!IMPORTANT], [!WARNING], [!CAUTION]
        if let first = quoteLines.first?.trimmingCharacters(in: .whitespaces),
           let alertKind = parseGitHubAlertTag(first) {
            let remaining = Array(quoteLines.dropFirst())
            let innerHTML = parseBlocks(
                lines: remaining,
                startIndex: 0,
                endIndex: remaining.count,
                skipLineIndices: [],
                context: &context
            )
            return """
            <div class="md-alert md-alert-\(alertKind.cssKey)" data-line="\(baseLineOffset + 1)">
              <div class="md-alert-title">\(alertKind.svgIcon)<span>\(alertKind.label)</span></div>
              <div class="md-alert-body">\(innerHTML)</div>
            </div>

            """
        }

        let innerHTML = parseBlocks(
            lines: quoteLines,
            startIndex: 0,
            endIndex: quoteLines.count,
            skipLineIndices: [],
            context: &context
        )
        return "<blockquote data-line=\"\(baseLineOffset + 1)\">\(innerHTML)</blockquote>\n"
    }

    private struct GitHubAlertMeta {
        let cssKey: String
        let label: String
        let svgIcon: String
    }

    private static func parseGitHubAlertTag(_ line: String) -> GitHubAlertMeta? {
        switch line.uppercased() {
        case "[!NOTE]":
            return GitHubAlertMeta(
                cssKey: "note",
                label: "Note",
                svgIcon: "<svg viewBox=\"0 0 16 16\" width=\"15\" height=\"15\" fill=\"currentColor\"><path d=\"M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z\"/></svg>"
            )
        case "[!TIP]":
            return GitHubAlertMeta(
                cssKey: "tip",
                label: "Tip",
                svgIcon: "<svg viewBox=\"0 0 16 16\" width=\"15\" height=\"15\" fill=\"currentColor\"><path d=\"M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 4.863 0 8 0s5.5 2.31 5.5 5.25c0 1.516-.701 2.5-1.328 3.259-.095.115-.184.22-.268.319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.751.751 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z\"/></svg>"
            )
        case "[!IMPORTANT]":
            return GitHubAlertMeta(
                cssKey: "important",
                label: "Important",
                svgIcon: "<svg viewBox=\"0 0 16 16\" width=\"15\" height=\"15\" fill=\"currentColor\"><path d=\"M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z\"/></svg>"
            )
        case "[!WARNING]":
            return GitHubAlertMeta(
                cssKey: "warning",
                label: "Warning",
                svgIcon: "<svg viewBox=\"0 0 16 16\" width=\"15\" height=\"15\" fill=\"currentColor\"><path d=\"M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z\"/></svg>"
            )
        case "[!CAUTION]":
            return GitHubAlertMeta(
                cssKey: "caution",
                label: "Caution",
                svgIcon: "<svg viewBox=\"0 0 16 16\" width=\"15\" height=\"15\" fill=\"currentColor\"><path d=\"M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z\"/></svg>"
            )
        default:
            return nil
        }
    }

    // MARK: - GFM Tables

    private enum ColumnAlign { case left, center, right, none }

    private static func parseTableSeparator(_ line: String) -> [ColumnAlign]? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.contains("-") else { return nil }
        let cells = splitTableRow(trimmed)
        guard !cells.isEmpty else { return nil }
        var aligns: [ColumnAlign] = []
        for rawCell in cells {
            let c = rawCell.trimmingCharacters(in: .whitespaces)
            guard c.count >= 2 else { return nil }
            let startsColon = c.hasPrefix(":")
            let endsColon = c.hasSuffix(":")
            let middle = c.dropFirst(startsColon ? 1 : 0).dropLast(endsColon ? 1 : 0)
            guard middle.count >= 1, middle.allSatisfy({ $0 == "-" }) else { return nil }
            if startsColon && endsColon { aligns.append(.center) }
            else if endsColon { aligns.append(.right) }
            else if startsColon { aligns.append(.left) }
            else { aligns.append(.none) }
        }
        return aligns
    }

    private static func splitTableRow(_ line: String) -> [String] {
        var s = line.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("|") { s.removeFirst() }
        if s.hasSuffix("|") && !s.hasSuffix("\\|") { s.removeLast() }
        var cells: [String] = []
        var cur = ""
        let chars = Array(s)
        var i = 0
        var inCode = false
        while i < chars.count {
            let ch = chars[i]
            if ch == "\\" && i + 1 < chars.count && chars[i + 1] == "|" {
                cur.append("|")
                i += 2
                continue
            }
            if ch == "`" { inCode.toggle() }
            if ch == "|" && !inCode {
                cells.append(cur.trimmingCharacters(in: .whitespaces))
                cur = ""
            } else {
                cur.append(ch)
            }
            i += 1
        }
        cells.append(cur.trimmingCharacters(in: .whitespaces))
        return cells
    }

    private static func renderTableHTML(
        header: [String],
        alignments: [ColumnAlign],
        rows: [[String]],
        startLine: Int,
        context: inout ParseContext
    ) -> String {
        let colCount = max(header.count, alignments.count)
        func alignAttr(_ idx: Int) -> String {
            guard alignments.indices.contains(idx) else { return "" }
            switch alignments[idx] {
            case .left: return " style=\"text-align:left;\""
            case .center: return " style=\"text-align:center;\""
            case .right: return " style=\"text-align:right;\""
            case .none: return ""
            }
        }

        var out = "<div class=\"md-table-wrap\" data-line=\"\(startLine)\"><table><thead><tr>"
        for c in 0..<colCount {
            let cell = c < header.count ? header[c] : ""
            out += "<th\(alignAttr(c))>\(parseInline(cell, context: &context))</th>"
        }
        out += "</tr></thead><tbody>"
        for row in rows {
            out += "<tr>"
            for c in 0..<colCount {
                let cell = c < row.count ? row[c] : ""
                out += "<td\(alignAttr(c))>\(parseInline(cell, context: &context))</td>"
            }
            out += "</tr>"
        }
        out += "</tbody></table></div>\n"
        return out
    }

    // MARK: - Nested Lists & Task Checkboxes

    private struct ListItemSpec {
        let indent: Int
        let ordered: Bool
        let startNumber: Int
        let taskChecked: Bool?
        let content: String
    }

    private static func parseListItem(_ line: String) -> ListItemSpec? {
        var indent = 0
        var idx = line.startIndex
        while idx < line.endIndex {
            let ch = line[idx]
            if ch == " " { indent += 1 }
            else if ch == "\t" { indent += 2 }
            else { break }
            idx = line.index(after: idx)
        }
        let rest = String(line[idx...])

        // Bullet list: -, *, + followed by whitespace
        if let first = rest.first, (first == "-" || first == "*" || first == "+"),
           rest.count >= 2 {
            let secondIdx = rest.index(after: rest.startIndex)
            if rest[secondIdx] == " " || rest[secondIdx] == "\t" {
                let afterMarker = String(rest[rest.index(after: secondIdx)...])
                let (checked, body) = extractTaskPrefix(afterMarker)
                return ListItemSpec(indent: indent, ordered: false, startNumber: 1, taskChecked: checked, content: body)
            }
        }

        // Ordered list: digits + '.' or ')' + space
        if let sepIdx = rest.firstIndex(where: { $0 == "." || $0 == ")" }) {
            let digits = rest[..<sepIdx]
            let afterSep = rest.index(after: sepIdx)
            if !digits.isEmpty, digits.count <= 9, digits.allSatisfy(\.isNumber),
               afterSep < rest.endIndex, (rest[afterSep] == " " || rest[afterSep] == "\t") {
                let num = Int(digits) ?? 1
                let afterMarker = String(rest[rest.index(after: afterSep)...])
                let (checked, body) = extractTaskPrefix(afterMarker)
                return ListItemSpec(indent: indent, ordered: true, startNumber: num, taskChecked: checked, content: body)
            }
        }
        return nil
    }

    private static func extractTaskPrefix(_ raw: String) -> (Bool?, String) {
        if raw.hasPrefix("[ ] ") {
            return (false, String(raw.dropFirst(4)))
        }
        if raw.hasPrefix("[x] ") || raw.hasPrefix("[X] ") {
            return (true, String(raw.dropFirst(4)))
        }
        if raw == "[ ]" { return (false, "") }
        if raw == "[x]" || raw == "[X]" { return (true, "") }
        return (nil, raw)
    }

    private static func parseList(
        lines: [String],
        startIndex: Int,
        endIndex: Int,
        skipLineIndices: Set<Int>,
        context: inout ParseContext
    ) -> (String, Int) {
        guard let firstSpec = parseListItem(lines[startIndex]) else { return ("", startIndex) }
        let baseIndent = firstSpec.indent
        let isOrdered = firstSpec.ordered
        let tag = isOrdered ? "ol" : "ul"
        let startAttr = (isOrdered && firstSpec.startNumber != 1) ? " start=\"\(firstSpec.startNumber)\"" : ""

        var hasAnyTask = false
        var itemsHTML = ""
        var i = startIndex

        while i < endIndex {
            if skipLineIndices.contains(i) { i += 1; continue }
            let trimmed = lines[i].trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty {
                // Allow a single blank line inside a loose list if the next non-blank line continues the list
                if i + 1 < endIndex, let nextSpec = parseListItem(lines[i + 1]),
                   nextSpec.indent >= baseIndent,
                   (nextSpec.indent > baseIndent || nextSpec.ordered == isOrdered) {
                    i += 1
                    continue
                }
                break
            }

            guard let spec = parseListItem(lines[i]) else { break }
            if spec.indent < baseIndent { break }
            if spec.indent == baseIndent && spec.ordered != isOrdered { break }

            let itemLineNum = i + 1
            var textLines = [spec.content]
            var nestedHTML = ""
            i += 1

            while i < endIndex {
                if skipLineIndices.contains(i) { i += 1; continue }
                let curLine = lines[i]
                let curTrim = curLine.trimmingCharacters(in: .whitespaces)
                if curTrim.isEmpty { break }

                if let nextSpec = parseListItem(curLine) {
                    if nextSpec.indent > baseIndent {
                        let (subHTML, afterSub) = parseList(
                            lines: lines,
                            startIndex: i,
                            endIndex: endIndex,
                            skipLineIndices: skipLineIndices,
                            context: &context
                        )
                        nestedHTML += subHTML
                        i = afterSub
                        continue
                    } else {
                        break
                    }
                }

                // Continuation indented text belonging to this list item
                let curIndent = curLine.prefix(while: { $0 == " " || $0 == "\t" }).count
                if curIndent > baseIndent && parseOpeningFence(curTrim) == nil && parseATXHeading(curTrim) == nil {
                    textLines.append(curTrim)
                    i += 1
                } else {
                    break
                }
            }

            let joinedText = textLines.joined(separator: " ")
            let inlineRendered = parseInline(joinedText, context: &context)

            if let checked = spec.taskChecked {
                hasAnyTask = true
                let checkedAttr = checked ? " checked" : ""
                let disabledAttr = context.interactive ? "" : " disabled"
                let doneClass = checked ? " md-task-done" : ""
                itemsHTML += "<li class=\"md-task-item\(doneClass)\" data-line=\"\(itemLineNum)\"><label class=\"md-task-label\"><input type=\"checkbox\" class=\"md-task-checkbox\" data-task-line=\"\(itemLineNum)\"\(checkedAttr)\(disabledAttr)/><span>\(inlineRendered)</span></label>\(nestedHTML)</li>\n"
            } else {
                itemsHTML += "<li data-line=\"\(itemLineNum)\">\(inlineRendered)\(nestedHTML)</li>\n"
            }
        }

        let clsAttr = hasAnyTask ? " class=\"md-task-list\"" : ""
        return ("<\(tag)\(clsAttr)\(startAttr)>\n\(itemsHTML)</\(tag)>\n", i)
    }

    // MARK: - Footnotes Section

    private static func renderFootnotesSection(context: inout ParseContext) -> String {
        var items = ""
        for (idx, key) in context.usedFootnotes.enumerated() {
            let num = idx + 1
            let rawBody = context.footnoteDefs[key] ?? ""
            let bodyHTML = parseInline(rawBody, context: &context)
            let safeId = slugify(key)
            items += "<li id=\"fn-\(safeId)\"><span class=\"md-fn-num\">\(num).</span> \(bodyHTML) <a class=\"md-fn-back\" href=\"#fnref-\(safeId)\" aria-label=\"Back to reference\">&#x21A9;</a></li>\n"
        }
        return "<section class=\"md-footnotes\"><hr/><ol>\n\(items)</ol></section>\n"
    }

    // MARK: - Inline Parser (Strict Sanitization)

    private static func parseInline(_ input: String, context: inout ParseContext) -> String {
        let chars = Array(input)
        let n = chars.count
        var i = 0
        var out = ""

        func matches(_ token: [Character], at pos: Int) -> Bool {
            guard pos + token.count <= n else { return false }
            for k in 0..<token.count {
                if chars[pos + k] != token[k] { return false }
            }
            return true
        }

        func matchesCI(_ token: [Character], at pos: Int) -> Bool {
            guard pos + token.count <= n else { return false }
            for k in 0..<token.count {
                if chars[pos + k].lowercased() != token[k].lowercased() { return false }
            }
            return true
        }

        func findClosing(_ token: [Character], from start: Int, caseInsensitive: Bool = false) -> Int? {
            var j = start
            while j + token.count <= n {
                if chars[j] == "\\" { j += 2; continue }
                if caseInsensitive ? matchesCI(token, at: j) : matches(token, at: j) {
                    return j
                }
                j += 1
            }
            return nil
        }

        while i < n {
            let ch = chars[i]

            // 1. Backslash escape
            if ch == "\\", i + 1 < n {
                let next = chars[i + 1]
                // Inline LaTeX \(...\)
                if next == "(" {
                    if let closeIdx = findClosing(tokCloseLatexParen, from: i + 2) {
                        let expr = String(chars[(i + 2)..<closeIdx])
                        out += cachedRenderMathML(expr, display: false)
                        i = closeIdx + 2
                        continue
                    }
                }
                if "\\`*_{}[]()#+-.!$|~<>".contains(next) {
                    appendEscapedChar(next, to: &out)
                    i += 2
                    continue
                }
            }

            // 2. Inline code span (`...` or ``...``)
            if ch == "`" {
                var tickCount = 0
                while i + tickCount < n && chars[i + tickCount] == "`" { tickCount += 1 }
                let delim = Array(repeating: Character("`"), count: tickCount)
                var j = i + tickCount
                var foundClose: Int? = nil
                while j + tickCount <= n {
                    if matches(delim, at: j) && (j + tickCount == n || chars[j + tickCount] != "`") && (j == i + tickCount || chars[j - 1] != "`") {
                        foundClose = j
                        break
                    }
                    j += 1
                }
                if let closeIdx = foundClose {
                    var code = String(chars[(i + tickCount)..<closeIdx])
                    if code.count >= 2 && code.hasPrefix(" ") && code.hasSuffix(" ") && code.contains(where: { $0 != " " }) {
                        code = String(code.dropFirst().dropLast())
                    }
                    out += "<code>\(escapeHTML(code))</code>"
                    i = closeIdx + tickCount
                    continue
                }
            }

            // 3. Inline LaTeX math ($...$ and inline $$...$$)
            if ch == "$" {
                if i + 1 < n && chars[i + 1] == "$" {
                    if let closeIdx = findClosing(tokDoubleDollar, from: i + 2), closeIdx > i + 2 {
                        let expr = String(chars[(i + 2)..<closeIdx])
                        out += cachedRenderMathML(expr, display: true)
                        i = closeIdx + 2
                        continue
                    }
                } else {
                    // Find closing single $ (not preceded by \)
                    var j = i + 1
                    var closeIdx: Int? = nil
                    while j < n {
                        if chars[j] == "\\" { j += 2; continue }
                        if chars[j] == "$" {
                            closeIdx = j
                            break
                        }
                        j += 1
                    }
                    if let closeIdx, closeIdx > i + 1 {
                        let expr = String(chars[(i + 1)..<closeIdx])
                        if LaTeXMathMLConverter.isLikelyInlineMath(expr) {
                            out += cachedRenderMathML(expr, display: false)
                            i = closeIdx + 1
                            continue
                        }
                    }
                }
            }

            // 4. Image: ![alt](src "title") or ![alt][ref]
            if ch == "!", i + 1 < n, chars[i + 1] == "[" {
                if let (imgHTML, nextIdx) = parseLinkOrImage(chars: chars, start: i + 1, isImage: true, context: &context) {
                    out += imgHTML
                    i = nextIdx
                    continue
                }
            }

            // 5. Footnote reference: [^id]
            if ch == "[", i + 1 < n, chars[i + 1] == "^" {
                if let closeIdx = findClosing(tokCloseBracket, from: i + 2), closeIdx > i + 2 {
                    let key = String(chars[(i + 2)..<closeIdx]).trimmingCharacters(in: .whitespaces)
                    if !key.isEmpty && !key.contains(" ") && context.footnoteDefs[key] != nil {
                        let num = context.registerFootnote(key)
                        let safeId = slugify(key)
                        out += "<sup class=\"md-fn-ref\"><a href=\"#fn-\(safeId)\" id=\"fnref-\(safeId)\">[\(num)]</a></sup>"
                        i = closeIdx + 1
                        continue
                    }
                }
            }

            // 6. Link: [text](url "title") or [text][ref]
            if ch == "[" {
                if let (linkHTML, nextIdx) = parseLinkOrImage(chars: chars, start: i, isImage: false, context: &context) {
                    out += linkHTML
                    i = nextIdx
                    continue
                }
            }

            // 7. Safe inline HTML tags, autolinks (<https://...>), and strict XSS tag stripping
            if ch == "<" {
                // HTML comment <!-- ... --> -> strip cleanly
                if matches(tokCommentOpen, at: i),
                   let closeComment = findClosing(tokCommentClose, from: i + 4) {
                    i = closeComment + 3
                    continue
                }

                // Autolink <https://...> or <mailto:...>
                if let gt = chars[i...].firstIndex(of: ">"), gt > i + 1 {
                    let inside = String(chars[(i + 1)..<gt])
                    if (inside.hasPrefix("https://") || inside.hasPrefix("http://") || inside.hasPrefix("mailto:")) && !inside.contains(" ") {
                        let safe = sanitizeURL(inside, allowRelative: false)
                        if let safe {
                            let label = inside.hasPrefix("mailto:") ? String(inside.dropFirst(7)) : inside
                            out += "<a href=\"\(escapeHTML(safe))\" target=\"_blank\" rel=\"noopener noreferrer\">\(escapeHTML(label))</a>"
                            i = gt + 1
                            continue
                        }
                    }
                    // Self-closing <br> / <br/> / <br />
                    let loweredTag = inside.trimmingCharacters(in: .whitespaces).lowercased()
                    if loweredTag == "br" || loweredTag == "br/" || loweredTag == "br /" {
                        out += "<br/>"
                        i = gt + 1
                        continue
                    }

                    // Check if this is an HTML tag (<tagName ...> or </tagName>)
                    if let firstTagChar = inside.first, firstTagChar.isLetter || firstTagChar == "/" {
                        let isClosing = (firstTagChar == "/")
                        let afterSlash = isClosing ? inside.dropFirst() : inside[...]
                        let tagName = String(afterSlash.prefix(while: { $0.isLetter || $0.isNumber })).lowercased()

                        // Strip dangerous container elements + their entire inner payload
                        if !isClosing && stripWithBodyTags.contains(tagName) {
                            let closeToken = Array("</\(tagName)>")
                            if let closePos = findClosing(closeToken, from: gt + 1, caseInsensitive: true) {
                                i = closePos + closeToken.count
                            } else {
                                i = gt + 1
                            }
                            continue
                        }

                        // Allowed safe inline tags (strip ALL attributes including any on*= handlers!)
                        if !isClosing && safeInlineHTMLTags.contains(tagName) {
                            let closeSeq = Array("</\(tagName)>")
                            if let closeIdx = findClosing(closeSeq, from: gt + 1, caseInsensitive: true) {
                                let inner = String(chars[(gt + 1)..<closeIdx])
                                let renderedInner = parseInline(inner, context: &context)
                                out += "<\(tagName)>\(renderedInner)</\(tagName)>"
                                i = closeIdx + closeSeq.count
                                continue
                            }
                        }

                        // Strip any other raw HTML tag (e.g. <img onerror=...>, <svg onload=...>, stray closing tags)
                        if !tagName.isEmpty {
                            i = gt + 1
                            continue
                        }
                    }
                }

                // Plain '<' comparison (e.g., `x < y`) -> escape safely
                out += "&lt;"
                i += 1
                continue
            }

            // 8. Bold + Italic: ***...*** or ___...___
            if ch == "*", matches(tokTripleStar, at: i),
               let closeIdx = findClosing(tokTripleStar, from: i + 3),
               closeIdx > i + 3 {
                let inner = String(chars[(i + 3)..<closeIdx])
                out += "<strong><em>\(parseInline(inner, context: &context))</em></strong>"
                i = closeIdx + 3
                continue
            }
            if ch == "_", matches(tokTripleUnderscore, at: i),
               (i == 0 || !isWordChar(chars[i - 1])),
               let closeIdx = findClosing(tokTripleUnderscore, from: i + 3),
               closeIdx > i + 3 {
                let inner = String(chars[(i + 3)..<closeIdx])
                out += "<strong><em>\(parseInline(inner, context: &context))</em></strong>"
                i = closeIdx + 3
                continue
            }

            // 9. Bold: **...** or __...__
            if ch == "*", matches(tokDoubleStar, at: i),
               let closeIdx = findClosing(tokDoubleStar, from: i + 2),
               closeIdx > i + 2 {
                let inner = String(chars[(i + 2)..<closeIdx])
                out += "<strong>\(parseInline(inner, context: &context))</strong>"
                i = closeIdx + 2
                continue
            }
            if ch == "_", matches(tokDoubleUnderscore, at: i),
               (i == 0 || !isWordChar(chars[i - 1])),
               let closeIdx = findClosing(tokDoubleUnderscore, from: i + 2),
               closeIdx > i + 2,
               (closeIdx + 2 >= n || !isWordChar(chars[closeIdx + 2])) {
                let inner = String(chars[(i + 2)..<closeIdx])
                out += "<strong>\(parseInline(inner, context: &context))</strong>"
                i = closeIdx + 2
                continue
            }

            // 10. Strikethrough: ~~...~~
            if ch == "~", matches(tokDoubleTilde, at: i),
               let closeIdx = findClosing(tokDoubleTilde, from: i + 2),
               closeIdx > i + 2 {
                let inner = String(chars[(i + 2)..<closeIdx])
                out += "<del>\(parseInline(inner, context: &context))</del>"
                i = closeIdx + 2
                continue
            }

            // 11. Highlight: ==...==
            if ch == "=", matches(tokDoubleEquals, at: i),
               let closeIdx = findClosing(tokDoubleEquals, from: i + 2),
               closeIdx > i + 2 {
                let inner = String(chars[(i + 2)..<closeIdx])
                out += "<mark>\(parseInline(inner, context: &context))</mark>"
                i = closeIdx + 2
                continue
            }

            // 12. Italic: *...*
            if ch == "*", i + 1 < n, chars[i + 1] != "*", chars[i + 1] != " " {
                var j = i + 1
                var closeIdx: Int? = nil
                while j < n {
                    if chars[j] == "\\" { j += 2; continue }
                    if chars[j] == "*" {
                        if j + 1 < n && chars[j + 1] == "*" { j += 2; continue }
                        if j > i + 1 && chars[j - 1] != " " {
                            closeIdx = j
                            break
                        }
                    }
                    j += 1
                }
                if let closeIdx {
                    let inner = String(chars[(i + 1)..<closeIdx])
                    out += "<em>\(parseInline(inner, context: &context))</em>"
                    i = closeIdx + 1
                    continue
                }
            }

            // 13. Italic: _..._ (word-boundary safe so snake_case_identifiers stay intact)
            if ch == "_",
               (i == 0 || !isWordChar(chars[i - 1])),
               i + 1 < n, chars[i + 1] != "_", chars[i + 1] != " " {
                var j = i + 1
                var closeIdx: Int? = nil
                while j < n {
                    if chars[j] == "\\" { j += 2; continue }
                    if chars[j] == "_",
                       j > i + 1, chars[j - 1] != " ",
                       (j + 1 >= n || !isWordChar(chars[j + 1])) {
                        closeIdx = j
                        break
                    }
                    j += 1
                }
                if let closeIdx {
                    let inner = String(chars[(i + 1)..<closeIdx])
                    out += "<em>\(parseInline(inner, context: &context))</em>"
                    i = closeIdx + 1
                    continue
                }
            }

            // 14. Bare URL autolink: https://... or http://...
            if ch == "h", (matches(tokHTTPSPrefix, at: i) || matches(tokHTTPPrefix, at: i)) && (i == 0 || !isWordChar(chars[i - 1])) {
                var j = i
                while j < n && !chars[j].isWhitespace && !"<>\"".contains(chars[j]) {
                    j += 1
                }
                // Trim trailing sentence punctuation
                while j > i && ".,;:!?)".contains(chars[j - 1]) {
                    if chars[j - 1] == ")" {
                        let slice = chars[i..<j]
                        let opens = slice.filter { $0 == "(" }.count
                        let closes = slice.filter { $0 == ")" }.count
                        if opens >= closes { break }
                    }
                    j -= 1
                }
                let rawURL = String(chars[i..<j])
                if let safe = sanitizeURL(rawURL, allowRelative: false) {
                    out += "<a href=\"\(escapeHTML(safe))\" target=\"_blank\" rel=\"noopener noreferrer\">\(escapeHTML(rawURL))</a>"
                    i = j
                    continue
                }
            }

            appendEscapedChar(ch, to: &out)
            i += 1
        }
        return out
    }

    @inline(__always)
    private static func appendEscapedChar(_ ch: Character, to out: inout String) {
        switch ch {
        case "&": out += "&amp;"
        case "<": out += "&lt;"
        case ">": out += "&gt;"
        case "\"": out += "&quot;"
        case "'": out += "&#39;"
        default: out.append(ch)
        }
    }

    private static func isWordChar(_ ch: Character) -> Bool {
        ch.isLetter || ch.isNumber
    }

    private static func parseLinkOrImage(
        chars: [Character],
        start: Int,
        isImage: Bool,
        context: inout ParseContext
    ) -> (String, Int)? {
        let n = chars.count
        guard start < n, chars[start] == "[" else { return nil }

        // Find matching closing `]` allowing balanced nested brackets (e.g., `[![img](url)](link)`)
        var depth = 0
        var j = start
        var closeBracket: Int? = nil
        while j < n {
            if chars[j] == "\\" { j += 2; continue }
            if chars[j] == "[" { depth += 1 }
            else if chars[j] == "]" {
                depth -= 1
                if depth == 0 {
                    closeBracket = j
                    break
                }
            }
            j += 1
        }
        guard let closeB = closeBracket else { return nil }
        let labelRaw = String(chars[(start + 1)..<closeB])
        let afterB = closeB + 1

        var resolvedURL: String? = nil
        var resolvedTitle: String? = nil
        var nextIndex = afterB

        if afterB < n && chars[afterB] == "(" {
            // Inline destination: (url "optional title") supporting balanced parens inside URL
            var pDepth = 0
            var k = afterB
            var closeParen: Int? = nil
            while k < n {
                if chars[k] == "\\" { k += 2; continue }
                if chars[k] == "(" { pDepth += 1 }
                else if chars[k] == ")" {
                    pDepth -= 1
                    if pDepth == 0 {
                        closeParen = k
                        break
                    }
                }
                k += 1
            }
            guard let closeP = closeParen else { return nil }
            let rawDest = String(chars[(afterB + 1)..<closeP]).trimmingCharacters(in: .whitespaces)
            let (u, t) = parseLinkTargetAndTitle(rawDest)
            resolvedURL = u
            resolvedTitle = t
            nextIndex = closeP + 1
        } else if afterB < n && chars[afterB] == "[" {
            // Reference link: [label][ref] or [label][]
            var k = afterB + 1
            while k < n && chars[k] != "]" { k += 1 }
            guard k < n else { return nil }
            let refKeyRaw = String(chars[(afterB + 1)..<k]).trimmingCharacters(in: .whitespaces)
            let key = (refKeyRaw.isEmpty ? labelRaw : refKeyRaw).lowercased()
            guard let def = context.refLinks[key] else { return nil }
            resolvedURL = def.url
            resolvedTitle = def.title
            nextIndex = k + 1
        } else if let def = context.refLinks[labelRaw.lowercased()] {
            // Shortcut reference link: [label]
            resolvedURL = def.url
            resolvedTitle = def.title
            nextIndex = afterB
        } else {
            return nil
        }

        guard let targetURL = resolvedURL else { return nil }
        let titleAttr = resolvedTitle.map { " title=\"\(escapeHTML($0))\"" } ?? ""

        if isImage {
            guard let safeSrc = resolveImageSource(targetURL, context: context) else {
                // Blocked unsafe image URL (e.g. javascript:) -> render alt text safely
                return ("<span class=\"md-img-blocked\">\(escapeHTML(labelRaw))</span>", nextIndex)
            }
            return ("<img src=\"\(escapeHTML(safeSrc))\" alt=\"\(escapeHTML(labelRaw))\"\(titleAttr) loading=\"eager\"/>", nextIndex)
        } else {
            let inner = parseInline(labelRaw, context: &context)
            guard let safeHref = sanitizeURL(targetURL, allowRelative: true) else {
                return ("<span>\(inner)</span>", nextIndex)
            }
            let isAnchor = safeHref.hasPrefix("#")
            let targetAttr = isAnchor ? "" : " target=\"_blank\" rel=\"noopener noreferrer\""
            return ("<a href=\"\(escapeHTML(safeHref))\"\(titleAttr)\(targetAttr)>\(inner)</a>", nextIndex)
        }
    }

    private static func parseLinkTargetAndTitle(_ raw: String) -> (String, String?) {
        let s = raw.trimmingCharacters(in: .whitespaces)
        guard !s.isEmpty else { return ("", nil) }
        if s.hasPrefix("<"), let gt = s.firstIndex(of: ">") {
            let url = String(s[s.index(after: s.startIndex)..<gt])
            let rem = String(s[s.index(after: gt)...]).trimmingCharacters(in: .whitespaces)
            return (url, stripQuotes(rem))
        }
        if let sp = s.firstIndex(where: \.isWhitespace) {
            let url = String(s[..<sp])
            let rem = String(s[sp...]).trimmingCharacters(in: .whitespaces)
            return (url, stripQuotes(rem))
        }
        return (s, nil)
    }

    private static func stripQuotes(_ raw: String) -> String? {
        let s = raw.trimmingCharacters(in: .whitespaces)
        guard s.count >= 2 else { return nil }
        if (s.hasPrefix("\"") && s.hasSuffix("\"")) || (s.hasPrefix("'") && s.hasSuffix("'")) || (s.hasPrefix("(") && s.hasSuffix(")")) {
            return String(s.dropFirst().dropLast())
        }
        return nil
    }

    // MARK: - URL & Image Resolution / XSS Sanitization

    /// Strictly validates URLs: allows `http://`, `https://`, `mailto:`, `#anchor`, and safe relative paths;
    /// blocks `javascript:`, `vbscript:`, `data:`, `file:` (for hyperlinks).
    static func sanitizeURL(_ raw: String, allowRelative: Bool) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let strippedControls = trimmed.unicodeScalars.filter { $0.value >= 0x20 }.map(String.init).joined()
        let lower = strippedControls.lowercased()

        if lower.hasPrefix("javascript:") || lower.hasPrefix("vbscript:") || lower.hasPrefix("data:") {
            return nil
        }
        if lower.hasPrefix("https://") || lower.hasPrefix("http://") || lower.hasPrefix("mailto:") || lower.hasPrefix("#") {
            return strippedControls
        }
        if allowRelative {
            // Relative path must not contain a scheme colon before the first slash
            let beforeSlash = lower.split(separator: "/", maxSplits: 1).first.map(String.init) ?? lower
            if beforeSlash.contains(":") {
                return nil
            }
            return strippedControls
        }
        return nil
    }

    private static func resolveImageSource(_ raw: String, context: ParseContext) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let lower = trimmed.lowercased()

        // Block dangerous schemes
        if lower.hasPrefix("javascript:") || lower.hasPrefix("vbscript:") {
            return nil
        }

        // Auto-load remote https:// and http:// images directly!
        if lower.hasPrefix("https://") || lower.hasPrefix("http://") {
            return trimmed
        }

        // Allow safe raster data: URIs (explicitly exclude SVG/HTML data URIs that could carry scripts)
        if lower.hasPrefix("data:image/") {
            if lower.hasPrefix("data:image/png")
                || lower.hasPrefix("data:image/jpeg")
                || lower.hasPrefix("data:image/jpg")
                || lower.hasPrefix("data:image/gif")
                || lower.hasPrefix("data:image/webp")
                || lower.hasPrefix("data:image/avif")
                || lower.hasPrefix("data:image/bmp")
                || lower.hasPrefix("data:image/x-icon") {
                return trimmed
            }
            return nil
        }

        // Check embedded assets dictionary
        if let assets = context.embeddedAssets {
            if let hit = assets[trimmed] { return hit }
            let cleanKey = trimmed.hasPrefix("./") ? String(trimmed.dropFirst(2)) : trimmed
            if let hit = assets[cleanKey] { return hit }
        }

        // Resolve local relative image asset against linked file's directory -> inline base64 data URI (cached by path + size + mtime)
        if let baseDir = context.baseDirectoryURL, !lower.contains(":") {
            let decodedPath = trimmed.removingPercentEncoding ?? trimmed
            if decodedPath.hasPrefix("/") || decodedPath.hasPrefix("\\") {
                return nil
            }
            let resolvedBase = baseDir.resolvingSymlinksInPath().standardizedFileURL
            let basePrefix = resolvedBase.path.hasSuffix("/") ? resolvedBase.path : resolvedBase.path + "/"
            let candidate = baseDir.appendingPathComponent(decodedPath).resolvingSymlinksInPath().standardizedFileURL
            guard candidate.path.hasPrefix(basePrefix) else {
                return nil
            }
            if let mime = safeImageMimeType(forExtension: candidate.pathExtension.lowercased()),
               let attrs = try? FileManager.default.attributesOfItem(atPath: candidate.path),
               let size = attrs[.size] as? NSNumber,
               size.intValue <= 15 * 1024 * 1024 {
                let mtime = (attrs[.modificationDate] as? Date)?.timeIntervalSinceReferenceDate ?? 0
                let cacheKey = "\(candidate.path)|\(size.intValue)|\(mtime)"
                if let cached = localImageDataURICache.value(forKey: cacheKey) {
                    return cached
                }
                if let data = try? Data(contentsOf: candidate) {
                    let dataURI = "data:\(mime);base64,\(data.base64EncodedString())"
                    localImageDataURICache.setValue(dataURI, forKey: cacheKey)
                    return dataURI
                }
            }
        }

        // Return relative path safely if no dangerous colon scheme
        let beforeSlash = lower.split(separator: "/", maxSplits: 1).first.map(String.init) ?? lower
        if beforeSlash.contains(":") { return nil }
        return trimmed
    }

    private static func safeImageMimeType(forExtension ext: String) -> String? {
        switch ext {
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        case "bmp": return "image/bmp"
        case "ico": return "image/x-icon"
        case "avif": return "image/avif"
        default: return nil
        }
    }

    private static func stripInlineMarkdownForPlainText(_ raw: String) -> String {
        var s = raw
        // Replace links [text](url) -> text
        while let openB = s.firstIndex(of: "["),
              let closeB = s[openB...].firstIndex(of: "]"),
              closeB < s.endIndex {
            let afterB = s.index(after: closeB)
            if afterB < s.endIndex && s[afterB] == "(",
               let closeP = s[afterB...].firstIndex(of: ")") {
                let label = String(s[s.index(after: openB)..<closeB])
                s.replaceSubrange(openB...closeP, with: label)
            } else {
                break
            }
        }
        // Strip inline formatting markers
        for marker in ["***", "___", "**", "__", "~~", "==", "`"] {
            s = s.replacingOccurrences(of: marker, with: "")
        }
        // Strip simple inline HTML tags
        s = s.replacingOccurrences(of: #"</?(?:u|sup|sub|kbd|mark|del|em|strong|b|i|code|br\s*/?)>"#, with: "", options: .regularExpression)
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func computeStats(
        source: String,
        lineCount: Int,
        headingCount: Int,
        codeBlockCount: Int,
        tableCount: Int
    ) -> MarkdownStats {
        let words = quickWordCount(source)
        let readingMinutes = max(1, Int(ceil(Double(words) / 220.0)))
        return MarkdownStats(
            wordCount: words,
            characterCount: source.count,
            lineCount: lineCount,
            readingTimeMinutes: words == 0 ? 0 : readingMinutes,
            headingCount: headingCount,
            codeBlockCount: codeBlockCount,
            tableCount: tableCount
        )
    }

    static func escapeHTML(_ text: String) -> String {
        var out = ""
        out.reserveCapacity(text.count)
        for ch in text {
            switch ch {
            case "&": out += "&amp;"
            case "<": out += "&lt;"
            case ">": out += "&gt;"
            case "\"": out += "&quot;"
            case "'": out += "&#39;"
            default: out.append(ch)
            }
        }
        return out
    }

    // MARK: - Miniature Rendered Document Thumbnail (Welcome Cards)

    /// Generates a crisp portrait miniature document thumbnail (`276 × 372` default) for Welcome screen cards.
    static func renderThumbnail(
        source: String,
        title: String,
        isDarkMode: Bool,
        warmPaper: Bool = false,
        size: CGSize = CGSize(width: 276, height: 372)
    ) -> PlatformImage? {
        let width = max(Int(size.width), 64)
        let height = max(Int(size.height), 64)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return nil
        }

        // Flip coordinate system to top-left origin
        ctx.translateBy(x: 0, y: CGFloat(height))
        ctx.scaleBy(x: 1, y: -1)

        // Paper background
        let bgColor: CGColor
        let textColor: CGColor
        let mutedColor: CGColor
        let accentColor: CGColor
        let codeBgColor: CGColor
        let dividerColor: CGColor

        if isDarkMode {
            bgColor = CGColor(red: 0.11, green: 0.115, blue: 0.13, alpha: 1.0)
            textColor = CGColor(red: 0.90, green: 0.92, blue: 0.95, alpha: 1.0)
            mutedColor = CGColor(red: 0.56, green: 0.60, blue: 0.68, alpha: 1.0)
            accentColor = CGColor(red: 0.42, green: 0.68, blue: 1.0, alpha: 1.0)
            codeBgColor = CGColor(red: 0.16, green: 0.17, blue: 0.20, alpha: 1.0)
            dividerColor = CGColor(red: 0.24, green: 0.26, blue: 0.30, alpha: 1.0)
        } else if warmPaper {
            bgColor = CGColor(red: 0.98, green: 0.96, blue: 0.91, alpha: 1.0)
            textColor = CGColor(red: 0.18, green: 0.15, blue: 0.12, alpha: 1.0)
            mutedColor = CGColor(red: 0.48, green: 0.43, blue: 0.38, alpha: 1.0)
            accentColor = CGColor(red: 0.16, green: 0.46, blue: 0.86, alpha: 1.0)
            codeBgColor = CGColor(red: 0.93, green: 0.90, blue: 0.84, alpha: 1.0)
            dividerColor = CGColor(red: 0.85, green: 0.81, blue: 0.74, alpha: 1.0)
        } else {
            bgColor = CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
            textColor = CGColor(red: 0.12, green: 0.14, blue: 0.18, alpha: 1.0)
            mutedColor = CGColor(red: 0.45, green: 0.49, blue: 0.56, alpha: 1.0)
            accentColor = CGColor(red: 0.15, green: 0.45, blue: 0.92, alpha: 1.0)
            codeBgColor = CGColor(red: 0.95, green: 0.96, blue: 0.98, alpha: 1.0)
            dividerColor = CGColor(red: 0.88, green: 0.90, blue: 0.93, alpha: 1.0)
        }

        ctx.setFillColor(bgColor)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))

        // Top accent bar
        ctx.setFillColor(accentColor.copy(alpha: 0.85) ?? accentColor)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: 4))

        let lines = source
            .replacingOccurrences(of: "\r\n", with: "\n")
            .split(separator: "\n", omittingEmptySubsequences: false)
            .map(String.init)

        let padX: CGFloat = 20
        let maxW = CGFloat(width) - padX * 2
        var y: CGFloat = 22
        var inCode = false
        var inFrontmatter = (lines.first?.trimmingCharacters(in: .whitespaces) == "---")
        var lineIdx = inFrontmatter ? 1 : 0

        if inFrontmatter {
            while lineIdx < lines.count {
                let t = lines[lineIdx].trimmingCharacters(in: .whitespaces)
                lineIdx += 1
                if t == "---" || t == "..." { break }
            }
            inFrontmatter = false
        }

        // Draw miniature formatted document lines using platform CoreGraphics + text drawing
        func drawTextLine(_ text: String, fontSize: CGFloat, bold: Bool, mono: Bool, color: CGColor, indent: CGFloat = 0) {
            guard y < CGFloat(height) - 24 else { return }
            let clean = stripInlineMarkdownForPlainText(text)
            guard !clean.isEmpty else { return }
            let drawRect = CGRect(x: padX + indent, y: y, width: max(20, maxW - indent), height: fontSize * 1.45)

            #if os(macOS)
            NSGraphicsContext.saveGraphicsState()
            let nsCtx = NSGraphicsContext(cgContext: ctx, flipped: true)
            NSGraphicsContext.current = nsCtx
            let font: NSFont
            if mono {
                font = NSFont.monospacedSystemFont(ofSize: fontSize, weight: bold ? .semibold : .regular)
            } else {
                font = NSFont.systemFont(ofSize: fontSize, weight: bold ? .bold : .regular)
            }
            let para = NSMutableParagraphStyle()
            para.lineBreakMode = .byTruncatingTail
            let attrs: [NSAttributedString.Key: Any] = [
                .font: font,
                .foregroundColor: NSColor(cgColor: color) ?? .labelColor,
                .paragraphStyle: para
            ]
            (clean as NSString).draw(in: drawRect, withAttributes: attrs)
            NSGraphicsContext.restoreGraphicsState()
            #else
            UIGraphicsPushContext(ctx)
            let font: UIFont
            if mono {
                font = UIFont.monospacedSystemFont(ofSize: fontSize, weight: bold ? .semibold : .regular)
            } else {
                font = UIFont.systemFont(ofSize: fontSize, weight: bold ? .bold : .regular)
            }
            let para = NSMutableParagraphStyle()
            para.lineBreakMode = .byTruncatingTail
            let attrs: [NSAttributedString.Key: Any] = [
                .font: font,
                .foregroundColor: UIColor(cgColor: color),
                .paragraphStyle: para
            ]
            (clean as NSString).draw(in: drawRect, withAttributes: attrs)
            UIGraphicsPopContext()
            #endif

            y += fontSize * 1.48
        }

        var drewAnything = false
        while lineIdx < lines.count && y < CGFloat(height) - 28 {
            let raw = lines[lineIdx]
            let trimmed = raw.trimmingCharacters(in: .whitespaces)
            lineIdx += 1

            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                inCode.toggle()
                if inCode { y += 3 } else { y += 6 }
                continue
            }
            if trimmed.isEmpty {
                y += 6
                continue
            }
            if inCode {
                let boxRect = CGRect(x: padX, y: y - 1, width: maxW, height: 13.5)
                ctx.setFillColor(codeBgColor)
                ctx.fill(boxRect)
                drawTextLine(raw, fontSize: 8.5, bold: false, mono: true, color: mutedColor, indent: 6)
                drewAnything = true
                continue
            }
            if let (lvl, text) = parseATXHeading(trimmed) {
                if drewAnything { y += 4 }
                let fs: CGFloat = lvl == 1 ? 15.0 : (lvl == 2 ? 12.2 : 10.5)
                drawTextLine(text, fontSize: fs, bold: true, mono: false, color: textColor)
                if lvl <= 2 {
                    ctx.setFillColor(dividerColor)
                    ctx.fill(CGRect(x: padX, y: y - 2, width: maxW, height: 0.75))
                    y += 4
                }
                drewAnything = true
                continue
            }
            if trimmed.hasPrefix(">") {
                let body = String(trimmed.dropFirst()).trimmingCharacters(in: .whitespaces)
                if body.hasPrefix("[!") { continue }
                ctx.setFillColor(accentColor)
                ctx.fill(CGRect(x: padX, y: y, width: 2.5, height: 12))
                drawTextLine(body, fontSize: 9.2, bold: false, mono: false, color: mutedColor, indent: 8)
                drewAnything = true
                continue
            }
            if let item = parseListItem(raw) {
                let bullet = item.taskChecked == true ? "☑ " : (item.taskChecked == false ? "☐ " : "• ")
                drawTextLine(bullet + item.content, fontSize: 9.2, bold: false, mono: false, color: textColor, indent: 6)
                drewAnything = true
                continue
            }
            if trimmed == "$$" || trimmed.hasPrefix("$$") {
                let boxRect = CGRect(x: padX, y: y, width: maxW, height: 18)
                ctx.setFillColor(codeBgColor)
                ctx.fill(boxRect)
                drawTextLine("ƒ(x)  LaTeX Equation", fontSize: 8.8, bold: false, mono: true, color: accentColor, indent: 8)
                y += 4
                drewAnything = true
                continue
            }
            drawTextLine(trimmed, fontSize: 9.4, bold: false, mono: false, color: textColor)
            drewAnything = true
        }

        if !drewAnything {
            drawTextLine(title, fontSize: 15, bold: true, mono: false, color: textColor)
            y += 6
            drawTextLine("Empty Markdown document", fontSize: 9.5, bold: false, mono: false, color: mutedColor)
        }

        guard let cgImage = ctx.makeImage() else { return nil }
        #if os(macOS)
        return NSImage(cgImage: cgImage, size: NSSize(width: width, height: height))
        #else
        return UIImage(cgImage: cgImage)
        #endif
    }

    // MARK: - CSS & Interactive JS Bridge

    private static func documentCSS(fontStack: String, fontSize: Double, maxWidth: String, interactive: Bool) -> String {
        let topPadding = interactive ? "74px" : "24px"
        return """
        :root {
          --md-bg: #ffffff;
          --md-text: #1c1e21;
          --md-muted: #5c6674;
          --md-border: #e2e8f0;
          --md-surface: #f5f7fa;
          --md-card: #f8fafc;
          --md-code-bg: #f4f6f9;
          --md-inline-code: rgba(148, 163, 184, 0.16);
          --md-accent: #2563eb;
          --md-quote-border: #3b82f6;
          --md-quote-bg: rgba(59, 130, 246, 0.05);
          --tok-kw: #9b2393;
          --tok-str: #c41a16;
          --tok-cmt: #5d6c79;
          --tok-num: #1c00cf;
          --tok-type: #1c6b7c;
          --tok-ann: #804fb8;
        }
        html.theme-warm {
          --md-bg: #faf6ee;
          --md-text: #2a241d;
          --md-muted: #6c6154;
          --md-border: #e3dacb;
          --md-surface: #f2ebde;
          --md-card: #f5efe3;
          --md-code-bg: #efe8da;
          --md-inline-code: rgba(139, 118, 92, 0.14);
          --md-accent: #2563eb;
          --md-quote-border: #b45309;
          --md-quote-bg: rgba(180, 83, 9, 0.05);
        }
        html.theme-dark {
          --md-bg: #15171a;
          --md-text: #e6eaf0;
          --md-muted: #98a2b3;
          --md-border: #2a2f38;
          --md-surface: #1e2127;
          --md-card: #1d2026;
          --md-code-bg: #1a1d23;
          --md-inline-code: rgba(148, 163, 184, 0.18);
          --md-accent: #60a5fa;
          --md-quote-border: #60a5fa;
          --md-quote-bg: rgba(96, 165, 250, 0.08);
          --tok-kw: #fc5fa3;
          --tok-str: #fc6a5d;
          --tok-cmt: #7f8c98;
          --tok-num: #d0bf69;
          --tok-type: #5dd8ff;
          --tok-ann: #b281eb;
        }
        * { box-sizing: border-box; }
        html, body {
          margin: 0;
          padding: 0;
          background: var(--md-bg);
          color: var(--md-text);
          font-family: \(fontStack);
          font-size: \(String(format: "%.1f", fontSize))px;
          line-height: 1.72;
          -webkit-font-smoothing: antialiased;
          text-rendering: optimizeLegibility;
        }
        .md-article {
          max-width: \(maxWidth);
          margin: 0 auto;
          padding: \(topPadding) 28px 96px 28px;
          word-wrap: break-word;
          overflow-wrap: break-word;
        }
        h1, h2, h3, h4, h5, h6 {
          margin-top: 1.6em;
          margin-bottom: 0.6em;
          font-weight: 700;
          line-height: 1.28;
          letter-spacing: -0.015em;
          scroll-margin-top: 76px;
        }
        h1 { font-size: 2.0em; padding-bottom: 0.3em; border-bottom: 1px solid var(--md-border); margin-top: 0.3em; }
        h2 { font-size: 1.52em; padding-bottom: 0.25em; border-bottom: 1px solid var(--md-border); }
        h3 { font-size: 1.26em; }
        h4 { font-size: 1.08em; }
        h5 { font-size: 0.96em; }
        h6 { font-size: 0.88em; color: var(--md-muted); }
        .md-heading-anchor {
          margin-left: 0.4em;
          color: var(--md-muted);
          opacity: 0;
          text-decoration: none;
          font-weight: 400;
          transition: opacity 0.15s ease;
        }
        h1:hover .md-heading-anchor, h2:hover .md-heading-anchor, h3:hover .md-heading-anchor,
        h4:hover .md-heading-anchor, h5:hover .md-heading-anchor, h6:hover .md-heading-anchor {
          opacity: 0.65;
        }
        p { margin: 0 0 1em 0; }
        a { color: var(--md-accent); text-decoration: none; }
        a:hover { text-decoration: underline; }
        hr { border: none; border-top: 1px solid var(--md-border); margin: 2em 0; }
        img {
          max-width: 100%;
          height: auto;
          border-radius: 10px;
          display: block;
          margin: 1.1em auto;
        }
        ul, ol { margin: 0 0 1.05em 0; padding-left: 1.65em; }
        li { margin: 0.28em 0; }
        li > ul, li > ol { margin-top: 0.25em; margin-bottom: 0.25em; }
        ul.md-task-list { list-style: none; padding-left: 0.25em; }
        .md-task-label { display: inline-flex; align-items: flex-start; gap: 0.55em; cursor: pointer; }
        .md-task-checkbox {
          margin-top: 0.34em;
          width: 1em;
          height: 1em;
          accent-color: var(--md-accent);
          cursor: pointer;
          flex-shrink: 0;
        }
        .md-task-done > .md-task-label > span { text-decoration: line-through; opacity: 0.62; }
        blockquote {
          margin: 1.1em 0;
          padding: 0.7em 1.1em;
          border-left: 3.5px solid var(--md-quote-border);
          background: var(--md-quote-bg);
          border-radius: 0 8px 8px 0;
          color: var(--md-muted);
        }
        blockquote > :last-child { margin-bottom: 0; }
        /* GitHub Alerts */
        .md-alert {
          margin: 1.2em 0;
          padding: 0.85em 1.1em;
          border-radius: 10px;
          border-left: 4px solid var(--alert-color);
          background: var(--alert-bg);
        }
        .md-alert-title {
          display: flex;
          align-items: center;
          gap: 0.45em;
          font-weight: 650;
          font-size: 0.92em;
          color: var(--alert-color);
          margin-bottom: 0.35em;
        }
        .md-alert-body > :last-child { margin-bottom: 0; }
        .md-alert-note { --alert-color: #2563eb; --alert-bg: rgba(37, 99, 235, 0.08); }
        .md-alert-tip { --alert-color: #16a34a; --alert-bg: rgba(22, 163, 74, 0.08); }
        .md-alert-important { --alert-color: #9333ea; --alert-bg: rgba(147, 51, 234, 0.08); }
        .md-alert-warning { --alert-color: #d97706; --alert-bg: rgba(217, 119, 6, 0.09); }
        .md-alert-caution { --alert-color: #dc2626; --alert-bg: rgba(220, 38, 38, 0.08); }
        html.theme-dark .md-alert-note { --alert-color: #60a5fa; --alert-bg: rgba(96, 165, 250, 0.12); }
        html.theme-dark .md-alert-tip { --alert-color: #4ade80; --alert-bg: rgba(74, 222, 128, 0.12); }
        html.theme-dark .md-alert-important { --alert-color: #c084fc; --alert-bg: rgba(192, 132, 252, 0.12); }
        html.theme-dark .md-alert-warning { --alert-color: #fbbf24; --alert-bg: rgba(251, 191, 36, 0.12); }
        html.theme-dark .md-alert-caution { --alert-color: #f87171; --alert-bg: rgba(248, 113, 113, 0.12); }
        /* Inline formatting */
        code {
          font-family: 'SF Mono', ui-monospace, Menlo, Monaco, Consolas, monospace;
          font-size: 0.87em;
          background: var(--md-inline-code);
          padding: 0.14em 0.38em;
          border-radius: 5px;
        }
        kbd {
          font-family: 'SF Mono', ui-monospace, Menlo, monospace;
          font-size: 0.82em;
          padding: 0.15em 0.42em;
          border: 1px solid var(--md-border);
          border-bottom-width: 2px;
          border-radius: 5px;
          background: var(--md-surface);
        }
        mark {
          background: rgba(250, 204, 21, 0.38);
          color: inherit;
          padding: 0.05em 0.2em;
          border-radius: 3px;
        }
        /* Code blocks */
        .md-code-block {
          margin: 1.2em 0;
          border-radius: 10px;
          border: 1px solid var(--md-border);
          background: var(--md-code-bg);
          overflow: hidden;
        }
        .md-code-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 6px 12px;
          background: var(--md-surface);
          border-bottom: 1px solid var(--md-border);
          font-size: 11.5px;
        }
        .md-code-lang {
          font-family: 'SF Mono', ui-monospace, Menlo, monospace;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.04em;
          color: var(--md-muted);
        }
        .md-copy-btn {
          border: 1px solid var(--md-border);
          background: var(--md-bg);
          color: var(--md-text);
          font-size: 11px;
          font-weight: 500;
          padding: 2px 9px;
          border-radius: 6px;
          cursor: pointer;
          transition: opacity 0.15s ease, background 0.15s ease;
        }
        .md-copy-btn:hover { opacity: 0.85; }
        .md-code-block pre {
          margin: 0;
          padding: 12px 0;
          overflow-x: auto;
          font-family: 'SF Mono', ui-monospace, Menlo, Monaco, Consolas, monospace;
          font-size: 0.85em;
          line-height: 1.56;
        }
        .md-code-block pre code {
          background: none;
          padding: 0;
          border-radius: 0;
          font-size: inherit;
          display: table;
          width: 100%;
        }
        .code-row { display: table-row; }
        .code-ln {
          display: table-cell;
          user-select: none;
          -webkit-user-select: none;
          text-align: right;
          padding: 0 12px 0 14px;
          color: var(--md-muted);
          opacity: 0.55;
          width: 1%;
          white-space: nowrap;
        }
        .code-txt { display: table-cell; padding-right: 16px; white-space: pre; }
        .tok-kw { color: var(--tok-kw); font-weight: 500; }
        .tok-str { color: var(--tok-str); }
        .tok-cmt { color: var(--tok-cmt); font-style: italic; }
        .tok-num { color: var(--tok-num); }
        .tok-type { color: var(--tok-type); }
        .tok-ann { color: var(--tok-ann); }
        /* Tables */
        .md-table-wrap {
          margin: 1.2em 0;
          overflow-x: auto;
          border: 1px solid var(--md-border);
          border-radius: 10px;
        }
        table {
          width: 100%;
          border-collapse: collapse;
          font-size: 0.94em;
        }
        th, td {
          padding: 9px 14px;
          border-bottom: 1px solid var(--md-border);
          border-right: 1px solid var(--md-border);
          text-align: left;
        }
        th:last-child, td:last-child { border-right: none; }
        tr:last-child td { border-bottom: none; }
        thead th {
          background: var(--md-surface);
          font-weight: 650;
        }
        tbody tr:nth-child(even) { background: rgba(148, 163, 184, 0.045); }
        /* Frontmatter */
        .md-frontmatter {
          margin: 0 0 1.5em 0;
          border: 1px solid var(--md-border);
          border-radius: 10px;
          background: var(--md-surface);
          overflow: hidden;
        }
        .md-fm-summary {
          padding: 8px 14px;
          font-size: 0.84em;
          font-weight: 600;
          color: var(--md-muted);
          cursor: pointer;
          user-select: none;
        }
        .md-fm-grid {
          padding: 8px 14px 12px 14px;
          border-top: 1px solid var(--md-border);
          display: grid;
          gap: 6px;
          font-size: 0.85em;
        }
        .md-fm-row { display: grid; grid-template-columns: 120px 1fr; gap: 10px; }
        .md-fm-key { font-weight: 600; color: var(--md-muted); }
        /* MathML */
        .md-math-display {
          margin: 1.25em 0;
          padding: 0.5em 0;
          overflow-x: auto;
          text-align: center;
        }
        math { font-size: 1.06em; }
        math[display="block"] { font-size: 1.18em; }
        /* Mermaid */
        .md-mermaid-container {
          margin: 1.3em 0;
          padding: 16px;
          border-radius: 10px;
          border: 1px solid var(--md-border);
          background: var(--md-surface);
          overflow-x: auto;
          text-align: center;
        }
        .mermaid-svg { max-width: 100%; height: auto; }
        .md-mermaid-fallback {
          margin: 1.2em 0;
          border-radius: 10px;
          border: 1px solid var(--md-border);
          background: var(--md-code-bg);
          overflow: hidden;
        }
        .md-mermaid-fallback-header {
          display: flex;
          justify-content: space-between;
          padding: 7px 12px;
          font-size: 11.5px;
          font-weight: 600;
          color: var(--md-muted);
          background: var(--md-surface);
          border-bottom: 1px solid var(--md-border);
        }
        .md-mermaid-fallback pre { margin: 0; padding: 12px 14px; overflow-x: auto; font-size: 0.85em; }
        /* Footnotes */
        .md-footnotes { margin-top: 2.2em; font-size: 0.88em; color: var(--md-muted); }
        .md-footnotes ol { padding-left: 1.2em; list-style: none; }
        .md-fn-num { font-weight: 600; margin-right: 4px; }
        .md-fn-back { margin-left: 6px; text-decoration: none; }
        /* Search highlights */
        mark.tb-search-hit { background: rgba(250, 204, 21, 0.55); color: #111827; border-radius: 3px; padding: 0 1px; }
        mark.tb-search-current { background: #f97316; color: #ffffff; box-shadow: 0 0 0 2px rgba(249, 115, 22, 0.35); }
        @media print {
          @page { margin: 0.65in; }
          html, body { background: #ffffff !important; color: #111827 !important; }
          .md-article { max-width: 100% !important; padding: 0 !important; }
          .md-copy-btn, .md-heading-anchor { display: none !important; }
          .md-code-block, .md-table-wrap, .md-mermaid-container, .md-alert, blockquote { break-inside: avoid; }
          h1, h2, h3, h4 { break-after: avoid; }
        }
        """
    }

    private static let interactiveBridgeScript: String = """
    <script>
    (function() {
      function post(payload) {
        try {
          if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.tissueMarkdown) {
            window.webkit.messageHandlers.tissueMarkdown.postMessage(payload);
          }
        } catch (e) {}
      }

      // Copy code buttons
      document.addEventListener('click', function(e) {
        var btn = e.target.closest('.md-copy-btn');
        if (btn) {
          var idx = parseInt(btn.getAttribute('data-copy-code'), 10);
          post({ type: 'copyCode', index: idx });
          var old = btn.textContent;
          btn.textContent = 'Copied';
          setTimeout(function() { btn.textContent = old; }, 1300);
          return;
        }
        var anchor = e.target.closest('a[href^="#"]');
        if (anchor) {
          var id = decodeURIComponent(anchor.getAttribute('href').slice(1));
          var target = document.getElementById(id);
          if (target) {
            e.preventDefault();
            target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            post({ type: 'headingNavigated', id: id });
          }
        }
      });

      // Task checkbox toggling
      document.addEventListener('change', function(e) {
        if (e.target && e.target.classList.contains('md-task-checkbox')) {
          var line = parseInt(e.target.getAttribute('data-task-line'), 10);
          if (!isNaN(line)) {
            post({ type: 'toggleTask', line: line });
          }
        }
      });

      // Text selection popup & double-click handling:
      // - Double-clicking a word (or drag-selecting text) opens the floating Copy / Look Up / Edit bar.
      // - Double-clicking empty space in Read mode switches directly into Edit view when enabled in Settings.
      var isPointerSelecting = false;
      var selectionSyncTimer = null;
      var hasActiveSelection = false;

      function emitTextSelection(clearIfEmpty) {
        var sel = window.getSelection && window.getSelection();
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
          if (clearIfEmpty && hasActiveSelection) {
            hasActiveSelection = false;
            post({ type: 'clearSelection' });
          }
          return false;
        }
        var text = sel.toString().trim();
        if (!text) {
          if (clearIfEmpty && hasActiveSelection) {
            hasActiveSelection = false;
            post({ type: 'clearSelection' });
          }
          return false;
        }
        var range = sel.getRangeAt(0);
        var rect = range.getBoundingClientRect();
        if (!rect || (rect.width < 1 && rect.height < 1)) {
          var rects = range.getClientRects();
          if (rects && rects.length > 0) rect = rects[0];
        }
        if (!rect || (rect.width < 1 && rect.height < 1)) {
          if (clearIfEmpty && hasActiveSelection) {
            hasActiveSelection = false;
            post({ type: 'clearSelection' });
          }
          return false;
        }
        hasActiveSelection = true;
        post({
          type: 'textSelection',
          text: text,
          x: rect.left + rect.width * 0.5,
          top: rect.top,
          bottom: rect.bottom
        });
        return true;
      }

      document.addEventListener('mousedown', function(e) {
        if (e.button === 0) { isPointerSelecting = true; }
      });

      document.addEventListener('mouseup', function() {
        if (isPointerSelecting) {
          isPointerSelecting = false;
          setTimeout(function() { emitTextSelection(true); }, 0);
        }
      });

      document.addEventListener('selectionchange', function() {
        if (isPointerSelecting) return;
        if (selectionSyncTimer) clearTimeout(selectionSyncTimer);
        selectionSyncTimer = setTimeout(function() {
          selectionSyncTimer = null;
          emitTextSelection(true);
        }, 60);
      });

      document.addEventListener('dblclick', function(e) {
        if (e.target && e.target.closest && e.target.closest('a, button, input, textarea, select, summary, label, .md-copy-btn, .md-task-checkbox, .md-frontmatter-bar, .md-frontmatter-toggle')) {
          return;
        }
        if (emitTextSelection(false)) {
          return;
        }
        post({ type: 'doubleClickPreview' });
      });

      // Heading scroll-spy & scroll ratio reporting
      var scrollTimer = null;
      var lastActiveHeading = '';
      var isProgrammaticScroll = false;

      function updateScrollState() {
        var headings = document.querySelectorAll('h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]');
        var active = '';
        for (var i = 0; i < headings.length; i++) {
          var rect = headings[i].getBoundingClientRect();
          if (rect.top <= 120) { active = headings[i].id; } else { break; }
        }
        if (!active && headings.length > 0) { active = headings[0].id; }
        if (active && active !== lastActiveHeading) {
          lastActiveHeading = active;
          post({ type: 'activeHeading', id: active });
        }
        if (!isProgrammaticScroll) {
          var maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
          var scrollY = window.scrollY || 0;
          var ratio = maxScroll > 0 ? Math.min(1, Math.max(0, scrollY / maxScroll)) : 0;
          post({ type: 'scrollRatio', ratio: ratio, scrollY: scrollY, maxScroll: maxScroll });
        }
      }

      window.addEventListener('scroll', function() {
        if (hasActiveSelection) {
          hasActiveSelection = false;
          post({ type: 'clearSelection' });
        }
        if (scrollTimer) return;
        scrollTimer = setTimeout(function() {
          scrollTimer = null;
          updateScrollState();
        }, 80);
      }, { passive: true });

      window.__tbScrollToHeading = function(id) {
        var el = document.getElementById(id);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          lastActiveHeading = id;
          post({ type: 'activeHeading', id: id });
        }
      };

      window.__tbScrollToRatio = function(ratio) {
        var maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        isProgrammaticScroll = true;
        window.scrollTo(0, ratio * maxScroll);
        setTimeout(function() { isProgrammaticScroll = false; }, 120);
      };

      window.__tbRestoreScroll = function(savedY, ratio, savedMax) {
        var curMax = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        if (curMax <= 0) return;
        var target = (typeof savedY === 'number' && typeof savedMax === 'number' && savedMax > 0 && Math.abs(curMax - savedMax) <= 60)
          ? Math.min(curMax, Math.max(0, savedY))
          : Math.min(curMax, Math.max(0, (ratio || 0) * curMax));
        isProgrammaticScroll = true;
        window.scrollTo(0, target);
        setTimeout(function() {
          isProgrammaticScroll = false;
          updateScrollState();
        }, 120);
      };

      // In-document search highlighter
      var searchHits = [];
      var searchIndex = -1;

      window.__tbClearSearch = function() {
        var marks = document.querySelectorAll('mark.tb-search-hit');
        for (var i = 0; i < marks.length; i++) {
          var m = marks[i];
          var parent = m.parentNode;
          if (parent) {
            parent.replaceChild(document.createTextNode(m.textContent), m);
            parent.normalize();
          }
        }
        searchHits = [];
        searchIndex = -1;
        post({ type: 'searchResult', total: 0, current: 0 });
      };

      function focusHit(idx) {
        if (searchHits.length === 0) {
          post({ type: 'searchResult', total: 0, current: 0 });
          return;
        }
        for (var i = 0; i < searchHits.length; i++) {
          searchHits[i].classList.remove('tb-search-current');
        }
        searchIndex = ((idx % searchHits.length) + searchHits.length) % searchHits.length;
        var el = searchHits[searchIndex];
        el.classList.add('tb-search-current');
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        post({ type: 'searchResult', total: searchHits.length, current: searchIndex + 1 });
      }

      window.__tbSearch = function(query) {
        window.__tbClearSearch();
        if (!query || !query.trim()) return;
        var needle = query.toLowerCase();
        var root = document.getElementById('md-root');
        if (!root) return;
        var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
          acceptNode: function(node) {
            if (!node.parentElement) return NodeFilter.FILTER_REJECT;
            var tag = node.parentElement.tagName;
            if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'MATH' || tag === 'SVG') return NodeFilter.FILTER_REJECT;
            if (node.parentElement.closest('svg, math, .md-copy-btn, .code-ln')) return NodeFilter.FILTER_REJECT;
            return node.nodeValue && node.nodeValue.toLowerCase().indexOf(needle) !== -1
              ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
          }
        });
        var textNodes = [];
        while (walker.nextNode()) { textNodes.push(walker.currentNode); }
        for (var t = 0; t < textNodes.length; t++) {
          var node = textNodes[t];
          var val = node.nodeValue;
          var low = val.toLowerCase();
          var pos = 0;
          var frag = document.createDocumentFragment();
          var found = low.indexOf(needle, pos);
          while (found !== -1) {
            if (found > pos) frag.appendChild(document.createTextNode(val.slice(pos, found)));
            var mark = document.createElement('mark');
            mark.className = 'tb-search-hit';
            mark.textContent = val.slice(found, found + needle.length);
            frag.appendChild(mark);
            searchHits.push(mark);
            pos = found + needle.length;
            found = low.indexOf(needle, pos);
          }
          if (pos < val.length) frag.appendChild(document.createTextNode(val.slice(pos)));
          if (node.parentNode) node.parentNode.replaceChild(frag, node);
        }
        focusHit(0);
      };

      window.__tbSearchNext = function() { focusHit(searchIndex + 1); };
      window.__tbSearchPrev = function() { focusHit(searchIndex - 1); };

      window.addEventListener('load', function() {
        updateScrollState();
      });
    })();
    </script>
    """
}
