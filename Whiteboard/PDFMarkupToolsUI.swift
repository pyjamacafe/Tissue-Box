import CoreGraphics
import CoreText
import Foundation
import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Saved Signature Store (Cross-PDF Reusable Vector Signatures)

nonisolated enum SavedSignatureStore: Sendable {
    static let storageKey = "TissueBox.SavedSignatures.v1"

    static func load() -> [SavedSignature] {
        guard let data = UserDefaults.standard.data(forKey: storageKey),
              let decoded = try? JSONDecoder().decode([SavedSignature].self, from: data) else {
            return []
        }
        return decoded
    }

    static func save(_ signatures: [SavedSignature]) {
        guard let data = try? JSONEncoder().encode(signatures) else { return }
        UserDefaults.standard.set(data, forKey: storageKey)
    }

    @discardableResult
    static func add(_ signature: SavedSignature) -> [SavedSignature] {
        var list = load().filter { $0.id != signature.id }
        list.insert(signature, at: 0)
        save(list)
        return list
    }

    @discardableResult
    static func delete(id: String) -> [SavedSignature] {
        let list = load().filter { $0.id != id }
        save(list)
        return list
    }

    /// Normalizes raw drawn polylines into a `SavedSignature` whose X coordinates lie in `[0...1]`
    /// and Y coordinates lie in `[0...1/aspectRatio]`. Returns `nil` if input has no drawable geometry.
    static func normalize(rawStrokes: [[CGPoint]], name: String = "Signature") -> SavedSignature? {
        var cleaned: [[CGPoint]] = []
        cleaned.reserveCapacity(rawStrokes.count)
        for stroke in rawStrokes {
            if stroke.count >= 2 {
                cleaned.append(stroke)
            } else if let pt = stroke.first {
                // Preserve intentional dots (e.g. over "i" or "j") as tiny 2-point marks
                cleaned.append([pt, CGPoint(x: pt.x + 0.5, y: pt.y + 0.5)])
            }
        }
        guard !cleaned.isEmpty else { return nil }

        var minX = CGFloat.greatestFiniteMagnitude
        var maxX = -CGFloat.greatestFiniteMagnitude
        var minY = CGFloat.greatestFiniteMagnitude
        var maxY = -CGFloat.greatestFiniteMagnitude
        var pointCount = 0

        for poly in cleaned {
            for p in poly {
                if p.x < minX { minX = p.x }
                if p.x > maxX { maxX = p.x }
                if p.y < minY { minY = p.y }
                if p.y > maxY { maxY = p.y }
                pointCount += 1
            }
        }

        let spanW = max(maxX - minX, 0)
        let spanH = max(maxY - minY, 0)
        guard pointCount >= 2, (spanW >= 2 || spanH >= 2) else { return nil }

        let safeSpanH = max(spanH, 1.0)
        let effectiveW = max(spanW, safeSpanH * 0.25, 1.0)
        let aspectRatio = min(max(Double(effectiveW / safeSpanH), 0.25), 12.0)
        let xOffset = (effectiveW - spanW) * 0.5

        let normalized: [[CodablePoint]] = cleaned.map { poly in
            poly.map { p in
                let nx = (p.x - minX + xOffset) / effectiveW
                let ny = (p.y - minY) / effectiveW
                return CodablePoint(CGPoint(x: nx, y: ny))
            }
        }

        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return SavedSignature(
            name: trimmedName.isEmpty ? "Signature" : trimmedName,
            strokes: normalized,
            aspectRatio: aspectRatio
        )
    }

    /// Converts a `SavedSignature` into smooth vector `Stroke`s centered at `centeredAt` in canvas space.
    static func toCanvasStrokes(
        signature: SavedSignature,
        centeredAt: CGPoint,
        width: CGFloat,
        color: Color,
        lineWidth: CGFloat? = nil
    ) -> [Stroke] {
        let targetW = max(width, 16)
        let aspect = CGFloat(max(signature.aspectRatio, 0.25))
        let targetH = targetW / aspect
        let originX = centeredAt.x - targetW * 0.5
        let originY = centeredAt.y - targetH * 0.5
        let strokeWidth = lineWidth ?? min(max(targetW * 0.015, 1.5), 4.5)

        return signature.strokes.compactMap { poly in
            guard poly.count >= 2 else { return nil }
            let pts = poly.map { pt in
                CGPoint(
                    x: originX + CGFloat(pt.x) * targetW,
                    y: originY + CGFloat(pt.y) * targetW
                )
            }
            return Stroke(
                points: pts,
                color: color,
                lineWidth: strokeWidth,
                isEraser: false,
                presetIndex: -1,
                isCatmullRom: true,
                isSharpie: false
            )
        }
    }
}

// MARK: - CoreGraphics Renderer for PDF Markup Overlays (Live Canvas + Export)

