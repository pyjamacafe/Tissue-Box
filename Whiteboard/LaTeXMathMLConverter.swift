import Foundation

/// Pure-Swift LaTeX → native WebKit `<math>` MathML Core converter (zero third-party libraries).
/// Supports inline (`$...$`), display (`$$...$$`), and fenced `math`/`latex` blocks with full
/// fractions, roots, scripts, big operators, matrices, aligned environments, Greek letters,
/// mathematical symbols, accents, stretchy delimiters, and Blackboard/Calligraphic/Fraktur styles.
nonisolated enum LaTeXMathMLConverter {

    // MARK: - Public API

    /// Converts a LaTeX math string into a self-contained WebKit-compatible `<math>` MathML element.
    static func render(_ latex: String, display: Bool) -> String {
        let trimmed = latex.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        let tokens = tokenize(trimmed)
        var parser = Parser(tokens: tokens, displayMode: display)
        let inner = parser.parseExpression(until: [])
        let displayAttr = display ? "block" : "inline"
        let cls = display ? "md-math-block" : "md-math-inline"
        return "<math xmlns=\"http://www.w3.org/1998/Math/MathML\" display=\"\(displayAttr)\" class=\"\(cls)\">\(inner)</math>"
    }

    /// Heuristic guard for inline `$...$` spans so ordinary currency like `$5 and $10` is NOT treated as math.
    static func isLikelyInlineMath(_ content: String) -> Bool {
        guard !content.isEmpty else { return false }
        // Standard Pandoc/GitHub rule: no leading or trailing space immediately inside `$ ... $`
        if content.first?.isWhitespace == true || content.last?.isWhitespace == true {
            return false
        }
        // Reject newlines inside single-$ inline math
        if content.contains("\n") || content.contains("\r") {
            return false
        }
        // If it starts with a digit and contains currency-like prose ("5 and ", "10.00 to "), reject
        if let first = content.first, first.isNumber {
            let lowered = content.lowercased()
            if lowered.contains(" and ") || lowered.contains(" or ") || lowered.contains(" to ") || lowered.contains(" for ") || lowered.contains(" per ") {
                return false
            }
            // Pure currency with spaces like "$5 USD" (no math symbols/commands)
            let hasMathCue = content.contains("\\") || content.contains("^") || content.contains("_")
                || content.contains("=") || content.contains("+") || content.contains("-")
                || content.contains("*") || content.contains("/") || content.contains("<")
                || content.contains(">") || content.contains("(") || content.contains("{")
            if content.contains(" ") && !hasMathCue {
                return false
            }
        }
        return true
    }

    // MARK: - Tokenizer

    private enum Token: Equatable {
        case command(String)   // e.g. "frac", "alpha", "\\", "{", ","
        case openBrace         // {
        case closeBrace        // }
        case openBracket       // [
        case closeBracket      // ]
        case caret             // ^
        case underscore        // _
        case ampersand         // &
        case number(String)    // 123, 3.14
        case identifier(String)// single ASCII letter
        case symbol(String)    // +, -, =, (, ), |, etc.
        case whitespace
    }

    private static func tokenize(_ input: String) -> [Token] {
        var tokens: [Token] = []
        let chars = Array(input)
        let n = chars.count
        var i = 0

        while i < n {
            let ch = chars[i]

            // Skip LaTeX comments (% to end of line)
            if ch == "%" {
                while i < n && chars[i] != "\n" { i += 1 }
                continue
            }

            if ch.isWhitespace {
                while i < n && chars[i].isWhitespace { i += 1 }
                tokens.append(.whitespace)
                continue
            }

            if ch == "\\" {
                i += 1
                guard i < n else { break }
                let next = chars[i]
                if next.isLetter {
                    var j = i
                    while j < n && chars[j].isLetter { j += 1 }
                    // Include optional trailing * (e.g., \operatorname*, \xrightarrow)
                    if j < n && chars[j] == "*" {
                        let name = String(chars[i..<j])
                        if name == "operatorname" || name == "hspace" || name == "vspace" {
                            j += 1
                        }
                    }
                    tokens.append(.command(String(chars[i..<j])))
                    i = j
                } else {
                    tokens.append(.command(String(next)))
                    i += 1
                }
                continue
            }

            switch ch {
            case "{": tokens.append(.openBrace); i += 1
            case "}": tokens.append(.closeBrace); i += 1
            case "[": tokens.append(.openBracket); i += 1
            case "]": tokens.append(.closeBracket); i += 1
            case "^": tokens.append(.caret); i += 1
            case "_": tokens.append(.underscore); i += 1
            case "&": tokens.append(.ampersand); i += 1
            case "~": tokens.append(.command(" ")); i += 1
            default:
                if ch.isNumber {
                    var j = i
                    var seenDot = false
                    while j < n {
                        if chars[j].isNumber {
                            j += 1
                        } else if chars[j] == "." && !seenDot && j + 1 < n && chars[j + 1].isNumber {
                            seenDot = true
                            j += 1
                        } else {
                            break
                        }
                    }
                    tokens.append(.number(String(chars[i..<j])))
                    i = j
                } else if ch.isLetter {
                    tokens.append(.identifier(String(ch)))
                    i += 1
                } else {
                    tokens.append(.symbol(String(ch)))
                    i += 1
                }
            }
        }
        return tokens
    }

    // MARK: - Recursive Descent Parser

    private struct Parser {
        let tokens: [Token]
        var index: Int = 0
        var displayMode: Bool

        private var isAtEnd: Bool { index >= tokens.count }

        private func peek(_ offset: Int = 0) -> Token? {
            let idx = index + offset
            return idx < tokens.count ? tokens[idx] : nil
        }

        private mutating func skipWhitespace() {
            while let tok = peek(), tok == .whitespace {
                index += 1
            }
        }

        private mutating func nextToken() -> Token? {
            guard index < tokens.count else { return nil }
            let tok = tokens[index]
            index += 1
            return tok
        }

        mutating func parseExpression(until stopCommands: Set<String>, stopOnCloseBrace: Bool = false, stopOnCloseBracket: Bool = false, stopOnAmpersand: Bool = false, stopOnRowBreak: Bool = false) -> String {
            var parts: [String] = []
            while !isAtEnd {
                skipWhitespace()
                guard let tok = peek() else { break }

                if stopOnCloseBrace && tok == .closeBrace { break }
                if stopOnCloseBracket && tok == .closeBracket { break }
                if stopOnAmpersand && tok == .ampersand { break }
                if stopOnRowBreak && (tok == .command("\\") || tok == .command("cr")) { break }
                if case .command(let cmd) = tok, stopCommands.contains(cmd) { break }

                if let atom = parseScriptedAtom() {
                    parts.append(atom)
                } else {
                    // Advance safely to avoid infinite loop on unexpected closing delimiters
                    _ = nextToken()
                }
            }
            if parts.count == 1 { return parts[0] }
            return "<mrow>\(parts.joined())</mrow>"
        }

        private mutating func parseScriptedAtom() -> String? {
            skipWhitespace()
            guard let tok = peek() else { return nil }

            // Handle standalone prime(s) or leading sub/sup with empty base
            if tok == .caret || tok == .underscore {
                return attachScripts(to: "<mrow></mrow>", isBigOp: false, forceLimits: nil)
            }

            let (base, isBigOp) = parseAtom()
            guard let base else { return nil }

            var forceLimits: Bool? = nil
            skipWhitespace()
            if case .command("limits") = peek() {
                _ = nextToken()
                forceLimits = true
            } else if case .command("nolimits") = peek() {
                _ = nextToken()
                forceLimits = false
            }

            return attachScripts(to: base, isBigOp: isBigOp, forceLimits: forceLimits)
        }

        private mutating func attachScripts(to base: String, isBigOp: Bool, forceLimits: Bool?) -> String {
            var sub: String? = nil
            var sup: String? = nil
            var primeCount = 0

            while true {
                skipWhitespace()
                guard let next = peek() else { break }
                if next == .symbol("'") {
                    _ = nextToken()
                    primeCount += 1
                    continue
                }
                if next == .underscore && sub == nil {
                    _ = nextToken()
                    sub = parseArgument()
                    continue
                }
                if next == .caret && sup == nil {
                    _ = nextToken()
                    sup = parseArgument()
                    continue
                }
                break
            }

            if primeCount > 0 {
                let primeGlyph: String
                switch primeCount {
                case 1: primeGlyph = "&#x2032;"
                case 2: primeGlyph = "&#x2033;"
                case 3: primeGlyph = "&#x2034;"
                default: primeGlyph = String(repeating: "&#x2032;", count: primeCount)
                }
                let primeEl = "<mo>\(primeGlyph)</mo>"
                if let existingSup = sup {
                    sup = "<mrow>\(primeEl)\(existingSup)</mrow>"
                } else {
                    sup = primeEl
                }
            }

            guard sub != nil || sup != nil else { return base }

            let useUnderOver: Bool
            if let forced = forceLimits {
                useUnderOver = forced
            } else {
                useUnderOver = isBigOp && displayMode
            }

            if let s = sub, let p = sup {
                return useUnderOver
                    ? "<munderover>\(base)\(s)\(p)</munderover>"
                    : "<msubsup>\(base)\(s)\(p)</msubsup>"
            } else if let s = sub {
                return useUnderOver
                    ? "<munder>\(base)\(s)</munder>"
                    : "<msub>\(base)\(s)</msub>"
            } else if let p = sup {
                return useUnderOver
                    ? "<mover>\(base)\(p)</mover>"
                    : "<msup>\(base)\(p)</msup>"
            }
            return base
        }

        /// Parses a single required LaTeX argument: either `{ ... }` or one single token/atom.
        private mutating func parseArgument() -> String {
            skipWhitespace()
            guard let tok = peek() else { return "<mrow></mrow>" }
            if tok == .openBrace {
                _ = nextToken()
                let inner = parseExpression(until: [], stopOnCloseBrace: true)
                if peek() == .closeBrace { _ = nextToken() }
                return inner
            }
            let (atom, _) = parseAtom()
            return atom ?? "<mrow></mrow>"
        }

        /// Parses raw text inside `{ ... }` (used for `\text`, `\begin`, `\end`, `\color`, `\mathbb`, etc.).
        private mutating func parseRawBraceText() -> String {
            skipWhitespace()
            guard peek() == .openBrace else {
                if let tok = nextToken() {
                    return tokenRawText(tok)
                }
                return ""
            }
            _ = nextToken() // consume '{'
            var depth = 1
            var out = ""
            while let tok = nextToken() {
                if tok == .openBrace {
                    depth += 1
                    out += "{"
                } else if tok == .closeBrace {
                    depth -= 1
                    if depth == 0 { break }
                    out += "}"
                } else {
                    out += tokenRawText(tok)
                }
            }
            return out
        }

        private func tokenRawText(_ tok: Token) -> String {
            switch tok {
            case .command(let c):
                if c == " " { return " " }
                if c == "{" || c == "}" || c == "%" || c == "$" || c == "&" || c == "_" || c == "#" { return c }
                return "\\\(c)"
            case .openBrace: return "{"
            case .closeBrace: return "}"
            case .openBracket: return "["
            case .closeBracket: return "]"
            case .caret: return "^"
            case .underscore: return "_"
            case .ampersand: return "&"
            case .number(let s), .identifier(let s), .symbol(let s): return s
            case .whitespace: return " "
            }
        }

        private mutating func parseOptionalBracketArgument() -> String? {
            skipWhitespace()
            guard peek() == .openBracket else { return nil }
            _ = nextToken()
            let inner = parseExpression(until: [], stopOnCloseBracket: true)
            if peek() == .closeBracket { _ = nextToken() }
            return inner
        }

        /// Returns `(mathmlFragment, supportsUnderOverLimits)`.
        private mutating func parseAtom() -> (String?, Bool) {
            skipWhitespace()
            guard let tok = nextToken() else { return (nil, false) }

            switch tok {
            case .openBrace:
                let inner = parseExpression(until: [], stopOnCloseBrace: true)
                if peek() == .closeBrace { _ = nextToken() }
                return (inner, false)

            case .closeBrace, .ampersand:
                return (nil, false)

            case .openBracket:
                return ("<mo>[</mo>", false)

            case .closeBracket:
                return ("<mo>]</mo>", false)

            case .number(let num):
                return ("<mn>\(escapeXML(num))</mn>", false)

            case .identifier(let id):
                return ("<mi>\(escapeXML(id))</mi>", false)

            case .symbol(let sym):
                let mapped: String
                switch sym {
                case "-": mapped = "&#x2212;" // proper minus sign
                case "*": mapped = "&#x2217;"
                case "'": mapped = "&#x2032;"
                default: mapped = escapeXML(sym)
                }
                if sym == "(" || sym == ")" || sym == "|" {
                    return ("<mo stretchy=\"false\">\(mapped)</mo>", false)
                }
                return ("<mo>\(mapped)</mo>", false)

            case .caret, .underscore, .whitespace:
                return (nil, false)

            case .command(let cmd):
                return parseCommand(cmd)
            }
        }

        private mutating func parseCommand(_ cmd: String) -> (String?, Bool) {
            switch cmd {
            // Fractions
            case "frac", "dfrac", "tfrac", "cfrac":
                let num = parseArgument()
                let den = parseArgument()
                let frac = "<mfrac>\(num)\(den)</mfrac>"
                if cmd == "dfrac" || cmd == "cfrac" {
                    return ("<mstyle displaystyle=\"true\">\(frac)</mstyle>", false)
                } else if cmd == "tfrac" {
                    return ("<mstyle displaystyle=\"false\">\(frac)</mstyle>", false)
                }
                return (frac, false)

            // Binomials
            case "binom", "dbinom", "tbinom":
                let n = parseArgument()
                let k = parseArgument()
                let inner = "<mrow><mo stretchy=\"true\">(</mo><mfrac linethickness=\"0\">\(n)\(k)</mfrac><mo stretchy=\"true\">)</mo></mrow>"
                if cmd == "dbinom" { return ("<mstyle displaystyle=\"true\">\(inner)</mstyle>", false) }
                if cmd == "tbinom" { return ("<mstyle displaystyle=\"false\">\(inner)</mstyle>", false) }
                return (inner, false)

            // Roots
            case "sqrt":
                if let degree = parseOptionalBracketArgument() {
                    let radicand = parseArgument()
                    return ("<mroot>\(radicand)\(degree)</mroot>", false)
                } else {
                    let radicand = parseArgument()
                    return ("<msqrt>\(radicand)</msqrt>", false)
                }

            // Stretchy delimiters
            case "left":
                let openDelim = parseDelimiter()
                let body = parseExpression(until: ["right"])
                var closeDelim = ""
                if case .command("right") = peek() {
                    _ = nextToken()
                    closeDelim = parseDelimiter()
                }
                let openEl = openDelim.isEmpty ? "" : "<mo stretchy=\"true\" symmetric=\"true\">\(openDelim)</mo>"
                let closeEl = closeDelim.isEmpty ? "" : "<mo stretchy=\"true\" symmetric=\"true\">\(closeDelim)</mo>"
                return ("<mrow>\(openEl)\(body)\(closeEl)</mrow>", false)

            case "right":
                return (nil, false)

            case "big", "bigl", "bigr", "bigm":
                let d = parseDelimiter()
                return (d.isEmpty ? "" : "<mo stretchy=\"true\" minsize=\"1.2em\" maxsize=\"1.2em\">\(d)</mo>", false)
            case "Big", "Bigl", "Bigr", "Bigm":
                let d = parseDelimiter()
                return (d.isEmpty ? "" : "<mo stretchy=\"true\" minsize=\"1.6em\" maxsize=\"1.6em\">\(d)</mo>", false)
            case "bigg", "biggl", "biggr", "biggm":
                let d = parseDelimiter()
                return (d.isEmpty ? "" : "<mo stretchy=\"true\" minsize=\"2.0em\" maxsize=\"2.0em\">\(d)</mo>", false)
            case "Bigg", "Biggl", "Biggr", "Biggm":
                let d = parseDelimiter()
                return (d.isEmpty ? "" : "<mo stretchy=\"true\" minsize=\"2.4em\" maxsize=\"2.4em\">\(d)</mo>", false)

            // Environments (\begin{...} ... \end{...})
            case "begin":
                let env = parseRawBraceText().trimmingCharacters(in: .whitespacesAndNewlines)
                return (parseEnvironment(env), false)

            case "end":
                _ = parseRawBraceText()
                return (nil, false)

            // Display/style switches
            case "displaystyle":
                displayMode = true
                return ("", false)
            case "textstyle":
                displayMode = false
                return ("", false)
            case "scriptstyle", "scriptscriptstyle", "limits", "nolimits", "notag", "nonumber":
                return ("", false)

            // Text & font styles
            case "text", "textrm", "mbox", "hbox":
                let raw = parseRawBraceText()
                return (formatMText(raw), false)

            case "textbf":
                let raw = parseRawBraceText()
                return ("<mtext mathvariant=\"bold\">\(escapeMText(raw))</mtext>", false)

            case "textit":
                let raw = parseRawBraceText()
                return ("<mtext mathvariant=\"italic\">\(escapeMText(raw))</mtext>", false)

            case "texttt":
                let raw = parseRawBraceText()
                return ("<mtext mathvariant=\"monospace\">\(escapeMText(raw))</mtext>", false)

            case "mathrm", "rm":
                let arg = parseArgument()
                return ("<mstyle mathvariant=\"normal\">\(applyMathVariant("normal", to: arg))</mstyle>", false)

            case "mathbf", "bf", "boldsymbol", "bm":
                let arg = parseArgument()
                return ("<mstyle mathvariant=\"bold\">\(applyMathVariant("bold", to: arg))</mstyle>", false)

            case "mathit", "it":
                let arg = parseArgument()
                return ("<mstyle mathvariant=\"italic\">\(applyMathVariant("italic", to: arg))</mstyle>", false)

            case "mathsf":
                let arg = parseArgument()
                return ("<mstyle mathvariant=\"sans-serif\">\(applyMathVariant("sans-serif", to: arg))</mstyle>", false)

            case "mathtt":
                let arg = parseArgument()
                return ("<mstyle mathvariant=\"monospace\">\(applyMathVariant("monospace", to: arg))</mstyle>", false)

            case "mathbb":
                let raw = parseRawBraceText()
                let mapped = mapBlackboardBold(raw)
                return ("<mi mathvariant=\"normal\">\(escapeXML(mapped))</mi>", false)

            case "mathcal":
                let raw = parseRawBraceText()
                let mapped = mapCalligraphic(raw)
                return ("<mi mathvariant=\"normal\">\(escapeXML(mapped))</mi>", false)

            case "mathfrak":
                let raw = parseRawBraceText()
                let mapped = mapFraktur(raw)
                return ("<mi mathvariant=\"normal\">\(escapeXML(mapped))</mi>", false)

            case "operatorname", "operatorname*":
                let raw = parseRawBraceText()
                let supportsLimits = cmd.hasSuffix("*")
                return ("<mo lspace=\"0.16em\" rspace=\"0.16em\">\(escapeXML(raw))</mo>", supportsLimits)

            case "color", "textcolor":
                let colorRaw = parseRawBraceText().trimmingCharacters(in: .whitespacesAndNewlines)
                let body = parseArgument()
                let safeColor = sanitizeCSSColor(colorRaw)
                if let safeColor {
                    return ("<mstyle mathcolor=\"\(safeColor)\">\(body)</mstyle>", false)
                }
                return (body, false)

            case "boxed":
                let body = parseArgument()
                return ("<mrow style=\"border:1px solid currentColor;padding:0.15em 0.3em;border-radius:3px;\">\(body)</mrow>", false)

            case "cancel", "bcancel", "xcancel":
                let body = parseArgument()
                return ("<mrow style=\"text-decoration:line-through;\">\(body)</mrow>", false)

            // Accents & over/under decorations
            case "hat", "widehat":
                let arg = parseArgument()
                return ("<mover accent=\"true\">\(arg)<mo stretchy=\"true\">&#x005E;</mo></mover>", false)
            case "bar", "overline":
                let arg = parseArgument()
                return ("<mover accent=\"true\">\(arg)<mo stretchy=\"true\">&#x00AF;</mo></mover>", false)
            case "underline":
                let arg = parseArgument()
                return ("<munder accentunder=\"true\">\(arg)<mo stretchy=\"true\">&#x005F;</mo></munder>", false)
            case "vec", "overrightarrow":
                let arg = parseArgument()
                return ("<mover accent=\"true\">\(arg)<mo stretchy=\"true\">&#x2192;</mo></mover>", false)
            case "overleftarrow":
                let arg = parseArgument()
                return ("<mover accent=\"true\">\(arg)<mo stretchy=\"true\">&#x2190;</mo></mover>", false)
            case "tilde", "widetilde":
                let arg = parseArgument()
                return ("<mover accent=\"true\">\(arg)<mo stretchy=\"true\">&#x02DC;</mo></mover>", false)
            case "dot":
                let arg = parseArgument()
                return ("<mover accent=\"true\">\(arg)<mo>&#x02D9;</mo></mover>", false)
            case "ddot":
                let arg = parseArgument()
                return ("<mover accent=\"true\">\(arg)<mo>&#x00A8;</mo></mover>", false)
            case "dddot":
                let arg = parseArgument()
                return ("<mover accent=\"true\">\(arg)<mo>&#x20DB;</mo></mover>", false)
            case "check":
                let arg = parseArgument()
                return ("<mover accent=\"true\">\(arg)<mo>&#x02C7;</mo></mover>", false)
            case "breve":
                let arg = parseArgument()
                return ("<mover accent=\"true\">\(arg)<mo>&#x02D8;</mo></mover>", false)
            case "acute":
                let arg = parseArgument()
                return ("<mover accent=\"true\">\(arg)<mo>&#x00B4;</mo></mover>", false)
            case "grave":
                let arg = parseArgument()
                return ("<mover accent=\"true\">\(arg)<mo>&#x0060;</mo></mover>", false)
            case "overbrace":
                let arg = parseArgument()
                return ("<mover>\(arg)<mo stretchy=\"true\">&#x23DE;</mo></mover>", true)
            case "underbrace":
                let arg = parseArgument()
                return ("<munder>\(arg)<mo stretchy=\"true\">&#x23DF;</mo></munder>", true)
            case "overset", "stackrel":
                let top = parseArgument()
                let base = parseArgument()
                return ("<mover>\(base)\(top)</mover>", false)
            case "underset":
                let bot = parseArgument()
                let base = parseArgument()
                return ("<munder>\(base)\(bot)</munder>", false)
            case "xrightarrow":
                let sub = parseOptionalBracketArgument()
                let sup = parseArgument()
                if let sub {
                    return ("<munderover><mo stretchy=\"true\">&#x2192;</mo>\(sub)\(sup)</munderover>", false)
                }
                return ("<mover><mo stretchy=\"true\">&#x2192;</mo>\(sup)</mover>", false)
            case "xleftarrow":
                let sub = parseOptionalBracketArgument()
                let sup = parseArgument()
                if let sub {
                    return ("<munderover><mo stretchy=\"true\">&#x2190;</mo>\(sub)\(sup)</munderover>", false)
                }
                return ("<mover><mo stretchy=\"true\">&#x2190;</mo>\(sup)</mover>", false)

            case "pmod":
                let arg = parseArgument()
                return ("<mrow><mspace width=\"0.5em\"/><mo>(</mo><mi mathvariant=\"normal\">mod</mi><mspace width=\"0.28em\"/>\(arg)<mo>)</mo></mrow>", false)

            case "phantom", "hphantom", "vphantom":
                let arg = parseArgument()
                return ("<mphantom>\(arg)</mphantom>", false)

            case "not":
                if case .command(let nextCmd) = peek() {
                    if nextCmd == "in" { _ = nextToken(); return ("<mo>&#x2209;</mo>", false) }
                    if nextCmd == "equiv" { _ = nextToken(); return ("<mo>&#x2262;</mo>", false) }
                    if nextCmd == "subset" { _ = nextToken(); return ("<mo>&#x2284;</mo>", false) }
                    if nextCmd == "subseteq" { _ = nextToken(); return ("<mo>&#x2288;</mo>", false) }
                } else if peek() == .symbol("=") {
                    _ = nextToken()
                    return ("<mo>&#x2260;</mo>", false)
                }
                return ("<mo>&#x00AC;</mo>", false)

            // Spacing
            case ",": return ("<mspace width=\"0.167em\"/>", false)
            case ":": return ("<mspace width=\"0.222em\"/>", false)
            case ";": return ("<mspace width=\"0.278em\"/>", false)
            case "!": return ("<mspace width=\"-0.167em\"/>", false)
            case " ": return ("<mspace width=\"0.25em\"/>", false)
            case "enspace": return ("<mspace width=\"0.5em\"/>", false)
            case "quad": return ("<mspace width=\"1em\"/>", false)
            case "qquad": return ("<mspace width=\"2em\"/>", false)
            case "hspace", "hspace*":
                _ = parseRawBraceText()
                return ("<mspace width=\"0.6em\"/>", false)

            // Escaped literal characters
            case "{": return ("<mo>{</mo>", false)
            case "}": return ("<mo>}</mo>", false)
            case "|": return ("<mo>&#x2225;</mo>", false)
            case "%", "$", "&", "_", "#":
                return ("<mo>\(escapeXML(cmd))</mo>", false)
            case "\\", "cr":
                return ("<mspace linebreak=\"newline\"/>", false)

            default:
                // Check Big Operators
                if let bigOp = bigOperatorTable[cmd] {
                    let supportsUnderOver = !integralOps.contains(cmd)
                    return ("<mo largeop=\"true\" movablelimits=\"\(supportsUnderOver ? "true" : "false")\">\(bigOp)</mo>", supportsUnderOver)
                }
                // Check Limit-like named functions
                if limitFunctionTable.contains(cmd) {
                    return ("<mi mathvariant=\"normal\">\(cmd)</mi>", true)
                }
                // Check standard named functions (sin, cos, log, etc.)
                if namedFunctionTable.contains(cmd) {
                    return ("<mi mathvariant=\"normal\">\(cmd)</mi>", false)
                }
                // Check Greek letters
                if let greek = greekTable[cmd] {
                    let isUpper = cmd.first?.isUppercase == true
                    if isUpper {
                        return ("<mi mathvariant=\"normal\">\(greek)</mi>", false)
                    }
                    return ("<mi>\(greek)</mi>", false)
                }
                // Check Symbols / Operators
                if let sym = symbolTable[cmd] {
                    return ("<mo>\(sym)</mo>", false)
                }
                // Check Special Identifiers
                if let ident = specialIdentifierTable[cmd] {
                    return ("<mi>\(ident)</mi>", false)
                }
                // Unknown command: render gracefully as upright text
                return ("<mtext>\\\(escapeXML(cmd))</mtext>", false)
            }
        }

        private mutating func parseDelimiter() -> String {
            skipWhitespace()
            guard let tok = nextToken() else { return "" }
            switch tok {
            case .symbol("."): return ""
            case .symbol(let s): return escapeXML(s)
            case .openBracket: return "["
            case .closeBracket: return "]"
            case .command("{"): return "{"
            case .command("}"): return "}"
            case .command("|"), .command("Vert"), .command("lVert"), .command("rVert"): return "&#x2016;"
            case .command("vert"), .command("lvert"), .command("rvert"): return "|"
            case .command("langle"): return "&#x27E8;"
            case .command("rangle"): return "&#x27E9;"
            case .command("lfloor"): return "&#x230A;"
            case .command("rfloor"): return "&#x230B;"
            case .command("lceil"): return "&#x2308;"
            case .command("rceil"): return "&#x2309;"
            case .command("uparrow"): return "&#x2191;"
            case .command("downarrow"): return "&#x2193;"
            case .command("updownarrow"): return "&#x2195;"
            case .command("backslash"): return "\\"
            default: return ""
            }
        }

        private mutating func parseEnvironment(_ env: String) -> String {
            // Skip optional column alignment spec for `array` (e.g. \begin{array}{cc})
            if env == "array" {
                skipWhitespace()
                if peek() == .openBrace {
                    _ = parseRawBraceText()
                }
            }

            var rows: [[String]] = []
            var currentRow: [String] = []

            while !isAtEnd {
                skipWhitespace()
                if case .command("end") = peek() {
                    _ = nextToken()
                    _ = parseRawBraceText()
                    break
                }

                let cell = parseExpression(
                    until: ["end"],
                    stopOnAmpersand: true,
                    stopOnRowBreak: true
                )
                currentRow.append(cell)

                skipWhitespace()
                if peek() == .ampersand {
                    _ = nextToken()
                    continue
                }
                if peek() == .command("\\") || peek() == .command("cr") {
                    _ = nextToken()
                    // Optional vertical spacing like \\[4pt]
                    _ = parseOptionalBracketArgument()
                    rows.append(currentRow)
                    currentRow = []
                    continue
                }
                if case .command("end") = peek() {
                    _ = nextToken()
                    _ = parseRawBraceText()
                    break
                }
            }

            if !currentRow.isEmpty {
                // Avoid trailing empty row if someone ended with \\ right before \end
                let nonEmpty = currentRow.contains { $0 != "<mrow></mrow>" && !$0.isEmpty }
                if nonEmpty || rows.isEmpty {
                    rows.append(currentRow)
                }
            }

            let isAlign = ["aligned", "align", "align*", "split", "eqnarray", "eqnarray*", "flalign", "flalign*"].contains(env)
            let isCases = (env == "cases" || env == "dcases")

            var tableRows = ""
            for row in rows {
                var cellsHTML = ""
                for (colIdx, cell) in row.enumerated() {
                    if isAlign {
                        let align = (colIdx % 2 == 0) ? "right" : "left"
                        cellsHTML += "<mtd style=\"text-align:\(align);\">\(cell)</mtd>"
                    } else if isCases {
                        cellsHTML += "<mtd style=\"text-align:left;\">\(cell)</mtd>"
                    } else {
                        cellsHTML += "<mtd>\(cell)</mtd>"
                    }
                }
                tableRows += "<mtr>\(cellsHTML)</mtr>"
            }

            let table = "<mtable>\(tableRows)</mtable>"
            switch env {
            case "pmatrix":
                return "<mrow><mo stretchy=\"true\">(</mo>\(table)<mo stretchy=\"true\">)</mo></mrow>"
            case "bmatrix":
                return "<mrow><mo stretchy=\"true\">[</mo>\(table)<mo stretchy=\"true\">]</mo></mrow>"
            case "Bmatrix":
                return "<mrow><mo stretchy=\"true\">{</mo>\(table)<mo stretchy=\"true\">}</mo></mrow>"
            case "vmatrix":
                return "<mrow><mo stretchy=\"true\">|</mo>\(table)<mo stretchy=\"true\">|</mo></mrow>"
            case "Vmatrix":
                return "<mrow><mo stretchy=\"true\">&#x2016;</mo>\(table)<mo stretchy=\"true\">&#x2016;</mo></mrow>"
            case "smallmatrix":
                return "<mstyle scriptlevel=\"1\">\(table)</mstyle>"
            case "cases", "dcases":
                return "<mrow><mo stretchy=\"true\">{</mo>\(table)</mrow>"
            default:
                return table
            }
        }
    }

    // MARK: - Formatting & Character Maps

    private static func formatMText(_ raw: String) -> String {
        return "<mtext>\(escapeMText(raw))</mtext>"
    }

    private static func escapeMText(_ raw: String) -> String {
        var escaped = escapeXML(raw)
        if escaped.hasPrefix(" ") {
            escaped = "&#xA0;" + escaped.dropFirst()
        }
        if escaped.hasSuffix(" ") {
            escaped = escaped.dropLast() + "&#xA0;"
        }
        return escaped
    }

    private static func applyMathVariant(_ variant: String, to fragment: String) -> String {
        fragment.replacingOccurrences(of: "<mi>", with: "<mi mathvariant=\"\(variant)\">")
    }

    private static func sanitizeCSSColor(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 24 else { return nil }
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "#"))
        guard trimmed.unicodeScalars.allSatisfy({ allowed.contains($0) }) else { return nil }
        return trimmed
    }

    private static func mapBlackboardBold(_ raw: String) -> String {
        let map: [Character: String] = [
            "A": "𝔸", "B": "𝔹", "C": "ℂ", "D": "𝔻", "E": "𝔼", "F": "𝔽", "G": "𝔾",
            "H": "ℍ", "I": "𝕀", "J": "𝕁", "K": "𝕂", "L": "𝕃", "M": "𝕄", "N": "ℕ",
            "O": "𝕆", "P": "ℙ", "Q": "ℚ", "R": "ℝ", "S": "𝕊", "T": "𝕋", "U": "𝕌",
            "V": "𝕍", "W": "𝕎", "X": "𝕏", "Y": "𝕐", "Z": "ℤ",
            "0": "𝟘", "1": "𝟙", "2": "𝟚", "3": "𝟛", "4": "𝟜",
            "5": "𝟝", "6": "𝟞", "7": "𝟟", "8": "𝟠", "9": "𝟡"
        ]
        return raw.map { map[$0] ?? String($0) }.joined()
    }

    private static func mapCalligraphic(_ raw: String) -> String {
        let map: [Character: String] = [
            "A": "𝒜", "B": "ℬ", "C": "𝒞", "D": "𝒟", "E": "ℰ", "F": "ℱ", "G": "𝒢",
            "H": "ℋ", "I": "ℐ", "J": "𝒥", "K": "𝒦", "L": "ℒ", "M": "ℳ", "N": "𝒩",
            "O": "𝒪", "P": "𝒫", "Q": "𝒬", "R": "ℛ", "S": "𝒮", "T": "𝒯", "U": "𝒰",
            "V": "𝒱", "W": "𝒲", "X": "𝒳", "Y": "𝒴", "Z": "𝒵"
        ]
        return raw.map { map[$0] ?? String($0) }.joined()
    }

    private static func mapFraktur(_ raw: String) -> String {
        let map: [Character: String] = [
            "A": "𝔄", "B": "𝔅", "C": "ℭ", "D": "𝔇", "E": "𝔈", "F": "𝔉", "G": "𝔊",
            "H": "ℌ", "I": "ℑ", "J": "𝔍", "K": "𝔎", "L": "𝔏", "M": "𝔐", "N": "𝔑",
            "O": "𝔒", "P": "𝔓", "Q": "𝔔", "R": "ℜ", "S": "𝔖", "T": "𝔗", "U": "𝔘",
            "V": "𝔙", "W": "𝔚", "X": "𝔛", "Y": "𝔜", "Z": "ℨ",
            "a": "𝔞", "b": "𝔟", "c": "𝔠", "d": "𝔡", "e": "𝔢", "f": "𝔣", "g": "𝔤",
            "h": "𝔥", "i": "𝔦", "j": "𝔧", "k": "𝔨", "l": "𝔩", "m": "𝔪", "n": "𝔫",
            "o": "𝔬", "p": "𝔭", "q": "𝔮", "r": "𝔯", "s": "𝔰", "t": "𝔱", "u": "𝔲",
            "v": "𝔳", "w": "𝔴", "x": "𝔵", "y": "𝔶", "z": "𝔷"
        ]
        return raw.map { map[$0] ?? String($0) }.joined()
    }

    private static func escapeXML(_ text: String) -> String {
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

    // MARK: - Symbol Tables

    private static let integralOps: Set<String> = [
        "int", "iint", "iiint", "iiiint", "oint", "oiint", "idotsint"
    ]

    private static let bigOperatorTable: [String: String] = [
        "sum": "&#x2211;",
        "prod": "&#x220F;",
        "coprod": "&#x2210;",
        "int": "&#x222B;",
        "iint": "&#x222C;",
        "iiint": "&#x222D;",
        "iiiint": "&#x2A0C;",
        "oint": "&#x222E;",
        "oiint": "&#x222F;",
        "idotsint": "&#x222B;&#x22EF;&#x222B;",
        "bigcup": "&#x22C3;",
        "bigcap": "&#x22C2;",
        "bigsqcup": "&#x2A06;",
        "bigvee": "&#x22C1;",
        "bigwedge": "&#x22C0;",
        "bigoplus": "&#x2A01;",
        "bigotimes": "&#x2A02;",
        "bigodot": "&#x2A00;",
        "biguplus": "&#x2A04;"
    ]

    private static let limitFunctionTable: Set<String> = [
        "lim", "limsup", "liminf", "sup", "inf", "max", "min", "argmax", "argmin", "det", "Pr", "gcd"
    ]

    private static let namedFunctionTable: Set<String> = [
        "sin", "cos", "tan", "cot", "sec", "csc",
        "arcsin", "arccos", "arctan", "arccot",
        "sinh", "cosh", "tanh", "coth",
        "log", "ln", "lg", "exp", "dim", "hom", "ker", "arg", "deg", "mod", "bmod", "diag", "rank", "tr"
    ]

    private static let greekTable: [String: String] = [
        // Lowercase
        "alpha": "&#x03B1;", "beta": "&#x03B2;", "gamma": "&#x03B3;", "delta": "&#x03B4;",
        "epsilon": "&#x03F5;", "varepsilon": "&#x03B5;", "zeta": "&#x03B6;", "eta": "&#x03B7;",
        "theta": "&#x03B8;", "vartheta": "&#x03D1;", "iota": "&#x03B9;", "kappa": "&#x03BA;",
        "lambda": "&#x03BB;", "mu": "&#x03BC;", "nu": "&#x03BD;", "xi": "&#x03BE;",
        "omicron": "&#x03BF;", "pi": "&#x03C0;", "varpi": "&#x03D6;", "rho": "&#x03C1;",
        "varrho": "&#x03F1;", "sigma": "&#x03C3;", "varsigma": "&#x03C2;", "tau": "&#x03C4;",
        "upsilon": "&#x03C5;", "phi": "&#x03D5;", "varphi": "&#x03C6;", "chi": "&#x03C7;",
        "psi": "&#x03C8;", "omega": "&#x03C9;",
        // Uppercase
        "Gamma": "&#x0393;", "Delta": "&#x0394;", "Theta": "&#x0398;", "Lambda": "&#x039B;",
        "Xi": "&#x039E;", "Pi": "&#x03A0;", "Sigma": "&#x03A3;", "Upsilon": "&#x03A5;",
        "Phi": "&#x03A6;", "Psi": "&#x03A8;", "Omega": "&#x03A9;"
    ]

    private static let specialIdentifierTable: [String: String] = [
        "infty": "&#x221E;",
        "emptyset": "&#x2205;",
        "varnothing": "&#x2205;",
        "hbar": "&#x210F;",
        "ell": "&#x2113;",
        "Re": "&#x211C;",
        "Im": "&#x2111;",
        "wp": "&#x2118;",
        "aleph": "&#x2135;",
        "imath": "&#x0131;",
        "jmath": "&#x0237;"
    ]

    private static let symbolTable: [String: String] = [
        // Binary ops
        "pm": "&#x00B1;", "mp": "&#x2213;", "times": "&#x00D7;", "cdot": "&#x22C5;",
        "div": "&#x00F7;", "ast": "&#x2217;", "star": "&#x22C6;", "circ": "&#x2218;",
        "bullet": "&#x2022;", "oplus": "&#x2295;", "ominus": "&#x2296;", "otimes": "&#x2297;",
        "oslash": "&#x2298;", "odot": "&#x2299;", "wedge": "&#x2227;", "vee": "&#x2228;",
        "land": "&#x2227;", "lor": "&#x2228;", "cup": "&#x222A;", "cap": "&#x2229;",
        "setminus": "&#x2216;", "uplus": "&#x228E;", "sqcap": "&#x2293;", "sqcup": "&#x2294;",
        "dagger": "&#x2020;", "ddagger": "&#x2021;", "wr": "&#x2240;", "amalg": "&#x2A3F;",
        // Relations
        "leq": "&#x2264;", "le": "&#x2264;", "geq": "&#x2265;", "ge": "&#x2265;",
        "neq": "&#x2260;", "ne": "&#x2260;", "approx": "&#x2248;", "equiv": "&#x2261;",
        "cong": "&#x2245;", "sim": "&#x223C;", "simeq": "&#x2243;", "asymp": "&#x224D;",
        "propto": "&#x221D;", "ll": "&#x226A;", "gg": "&#x226B;", "prec": "&#x227A;",
        "succ": "&#x227B;", "preceq": "&#x2AAF;", "succeq": "&#x2AB0;", "doteq": "&#x2250;",
        "perp": "&#x22A5;", "parallel": "&#x2225;", "mid": "&#x2223;", "nmid": "&#x2224;",
        "in": "&#x2208;", "notin": "&#x2209;", "ni": "&#x220B;", "owns": "&#x220B;",
        "subset": "&#x2282;", "supset": "&#x2283;", "subseteq": "&#x2286;", "supseteq": "&#x2287;",
        "nsubseteq": "&#x2288;", "subsetneq": "&#x228A;", "supsetneq": "&#x228B;",
        "sqsubseteq": "&#x2291;", "sqsupseteq": "&#x2292;",
        "vdash": "&#x22A2;", "dashv": "&#x22A3;", "models": "&#x22A8;", "bowtie": "&#x22C8;",
        "colon": ":",
        // Logic & Calculus
        "partial": "&#x2202;", "nabla": "&#x2207;", "forall": "&#x2200;", "exists": "&#x2203;",
        "nexists": "&#x2204;", "neg": "&#x00AC;", "lnot": "&#x00AC;", "top": "&#x22A4;", "bot": "&#x22A5;",
        "therefore": "&#x2234;", "because": "&#x2235;", "angle": "&#x2220;", "measuredangle": "&#x2221;",
        "triangle": "&#x25B3;", "triangledown": "&#x25BD;", "square": "&#x25A1;", "blacksquare": "&#x25A0;",
        "diamond": "&#x22C4;", "prime": "&#x2032;", "degree": "&#x00B0;", "checkmark": "&#x2713;",
        // Arrows
        "to": "&#x2192;", "rightarrow": "&#x2192;", "leftarrow": "&#x2190;", "gets": "&#x2190;",
        "leftrightarrow": "&#x2194;", "Rightarrow": "&#x21D2;", "Leftarrow": "&#x21D0;",
        "Leftrightarrow": "&#x21D4;", "iff": "&#x27FA;", "implies": "&#x27F9;", "impliedby": "&#x27F8;",
        "mapsto": "&#x21A6;", "longmapsto": "&#x27FC;",
        "longrightarrow": "&#x27F6;", "longleftarrow": "&#x27F5;", "longleftrightarrow": "&#x27F7;",
        "Longrightarrow": "&#x27F9;", "Longleftarrow": "&#x27F8;", "Longleftrightarrow": "&#x27FA;",
        "uparrow": "&#x2191;", "downarrow": "&#x2193;", "updownarrow": "&#x2195;",
        "Uparrow": "&#x21D1;", "Downarrow": "&#x21D3;", "Updownarrow": "&#x21D5;",
        "nearrow": "&#x2197;", "searrow": "&#x2198;", "swarrow": "&#x2199;", "nwarrow": "&#x2196;",
        "hookrightarrow": "&#x21AA;", "hookleftarrow": "&#x21A9;", "rightleftharpoons": "&#x21CC;",
        // Dots & Delimiters
        "ldots": "&#x2026;", "dots": "&#x2026;", "cdots": "&#x22EF;", "vdots": "&#x22EE;", "ddots": "&#x22F1;",
        "langle": "&#x27E8;", "rangle": "&#x27E9;", "lfloor": "&#x230A;", "rfloor": "&#x230B;",
        "lceil": "&#x2308;", "rceil": "&#x2309;", "vert": "|", "Vert": "&#x2016;",
        "lvert": "|", "rvert": "|", "lVert": "&#x2016;", "rVert": "&#x2016;", "backslash": "\\"
    ]
}
