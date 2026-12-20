import SwiftUI
#if os(iOS)
import UIKit
#else
import AppKit
#endif

// MARK: - Markdown AST & Shortcut Formatting Helper

nonisolated enum MarkdownLineKind: Equatable, Sendable {
    case paragraph
    case heading(level: Int) // 1...3
    case bullet(indentLevel: Int)
    case numbered(marker: String, indentLevel: Int)
    case checklist(checked: Bool, indentLevel: Int)
    case blockquote
    case codeBlock(language: String?, isFirst: Bool, isLast: Bool)
}

nonisolated struct MarkdownSpan: Equatable, Sendable {
    var text: String
    var isBold: Bool = false
    var isItalic: Bool = false
    var isUnderline: Bool = false
    var isStrikethrough: Bool = false
    var isCode: Bool = false
    var isSuperscript: Bool = false
    var isSubscript: Bool = false
    var colorPresetIndex: Int? = nil
}

nonisolated struct MarkdownLine: Equatable, Sendable {
    var kind: MarkdownLineKind
    var spans: [MarkdownSpan]

    var fontScale: CGFloat {
        switch kind {
        case .heading(let level):
            switch level {
            case 1: return 1.45
            case 2: return 1.25
            default: return 1.12
            }
        case .codeBlock:
            return 0.90
        default:
            return 1.0
        }
    }

    var forcesBold: Bool {
        if case .heading = kind { return true }
        return false
    }

    var defaultsItalic: Bool {
        if case .blockquote = kind { return true }
        return false
    }
}

nonisolated struct MarkdownFormatResult: Equatable, Sendable {
    let text: String
    let selectionLocation: Int
    let selectionLength: Int
}

nonisolated enum SyntaxTokenKind: Equatable, Sendable {
    case plain
    case keyword
    case string
    case comment
    case number
    case type
    case annotation
}

nonisolated struct SyntaxToken: Equatable, Sendable {
    let text: String
    let kind: SyntaxTokenKind
}