nonisolated enum PDFMarkupCanvasRenderer: Sendable {
    /// Five curated pastel note colors shared by Sticky Notes and Callout Bubbles.
    static let noteColorPalette: [CodableColor] = [
        CodableColor(r: 1.00, g: 0.85, b: 0.25, a: 1.0), // Sunshine Yellow
        CodableColor(r: 0.55, g: 0.91, b: 0.60, a: 1.0), // Soft Mint
        CodableColor(r: 0.45, g: 0.75, b: 0.99, a: 1.0), // Sky Blue
        CodableColor(r: 1.00, g: 0.66, b: 0.66, a: 1.0), // Rose Pink
        CodableColor(r: 0.82, g: 0.75, b: 1.00, a: 1.0), // Lavender
    ]

    // MARK: Sticky Notes & Callout Bubbles

    /// Draws sticky note pin badges and callout bubbles anchored on `pageIndex` inside `pageRect` (y-down canvas coords).
    static func drawStickyNotes(
        _ notes: [PDFStickyNote],
        forPage pageIndex: Int,
        pageRect: CGRect,
        in ctx: CGContext
    ) {
        guard !pageRect.isEmpty else { return }
        let pageNotes = notes.filter { $0.pageIndex == pageIndex }
        guard !pageNotes.isEmpty else { return }

        for note in pageNotes {
            let ax = pageRect.minX + CGFloat(note.x) * pageRect.width
            let ay = pageRect.minY + CGFloat(note.y) * pageRect.height
            let anchor = CGPoint(x: ax, y: ay)

            switch note.style {
            case .sticky:
                drawStickyPinBadge(note, at: anchor, pageRect: pageRect, in: ctx)
            case .callout:
                drawCalloutBubble(note, at: anchor, pageRect: pageRect, in: ctx)
            }
        }
    }

    private static func drawStickyPinBadge(
        _ note: PDFStickyNote,
        at anchor: CGPoint,
        pageRect: CGRect,
        in ctx: CGContext
    ) {
        let size: CGFloat = min(max(min(pageRect.width, pageRect.height) * 0.042, 18), 26)
        let half = size * 0.5
        let rect = CGRect(x: anchor.x - half, y: anchor.y - half, width: size, height: size)
        let corner: CGFloat = size * 0.16
        let fold: CGFloat = size * 0.28

        let fillCG = cgColor(from: note.color, alphaOverride: 0.98)
        let borderCG = darkenedCGColor(from: note.color, factor: 0.65, alpha: 0.95)
        let foldCG = darkenedCGColor(from: note.color, factor: 0.82, alpha: 0.98)

        // Note body path with bottom-right dog-ear cut
        let bodyPath = CGMutablePath()
        bodyPath.move(to: CGPoint(x: rect.minX + corner, y: rect.minY))
        bodyPath.addLine(to: CGPoint(x: rect.maxX - corner, y: rect.minY))
        bodyPath.addQuadCurve(to: CGPoint(x: rect.maxX, y: rect.minY + corner), control: CGPoint(x: rect.maxX, y: rect.minY))
        bodyPath.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - fold))
        bodyPath.addLine(to: CGPoint(x: rect.maxX - fold, y: rect.maxY))
        bodyPath.addLine(to: CGPoint(x: rect.minX + corner, y: rect.maxY))
        bodyPath.addQuadCurve(to: CGPoint(x: rect.minX, y: rect.maxY - corner), control: CGPoint(x: rect.minX, y: rect.maxY))
        bodyPath.addLine(to: CGPoint(x: rect.minX, y: rect.minY + corner))
        bodyPath.addQuadCurve(to: CGPoint(x: rect.minX + corner, y: rect.minY), control: CGPoint(x: rect.minX, y: rect.minY))
        bodyPath.closeSubpath()

        ctx.saveGState()
        ctx.setShadow(
            offset: CGSize(width: 0, height: 1.8),
            blur: 4.5,
            color: CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0.24)
        )
        ctx.setFillColor(fillCG)
        ctx.addPath(bodyPath)
        ctx.fillPath()
        ctx.restoreGState()

        ctx.saveGState()
        ctx.setStrokeColor(borderCG)
        ctx.setLineWidth(1.0)
        ctx.addPath(bodyPath)
        ctx.strokePath()

        // Folded corner triangle
        let foldPath = CGMutablePath()
        foldPath.move(to: CGPoint(x: rect.maxX - fold, y: rect.maxY))
        foldPath.addLine(to: CGPoint(x: rect.maxX - fold, y: rect.maxY - fold))
        foldPath.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - fold))
        foldPath.closeSubpath()

        ctx.setFillColor(foldCG)
        ctx.addPath(foldPath)
        ctx.fillPath()
        ctx.setStrokeColor(borderCG)
        ctx.setLineWidth(0.8)
        ctx.addPath(foldPath)
        ctx.strokePath()

        // Mini ink lines to indicate written content
        let hasText = !note.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let lineInk = CGColor(srgbRed: 0.16, green: 0.14, blue: 0.10, alpha: hasText ? 0.58 : 0.28)
        ctx.setStrokeColor(lineInk)
        ctx.setLineWidth(1.2)
        ctx.setLineCap(.round)
        let padX = size * 0.21
        let y1 = rect.minY + size * 0.32
        let y2 = rect.minY + size * 0.52
        let y3 = rect.minY + size * 0.72
        ctx.move(to: CGPoint(x: rect.minX + padX, y: y1))
        ctx.addLine(to: CGPoint(x: rect.maxX - padX, y: y1))
        ctx.move(to: CGPoint(x: rect.minX + padX, y: y2))
        ctx.addLine(to: CGPoint(x: rect.maxX - padX * 1.2, y: y2))
        if hasText {
            ctx.move(to: CGPoint(x: rect.minX + padX, y: y3))
            ctx.addLine(to: CGPoint(x: rect.maxX - fold - padX * 0.6, y: y3))
        }
        ctx.strokePath()
        ctx.restoreGState()
    }

    private static func drawCalloutBubble(
        _ note: PDFStickyNote,
        at anchor: CGPoint,
        pageRect: CGRect,
        in ctx: CGContext
    ) {
        let trimmed = note.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let displayText = trimmed.isEmpty ? "Callout note" : trimmed
        let maxBubbleW: CGFloat = min(max(pageRect.width * 0.30, 120), 196)
        let fontSize: CGFloat = 10.5
        let lineH: CGFloat = fontSize * 1.32
        let padX: CGFloat = 9
        let padY: CGFloat = 6

        let lines = wrapLines(displayText, maxCharsPerLine: max(14, Int((maxBubbleW - padX * 2) / 6.0)), maxLines: 3)
        let bubbleH = max(28, CGFloat(lines.count) * lineH + padY * 2)
        let estimatedW = min(
            maxBubbleW,
            max(74, CGFloat(lines.map(\.count).max() ?? 8) * 6.2 + padX * 2)
        )

        let tailH: CGFloat = 8
        var bx = anchor.x - estimatedW * 0.22
        var by = anchor.y - bubbleH - tailH
        var tailPointsUp = false

        // Keep bubble inside pageRect when close to edges
        if bx + estimatedW > pageRect.maxX - 6 {
            bx = max(pageRect.minX + 6, pageRect.maxX - estimatedW - 6)
        }
        if bx < pageRect.minX + 6 {
            bx = pageRect.minX + 6
        }
        if by < pageRect.minY + 6 {
            by = anchor.y + tailH
            tailPointsUp = true
        }

        let bubbleRect = CGRect(x: bx, y: by, width: estimatedW, height: bubbleH)
        let radius: CGFloat = 8
        let tailBaseX = min(max(anchor.x, bubbleRect.minX + 14), bubbleRect.maxX - 14)

        let bubblePath = CGMutablePath()
        bubblePath.addRoundedRect(in: bubbleRect, cornerWidth: radius, cornerHeight: radius)

        let tailPath = CGMutablePath()
        if tailPointsUp {
            tailPath.move(to: CGPoint(x: tailBaseX - 6, y: bubbleRect.minY + 1))
            tailPath.addLine(to: anchor)
            tailPath.addLine(to: CGPoint(x: tailBaseX + 6, y: bubbleRect.minY + 1))
        } else {
            tailPath.move(to: CGPoint(x: tailBaseX - 6, y: bubbleRect.maxY - 1))
            tailPath.addLine(to: anchor)
            tailPath.addLine(to: CGPoint(x: tailBaseX + 6, y: bubbleRect.maxY - 1))
        }
        tailPath.closeSubpath()

        let fillCG = cgColor(from: note.color, alphaOverride: 0.96)
        let borderCG = darkenedCGColor(from: note.color, factor: 0.62, alpha: 0.95)

        ctx.saveGState()
        ctx.setShadow(
            offset: CGSize(width: 0, height: 2),
            blur: 6,
            color: CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0.22)
        )
        ctx.setFillColor(fillCG)
        ctx.addPath(bubblePath)
        ctx.addPath(tailPath)
        ctx.fillPath()
        ctx.restoreGState()

        ctx.saveGState()
        ctx.setStrokeColor(borderCG)
        ctx.setLineWidth(1.0)
        ctx.addPath(bubblePath)
        ctx.strokePath()
        ctx.setFillColor(fillCG)
        ctx.addPath(tailPath)
        ctx.fillPath()
        ctx.setStrokeColor(borderCG)
        ctx.addPath(tailPath)
        ctx.strokePath()

        // Clip and draw CoreText lines
        ctx.clip(to: bubbleRect.insetBy(dx: padX * 0.5, dy: padY * 0.5))
        let inkColor = CGColor(
            srgbRed: 0.11,
            green: 0.11,
            blue: 0.12,
            alpha: trimmed.isEmpty ? 0.50 : 0.92
        )
        let font = CTFontCreateWithName("HelveticaNeue-Medium" as CFString, fontSize, nil)
        for (idx, lineText) in lines.enumerated() {
            let baselineY = bubbleRect.minY + padY + CGFloat(idx) * lineH + fontSize * 0.88
            drawCTLine(
                lineText,
                font: font,
                color: inkColor,
                at: CGPoint(x: bubbleRect.minX + padX, y: baselineY),
                centered: false,
                in: ctx
            )
        }
        ctx.restoreGState()
    }

    // MARK: Redaction Boxes

    /// Draws pending (`isPreview == true`) or opaque applied (`isPreview == false`) redaction boxes.
    static func drawRedactions(
        _ redactions: [PDFRedaction],
        forPage pageIndex: Int,
        pageRect: CGRect,
        isPreview: Bool,
        in ctx: CGContext
    ) {
        guard !pageRect.isEmpty else { return }
        let pageRedactions = redactions.filter { $0.pageIndex == pageIndex }
        guard !pageRedactions.isEmpty else { return }

        for item in pageRedactions {
            let rect = item.rect.toCanvasRect(in: pageRect)
            guard !rect.isNull, !rect.isEmpty, rect.width > 0.5, rect.height > 0.5 else { continue }

            ctx.saveGState()
            if isPreview {
                // Translucent dark box with diagonal hatch and dashed red warning outline
                ctx.setFillColor(CGColor(srgbRed: 0.04, green: 0.04, blue: 0.05, alpha: 0.72))
                ctx.fill(rect)

                // Subtle diagonal stripes clipped inside box
                ctx.saveGState()
                ctx.clip(to: rect)
                ctx.setStrokeColor(CGColor(srgbRed: 1.0, green: 0.30, blue: 0.28, alpha: 0.20))
                ctx.setLineWidth(1.0)
                let step: CGFloat = 10
                let span = rect.width + rect.height
                var offset: CGFloat = -rect.height
                while offset < span {
                    ctx.move(to: CGPoint(x: rect.minX + offset, y: rect.minY))
                    ctx.addLine(to: CGPoint(x: rect.minX + offset + rect.height, y: rect.maxY))
                    offset += step
                }
                ctx.strokePath()
                ctx.restoreGState()

                // Crisp red dashed border
                ctx.setStrokeColor(CGColor(srgbRed: 0.96, green: 0.26, blue: 0.23, alpha: 0.94))
                ctx.setLineWidth(1.5)
                ctx.setLineDash(phase: 0, lengths: [5, 3])
                ctx.stroke(rect.insetBy(dx: 0.75, dy: 0.75))
                ctx.setLineDash(phase: 0, lengths: [])

                // Optional centered label (defaults to "REDACTED")
                let labelText: String = {
                    let custom = item.label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    return custom.isEmpty ? "REDACTED" : custom.uppercased()
                }()
                if rect.width >= 34, rect.height >= 12 {
                    let fontSize = min(max(rect.height * 0.44, 7.5), 11.5)
                    let font = CTFontCreateWithName("HelveticaNeue-Bold" as CFString, fontSize, nil)
                    let textColor = CGColor(srgbRed: 1.0, green: 0.88, blue: 0.88, alpha: 0.92)
                    ctx.clip(to: rect.insetBy(dx: 3, dy: 1))
                    drawCTLine(
                        labelText,
                        font: font,
                        color: textColor,
                        at: CGPoint(x: rect.midX, y: rect.midY + fontSize * 0.34),
                        centered: true,
                        in: ctx
                    )
                }
            } else {
                // Export / Applied mode: 100% opaque pure black #000000
                ctx.setFillColor(CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1.0))
                ctx.fill(rect)

                if let custom = item.label?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !custom.isEmpty,
                   rect.width >= 34,
                   rect.height >= 12 {
                    let fontSize = min(max(rect.height * 0.44, 7.5), 11.0)
                    let font = CTFontCreateWithName("HelveticaNeue-Bold" as CFString, fontSize, nil)
                    let textColor = CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.86)
                    ctx.clip(to: rect.insetBy(dx: 3, dy: 1))
                    drawCTLine(
                        custom.uppercased(),
                        font: font,
                        color: textColor,
                        at: CGPoint(x: rect.midX, y: rect.midY + fontSize * 0.34),
                        centered: true,
                        in: ctx
                    )
                }
            }
            ctx.restoreGState()
        }
    }

    // MARK: Loupe Magnifier Overlays

    /// Draws circular magnifier loupes on `pageIndex`, magnifying `pageImage` around each loupe's center.
    static func drawLoupes(
        _ loupes: [PDFLoupe],
        forPage pageIndex: Int,
        pageRect: CGRect,
        pageImage: CGImage?,
        in ctx: CGContext
    ) {
        guard !pageRect.isEmpty else { return }
        let pageLoupes = loupes.filter { $0.pageIndex == pageIndex }
        guard !pageLoupes.isEmpty else { return }

        let minDim = min(pageRect.width, pageRect.height)

        for loupe in pageLoupes {
            let cx = pageRect.minX + CGFloat(loupe.centerX) * pageRect.width
            let cy = pageRect.minY + CGFloat(loupe.centerY) * pageRect.height
            let r = max(14, CGFloat(loupe.radius) * minDim)
            let mag = max(1.1, min(8.0, CGFloat(loupe.magnification)))
            let circleRect = CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2)

            // 1. Subtle drop shadow + solid backing disc
            ctx.saveGState()
            ctx.setShadow(
                offset: CGSize(width: 0, height: 4),
                blur: 14,
                color: CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0.30)
            )
            ctx.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
            ctx.fillEllipse(in: circleRect)
            ctx.restoreGState()

            // 2. Clipped zoomed page region centered cleanly at (cx, cy)
            ctx.saveGState()
            ctx.addEllipse(in: circleRect)
            ctx.clip()

            if let pageImage {
                ctx.translateBy(x: cx, y: cy)
                ctx.scaleBy(x: mag, y: mag)
                ctx.translateBy(x: -cx, y: -cy)

                ctx.translateBy(x: pageRect.minX, y: pageRect.maxY)
                ctx.scaleBy(x: 1, y: -1)
                ctx.interpolationQuality = .high
                ctx.draw(pageImage, in: CGRect(origin: .zero, size: pageRect.size))
            } else {
                ctx.setFillColor(CGColor(srgbRed: 0.96, green: 0.97, blue: 0.99, alpha: 1.0))
                ctx.fill(circleRect)
            }
            ctx.restoreGState()

            // 3. Glass rim: subtle inner specular ring + crisp outer metallic/accent border
            ctx.saveGState()
            ctx.setStrokeColor(CGColor(srgbRed: 1.0, green: 1.0, blue: 1.0, alpha: 0.62))
            ctx.setLineWidth(1.5)
            ctx.strokeEllipse(in: circleRect.insetBy(dx: 1.5, dy: 1.5))

            ctx.setStrokeColor(CGColor(srgbRed: 0.24, green: 0.52, blue: 0.95, alpha: 0.85))
            ctx.setLineWidth(2.4)
            ctx.strokeEllipse(in: circleRect)

            ctx.setStrokeColor(CGColor(srgbRed: 0.12, green: 0.14, blue: 0.18, alpha: 0.28))
            ctx.setLineWidth(0.75)
            ctx.strokeEllipse(in: circleRect.insetBy(dx: -1.2, dy: -1.2))
            ctx.restoreGState()
        }
    }

    // MARK: Hit-Testing Helpers (Canvas Coordinates)

    static func hitTestStickyNote(
        at point: CGPoint,
        notes: [PDFStickyNote],
        pageIndex: Int,
        pageRect: CGRect
    ) -> PDFStickyNote? {
        guard !pageRect.isEmpty else { return nil }
        let hitRadius = max(18, min(pageRect.width, pageRect.height) * 0.032)
        for note in notes.reversed() where note.pageIndex == pageIndex {
            let ax = pageRect.minX + CGFloat(note.x) * pageRect.width
            let ay = pageRect.minY + CGFloat(note.y) * pageRect.height
            let dist = hypot(point.x - ax, point.y - ay)
            if dist <= hitRadius {
                return note
            }
        }
        return nil
    }

    static func hitTestRedaction(
        at point: CGPoint,
        redactions: [PDFRedaction],
        pageIndex: Int,
        pageRect: CGRect
    ) -> PDFRedaction? {
        guard !pageRect.isEmpty else { return nil }
        for item in redactions.reversed() where item.pageIndex == pageIndex {
            if item.rect.toCanvasRect(in: pageRect).insetBy(dx: -4, dy: -4).contains(point) {
                return item
            }
        }
        return nil
    }

    static func hitTestLoupe(
        at point: CGPoint,
        loupes: [PDFLoupe],
        pageIndex: Int,
        pageRect: CGRect
    ) -> PDFLoupe? {
        guard !pageRect.isEmpty else { return nil }
        let minDim = min(pageRect.width, pageRect.height)
        for loupe in loupes.reversed() where loupe.pageIndex == pageIndex {
            let cx = pageRect.minX + CGFloat(loupe.centerX) * pageRect.width
            let cy = pageRect.minY + CGFloat(loupe.centerY) * pageRect.height
            let r = max(14, CGFloat(loupe.radius) * minDim)
            if hypot(point.x - cx, point.y - cy) <= r + 4 {
                return loupe
            }
        }
        return nil
    }

    // MARK: Internal Drawing Helpers

    private static func cgColor(from c: CodableColor, alphaOverride: Double? = nil) -> CGColor {
        CGColor(
            srgbRed: CGFloat(c.r),
            green: CGFloat(c.g),
            blue: CGFloat(c.b),
            alpha: CGFloat(alphaOverride ?? c.a)
        )
    }

    private static func darkenedCGColor(from c: CodableColor, factor: Double, alpha: Double) -> CGColor {
        CGColor(
            srgbRed: CGFloat(max(0, min(1, c.r * factor))),
            green: CGFloat(max(0, min(1, c.g * factor))),
            blue: CGFloat(max(0, min(1, c.b * factor))),
            alpha: CGFloat(alpha)
        )
    }

    private static func drawCTLine(
        _ text: String,
        font: CTFont,
        color: CGColor,
        at point: CGPoint,
        centered: Bool,
        in ctx: CGContext
    ) {
        let attrs: [CFString: Any] = [
            kCTFontAttributeName: font,
            kCTForegroundColorAttributeName: color,
        ]
        guard let attrStr = CFAttributedStringCreate(nil, text as CFString, attrs as CFDictionary) else {
            return
        }
        let line = CTLineCreateWithAttributedString(attrStr)
        var drawX = point.x
        if centered {
            let width = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
            drawX -= width * 0.5
        }
        ctx.saveGState()
        ctx.translateBy(x: drawX, y: point.y)
        ctx.scaleBy(x: 1, y: -1)
        ctx.textMatrix = .identity
        ctx.textPosition = .zero
        CTLineDraw(line, ctx)
        ctx.restoreGState()
    }

    private static func wrapLines(_ text: String, maxCharsPerLine: Int, maxLines: Int) -> [String] {
        let normalized = text.replacingOccurrences(of: "\r\n", with: "\n")
        let paragraphs = normalized.split(separator: "\n", omittingEmptySubsequences: false)
        var out: [String] = []

        for para in paragraphs {
            if out.count >= maxLines { break }
            let words = para.split(separator: " ", omittingEmptySubsequences: true)
            if words.isEmpty {
                continue
            }
            var current = ""
            for wordSub in words {
                let word = String(wordSub)
                if current.isEmpty {
                    current = String(word.prefix(maxCharsPerLine))
                } else if current.count + 1 + word.count <= maxCharsPerLine {
                    current += " " + word
                } else {
                    out.append(current)
                    if out.count >= maxLines { break }
                    current = String(word.prefix(maxCharsPerLine))
                }
            }
            if !current.isEmpty, out.count < maxLines {
                out.append(current)
            }
        }

        if out.isEmpty {
            return [String(text.prefix(maxCharsPerLine))]
        }
        if out.count == maxLines {
            let joined = out.joined(separator: " ")
            if joined.count + 2 < normalized.count, var last = out.popLast() {
                if last.count >= maxCharsPerLine {
                    last = String(last.prefix(max(1, maxCharsPerLine - 1)))
                }
                out.append(last + "…")
            }
        }
        return out
    }
}

