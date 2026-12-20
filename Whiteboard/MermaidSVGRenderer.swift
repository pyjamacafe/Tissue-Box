import Foundation

/// Pure-Swift Mermaid → theme-adaptive inline SVG renderer (zero third-party libraries).
/// Supports: `flowchart`/`graph` (TD/TB/BT/LR/RL + subgraphs + all node shapes + edge styles),
/// `sequenceDiagram`, `stateDiagram`/`stateDiagram-v2`, `classDiagram`, `erDiagram`,
/// `pie`, `gantt`, `mindmap`, `gitGraph`, and a clean styled fallback card for unsupported syntax.
nonisolated enum MermaidSVGRenderer {

    /// Scopes all `<marker id="mm-...">` and `url(#mm-...)` references with a deterministic
    /// 8-hex FNV-1a digest of the diagram source so multiple diagrams on one page never collide.
    private static func scopeMarkerIDs(in svg: String, source: String) -> String {
        var h: UInt32 = 2_166_136_261
        for byte in source.utf8 {
            h ^= UInt32(byte)
            h &*= 16_777_619
        }
        let prefix = String(format: "mm-%08x-", h)
        return svg
            .replacingOccurrences(of: "id=\"mm-", with: "id=\"\(prefix)")
            .replacingOccurrences(of: "url(#mm-", with: "url(#\(prefix)")
    }

    static func render(_ source: String) -> String {
        let cleaned = stripCommentsAndDirectives(source)
        guard !cleaned.isEmpty else {
            return renderFallback(source, reason: "Empty Mermaid diagram")
        }

        let lines = cleaned.split(separator: "\n", omittingEmptySubsequences: false).map { String($0) }
        guard let firstIdx = lines.firstIndex(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty }) else {
            return renderFallback(source, reason: "Empty Mermaid diagram")
        }
        let header = lines[firstIdx].trimmingCharacters(in: .whitespaces)
        let lowerHeader = header.lowercased()
        let bodyLines = Array(lines[(firstIdx + 1)...])

        let svg: String?
        if lowerHeader.hasPrefix("flowchart") || lowerHeader.hasPrefix("graph") {
            svg = renderFlowchart(header: header, bodyLines: bodyLines)
        } else if lowerHeader.hasPrefix("sequencediagram") {
            svg = renderSequenceDiagram(bodyLines: bodyLines)
        } else if lowerHeader.hasPrefix("statediagram") {
            svg = renderStateDiagram(bodyLines: bodyLines)
        } else if lowerHeader.hasPrefix("classdiagram") {
            svg = renderClassDiagram(bodyLines: bodyLines)
        } else if lowerHeader.hasPrefix("erdiagram") {
            svg = renderERDiagram(bodyLines: bodyLines)
        } else if lowerHeader.hasPrefix("pie") {
            svg = renderPieChart(header: header, bodyLines: bodyLines)
        } else if lowerHeader.hasPrefix("gantt") {
            svg = renderGantt(bodyLines: bodyLines)
        } else if lowerHeader.hasPrefix("mindmap") {
            svg = renderMindmap(bodyLines: bodyLines)
        } else if lowerHeader.hasPrefix("gitgraph") {
            svg = renderGitGraph(bodyLines: bodyLines)
        } else {
            svg = nil
        }

        if let svg {
            let scoped = scopeMarkerIDs(in: svg, source: source)
            return "<div class=\"md-mermaid-container\">\(scoped)</div>"
        }
        return renderFallback(source, reason: "Unsupported Mermaid diagram type")
    }

    // MARK: - Preprocessing

    private static func stripCommentsAndDirectives(_ source: String) -> String {
        var result: [String] = []
        for rawLine in source.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = String(rawLine)
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("%%") { continue }
            result.append(line)
        }
        return result.joined(separator: "\n")
    }

    private static let palette: [String] = [
        "#3b82f6", "#10b981", "#f59e0b", "#8b5cf6", "#ef4444",
        "#06b6d4", "#ec4899", "#84cc16", "#f97316", "#6366f1"
    ]

    private static func svgHeader(width: Double, height: Double, defs: String = "") -> String {
        let w = Int(ceil(max(width, 200)))
        let h = Int(ceil(max(height, 80)))
        return """
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 \(w) \(h)" width="\(w)" height="\(h)" class="mermaid-svg" role="img">
        <defs>
          <marker id="mm-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--md-muted, #64748b)"/>
          </marker>
          <marker id="mm-arrow-open" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
            <path d="M 1 1 L 9 5 L 1 9" fill="none" stroke="var(--md-muted, #64748b)" stroke-width="1.6"/>
          </marker>
          <marker id="mm-arrow-hollow" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="9" markerHeight="9" orient="auto-start-reverse">
            <path d="M 1 1 L 11 6 L 1 11 z" fill="var(--md-bg, #ffffff)" stroke="var(--md-muted, #64748b)" stroke-width="1.4"/>
          </marker>
          <marker id="mm-diamond" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="9" markerHeight="9" orient="auto-start-reverse">
            <path d="M 1 6 L 6 2 L 11 6 L 6 10 z" fill="var(--md-muted, #64748b)"/>
          </marker>
          <marker id="mm-diamond-hollow" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="9" markerHeight="9" orient="auto-start-reverse">
            <path d="M 1 6 L 6 2 L 11 6 L 6 10 z" fill="var(--md-bg, #ffffff)" stroke="var(--md-muted, #64748b)" stroke-width="1.3"/>
          </marker>
          <marker id="mm-circle" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6">
            <circle cx="5" cy="5" r="3.5" fill="var(--md-bg, #ffffff)" stroke="var(--md-muted, #64748b)" stroke-width="1.4"/>
          </marker>
          <marker id="mm-cross" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7">
            <path d="M 2 2 L 8 8 M 8 2 L 2 8" stroke="var(--md-muted, #64748b)" stroke-width="1.6"/>
          </marker>
          \(defs)
        </defs>
        """
    }

    private static func esc(_ s: String) -> String {
        var out = ""
        out.reserveCapacity(s.count)
        for ch in s {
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

    private static func cleanLabel(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.count >= 2 && ((s.hasPrefix("\"") && s.hasSuffix("\"")) || (s.hasPrefix("'") && s.hasSuffix("'"))) {
            s = String(s.dropFirst().dropLast())
        }
        s = s.replacingOccurrences(of: "<br/>", with: "\n")
            .replacingOccurrences(of: "<br>", with: "\n")
            .replacingOccurrences(of: "<br />", with: "\n")
            .replacingOccurrences(of: "\\n", with: "\n")
        return s
    }

    private static func measureTextWidth(_ text: String, fontSize: Double = 13) -> Double {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        let maxChars = lines.map(\.count).max() ?? 1
        return Double(maxChars) * (fontSize * 0.58)
    }

    private static func renderMultilineText(_ text: String, x: Double, y: Double, fontSize: Double = 13, fill: String = "var(--md-text, #1f2937)", weight: String = "500", anchor: String = "middle") -> String {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        let lineH = fontSize * 1.32
        let startY = y - (Double(lines.count - 1) * lineH) / 2.0
        var out = "<text x=\"\(fmt(x))\" y=\"\(fmt(startY))\" text-anchor=\"\(anchor)\" dominant-baseline=\"central\" font-family=\"-apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif\" font-size=\"\(fmt(fontSize))\" font-weight=\"\(weight)\" fill=\"\(fill)\">"
        if lines.count == 1 {
            out += esc(lines[0])
        } else {
            for (idx, line) in lines.enumerated() {
                let ly = startY + Double(idx) * lineH
                out += "<tspan x=\"\(fmt(x))\" y=\"\(fmt(ly))\" dominant-baseline=\"central\">\(esc(line))</tspan>"
            }
        }
        out += "</text>"
        return out
    }

    private static func fmt(_ v: Double) -> String {
        String(format: "%.1f", v)
    }

    // MARK: - 1. Flowchart / Graph

    private enum FlowDirection { case td, bt, lr, rl }
    private enum NodeShape {
        case rect, rounded, stadium, circle, doubleCircle, diamond, hexagon, cylinder, subroutine, parallelogram, asymmetric, stateStart, stateEnd
    }
    private enum EdgeStyle { case solid, dashed, thick }

    private struct GraphNode {
        var id: String
        var label: String
        var shape: NodeShape = .rect
        var fill: String? = nil
        var stroke: String? = nil
        var width: Double = 100
        var height: Double = 42
        var x: Double = 0
        var y: Double = 0
    }

    private struct GraphEdge {
        var from: String
        var to: String
        var label: String?
        var style: EdgeStyle = .solid
        var hasArrowEnd: Bool = true
        var hasArrowStart: Bool = false
        var endMarker: String = "url(#mm-arrow)"
        var startMarker: String? = nil
    }

    private struct SubgraphBox {
        var id: String
        var title: String
        var nodeIds: [String]
    }

    private static func renderFlowchart(header: String, bodyLines: [String]) -> String? {
        let parts = header.split(whereSeparator: \.isWhitespace).map { String($0).uppercased() }
        let direction: FlowDirection
        if parts.count >= 2 {
            switch parts[1] {
            case "LR": direction = .lr
            case "RL": direction = .rl
            case "BT": direction = .bt
            default: direction = .td
            }
        } else {
            direction = .td
        }

        var nodes: [String: GraphNode] = [:]
        var nodeOrder: [String] = []
        var edges: [GraphEdge] = []
        var subgraphs: [SubgraphBox] = []
        var subgraphStack: [Int] = []
        var classStyles: [String: (fill: String?, stroke: String?)] = [:]

        func ensureNode(_ id: String, label: String? = nil, shape: NodeShape? = nil) {
            let cleanId = id.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !cleanId.isEmpty else { return }
            if var existing = nodes[cleanId] {
                if let label, !label.isEmpty { existing.label = label }
                if let shape { existing.shape = shape }
                nodes[cleanId] = existing
            } else {
                nodes[cleanId] = GraphNode(id: cleanId, label: label ?? cleanId, shape: shape ?? .rect)
                nodeOrder.append(cleanId)
            }
            for sgIdx in subgraphStack {
                if !subgraphs[sgIdx].nodeIds.contains(cleanId) {
                    subgraphs[sgIdx].nodeIds.append(cleanId)
                }
            }
        }

        // Split lines also by `;` (outside quotes)
        var statements: [String] = []
        for line in bodyLines {
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { continue }
            statements.append(contentsOf: splitOutsideQuotes(trimmed, by: ";"))
        }

        for stmt in statements {
            let line = stmt.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }
            let lower = line.lowercased()

            if lower.hasPrefix("subgraph") {
                let rest = String(line.dropFirst(8)).trimmingCharacters(in: .whitespaces)
                let (sgId, sgTitle) = parseSubgraphHeader(rest, fallbackIndex: subgraphs.count + 1)
                subgraphs.append(SubgraphBox(id: sgId, title: sgTitle, nodeIds: []))
                subgraphStack.append(subgraphs.count - 1)
                continue
            }
            if lower == "end" {
                if !subgraphStack.isEmpty { subgraphStack.removeLast() }
                continue
            }
            if lower.hasPrefix("direction ") || lower.hasPrefix("linkstyle ") || lower.hasPrefix("click ") {
                continue
            }
            if lower.hasPrefix("classdef ") {
                let rest = String(line.dropFirst(9)).trimmingCharacters(in: .whitespaces)
                if let sp = rest.firstIndex(where: \.isWhitespace) {
                    let name = String(rest[..<sp])
                    let styleStr = String(rest[sp...])
                    classStyles[name] = parseStyleProps(styleStr)
                }
                continue
            }
            if lower.hasPrefix("class ") {
                let rest = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
                let toks = rest.split(whereSeparator: \.isWhitespace).map(String.init)
                if toks.count >= 2, let st = classStyles[toks[1]] {
                    for target in toks[0].split(separator: ",").map(String.init) {
                        if var n = nodes[target] {
                            n.fill = st.fill ?? n.fill
                            n.stroke = st.stroke ?? n.stroke
                            nodes[target] = n
                        }
                    }
                }
                continue
            }
            if lower.hasPrefix("style ") {
                let rest = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
                if let sp = rest.firstIndex(where: \.isWhitespace) {
                    let target = String(rest[..<sp])
                    let st = parseStyleProps(String(rest[sp...]))
                    if var n = nodes[target] {
                        n.fill = st.fill ?? n.fill
                        n.stroke = st.stroke ?? n.stroke
                        nodes[target] = n
                    }
                }
                continue
            }

            // Parse chained edges: A --> B -->|yes| C
            let chain = parseFlowChain(line)
            if chain.edges.isEmpty {
                for rawNode in chain.nodeGroups.first ?? [] {
                    let parsed = parseNodeSpec(rawNode)
                    ensureNode(parsed.id, label: parsed.label, shape: parsed.shape)
                }
            } else {
                for group in chain.nodeGroups {
                    for rawNode in group {
                        let parsed = parseNodeSpec(rawNode)
                        ensureNode(parsed.id, label: parsed.label, shape: parsed.shape)
                    }
                }
                for idx in 0..<chain.edges.count {
                    let srcGroup = chain.nodeGroups[idx].map { parseNodeSpec($0).id }
                    let dstGroup = chain.nodeGroups[idx + 1].map { parseNodeSpec($0).id }
                    let spec = chain.edges[idx]
                    for s in srcGroup {
                        for d in dstGroup {
                            edges.append(GraphEdge(
                                from: s,
                                to: d,
                                label: spec.label,
                                style: spec.style,
                                hasArrowEnd: spec.hasArrowEnd,
                                hasArrowStart: spec.hasArrowStart,
                                endMarker: spec.endMarker,
                                startMarker: spec.hasArrowStart ? "url(#mm-arrow)" : nil
                            ))
                        }
                    }
                }
            }
        }

        guard !nodeOrder.isEmpty else { return nil }
        return layoutAndRenderGraph(
            nodes: &nodes,
            nodeOrder: nodeOrder,
            edges: edges,
            subgraphs: subgraphs,
            direction: direction
        )
    }

    private struct EdgeSpec {
        var style: EdgeStyle
        var label: String?
        var hasArrowEnd: Bool
        var hasArrowStart: Bool
        var endMarker: String
    }

    private struct FlowChain {
        var nodeGroups: [[String]]
        var edges: [EdgeSpec]
    }

    private static func parseFlowChain(_ line: String) -> FlowChain {
        let chars = Array(line)
        let n = chars.count
        var i = 0
        var segments: [String] = []
        var edges: [EdgeSpec] = []
        var current = ""
        var bracketDepth = 0
        var inQuote = false

        func matchEdge(at pos: Int) -> (EdgeSpec, Int)? {
            // Check patterns in descending specificity
            let rem = String(chars[pos..<min(n, pos + 64)])
            // Labeled inline styles: -- text --> , -. text .-> , == text ==>
            if rem.hasPrefix("-- ") && !rem.hasPrefix("---"),
               let endRange = rem.range(of: " -->") {
                let lbl = String(rem[rem.index(rem.startIndex, offsetBy: 3)..<endRange.lowerBound]).trimmingCharacters(in: .whitespaces)
                let consumed = rem.distance(from: rem.startIndex, to: endRange.upperBound)
                return (EdgeSpec(style: .solid, label: cleanLabel(lbl), hasArrowEnd: true, hasArrowStart: false, endMarker: "url(#mm-arrow)"), consumed)
            }
            if rem.hasPrefix("-. "),
               let endRange = rem.range(of: " .->") {
                let lbl = String(rem[rem.index(rem.startIndex, offsetBy: 3)..<endRange.lowerBound]).trimmingCharacters(in: .whitespaces)
                let consumed = rem.distance(from: rem.startIndex, to: endRange.upperBound)
                return (EdgeSpec(style: .dashed, label: cleanLabel(lbl), hasArrowEnd: true, hasArrowStart: false, endMarker: "url(#mm-arrow)"), consumed)
            }
            if rem.hasPrefix("== "),
               let endRange = rem.range(of: " ==>") {
                let lbl = String(rem[rem.index(rem.startIndex, offsetBy: 3)..<endRange.lowerBound]).trimmingCharacters(in: .whitespaces)
                let consumed = rem.distance(from: rem.startIndex, to: endRange.upperBound)
                return (EdgeSpec(style: .thick, label: cleanLabel(lbl), hasArrowEnd: true, hasArrowStart: false, endMarker: "url(#mm-arrow)"), consumed)
            }

            let operators: [(String, EdgeStyle, Bool, Bool, String)] = [
                ("<-->", .solid, true, true, "url(#mm-arrow)"),
                ("-.->", .dashed, true, false, "url(#mm-arrow)"),
                ("-..->", .dashed, true, false, "url(#mm-arrow)"),
                ("-.-", .dashed, false, false, ""),
                ("===>", .thick, true, false, "url(#mm-arrow)"),
                ("==>", .thick, true, false, "url(#mm-arrow)"),
                ("===", .thick, false, false, ""),
                ("--->", .solid, true, false, "url(#mm-arrow)"),
                ("-->", .solid, true, false, "url(#mm-arrow)"),
                ("--o", .solid, true, false, "url(#mm-circle)"),
                ("--x", .solid, true, false, "url(#mm-cross)"),
                ("---", .solid, false, false, "")
            ]

            for (op, style, arrowEnd, arrowStart, marker) in operators {
                if rem.hasPrefix(op) {
                    var consumed = op.count
                    var label: String? = nil
                    // Check for trailing |label|
                    var k = pos + consumed
                    while k < n && chars[k] == " " { k += 1 }
                    if k < n && chars[k] == "|" {
                        var m = k + 1
                        while m < n && chars[m] != "|" { m += 1 }
                        if m < n {
                            label = cleanLabel(String(chars[(k + 1)..<m]))
                            consumed = (m + 1) - pos
                        }
                    }
                    return (EdgeSpec(style: style, label: label, hasArrowEnd: arrowEnd, hasArrowStart: arrowStart, endMarker: marker), consumed)
                }
            }
            return nil
        }

        while i < n {
            let ch = chars[i]
            if ch == "\"" {
                inQuote.toggle()
                current.append(ch)
                i += 1
                continue
            }
            if !inQuote {
                if ch == "[" || ch == "(" || ch == "{" {
                    bracketDepth += 1
                } else if ch == "]" || ch == ")" || ch == "}" {
                    bracketDepth = max(0, bracketDepth - 1)
                } else if bracketDepth == 0, let (spec, len) = matchEdge(at: i) {
                    segments.append(current.trimmingCharacters(in: .whitespaces))
                    current = ""
                    edges.append(spec)
                    i += len
                    continue
                }
            }
            current.append(ch)
            i += 1
        }
        if !current.trimmingCharacters(in: .whitespaces).isEmpty {
            segments.append(current.trimmingCharacters(in: .whitespaces))
        }

        let groups = segments.map { seg in
            splitOutsideQuotes(seg, by: "&").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        }
        return FlowChain(nodeGroups: groups, edges: edges)
    }

    private static func parseNodeSpec(_ raw: String) -> (id: String, label: String?, shape: NodeShape?) {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        // Strip optional :::className
        if let colons = s.range(of: ":::") {
            s = String(s[..<colons.lowerBound]).trimmingCharacters(in: .whitespaces)
        }
        guard !s.isEmpty else { return ("", nil, nil) }

        let patterns: [(String, String, NodeShape)] = [
            ("(((", ")))", .doubleCircle),
            ("((", "))", .circle),
            ("([", "])", .stadium),
            ("[(", ")]", .cylinder),
            ("[[", "]]", .subroutine),
            ("{{", "}}", .hexagon),
            ("[/", "/]", .parallelogram),
            ("[\\", "\\]", .parallelogram),
            ("[", "]", .rect),
            ("(", ")", .rounded),
            ("{", "}", .diamond),
            (">", "]", .asymmetric)
        ]

        // Find earliest delimiter start after the identifier
        var idEnd = s.startIndex
        while idEnd < s.endIndex {
            let ch = s[idEnd]
            if ch.isLetter || ch.isNumber || ch == "_" || ch == "-" || ch == "." {
                idEnd = s.index(after: idEnd)
            } else {
                break
            }
        }
        let id = String(s[..<idEnd])
        let rest = String(s[idEnd...]).trimmingCharacters(in: .whitespaces)
        guard !rest.isEmpty else { return (id.isEmpty ? s : id, nil, nil) }

        for (open, close, shape) in patterns {
            if rest.hasPrefix(open) && rest.hasSuffix(close) && rest.count >= open.count + close.count {
                let inner = String(rest.dropFirst(open.count).dropLast(close.count))
                return (id.isEmpty ? s : id, cleanLabel(inner), shape)
            }
        }
        return (id.isEmpty ? s : id, nil, nil)
    }

    private static func parseSubgraphHeader(_ rest: String, fallbackIndex: Int) -> (String, String) {
        if rest.isEmpty { return ("sg_\(fallbackIndex)", "Subgraph \(fallbackIndex)") }
        if let open = rest.firstIndex(of: "["), let close = rest.lastIndex(of: "]"), open < close {
            let id = String(rest[..<open]).trimmingCharacters(in: .whitespaces)
            let title = cleanLabel(String(rest[rest.index(after: open)..<close]))
            return (id.isEmpty ? "sg_\(fallbackIndex)" : id, title)
        }
        let clean = cleanLabel(rest)
        return (clean, clean)
    }

    private static func parseStyleProps(_ raw: String) -> (fill: String?, stroke: String?) {
        var fill: String? = nil
        var stroke: String? = nil
        for item in raw.split(separator: ",") {
            let kv = item.split(separator: ":", maxSplits: 1)
            guard kv.count == 2 else { continue }
            let k = kv[0].trimmingCharacters(in: .whitespaces).lowercased()
            let v = kv[1].trimmingCharacters(in: .whitespaces)
            if k == "fill", isSafeColor(v) { fill = v }
            if k == "stroke", isSafeColor(v) { stroke = v }
        }
        return (fill, stroke)
    }

    private static func isSafeColor(_ raw: String) -> Bool {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "#(),.% -"))
        return !raw.isEmpty && raw.count <= 32 && raw.unicodeScalars.allSatisfy { allowed.contains($0) }
    }

    private static func splitOutsideQuotes(_ s: String, by sep: Character) -> [String] {
        var result: [String] = []
        var cur = ""
        var inQuote = false
        for ch in s {
            if ch == "\"" { inQuote.toggle() }
            if ch == sep && !inQuote {
                result.append(cur)
                cur = ""
            } else {
                cur.append(ch)
            }
        }
        result.append(cur)
        return result
    }

    // MARK: - Layered Graph Layout & SVG Emitter

    private static func layoutAndRenderGraph(
        nodes: inout [String: GraphNode],
        nodeOrder: [String],
        edges: [GraphEdge],
        subgraphs: [SubgraphBox],
        direction: FlowDirection
    ) -> String {
        // 1. Size every node based on its label and shape
        for id in nodeOrder {
            guard var node = nodes[id] else { continue }
            let lines = node.label.split(separator: "\n", omittingEmptySubsequences: false)
            let textW = measureTextWidth(node.label, fontSize: 13)
            let textH = Double(max(1, lines.count)) * 18.0
            switch node.shape {
            case .stateStart, .stateEnd:
                node.width = 24
                node.height = 24
            case .circle, .doubleCircle:
                let d = max(48, max(textW + 24, textH + 20))
                node.width = d
                node.height = d
            case .diamond:
                node.width = max(84, textW + 46)
                node.height = max(56, textH + 34)
            case .hexagon:
                node.width = max(92, textW + 44)
                node.height = max(44, textH + 22)
            case .cylinder:
                node.width = max(86, textW + 32)
                node.height = max(52, textH + 28)
            default:
                node.width = max(84, textW + 30)
                node.height = max(40, textH + 20)
            }
            nodes[id] = node
        }

        // 2. Assign topological ranks (cycle-safe)
        var outgoing: [String: [String]] = [:]
        var indegree: [String: Int] = [:]
        for id in nodeOrder { indegree[id] = 0 }
        for e in edges where e.from != e.to {
            outgoing[e.from, default: []].append(e.to)
            indegree[e.to, default: 0] += 1
        }

        var rank: [String: Int] = [:]
        var queue: [String] = nodeOrder.filter { (indegree[$0] ?? 0) == 0 }
        if queue.isEmpty, let first = nodeOrder.first { queue = [first] }
        var visited = Set<String>()
        var enqueued = Set<String>(queue)
        var head = 0
        while head < queue.count {
            let u = queue[head]; head += 1
            visited.insert(u)
            let r = rank[u] ?? 0
            for v in outgoing[u] ?? [] {
                if !visited.contains(v) {
                    rank[v] = max(rank[v] ?? 0, r + 1)
                    indegree[v, default: 1] -= 1
                    if (indegree[v] ?? 0) <= 0 && enqueued.insert(v).inserted {
                        queue.append(v)
                    }
                }
            }
        }
        // Handle any remaining nodes in cycles
        for id in nodeOrder where rank[id] == nil {
            rank[id] = 0
        }

        let maxRank = rank.values.max() ?? 0
        var layers: [[String]] = Array(repeating: [], count: maxRank + 1)
        for id in nodeOrder {
            let r = min(max(rank[id] ?? 0, 0), maxRank)
            layers[r].append(id)
        }

        // 3. Position coordinates based on direction
        let isHorizontal = (direction == .lr || direction == .rl)
        let isReversed = (direction == .bt || direction == .rl)
        if isReversed { layers.reverse() }

        let pad: Double = 36
        let layerGap: Double = 64
        let siblingGap: Double = 36

        var primaryOffsets: [Double] = []
        var layerThickness: [Double] = []
        var layerBreadth: [Double] = []

        for layer in layers {
            let thick = layer.map { isHorizontal ? (nodes[$0]?.width ?? 100) : (nodes[$0]?.height ?? 42) }.max() ?? 42
            let breadth = layer.reduce(0.0) { acc, id in
                acc + (isHorizontal ? (nodes[id]?.height ?? 42) : (nodes[id]?.width ?? 100))
            } + Double(max(0, layer.count - 1)) * siblingGap
            layerThickness.append(thick)
            layerBreadth.append(breadth)
        }

        let maxBreadth = layerBreadth.max() ?? 200
        var cursor = pad
        for thick in layerThickness {
            primaryOffsets.append(cursor + thick / 2.0)
            cursor += thick + layerGap
        }
        let totalPrimary = cursor - layerGap + pad
        let totalSecondary = maxBreadth + pad * 2

        for (li, layer) in layers.enumerated() {
            let startSec = (totalSecondary - layerBreadth[li]) / 2.0
            var secCursor = startSec
            for id in layer {
                guard var node = nodes[id] else { continue }
                let span = isHorizontal ? node.height : node.width
                let secCenter = secCursor + span / 2.0
                if isHorizontal {
                    node.x = primaryOffsets[li]
                    node.y = secCenter
                } else {
                    node.x = secCenter
                    node.y = primaryOffsets[li]
                }
                nodes[id] = node
                secCursor += span + siblingGap
            }
        }

        let canvasW = isHorizontal ? totalPrimary : totalSecondary
        let canvasH = isHorizontal ? totalSecondary : totalPrimary

        var svg = svgHeader(width: canvasW, height: canvasH)

        // 4. Render subgraphs behind edges & nodes
        for sg in subgraphs where !sg.nodeIds.isEmpty {
            var minX = Double.infinity, minY = Double.infinity
            var maxX = -Double.infinity, maxY = -Double.infinity
            for nid in sg.nodeIds {
                guard let n = nodes[nid] else { continue }
                minX = min(minX, n.x - n.width / 2)
                maxX = max(maxX, n.x + n.width / 2)
                minY = min(minY, n.y - n.height / 2)
                maxY = max(maxY, n.y + n.height / 2)
            }
            guard minX.isFinite else { continue }
            let boxX = minX - 16
            let boxY = minY - 30
            let boxW = (maxX - minX) + 32
            let boxH = (maxY - minY) + 46
            svg += "<rect x=\"\(fmt(boxX))\" y=\"\(fmt(boxY))\" width=\"\(fmt(boxW))\" height=\"\(fmt(boxH))\" rx=\"10\" fill=\"var(--md-surface, rgba(148,163,184,0.08))\" stroke=\"var(--md-border, #cbd5e1)\" stroke-width=\"1.2\" stroke-dasharray=\"5 3\"/>"
            svg += "<text x=\"\(fmt(boxX + 12))\" y=\"\(fmt(boxY + 17))\" font-family=\"-apple-system, BlinkMacSystemFont, sans-serif\" font-size=\"11.5\" font-weight=\"600\" fill=\"var(--md-muted, #64748b)\">\(esc(sg.title))</text>"
        }

        // 5. Render edges
        for edge in edges {
            guard let src = nodes[edge.from], let dst = nodes[edge.to] else { continue }
            svg += renderGraphEdge(src: src, dst: dst, edge: edge, isHorizontal: isHorizontal)
        }

        // 6. Render nodes on top
        for id in nodeOrder {
            guard let node = nodes[id] else { continue }
            svg += renderGraphNode(node)
        }

        svg += "</svg>"
        return svg
    }

    private static func renderGraphEdge(src: GraphNode, dst: GraphNode, edge: GraphEdge, isHorizontal: Bool) -> String {
        let strokeDash: String
        let strokeW: Double
        switch edge.style {
        case .solid: strokeDash = ""; strokeW = 1.6
        case .dashed: strokeDash = " stroke-dasharray=\"5 4\""; strokeW = 1.6
        case .thick: strokeDash = ""; strokeW = 2.8
        }
        let endAttr = (edge.hasArrowEnd && !edge.endMarker.isEmpty) ? " marker-end=\"\(edge.endMarker)\"" : ""
        let startAttr = (edge.hasArrowStart && edge.startMarker != nil) ? " marker-start=\"\(edge.startMarker!)\"" : ""

        let pathD: String
        let midX: Double
        let midY: Double

        if src.id == dst.id {
            // Self-loop
            let sx = src.x + src.width / 2
            let sy = src.y - 6
            let ex = src.x + src.width / 2
            let ey = src.y + 6
            pathD = "M \(fmt(sx)) \(fmt(sy)) C \(fmt(sx + 44)) \(fmt(sy - 26)), \(fmt(ex + 44)) \(fmt(ey + 26)), \(fmt(ex)) \(fmt(ey))"
            midX = sx + 38
            midY = src.y
        } else if isHorizontal {
            let forward = dst.x >= src.x
            let sx = forward ? (src.x + src.width / 2) : (src.x - src.width / 2)
            let sy = src.y
            let ex = forward ? (dst.x - dst.width / 2 - 2) : (dst.x + dst.width / 2 + 2)
            let ey = dst.y
            let cx = (sx + ex) / 2.0
            if forward {
                pathD = "M \(fmt(sx)) \(fmt(sy)) C \(fmt(cx)) \(fmt(sy)), \(fmt(cx)) \(fmt(ey)), \(fmt(ex)) \(fmt(ey))"
                midX = cx
                midY = (sy + ey) / 2.0
            } else {
                let bow = max(42, abs(sy - ey) * 0.25 + 42)
                let cy = min(sy, ey) - bow
                pathD = "M \(fmt(sx)) \(fmt(sy)) Q \(fmt(cx)) \(fmt(cy)), \(fmt(ex)) \(fmt(ey))"
                midX = cx
                midY = (sy + ey) / 4.0 + cy / 2.0
            }
        } else {
            let forward = dst.y >= src.y
            let sx = src.x
            let sy = forward ? (src.y + src.height / 2) : (src.y - src.height / 2)
            let ex = dst.x
            let ey = forward ? (dst.y - dst.height / 2 - 2) : (dst.y + dst.height / 2 + 2)
            let cy = (sy + ey) / 2.0
            if forward {
                pathD = "M \(fmt(sx)) \(fmt(sy)) C \(fmt(sx)) \(fmt(cy)), \(fmt(ex)) \(fmt(cy)), \(fmt(ex)) \(fmt(ey))"
                midX = (sx + ex) / 2.0
                midY = cy
            } else {
                let bow = max(48, abs(sx - ex) * 0.25 + 48)
                let cx = max(sx, ex) + bow
                pathD = "M \(fmt(sx)) \(fmt(sy)) Q \(fmt(cx)) \(fmt(cy)), \(fmt(ex)) \(fmt(ey))"
                midX = (sx + ex) / 4.0 + cx / 2.0
                midY = cy
            }
        }

        var out = "<path d=\"\(pathD)\" fill=\"none\" stroke=\"var(--md-muted, #64748b)\" stroke-width=\"\(fmt(strokeW))\"\(strokeDash)\(endAttr)\(startAttr)/>"
        if let lbl = edge.label, !lbl.isEmpty {
            let lw = measureTextWidth(lbl, fontSize: 11.5) + 14
            let lh = 20.0
            out += "<rect x=\"\(fmt(midX - lw / 2))\" y=\"\(fmt(midY - lh / 2))\" width=\"\(fmt(lw))\" height=\"\(fmt(lh))\" rx=\"6\" fill=\"var(--md-bg, #ffffff)\" stroke=\"var(--md-border, #e2e8f0)\" stroke-width=\"0.8\"/>"
            out += renderMultilineText(lbl, x: midX, y: midY, fontSize: 11.5, fill: "var(--md-muted, #475569)", weight: "500")
        }
        return out
    }

    private static func renderGraphNode(_ node: GraphNode) -> String {
        let x = node.x - node.width / 2
        let y = node.y - node.height / 2
        let w = node.width
        let h = node.height
        let fill = node.fill ?? "var(--md-card, #f8fafc)"
        let stroke = node.stroke ?? "var(--md-accent, #3b82f6)"

        switch node.shape {
        case .stateStart:
            return "<circle cx=\"\(fmt(node.x))\" cy=\"\(fmt(node.y))\" r=\"10\" fill=\"var(--md-text, #1f2937)\"/>"
        case .stateEnd:
            return "<circle cx=\"\(fmt(node.x))\" cy=\"\(fmt(node.y))\" r=\"11\" fill=\"none\" stroke=\"var(--md-text, #1f2937)\" stroke-width=\"2\"/><circle cx=\"\(fmt(node.x))\" cy=\"\(fmt(node.y))\" r=\"6.5\" fill=\"var(--md-text, #1f2937)\"/>"
        case .rect:
            return "<rect x=\"\(fmt(x))\" y=\"\(fmt(y))\" width=\"\(fmt(w))\" height=\"\(fmt(h))\" rx=\"7\" fill=\"\(fill)\" stroke=\"\(stroke)\" stroke-width=\"1.6\"/>"
                + renderMultilineText(node.label, x: node.x, y: node.y)
        case .rounded:
            return "<rect x=\"\(fmt(x))\" y=\"\(fmt(y))\" width=\"\(fmt(w))\" height=\"\(fmt(h))\" rx=\"14\" fill=\"\(fill)\" stroke=\"\(stroke)\" stroke-width=\"1.6\"/>"
                + renderMultilineText(node.label, x: node.x, y: node.y)
        case .stadium:
            return "<rect x=\"\(fmt(x))\" y=\"\(fmt(y))\" width=\"\(fmt(w))\" height=\"\(fmt(h))\" rx=\"\(fmt(h / 2))\" fill=\"\(fill)\" stroke=\"\(stroke)\" stroke-width=\"1.6\"/>"
                + renderMultilineText(node.label, x: node.x, y: node.y)
        case .circle:
            return "<circle cx=\"\(fmt(node.x))\" cy=\"\(fmt(node.y))\" r=\"\(fmt(w / 2))\" fill=\"\(fill)\" stroke=\"\(stroke)\" stroke-width=\"1.6\"/>"
                + renderMultilineText(node.label, x: node.x, y: node.y)
        case .doubleCircle:
            return "<circle cx=\"\(fmt(node.x))\" cy=\"\(fmt(node.y))\" r=\"\(fmt(w / 2))\" fill=\"\(fill)\" stroke=\"\(stroke)\" stroke-width=\"1.6\"/>"
                + "<circle cx=\"\(fmt(node.x))\" cy=\"\(fmt(node.y))\" r=\"\(fmt(w / 2 - 4))\" fill=\"none\" stroke=\"\(stroke)\" stroke-width=\"1.2\"/>"
                + renderMultilineText(node.label, x: node.x, y: node.y)
        case .diamond:
            let pts = "\(fmt(node.x)),\(fmt(y)) \(fmt(x + w)),\(fmt(node.y)) \(fmt(node.x)),\(fmt(y + h)) \(fmt(x)),\(fmt(node.y))"
            return "<polygon points=\"\(pts)\" fill=\"\(fill)\" stroke=\"\(stroke)\" stroke-width=\"1.6\"/>"
                + renderMultilineText(node.label, x: node.x, y: node.y)
        case .hexagon:
            let inset = 14.0
            let pts = "\(fmt(x + inset)),\(fmt(y)) \(fmt(x + w - inset)),\(fmt(y)) \(fmt(x + w)),\(fmt(node.y)) \(fmt(x + w - inset)),\(fmt(y + h)) \(fmt(x + inset)),\(fmt(y + h)) \(fmt(x)),\(fmt(node.y))"
            return "<polygon points=\"\(pts)\" fill=\"\(fill)\" stroke=\"\(stroke)\" stroke-width=\"1.6\"/>"
                + renderMultilineText(node.label, x: node.x, y: node.y)
        case .cylinder:
            let ry = 8.0
            let body = "M \(fmt(x)) \(fmt(y + ry)) L \(fmt(x)) \(fmt(y + h - ry)) A \(fmt(w / 2)) \(fmt(ry)) 0 0 0 \(fmt(x + w)) \(fmt(y + h - ry)) L \(fmt(x + w)) \(fmt(y + ry))"
            return "<path d=\"\(body)\" fill=\"\(fill)\" stroke=\"\(stroke)\" stroke-width=\"1.6\"/>"
                + "<ellipse cx=\"\(fmt(node.x))\" cy=\"\(fmt(y + ry))\" rx=\"\(fmt(w / 2))\" ry=\"\(fmt(ry))\" fill=\"\(fill)\" stroke=\"\(stroke)\" stroke-width=\"1.6\"/>"
                + renderMultilineText(node.label, x: node.x, y: node.y + 3)
        case .subroutine:
            return "<rect x=\"\(fmt(x))\" y=\"\(fmt(y))\" width=\"\(fmt(w))\" height=\"\(fmt(h))\" rx=\"4\" fill=\"\(fill)\" stroke=\"\(stroke)\" stroke-width=\"1.6\"/>"
                + "<line x1=\"\(fmt(x + 8))\" y1=\"\(fmt(y))\" x2=\"\(fmt(x + 8))\" y2=\"\(fmt(y + h))\" stroke=\"\(stroke)\" stroke-width=\"1.4\"/>"
                + "<line x1=\"\(fmt(x + w - 8))\" y1=\"\(fmt(y))\" x2=\"\(fmt(x + w - 8))\" y2=\"\(fmt(y + h))\" stroke=\"\(stroke)\" stroke-width=\"1.4\"/>"
                + renderMultilineText(node.label, x: node.x, y: node.y)
        case .parallelogram:
            let skew = 12.0
            let pts = "\(fmt(x + skew)),\(fmt(y)) \(fmt(x + w)),\(fmt(y)) \(fmt(x + w - skew)),\(fmt(y + h)) \(fmt(x)),\(fmt(y + h))"
            return "<polygon points=\"\(pts)\" fill=\"\(fill)\" stroke=\"\(stroke)\" stroke-width=\"1.6\"/>"
                + renderMultilineText(node.label, x: node.x, y: node.y)
        case .asymmetric:
            let pts = "\(fmt(x)),\(fmt(y)) \(fmt(x + w)),\(fmt(y)) \(fmt(x + w)),\(fmt(y + h)) \(fmt(x)),\(fmt(y + h)) \(fmt(x + 12)),\(fmt(node.y))"
            return "<polygon points=\"\(pts)\" fill=\"\(fill)\" stroke=\"\(stroke)\" stroke-width=\"1.6\"/>"
                + renderMultilineText(node.label, x: node.x + 4, y: node.y)
        }
    }

    // MARK: - 2. Sequence Diagram

    private struct SeqParticipant {
        var id: String
        var label: String
        var isActor: Bool
    }

    private enum SeqEvent {
        case message(from: String, to: String, label: String, dashed: Bool, openArrow: Bool, cross: Bool)
        case note(targets: [String], placement: String, text: String)
        case blockStart(kind: String, label: String)
        case blockDivider(label: String)
        case blockEnd
    }

    private static func renderSequenceDiagram(bodyLines: [String]) -> String? {
        var participants: [SeqParticipant] = []
        var participantMap: [String: Int] = [:]
        var events: [SeqEvent] = []

        func ensureParticipant(_ id: String, label: String? = nil, isActor: Bool = false) {
            let cleanId = id.trimmingCharacters(in: .whitespaces)
            guard !cleanId.isEmpty else { return }
            if let idx = participantMap[cleanId] {
                if let label, !label.isEmpty { participants[idx].label = label }
                if isActor { participants[idx].isActor = true }
            } else {
                participantMap[cleanId] = participants.count
                participants.append(SeqParticipant(id: cleanId, label: label ?? cleanId, isActor: isActor))
            }
        }

        let arrowTokens = ["-->>", "->>", "-->", "->", "--x", "-x", "--)", "-)"]

        for rawLine in bodyLines {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }
            let lower = line.lowercased()

            if lower.hasPrefix("participant ") || lower.hasPrefix("actor ") {
                let isActor = lower.hasPrefix("actor ")
                let rest = String(line.dropFirst(isActor ? 6 : 12)).trimmingCharacters(in: .whitespaces)
                if let asRange = rest.range(of: " as ", options: .caseInsensitive) {
                    let id = String(rest[..<asRange.lowerBound]).trimmingCharacters(in: .whitespaces)
                    let lbl = cleanLabel(String(rest[asRange.upperBound...]))
                    ensureParticipant(id, label: lbl, isActor: isActor)
                } else {
                    ensureParticipant(rest, label: cleanLabel(rest), isActor: isActor)
                }
                continue
            }

            if lower.hasPrefix("note ") {
                if let colon = line.firstIndex(of: ":") {
                    let head = String(line[..<colon]).trimmingCharacters(in: .whitespaces)
                    let text = cleanLabel(String(line[line.index(after: colon)...]))
                    let headLower = head.lowercased()
                    var placement = "over"
                    var targetPart = ""
                    if let r = headLower.range(of: "right of ") {
                        placement = "right"
                        targetPart = String(head[r.upperBound...])
                    } else if let r = headLower.range(of: "left of ") {
                        placement = "left"
                        targetPart = String(head[r.upperBound...])
                    } else if let r = headLower.range(of: "over ") {
                        placement = "over"
                        targetPart = String(head[r.upperBound...])
                    }
                    let targets = targetPart.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
                    for t in targets { ensureParticipant(t) }
                    events.append(.note(targets: targets, placement: placement, text: text))
                }
                continue
            }

            for kw in ["loop ", "alt ", "opt ", "par ", "critical ", "rect ", "break "] {
                if lower.hasPrefix(kw) {
                    let kind = kw.trimmingCharacters(in: .whitespaces).uppercased()
                    let lbl = String(line.dropFirst(kw.count)).trimmingCharacters(in: .whitespaces)
                    events.append(.blockStart(kind: kind, label: lbl))
                    continue
                }
            }
            if lower.hasPrefix("else") || lower.hasPrefix("and ") {
                let lbl = String(line.dropFirst(lower.hasPrefix("else") ? 4 : 4)).trimmingCharacters(in: .whitespaces)
                events.append(.blockDivider(label: lbl))
                continue
            }
            if lower == "end" {
                events.append(.blockEnd)
                continue
            }
            if lower.hasPrefix("activate ") || lower.hasPrefix("deactivate ") || lower == "autonumber" {
                continue
            }

            // Message arrows
            var matched = false
            for arrow in arrowTokens {
                if let range = line.range(of: arrow) {
                    let from = String(line[..<range.lowerBound]).trimmingCharacters(in: .whitespaces)
                    var after = String(line[range.upperBound...]).trimmingCharacters(in: .whitespaces)
                    if after.hasPrefix("+") || after.hasPrefix("-") {
                        after = String(after.dropFirst()).trimmingCharacters(in: .whitespaces)
                    }
                    let to: String
                    let msg: String
                    if let colon = after.firstIndex(of: ":") {
                        to = String(after[..<colon]).trimmingCharacters(in: .whitespaces)
                        msg = cleanLabel(String(after[after.index(after: colon)...]))
                    } else {
                        to = after
                        msg = ""
                    }
                    if !from.isEmpty && !to.isEmpty {
                        ensureParticipant(from)
                        ensureParticipant(to)
                        events.append(.message(
                            from: from,
                            to: to,
                            label: msg,
                            dashed: arrow.hasPrefix("--"),
                            openArrow: arrow.hasSuffix(")") || arrow == "->" || arrow == "-->",
                            cross: arrow.hasSuffix("x")
                        ))
                        matched = true
                        break
                    }
                }
            }
            if matched { continue }
        }

        guard !participants.isEmpty else { return nil }

        let colWidth = 156.0
        let padX = 48.0
        let headerH = 44.0
        let topY = 24.0
        let rowStep = 46.0

        var xs: [String: Double] = [:]
        for (idx, p) in participants.enumerated() {
            xs[p.id] = padX + colWidth / 2.0 + Double(idx) * colWidth
        }

        let totalW = max(320, padX * 2 + Double(participants.count) * colWidth)
        var y = topY + headerH + 30.0
        var bodySVG = ""

        struct OpenBlock { let kind: String; let label: String; let startY: Double }
        var blockStack: [OpenBlock] = []
        var blockOverlaySVG = ""

        for ev in events {
            switch ev {
            case .blockStart(let kind, let label):
                blockStack.append(OpenBlock(kind: kind, label: label, startY: y - 16))
                y += 28
            case .blockDivider(let label):
                let bx = padX - 10
                let bw = totalW - padX * 2 + 20
                blockOverlaySVG += "<line x1=\"\(fmt(bx))\" y1=\"\(fmt(y - 14))\" x2=\"\(fmt(bx + bw))\" y2=\"\(fmt(y - 14))\" stroke=\"var(--md-border, #cbd5e1)\" stroke-width=\"1.2\" stroke-dasharray=\"4 3\"/>"
                if !label.isEmpty {
                    blockOverlaySVG += "<text x=\"\(fmt(bx + 10))\" y=\"\(fmt(y))\" font-family=\"-apple-system, sans-serif\" font-size=\"11\" font-weight=\"600\" fill=\"var(--md-muted, #64748b)\">[\(esc(label))]</text>"
                }
                y += 22
            case .blockEnd:
                if let blk = blockStack.popLast() {
                    let bx = padX - 10
                    let bw = totalW - padX * 2 + 20
                    let bh = max(36, y - blk.startY)
                    blockOverlaySVG += "<rect x=\"\(fmt(bx))\" y=\"\(fmt(blk.startY))\" width=\"\(fmt(bw))\" height=\"\(fmt(bh))\" rx=\"6\" fill=\"var(--md-surface, rgba(148,163,184,0.06))\" stroke=\"var(--md-border, #cbd5e1)\" stroke-width=\"1.2\"/>"
                    let tagW = max(44, measureTextWidth(blk.kind, fontSize: 10.5) + 18)
                    blockOverlaySVG += "<path d=\"M \(fmt(bx)) \(fmt(blk.startY)) H \(fmt(bx + tagW)) L \(fmt(bx + tagW - 6)) \(fmt(blk.startY + 20)) H \(fmt(bx)) Z\" fill=\"var(--md-accent, #3b82f6)\" opacity=\"0.18\"/>"
                    blockOverlaySVG += "<text x=\"\(fmt(bx + 8))\" y=\"\(fmt(blk.startY + 13))\" font-family=\"-apple-system, sans-serif\" font-size=\"10.5\" font-weight=\"700\" fill=\"var(--md-accent, #3b82f6)\">\(esc(blk.kind))</text>"
                    if !blk.label.isEmpty {
                        blockOverlaySVG += "<text x=\"\(fmt(bx + tagW + 8))\" y=\"\(fmt(blk.startY + 13))\" font-family=\"-apple-system, sans-serif\" font-size=\"11\" fill=\"var(--md-muted, #64748b)\">[\(esc(blk.label))]</text>"
                    }
                }
                y += 16
            case .note(let targets, let placement, let text):
                let firstX = xs[targets.first ?? ""] ?? (totalW / 2)
                let lastX = xs[targets.last ?? ""] ?? firstX
                let nw = max(110, measureTextWidth(text, fontSize: 11.5) + 24)
                let nh = 30.0
                let cx: Double
                if placement == "right" { cx = firstX + nw / 2 + 12 }
                else if placement == "left" { cx = firstX - nw / 2 - 12 }
                else { cx = (firstX + lastX) / 2.0 }
                bodySVG += "<rect x=\"\(fmt(cx - nw / 2))\" y=\"\(fmt(y - nh / 2))\" width=\"\(fmt(nw))\" height=\"\(fmt(nh))\" rx=\"5\" fill=\"rgba(250, 204, 21, 0.18)\" stroke=\"rgba(202, 138, 4, 0.55)\" stroke-width=\"1.2\"/>"
                bodySVG += renderMultilineText(text, x: cx, y: y, fontSize: 11.5, fill: "var(--md-text, #1f2937)", weight: "500")
                y += rowStep
            case .message(let from, let to, let label, let dashed, let openArrow, let cross):
                let x1 = xs[from] ?? padX
                let x2 = xs[to] ?? padX
                let dashAttr = dashed ? " stroke-dasharray=\"5 4\"" : ""
                let marker = cross ? "url(#mm-cross)" : (openArrow ? "url(#mm-arrow-open)" : "url(#mm-arrow)")
                if from == to {
                    let loopD = "M \(fmt(x1)) \(fmt(y)) H \(fmt(x1 + 42)) V \(fmt(y + 22)) H \(fmt(x1 + 3))"
                    bodySVG += "<path d=\"\(loopD)\" fill=\"none\" stroke=\"var(--md-muted, #64748b)\" stroke-width=\"1.6\"\(dashAttr) marker-end=\"\(marker)\"/>"
                    if !label.isEmpty {
                        bodySVG += renderMultilineText(label, x: x1 + 48, y: y + 11, fontSize: 12, fill: "var(--md-text, #1f2937)", weight: "500", anchor: "start")
                    }
                    y += rowStep + 12
                } else {
                    let adjX2 = x2 > x1 ? x2 - 3 : x2 + 3
                    bodySVG += "<line x1=\"\(fmt(x1))\" y1=\"\(fmt(y))\" x2=\"\(fmt(adjX2))\" y2=\"\(fmt(y))\" stroke=\"var(--md-muted, #64748b)\" stroke-width=\"1.6\"\(dashAttr) marker-end=\"\(marker)\"/>"
                    if !label.isEmpty {
                        bodySVG += renderMultilineText(label, x: (x1 + x2) / 2.0, y: y - 12, fontSize: 12, fill: "var(--md-text, #1f2937)", weight: "500")
                    }
                    y += rowStep
                }
            }
        }

        let footerY = y + 6
        let totalH = footerY + headerH + 20

        var svg = svgHeader(width: totalW, height: totalH)
        // Lifelines
        for p in participants {
            let px = xs[p.id] ?? 0
            svg += "<line x1=\"\(fmt(px))\" y1=\"\(fmt(topY + headerH))\" x2=\"\(fmt(px))\" y2=\"\(fmt(footerY))\" stroke=\"var(--md-border, #cbd5e1)\" stroke-width=\"1.4\" stroke-dasharray=\"5 4\"/>"
        }
        svg += blockOverlaySVG
        svg += bodySVG

        // Top and bottom participant headers
        for boxY in [topY, footerY] {
            for p in participants {
                let px = xs[p.id] ?? 0
                let bw = max(96, min(colWidth - 18, measureTextWidth(p.label, fontSize: 13) + 28))
                if p.isActor {
                    svg += "<rect x=\"\(fmt(px - bw / 2))\" y=\"\(fmt(boxY))\" width=\"\(fmt(bw))\" height=\"\(fmt(headerH))\" rx=\"22\" fill=\"var(--md-card, #f8fafc)\" stroke=\"var(--md-accent, #3b82f6)\" stroke-width=\"1.6\"/>"
                } else {
                    svg += "<rect x=\"\(fmt(px - bw / 2))\" y=\"\(fmt(boxY))\" width=\"\(fmt(bw))\" height=\"\(fmt(headerH))\" rx=\"8\" fill=\"var(--md-card, #f8fafc)\" stroke=\"var(--md-accent, #3b82f6)\" stroke-width=\"1.6\"/>"
                }
                svg += renderMultilineText(p.label, x: px, y: boxY + headerH / 2.0, fontSize: 13, weight: "600")
            }
        }
        svg += "</svg>"
        return svg
    }

    // MARK: - 3. State Diagram

    private static func renderStateDiagram(bodyLines: [String]) -> String? {
        var nodes: [String: GraphNode] = [:]
        var nodeOrder: [String] = []
        var edges: [GraphEdge] = []
        var direction: FlowDirection = .td
        var startCreated = false
        var endCount = 0

        func ensureState(_ id: String, label: String? = nil, shape: NodeShape = .rounded) {
            if var existing = nodes[id] {
                if let label, !label.isEmpty { existing.label = label }
                nodes[id] = existing
            } else {
                nodes[id] = GraphNode(id: id, label: label ?? id, shape: shape)
                nodeOrder.append(id)
            }
        }

        for rawLine in bodyLines {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty || line == "{" || line == "}" { continue }
            let lower = line.lowercased()
            if lower.hasPrefix("direction lr") { direction = .lr; continue }
            if lower.hasPrefix("direction rl") { direction = .rl; continue }
            if lower.hasPrefix("direction bt") { direction = .bt; continue }
            if lower.hasPrefix("note ") { continue }

            if let arrowRange = line.range(of: "-->") {
                var from = String(line[..<arrowRange.lowerBound]).trimmingCharacters(in: .whitespaces)
                let rhs = String(line[arrowRange.upperBound...]).trimmingCharacters(in: .whitespaces)
                let toRaw: String
                let lbl: String?
                if let colon = rhs.firstIndex(of: ":") {
                    toRaw = String(rhs[..<colon]).trimmingCharacters(in: .whitespaces)
                    lbl = cleanLabel(String(rhs[rhs.index(after: colon)...]))
                } else {
                    toRaw = rhs
                    lbl = nil
                }
                var to = toRaw
                if from == "[*]" {
                    from = "__start__"
                    if !startCreated {
                        ensureState(from, label: "", shape: .stateStart)
                        startCreated = true
                    }
                } else {
                    ensureState(from)
                }
                if to == "[*]" {
                    endCount += 1
                    to = "__end_\(endCount)__"
                    ensureState(to, label: "", shape: .stateEnd)
                } else {
                    ensureState(to)
                }
                edges.append(GraphEdge(from: from, to: to, label: lbl, style: .solid, hasArrowEnd: true))
                continue
            }

            if lower.hasPrefix("state "), let asRange = line.range(of: " as ", options: .caseInsensitive) {
                let desc = cleanLabel(String(line[line.index(line.startIndex, offsetBy: 6)..<asRange.lowerBound]))
                let id = String(line[asRange.upperBound...]).replacingOccurrences(of: "{", with: "").trimmingCharacters(in: .whitespaces)
                if !id.isEmpty { ensureState(id, label: desc) }
                continue
            }

            if let colon = line.firstIndex(of: ":") {
                let id = String(line[..<colon]).trimmingCharacters(in: .whitespaces)
                let desc = cleanLabel(String(line[line.index(after: colon)...]))
                if !id.isEmpty && !id.contains(" ") {
                    ensureState(id, label: "\(id)\n\(desc)")
                }
            }
        }

        guard !nodeOrder.isEmpty else { return nil }
        return layoutAndRenderGraph(nodes: &nodes, nodeOrder: nodeOrder, edges: edges, subgraphs: [], direction: direction)
    }

    // MARK: - 4. Class Diagram

    private struct UMLClass {
        var name: String
        var stereotype: String? = nil
        var fields: [String] = []
        var methods: [String] = []
        var x: Double = 0
        var y: Double = 0
        var width: Double = 140
        var height: Double = 60
    }

    private struct UMLRel {
        var from: String
        var to: String
        var label: String?
        var dashed: Bool
        var endMarker: String
        var startMarker: String?
    }

    private static func renderClassDiagram(bodyLines: [String]) -> String? {
        var classes: [String: UMLClass] = [:]
        var classOrder: [String] = []
        var rels: [UMLRel] = []
        var currentClass: String? = nil

        func ensureClass(_ name: String) {
            let n = name.trimmingCharacters(in: .whitespaces)
            guard !n.isEmpty else { return }
            if classes[n] == nil {
                classes[n] = UMLClass(name: n)
                classOrder.append(n)
            }
        }

        let relOps: [(String, Bool, String, String?)] = [
            ("<|--", false, "", "url(#mm-arrow-hollow)"),
            ("--|>", false, "url(#mm-arrow-hollow)", nil),
            ("<|..", true, "", "url(#mm-arrow-hollow)"),
            ("..|>", true, "url(#mm-arrow-hollow)", nil),
            ("*--", false, "", "url(#mm-diamond)"),
            ("--*", false, "url(#mm-diamond)", nil),
            ("o--", false, "", "url(#mm-diamond-hollow)"),
            ("--o", false, "url(#mm-diamond-hollow)", nil),
            ("-->", false, "url(#mm-arrow)", nil),
            ("<--", false, "", "url(#mm-arrow)"),
            ("..>", true, "url(#mm-arrow)", nil),
            ("<..", true, "", "url(#mm-arrow)"),
            ("--", false, "", nil),
            ("..", true, "", nil)
        ]

        for rawLine in bodyLines {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }

            if let active = currentClass {
                if line == "}" {
                    currentClass = nil
                    continue
                }
                if line.hasPrefix("<<") && line.hasSuffix(">>") {
                    classes[active]?.stereotype = line
                } else if line.contains("(") {
                    classes[active]?.methods.append(line)
                } else {
                    classes[active]?.fields.append(line)
                }
                continue
            }

            if line.lowercased().hasPrefix("class ") {
                let rest = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
                if rest.hasSuffix("{") {
                    let name = String(rest.dropLast()).trimmingCharacters(in: .whitespaces)
                    ensureClass(name)
                    currentClass = name
                } else {
                    let name = rest.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? rest
                    ensureClass(name)
                }
                continue
            }

            // Relationship check
            var matchedRel = false
            for (op, dashed, endM, startM) in relOps {
                if let range = line.range(of: op) {
                    let left = String(line[..<range.lowerBound]).trimmingCharacters(in: .whitespaces)
                    let rightAll = String(line[range.upperBound...]).trimmingCharacters(in: .whitespaces)
                    let right: String
                    let lbl: String?
                    if let colon = rightAll.firstIndex(of: ":") {
                        right = String(rightAll[..<colon]).trimmingCharacters(in: .whitespaces)
                        lbl = cleanLabel(String(rightAll[rightAll.index(after: colon)...]))
                    } else {
                        right = rightAll
                        lbl = nil
                    }
                    let fromName = left.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
                    let toName = right.split(whereSeparator: \.isWhitespace).last.map(String.init) ?? ""
                    if !fromName.isEmpty && !toName.isEmpty {
                        ensureClass(fromName)
                        ensureClass(toName)
                        rels.append(UMLRel(from: fromName, to: toName, label: lbl, dashed: dashed, endMarker: endM, startMarker: startM))
                        matchedRel = true
                        break
                    }
                }
            }
            if matchedRel { continue }

            // Inline member: ClassName : +field / +method()
            if let colon = line.firstIndex(of: ":") {
                let clsName = String(line[..<colon]).trimmingCharacters(in: .whitespaces)
                let member = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
                if !clsName.isEmpty && !clsName.contains(" ") {
                    ensureClass(clsName)
                    if member.contains("(") {
                        classes[clsName]?.methods.append(member)
                    } else {
                        classes[clsName]?.fields.append(member)
                    }
                }
            }
        }

        guard !classOrder.isEmpty else { return nil }

        // Size each UML class box
        let lineH = 18.0
        for name in classOrder {
            guard var c = classes[name] else { continue }
            var maxW = measureTextWidth(c.name, fontSize: 13.5) + 32
            if let st = c.stereotype { maxW = max(maxW, measureTextWidth(st, fontSize: 11) + 28) }
            for f in c.fields { maxW = max(maxW, measureTextWidth(f, fontSize: 12) + 28) }
            for m in c.methods { maxW = max(maxW, measureTextWidth(m, fontSize: 12) + 28) }
            c.width = max(140, maxW)
            let headerH = c.stereotype != nil ? 44.0 : 32.0
            let fieldsH = c.fields.isEmpty ? 0 : (Double(c.fields.count) * lineH + 14)
            let methodsH = c.methods.isEmpty ? 0 : (Double(c.methods.count) * lineH + 14)
            c.height = headerH + fieldsH + methodsH
            classes[name] = c
        }

        // Grid / tiered placement
        let cols = max(1, min(3, Int(ceil(sqrt(Double(classOrder.count))))))
        let gapX = 56.0
        let gapY = 56.0
        let pad = 32.0
        var colWidths = Array(repeating: 0.0, count: cols)
        let rowsCount = (classOrder.count + cols - 1) / cols
        var rowHeights = Array(repeating: 0.0, count: rowsCount)

        for (i, name) in classOrder.enumerated() {
            let r = i / cols, col = i % cols
            colWidths[col] = max(colWidths[col], classes[name]?.width ?? 140)
            rowHeights[r] = max(rowHeights[r], classes[name]?.height ?? 60)
        }

        var colX: [Double] = []
        var cx = pad
        for w in colWidths { colX.append(cx + w / 2); cx += w + gapX }
        var rowY: [Double] = []
        var cy = pad
        for h in rowHeights { rowY.append(cy + h / 2); cy += h + gapY }

        for (i, name) in classOrder.enumerated() {
            classes[name]?.x = colX[i % cols]
            classes[name]?.y = rowY[i / cols]
        }

        let totalW = cx - gapX + pad
        let totalH = cy - gapY + pad
        var svg = svgHeader(width: totalW, height: totalH)

        // Draw relationships
        for r in rels {
            guard let a = classes[r.from], let b = classes[r.to] else { continue }
            let dx = b.x - a.x
            let dy = b.y - a.y
            let (sx, sy) = boxEdgePoint(cx: a.x, cy: a.y, w: a.width, h: a.height, dx: dx, dy: dy)
            let (ex, ey) = boxEdgePoint(cx: b.x, cy: b.y, w: b.width, h: b.height, dx: -dx, dy: -dy)
            let dashAttr = r.dashed ? " stroke-dasharray=\"5 4\"" : ""
            let endAttr = !r.endMarker.isEmpty ? " marker-end=\"\(r.endMarker)\"" : ""
            let startAttr = r.startMarker != nil ? " marker-start=\"\(r.startMarker!)\"" : ""
            svg += "<line x1=\"\(fmt(sx))\" y1=\"\(fmt(sy))\" x2=\"\(fmt(ex))\" y2=\"\(fmt(ey))\" stroke=\"var(--md-muted, #64748b)\" stroke-width=\"1.5\"\(dashAttr)\(endAttr)\(startAttr)/>"
            if let lbl = r.label, !lbl.isEmpty {
                let mx = (sx + ex) / 2, my = (sy + ey) / 2
                let lw = measureTextWidth(lbl, fontSize: 11) + 12
                svg += "<rect x=\"\(fmt(mx - lw / 2))\" y=\"\(fmt(my - 9))\" width=\"\(fmt(lw))\" height=\"18\" rx=\"4\" fill=\"var(--md-bg, #ffffff)\"/>"
                svg += renderMultilineText(lbl, x: mx, y: my, fontSize: 11, fill: "var(--md-muted, #475569)")
            }
        }

        // Draw class boxes
        for name in classOrder {
            guard let c = classes[name] else { continue }
            let x = c.x - c.width / 2
            let y = c.y - c.height / 2
            let headerH = c.stereotype != nil ? 44.0 : 32.0
            svg += "<rect x=\"\(fmt(x))\" y=\"\(fmt(y))\" width=\"\(fmt(c.width))\" height=\"\(fmt(c.height))\" rx=\"8\" fill=\"var(--md-card, #f8fafc)\" stroke=\"var(--md-accent, #3b82f6)\" stroke-width=\"1.6\"/>"
            svg += "<rect x=\"\(fmt(x))\" y=\"\(fmt(y))\" width=\"\(fmt(c.width))\" height=\"\(fmt(headerH))\" rx=\"8\" fill=\"var(--md-accent, #3b82f6)\" opacity=\"0.12\"/>"
            if let st = c.stereotype {
                svg += renderMultilineText(st, x: c.x, y: y + 13, fontSize: 10.5, fill: "var(--md-muted, #64748b)", weight: "500")
                svg += renderMultilineText(c.name, x: c.x, y: y + 30, fontSize: 13.5, weight: "700")
            } else {
                svg += renderMultilineText(c.name, x: c.x, y: y + 16, fontSize: 13.5, weight: "700")
            }
            var curY = y + headerH
            if !c.fields.isEmpty {
                svg += "<line x1=\"\(fmt(x))\" y1=\"\(fmt(curY))\" x2=\"\(fmt(x + c.width))\" y2=\"\(fmt(curY))\" stroke=\"var(--md-border, #cbd5e1)\" stroke-width=\"1\"/>"
                curY += 15
                for f in c.fields {
                    svg += renderMultilineText(f, x: x + 12, y: curY, fontSize: 11.8, weight: "400", anchor: "start")
                    curY += lineH
                }
                curY -= 1
            }
            if !c.methods.isEmpty {
                svg += "<line x1=\"\(fmt(x))\" y1=\"\(fmt(curY))\" x2=\"\(fmt(x + c.width))\" y2=\"\(fmt(curY))\" stroke=\"var(--md-border, #cbd5e1)\" stroke-width=\"1\"/>"
                curY += 15
                for m in c.methods {
                    svg += renderMultilineText(m, x: x + 12, y: curY, fontSize: 11.8, weight: "400", anchor: "start")
                    curY += lineH
                }
            }
        }
        svg += "</svg>"
        return svg
    }

    private static func boxEdgePoint(cx: Double, cy: Double, w: Double, h: Double, dx: Double, dy: Double) -> (Double, Double) {
        guard abs(dx) > 0.001 || abs(dy) > 0.001 else { return (cx, cy) }
        let sx = abs(dx) > 0.001 ? (w / 2.0) / abs(dx) : Double.infinity
        let sy = abs(dy) > 0.001 ? (h / 2.0) / abs(dy) : Double.infinity
        let t = min(sx, sy)
        return (cx + dx * t, cy + dy * t)
    }

    // MARK: - 5. ER Diagram

    private struct EREntity {
        var name: String
        var attrs: [(type: String, name: String, key: String)] = []
        var x: Double = 0
        var y: Double = 0
        var width: Double = 150
        var height: Double = 44
    }

    private struct ERRel {
        var from: String
        var to: String
        var leftCard: String
        var rightCard: String
        var label: String
        var dashed: Bool
    }

    private static func renderERDiagram(bodyLines: [String]) -> String? {
        var entities: [String: EREntity] = [:]
        var entityOrder: [String] = []
        var rels: [ERRel] = []
        var activeEntity: String? = nil

        func ensureEntity(_ name: String) {
            let n = name.trimmingCharacters(in: .whitespaces)
            guard !n.isEmpty else { return }
            if entities[n] == nil {
                entities[n] = EREntity(name: n)
                entityOrder.append(n)
            }
        }

        for rawLine in bodyLines {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }

            if let active = activeEntity {
                if line == "}" { activeEntity = nil; continue }
                let parts = line.split(whereSeparator: \.isWhitespace).map(String.init)
                if parts.count >= 2 {
                    let key = parts.count >= 3 ? parts[2] : ""
                    entities[active]?.attrs.append((parts[0], parts[1], key))
                }
                continue
            }

            if line.hasSuffix("{") {
                let name = String(line.dropLast()).trimmingCharacters(in: .whitespaces)
                ensureEntity(name)
                activeEntity = name
                continue
            }

            // Relationship: ENTITY1 ||--o{ ENTITY2 : "places"
            if let colon = line.firstIndex(of: ":") {
                let leftPart = String(line[..<colon]).trimmingCharacters(in: .whitespaces)
                let label = cleanLabel(String(line[line.index(after: colon)...]))
                let toks = leftPart.split(whereSeparator: \.isWhitespace).map(String.init)
                if toks.count >= 3 {
                    let e1 = toks[0]
                    let op = toks[1]
                    let e2 = toks[2]
                    ensureEntity(e1)
                    ensureEntity(e2)
                    let dashed = op.contains("..")
                    let splitSeq = dashed ? ".." : "--"
                    let opParts = op.components(separatedBy: splitSeq)
                    let leftCard = opParts.first ?? "||"
                    let rightCard = opParts.count > 1 ? opParts[1] : "o{"
                    rels.append(ERRel(from: e1, to: e2, leftCard: leftCard, rightCard: rightCard, label: label, dashed: dashed))
                }
            }
        }

        guard !entityOrder.isEmpty else { return nil }

        let lineH = 19.0
        for name in entityOrder {
            guard var e = entities[name] else { continue }
            var maxW = measureTextWidth(e.name, fontSize: 13.5) + 32
            for a in e.attrs {
                let rowStr = "\(a.type)  \(a.name)  \(a.key)"
                maxW = max(maxW, measureTextWidth(rowStr, fontSize: 11.5) + 28)
            }
            e.width = max(144, maxW)
            e.height = 34.0 + (e.attrs.isEmpty ? 0 : Double(e.attrs.count) * lineH + 12)
            entities[name] = e
        }

        let cols = max(1, min(3, Int(ceil(sqrt(Double(entityOrder.count))))))
        let gapX = 88.0, gapY = 64.0, pad = 34.0
        var colW = Array(repeating: 0.0, count: cols)
        let rows = (entityOrder.count + cols - 1) / cols
        var rowH = Array(repeating: 0.0, count: rows)
        for (i, n) in entityOrder.enumerated() {
            colW[i % cols] = max(colW[i % cols], entities[n]?.width ?? 150)
            rowH[i / cols] = max(rowH[i / cols], entities[n]?.height ?? 44)
        }
        var colX: [Double] = []; var cx = pad
        for w in colW { colX.append(cx + w / 2); cx += w + gapX }
        var rowY: [Double] = []; var cy = pad
        for h in rowH { rowY.append(cy + h / 2); cy += h + gapY }
        for (i, n) in entityOrder.enumerated() {
            entities[n]?.x = colX[i % cols]
            entities[n]?.y = rowY[i / cols]
        }

        var svg = svgHeader(width: cx - gapX + pad, height: cy - gapY + pad)

        for r in rels {
            guard let a = entities[r.from], let b = entities[r.to] else { continue }
            let dx = b.x - a.x, dy = b.y - a.y
            let (sx, sy) = boxEdgePoint(cx: a.x, cy: a.y, w: a.width, h: a.height, dx: dx, dy: dy)
            let (ex, ey) = boxEdgePoint(cx: b.x, cy: b.y, w: b.width, h: b.height, dx: -dx, dy: -dy)
            let dashAttr = r.dashed ? " stroke-dasharray=\"5 4\"" : ""
            svg += "<line x1=\"\(fmt(sx))\" y1=\"\(fmt(sy))\" x2=\"\(fmt(ex))\" y2=\"\(fmt(ey))\" stroke=\"var(--md-muted, #64748b)\" stroke-width=\"1.6\"\(dashAttr)/>"

            // Cardinality annotations near endpoints
            let len = max(1, hypot(ex - sx, ey - sy))
            let ux = (ex - sx) / len, uy = (ey - sy) / len
            svg += renderMultilineText(cardinalityLabel(r.leftCard), x: sx + ux * 18, y: sy + uy * 18 - 10, fontSize: 10, fill: "var(--md-muted, #64748b)", weight: "600")
            svg += renderMultilineText(cardinalityLabel(r.rightCard), x: ex - ux * 18, y: ey - uy * 18 - 10, fontSize: 10, fill: "var(--md-muted, #64748b)", weight: "600")

            if !r.label.isEmpty {
                let mx = (sx + ex) / 2, my = (sy + ey) / 2
                let lw = measureTextWidth(r.label, fontSize: 11) + 14
                svg += "<rect x=\"\(fmt(mx - lw / 2))\" y=\"\(fmt(my - 9))\" width=\"\(fmt(lw))\" height=\"18\" rx=\"5\" fill=\"var(--md-bg, #ffffff)\" stroke=\"var(--md-border, #e2e8f0)\" stroke-width=\"0.8\"/>"
                svg += renderMultilineText(r.label, x: mx, y: my, fontSize: 11, fill: "var(--md-text, #334155)")
            }
        }

        for name in entityOrder {
            guard let e = entities[name] else { continue }
            let x = e.x - e.width / 2, y = e.y - e.height / 2
            svg += "<rect x=\"\(fmt(x))\" y=\"\(fmt(y))\" width=\"\(fmt(e.width))\" height=\"\(fmt(e.height))\" rx=\"7\" fill=\"var(--md-card, #f8fafc)\" stroke=\"var(--md-accent, #3b82f6)\" stroke-width=\"1.6\"/>"
            svg += "<rect x=\"\(fmt(x))\" y=\"\(fmt(y))\" width=\"\(fmt(e.width))\" height=\"34\" rx=\"7\" fill=\"var(--md-accent, #3b82f6)\" opacity=\"0.14\"/>"
            svg += renderMultilineText(e.name, x: e.x, y: y + 17, fontSize: 13, weight: "700")
            if !e.attrs.isEmpty {
                svg += "<line x1=\"\(fmt(x))\" y1=\"\(fmt(y + 34))\" x2=\"\(fmt(x + e.width))\" y2=\"\(fmt(y + 34))\" stroke=\"var(--md-border, #cbd5e1)\" stroke-width=\"1\"/>"
                var ay = y + 48
                for a in e.attrs {
                    svg += renderMultilineText(a.type, x: x + 10, y: ay, fontSize: 11, fill: "var(--md-muted, #64748b)", weight: "500", anchor: "start")
                    svg += renderMultilineText(a.name, x: x + 64, y: ay, fontSize: 11.5, weight: "500", anchor: "start")
                    if !a.key.isEmpty {
                        svg += renderMultilineText(a.key, x: x + e.width - 10, y: ay, fontSize: 10, fill: "var(--md-accent, #3b82f6)", weight: "700", anchor: "end")
                    }
                    ay += lineH
                }
            }
        }
        svg += "</svg>"
        return svg
    }

    private static func cardinalityLabel(_ raw: String) -> String {
        if raw.contains("{") || raw.contains("}") {
            return raw.contains("o") ? "0..*" : "1..*"
        }
        return raw.contains("o") ? "0..1" : "1"
    }

    // MARK: - 6. Pie Chart

    private static func renderPieChart(header: String, bodyLines: [String]) -> String? {
        var title = ""
        if let r = header.range(of: "title ", options: .caseInsensitive) {
            title = cleanLabel(String(header[r.upperBound...]))
        }
        var slices: [(label: String, value: Double)] = []
        for rawLine in bodyLines {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }
            if line.lowercased().hasPrefix("title ") {
                title = cleanLabel(String(line.dropFirst(6)))
                continue
            }
            if let colon = line.lastIndex(of: ":") {
                let lbl = cleanLabel(String(line[..<colon]))
                let valStr = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
                if let val = Double(valStr), val > 0 {
                    slices.append((lbl, val))
                }
            }
        }
        guard !slices.isEmpty else { return nil }
        let total = slices.reduce(0) { $0 + $1.value }
        guard total > 0 else { return nil }

        let radius = 92.0
        let cx = 132.0
        let topPad = title.isEmpty ? 28.0 : 52.0
        let cy = topPad + radius
        let legendX = cx + radius + 42.0
        let maxLegendW = slices.map { measureTextWidth("\($0.label) (100%)", fontSize: 12) }.max() ?? 100
        let width = max(420, legendX + maxLegendW + 40)
        let height = max(cy + radius + 28, topPad + Double(slices.count) * 26 + 32)

        var svg = svgHeader(width: width, height: height)
        if !title.isEmpty {
            svg += renderMultilineText(title, x: width / 2.0, y: 24, fontSize: 15, weight: "700")
        }

        var angle = -Double.pi / 2.0
        for (idx, slice) in slices.enumerated() {
            let frac = slice.value / total
            let sweep = frac * Double.pi * 2.0
            let color = palette[idx % palette.count]
            if slices.count == 1 {
                svg += "<circle cx=\"\(fmt(cx))\" cy=\"\(fmt(cy))\" r=\"\(fmt(radius))\" fill=\"\(color)\" stroke=\"var(--md-bg, #ffffff)\" stroke-width=\"2\"/>"
            } else {
                let x1 = cx + radius * cos(angle)
                let y1 = cy + radius * sin(angle)
                let x2 = cx + radius * cos(angle + sweep)
                let y2 = cy + radius * sin(angle + sweep)
                let largeArc = sweep > Double.pi ? 1 : 0
                let d = "M \(fmt(cx)) \(fmt(cy)) L \(fmt(x1)) \(fmt(y1)) A \(fmt(radius)) \(fmt(radius)) 0 \(largeArc) 1 \(fmt(x2)) \(fmt(y2)) Z"
                svg += "<path d=\"\(d)\" fill=\"\(color)\" stroke=\"var(--md-bg, #ffffff)\" stroke-width=\"2\"/>"
            }
            if frac >= 0.06 {
                let mid = angle + sweep / 2.0
                let lx = cx + radius * 0.62 * cos(mid)
                let ly = cy + radius * 0.62 * sin(mid)
                let pct = Int(round(frac * 100))
                svg += renderMultilineText("\(pct)%", x: lx, y: ly, fontSize: 11.5, fill: "#ffffff", weight: "700")
            }
            // Legend item
            let ly = topPad + 14 + Double(idx) * 26
            svg += "<rect x=\"\(fmt(legendX))\" y=\"\(fmt(ly - 6))\" width=\"12\" height=\"12\" rx=\"3\" fill=\"\(color)\"/>"
            let pct = Int(round(frac * 100))
            svg += renderMultilineText("\(slice.label) (\(pct)%)", x: legendX + 20, y: ly, fontSize: 12, weight: "500", anchor: "start")
            angle += sweep
        }

        svg += "</svg>"
        return svg
    }

    // MARK: - 7. Gantt Chart

    private struct GanttTask {
        var section: String
        var title: String
        var id: String?
        var startDay: Double
        var durationDays: Double
        var status: String // "done", "active", "crit", "milestone", ""
    }

    private static func renderGantt(bodyLines: [String]) -> String? {
        var title = ""
        var currentSection = "Tasks"
        var tasks: [GanttTask] = []
        var taskEndById: [String: Double] = [:]
        var cursorDay: Double = 0

        let isoFmt = DateFormatter()
        isoFmt.dateFormat = "yyyy-MM-dd"
        isoFmt.locale = Locale(identifier: "en_US_POSIX")
        var originDate: Date? = nil

        func parseDayOffset(_ token: String) -> Double? {
            if let d = isoFmt.date(from: token) {
                if originDate == nil { originDate = d }
                return d.timeIntervalSince(originDate!) / 86400.0
            }
            return nil
        }

        func parseDuration(_ token: String) -> Double? {
            let t = token.lowercased().trimmingCharacters(in: .whitespaces)
            if t.hasSuffix("d"), let v = Double(t.dropLast()) { return max(0.5, v) }
            if t.hasSuffix("w"), let v = Double(t.dropLast()) { return max(1, v * 7) }
            if t.hasSuffix("h"), let v = Double(t.dropLast()) { return max(0.25, v / 24.0) }
            return nil
        }

        for rawLine in bodyLines {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }
            let lower = line.lowercased()
            if lower.hasPrefix("title ") {
                title = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
                continue
            }
            if lower.hasPrefix("section ") {
                currentSection = String(line.dropFirst(8)).trimmingCharacters(in: .whitespaces)
                continue
            }
            if lower.hasPrefix("dateformat ") || lower.hasPrefix("axisformat ") || lower.hasPrefix("excludes ") || lower.hasPrefix("tickinterval ") {
                continue
            }
            if let colon = line.firstIndex(of: ":") {
                let name = String(line[..<colon]).trimmingCharacters(in: .whitespaces)
                let metaParts = String(line[line.index(after: colon)...])
                    .split(separator: ",")
                    .map { $0.trimmingCharacters(in: .whitespaces) }
                    .filter { !$0.isEmpty }
                var status = ""
                var taskId: String? = nil
                var start: Double? = nil
                var duration: Double = 4
                var endDay: Double? = nil

                for part in metaParts {
                    let pl = part.lowercased()
                    if ["done", "active", "crit", "milestone"].contains(pl) {
                        status = pl
                    } else if pl.hasPrefix("after ") {
                        let ref = String(part.dropFirst(6)).trimmingCharacters(in: .whitespaces)
                        start = taskEndById[ref] ?? cursorDay
                    } else if let dayOff = parseDayOffset(part) {
                        if start == nil { start = dayOff } else { endDay = dayOff }
                    } else if let dur = parseDuration(part) {
                        duration = dur
                    } else if taskId == nil && !part.contains(" ") {
                        taskId = part
                    }
                }
                let s = start ?? cursorDay
                let dur = endDay != nil ? max(1, endDay! - s) : duration
                if let id = taskId { taskEndById[id] = s + dur }
                cursorDay = max(cursorDay, s + dur)
                tasks.append(GanttTask(section: currentSection, title: name, id: taskId, startDay: s, durationDays: dur, status: status))
            }
        }

        guard !tasks.isEmpty else { return nil }
        let minDay = tasks.map(\.startDay).min() ?? 0
        let maxDay = max(minDay + 1, tasks.map { $0.startDay + $0.durationDays }.max() ?? 10)
        let spanDays = maxDay - minDay

        let labelColW = 160.0
        let chartW = 460.0
        let totalW = labelColW + chartW + 32
        let topY = title.isEmpty ? 36.0 : 58.0
        let rowH = 30.0
        let totalH = topY + Double(tasks.count) * rowH + 30

        var svg = svgHeader(width: totalW, height: totalH)
        if !title.isEmpty {
            svg += renderMultilineText(title, x: totalW / 2.0, y: 22, fontSize: 15, weight: "700")
        }

        // Vertical grid lines
        let ticks = 5
        for t in 0...ticks {
            let frac = Double(t) / Double(ticks)
            let x = labelColW + frac * chartW
            svg += "<line x1=\"\(fmt(x))\" y1=\"\(fmt(topY - 8))\" x2=\"\(fmt(x))\" y2=\"\(fmt(totalH - 22))\" stroke=\"var(--md-border, #e2e8f0)\" stroke-width=\"1\"/>"
            let dayVal = minDay + frac * spanDays
            let tickText: String
            if let origin = originDate {
                let dt = origin.addingTimeInterval(dayVal * 86400.0)
                let shortFmt = DateFormatter()
                shortFmt.dateFormat = "MMM d"
                tickText = shortFmt.string(from: dt)
            } else {
                tickText = "Day \(Int(round(dayVal)))"
            }
            svg += renderMultilineText(tickText, x: x, y: totalH - 12, fontSize: 10.5, fill: "var(--md-muted, #64748b)", weight: "500")
        }

        for (idx, task) in tasks.enumerated() {
            let y = topY + Double(idx) * rowH
            if idx % 2 == 1 {
                svg += "<rect x=\"12\" y=\"\(fmt(y))\" width=\"\(fmt(totalW - 24))\" height=\"\(fmt(rowH))\" rx=\"4\" fill=\"var(--md-surface, rgba(148,163,184,0.06))\"/>"
            }
            svg += renderMultilineText(task.title, x: labelColW - 12, y: y + rowH / 2, fontSize: 11.8, weight: "500", anchor: "end")

            let bx = labelColW + ((task.startDay - minDay) / spanDays) * chartW
            let bw = max(12, (task.durationDays / spanDays) * chartW)
            let color: String
            switch task.status {
            case "done": color = "#10b981"
            case "crit": color = "#ef4444"
            case "active": color = "#3b82f6"
            default: color = "#6366f1"
            }
            if task.status == "milestone" {
                let cy = y + rowH / 2
                let pts = "\(fmt(bx)),\(fmt(cy - 8)) \(fmt(bx + 8)),\(fmt(cy)) \(fmt(bx)),\(fmt(cy + 8)) \(fmt(bx - 8)),\(fmt(cy))"
                svg += "<polygon points=\"\(pts)\" fill=\"#f59e0b\"/>"
            } else {
                svg += "<rect x=\"\(fmt(bx))\" y=\"\(fmt(y + 5))\" width=\"\(fmt(bw))\" height=\"\(fmt(rowH - 10))\" rx=\"5\" fill=\"\(color)\" opacity=\"0.88\"/>"
            }
        }
        svg += "</svg>"
        return svg
    }

    // MARK: - 8. Mindmap

    private final class MindNode {
        var label: String
        var children: [MindNode] = []
        var depth: Int
        var x: Double = 0
        var y: Double = 0
        var width: Double = 90
        var height: Double = 32
        var colorIndex: Int = 0

        init(label: String, depth: Int) {
            self.label = label
            self.depth = depth
        }
    }

    private static func stripMindmapShape(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespaces)
        let pairs = [("((", "))"), ("(", ")"), ("[", "]"), ("{{", "}}"), (")", "(")]
        for (o, c) in pairs {
            if s.hasPrefix(o) && s.hasSuffix(c) && s.count > o.count + c.count {
                s = String(s.dropFirst(o.count).dropLast(c.count))
                break
            }
        }
        if s.hasPrefix("root") {
            let trimmed = String(s.dropFirst(4))
            for (o, c) in pairs {
                if trimmed.hasPrefix(o) && trimmed.hasSuffix(c) && trimmed.count > o.count + c.count {
                    return cleanLabel(String(trimmed.dropFirst(o.count).dropLast(c.count)))
                }
            }
        }
        return cleanLabel(s)
    }

    private static func renderMindmap(bodyLines: [String]) -> String? {
        var stack: [(indent: Int, node: MindNode)] = []
        var root: MindNode? = nil

        for rawLine in bodyLines {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty || trimmed.hasPrefix("::icon(") { continue }
            var indent = 0
            for ch in rawLine {
                if ch == " " { indent += 1 }
                else if ch == "\t" { indent += 2 }
                else { break }
            }
            let lbl = stripMindmapShape(trimmed)
            if root == nil {
                let r = MindNode(label: lbl, depth: 0)
                root = r
                stack = [(indent, r)]
            } else {
                while stack.count > 1 && stack.last!.indent >= indent {
                    stack.removeLast()
                }
                let parent = stack.last!.node
                let node = MindNode(label: lbl, depth: parent.depth + 1)
                parent.children.append(node)
                stack.append((indent, node))
            }
        }

        guard let root else { return nil }

        // Assign branch colors
        for (idx, child) in root.children.enumerated() {
            func propagate(_ n: MindNode, colorIdx: Int) {
                n.colorIndex = colorIdx
                for c in n.children { propagate(c, colorIdx: colorIdx) }
            }
            propagate(child, colorIdx: idx)
        }

        // Compute sizes & leaf Y positions
        func measure(_ n: MindNode) {
            let fs = n.depth == 0 ? 14.0 : 12.5
            n.width = max(84, measureTextWidth(n.label, fontSize: fs) + 28)
            n.height = n.depth == 0 ? 40.0 : 32.0
            for c in n.children { measure(c) }
        }
        measure(root)

        let rowStep = 46.0
        var nextY = 36.0
        var maxX = 220.0

        func layout(_ n: MindNode, xLeft: Double) {
            n.x = xLeft + n.width / 2
            maxX = max(maxX, xLeft + n.width + 36)
            if n.children.isEmpty {
                n.y = nextY
                nextY += rowStep
            } else {
                let childX = xLeft + n.width + 54
                for c in n.children { layout(c, xLeft: childX) }
                n.y = (n.children.first!.y + n.children.last!.y) / 2.0
            }
        }
        layout(root, xLeft: 32)

        let totalH = max(120, nextY + 12)
        var svg = svgHeader(width: maxX, height: totalH)

        func drawEdges(_ n: MindNode) {
            for c in n.children {
                let sx = n.x + n.width / 2
                let sy = n.y
                let ex = c.x - c.width / 2
                let ey = c.y
                let mx = (sx + ex) / 2
                let color = palette[c.colorIndex % palette.count]
                svg += "<path d=\"M \(fmt(sx)) \(fmt(sy)) C \(fmt(mx)) \(fmt(sy)), \(fmt(mx)) \(fmt(ey)), \(fmt(ex)) \(fmt(ey))\" fill=\"none\" stroke=\"\(color)\" stroke-width=\"2\" opacity=\"0.7\"/>"
                drawEdges(c)
            }
        }
        func drawNodes(_ n: MindNode) {
            let x = n.x - n.width / 2, y = n.y - n.height / 2
            let color = n.depth == 0 ? "var(--md-accent, #3b82f6)" : palette[n.colorIndex % palette.count]
            let fill = n.depth == 0 ? "var(--md-accent, #3b82f6)" : "var(--md-card, #f8fafc)"
            let textFill = n.depth == 0 ? "#ffffff" : "var(--md-text, #1f2937)"
            svg += "<rect x=\"\(fmt(x))\" y=\"\(fmt(y))\" width=\"\(fmt(n.width))\" height=\"\(fmt(n.height))\" rx=\"\(fmt(n.height / 2))\" fill=\"\(fill)\" stroke=\"\(color)\" stroke-width=\"1.8\"/>"
            svg += renderMultilineText(n.label, x: n.x, y: n.y, fontSize: n.depth == 0 ? 13.5 : 12.2, fill: textFill, weight: n.depth == 0 ? "700" : "500")
            for c in n.children { drawNodes(c) }
        }

        drawEdges(root)
        drawNodes(root)
        svg += "</svg>"
        return svg
    }

    // MARK: - 9. Git Graph

    private struct GitCommit {
        var index: Int
        var branch: String
        var lane: Int
        var label: String
        var tag: String?
        var parentIndex: Int?
        var mergeFromIndex: Int?
    }

    private static func renderGitGraph(bodyLines: [String]) -> String? {
        var branches: [String] = ["main"]
        var branchHead: [String: Int] = [:]
        var currentBranch = "main"
        var commits: [GitCommit] = []

        func laneOf(_ branch: String) -> Int {
            if let idx = branches.firstIndex(of: branch) { return idx }
            branches.append(branch)
            return branches.count - 1
        }

        func extractQuoted(after key: String, in line: String) -> String? {
            guard let r = line.range(of: key, options: .caseInsensitive) else { return nil }
            let rest = line[r.upperBound...].trimmingCharacters(in: .whitespaces)
            guard rest.hasPrefix("\"") else { return nil }
            let inner = rest.dropFirst()
            if let endQ = inner.firstIndex(of: "\"") {
                return String(inner[..<endQ])
            }
            return nil
        }

        for rawLine in bodyLines {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }
            let lower = line.lowercased()

            if lower.hasPrefix("commit") {
                let id = extractQuoted(after: "id:", in: line) ?? "c\(commits.count + 1)"
                let tag = extractQuoted(after: "tag:", in: line)
                let parent = branchHead[currentBranch]
                let c = GitCommit(index: commits.count, branch: currentBranch, lane: laneOf(currentBranch), label: id, tag: tag, parentIndex: parent, mergeFromIndex: nil)
                commits.append(c)
                branchHead[currentBranch] = c.index
            } else if lower.hasPrefix("branch ") {
                let name = String(line.dropFirst(7)).split(whereSeparator: \.isWhitespace).first.map(String.init) ?? "branch"
                _ = laneOf(name)
                if branchHead[name] == nil {
                    branchHead[name] = branchHead[currentBranch]
                }
                currentBranch = name
            } else if lower.hasPrefix("checkout ") || lower.hasPrefix("switch ") {
                let prefixLen = lower.hasPrefix("checkout ") ? 9 : 7
                let name = String(line.dropFirst(prefixLen)).trimmingCharacters(in: .whitespaces)
                _ = laneOf(name)
                currentBranch = name
            } else if lower.hasPrefix("merge ") {
                let rest = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
                let srcBranch = rest.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
                let tag = extractQuoted(after: "tag:", in: line)
                let id = extractQuoted(after: "id:", in: line) ?? "merge \(srcBranch)"
                let c = GitCommit(
                    index: commits.count,
                    branch: currentBranch,
                    lane: laneOf(currentBranch),
                    label: id,
                    tag: tag,
                    parentIndex: branchHead[currentBranch],
                    mergeFromIndex: branchHead[srcBranch]
                )
                commits.append(c)
                branchHead[currentBranch] = c.index
            } else if lower.hasPrefix("cherry-pick") {
                let id = extractQuoted(after: "id:", in: line) ?? "cherry-pick"
                let c = GitCommit(index: commits.count, branch: currentBranch, lane: laneOf(currentBranch), label: id, tag: nil, parentIndex: branchHead[currentBranch], mergeFromIndex: nil)
                commits.append(c)
                branchHead[currentBranch] = c.index
            }
        }

        guard !commits.isEmpty else { return nil }

        let labelColW = 104.0
        let stepX = 68.0
        let laneH = 48.0
        let padTop = 36.0
        let totalW = max(320, labelColW + Double(commits.count) * stepX + 48)
        let totalH = padTop + Double(branches.count) * laneH + 26

        var svg = svgHeader(width: totalW, height: totalH)

        // Branch swimlane rails + pill labels
        for (laneIdx, bName) in branches.enumerated() {
            let y = padTop + Double(laneIdx) * laneH
            let color = palette[laneIdx % palette.count]
            svg += "<line x1=\"\(fmt(labelColW))\" y1=\"\(fmt(y))\" x2=\"\(fmt(totalW - 24))\" y2=\"\(fmt(y))\" stroke=\"\(color)\" stroke-width=\"1.4\" opacity=\"0.28\" stroke-dasharray=\"4 4\"/>"
            let pillW = min(labelColW - 18, max(54, measureTextWidth(bName, fontSize: 11) + 18))
            svg += "<rect x=\"12\" y=\"\(fmt(y - 11))\" width=\"\(fmt(pillW))\" height=\"22\" rx=\"11\" fill=\"\(color)\" opacity=\"0.18\" stroke=\"\(color)\" stroke-width=\"1.2\"/>"
            svg += renderMultilineText(bName, x: 12 + pillW / 2, y: y, fontSize: 11, fill: color, weight: "700")
        }

        func pos(of idx: Int) -> (Double, Double) {
            let c = commits[idx]
            return (labelColW + 28 + Double(c.index) * stepX, padTop + Double(c.lane) * laneH)
        }

        // Edges between commits
        for c in commits {
            let (cx, cy) = pos(of: c.index)
            let color = palette[c.lane % palette.count]
            if let pIdx = c.parentIndex {
                let (px, py) = pos(of: pIdx)
                let mx = (px + cx) / 2
                svg += "<path d=\"M \(fmt(px)) \(fmt(py)) C \(fmt(mx)) \(fmt(py)), \(fmt(mx)) \(fmt(cy)), \(fmt(cx)) \(fmt(cy))\" fill=\"none\" stroke=\"\(color)\" stroke-width=\"2.4\"/>"
            }
            if let mIdx = c.mergeFromIndex {
                let (px, py) = pos(of: mIdx)
                let mColor = palette[commits[mIdx].lane % palette.count]
                let mx = (px + cx) / 2
                svg += "<path d=\"M \(fmt(px)) \(fmt(py)) C \(fmt(mx)) \(fmt(py)), \(fmt(mx)) \(fmt(cy)), \(fmt(cx)) \(fmt(cy))\" fill=\"none\" stroke=\"\(mColor)\" stroke-width=\"2.2\" stroke-dasharray=\"4 3\"/>"
            }
        }

        // Commit dots, labels & tags
        for c in commits {
            let (cx, cy) = pos(of: c.index)
            let color = palette[c.lane % palette.count]
            if c.mergeFromIndex != nil {
                svg += "<circle cx=\"\(fmt(cx))\" cy=\"\(fmt(cy))\" r=\"8\" fill=\"var(--md-bg, #ffffff)\" stroke=\"\(color)\" stroke-width=\"2.6\"/>"
                svg += "<circle cx=\"\(fmt(cx))\" cy=\"\(fmt(cy))\" r=\"3.5\" fill=\"\(color)\"/>"
            } else {
                svg += "<circle cx=\"\(fmt(cx))\" cy=\"\(fmt(cy))\" r=\"7\" fill=\"\(color)\" stroke=\"var(--md-bg, #ffffff)\" stroke-width=\"2\"/>"
            }
            svg += renderMultilineText(c.label, x: cx, y: cy + 19, fontSize: 10.5, fill: "var(--md-muted, #64748b)", weight: "500")
            if let tag = c.tag, !tag.isEmpty {
                let tw = max(36, measureTextWidth(tag, fontSize: 10) + 14)
                svg += "<rect x=\"\(fmt(cx - tw / 2))\" y=\"\(fmt(cy - 28))\" width=\"\(fmt(tw))\" height=\"16\" rx=\"4\" fill=\"rgba(245,158,11,0.22)\" stroke=\"#f59e0b\" stroke-width=\"1\"/>"
                svg += renderMultilineText(tag, x: cx, y: cy - 20, fontSize: 9.8, fill: "var(--md-text, #1f2937)", weight: "600")
            }
        }

        svg += "</svg>"
        return svg
    }

    // MARK: - Fallback Card

    private static func renderFallback(_ source: String, reason: String) -> String {
        let lines = source.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        let tokenized = MarkdownTextEngine.tokenizeCodeBlock(lines, language: "mermaid")
        var codeHTML = ""
        for (idx, lineTokens) in tokenized.enumerated() {
            var lineHTML = ""
            for tok in lineTokens {
                let cls = tokenCSSClass(tok.kind)
                if cls.isEmpty {
                    lineHTML += esc(tok.text)
                } else {
                    lineHTML += "<span class=\"\(cls)\">\(esc(tok.text))</span>"
                }
            }
            codeHTML += "<span class=\"code-line\">\(lineHTML.isEmpty ? " " : lineHTML)</span>"
            if idx + 1 < tokenized.count { codeHTML += "\n" }
        }
        return """
        <div class="md-mermaid-fallback">
          <div class="md-mermaid-fallback-header">
            <span>Mermaid Diagram</span>
            <span class="md-mermaid-fallback-note">\(esc(reason))</span>
          </div>
          <pre><code>\(codeHTML)</code></pre>
        </div>
        """
    }

    private static func tokenCSSClass(_ kind: SyntaxTokenKind) -> String {
        switch kind {
        case .plain: return ""
        case .keyword: return "tok-kw"
        case .string: return "tok-str"
        case .comment: return "tok-cmt"
        case .number: return "tok-num"
        case .type: return "tok-type"
        case .annotation: return "tok-ann"
        }
    }
}