nonisolated enum MarkdownTextEngine {
    static let lineHeightMultiplier: CGFloat = 1.28
    static let codePaddingX: CGFloat = 4
    static let codeBlockPaddingX: CGFloat = 10
    static let codeBlockPaddingY: CGFloat = 6
    static let codeBlockGapY: CGFloat = 4
    static let gutterPadRight: CGFloat = 8
    static let gutterGapAfterDivider: CGFloat = 8
    static let horizontalInset: CGFloat = 4
    static let verticalInset: CGFloat = 2

    // MARK: - Bounded Thread-Safe Caches (Fonts, Parsed AST, Label Measurements)

    #if os(iOS)
    private typealias CachedPlatformFont = UIFont
    #else
    private typealias CachedPlatformFont = NSFont
    #endif

    private nonisolated final class ParsedLinesBox: @unchecked Sendable {
        let lines: [MarkdownLine]
        init(_ lines: [MarkdownLine]) { self.lines = lines }
    }

    private nonisolated final class CGSizeBox: @unchecked Sendable {
        let size: CGSize
        init(_ size: CGSize) { self.size = size }
    }

    private nonisolated final class FontCacheStore: @unchecked Sendable {
        private let cache: NSCache<NSString, CachedPlatformFont> = {
            let c = NSCache<NSString, CachedPlatformFont>()
            c.countLimit = 128
            return c
        }()

        func object(forKey key: String) -> CachedPlatformFont? {
            cache.object(forKey: key as NSString)
        }

        func setObject(_ font: CachedPlatformFont, forKey key: String) {
            cache.setObject(font, forKey: key as NSString)
        }

        func removeAll() { cache.removeAllObjects() }
    }

    private nonisolated final class ParsedLinesCacheStore: @unchecked Sendable {
        private let cache: NSCache<NSString, ParsedLinesBox> = {
            let c = NSCache<NSString, ParsedLinesBox>()
            c.countLimit = 512
            c.totalCostLimit = 8 * 1024 * 1024
            return c
        }()

        func object(forKey key: String) -> [MarkdownLine]? {
            cache.object(forKey: key as NSString)?.lines
        }

        func setObject(_ lines: [MarkdownLine], forKey key: String, cost: Int) {
            cache.setObject(ParsedLinesBox(lines), forKey: key as NSString, cost: max(1, cost))
        }

        func removeAll() { cache.removeAllObjects() }
    }

    private nonisolated final class LabelSizeCacheStore: @unchecked Sendable {
        private let cache: NSCache<NSString, CGSizeBox> = {
            let c = NSCache<NSString, CGSizeBox>()
            c.countLimit = 512
            return c
        }()

        func object(forKey key: String) -> CGSize? {
            cache.object(forKey: key as NSString)?.size
        }

        func setObject(_ size: CGSize, forKey key: String) {
            cache.setObject(CGSizeBox(size), forKey: key as NSString)
        }

        func removeAll() { cache.removeAllObjects() }
    }

    private nonisolated static let fontCache = FontCacheStore()
    private nonisolated static let parsedLinesCache = ParsedLinesCacheStore()
    private nonisolated static let labelSizeCache = LabelSizeCacheStore()

    nonisolated static func clearCaches() {
        fontCache.removeAll()
        parsedLinesCache.removeAll()
        labelSizeCache.removeAll()
    }

    // MARK: - Lightweight Syntax Highlighter

    private nonisolated static let sharedKeywords: Set<String> = [
        // Swift / C / Java / JS / TS / Go / Rust / Python / Shell
        "func", "let", "var", "const", "return", "if", "else", "elif", "for", "while", "do", "in", "of",
        "switch", "case", "default", "break", "continue", "guard", "defer", "where", "repeat", "fallthrough",
        "struct", "class", "enum", "protocol", "extension", "interface", "type", "typealias", "impl", "trait",
        "import", "export", "from", "as", "package", "module", "use", "mod", "pub", "public", "private",
        "fileprivate", "internal", "protected", "static", "final", "override", "mutating", "nonmutating",
        "open", "weak", "unowned", "lazy", "inout", "throws", "rethrows", "throw", "try", "catch", "finally",
        "async", "await", "yield", "fn", "def", "lambda", "pass", "with", "raise", "except", "del", "global",
        "nonlocal", "and", "or", "not", "is", "new", "delete", "typeof", "instanceof", "void", "match",
        "loop", "move", "ref", "unsafe", "extern", "crate", "chan", "go", "select", "range", "map",
        "init", "deinit", "subscript", "associatedtype", "some", "any", "actor", "nonisolated", "isolated",
        "true", "false", "nil", "null", "undefined", "None", "True", "False", "self", "Self", "this", "super",
        "then", "fi", "esac", "done", "function", "local", "readonly", "echo",
    ]

    private nonisolated static let sqlKeywords: Set<String> = [
        "select", "from", "where", "join", "left", "right", "inner", "outer", "on", "group", "by", "order",
        "having", "limit", "offset", "insert", "into", "values", "update", "set", "delete", "create", "table",
        "alter", "drop", "index", "as", "and", "or", "not", "null", "is", "in", "like", "between", "distinct",
        "union", "all", "asc", "desc", "case", "when", "then", "else", "end", "count", "sum", "avg", "min", "max",
    ]

    private nonisolated static let primitiveTypes: Set<String> = [
        "int", "int8", "int16", "int32", "int64", "uint", "uint8", "uint16", "uint32", "uint64",
        "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "usize", "isize", "f32", "f64",
        "float", "double", "bool", "boolean", "char", "byte", "short", "long", "str", "string",
        "number", "object", "symbol", "bigint", "never", "unknown", "dict", "list", "tuple", "set",
    ]

    nonisolated static func tokenizeCodeBlock(_ lines: [String], language: String?) -> [[SyntaxToken]] {
        let lang = language?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        let usesHashComment = ["py", "python", "sh", "bash", "zsh", "shell", "yaml", "yml", "rb", "ruby", "toml", "r", "perl"].contains(lang)
        let usesDashComment = ["sql", "lua", "haskell", "hs"].contains(lang)
        let isSQL = lang == "sql"
        let isJSON = lang == "json"

        var inBlockComment = false
        var allLines: [[SyntaxToken]] = []
        allLines.reserveCapacity(lines.count)

        for line in lines {
            var tokens: [SyntaxToken] = []
            let chars = Array(line)
            let n = chars.count
            var i = 0
            var plainStart: Int? = nil

            func appendToken(_ text: String, _ kind: SyntaxTokenKind) {
                guard !text.isEmpty else { return }
                if let last = tokens.last, last.kind == kind {
                    tokens[tokens.count - 1] = SyntaxToken(text: last.text + text, kind: kind)
                } else {
                    tokens.append(SyntaxToken(text: text, kind: kind))
                }
            }

            @inline(__always)
            func flushPlain(upTo end: Int) {
                if let start = plainStart {
                    if end > start {
                        appendToken(String(chars[start..<end]), .plain)
                    }
                    plainStart = nil
                }
            }

            while i < n {
                if inBlockComment {
                    flushPlain(upTo: i)
                    var j = i
                    while j + 1 < n && !(chars[j] == "*" && chars[j + 1] == "/") {
                        j += 1
                    }
                    if j + 1 < n {
                        appendToken(String(chars[i..<(j + 2)]), .comment)
                        i = j + 2
                        inBlockComment = false
                    } else {
                        appendToken(String(chars[i..<n]), .comment)
                        i = n
                    }
                    continue
                }

                let ch = chars[i]

                // Block comment /* ... */
                if !isJSON && ch == "/" && i + 1 < n && chars[i + 1] == "*" {
                    flushPlain(upTo: i)
                    var j = i + 2
                    while j + 1 < n && !(chars[j] == "*" && chars[j + 1] == "/") {
                        j += 1
                    }
                    if j + 1 < n {
                        appendToken(String(chars[i..<(j + 2)]), .comment)
                        i = j + 2
                    } else {
                        appendToken(String(chars[i..<n]), .comment)
                        i = n
                        inBlockComment = true
                    }
                    continue
                }

                // Line comments: //, #, --
                if !isJSON && ch == "/" && i + 1 < n && chars[i + 1] == "/" {
                    flushPlain(upTo: i)
                    appendToken(String(chars[i..<n]), .comment)
                    break
                }
                if usesHashComment && ch == "#" {
                    flushPlain(upTo: i)
                    appendToken(String(chars[i..<n]), .comment)
                    break
                }
                if usesDashComment && ch == "-" && i + 1 < n && chars[i + 1] == "-" {
                    flushPlain(upTo: i)
                    appendToken(String(chars[i..<n]), .comment)
                    break
                }

                // Strings: "...", '...', `...`
                if ch == "\"" || ch == "`" || (ch == "'" && !isJSON) {
                    var j = i + 1
                    var closed = false
                    while j < n {
                        if chars[j] == "\\" && j + 1 < n {
                            j += 2
                            continue
                        }
                        if chars[j] == ch {
                            j += 1
                            closed = true
                            break
                        }
                        j += 1
                    }
                    if closed || ch != "'" {
                        flushPlain(upTo: i)
                        appendToken(String(chars[i..<j]), .string)
                        i = j
                        continue
                    }
                }

                // Annotations / decorators / preprocessor: @MainActor, #include
                if !isJSON && (ch == "@" || (!usesHashComment && ch == "#")) && i + 1 < n && (chars[i + 1].isLetter || chars[i + 1] == "_") {
                    flushPlain(upTo: i)
                    var j = i + 1
                    while j < n && (chars[j].isLetter || chars[j].isNumber || chars[j] == "_") {
                        j += 1
                    }
                    appendToken(String(chars[i..<j]), .annotation)
                    i = j
                    continue
                }

                // Numbers (decimal / hex)
                if ch.isNumber && (i == 0 || !(chars[i - 1].isLetter || chars[i - 1] == "_")) {
                    flushPlain(upTo: i)
                    var j = i
                    if ch == "0" && j + 1 < n && (chars[j + 1] == "x" || chars[j + 1] == "X") {
                        j += 2
                        while j < n && (chars[j].isHexDigit || chars[j] == "_") { j += 1 }
                    } else {
                        while j < n && (chars[j].isNumber || chars[j] == "_") { j += 1 }
                        if j < n && chars[j] == "." && j + 1 < n && chars[j + 1].isNumber {
                            j += 1
                            while j < n && (chars[j].isNumber || chars[j] == "_") { j += 1 }
                        }
                    }
                    appendToken(String(chars[i..<j]), .number)
                    i = j
                    continue
                }

                // Identifiers / keywords / types
                if ch.isLetter || ch == "_" {
                    var j = i + 1
                    while j < n && (chars[j].isLetter || chars[j].isNumber || chars[j] == "_") {
                        j += 1
                    }
                    let word = String(chars[i..<j])
                    let kind: SyntaxTokenKind
                    if isJSON {
                        kind = (word == "true" || word == "false" || word == "null") ? .keyword : .plain
                    } else if isSQL && sqlKeywords.contains(word.lowercased()) {
                        kind = .keyword
                    } else if sharedKeywords.contains(word) {
                        kind = .keyword
                    } else if primitiveTypes.contains(word) {
                        kind = .type
                    } else if let first = word.first, first.isUppercase, word.count > 1, word.contains(where: \.isLowercase) {
                        kind = .type
                    } else {
                        kind = .plain
                    }
                    if kind == .plain {
                        if plainStart == nil { plainStart = i }
                    } else {
                        flushPlain(upTo: i)
                        appendToken(word, kind)
                    }
                    i = j
                    continue
                }

                if plainStart == nil { plainStart = i }
                i += 1
            }

            flushPlain(upTo: n)
            allLines.append(tokens)
        }

        return allLines
    }

    static func syntaxColor(for kind: SyntaxTokenKind, isDarkMode: Bool, fallback: Color) -> Color {
        switch kind {
        case .plain:
            return fallback
        case .keyword:
            return isDarkMode
                ? Color(red: 0.99, green: 0.37, blue: 0.64) // #FC5FA3
                : Color(red: 0.61, green: 0.14, blue: 0.58) // #9B2393
        case .string:
            return isDarkMode
                ? Color(red: 0.99, green: 0.42, blue: 0.36) // #FC6A5D
                : Color(red: 0.77, green: 0.10, blue: 0.09) // #C41A16
        case .comment:
            return isDarkMode
                ? Color(red: 0.50, green: 0.55, blue: 0.60) // #7F8C98
                : Color(red: 0.36, green: 0.42, blue: 0.47) // #5D6C79
        case .number:
            return isDarkMode
                ? Color(red: 0.82, green: 0.75, blue: 0.41) // #D0BF69
                : Color(red: 0.11, green: 0.00, blue: 0.81) // #1C00CF
        case .type:
            return isDarkMode
                ? Color(red: 0.36, green: 0.85, blue: 1.00) // #5DD8FF
                : Color(red: 0.11, green: 0.42, blue: 0.49) // #1C6B7C
        case .annotation:
            return isDarkMode
                ? Color(red: 0.70, green: 0.51, blue: 0.92) // #B281EB
                : Color(red: 0.50, green: 0.31, blue: 0.72) // #804FB8
        }
    }

    static func measureGutterWidth(lineCount: Int, codeFontSize: CGFloat) -> (textW: CGFloat, totalW: CGFloat) {
        let digits = max(1, String(max(1, lineCount)).count)
        let sample = String(repeating: "8", count: digits)
        let textW = measureRunWidth(sample, fontSize: codeFontSize, bold: false, italic: false)
        return (textW, textW + gutterPadRight + 1 + gutterGapAfterDivider)
    }

    // MARK: - Monospace Platform Font Helper

    #if os(iOS)
    static func monospaceFont(size: CGFloat, bold: Bool, italic: Bool) -> UIFont {
        let key = "\(size.bitPattern)-\(bold ? 1 : 0)-\(italic ? 1 : 0)"
        if let cached = fontCache.object(forKey: key) {
            return cached
        }
        let base = UIFont.monospacedSystemFont(ofSize: size, weight: bold ? .bold : .regular)
        let resolved: UIFont
        if !italic {
            resolved = base
        } else {
            var traits = base.fontDescriptor.symbolicTraits
            traits.insert(.traitItalic)
            if bold { traits.insert(.traitBold) }
            if let desc = base.fontDescriptor.withSymbolicTraits(traits) {
                resolved = UIFont(descriptor: desc, size: size)
            } else {
                let name = bold ? "Menlo-BoldItalic" : "Menlo-Italic"
                resolved = UIFont(name: name, size: size) ?? base
            }
        }
        fontCache.setObject(resolved, forKey: key)
        return resolved
    }
    #else
    static func monospaceFont(size: CGFloat, bold: Bool, italic: Bool) -> NSFont {
        let key = "\(size.bitPattern)-\(bold ? 1 : 0)-\(italic ? 1 : 0)"
        if let cached = fontCache.object(forKey: key) {
            return cached
        }
        let base = NSFont.monospacedSystemFont(ofSize: size, weight: bold ? .bold : .regular)
        let resolved: NSFont
        if !italic {
            resolved = base
        } else {
            let converted = NSFontManager.shared.convert(base, toHaveTrait: .italicFontMask)
            if NSFontManager.shared.traits(of: converted).contains(.italicFontMask) {
                resolved = converted
            } else {
                let name = bold ? "Menlo-BoldItalic" : "Menlo-Italic"
                resolved = NSFont(name: name, size: size) ?? base
            }
        }
        fontCache.setObject(resolved, forKey: key)
        return resolved
    }
    #endif

    // MARK: - Code Fence Detection Helper (for Enter key in inline editors)

    /// Returns `true` when the text currently has an odd number of triple-backtick fence lines
    /// (i.e. cursor is inside an unclosed fenced code block, so pressing Enter should insert a newline).
    static func isInsideUnclosedCodeFence(_ rawText: String) -> Bool {
        var inFence = false
        for rawLine in rawText.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("```") {
                inFence.toggle()
            }
        }
        return inFence
    }

    // MARK: - Parsing

    static func parse(_ rawText: String) -> [MarkdownLine] {
        if let cached = parsedLinesCache.object(forKey: rawText) {
            return cached
        }
        let rawLines = rawText.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var result: [MarkdownLine] = []
        var i = 0

        while i < rawLines.count {
            let trimmed = rawLines[i].trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("```") {
                let langRaw = trimmed.dropFirst(3).trimmingCharacters(in: .whitespaces)
                let lang: String? = langRaw.isEmpty ? nil : langRaw
                i += 1
                var codeLines: [String] = []
                while i < rawLines.count {
                    if rawLines[i].trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                        i += 1
                        break
                    }
                    codeLines.append(rawLines[i])
                    i += 1
                }
                if codeLines.isEmpty {
                    result.append(MarkdownLine(
                        kind: .codeBlock(language: lang, isFirst: true, isLast: true),
                        spans: [MarkdownSpan(text: " ")]
                    ))
                } else {
                    for (idx, rawCodeLine) in codeLines.enumerated() {
                        let codeLine = rawCodeLine.replacingOccurrences(of: "\t", with: "    ")
                        result.append(MarkdownLine(
                            kind: .codeBlock(
                                language: idx == 0 ? lang : nil,
                                isFirst: idx == 0,
                                isLast: idx == codeLines.count - 1
                            ),
                            spans: codeLine.isEmpty ? [] : [MarkdownSpan(text: codeLine)]
                        ))
                    }
                }
                continue
            }
            result.append(parseLine(rawLines[i]))
            i += 1
        }

        parsedLinesCache.setObject(result, forKey: rawText, cost: max(64, rawText.utf8.count * 4))
        return result
    }

    private static func parseLine(_ line: String) -> MarkdownLine {
        // Headings: #, ##, ### followed by space
        if line.hasPrefix("### ") {
            return MarkdownLine(kind: .heading(level: 3), spans: parseInline(String(line.dropFirst(4))))
        }
        if line.hasPrefix("## ") {
            return MarkdownLine(kind: .heading(level: 2), spans: parseInline(String(line.dropFirst(3))))
        }
        if line.hasPrefix("# ") {
            return MarkdownLine(kind: .heading(level: 1), spans: parseInline(String(line.dropFirst(2))))
        }

        // Blockquote
        if line.hasPrefix("> ") {
            return MarkdownLine(kind: .blockquote, spans: parseInline(String(line.dropFirst(2)), italic: true))
        }
        if line == ">" {
            return MarkdownLine(kind: .blockquote, spans: [])
        }

        // Count leading spaces for nested list indentation (2 spaces per level, up to 4)
        var leadingSpaces = 0
        for ch in line {
            if ch == " " { leadingSpaces += 1 }
            else if ch == "\t" { leadingSpaces += 2 }
            else { break }
        }
        let indentLevel = min(leadingSpaces / 2, 4)
        let trimmedStart = String(line.drop(while: { $0 == " " || $0 == "\t" }))

        // Checklist: - [ ] / - [x] / * [ ] / * [X]
        if trimmedStart.count >= 6 {
            let first = trimmedStart.first
            if first == "-" || first == "*" || first == "+" {
                let afterMarker = String(trimmedStart.dropFirst())
                if afterMarker.hasPrefix(" [ ] ") {
                    return MarkdownLine(
                        kind: .checklist(checked: false, indentLevel: indentLevel),
                        spans: parseInline(String(afterMarker.dropFirst(5)))
                    )
                }
                if afterMarker.hasPrefix(" [x] ") || afterMarker.hasPrefix(" [X] ") {
                    return MarkdownLine(
                        kind: .checklist(checked: true, indentLevel: indentLevel),
                        spans: parseInline(String(afterMarker.dropFirst(5)))
                    )
                }
            }
        }

        // Bullet list: -, *, + followed by space
        if trimmedStart.hasPrefix("- ") || trimmedStart.hasPrefix("* ") || trimmedStart.hasPrefix("+ ") {
            return MarkdownLine(
                kind: .bullet(indentLevel: indentLevel),
                spans: parseInline(String(trimmedStart.dropFirst(2)))
            )
        }

        // Numbered list: 1. item
        if let dotIdx = trimmedStart.firstIndex(of: ".") {
            let digits = trimmedStart[..<dotIdx]
            let afterDot = trimmedStart.index(after: dotIdx)
            if !digits.isEmpty,
               digits.count <= 4,
               digits.allSatisfy(\.isNumber),
               afterDot < trimmedStart.endIndex,
               trimmedStart[afterDot] == " " {
                let contentStart = trimmedStart.index(after: afterDot)
                return MarkdownLine(
                    kind: .numbered(marker: "\(digits).", indentLevel: indentLevel),
                    spans: parseInline(String(trimmedStart[contentStart...]))
                )
            }
        }

        return MarkdownLine(kind: .paragraph, spans: parseInline(line))
    }

    private static func parseInline(
        _ input: String,
        bold: Bool = false,
        italic: Bool = false,
        underline: Bool = false,
        strikethrough: Bool = false,
        superscript: Bool = false,
        subscriptText: Bool = false,
        colorPresetIndex: Int? = nil
    ) -> [MarkdownSpan] {
        var result: [MarkdownSpan] = []
        var buffer = ""

        func flushBuffer() {
            if !buffer.isEmpty {
                result.append(MarkdownSpan(
                    text: buffer,
                    isBold: bold,
                    isItalic: italic,
                    isUnderline: underline,
                    isStrikethrough: strikethrough,
                    isCode: false,
                    isSuperscript: superscript,
                    isSubscript: subscriptText,
                    colorPresetIndex: colorPresetIndex
                ))
                buffer = ""
            }
        }

        let normalizedInput = input.replacingOccurrences(of: "\t", with: "    ")
        let chars = Array(normalizedInput)
        let n = chars.count
        var i = 0

        func matches(_ token: [Character], at index: Int) -> Bool {
            guard index + token.count <= n else { return false }
            for k in 0..<token.count {
                if chars[index + k] != token[k] { return false }
            }
            return true
        }

        func matchesCaseInsensitive(_ token: [Character], at index: Int) -> Bool {
            guard index + token.count <= n else { return false }
            for k in 0..<token.count {
                if chars[index + k].lowercased() != token[k].lowercased() { return false }
            }
            return true
        }

        func findClosing(_ token: [Character], from start: Int, caseInsensitive: Bool = false) -> Int? {
            var j = start
            while j + token.count <= n {
                if chars[j] == "\\" {
                    j += 2
                    continue
                }
                let ok = caseInsensitive ? matchesCaseInsensitive(token, at: j) : matches(token, at: j)
                if ok { return j }
                j += 1
            }
            return nil
        }

        let uOpen: [Character] = ["<", "u", ">"]
        let uClose: [Character] = ["<", "/", "u", ">"]
        let supOpen: [Character] = ["<", "s", "u", "p", ">"]
        let supClose: [Character] = ["<", "/", "s", "u", "p", ">"]
        let subOpen: [Character] = ["<", "s", "u", "b", ">"]
        let subClose: [Character] = ["<", "/", "s", "u", "b", ">"]
        let cClose: [Character] = ["<", "/", "c", ">"]
        let tripleStar: [Character] = ["*", "*", "*"]
        let doubleStar: [Character] = ["*", "*"]
        let doubleTilde: [Character] = ["~", "~"]

        func matchColorOpen(at index: Int) -> Int? {
            guard index + 4 < n,
                  chars[index] == "<",
                  (chars[index + 1] == "c" || chars[index + 1] == "C"),
                  chars[index + 2] == ":",
                  let digit = chars[index + 3].wholeNumberValue,
                  (1...9).contains(digit),
                  chars[index + 4] == ">" else { return nil }
            return digit - 1
        }

        func findClosingColorTag(from start: Int) -> Int? {
            var j = start
            var depth = 1
            while j < n {
                if chars[j] == "\\" {
                    j += 2
                    continue
                }
                if matchColorOpen(at: j) != nil {
                    depth += 1
                    j += 5
                    continue
                }
                if matchesCaseInsensitive(cClose, at: j) {
                    depth -= 1
                    if depth == 0 { return j }
                    j += 4
                    continue
                }
                j += 1
            }
            return nil
        }

        while i < n {
            let ch = chars[i]

            // Backslash escape
            if ch == "\\", i + 1 < n {
                let next = chars[i + 1]
                if "*_~`#<>\\[]-+".contains(next) {
                    buffer.append(next)
                    i += 2
                    continue
                }
            }

            // Inline color tag: <c:1>...</c> .. <c:8>...</c>
            if let presetIdx = matchColorOpen(at: i),
               let closeIdx = findClosingColorTag(from: i + 5) {
                flushBuffer()
                if closeIdx > i + 5 {
                    let inner = String(chars[(i + 5)..<closeIdx])
                    result.append(contentsOf: parseInline(
                        inner,
                        bold: bold,
                        italic: italic,
                        underline: underline,
                        strikethrough: strikethrough,
                        superscript: superscript,
                        subscriptText: subscriptText,
                        colorPresetIndex: presetIdx
                    ))
                }
                i = closeIdx + 4
                continue
            }

            // Inline code: `...`
            if ch == "`" {
                if let closeIdx = findClosing(["`"], from: i + 1), closeIdx > i + 1 {
                    flushBuffer()
                    let codeText = String(chars[(i + 1)..<closeIdx])
                    result.append(MarkdownSpan(
                        text: codeText,
                        isBold: bold,
                        isItalic: italic,
                        isUnderline: underline,
                        isStrikethrough: strikethrough,
                        isCode: true,
                        isSuperscript: superscript,
                        isSubscript: subscriptText,
                        colorPresetIndex: colorPresetIndex
                    ))
                    i = closeIdx + 1
                    continue
                }
            }

            // Underline: <u>...</u>
            if matchesCaseInsensitive(uOpen, at: i),
               let closeIdx = findClosing(uClose, from: i + 3, caseInsensitive: true),
               closeIdx > i + 3 {
                flushBuffer()
                let inner = String(chars[(i + 3)..<closeIdx])
                result.append(contentsOf: parseInline(
                    inner,
                    bold: bold,
                    italic: italic,
                    underline: true,
                    strikethrough: strikethrough,
                    superscript: superscript,
                    subscriptText: subscriptText,
                    colorPresetIndex: colorPresetIndex
                ))
                i = closeIdx + 4
                continue
            }

            // Superscript: <sup>...</sup>
            if matchesCaseInsensitive(supOpen, at: i),
               let closeIdx = findClosing(supClose, from: i + 5, caseInsensitive: true),
               closeIdx > i + 5 {
                flushBuffer()
                let inner = String(chars[(i + 5)..<closeIdx])
                result.append(contentsOf: parseInline(
                    inner,
                    bold: bold,
                    italic: italic,
                    underline: underline,
                    strikethrough: strikethrough,
                    superscript: true,
                    subscriptText: false,
                    colorPresetIndex: colorPresetIndex
                ))
                i = closeIdx + 6
                continue
            }

            // Subscript: <sub>...</sub>
            if matchesCaseInsensitive(subOpen, at: i),
               let closeIdx = findClosing(subClose, from: i + 5, caseInsensitive: true),
               closeIdx > i + 5 {
                flushBuffer()
                let inner = String(chars[(i + 5)..<closeIdx])
                result.append(contentsOf: parseInline(
                    inner,
                    bold: bold,
                    italic: italic,
                    underline: underline,
                    strikethrough: strikethrough,
                    superscript: false,
                    subscriptText: true,
                    colorPresetIndex: colorPresetIndex
                ))
                i = closeIdx + 6
                continue
            }

            // Bold + Italic: ***...***
            if matches(tripleStar, at: i),
               let closeIdx = findClosing(tripleStar, from: i + 3),
               closeIdx > i + 3 {
                flushBuffer()
                let inner = String(chars[(i + 3)..<closeIdx])
                result.append(contentsOf: parseInline(
                    inner,
                    bold: true,
                    italic: true,
                    underline: underline,
                    strikethrough: strikethrough,
                    superscript: superscript,
                    subscriptText: subscriptText,
                    colorPresetIndex: colorPresetIndex
                ))
                i = closeIdx + 3
                continue
            }

            // Bold: **...**
            if matches(doubleStar, at: i),
               let closeIdx = findClosing(doubleStar, from: i + 2),
               closeIdx > i + 2 {
                flushBuffer()
                let inner = String(chars[(i + 2)..<closeIdx])
                result.append(contentsOf: parseInline(
                    inner,
                    bold: true,
                    italic: italic,
                    underline: underline,
                    strikethrough: strikethrough,
                    superscript: superscript,
                    subscriptText: subscriptText,
                    colorPresetIndex: colorPresetIndex
                ))
                i = closeIdx + 2
                continue
            }

            // Strikethrough: ~~...~~
            if matches(doubleTilde, at: i),
               let closeIdx = findClosing(doubleTilde, from: i + 2),
               closeIdx > i + 2 {
                flushBuffer()
                let inner = String(chars[(i + 2)..<closeIdx])
                result.append(contentsOf: parseInline(
                    inner,
                    bold: bold,
                    italic: italic,
                    underline: underline,
                    strikethrough: true,
                    superscript: superscript,
                    subscriptText: subscriptText,
                    colorPresetIndex: colorPresetIndex
                ))
                i = closeIdx + 2
                continue
            }

            // Italic: *...*
            if ch == "*", !(i + 1 < n && chars[i + 1] == "*"), i + 1 < n, chars[i + 1] != " " {
                var j = i + 1
                var closeIdx: Int?
                while j < n {
                    if chars[j] == "\\" {
                        j += 2
                        continue
                    }
                    if chars[j] == "*" {
                        if j + 1 < n && chars[j + 1] == "*" {
                            j += 2
                            continue
                        }
                        if j > i + 1 && chars[j - 1] != " " {
                            closeIdx = j
                            break
                        }
                    }
                    j += 1
                }
                if let closeIdx {
                    flushBuffer()
                    let inner = String(chars[(i + 1)..<closeIdx])
                    result.append(contentsOf: parseInline(
                        inner,
                        bold: bold,
                        italic: true,
                        underline: underline,
                        strikethrough: strikethrough,
                        superscript: superscript,
                        subscriptText: subscriptText,
                        colorPresetIndex: colorPresetIndex
                    ))
                    i = closeIdx + 1
                    continue
                }
            }

            // Italic: _..._ (word-boundary safe so snake_case stays literal)
            if ch == "_" {
                let prevIsWord = i > 0 && (chars[i - 1].isLetter || chars[i - 1].isNumber)
                if !prevIsWord, i + 1 < n, chars[i + 1] != " ", chars[i + 1] != "_" {
                    var j = i + 1
                    var closeIdx: Int?
                    while j < n {
                        if chars[j] == "\\" {
                            j += 2
                            continue
                        }
                        if chars[j] == "_" {
                            let nextIsWord = j + 1 < n && (chars[j + 1].isLetter || chars[j + 1].isNumber)
                            if !nextIsWord && j > i + 1 && chars[j - 1] != " " {
                                closeIdx = j
                                break
                            }
                        }
                        j += 1
                    }
                    if let closeIdx {
                        flushBuffer()
                        let inner = String(chars[(i + 1)..<closeIdx])
                        result.append(contentsOf: parseInline(
                            inner,
                            bold: bold,
                            italic: true,
                            underline: underline,
                            strikethrough: strikethrough,
                            superscript: superscript,
                            subscriptText: subscriptText,
                            colorPresetIndex: colorPresetIndex
                        ))
                        i = closeIdx + 1
                        continue
                    }
                }
            }

            buffer.append(ch)
            i += 1
        }

        flushBuffer()
        return result
    }

    // MARK: - Formatting Shortcut Toggle Helper (UTF-16 NSRange compatible)

    static func toggleWrap(
        in text: String,
        selection: NSRange,
        open: String,
        close: String
    ) -> MarkdownFormatResult {
        let ns = text as NSString
        let len = ns.length
        let loc = max(0, min(selection.location, len))
        let selLen = max(0, min(selection.length, len - loc))
        let openNS = open as NSString
        let closeNS = close as NSString
        let openLen = openNS.length
        let closeLen = closeNS.length

        let before = ns.substring(to: loc)
        let selected = ns.substring(with: NSRange(location: loc, length: selLen))
        let after = ns.substring(from: loc + selLen)

        if selLen > 0 {
            if loc >= openLen,
               loc + selLen + closeLen <= len,
               ns.substring(with: NSRange(location: loc - openLen, length: openLen)) == open,
               ns.substring(with: NSRange(location: loc + selLen, length: closeLen)) == close {
                let newText = ns.substring(to: loc - openLen) + selected + ns.substring(from: loc + selLen + closeLen)
                return MarkdownFormatResult(text: newText, selectionLocation: loc - openLen, selectionLength: selLen)
            }
            if selLen >= openLen + closeLen,
               selected.hasPrefix(open),
               selected.hasSuffix(close) {
                let innerLen = selLen - openLen - closeLen
                let inner = (selected as NSString).substring(with: NSRange(location: openLen, length: innerLen))
                let newText = before + inner + after
                return MarkdownFormatResult(text: newText, selectionLocation: loc, selectionLength: innerLen)
            }
            let newText = before + open + selected + close + after
            return MarkdownFormatResult(text: newText, selectionLocation: loc + openLen, selectionLength: selLen)
        } else {
            if loc >= openLen,
               loc + closeLen <= len,
               ns.substring(with: NSRange(location: loc - openLen, length: openLen)) == open,
               ns.substring(with: NSRange(location: loc, length: closeLen)) == close {
                let newText = ns.substring(to: loc - openLen) + ns.substring(from: loc + closeLen)
                return MarkdownFormatResult(text: newText, selectionLocation: loc - openLen, selectionLength: 0)
            }
            let newText = before + open + close + after
            return MarkdownFormatResult(text: newText, selectionLocation: loc + openLen, selectionLength: 0)
        }
    }

    /// Applies or switches an inline `<c:1>...</c>`..`<c:8>...</c>` color tag on the selected substring
    /// (or inserts `<c:N>|</c>` at the caret when no substring is selected).
    static func applyColorTag(
        in text: String,
        selection: NSRange,
        presetIndex: Int
    ) -> MarkdownFormatResult {
        let clampedIdx = max(0, min(presetIndex, 7))
        let targetOpen = "<c:\(clampedIdx + 1)>"
        let closeTag = "</c>"
        let openLen = 5
        let closeLen = 4

        let ns = text as NSString
        let len = ns.length
        let loc = max(0, min(selection.location, len))
        let selLen = max(0, min(selection.length, len - loc))

        func isAnyColorOpen(_ s: String) -> Bool {
            guard s.count == 5, s.hasPrefix("<c:") || s.hasPrefix("<C:"), s.hasSuffix(">") else { return false }
            let d = s[s.index(s.startIndex, offsetBy: 3)]
            return d >= "1" && d <= "8"
        }

        let before = ns.substring(to: loc)
        let selected = ns.substring(with: NSRange(location: loc, length: selLen))
        let after = ns.substring(from: loc + selLen)

        // Case 1: Selection is directly surrounded by <c:M>...</c>
        if loc >= openLen, loc + selLen + closeLen <= len {
            let surroundingOpen = ns.substring(with: NSRange(location: loc - openLen, length: openLen))
            let surroundingClose = ns.substring(with: NSRange(location: loc + selLen, length: closeLen))
            if isAnyColorOpen(surroundingOpen), surroundingClose.lowercased() == closeTag {
                if surroundingOpen.lowercased() == targetOpen {
                    // Clicking the same color again removes the color tag
                    let newText = ns.substring(to: loc - openLen) + selected + ns.substring(from: loc + selLen + closeLen)
                    return MarkdownFormatResult(text: newText, selectionLocation: loc - openLen, selectionLength: selLen)
                } else {
                    // Replace existing color tag with new color
                    let newText = ns.substring(to: loc - openLen) + targetOpen + selected + closeTag + ns.substring(from: loc + selLen + closeLen)
                    return MarkdownFormatResult(text: newText, selectionLocation: loc, selectionLength: selLen)
                }
            }
        }

        // Case 2: Selection itself starts with <c:M> and ends with </c>
        if selLen >= openLen + closeLen {
            let selNS = selected as NSString
            let leadingOpen = selNS.substring(to: openLen)
            let trailingClose = selNS.substring(from: selLen - closeLen)
            if isAnyColorOpen(leadingOpen), trailingClose.lowercased() == closeTag {
                let innerLen = selLen - openLen - closeLen
                let inner = selNS.substring(with: NSRange(location: openLen, length: innerLen))
                if leadingOpen.lowercased() == targetOpen {
                    let newText = before + inner + after
                    return MarkdownFormatResult(text: newText, selectionLocation: loc, selectionLength: innerLen)
                } else {
                    let newText = before + targetOpen + inner + closeTag + after
                    return MarkdownFormatResult(text: newText, selectionLocation: loc + openLen, selectionLength: innerLen)
                }
            }
        }

        // Case 3: Wrap selection (or insert empty tag pair at caret)
        let newText = before + targetOpen + selected + closeTag + after
        return MarkdownFormatResult(text: newText, selectionLocation: loc + openLen, selectionLength: selLen)
    }

    // MARK: - Measurement & Drawing

    static func measurePrefixWidth(for kind: MarkdownLineKind, fontSize: CGFloat, baseBold: Bool) -> CGFloat {
        switch kind {
        case .paragraph, .heading, .codeBlock:
            return 0
        case .blockquote:
            return fontSize * 0.85
        case .bullet(let indent):
            return CGFloat(indent) * fontSize * 1.1 + fontSize * 1.05
        case .checklist(_, let indent):
            return CGFloat(indent) * fontSize * 1.1 + fontSize * 1.4
        case .numbered(let marker, let indent):
            let text = marker + " "
            let w = measureRunWidth(text, fontSize: fontSize, bold: baseBold, italic: false)
            return CGFloat(indent) * fontSize * 1.1 + w
        }
    }

    static func measureRunWidth(_ text: String, fontSize: CGFloat, bold: Bool, italic: Bool) -> CGFloat {
        guard !text.isEmpty else { return 0 }
        let font = monospaceFont(size: fontSize, bold: bold, italic: italic)
        return (text as NSString).size(withAttributes: [.font: font]).width
    }

    static func codeBlockHeaderHeight(language: String?, baseFontSize: CGFloat) -> CGFloat {
        guard let language, !language.isEmpty else { return 0 }
        return baseFontSize * 0.92
    }

    static func measureLabelSize(text: String, fontSize: CGFloat, baseBold: Bool) -> CGSize {
        let cacheKey = "\(fontSize.bitPattern)-\(baseBold ? 1 : 0)-\(text)"
        if let cached = labelSizeCache.object(forKey: cacheKey) {
            return cached
        }
        let parsed = parse(text)
        var maxW: CGFloat = 0
        var totalH: CGFloat = 0
        var i = 0

        while i < parsed.count {
            let line = parsed[i]
            if case .codeBlock(let lang, true, _) = line.kind {
                let codeFontSize = fontSize * line.fontScale
                let codeLineH = codeFontSize * lineHeightMultiplier
                let headerH = codeBlockHeaderHeight(language: lang, baseFontSize: fontSize)
                let langW: CGFloat = lang.map {
                    measureRunWidth($0, fontSize: max(9, fontSize * 0.65), bold: true, italic: false)
                } ?? 0
                var blockMaxW: CGFloat = 0
                var lineCount = 0
                var j = i
                while j < parsed.count {
                    guard case .codeBlock(_, _, let isLast) = parsed[j].kind else { break }
                    let raw = parsed[j].spans.map(\.text).joined()
                    let w = measureRunWidth(raw.isEmpty ? " " : raw, fontSize: codeFontSize, bold: baseBold, italic: false)
                    if w > blockMaxW { blockMaxW = w }
                    lineCount += 1
                    j += 1
                    if isLast { break }
                }
                let gutter = measureGutterWidth(lineCount: lineCount, codeFontSize: codeFontSize)
                let contentW = max(langW, gutter.totalW + blockMaxW)
                let boxW = max(48, contentW + codeBlockPaddingX * 2)
                if boxW > maxW { maxW = boxW }
                totalH += codeBlockPaddingY * 2 + headerH + CGFloat(lineCount) * codeLineH + codeBlockGapY
                i = j
                continue
            }

            let lineFontSize = fontSize * line.fontScale
            let lineHeight = lineFontSize * lineHeightMultiplier
            var lineW = measurePrefixWidth(for: line.kind, fontSize: lineFontSize, baseBold: baseBold)
            if line.spans.isEmpty {
                lineW = max(lineW, measureRunWidth(" ", fontSize: lineFontSize, bold: baseBold || line.forcesBold, italic: line.defaultsItalic))
            } else {
                for span in line.spans {
                    let isBold = baseBold || line.forcesBold || span.isBold
                    let isItalic = line.defaultsItalic || span.isItalic
                    let spanFontSize = (span.isSuperscript || span.isSubscript) ? max(7, lineFontSize * 0.72) : lineFontSize
                    let w = measureRunWidth(span.text, fontSize: spanFontSize, bold: isBold, italic: isItalic)
                    lineW += w + (span.isCode ? codePaddingX * 2 : 0)
                }
            }
            if lineW > maxW { maxW = lineW }
            totalH += lineHeight
            i += 1
        }

        let minLineH = fontSize * lineHeightMultiplier
        let measured = CGSize(
            width: max(24, ceil(maxW) + horizontalInset * 2),
            height: max(minLineH, ceil(totalH) + verticalInset * 2)
        )
        labelSizeCache.setObject(measured, forKey: cacheKey)
        return measured
    }

    static func drawTextLabel(
        _ label: TextLabel,
        in ctx: CGContext,
        color: Color,
        textPresets: [Color] = [],
        isDarkMode: Bool = false
    ) {
        guard !label.text.isEmpty else { return }
        let parsed = parse(label.text)
        let center = label.cgCenter
        let cgInk = StrokeRenderer.cgColor(from: color)

        ctx.saveGState()
        ctx.setBlendMode(.normal)
        if label.rotation != 0 {
            ctx.translateBy(x: center.x, y: center.y)
            ctx.rotate(by: label.cgRotation)
            ctx.translateBy(x: -center.x, y: -center.y)
        }

        #if os(iOS)
        let platformColor = UIColor(color)
        let mutedColor = platformColor.withAlphaComponent(0.75)
        let langColor = platformColor.withAlphaComponent(0.55)
        let lineNumColor = platformColor.withAlphaComponent(0.42)
        let codeBgColor = platformColor.withAlphaComponent(0.13).cgColor
        let blockBgColor = platformColor.withAlphaComponent(0.08).cgColor
        let blockBorderColor = platformColor.withAlphaComponent(0.22).cgColor
        let dividerColor = platformColor.withAlphaComponent(0.16).cgColor
        UIGraphicsPushContext(ctx)
        #else
        let platformColor = NSColor(color)
        let mutedColor = platformColor.withAlphaComponent(0.75)
        let langColor = platformColor.withAlphaComponent(0.55)
        let lineNumColor = platformColor.withAlphaComponent(0.42)
        let codeBgColor = platformColor.withAlphaComponent(0.13).cgColor
        let blockBgColor = platformColor.withAlphaComponent(0.08).cgColor
        let blockBorderColor = platformColor.withAlphaComponent(0.22).cgColor
        let dividerColor = platformColor.withAlphaComponent(0.16).cgColor
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
        #endif

        var cursorY = label.cgPosition.y + verticalInset
        let startX = label.cgPosition.x + horizontalInset
        var i = 0

        while i < parsed.count {
            let line = parsed[i]

            // Fenced code block group with line numbers + syntax highlighting
            if case .codeBlock(let lang, true, _) = line.kind {
                let codeFontSize = label.fontSize * line.fontScale
                let codeLineH = codeFontSize * lineHeightMultiplier
                let headerH = codeBlockHeaderHeight(language: lang, baseFontSize: label.fontSize)
                let langFontSize = max(9, label.fontSize * 0.65)
                let langW: CGFloat = lang.map {
                    measureRunWidth($0, fontSize: langFontSize, bold: true, italic: false)
                } ?? 0
                var blockLines: [String] = []
                var blockMaxW: CGFloat = 0
                var j = i
                while j < parsed.count {
                    guard case .codeBlock(_, _, let isLast) = parsed[j].kind else { break }
                    let raw = parsed[j].spans.map(\.text).joined()
                    blockLines.append(raw)
                    let w = measureRunWidth(raw.isEmpty ? " " : raw, fontSize: codeFontSize, bold: label.isBold, italic: false)
                    if w > blockMaxW { blockMaxW = w }
                    j += 1
                    if isLast { break }
                }

                let gutter = measureGutterWidth(lineCount: blockLines.count, codeFontSize: codeFontSize)
                let contentW = max(langW, gutter.totalW + blockMaxW)
                let boxW = max(48, contentW + codeBlockPaddingX * 2)
                let boxH = codeBlockPaddingY * 2 + headerH + CGFloat(blockLines.count) * codeLineH
                let boxRect = CGRect(x: startX, y: cursorY + 1, width: boxW, height: boxH)
                let boxPath = CGPath(roundedRect: boxRect, cornerWidth: 6, cornerHeight: 6, transform: nil)

                ctx.saveGState()
                ctx.setFillColor(blockBgColor)
                ctx.addPath(boxPath)
                ctx.fillPath()
                ctx.setStrokeColor(blockBorderColor)
                ctx.setLineWidth(1)
                ctx.addPath(boxPath)
                ctx.strokePath()
                ctx.restoreGState()

                var innerY = boxRect.minY + codeBlockPaddingY
                if let lang, !lang.isEmpty {
                    let langFont = monospaceFont(size: langFontSize, bold: true, italic: false)
                    let langAttrs: [NSAttributedString.Key: Any] = [
                        .font: langFont,
                        .foregroundColor: langColor,
                    ]
                    (lang as NSString).draw(at: CGPoint(x: boxRect.minX + codeBlockPaddingX, y: innerY), withAttributes: langAttrs)
                    let sepY = innerY + headerH - 3
                    ctx.saveGState()
                    ctx.setStrokeColor(dividerColor)
                    ctx.setLineWidth(1)
                    ctx.move(to: CGPoint(x: boxRect.minX + 1, y: sepY))
                    ctx.addLine(to: CGPoint(x: boxRect.maxX - 1, y: sepY))
                    ctx.strokePath()
                    ctx.restoreGState()
                    innerY += headerH
                }

                // Vertical gutter divider between line numbers and code
                let dividerX = boxRect.minX + codeBlockPaddingX + gutter.textW + gutterPadRight
                ctx.saveGState()
                ctx.setStrokeColor(dividerColor)
                ctx.setLineWidth(1)
                ctx.move(to: CGPoint(x: dividerX, y: innerY))
                ctx.addLine(to: CGPoint(x: dividerX, y: innerY + CGFloat(blockLines.count) * codeLineH))
                ctx.strokePath()
                ctx.restoreGState()

                let lineNumFont = monospaceFont(size: codeFontSize, bold: false, italic: false)
                let lineNumAttrs: [NSAttributedString.Key: Any] = [
                    .font: lineNumFont,
                    .foregroundColor: lineNumColor,
                ]
                let tokenizedLines = tokenizeCodeBlock(blockLines, language: lang)
                let codeStartX = dividerX + 1 + gutterGapAfterDivider

                for (lineIdx, tokens) in tokenizedLines.enumerated() {
                    let numStr = "\(lineIdx + 1)" as NSString
                    let numW = numStr.size(withAttributes: [.font: lineNumFont]).width
                    numStr.draw(
                        at: CGPoint(x: dividerX - gutterPadRight - numW, y: innerY),
                        withAttributes: lineNumAttrs
                    )

                    var tokX = codeStartX
                    for tok in tokens {
                        let tokItalic = tok.kind == .comment
                        let tokBold = label.isBold || tok.kind == .keyword
                        let tokFont = monospaceFont(size: codeFontSize, bold: tokBold, italic: tokItalic)
                        let tokColor = syntaxColor(for: tok.kind, isDarkMode: isDarkMode, fallback: color)
                        #if os(iOS)
                        let fg = UIColor(tokColor)
                        #else
                        let fg = NSColor(tokColor)
                        #endif
                        let nsTok = tok.text as NSString
                        nsTok.draw(at: CGPoint(x: tokX, y: innerY), withAttributes: [
                            .font: tokFont,
                            .foregroundColor: fg,
                        ])
                        tokX += nsTok.size(withAttributes: [.font: tokFont]).width
                    }
                    innerY += codeLineH
                }

                cursorY += boxH + codeBlockGapY
                i = j
                continue
            }

            let lineFontSize = label.fontSize * line.fontScale
            let lineHeight = lineFontSize * lineHeightMultiplier
            let prefixW = measurePrefixWidth(for: line.kind, fontSize: lineFontSize, baseBold: label.isBold)

            // Draw block prefix decoration
            switch line.kind {
            case .paragraph, .heading, .codeBlock:
                break
            case .blockquote:
                let barRect = CGRect(
                    x: startX + 2,
                    y: cursorY + lineFontSize * 0.12,
                    width: max(2, lineFontSize * 0.12),
                    height: lineHeight * 0.78
                )
                ctx.saveGState()
                ctx.setFillColor(cgInk.copy(alpha: 0.45) ?? cgInk)
                ctx.addPath(CGPath(roundedRect: barRect, cornerWidth: 1.5, cornerHeight: 1.5, transform: nil))
                ctx.fillPath()
                ctx.restoreGState()
            case .bullet(let indent):
                let bulletX = startX + CGFloat(indent) * lineFontSize * 1.1 + lineFontSize * 0.35
                let bulletY = cursorY + lineFontSize * 0.62
                let r = max(2, lineFontSize * 0.14)
                ctx.saveGState()
                ctx.setFillColor(cgInk)
                ctx.fillEllipse(in: CGRect(x: bulletX - r, y: bulletY - r, width: r * 2, height: r * 2))
                ctx.restoreGState()
            case .numbered(let marker, let indent):
                let markerX = startX + CGFloat(indent) * lineFontSize * 1.1
                let markerFont = monospaceFont(size: lineFontSize, bold: label.isBold, italic: false)
                let attrs: [NSAttributedString.Key: Any] = [
                    .font: markerFont,
                    .foregroundColor: platformColor,
                ]
                (marker as NSString).draw(at: CGPoint(x: markerX, y: cursorY), withAttributes: attrs)
            case .checklist(let checked, let indent):
                let boxSize = max(10, lineFontSize * 0.76)
                let boxX = startX + CGFloat(indent) * lineFontSize * 1.1 + lineFontSize * 0.1
                let boxY = cursorY + (lineFontSize * 1.15 - boxSize) / 2
                let boxRect = CGRect(x: boxX, y: boxY, width: boxSize, height: boxSize)
                let boxPath = CGPath(roundedRect: boxRect, cornerWidth: max(2, boxSize * 0.2), cornerHeight: max(2, boxSize * 0.2), transform: nil)
                ctx.saveGState()
                if checked {
                    ctx.setFillColor(cgInk.copy(alpha: 0.18) ?? cgInk)
                    ctx.addPath(boxPath)
                    ctx.fillPath()
                }
                ctx.setStrokeColor(cgInk)
                ctx.setLineWidth(max(1.2, lineFontSize * 0.08))
                ctx.addPath(boxPath)
                ctx.strokePath()
                if checked {
                    ctx.setLineCap(.round)
                    ctx.setLineJoin(.round)
                    ctx.beginPath()
                    ctx.move(to: CGPoint(x: boxRect.minX + boxSize * 0.22, y: boxRect.minY + boxSize * 0.52))
                    ctx.addLine(to: CGPoint(x: boxRect.minX + boxSize * 0.44, y: boxRect.minY + boxSize * 0.74))
                    ctx.addLine(to: CGPoint(x: boxRect.minX + boxSize * 0.80, y: boxRect.minY + boxSize * 0.28))
                    ctx.strokePath()
                }
                ctx.restoreGState()
            }

            // Draw inline spans
            var cursorX = startX + prefixW
            let isCheckedChecklist: Bool = {
                if case .checklist(let checked, _) = line.kind { return checked }
                return false
            }()

            for span in line.spans {
                let isBold = label.isBold || line.forcesBold || span.isBold
                let isItalic = line.defaultsItalic || span.isItalic
                let spanFontSize = (span.isSuperscript || span.isSubscript) ? max(7, lineFontSize * 0.72) : lineFontSize
                let scriptOffsetY: CGFloat = span.isSuperscript ? -lineFontSize * 0.14 : (span.isSubscript ? lineFontSize * 0.34 : 0)
                let drawY = cursorY + scriptOffsetY
                let font = monospaceFont(size: spanFontSize, bold: isBold, italic: isItalic)
                let spanText = span.text as NSString
                let runSize = spanText.size(withAttributes: [.font: font])

                if span.isCode {
                    // Wrap both top ascenders and bottom descenders comfortably inside the pill
                    let padY: CGFloat = max(1.5, spanFontSize * 0.06)
                    let pillH = max(runSize.height, spanFontSize * 1.18) + padY * 2
                    let pillRect = CGRect(
                        x: cursorX,
                        y: drawY - padY,
                        width: runSize.width + codePaddingX * 2,
                        height: pillH
                    )
                    ctx.saveGState()
                    ctx.setFillColor(codeBgColor)
                    ctx.addPath(CGPath(roundedRect: pillRect, cornerWidth: 4, cornerHeight: 4, transform: nil))
                    ctx.fillPath()
                    ctx.restoreGState()
                    cursorX += codePaddingX
                }

                let isMuted = (line.kind == .blockquote || isCheckedChecklist)
                let fgColor: Any = {
                    if let cIdx = span.colorPresetIndex, textPresets.indices.contains(cIdx) {
                        #if os(iOS)
                        let base = UIColor(textPresets[cIdx])
                        return isMuted ? base.withAlphaComponent(0.75) : base
                        #else
                        let base = NSColor(textPresets[cIdx])
                        return isMuted ? base.withAlphaComponent(0.75) : base
                        #endif
                    }
                    return isMuted ? mutedColor : platformColor
                }()
                var attrs: [NSAttributedString.Key: Any] = [
                    .font: font,
                    .foregroundColor: fgColor,
                ]
                if span.isUnderline {
                    attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
                }
                if span.isStrikethrough || isCheckedChecklist {
                    attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
                }

                spanText.draw(at: CGPoint(x: cursorX, y: drawY), withAttributes: attrs)
                cursorX += runSize.width + (span.isCode ? codePaddingX : 0)
            }

            cursorY += lineHeight
            i += 1
        }

        #if os(iOS)
        UIGraphicsPopContext()
        #else
        NSGraphicsContext.restoreGraphicsState()
        #endif
        ctx.restoreGState()
    }

    // MARK: - Live WYSIWYG Rich-Text Editing (NSAttributedString <-> Markdown)

    #if os(iOS)
    typealias RichColor = UIColor
    typealias RichFont = UIFont
    #else
    typealias RichColor = NSColor
    typealias RichFont = NSFont
    #endif

    static let tbBoldKey = NSAttributedString.Key("TissueBox.isBold")
    static let tbItalicKey = NSAttributedString.Key("TissueBox.isItalic")
    static let tbCodeKey = NSAttributedString.Key("TissueBox.isCode")
    static let tbScriptKey = NSAttributedString.Key("TissueBox.script") // "sup" | "sub"
    static let tbColorPresetKey = NSAttributedString.Key("TissueBox.colorPresetIndex")

    static func richAttributes(
        baseFontSize: CGFloat,
        isBold: Bool,
        isItalic: Bool,
        isUnderline: Bool,
        isStrikethrough: Bool,
        isCode: Bool,
        script: String?,
        colorPresetIndex: Int?,
        baseColor: RichColor,
        presets: [Color],
        paragraphStyle: NSParagraphStyle? = nil
    ) -> [NSAttributedString.Key: Any] {
        let isScript = (script == "sup" || script == "sub")
        let effectiveSize = isScript ? max(7, baseFontSize * 0.72) : baseFontSize
        let font = monospaceFont(size: effectiveSize, bold: isBold, italic: isItalic)
        let fgColor: RichColor = {
            if let idx = colorPresetIndex, presets.indices.contains(idx) {
                return RichColor(presets[idx])
            }
            return baseColor
        }()

        var attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: fgColor,
            tbBoldKey: isBold,
            tbItalicKey: isItalic,
            tbCodeKey: isCode,
        ]
        if let paragraphStyle {
            attrs[.paragraphStyle] = paragraphStyle
        }
        if isUnderline {
            attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
        }
        if isStrikethrough {
            attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
        }
        if isCode {
            attrs[.backgroundColor] = RichColor.gray.withAlphaComponent(0.18)
        }
        if let script, isScript {
            attrs[tbScriptKey] = script
            attrs[.baselineOffset] = script == "sup" ? (baseFontSize * 0.28) : (-baseFontSize * 0.18)
        }
        if let idx = colorPresetIndex, presets.indices.contains(idx) {
            attrs[tbColorPresetKey] = idx
        }
        return attrs
    }

    /// Converts stored Markdown text into a live WYSIWYG `NSMutableAttributedString` with zero visible formatting tokens.
    static func attributedString(
        fromMarkdown text: String,
        baseFontSize: CGFloat,
        baseBold: Bool,
        baseColor: RichColor,
        presets: [Color],
        paragraphStyle: NSParagraphStyle? = nil
    ) -> NSMutableAttributedString {
        let out = NSMutableAttributedString()
        let rawLines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        let defaultAttrs = richAttributes(
            baseFontSize: baseFontSize,
            isBold: baseBold,
            isItalic: false,
            isUnderline: false,
            isStrikethrough: false,
            isCode: false,
            script: nil,
            colorPresetIndex: nil,
            baseColor: baseColor,
            presets: presets,
            paragraphStyle: paragraphStyle
        )

        var inCodeFence = false
        for (lineIdx, rawLine) in rawLines.enumerated() {
            if lineIdx > 0 {
                out.append(NSAttributedString(string: "\n", attributes: defaultAttrs))
            }
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("```") {
                inCodeFence.toggle()
                out.append(NSAttributedString(string: rawLine, attributes: defaultAttrs))
                continue
            }
            if inCodeFence {
                out.append(NSAttributedString(string: rawLine, attributes: defaultAttrs))
                continue
            }

            // Preserve block-level Markdown prefix verbatim if present, while parsing inline spans cleanly.
            let parsedLines = parse(rawLine)
            guard let parsed = parsedLines.first else {
                out.append(NSAttributedString(string: rawLine, attributes: defaultAttrs))
                continue
            }
            let prefixText: String = {
                switch parsed.kind {
                case .paragraph, .codeBlock:
                    return ""
                case .heading(let lvl):
                    return String(repeating: "#", count: lvl) + " "
                case .bullet(let indent):
                    return String(repeating: "  ", count: indent) + "- "
                case .numbered(let marker, let indent):
                    return String(repeating: "  ", count: indent) + "\(marker) "
                case .checklist(let checked, let indent):
                    return String(repeating: "  ", count: indent) + (checked ? "- [x] " : "- [ ] ")
                case .blockquote:
                    return "> "
                }
            }()
            if !prefixText.isEmpty {
                out.append(NSAttributedString(string: prefixText, attributes: defaultAttrs))
            }

            for span in parsed.spans {
                let script: String? = span.isSuperscript ? "sup" : (span.isSubscript ? "sub" : nil)
                let attrs = richAttributes(
                    baseFontSize: baseFontSize,
                    isBold: baseBold || span.isBold,
                    isItalic: span.isItalic,
                    isUnderline: span.isUnderline,
                    isStrikethrough: span.isStrikethrough,
                    isCode: span.isCode,
                    script: script,
                    colorPresetIndex: span.colorPresetIndex,
                    baseColor: baseColor,
                    presets: presets,
                    paragraphStyle: paragraphStyle
                )
                out.append(NSAttributedString(string: span.text, attributes: attrs))
            }
        }
        return out
    }

    /// Serializes a live WYSIWYG `NSAttributedString` back into canonical Tissue Box Markdown.
    static func markdown(from attributed: NSAttributedString, baseBold: Bool) -> String {
        let fullStr = attributed.string as NSString
        guard fullStr.length > 0 else { return "" }

        struct StyledRun: Equatable {
            var text: String
            var isBold: Bool
            var isItalic: Bool
            var isUnderline: Bool
            var isStrikethrough: Bool
            var isCode: Bool
            var script: String?
            var colorPresetIndex: Int?
        }

        func formatRun(_ r: StyledRun) -> String {
            var s = r.text
            guard !s.isEmpty else { return "" }
            if r.isCode {
                s = "`\(s)`"
            } else {
                if r.isBold && !baseBold { s = "**\(s)**" }
                if r.isItalic { s = "*\(s)*" }
                if r.isUnderline { s = "<u>\(s)</u>" }
                if r.isStrikethrough { s = "~~\(s)~~" }
            }
            if r.script == "sup" { s = "<sup>\(s)</sup>" }
            else if r.script == "sub" { s = "<sub>\(s)</sub>" }
            if let cIdx = r.colorPresetIndex, (0..<8).contains(cIdx) {
                s = "<c:\(cIdx + 1)>\(s)</c>"
            }
            return s
        }

        var lineStrings: [String] = []
        var lineStart = 0
        let totalLen = fullStr.length
        while lineStart <= totalLen {
            let searchRange = NSRange(location: lineStart, length: totalLen - lineStart)
            let nlRange = fullStr.range(of: "\n", options: [], range: searchRange)
            let lineEnd = nlRange.location == NSNotFound ? totalLen : nlRange.location
            let lineRange = NSRange(location: lineStart, length: lineEnd - lineStart)

            var runs: [StyledRun] = []
            if lineRange.length > 0 {
                attributed.enumerateAttributes(in: lineRange, options: []) { attrs, range, _ in
                    let piece = fullStr.substring(with: range)
                    let isBold = (attrs[tbBoldKey] as? Bool) ?? baseBold
                    let isItalic = (attrs[tbItalicKey] as? Bool) ?? false
                    let isUnderline = ((attrs[.underlineStyle] as? Int) ?? 0) != 0
                    let isStrikethrough = ((attrs[.strikethroughStyle] as? Int) ?? 0) != 0
                    let isCode = (attrs[tbCodeKey] as? Bool) ?? false
                    let script = attrs[tbScriptKey] as? String
                    let colorIdx = attrs[tbColorPresetKey] as? Int

                    if var last = runs.last,
                       last.isBold == isBold,
                       last.isItalic == isItalic,
                       last.isUnderline == isUnderline,
                       last.isStrikethrough == isStrikethrough,
                       last.isCode == isCode,
                       last.script == script,
                       last.colorPresetIndex == colorIdx {
                        last.text += piece
                        runs[runs.count - 1] = last
                    } else {
                        runs.append(StyledRun(
                            text: piece,
                            isBold: isBold,
                            isItalic: isItalic,
                            isUnderline: isUnderline,
                            isStrikethrough: isStrikethrough,
                            isCode: isCode,
                            script: script,
                            colorPresetIndex: colorIdx
                        ))
                    }
                }
            }
            lineStrings.append(runs.map(formatRun).joined())
            if nlRange.location == NSNotFound { break }
            lineStart = nlRange.location + 1
        }
        return lineStrings.joined(separator: "\n")
    }

    static func activeFormatState(
        in storage: NSAttributedString,
        selectedRange: NSRange,
        typingAttributes: [NSAttributedString.Key: Any],
        baseBold: Bool
    ) -> ActiveTextFormatState {
        let attrs: [NSAttributedString.Key: Any]
        if selectedRange.length > 0 && selectedRange.location < storage.length {
            attrs = storage.attributes(at: selectedRange.location, effectiveRange: nil)
        } else if !typingAttributes.isEmpty {
            attrs = typingAttributes
        } else if selectedRange.location > 0 && selectedRange.location <= storage.length {
            attrs = storage.attributes(at: selectedRange.location - 1, effectiveRange: nil)
        } else {
            attrs = [:]
        }
        let script = attrs[tbScriptKey] as? String
        return ActiveTextFormatState(
            isBold: (attrs[tbBoldKey] as? Bool) ?? baseBold,
            isItalic: (attrs[tbItalicKey] as? Bool) ?? false,
            isUnderline: ((attrs[.underlineStyle] as? Int) ?? 0) != 0,
            isStrikethrough: ((attrs[.strikethroughStyle] as? Int) ?? 0) != 0,
            isCode: (attrs[tbCodeKey] as? Bool) ?? false,
            isSuperscript: script == "sup",
            isSubscript: script == "sub"
        )
    }

    static func applyRichCommand(
        _ command: TextRichFormatCommand,
        to storage: NSTextStorage,
        selectedRange: NSRange,
        typingAttributes: inout [NSAttributedString.Key: Any],
        baseFontSize: CGFloat,
        baseBold: Bool,
        baseColor: RichColor,
        presets: [Color],
        paragraphStyle: NSParagraphStyle? = nil
    ) {
        let currentState = activeFormatState(
            in: storage,
            selectedRange: selectedRange,
            typingAttributes: typingAttributes,
            baseBold: baseBold
        )

        func mutateAttrs(_ old: [NSAttributedString.Key: Any]) -> [NSAttributedString.Key: Any] {
            var isBold = (old[tbBoldKey] as? Bool) ?? baseBold
            var isItalic = (old[tbItalicKey] as? Bool) ?? false
            var isUnderline = ((old[.underlineStyle] as? Int) ?? 0) != 0
            var isStrikethrough = ((old[.strikethroughStyle] as? Int) ?? 0) != 0
            var isCode = (old[tbCodeKey] as? Bool) ?? false
            var script = old[tbScriptKey] as? String
            var colorIdx = old[tbColorPresetKey] as? Int

            switch command {
            case .toggleBold: isBold = !currentState.isBold
            case .toggleItalic: isItalic = !currentState.isItalic
            case .toggleUnderline: isUnderline = !currentState.isUnderline
            case .toggleStrikethrough: isStrikethrough = !currentState.isStrikethrough
            case .toggleCode: isCode = !currentState.isCode
            case .toggleSuperscript: script = currentState.isSuperscript ? nil : "sup"
            case .toggleSubscript: script = currentState.isSubscript ? nil : "sub"
            case .setColorPreset(let idx):
                colorIdx = (colorIdx == idx) ? nil : idx
            }

            return richAttributes(
                baseFontSize: baseFontSize,
                isBold: isBold,
                isItalic: isItalic,
                isUnderline: isUnderline,
                isStrikethrough: isStrikethrough,
                isCode: isCode,
                script: script,
                colorPresetIndex: colorIdx,
                baseColor: baseColor,
                presets: presets,
                paragraphStyle: (old[.paragraphStyle] as? NSParagraphStyle) ?? paragraphStyle
            )
        }

        let safeLoc = max(0, min(selectedRange.location, storage.length))
        let safeLen = max(0, min(selectedRange.length, storage.length - safeLoc))
        if safeLen > 0 {
            let targetRange = NSRange(location: safeLoc, length: safeLen)
            storage.beginEditing()
            var replacements: [(NSRange, [NSAttributedString.Key: Any])] = []
            storage.enumerateAttributes(in: targetRange, options: []) { oldAttrs, subRange, _ in
                replacements.append((subRange, mutateAttrs(oldAttrs)))
            }
            for (r, newAttrs) in replacements {
                storage.setAttributes(newAttrs, range: r)
            }
            storage.endEditing()
            typingAttributes = mutateAttrs(typingAttributes)
        } else {
            typingAttributes = mutateAttrs(typingAttributes)
        }
    }

    static func rescaleAttributedStorage(
        _ storage: NSTextStorage,
        typingAttributes: inout [NSAttributedString.Key: Any],
        newBaseFontSize: CGFloat,
        baseBold: Bool,
        baseColor: RichColor,
        presets: [Color],
        paragraphStyle: NSParagraphStyle? = nil
    ) {
        func rebuilt(_ old: [NSAttributedString.Key: Any]) -> [NSAttributedString.Key: Any] {
            richAttributes(
                baseFontSize: newBaseFontSize,
                isBold: (old[tbBoldKey] as? Bool) ?? baseBold,
                isItalic: (old[tbItalicKey] as? Bool) ?? false,
                isUnderline: ((old[.underlineStyle] as? Int) ?? 0) != 0,
                isStrikethrough: ((old[.strikethroughStyle] as? Int) ?? 0) != 0,
                isCode: (old[tbCodeKey] as? Bool) ?? false,
                script: old[tbScriptKey] as? String,
                colorPresetIndex: old[tbColorPresetKey] as? Int,
                baseColor: baseColor,
                presets: presets,
                paragraphStyle: paragraphStyle ?? (old[.paragraphStyle] as? NSParagraphStyle)
            )
        }
        if storage.length > 0 {
            storage.beginEditing()
            var updates: [(NSRange, [NSAttributedString.Key: Any])] = []
            storage.enumerateAttributes(in: NSRange(location: 0, length: storage.length), options: []) { oldAttrs, range, _ in
                updates.append((range, rebuilt(oldAttrs)))
            }
            for (r, a) in updates {
                storage.setAttributes(a, range: r)
            }
            storage.endEditing()
        }
        typingAttributes = rebuilt(typingAttributes)
    }
}