// MARK: - Sticky Note / Callout Popover Editor

struct PDFStickyNotePopoverView: View {
    let note: PDFStickyNote
    var onUpdate: (PDFStickyNote) -> Void
    var onDelete: () -> Void
    var onDismiss: () -> Void

    @State private var draftText: String
    @State private var draftStyle: PDFNoteStyle
    @State private var draftColor: CodableColor
    @FocusState private var isEditorFocused: Bool

    init(
        note: PDFStickyNote,
        onUpdate: @escaping (PDFStickyNote) -> Void,
        onDelete: @escaping () -> Void,
        onDismiss: @escaping () -> Void
    ) {
        self.note = note
        self.onUpdate = onUpdate
        self.onDelete = onDelete
        self.onDismiss = onDismiss
        _draftText = State(initialValue: note.text)
        _draftStyle = State(initialValue: note.style)
        _draftColor = State(initialValue: note.color)
    }

    private func emitUpdate() {
        var updated = note
        updated.text = draftText
        updated.style = draftStyle
        updated.color = draftColor
        onUpdate(updated)
    }

    var body: some View {
        VStack(spacing: 0) {
            // Tinted header bar
            HStack(spacing: 8) {
                // Style toggle (Sticky / Callout)
                HStack(spacing: 2) {
                    stylePillButton(title: "Sticky", icon: "note.text", style: .sticky)
                    stylePillButton(title: "Callout", icon: "text.bubble", style: .callout)
                }
                .padding(2)
                .background(Color.black.opacity(0.08))
                .clipShape(Capsule())

                Spacer()

                Button(action: onDelete) {
                    Image(systemName: "trash")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundColor(.red.opacity(0.85))
                        .frame(width: 24, height: 24)
                        .background(Color.red.opacity(0.10))
                        .clipShape(Circle())
                }
                .buttonStyle(.plain)
                .help("Delete Note")
                .pointingHand()

                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.system(size: 10.5, weight: .bold))
                        .foregroundColor(.secondary)
                        .frame(width: 24, height: 24)
                        .background(Color.primary.opacity(0.08))
                        .clipShape(Circle())
                }
                .buttonStyle(.plain)
                .help("Close (Esc)")
                .pointingHand()
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(draftColor.color.opacity(0.28))

            Divider().opacity(0.3)

            // Color picker row (5 curated sticky colors)
            HStack(spacing: 10) {
                Text("Color")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(.secondary)

                HStack(spacing: 8) {
                    ForEach(Array(PDFMarkupCanvasRenderer.noteColorPalette.enumerated()), id: \.offset) { _, swatch in
                        let isSelected = colorsApproximatelyEqual(swatch, draftColor)
                        Button(action: {
                            draftColor = swatch
                            emitUpdate()
                        }) {
                            Circle()
                                .fill(swatch.color)
                                .frame(width: 18, height: 18)
                                .overlay(
                                    Circle()
                                        .stroke(isSelected ? Color.primary : Color.black.opacity(0.18), lineWidth: isSelected ? 2 : 0.8)
                                )
                                .overlay {
                                    if isSelected {
                                        Image(systemName: "checkmark")
                                            .font(.system(size: 9, weight: .bold))
                                            .foregroundColor(Color(white: 0.12))
                                    }
                                }
                        }
                        .buttonStyle(.plain)
                        .pointingHand()
                    }
                }

                Spacer()

                Text("p. \(note.pageIndex + 1)")
                    .font(.system(size: 10.5, weight: .semibold).monospacedDigit())
                    .foregroundColor(.secondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.primary.opacity(0.06))
                    .clipShape(Capsule())
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)

            // Multi-line note editor
            ZStack(alignment: .topLeading) {
                if draftText.isEmpty {
                    Text("Write a sticky note or callout…")
                        .font(.system(size: 13))
                        .foregroundColor(.secondary.opacity(0.65))
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .allowsHitTesting(false)
                }

                TextEditor(text: $draftText)
                    .font(.system(size: 13))
                    .scrollContentBackground(.hidden)
                    .focused($isEditorFocused)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 5)
                    .frame(minHeight: 112, maxHeight: 200)
                    .onChange(of: draftText) { _, _ in
                        emitUpdate()
                    }
            }
            .background(draftColor.color.opacity(0.10))

            Divider().opacity(0.25)

            HStack {
                Text(draftStyle == .sticky ? "Pinned Sticky Note" : "Callout Speech Bubble")
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundColor(.secondary)
                Spacer()
                Button(action: onDismiss) {
                    Text("Done")
                        .font(.system(size: 12, weight: .semibold))
                        .padding(.horizontal, 12)
                        .padding(.vertical, 4)
                        .background(Color.accentColor.opacity(0.18))
                        .foregroundColor(.accentColor)
                        .clipShape(Capsule())
                }
                .buttonStyle(.plain)
                .pointingHand()
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
        }
        .frame(width: 288)
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .liquidGlassSurface(cornerRadius: 16)
        .shadow(color: .black.opacity(0.22), radius: 18, y: 8)
        .onChange(of: note.id) { _, _ in
            draftText = note.text
            draftStyle = note.style
            draftColor = note.color
        }
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
                isEditorFocused = true
            }
        }
        .onKeyPress(.escape) {
            onDismiss()
            return .handled
        }
    }

    private func stylePillButton(title: String, icon: String, style: PDFNoteStyle) -> some View {
        let active = draftStyle == style
        return Button(action: {
            draftStyle = style
            emitUpdate()
        }) {
            HStack(spacing: 4) {
                Image(systemName: icon)
                    .font(.system(size: 10, weight: .semibold))
                Text(title)
                    .font(.system(size: 11, weight: .semibold))
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(active ? Color.accentColor : Color.clear)
            .foregroundColor(active ? .white : .primary.opacity(0.8))
            .clipShape(Capsule())
        }
        .buttonStyle(.plain)
        .pointingHand()
    }

    private func colorsApproximatelyEqual(_ a: CodableColor, _ b: CodableColor) -> Bool {
        abs(a.r - b.r) < 0.03 && abs(a.g - b.g) < 0.03 && abs(a.b - b.b) < 0.03
    }
}

// MARK: - Saved Signatures Drawer & Interactive Signature Pad

struct PDFSignatureDrawerView: View {
    var onInsertSignature: (SavedSignature) -> Void
    var onDismiss: () -> Void

    @State private var signatures: [SavedSignature] = SavedSignatureStore.load()
    @State private var drawnStrokes: [[CGPoint]] = []
    @State private var activeStroke: [CGPoint] = []
    @State private var signatureName: String = ""
    @State private var hoveredId: String? = nil

    private var hasDrawing: Bool {
        !drawnStrokes.isEmpty || activeStroke.count >= 2
    }

    var body: some View {
        VStack(spacing: 0) {
            // Header
            HStack(spacing: 10) {
                Image(systemName: "signature")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(.accentColor)

                VStack(alignment: .leading, spacing: 1) {
                    Text("Signatures")
                        .font(.system(size: 15, weight: .semibold))
                    Text("Click a saved signature to stamp onto the page, or draw a new one below.")
                        .font(.system(size: 11))
                        .foregroundColor(.secondary)
                }

                Spacer()

                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundColor(.secondary)
                        .frame(width: 26, height: 26)
                        .background(Color.primary.opacity(0.08))
                        .clipShape(Circle())
                }
                .buttonStyle(.plain)
                .help("Close (Esc)")
                .pointingHand()
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 13)

            Divider().opacity(0.35)

            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    // Saved signatures gallery
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text("SAVED SIGNATURES")
                                .font(.system(size: 10.5, weight: .bold))
                                .foregroundColor(.secondary)
                                .tracking(0.6)
                            Spacer()
                            if !signatures.isEmpty {
                                Text("\(signatures.count) saved")
                                    .font(.system(size: 11, weight: .medium).monospacedDigit())
                                    .foregroundColor(.secondary)
                            }
                        }

                        if signatures.isEmpty {
                            HStack(spacing: 10) {
                                Image(systemName: "scribble.variable")
                                    .font(.system(size: 20, weight: .light))
                                    .foregroundColor(.secondary.opacity(0.7))
                                Text("No saved signatures yet. Draw your signature on the pad below to reuse across any PDF.")
                                    .font(.system(size: 12))
                                    .foregroundColor(.secondary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(14)
                            .background(Color.primary.opacity(0.045))
                            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                        } else {
                            LazyVGrid(
                                columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)],
                                spacing: 10
                            ) {
                                ForEach(signatures) { sig in
                                    savedSignatureCard(sig)
                                }
                            }
                        }
                    }

                    Divider().opacity(0.28)

                    // Draw New Signature pad
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text("DRAW NEW SIGNATURE")
                                .font(.system(size: 10.5, weight: .bold))
                                .foregroundColor(.secondary)
                                .tracking(0.6)
                            Spacer()
                            if hasDrawing {
                                Button(action: clearPad) {
                                    HStack(spacing: 4) {
                                        Image(systemName: "arrow.counterclockwise")
                                            .font(.system(size: 10.5, weight: .semibold))
                                        Text("Clear")
                                            .font(.system(size: 11.5, weight: .semibold))
                                    }
                                    .foregroundColor(.secondary)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 3)
                                    .background(Color.primary.opacity(0.07))
                                    .clipShape(Capsule())
                                }
                                .buttonStyle(.plain)
                                .pointingHand()
                            }
                        }

                        ZStack {
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .fill(Color.primary.opacity(0.045))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .stroke(Color.primary.opacity(0.14), style: StrokeStyle(lineWidth: 1, dash: [5, 4]))
                                )

                            // Subtle baseline signing guide
                            VStack {
                                Spacer()
                                HStack(spacing: 8) {
                                    Text("×")
                                        .font(.system(size: 18, weight: .light))
                                        .foregroundColor(.secondary.opacity(0.55))
                                    Rectangle()
                                        .fill(Color.secondary.opacity(0.28))
                                        .frame(height: 1)
                                }
                                .padding(.horizontal, 18)
                                .padding(.bottom, 26)
                            }
                            .allowsHitTesting(false)

                            if !hasDrawing {
                                Text("Sign here with trackpad, mouse, or Apple Pencil")
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundColor(.secondary.opacity(0.6))
                                    .offset(y: -8)
                                    .allowsHitTesting(false)
                            }

                            Canvas { context, _ in
                                let ink = Color.primary
                                for stroke in drawnStrokes {
                                    drawSmoothPolyline(stroke, in: &context, color: ink, lineWidth: 2.6)
                                }
                                if !activeStroke.isEmpty {
                                    drawSmoothPolyline(activeStroke, in: &context, color: ink, lineWidth: 2.6)
                                }
                            }
                            .contentShape(Rectangle())
                            .gesture(
                                DragGesture(minimumDistance: 0, coordinateSpace: .local)
                                    .onChanged { value in
                                        let loc = value.location
                                        if let last = activeStroke.last {
                                            if hypot(loc.x - last.x, loc.y - last.y) >= 1.2 {
                                                activeStroke.append(loc)
                                            }
                                        } else {
                                            activeStroke = [loc]
                                        }
                                    }
                                    .onEnded { _ in
                                        if !activeStroke.isEmpty {
                                            drawnStrokes.append(activeStroke)
                                            activeStroke = []
                                        }
                                    }
                            )
                        }
                        .frame(height: 152)

                        // Name & Save Controls
                        HStack(spacing: 8) {
                            TextField("Signature name (e.g. Initials, Full Name)…", text: $signatureName)
                                .textFieldStyle(.plain)
                                .font(.system(size: 12.5))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 7)
                                .background(Color.primary.opacity(0.06))
                                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))

                            Button(action: { saveCurrentDrawing(andInsert: false) }) {
                                Text("Save")
                                    .font(.system(size: 12, weight: .semibold))
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 7)
                                    .background(Color.primary.opacity(hasDrawing ? 0.10 : 0.04))
                                    .foregroundColor(hasDrawing ? .primary : .secondary.opacity(0.45))
                                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                            }
                            .buttonStyle(.plain)
                            .disabled(!hasDrawing)
                            .pointingHand()

                            Button(action: { saveCurrentDrawing(andInsert: true) }) {
                                HStack(spacing: 5) {
                                    Image(systemName: "checkmark.circle.fill")
                                        .font(.system(size: 12, weight: .semibold))
                                    Text("Save & Insert")
                                        .font(.system(size: 12, weight: .semibold))
                                }
                                .padding(.horizontal, 14)
                                .padding(.vertical, 7)
                                .background(hasDrawing ? Color.accentColor : Color.accentColor.opacity(0.30))
                                .foregroundColor(.white)
                                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                            }
                            .buttonStyle(.plain)
                            .disabled(!hasDrawing)
                            .pointingHand()
                        }
                    }
                }
                .padding(16)
            }
        }
        .frame(minWidth: 420, idealWidth: 500, maxWidth: 560, minHeight: 420, idealHeight: 540, maxHeight: 640)
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .liquidGlassSurface(cornerRadius: 20)
        .shadow(color: .black.opacity(0.24), radius: 24, y: 12)
        .onKeyPress(.escape) {
            onDismiss()
            return .handled
        }
    }

    private func savedSignatureCard(_ sig: SavedSignature) -> some View {
        let isHovered = hoveredId == sig.id
        return ZStack(alignment: .topTrailing) {
            Button(action: {
                onInsertSignature(sig)
                onDismiss()
            }) {
                VStack(spacing: 6) {
                    Canvas { context, size in
                        let pad: CGFloat = 12
                        let availW = max(size.width - pad * 2, 10)
                        let availH = max(size.height - pad * 2, 10)
                        let sigH = 1.0 / max(CGFloat(sig.aspectRatio), 0.25)
                        let scale = min(availW / 1.0, availH / sigH)
                        let drawW = scale
                        let drawH = sigH * scale
                        let ox = (size.width - drawW) * 0.5
                        let oy = (size.height - drawH) * 0.5

                        for poly in sig.strokes {
                            let pts = poly.map { p in
                                CGPoint(x: ox + CGFloat(p.x) * scale, y: oy + CGFloat(p.y) * scale)
                            }
                            drawSmoothPolyline(pts, in: &context, color: .primary, lineWidth: 2.0)
                        }
                    }
                    .frame(height: 68)

                    HStack {
                        Text(sig.name)
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundColor(.primary)
                            .lineLimit(1)
                        Spacer()
                        Text("Stamp")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundColor(.accentColor)
                            .opacity(isHovered ? 1 : 0.7)
                    }
                    .padding(.horizontal, 9)
                    .padding(.bottom, 7)
                }
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(isHovered ? Color.accentColor.opacity(0.10) : Color.primary.opacity(0.05))
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .stroke(isHovered ? Color.accentColor.opacity(0.6) : Color.primary.opacity(0.10), lineWidth: 1)
                )
            }
            .buttonStyle(.plain)
            .pointingHand()

            Button(action: {
                withAnimation(.easeOut(duration: 0.16)) {
                    signatures = SavedSignatureStore.delete(id: sig.id)
                }
            }) {
                Image(systemName: "trash.fill")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundColor(.red.opacity(0.85))
                    .frame(width: 22, height: 22)
                    .background(.ultraThinMaterial)
                    .clipShape(Circle())
            }
            .buttonStyle(.plain)
            .padding(6)
            .help("Delete Signature")
            .pointingHand()
        }
        .onHover { hovering in
            hoveredId = hovering ? sig.id : (hoveredId == sig.id ? nil : hoveredId)
        }
    }

    private func clearPad() {
        drawnStrokes = []
        activeStroke = []
    }

    private func saveCurrentDrawing(andInsert: Bool) {
        var all = drawnStrokes
        if !activeStroke.isEmpty {
            all.append(activeStroke)
        }
        let fallbackName = "Signature \(signatures.count + 1)"
        let name = signatureName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? fallbackName
            : signatureName
        guard let sig = SavedSignatureStore.normalize(rawStrokes: all, name: name) else { return }
        signatures = SavedSignatureStore.add(sig)
        clearPad()
        signatureName = ""
        if andInsert {
            onInsertSignature(sig)
            onDismiss()
        }
    }

    private func drawSmoothPolyline(
        _ points: [CGPoint],
        in context: inout GraphicsContext,
        color: Color,
        lineWidth: CGFloat
    ) {
        guard !points.isEmpty else { return }
        var path = Path()
        if points.count == 1 {
            let p = points[0]
            path.addEllipse(in: CGRect(x: p.x - lineWidth * 0.5, y: p.y - lineWidth * 0.5, width: lineWidth, height: lineWidth))
            context.fill(path, with: .color(color))
            return
        }
        path.move(to: points[0])
        if points.count == 2 {
            path.addLine(to: points[1])
        } else {
            for i in 1..<(points.count - 1) {
                let mid = CGPoint(
                    x: (points[i].x + points[i + 1].x) * 0.5,
                    y: (points[i].y + points[i + 1].y) * 0.5
                )
                path.addQuadCurve(to: mid, control: points[i])
            }
            if let last = points.last {
                path.addLine(to: last)
            }
        }
        context.stroke(
            path,
            with: .color(color),
            style: StrokeStyle(lineWidth: lineWidth, lineCap: .round, lineJoin: .round)
        )
    }
}

// MARK: - Full-Window PDF Contact Sheet Grid View

struct PDFContactSheetView: View {
    let pdfDocument: PDFCanvasDocument
    let pdfCache: PDFCanvasCache?
    let currentPageIndex: Int
    let appearance: PDFPageAppearance
    var annotationCountForPage: ((Int) -> Int)? = nil
    var onSelectPage: (Int) -> Void
    var onToggleBookmark: ((Int) -> Void)? = nil
    var onOrganizePages: (([Int]) -> Void)? = nil
    var onDismiss: () -> Void

    @State private var thumbnailWidth: Double = 168
    @State private var renderTick: Int = 0
    @State private var bookmarksOnly: Bool = false
    @State private var isSelecting: Bool = false
    @State private var selectedPages: Set<Int> = []
    @FocusState private var isFocused: Bool

    private var pageCount: Int { pdfDocument.pageCount }

    private var bookmarkedIndices: Set<Int> {
        Set(pdfDocument.bookmarks.map(\.pageIndex))
    }

    private var displayedPages: [Int] {
        if bookmarksOnly {
            return (0..<pageCount).filter { bookmarkedIndices.contains($0) }
        }
        return Array(0..<pageCount)
    }

    private func builtInAnnotationCount(for pageIndex: Int) -> Int {
        let markups = pdfDocument.textMarkups.filter { $0.pageIndex == pageIndex }.count
        let notes = pdfDocument.stickyNotes.filter { $0.pageIndex == pageIndex }.count
        let redactions = pdfDocument.redactions.filter { $0.pageIndex == pageIndex }.count
        let loupes = pdfDocument.loupes.filter { $0.pageIndex == pageIndex }.count
        return markups + notes + redactions + loupes
    }

    private func totalAnnotationCount(for pageIndex: Int) -> Int {
        if let custom = annotationCountForPage {
            return custom(pageIndex)
        }
        return builtInAnnotationCount(for: pageIndex)
    }

    var body: some View {
        let _ = renderTick
        ZStack {
            Rectangle()
                .fill(.ultraThinMaterial)
                .ignoresSafeArea()

            Color.black.opacity(0.28)
                .ignoresSafeArea()

            VStack(spacing: 0) {
                headerBar
                Divider().opacity(0.30)
                gridContent
            }
        }
        .focusable()
        .focused($isFocused)
        .focusEffectDisabled()
        .onAppear {
            isFocused = true
        }
        .onKeyPress(.escape) {
            if isSelecting {
                isSelecting = false
                selectedPages.removeAll()
            } else {
                onDismiss()
            }
            return .handled
        }
    }

    private var headerBar: some View {
        HStack(spacing: 14) {
            HStack(spacing: 8) {
                Image(systemName: "square.grid.3x3.fill")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundColor(.accentColor)
                Text("Contact Sheet")
                    .font(.system(size: 15, weight: .semibold))
                Text("\(pageCount) \(pageCount == 1 ? "page" : "pages")")
                    .font(.system(size: 11.5, weight: .semibold).monospacedDigit())
                    .foregroundColor(.secondary)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Color.primary.opacity(0.08))
                    .clipShape(Capsule())
            }

            if !bookmarkedIndices.isEmpty {
                Button(action: { bookmarksOnly.toggle() }) {
                    HStack(spacing: 5) {
                        Image(systemName: bookmarksOnly ? "star.fill" : "star")
                            .font(.system(size: 11, weight: .semibold))
                        Text("Bookmarked (\(bookmarkedIndices.count))")
                            .font(.system(size: 11.5, weight: .semibold))
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(bookmarksOnly ? Color.yellow.opacity(0.24) : Color.primary.opacity(0.07))
                    .foregroundColor(bookmarksOnly ? .orange : .primary)
                    .clipShape(Capsule())
                }
                .buttonStyle(.plain)
                .pointingHand()
            }

            Spacer()

            // Thumbnail size slider
            HStack(spacing: 7) {
                Image(systemName: "square.grid.3x3")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundColor(.secondary)
                Slider(value: $thumbnailWidth, in: 110...270)
                    .frame(width: 120)
                    .controlSize(.small)
                Image(systemName: "square.grid.2x2")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(.secondary)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(Color.primary.opacity(0.06))
            .clipShape(Capsule())

            if let onOrganizePages {
                Button(action: {
                    if isSelecting && !selectedPages.isEmpty {
                        onOrganizePages(selectedPages.sorted())
                        onDismiss()
                    } else {
                        isSelecting.toggle()
                        if !isSelecting { selectedPages.removeAll() }
                    }
                }) {
                    HStack(spacing: 5) {
                        Image(systemName: isSelecting ? "rectangle.stack" : "checkmark.circle")
                            .font(.system(size: 11.5, weight: .semibold))
                        Text(
                            isSelecting
                                ? (selectedPages.isEmpty ? "Done Selecting" : "Organize Pages (\(selectedPages.count))")
                                : "Select"
                        )
                        .font(.system(size: 12, weight: .semibold))
                    }
                    .padding(.horizontal, 11)
                    .padding(.vertical, 6)
                    .background(isSelecting ? Color.accentColor : Color.primary.opacity(0.08))
                    .foregroundColor(isSelecting ? .white : .primary)
                    .clipShape(Capsule())
                }
                .buttonStyle(.plain)
                .pointingHand()
            }

            Button(action: onDismiss) {
                HStack(spacing: 4) {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .bold))
                    Text("Close")
                        .font(.system(size: 12, weight: .semibold))
                }
                .padding(.horizontal, 11)
                .padding(.vertical, 6)
                .background(Color.primary.opacity(0.09))
                .foregroundColor(.primary)
                .clipShape(Capsule())
            }
            .buttonStyle(.plain)
            .help("Close Contact Sheet (Esc)")
            .pointingHand()
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .background(.ultraThinMaterial)
    }

    private var gridContent: some View {
        Group {
            if displayedPages.isEmpty {
                VStack(spacing: 10) {
                    Spacer()
                    Image(systemName: "doc.text.magnifyingglass")
                        .font(.system(size: 32, weight: .light))
                        .foregroundColor(.secondary)
                    Text(bookmarksOnly ? "No bookmarked pages" : "No pages to display")
                        .font(.system(size: 14, weight: .semibold))
                    if bookmarksOnly {
                        Button("Show All Pages") { bookmarksOnly = false }
                            .buttonStyle(.plain)
                            .foregroundColor(.accentColor)
                    }
                    Spacer()
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        let minCol = CGFloat(thumbnailWidth)
                        LazyVGrid(
                            columns: [GridItem(.adaptive(minimum: minCol, maximum: minCol + 48), spacing: 18)],
                            spacing: 22
                        ) {
                            ForEach(displayedPages, id: \.self) { idx in
                                contactSheetTile(index: idx)
                                    .id(idx)
                            }
                        }
                        .padding(24)
                    }
                    .onAppear {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
                            proxy.scrollTo(currentPageIndex, anchor: .center)
                        }
                    }
                }
            }
        }
    }

    private func contactSheetTile(index: Int) -> some View {
        let isCurrent = index == currentPageIndex
        let isSelected = selectedPages.contains(index)
        let isBookmarked = bookmarkedIndices.contains(index)
        let annCount = totalAnnotationCount(for: index)
        let thumb = pdfCache?.thumbnail(for: index, appearance: appearance) {
            renderTick &+= 1
        }
        let aspect: CGFloat = {
            if pdfDocument.pageSizes.indices.contains(index), pdfDocument.pageSizes[index].y > 0 {
                return min(max(CGFloat(pdfDocument.pageSizes[index].x / pdfDocument.pageSizes[index].y), 0.5), 1.8)
            }
            return 0.77
        }()

        return VStack(spacing: 7) {
            ZStack {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(appearance == .smartInvert ? Color(white: 0.12) : Color.white)
                    .aspectRatio(aspect, contentMode: .fit)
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
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .stroke(
                                isSelected
                                    ? Color.accentColor
                                    : (isCurrent ? Color.accentColor : Color.primary.opacity(0.18)),
                                lineWidth: (isSelected || isCurrent) ? 2.6 : 0.8
                            )
                    )
                    .shadow(color: .black.opacity(0.18), radius: 8, y: 4)

                // Top badges overlay
                VStack {
                    HStack(spacing: 4) {
                        if annCount > 0 {
                            HStack(spacing: 3) {
                                Image(systemName: "pencil.tip")
                                    .font(.system(size: 8.5, weight: .bold))
                                Text("\(annCount)")
                                    .font(.system(size: 9.5, weight: .bold).monospacedDigit())
                            }
                            .foregroundColor(.white)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2.5)
                            .background(Color.accentColor.opacity(0.90))
                            .clipShape(Capsule())
                        }

                        Spacer()

                        if isSelecting {
                            Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundColor(isSelected ? .accentColor : .white)
                                .shadow(color: .black.opacity(0.35), radius: 2)
                        } else if isBookmarked || onToggleBookmark != nil {
                            Button(action: { onToggleBookmark?(index) }) {
                                Image(systemName: isBookmarked ? "star.fill" : "star")
                                    .font(.system(size: 11.5, weight: .semibold))
                                    .foregroundColor(isBookmarked ? .yellow : .white.opacity(0.85))
                                    .frame(width: 24, height: 24)
                                    .background(Color.black.opacity(isBookmarked ? 0.55 : 0.30))
                                    .clipShape(Circle())
                            }
                            .buttonStyle(.plain)
                            .opacity(isBookmarked ? 1 : 0.55)
                            .pointingHand()
                        }
                    }
                    .padding(7)
                    Spacer()
                }
            }
            .contentShape(Rectangle())
            .onTapGesture {
                if isSelecting {
                    if selectedPages.contains(index) {
                        selectedPages.remove(index)
                    } else {
                        selectedPages.insert(index)
                    }
                } else {
                    onSelectPage(index)
                    onDismiss()
                }
            }
            .pointingHand()

            HStack(spacing: 5) {
                Text("Page \(index + 1)")
                    .font(.system(size: 12, weight: isCurrent ? .bold : .medium).monospacedDigit())
                    .foregroundColor(isCurrent ? .accentColor : .primary)
                if isCurrent {
                    Circle()
                        .fill(Color.accentColor)
                        .frame(width: 5, height: 5)
                }
            }
        }
    }
}

// MARK: - Distraction-Free Full-Screen PDF Slideshow View

struct PDFSlideshowView: View {
    let pdfDocument: PDFCanvasDocument
    let pdfCache: PDFCanvasCache?
    let initialPageIndex: Int
    let appearance: PDFPageAppearance
    var strokes: [Stroke] = []
    var fills: [FillShape] = []
    var shapes: [CanvasShape] = []
    var textLabels: [TextLabel] = []
    var placedImages: [PlacedImage] = []
    var penPresets: [Color] = []
    var sharpiePresets: [Color] = []
    var fillPresets: [Color] = []
    var shapePresets: [Color] = []
    var textPresets: [Color] = []
    var onPageChange: ((Int) -> Void)? = nil
    var onDismiss: () -> Void

    @Environment(\.displayScale) private var displayScale
    @State private var currentPage: Int
    @State private var renderTick: Int = 0
    @State private var hudVisible: Bool = true
    @State private var hudHideTask: Task<Void, Never>? = nil
    @State private var viewportSize: CGSize = .zero
    @FocusState private var isFocused: Bool

    init(
        pdfDocument: PDFCanvasDocument,
        pdfCache: PDFCanvasCache?,
        initialPageIndex: Int,
        appearance: PDFPageAppearance,
        strokes: [Stroke] = [],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        placedImages: [PlacedImage] = [],
        penPresets: [Color] = [],
        sharpiePresets: [Color] = [],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        onPageChange: ((Int) -> Void)? = nil,
        onDismiss: @escaping () -> Void
    ) {
        self.pdfDocument = pdfDocument
        self.pdfCache = pdfCache
        self.initialPageIndex = initialPageIndex
        self.appearance = appearance
        self.strokes = strokes
        self.fills = fills
        self.shapes = shapes
        self.textLabels = textLabels
        self.placedImages = placedImages
        self.penPresets = penPresets
        self.sharpiePresets = sharpiePresets
        self.fillPresets = fillPresets
        self.shapePresets = shapePresets
        self.textPresets = textPresets
        self.onPageChange = onPageChange
        self.onDismiss = onDismiss
        _currentPage = State(initialValue: pdfDocument.clampedPageIndex(initialPageIndex))
    }

    private var pageCount: Int { max(pdfDocument.pageCount, 1) }

    var body: some View {
        let _ = renderTick
        ZStack {
            Color(red: 0.04, green: 0.04, blue: 0.05)
                .ignoresSafeArea()

            GeometryReader { geo in
                let size = geo.size
                ZStack {
                    Canvas { context, canvasSize in
                        context.withCGContext { cgCtx in
                            drawSlide(in: cgCtx, canvasSize: canvasSize)
                        }
                    }
                    .ignoresSafeArea()

                    // Edge tap zones for quick touch / click navigation
                    HStack(spacing: 0) {
                        Color.clear
                            .contentShape(Rectangle())
                            .frame(width: max(56, size.width * 0.14))
                            .onTapGesture {
                                goToPreviousPage()
                            }
                        Color.clear
                            .contentShape(Rectangle())
                            .onTapGesture {
                                bumpHUD()
                            }
                        Color.clear
                            .contentShape(Rectangle())
                            .frame(width: max(56, size.width * 0.14))
                            .onTapGesture {
                                goToNextPage()
                            }
                    }
                }
                .onAppear {
                    viewportSize = size
                    requestCurrentAndAdjacentTiles(for: size)
                }
                .onChange(of: size) { _, newSize in
                    viewportSize = newSize
                    requestCurrentAndAdjacentTiles(for: newSize)
                }
                .gesture(
                    DragGesture(minimumDistance: 36)
                        .onEnded { value in
                            if value.translation.width < -50 {
                                goToNextPage()
                            } else if value.translation.width > 50 {
                                goToPreviousPage()
                            }
                        }
                )
            }

            // Auto-hiding minimal bottom HUD
            VStack {
                Spacer()
                if hudVisible {
                    bottomHUD
                        .padding(.bottom, 26)
                        .transition(.opacity.combined(with: .move(edge: .bottom)))
                }
            }
            .animation(.easeInOut(duration: 0.22), value: hudVisible)
        }
        .onContinuousHover { phase in
            if case .active = phase {
                bumpHUD()
            }
        }
        .focusable()
        .focused($isFocused)
        .focusEffectDisabled()
        .onAppear {
            isFocused = true
            bumpHUD()
        }
        .onDisappear {
            hudHideTask?.cancel()
        }
        .onChange(of: currentPage) { _, newPage in
            onPageChange?(newPage)
            requestCurrentAndAdjacentTiles(for: viewportSize)
        }
        .onKeyPress(.leftArrow) {
            goToPreviousPage()
            return .handled
        }
        .onKeyPress(.upArrow) {
            goToPreviousPage()
            return .handled
        }
        .onKeyPress(.rightArrow) {
            goToNextPage()
            return .handled
        }
        .onKeyPress(.downArrow) {
            goToNextPage()
            return .handled
        }
        .onKeyPress(.space) {
            goToNextPage()
            return .handled
        }
        .onKeyPress(.escape) {
            onDismiss()
            return .handled
        }
    }

    private var bottomHUD: some View {
        HStack(spacing: 12) {
            Button(action: goToPreviousPage) {
                Image(systemName: "chevron.left")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundColor(currentPage > 0 ? .white : .white.opacity(0.32))
                    .frame(width: 32, height: 32)
                    .background(Color.white.opacity(currentPage > 0 ? 0.12 : 0.04))
                    .clipShape(Circle())
            }
            .buttonStyle(.plain)
            .disabled(currentPage <= 0)
            .help("Previous Page (←)")
            .pointingHand()

            VStack(spacing: 3) {
                Text("Page \(currentPage + 1) / \(pageCount)")
                    .font(.system(size: 13, weight: .semibold).monospacedDigit())
                    .foregroundColor(.white)

                // Thin progress track
                GeometryReader { barGeo in
                    let progress = CGFloat(currentPage + 1) / CGFloat(max(pageCount, 1))
                    ZStack(alignment: .leading) {
                        Capsule().fill(Color.white.opacity(0.2))
                        Capsule().fill(Color.accentColor)
                            .frame(width: max(6, barGeo.size.width * progress))
                    }
                }
                .frame(width: 96, height: 3)
            }
            .padding(.horizontal, 6)

            Button(action: goToNextPage) {
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundColor(currentPage + 1 < pageCount ? .white : .white.opacity(0.32))
                    .frame(width: 32, height: 32)
                    .background(Color.white.opacity(currentPage + 1 < pageCount ? 0.12 : 0.04))
                    .clipShape(Circle())
            }
            .buttonStyle(.plain)
            .disabled(currentPage + 1 >= pageCount)
            .help("Next Page (→ / Space)")
            .pointingHand()

            Rectangle()
                .fill(Color.white.opacity(0.2))
                .frame(width: 1, height: 18)

            Button(action: onDismiss) {
                HStack(spacing: 5) {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .bold))
                    Text("Exit")
                        .font(.system(size: 12, weight: .semibold))
                }
                .foregroundColor(.white)
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(Color.white.opacity(0.14))
                .clipShape(Capsule())
            }
            .buttonStyle(.plain)
            .help("Exit Slideshow (Esc)")
            .pointingHand()
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(
            Capsule()
                .fill(Color(red: 0.11, green: 0.11, blue: 0.13).opacity(0.86))
                .overlay(
                    Capsule()
                        .stroke(Color.white.opacity(0.16), lineWidth: 1)
                )
        )
        .shadow(color: .black.opacity(0.55), radius: 20, y: 10)
    }

    private func goToPreviousPage() {
        guard currentPage > 0 else { return }
        currentPage -= 1
        bumpHUD()
    }

    private func goToNextPage() {
        guard currentPage + 1 < pageCount else { return }
        currentPage += 1
        bumpHUD()
    }

    private func bumpHUD() {
        hudVisible = true
        hudHideTask?.cancel()
        hudHideTask = Task {
            try? await Task.sleep(nanoseconds: 2_800_000_000)
            guard !Task.isCancelled else { return }
            hudVisible = false
        }
    }

    private func fittedPageScaleAndRect(for canvasSize: CGSize) -> (scale: CGFloat, drawRect: CGRect, pageRect: CGRect) {
        let pageRect = pdfDocument.pageRect(at: currentPage)
        guard !pageRect.isEmpty, canvasSize.width > 0, canvasSize.height > 0 else {
            return (1.0, .zero, pageRect)
        }
        let padX: CGFloat = min(36, canvasSize.width * 0.05)
        let padY: CGFloat = min(44, canvasSize.height * 0.06)
        let availW = max(canvasSize.width - padX * 2, 40)
        let availH = max(canvasSize.height - padY * 2, 40)
        let sc = min(availW / pageRect.width, availH / pageRect.height)
        let drawW = pageRect.width * sc
        let drawH = pageRect.height * sc
        let drawRect = CGRect(
            x: (canvasSize.width - drawW) * 0.5,
            y: (canvasSize.height - drawH) * 0.5,
            width: drawW,
            height: drawH
        )
        return (sc, drawRect, pageRect)
    }

    private func requestCurrentAndAdjacentTiles(for size: CGSize) {
        guard let cache = pdfCache, size.width > 0, size.height > 0 else { return }
        let (sc, _, _) = fittedPageScaleAndRect(for: size)
        let targetScale = max(sc, 1.0)
        cache.requestRender(
            pageIndex: currentPage,
            targetScale: targetScale,
            displayScale: displayScale,
            appearance: appearance
        ) {
            renderTick &+= 1
        }
        cache.prefetchAdjacentPages(
            around: [currentPage],
            targetScale: targetScale,
            displayScale: displayScale,
            appearance: appearance
        )
    }

    private func drawSlide(in ctx: CGContext, canvasSize: CGSize) {
        let (scale, drawRect, pageRect) = fittedPageScaleAndRect(for: canvasSize)
        guard !drawRect.isEmpty, !pageRect.isEmpty else { return }

        // 1. Page drop shadow + paper sheet
        ctx.saveGState()
        ctx.setShadow(
            offset: CGSize(width: 0, height: 10),
            blur: 32,
            color: CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0.65)
        )
        ctx.setFillColor(PDFCanvasRenderer.pagePaperCGColor(for: appearance))
        ctx.fill(drawRect)
        ctx.restoreGState()

        // 2. Crisp PDF page bitmap
        let tile = pdfCache?.bestCachedTile(for: currentPage, targetScale: max(scale, 1.0), appearance: appearance)
        if let tile {
            ctx.saveGState()
            ctx.clip(to: drawRect)
            ctx.translateBy(x: drawRect.minX, y: drawRect.maxY)
            ctx.scaleBy(x: 1, y: -1)
            ctx.interpolationQuality = .high
            ctx.draw(tile.image, in: CGRect(origin: .zero, size: drawRect.size))
            ctx.restoreGState()
        }

        if appearance == .dim {
            ctx.saveGState()
            ctx.setFillColor(CGColor(red: 0.14, green: 0.12, blue: 0.10, alpha: 0.13))
            ctx.fill(drawRect)
            ctx.restoreGState()
        }

        // 3. Annotations transformed from canvas pageRect into drawRect
        ctx.saveGState()
        ctx.clip(to: drawRect)
        ctx.translateBy(x: drawRect.minX, y: drawRect.minY)
        ctx.scaleBy(x: scale, y: scale)
        ctx.translateBy(x: -pageRect.minX, y: -pageRect.minY)

        let isSmartInvert = (appearance == .smartInvert)
        let pageBg = PDFCanvasRenderer.pagePaperCGColor(for: appearance)
        let resolvedFillPresets = fillPresets.isEmpty ? penPresets : fillPresets
        let resolvedShapePresets = shapePresets.isEmpty ? penPresets : shapePresets
        let resolvedTextPresets = textPresets.isEmpty ? penPresets : textPresets

        // Phase 1 text markups (highlight / underline / strikethrough)
        for markup in pdfDocument.textMarkups where markup.pageIndex == currentPage {
            let colorCG = CGColor(
                srgbRed: CGFloat(markup.color.r),
                green: CGFloat(markup.color.g),
                blue: CGFloat(markup.color.b),
                alpha: CGFloat(markup.kind == .highlight ? (isSmartInvert ? 0.34 : 0.38) : max(markup.color.a, 0.9))
            )
            ctx.saveGState()
            if markup.kind == .highlight && !isSmartInvert {
                ctx.setBlendMode(.multiply)
            }
            for normRect in markup.rects {
                let r = normRect.toCanvasRect(in: pageRect)
                switch markup.kind {
                case .highlight:
                    ctx.setFillColor(colorCG)
                    ctx.fill(r)
                case .underline:
                    ctx.setStrokeColor(colorCG)
                    ctx.setLineWidth(max(1.2, r.height * 0.10))
                    ctx.move(to: CGPoint(x: r.minX, y: r.maxY - 1))
                    ctx.addLine(to: CGPoint(x: r.maxX, y: r.maxY - 1))
                    ctx.strokePath()
                case .strikethrough:
                    ctx.setStrokeColor(colorCG)
                    ctx.setLineWidth(max(1.2, r.height * 0.10))
                    ctx.move(to: CGPoint(x: r.minX, y: r.midY))
                    ctx.addLine(to: CGPoint(x: r.maxX, y: r.midY))
                    ctx.strokePath()
                }
            }
            ctx.restoreGState()
        }

        // Placed images
        for img in placedImages where img.rotatedBoundingBox().intersects(pageRect) {
            StrokeRenderer.drawPlacedImage(img, in: ctx, isDarkMode: isSmartInvert)
        }

        // Fills
        for fill in fills {
            let box = fill.boundingBox()
            if !box.isNull, box.intersects(pageRect) {
                StrokeRenderer.drawFill(fill, in: ctx, fillPresets: resolvedFillPresets)
            }
        }

        // Shapes
        for shape in shapes where shape.rotatedBoundingBox().intersects(pageRect) {
            StrokeRenderer.drawShape(shape, in: ctx, shapePresets: resolvedShapePresets, canvasBackgroundColor: pageBg)
        }

        // Ink & Sharpie strokes
        for stroke in strokes where !stroke.isEraser && GeometryEngine.strokeBounds(stroke).intersects(pageRect) {
            StrokeRenderer.drawStroke(
                stroke,
                in: ctx,
                penPresets: penPresets,
                sharpiePresets: sharpiePresets,
                isDarkMode: isSmartInvert,
                pdfPageAppearance: appearance
            )
        }

        // Text labels
        for label in textLabels where !label.text.isEmpty && label.rotatedBoundingBox().intersects(pageRect) {
            StrokeRenderer.drawTextLabel(label, in: ctx, textPresets: resolvedTextPresets, isDarkMode: isSmartInvert)
        }

        // Phase 2 Markup Overlays (Loupes -> Sticky Notes -> Opaque Redactions)
        PDFMarkupCanvasRenderer.drawLoupes(
            pdfDocument.loupes,
            forPage: currentPage,
            pageRect: pageRect,
            pageImage: tile?.image,
            in: ctx
        )
        PDFMarkupCanvasRenderer.drawStickyNotes(
            pdfDocument.stickyNotes,
            forPage: currentPage,
            pageRect: pageRect,
            in: ctx
        )
        PDFMarkupCanvasRenderer.drawRedactions(
            pdfDocument.redactions,
            forPage: currentPage,
            pageRect: pageRect,
            isPreview: false,
            in: ctx
        )

        ctx.restoreGState()
    }
}
