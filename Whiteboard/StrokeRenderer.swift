import CoreGraphics
import ImageIO
import PDFKit
import SwiftUI
import UniformTypeIdentifiers
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// Shared Core Graphics rendering for exports (PNG/PDF) and board thumbnails so
/// exported output matches the live canvas (Catmull-Rom smoothing, theme presets,
/// Sharpie glow/core, and placed images on both iOS and macOS).
enum StrokeRenderer {

    static func cgColor(from color: Color) -> CGColor {
        #if os(iOS)
        return UIColor(color).cgColor
        #else
        return NSColor(color).usingColorSpace(.sRGB)?.cgColor ?? CGColor(gray: 0, alpha: 1)
        #endif
    }

    static func resolveDisplayColor(
        for stroke: Stroke,
        penPresets: [Color],
        sharpiePresets: [Color]
    ) -> Color {
        if stroke.presetIndex >= 0 {
            if stroke.isSharpie {
                if stroke.presetIndex < sharpiePresets.count {
                    return sharpiePresets[stroke.presetIndex]
                }
            } else if stroke.presetIndex < penPresets.count {
                return penPresets[stroke.presetIndex]
            }
        }
        return stroke.color.color
    }

    static func resolveFillColor(for fill: FillShape, fillPresets: [Color]) -> Color {
        let base: Color
        if fill.presetIndex >= 0, fill.presetIndex < fillPresets.count {
            base = fillPresets[fill.presetIndex]
        } else {
            base = fill.color.color
        }
        return base.opacity(fill.opacity)
    }

    static func resolveShapeColor(for shape: CanvasShape, shapePresets: [Color]) -> Color {
        if shape.presetIndex >= 0, shape.presetIndex < shapePresets.count {
            return shapePresets[shape.presetIndex]
        }
        return shape.color.color
    }

    static func resolveTextColor(for label: TextLabel, textPresets: [Color]) -> Color {
        if label.presetIndex >= 0, label.presetIndex < textPresets.count {
            return textPresets[label.presetIndex]
        }
        return label.color.color
    }

    static func canvasBackgroundCGColor(isDarkMode: Bool, isWarmPaper: Bool = false) -> CGColor {
        if isDarkMode {
            return CGColor(gray: 0, alpha: 1)
        } else if isWarmPaper {
            return CGColor(red: 250.0 / 255.0, green: 245.0 / 255.0, blue: 235.0 / 255.0, alpha: 1)
        } else {
            return CGColor(gray: 1, alpha: 1)
        }
    }

    static func drawShape(
        _ shape: CanvasShape,
        in ctx: CGContext,
        shapePresets: [Color],
        canvasBackgroundColor: CGColor? = nil
    ) {
        let color = resolveShapeColor(for: shape, shapePresets: shapePresets)
        let strokeCG = cgColor(from: color)

        if shape.kind.isLineLike {
            let shaft = shape.makeShaftCGPath()
            guard !shaft.isEmpty else { return }
            ctx.saveGState()
            ctx.setBlendMode(.normal)
            ctx.setStrokeColor(strokeCG)
            ctx.setFillColor(strokeCG)
            ctx.setLineWidth(shape.lineWidth)
            ctx.setLineCap(.round)
            ctx.setLineJoin(.round)

            let dash = shape.strokeDash.dashLengths(lineWidth: shape.lineWidth)
            if !dash.isEmpty {
                ctx.setLineDash(phase: 0, lengths: dash)
            }
            ctx.addPath(shaft)
            ctx.strokePath()

            if !dash.isEmpty {
                ctx.setLineDash(phase: 0, lengths: [])
            }
            let heads = shape.makeArrowheadPaths()
            if !heads.filled.isEmpty {
                ctx.addPath(heads.filled)
                ctx.fillPath()
                ctx.setLineWidth(max(1, shape.lineWidth * 0.5))
                ctx.addPath(heads.filled)
                ctx.strokePath()
                ctx.setLineWidth(shape.lineWidth)
            }
            if !heads.stroked.isEmpty {
                ctx.addPath(heads.stroked)
                ctx.strokePath()
            }
            ctx.restoreGState()
        } else {
            let path = shape.makeShaftCGPath()
            guard !path.isEmpty else { return }
            ctx.saveGState()
            ctx.setBlendMode(.normal)
            if shape.isFilled {
                ctx.setFillColor(cgColor(from: color.opacity(0.20)))
                ctx.addPath(path)
                ctx.fillPath()
            }
            ctx.setStrokeColor(strokeCG)
            ctx.setLineWidth(shape.lineWidth)
            ctx.setLineCap(.round)
            ctx.setLineJoin(.round)
            ctx.addPath(path)
            ctx.strokePath()
            ctx.restoreGState()
        }

        if let rawLabel = shape.label?.trimmingCharacters(in: .whitespacesAndNewlines), !rawLabel.isEmpty {
            drawShapeLabel(rawLabel, for: shape, color: color, in: ctx, canvasBackgroundColor: canvasBackgroundColor)
        }
    }

    private static func drawShapeLabel(
        _ text: String,
        for shape: CanvasShape,
        color: Color,
        in ctx: CGContext,
        canvasBackgroundColor: CGColor?
    ) {
        let anchor = shape.labelAnchorPoint()
        let fontSize: CGFloat = 14
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = .center
        paragraph.lineBreakMode = .byWordWrapping

        #if os(iOS)
        let baseFont = UIFont.systemFont(ofSize: fontSize, weight: .medium)
        let font: UIFont = {
            if let desc = baseFont.fontDescriptor.withDesign(.rounded) {
                return UIFont(descriptor: desc, size: fontSize)
            }
            return baseFont
        }()
        let fgColor = UIColor(color)
        #else
        let baseFont = NSFont.systemFont(ofSize: fontSize, weight: .medium)
        let font: NSFont = {
            if let desc = baseFont.fontDescriptor.withDesign(.rounded) {
                return NSFont(descriptor: desc, size: fontSize) ?? baseFont
            }
            return baseFont
        }()
        let fgColor = NSColor(color)
        #endif

        let attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: fgColor,
            .paragraphStyle: paragraph,
        ]
        let attrStr = NSAttributedString(string: text, attributes: attrs)

        ctx.saveGState()
        ctx.setBlendMode(.normal)
        ctx.translateBy(x: anchor.x, y: anchor.y)
        if !shape.kind.isLineLike && shape.rotation != 0 {
            ctx.rotate(by: shape.cgRotation)
        }

        if shape.kind.isLineLike {
            let maxW: CGFloat = 220
            let bounds = attrStr.boundingRect(
                with: CGSize(width: maxW, height: 1000),
                options: [.usesLineFragmentOrigin, .usesFontLeading],
                context: nil
            )
            let textW = ceil(bounds.width)
            let textH = ceil(bounds.height)
            let padX: CGFloat = 6
            let padY: CGFloat = 3
            let pillRect = CGRect(
                x: -textW / 2 - padX,
                y: -textH / 2 - padY,
                width: textW + padX * 2,
                height: textH + padY * 2
            )
            let pillPath = CGPath(roundedRect: pillRect, cornerWidth: 5, cornerHeight: 5, transform: nil)
            ctx.setFillColor(canvasBackgroundColor ?? CGColor(gray: 1, alpha: 1))
            ctx.addPath(pillPath)
            ctx.fillPath()

            let drawRect = CGRect(x: -textW / 2 - 1, y: -textH / 2, width: textW + 2, height: textH + 2)
            #if os(iOS)
            UIGraphicsPushContext(ctx)
            attrStr.draw(in: drawRect)
            UIGraphicsPopContext()
            #else
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
            attrStr.draw(in: drawRect)
            NSGraphicsContext.restoreGraphicsState()
            #endif
        } else {
            let r = shape.rect
            let widthFactor: CGFloat = shape.kind == .rectangle ? 0.86 : 0.68
            let maxW = max(36, r.width * widthFactor)
            let bounds = attrStr.boundingRect(
                with: CGSize(width: maxW, height: 1000),
                options: [.usesLineFragmentOrigin, .usesFontLeading],
                context: nil
            )
            let textH = ceil(bounds.height)
            let yOffset: CGFloat = shape.kind == .triangle ? r.height * 0.12 : 0
            let drawRect = CGRect(x: -maxW / 2, y: -textH / 2 + yOffset, width: maxW, height: textH + 2)
            #if os(iOS)
            UIGraphicsPushContext(ctx)
            attrStr.draw(in: drawRect)
            UIGraphicsPopContext()
            #else
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
            attrStr.draw(in: drawRect)
            NSGraphicsContext.restoreGraphicsState()
            #endif
        }

        ctx.restoreGState()
    }

    static func drawTextLabel(_ label: TextLabel, in ctx: CGContext, textPresets: [Color], isDarkMode: Bool = false) {
        guard !label.text.isEmpty else { return }
        let color = resolveTextColor(for: label, textPresets: textPresets)
        MarkdownTextEngine.drawTextLabel(label, in: ctx, color: color, textPresets: textPresets, isDarkMode: isDarkMode)
    }

    static func drawFill(_ fill: FillShape, in ctx: CGContext, fillPresets: [Color], cachedPath: CGPath? = nil) {
        let path = cachedPath ?? fill.makeCGPath()
        guard !path.isEmpty else { return }
        ctx.saveGState()
        ctx.setBlendMode(.normal)
        ctx.setFillColor(cgColor(from: resolveFillColor(for: fill, fillPresets: fillPresets)))
        ctx.addPath(path)
        ctx.fillPath(using: .evenOdd)
        ctx.restoreGState()
    }

    private static var featheredImageCache: [String: CGImage] = [:]

    /// Produces a soft 4-sided alpha-feathered `CGImage` so the image blends smoothly into any canvas background.
    static func featheredCGImage(from source: CGImage, cacheKey: String) -> CGImage {
        if let cached = featheredImageCache[cacheKey] {
            return cached
        }
        let maxDim = 1200
        let scaleDown = min(1.0, CGFloat(maxDim) / CGFloat(max(source.width, source.height, 1)))
        let w = max(2, Int((CGFloat(source.width) * scaleDown).rounded()))
        let h = max(2, Int((CGFloat(source.height) * scaleDown).rounded()))
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: w,
            height: h,
            bitsPerComponent: 8,
            bytesPerRow: w * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return source }

        let fullRect = CGRect(x: 0, y: 0, width: w, height: h)
        ctx.draw(source, in: fullRect)

        // Apply 4 smooth edge fade gradients with .destinationOut so all 4 edges feather to transparent
        let feather = min(max(CGFloat(min(w, h)) * 0.12, 8), 48)
        let colors = [
            CGColor(gray: 0, alpha: 1),
            CGColor(gray: 0, alpha: 0.45),
            CGColor(gray: 0, alpha: 0),
        ] as CFArray
        let locations: [CGFloat] = [0.0, 0.45, 1.0]
        if let grad = CGGradient(colorsSpace: colorSpace, colors: colors, locations: locations) {
            ctx.setBlendMode(.destinationOut)
            // Bottom edge (y=0 in CG coords)
            ctx.saveGState()
            ctx.clip(to: CGRect(x: 0, y: 0, width: CGFloat(w), height: feather))
            ctx.drawLinearGradient(grad, start: CGPoint(x: 0, y: 0), end: CGPoint(x: 0, y: feather), options: [])
            ctx.restoreGState()
            // Top edge (y=h in CG coords)
            ctx.saveGState()
            ctx.clip(to: CGRect(x: 0, y: CGFloat(h) - feather, width: CGFloat(w), height: feather))
            ctx.drawLinearGradient(grad, start: CGPoint(x: 0, y: CGFloat(h)), end: CGPoint(x: 0, y: CGFloat(h) - feather), options: [])
            ctx.restoreGState()
            // Left edge
            ctx.saveGState()
            ctx.clip(to: CGRect(x: 0, y: 0, width: feather, height: CGFloat(h)))
            ctx.drawLinearGradient(grad, start: CGPoint(x: 0, y: 0), end: CGPoint(x: feather, y: 0), options: [])
            ctx.restoreGState()
            // Right edge
            ctx.saveGState()
            ctx.clip(to: CGRect(x: CGFloat(w) - feather, y: 0, width: feather, height: CGFloat(h)))
            ctx.drawLinearGradient(grad, start: CGPoint(x: CGFloat(w), y: 0), end: CGPoint(x: CGFloat(w) - feather, y: 0), options: [])
            ctx.restoreGState()
        }

        guard let out = ctx.makeImage() else { return source }
        if featheredImageCache.count > 48 {
            featheredImageCache.removeAll()
        }
        featheredImageCache[cacheKey] = out
        return out
    }

    static func drawPlacedImage(
        _ img: PlacedImage,
        in ctx: CGContext,
        cachedImage: PlatformImage? = nil,
        isDarkMode: Bool = false
    ) {
        let rect = CGRect(origin: img.cgPosition, size: img.cgSize)
        guard rect.width > 0, rect.height > 0 else { return }

        let cgImage: CGImage?
        #if os(iOS)
        let uiImage = cachedImage ?? UIImage(data: img.imageData)
        cgImage = uiImage?.cgImage
        #else
        let nsImage = cachedImage ?? NSImage(data: img.imageData)
        var proposed = NSRect(origin: .zero, size: rect.size)
        cgImage = nsImage?.cgImage(forProposedRect: &proposed, context: nil, hints: nil)
        #endif

        guard let rawCGImage = cgImage else { return }
        let drawImage: CGImage = img.blurEdges
            ? featheredCGImage(from: rawCGImage, cacheKey: "\(img.id.uuidString)-\(rawCGImage.width)x\(rawCGImage.height)")
            : rawCGImage

        ctx.saveGState()
        ctx.setBlendMode(.normal)
        ctx.translateBy(x: rect.midX, y: rect.midY)
        if img.rotation != 0 {
            ctx.rotate(by: img.cgRotation)
        }

        // Draw image (CGImage is y-up, canvas is y-down)
        ctx.saveGState()
        ctx.scaleBy(x: 1, y: -1)
        ctx.draw(drawImage, in: CGRect(x: -rect.width / 2, y: -rect.height / 2, width: rect.width, height: rect.height))
        ctx.restoreGState()

        // Optional 1pt theme-adaptive border (black in light mode, white in dark mode)
        if img.hasBorder {
            ctx.saveGState()
            let borderColor = isDarkMode ? CGColor(gray: 1, alpha: 1) : CGColor(gray: 0, alpha: 1)
            ctx.setStrokeColor(borderColor)
            ctx.setLineWidth(1.0)
            ctx.stroke(CGRect(x: -rect.width / 2, y: -rect.height / 2, width: rect.width, height: rect.height))
            ctx.restoreGState()
        }

        // Optional tiny monospace caption centered below the image
        if let rawCaption = img.caption?.trimmingCharacters(in: .whitespacesAndNewlines), !rawCaption.isEmpty {
            let captionFontSize: CGFloat = 10.5
            let font = MarkdownTextEngine.monospaceFont(size: captionFontSize, bold: false, italic: false)
            #if os(iOS)
            let captionColor = isDarkMode ? UIColor.white.withAlphaComponent(0.78) : UIColor.black.withAlphaComponent(0.75)
            UIGraphicsPushContext(ctx)
            #else
            let captionColor = isDarkMode ? NSColor.white.withAlphaComponent(0.78) : NSColor.black.withAlphaComponent(0.75)
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
            #endif
            let attrs: [NSAttributedString.Key: Any] = [
                .font: font,
                .foregroundColor: captionColor,
            ]
            let lines = rawCaption.split(separator: "\n", omittingEmptySubsequences: false)
            let lineH = captionFontSize * 1.32
            var y = rect.height / 2 + 5
            for lineSub in lines {
                let nsLine = String(lineSub) as NSString
                let sz = nsLine.size(withAttributes: attrs)
                nsLine.draw(at: CGPoint(x: -sz.width / 2, y: y), withAttributes: attrs)
                y += lineH
            }
            #if os(iOS)
            UIGraphicsPopContext()
            #else
            NSGraphicsContext.restoreGraphicsState()
            #endif
        }

        ctx.restoreGState()
    }

    static func drawStroke(
        _ stroke: Stroke,
        in ctx: CGContext,
        penPresets: [Color],
        sharpiePresets: [Color],
        isDarkMode: Bool,
        eraserWidthOverride: CGFloat? = nil,
        cachedPath: CGPath? = nil,
        pdfPageAppearance: PDFPageAppearance? = nil
    ) {
        guard let path = cachedPath ?? GeometryEngine.makeCGPath(for: stroke) else { return }

        ctx.saveGState()
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)

        if stroke.isEraser {
            ctx.setBlendMode(.clear)
            ctx.setLineWidth(eraserWidthOverride ?? stroke.lineWidth)
            ctx.addPath(path)
            ctx.strokePath()
        } else if stroke.isSharpie, let pdfApp = pdfPageAppearance {
            let highlightColor = resolveDisplayColor(for: stroke, penPresets: penPresets, sharpiePresets: sharpiePresets)
            let highlightWidth = max(stroke.lineWidth * 3.2, 10)
            if pdfApp == .smartInvert {
                ctx.setBlendMode(.normal)
                ctx.setStrokeColor(cgColor(from: highlightColor.opacity(0.35)))
            } else {
                ctx.setBlendMode(.multiply)
                ctx.setStrokeColor(cgColor(from: highlightColor.opacity(0.45)))
            }
            ctx.setLineWidth(highlightWidth)
            ctx.addPath(path)
            ctx.strokePath()
        } else if stroke.isSharpie {
            ctx.setBlendMode(.normal)
            let glowColor = resolveDisplayColor(for: stroke, penPresets: penPresets, sharpiePresets: sharpiePresets)
            ctx.setStrokeColor(cgColor(from: glowColor))
            ctx.setLineWidth(stroke.lineWidth + 3)
            ctx.addPath(path)
            ctx.strokePath()

            let baseColor = isDarkMode ? CGColor(gray: 0, alpha: 1) : CGColor(gray: 1, alpha: 1)
            ctx.setStrokeColor(baseColor)
            ctx.setLineWidth(stroke.lineWidth)
            ctx.addPath(path)
            ctx.strokePath()
        } else {
            ctx.setBlendMode(.normal)
            let color = resolveDisplayColor(for: stroke, penPresets: penPresets, sharpiePresets: sharpiePresets)
            ctx.setStrokeColor(cgColor(from: color))
            ctx.setLineWidth(stroke.lineWidth)
            ctx.addPath(path)
            ctx.strokePath()
        }

        ctx.restoreGState()
    }

    // MARK: - PNG Export

    static func pngData(
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        isDarkMode: Bool,
        size: CGSize,
        offset: CGPoint = .zero,
        scale: CGFloat = 3
    ) -> Data? {
        guard scale > 0, size.width > 0, size.height > 0 else { return nil }
        let w = Int((size.width * scale).rounded())
        let h = Int((size.height * scale).rounded())
        guard w > 0, h > 0, w <= 8192, h <= 8192 else { return nil }

        var pixels = [UInt8](repeating: 0, count: w * h * 4)
        guard let ctx = CGContext(
            data: &pixels, width: w, height: h,
            bitsPerComponent: 8, bytesPerRow: w * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }

        // Transparent background; flip Y to match canvas (y-down) coordinate space.
        ctx.translateBy(x: -offset.x * scale, y: CGFloat(h) + offset.y * scale)
        ctx.scaleBy(x: scale, y: -scale)

        for img in placedImages {
            drawPlacedImage(img, in: ctx, isDarkMode: isDarkMode)
        }
        let resolvedFillPresets = fillPresets.isEmpty ? penPresets : fillPresets
        let resolvedShapePresets = shapePresets.isEmpty ? penPresets : shapePresets
        let resolvedTextPresets = textPresets.isEmpty ? penPresets : textPresets
        for f in fills {
            drawFill(f, in: ctx, fillPresets: resolvedFillPresets)
        }
        let pngBg = canvasBackgroundCGColor(isDarkMode: isDarkMode, isWarmPaper: false)
        for sh in shapes {
            drawShape(sh, in: ctx, shapePresets: resolvedShapePresets, canvasBackgroundColor: pngBg)
        }
        for s in strokes {
            drawStroke(s, in: ctx, penPresets: penPresets, sharpiePresets: sharpiePresets, isDarkMode: isDarkMode)
        }
        for lbl in textLabels {
            drawTextLabel(lbl, in: ctx, textPresets: resolvedTextPresets, isDarkMode: isDarkMode)
        }

        guard let image = ctx.makeImage(),
              let cfData = CFDataCreateMutable(nil, 0),
              let dest = CGImageDestinationCreateWithData(cfData, UTType.png.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(dest, image, nil)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return cfData as Data
    }

    // MARK: - JPEG Export

    static func jpegData(
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        isDarkMode: Bool,
        isWarmPaper: Bool = false,
        size: CGSize,
        offset: CGPoint = .zero,
        scale: CGFloat = 3,
        quality: CGFloat = 0.92
    ) -> Data? {
        guard scale > 0, size.width > 0, size.height > 0 else { return nil }
        let w = Int((size.width * scale).rounded())
        let h = Int((size.height * scale).rounded())
        guard w > 0, h > 0, w <= 8192, h <= 8192 else { return nil }

        var pixels = [UInt8](repeating: 0, count: w * h * 4)
        guard let ctx = CGContext(
            data: &pixels, width: w, height: h,
            bitsPerComponent: 8, bytesPerRow: w * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }

        // Fill solid opaque background matching Export Theme settings (theme color or pure white).
        let bgColor = canvasBackgroundCGColor(isDarkMode: isDarkMode, isWarmPaper: isWarmPaper)
        ctx.setFillColor(bgColor)
        ctx.fill(CGRect(x: 0, y: 0, width: CGFloat(w), height: CGFloat(h)))

        // Composite canvas artwork in a transparency layer so any eraser strokes (.clear) never punch through the background.
        ctx.beginTransparencyLayer(auxiliaryInfo: nil)
        ctx.translateBy(x: -offset.x * scale, y: CGFloat(h) + offset.y * scale)
        ctx.scaleBy(x: scale, y: -scale)

        for img in placedImages {
            drawPlacedImage(img, in: ctx, isDarkMode: isDarkMode)
        }
        let resolvedFillPresets = fillPresets.isEmpty ? penPresets : fillPresets
        let resolvedShapePresets = shapePresets.isEmpty ? penPresets : shapePresets
        let resolvedTextPresets = textPresets.isEmpty ? penPresets : textPresets
        for f in fills {
            drawFill(f, in: ctx, fillPresets: resolvedFillPresets)
        }
        for sh in shapes {
            drawShape(sh, in: ctx, shapePresets: resolvedShapePresets, canvasBackgroundColor: bgColor)
        }
        for s in strokes {
            drawStroke(s, in: ctx, penPresets: penPresets, sharpiePresets: sharpiePresets, isDarkMode: isDarkMode)
        }
        for lbl in textLabels {
            drawTextLabel(lbl, in: ctx, textPresets: resolvedTextPresets, isDarkMode: isDarkMode)
        }
        ctx.endTransparencyLayer()

        guard let image = ctx.makeImage(),
              let cfData = CFDataCreateMutable(nil, 0),
              let dest = CGImageDestinationCreateWithData(cfData, UTType.jpeg.identifier as CFString, 1, nil) else {
            return nil
        }
        let options = [kCGImageDestinationLossyCompressionQuality: min(max(quality, 0.1), 1.0)] as CFDictionary
        CGImageDestinationAddImage(dest, image, options)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return cfData as Data
    }

    // MARK: - PDF Export

    static func pdfData(
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        isDarkMode: Bool,
        isWarmPaper: Bool = false,
        size: CGSize,
        offset: CGPoint = .zero
    ) -> Data? {
        guard size.width > 0, size.height > 0 else { return nil }
        var mediaBox = CGRect(origin: .zero, size: size)
        guard let cfData = CFDataCreateMutable(nil, 0),
              let consumer = CGDataConsumer(data: cfData),
              let pdf = CGContext(consumer: consumer, mediaBox: &mediaBox, nil) else {
            return nil
        }

        pdf.beginPDFPage(nil)
        if isDarkMode {
            pdf.setFillColor(CGColor(gray: 0, alpha: 1))
        } else if isWarmPaper {
            pdf.setFillColor(CGColor(red: 250.0 / 255.0, green: 245.0 / 255.0, blue: 235.0 / 255.0, alpha: 1))
        } else {
            pdf.setFillColor(CGColor(gray: 1, alpha: 1))
        }
        pdf.fill(CGRect(origin: .zero, size: size))
        pdf.translateBy(x: -offset.x, y: size.height + offset.y)
        pdf.scaleBy(x: 1, y: -1)

        for img in placedImages {
            drawPlacedImage(img, in: pdf, isDarkMode: isDarkMode)
        }
        let resolvedFillPresets = fillPresets.isEmpty ? penPresets : fillPresets
        let resolvedShapePresets = shapePresets.isEmpty ? penPresets : shapePresets
        let resolvedTextPresets = textPresets.isEmpty ? penPresets : textPresets
        for f in fills {
            drawFill(f, in: pdf, fillPresets: resolvedFillPresets)
        }
        let pdfBg = canvasBackgroundCGColor(isDarkMode: isDarkMode, isWarmPaper: isWarmPaper)
        for sh in shapes {
            drawShape(sh, in: pdf, shapePresets: resolvedShapePresets, canvasBackgroundColor: pdfBg)
        }
        for s in strokes {
            drawStroke(s, in: pdf, penPresets: penPresets, sharpiePresets: sharpiePresets, isDarkMode: isDarkMode)
        }
        for lbl in textLabels {
            drawTextLabel(lbl, in: pdf, textPresets: resolvedTextPresets, isDarkMode: isDarkMode)
        }
        pdf.endPDFPage()
        pdf.closePDF()
        return cfData as Data
    }

    /// Exports each `CanvasScene` as its own PDF page (1200×900 4:3 slide deck).
    static func renderScenesPDFData(
        scenes: [CanvasScene],
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        isDarkMode: Bool,
        isWarmPaper: Bool = false
    ) -> Data? {
        guard !scenes.isEmpty else { return nil }
        let pageSize = CGSize(width: 1200, height: 900)
        var mediaBox = CGRect(origin: .zero, size: pageSize)
        guard let cfData = CFDataCreateMutable(nil, 0),
              let consumer = CGDataConsumer(data: cfData),
              let pdf = CGContext(consumer: consumer, mediaBox: &mediaBox, nil) else {
            return nil
        }

        let resolvedFillPresets = fillPresets.isEmpty ? penPresets : fillPresets
        let resolvedShapePresets = shapePresets.isEmpty ? penPresets : shapePresets
        let resolvedTextPresets = textPresets.isEmpty ? penPresets : textPresets
        for scene in scenes {
            pdf.beginPDFPage(nil)
            pdf.saveGState()
            if isDarkMode {
                pdf.setFillColor(CGColor(gray: 0, alpha: 1))
            } else if isWarmPaper {
                pdf.setFillColor(CGColor(red: 250.0 / 255.0, green: 245.0 / 255.0, blue: 235.0 / 255.0, alpha: 1))
            } else {
                pdf.setFillColor(CGColor(gray: 1, alpha: 1))
            }
            pdf.fill(CGRect(origin: .zero, size: pageSize))

            pdf.translateBy(x: 0, y: pageSize.height)
            pdf.scaleBy(x: 1, y: -1)
            let s = min(max(scene.cgScale, 0.3), 5.0)
            pdf.translateBy(
                x: pageSize.width / 2 - scene.center.x * s,
                y: pageSize.height / 2 - scene.center.y * s
            )
            pdf.scaleBy(x: s, y: s)

            for img in placedImages { drawPlacedImage(img, in: pdf, isDarkMode: isDarkMode) }
            for f in fills { drawFill(f, in: pdf, fillPresets: resolvedFillPresets) }
            let sceneBg = canvasBackgroundCGColor(isDarkMode: isDarkMode, isWarmPaper: isWarmPaper)
            for sh in shapes { drawShape(sh, in: pdf, shapePresets: resolvedShapePresets, canvasBackgroundColor: sceneBg) }
            for st in strokes {
                drawStroke(st, in: pdf, penPresets: penPresets, sharpiePresets: sharpiePresets, isDarkMode: isDarkMode)
            }
            for lbl in textLabels { drawTextLabel(lbl, in: pdf, textPresets: resolvedTextPresets, isDarkMode: isDarkMode) }
            pdf.restoreGState()
            pdf.endPDFPage()
        }

        pdf.closePDF()
        return cfData as Data
    }

    /// Renders a mini preview thumbnail of a specific `CanvasScene` viewport (used lazily in Scenes popover).
    static func renderSceneThumbnail(
        scene: CanvasScene,
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        isDarkMode: Bool,
        isWarmPaper: Bool = false,
        size: CGSize = CGSize(width: 96, height: 72)
    ) -> PlatformImage? {
        let w = Int(size.width.rounded()), h = Int(size.height.rounded())
        guard w > 0, h > 0 else { return nil }
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: w,
            height: h,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }

        ctx.translateBy(x: 0, y: CGFloat(h))
        ctx.scaleBy(x: 1, y: -1)
        if isDarkMode {
            ctx.setFillColor(CGColor(red: 0.08, green: 0.08, blue: 0.09, alpha: 1))
        } else if isWarmPaper {
            ctx.setFillColor(CGColor(red: 250.0 / 255.0, green: 245.0 / 255.0, blue: 235.0 / 255.0, alpha: 1))
        } else {
            ctx.setFillColor(CGColor(gray: 1, alpha: 1))
        }
        ctx.fill(CGRect(origin: .zero, size: size))

        let refScale = (size.width / 1000.0) * min(max(scene.cgScale, 0.3), 5.0)
        ctx.translateBy(
            x: size.width / 2 - scene.center.x * refScale,
            y: size.height / 2 - scene.center.y * refScale
        )
        ctx.scaleBy(x: refScale, y: refScale)

        let resolvedFillPresets = fillPresets.isEmpty ? penPresets : fillPresets
        let resolvedShapePresets = shapePresets.isEmpty ? penPresets : shapePresets
        let resolvedTextPresets = textPresets.isEmpty ? penPresets : textPresets
        for img in placedImages { drawPlacedImage(img, in: ctx, isDarkMode: isDarkMode) }
        for f in fills { drawFill(f, in: ctx, fillPresets: resolvedFillPresets) }
        let thumbSceneBg = isDarkMode
            ? CGColor(red: 0.08, green: 0.08, blue: 0.09, alpha: 1)
            : canvasBackgroundCGColor(isDarkMode: false, isWarmPaper: isWarmPaper)
        for sh in shapes { drawShape(sh, in: ctx, shapePresets: resolvedShapePresets, canvasBackgroundColor: thumbSceneBg) }
        for st in strokes {
            drawStroke(st, in: ctx, penPresets: penPresets, sharpiePresets: sharpiePresets, isDarkMode: isDarkMode)
        }
        for lbl in textLabels { drawTextLabel(lbl, in: ctx, textPresets: resolvedTextPresets, isDarkMode: isDarkMode) }

        guard let cgImg = ctx.makeImage() else { return nil }
        #if os(iOS)
        return UIImage(cgImage: cgImg)
        #else
        return NSImage(cgImage: cgImg, size: size)
        #endif
    }

    // MARK: - Lossless Annotated PDF Export

    /// Losslessly re-exports a PDF Tissue while keeping file size minimal:
    /// - Untouched pages are preserved verbatim in the original `PDFKit.PDFDocument` (no re-encoding,
    ///   retaining original compressed streams, shared fonts, hyperlinks, and Table of Contents).
    /// - Only pages that actually have user annotations are stamped with clipped vector annotations
    ///   (with light 0.4pt RDP stroke simplification so 120–240Hz ink stays compact).
    static func annotatedPDFData(
        pdfDocument: PDFCanvasDocument,
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = []
    ) -> Data? {
        let kitDoc = PDFCanvasCache.openUnlockedPDFKitDocument(from: pdfDocument.pdfData)
        let cgDoc = PDFCanvasCache.openUnlockedCGPDFDocument(from: pdfDocument.pdfData)
        let totalPages = kitDoc?.pageCount ?? cgDoc?.numberOfPages ?? 0
        guard totalPages > 0 else {
            return nil
        }

        let resolvedFillPresets = fillPresets.isEmpty ? penPresets : fillPresets
        let resolvedShapePresets = shapePresets.isEmpty ? penPresets : shapePresets
        let resolvedTextPresets = textPresets.isEmpty ? penPresets : textPresets
        let whiteBg = CGColor(gray: 1.0, alpha: 1.0)

        func simplifyForExport(_ stroke: Stroke) -> Stroke {
            guard stroke.points.count > 4 else { return stroke }
            var copy = stroke
            copy.points = GeometryEngine.simplifyRDP(stroke.points, tolerance: 0.4)
            return copy
        }

        func naturalSize(forPageIndex pageIndex: Int) -> CGSize? {
            if let kitPage = kitDoc?.page(at: pageIndex) {
                return PDFCanvasCache.effectivePageSize(for: kitPage)
            }
            if let cgPage = cgDoc?.page(at: pageIndex + 1) {
                return PDFCanvasCache.effectivePageSize(for: cgPage)
            }
            return nil
        }

        func drawBasePage(at pageIndex: Int, into targetRect: CGRect, in ctx: CGContext) -> Bool {
            if let kitPage = kitDoc?.page(at: pageIndex) {
                PDFCanvasCache.drawPDFPage(kitPage, into: targetRect, in: ctx)
                return true
            }
            if let cgPage = cgDoc?.page(at: pageIndex + 1) {
                PDFCanvasCache.drawPDFPage(cgPage, into: targetRect, in: ctx)
                return true
            }
            return false
        }

        func renderSingleAnnotatedPage(
            pageIndex: Int,
            outSize: CGSize,
            pageRect: CGRect,
            pageImages: [PlacedImage],
            pageFills: [FillShape],
            pageShapes: [CanvasShape],
            pageStrokes: [Stroke],
            pageTexts: [TextLabel]
        ) -> Data? {
            var mediaBox = CGRect(origin: .zero, size: outSize)
            guard let cfData = CFDataCreateMutable(nil, 0),
                  let consumer = CGDataConsumer(data: cfData),
                  let ctx = CGContext(consumer: consumer, mediaBox: &mediaBox, nil) else {
                return nil
            }
            let mediaBoxData = Data(bytes: &mediaBox, count: MemoryLayout<CGRect>.size) as CFData
            let pageInfo = [kCGPDFContextMediaBox: mediaBoxData] as CFDictionary
            ctx.beginPDFPage(pageInfo)

            guard drawBasePage(at: pageIndex, into: mediaBox, in: ctx) else {
                ctx.endPDFPage()
                ctx.closePDF()
                return nil
            }

            if pageRect.width > 0, pageRect.height > 0 {
                ctx.saveGState()
                ctx.clip(to: mediaBox)
                let sx = outSize.width / pageRect.width
                let sy = outSize.height / pageRect.height
                ctx.translateBy(x: 0, y: outSize.height)
                ctx.scaleBy(x: sx, y: -sy)
                ctx.translateBy(x: -pageRect.minX, y: -pageRect.minY)

                if !pdfDocument.textMarkups.isEmpty {
                    PDFTextEngine.drawTextMarkups(
                        pdfDocument.textMarkups,
                        forPage: pageIndex,
                        pageRect: pageRect,
                        appearance: .original,
                        in: ctx
                    )
                }

                for img in pageImages {
                    drawPlacedImage(img, in: ctx, isDarkMode: false)
                }
                for f in pageFills {
                    drawFill(f, in: ctx, fillPresets: resolvedFillPresets)
                }
                for sh in pageShapes {
                    drawShape(sh, in: ctx, shapePresets: resolvedShapePresets, canvasBackgroundColor: whiteBg)
                }
                for s in pageStrokes {
                    drawStroke(
                        simplifyForExport(s),
                        in: ctx,
                        penPresets: penPresets,
                        sharpiePresets: sharpiePresets,
                        isDarkMode: false,
                        pdfPageAppearance: .original
                    )
                }
                for lbl in pageTexts {
                    drawTextLabel(lbl, in: ctx, textPresets: resolvedTextPresets, isDarkMode: false)
                }
                if !pdfDocument.stickyNotes.isEmpty {
                    PDFMarkupCanvasRenderer.drawStickyNotes(
                        pdfDocument.stickyNotes,
                        forPage: pageIndex,
                        pageRect: pageRect,
                        in: ctx
                    )
                }
                if !pdfDocument.redactions.isEmpty {
                    PDFMarkupCanvasRenderer.drawRedactions(
                        pdfDocument.redactions,
                        forPage: pageIndex,
                        pageRect: pageRect,
                        isPreview: false,
                        in: ctx
                    )
                }
                ctx.restoreGState()
            }

            ctx.endPDFPage()
            ctx.closePDF()
            return cfData as Data
        }

        if let outDoc = PDFCanvasCache.openUnlockedPDFKitDocument(from: pdfDocument.pdfData),
           outDoc.pageCount == totalPages {
            var anyModified = false
            for pageIndex in 0..<totalPages {
                guard let outSize = naturalSize(forPageIndex: pageIndex) else { continue }
                let pageRect = pageIndex < pdfDocument.pageCount
                    ? pdfDocument.pageRect(at: pageIndex)
                    : CGRect(x: -outSize.width / 2, y: 0, width: outSize.width, height: outSize.height)

                let pageImages = placedImages.filter { $0.rotatedBoundingBox().intersects(pageRect) }
                let pageFills = fills.filter {
                    let b = $0.boundingBox()
                    return !b.isNull && b.intersects(pageRect)
                }
                let pageShapes = shapes.filter { $0.rotatedBoundingBox().intersects(pageRect) }
                let pageStrokes = strokes.filter { !$0.isEraser && GeometryEngine.strokeBounds($0).intersects(pageRect) }
                let pageTexts = textLabels.filter { !$0.text.isEmpty && $0.rotatedBoundingBox().intersects(pageRect) }
                let hasPageExtras = pdfDocument.textMarkups.contains(where: { $0.pageIndex == pageIndex })
                    || pdfDocument.stickyNotes.contains(where: { $0.pageIndex == pageIndex })
                    || pdfDocument.redactions.contains(where: { $0.pageIndex == pageIndex })

                if pageImages.isEmpty && pageFills.isEmpty && pageShapes.isEmpty && pageStrokes.isEmpty && pageTexts.isEmpty && !hasPageExtras {
                    continue
                }

                if let singleData = renderSingleAnnotatedPage(
                    pageIndex: pageIndex,
                    outSize: outSize,
                    pageRect: pageRect,
                    pageImages: pageImages,
                    pageFills: pageFills,
                    pageShapes: pageShapes,
                    pageStrokes: pageStrokes,
                    pageTexts: pageTexts
                ),
                   let stampedPage = PDFKit.PDFDocument(data: singleData)?.page(at: 0) {
                    outDoc.removePage(at: pageIndex)
                    outDoc.insert(stampedPage, at: pageIndex)
                    anyModified = true
                }
            }
            if !anyModified {
                return pdfDocument.pdfData
            }
            if let result = outDoc.dataRepresentation() {
                return result
            }
        }

        // Fallback: full CoreGraphics vector re-export
        let firstPageSize: CGSize = {
            if let p1 = naturalSize(forPageIndex: 0) {
                return p1
            }
            if let s0 = pdfDocument.pageSizes.first {
                return CGSize(width: max(1, s0.x), height: max(1, s0.y))
            }
            return CGSize(width: 612, height: 792)
        }()
        var defaultMediaBox = CGRect(origin: .zero, size: firstPageSize)
        guard let cfData = CFDataCreateMutable(nil, 0),
              let consumer = CGDataConsumer(data: cfData),
              let pdf = CGContext(consumer: consumer, mediaBox: &defaultMediaBox, nil) else {
            return nil
        }

        for pageIndex in 0..<totalPages {
            guard let outSize = naturalSize(forPageIndex: pageIndex) else { continue }
            var mediaBox = CGRect(origin: .zero, size: outSize)
            let mediaBoxData = Data(bytes: &mediaBox, count: MemoryLayout<CGRect>.size) as CFData
            let pageInfo = [kCGPDFContextMediaBox: mediaBoxData] as CFDictionary

            pdf.beginPDFPage(pageInfo)
            _ = drawBasePage(at: pageIndex, into: mediaBox, in: pdf)

            let pageRect = pageIndex < pdfDocument.pageCount
                ? pdfDocument.pageRect(at: pageIndex)
                : CGRect(x: -outSize.width / 2, y: 0, width: outSize.width, height: outSize.height)

            if pageRect.width > 0, pageRect.height > 0 {
                pdf.saveGState()
                pdf.clip(to: mediaBox)
                let sx = outSize.width / pageRect.width
                let sy = outSize.height / pageRect.height
                pdf.translateBy(x: 0, y: outSize.height)
                pdf.scaleBy(x: sx, y: -sy)
                pdf.translateBy(x: -pageRect.minX, y: -pageRect.minY)

                for img in placedImages where img.rotatedBoundingBox().intersects(pageRect) {
                    drawPlacedImage(img, in: pdf, isDarkMode: false)
                }
                for f in fills {
                    let b = f.boundingBox()
                    if !b.isNull, b.intersects(pageRect) {
                        drawFill(f, in: pdf, fillPresets: resolvedFillPresets)
                    }
                }
                for sh in shapes where sh.rotatedBoundingBox().intersects(pageRect) {
                    drawShape(sh, in: pdf, shapePresets: resolvedShapePresets, canvasBackgroundColor: whiteBg)
                }
                for s in strokes where !s.isEraser && GeometryEngine.strokeBounds(s).intersects(pageRect) {
                    drawStroke(
                        simplifyForExport(s),
                        in: pdf,
                        penPresets: penPresets,
                        sharpiePresets: sharpiePresets,
                        isDarkMode: false,
                        pdfPageAppearance: .original
                    )
                }
                for lbl in textLabels where !lbl.text.isEmpty && lbl.rotatedBoundingBox().intersects(pageRect) {
                    drawTextLabel(lbl, in: pdf, textPresets: resolvedTextPresets, isDarkMode: false)
                }
                pdf.restoreGState()
            }

            pdf.endPDFPage()
        }

        pdf.closePDF()
        return cfData as Data
    }

    /// Renders a single PDF page + its annotations as PNG or JPEG data.
    static func renderPDFPageImageData(
        pdfDocument: PDFCanvasDocument,
        pageIndex: Int,
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        scale: CGFloat = 2.0,
        asJPEG: Bool = false,
        quality: CGFloat = 0.92
    ) -> Data? {
        let safeIdx = pdfDocument.clampedPageIndex(pageIndex)
        let kitPage = PDFCanvasCache.openUnlockedPDFKitDocument(from: pdfDocument.pdfData)?.page(at: safeIdx)
        let cgPage: CGPDFPage? = kitPage == nil
            ? PDFCanvasCache.openUnlockedCGPDFDocument(from: pdfDocument.pdfData)?.page(at: safeIdx + 1)
            : nil
        guard kitPage != nil || cgPage != nil else { return nil }
        let pageRect = pdfDocument.pageRect(at: safeIdx)
        guard pageRect.width > 0, pageRect.height > 0 else { return nil }

        let maxDim = max(pageRect.width, pageRect.height)
        let effScale = min(scale, 4096.0 / maxDim)
        let w = max(2, Int((pageRect.width * effScale).rounded()))
        let h = max(2, Int((pageRect.height * effScale).rounded()))

        var pixels = [UInt8](repeating: 255, count: w * h * 4)
        guard let ctx = CGContext(
            data: &pixels, width: w, height: h,
            bitsPerComponent: 8, bytesPerRow: w * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }

        let fullRect = CGRect(x: 0, y: 0, width: CGFloat(w), height: CGFloat(h))
        ctx.setFillColor(CGColor(gray: 1, alpha: 1))
        ctx.fill(fullRect)

        // Draw PDF page via PDFKit (matching Preview incl. annotations) with CGPDFPage fallback
        if let kitPage {
            PDFCanvasCache.drawPDFPage(kitPage, into: fullRect, in: ctx)
        } else if let cgPage {
            PDFCanvasCache.drawPDFPage(cgPage, into: fullRect, in: ctx)
        }

        // Draw page annotations
        ctx.saveGState()
        ctx.translateBy(x: 0, y: CGFloat(h))
        ctx.scaleBy(x: effScale, y: -effScale)
        ctx.translateBy(x: -pageRect.minX, y: -pageRect.minY)
        let resolvedFillPresets = fillPresets.isEmpty ? penPresets : fillPresets
        let resolvedShapePresets = shapePresets.isEmpty ? penPresets : shapePresets
        let resolvedTextPresets = textPresets.isEmpty ? penPresets : textPresets
        let whiteBg = CGColor(gray: 1, alpha: 1)

        for img in placedImages where img.rotatedBoundingBox().intersects(pageRect) {
            drawPlacedImage(img, in: ctx, isDarkMode: false)
        }
        for f in fills {
            let b = f.boundingBox()
            if !b.isNull, b.intersects(pageRect) { drawFill(f, in: ctx, fillPresets: resolvedFillPresets) }
        }
        for sh in shapes where sh.rotatedBoundingBox().intersects(pageRect) {
            drawShape(sh, in: ctx, shapePresets: resolvedShapePresets, canvasBackgroundColor: whiteBg)
        }
        for s in strokes where !s.isEraser && GeometryEngine.strokeBounds(s).intersects(pageRect) {
            drawStroke(s, in: ctx, penPresets: penPresets, sharpiePresets: sharpiePresets, isDarkMode: false, pdfPageAppearance: .original)
        }
        for lbl in textLabels where !lbl.text.isEmpty && lbl.rotatedBoundingBox().intersects(pageRect) {
            drawTextLabel(lbl, in: ctx, textPresets: resolvedTextPresets, isDarkMode: false)
        }
        ctx.restoreGState()

        guard let cgImg = ctx.makeImage(),
              let cfData = CFDataCreateMutable(nil, 0),
              let dest = CGImageDestinationCreateWithData(
                cfData,
                (asJPEG ? UTType.jpeg.identifier : UTType.png.identifier) as CFString,
                1,
                nil
              ) else { return nil }
        if asJPEG {
            let options = [kCGImageDestinationLossyCompressionQuality: min(max(quality, 0.1), 1.0)] as CFDictionary
            CGImageDestinationAddImage(dest, cgImg, options)
        } else {
            CGImageDestinationAddImage(dest, cgImg, nil)
        }
        guard CGImageDestinationFinalize(dest) else { return nil }
        return cfData as Data
    }

    /// Renders a WelcomeView card thumbnail for a PDF Tissue: Page 1 + annotations clipped to Page 1.
    static func renderPDFThumbnail(
        pdfDocument: PDFCanvasDocument,
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        isDarkMode: Bool,
        size: CGSize
    ) -> PlatformImage? {
        let w = Int(size.width.rounded()), h = Int(size.height.rounded())
        guard w > 0, h > 0 else { return nil }
        let kitPage1 = PDFCanvasCache.openUnlockedPDFKitDocument(from: pdfDocument.pdfData)?.page(at: 0)
        let cgPage1: CGPDFPage? = kitPage1 == nil
            ? PDFCanvasCache.openUnlockedCGPDFDocument(from: pdfDocument.pdfData)?.page(at: 1)
            : nil
        guard kitPage1 != nil || cgPage1 != nil else {
            return nil
        }

        let fallbackSize: CGSize = {
            if let kitPage1 { return PDFCanvasCache.effectivePageSize(for: kitPage1) }
            if let cgPage1 { return PDFCanvasCache.effectivePageSize(for: cgPage1) }
            return CGSize(width: 612, height: 792)
        }()
        let pageRect = pdfDocument.pageCount > 0
            ? pdfDocument.pageRect(at: 0)
            : CGRect(origin: .zero, size: fallbackSize)
        guard pageRect.width > 0, pageRect.height > 0 else { return nil }

        var pixels = [UInt8](repeating: 0, count: w * h * 4)
        guard let ctx = CGContext(
            data: &pixels, width: w, height: h,
            bitsPerComponent: 8, bytesPerRow: w * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }

        // Portrait card framing: fill edge-to-edge aligned to the top of page 1 for portrait/near-square pages,
        // or frame cleanly on a subtle desk backdrop for wide landscape slides so titles aren't clipped off.
        let isPortraitTarget = h >= w
        let isWideLandscapePage = pageRect.width > pageRect.height * 1.15
        let sc: CGFloat
        let targetRect: CGRect

        if isPortraitTarget && !isWideLandscapePage {
            ctx.setFillColor(CGColor(gray: 1, alpha: 1))
            ctx.fill(CGRect(x: 0, y: 0, width: CGFloat(w), height: CGFloat(h)))

            sc = max(CGFloat(w) / pageRect.width, CGFloat(h) / pageRect.height)
            let drawW = pageRect.width * sc
            let drawH = pageRect.height * sc
            let originX = (CGFloat(w) - drawW) / 2
            // CGContext origin is bottom-left (y-up), so placing maxY at h aligns the top of page 1 to the card top.
            let originY = CGFloat(h) - drawH
            targetRect = CGRect(x: originX, y: originY, width: drawW, height: drawH)
        } else {
            ctx.setFillColor(PDFCanvasRenderer.deskBackdropCGColor(isDarkMode: isDarkMode))
            ctx.fill(CGRect(x: 0, y: 0, width: CGFloat(w), height: CGFloat(h)))

            let pad: CGFloat = 10
            let availW = max(CGFloat(w) - pad * 2, 16)
            let availH = max(CGFloat(h) - pad * 2, 16)
            sc = min(availW / pageRect.width, availH / pageRect.height)
            let drawW = pageRect.width * sc
            let drawH = pageRect.height * sc
            let originX = (CGFloat(w) - drawW) / 2
            let originY = (CGFloat(h) - drawH) / 2
            targetRect = CGRect(x: originX, y: originY, width: drawW, height: drawH)

            ctx.saveGState()
            ctx.setShadow(
                offset: CGSize(width: 0, height: -2),
                blur: 8,
                color: CGColor(gray: 0, alpha: isDarkMode ? 0.55 : 0.18)
            )
            ctx.setFillColor(CGColor(gray: 1, alpha: 1))
            ctx.fill(targetRect)
            ctx.restoreGState()
        }

        // Draw Page 1 content via PDFKit (including annotations/forms) with CGPDFPage fallback
        if let kitPage1 {
            PDFCanvasCache.drawPDFPage(kitPage1, into: targetRect, in: ctx)
        } else if let cgPage1 {
            PDFCanvasCache.drawPDFPage(cgPage1, into: targetRect, in: ctx)
        }

        // Overlay Page 1 annotations (canvas y-down -> CGImage y-up)
        ctx.saveGState()
        ctx.clip(to: targetRect)
        ctx.translateBy(x: targetRect.minX, y: targetRect.maxY)
        ctx.scaleBy(x: sc, y: -sc)
        ctx.translateBy(x: -pageRect.minX, y: -pageRect.minY)

        let resolvedFillPresets = fillPresets.isEmpty ? penPresets : fillPresets
        let resolvedShapePresets = shapePresets.isEmpty ? penPresets : shapePresets
        let resolvedTextPresets = textPresets.isEmpty ? penPresets : textPresets
        let whiteBg = CGColor(gray: 1, alpha: 1)

        for img in placedImages where img.rotatedBoundingBox().intersects(pageRect) {
            drawPlacedImage(img, in: ctx, isDarkMode: false)
        }
        for f in fills {
            let b = f.boundingBox()
            if !b.isNull, b.intersects(pageRect) { drawFill(f, in: ctx, fillPresets: resolvedFillPresets) }
        }
        for sh in shapes where sh.rotatedBoundingBox().intersects(pageRect) {
            drawShape(sh, in: ctx, shapePresets: resolvedShapePresets, canvasBackgroundColor: whiteBg)
        }
        for s in strokes where !s.isEraser && GeometryEngine.strokeBounds(s).intersects(pageRect) {
            drawStroke(s, in: ctx, penPresets: penPresets, sharpiePresets: sharpiePresets, isDarkMode: false, pdfPageAppearance: .original)
        }
        for lbl in textLabels where !lbl.text.isEmpty && lbl.rotatedBoundingBox().intersects(pageRect) {
            drawTextLabel(lbl, in: ctx, textPresets: resolvedTextPresets, isDarkMode: false)
        }
        ctx.restoreGState()

        guard let cgImg = ctx.makeImage() else { return nil }
        #if os(macOS)
        return NSImage(cgImage: cgImg, size: size)
        #else
        return UIImage(cgImage: cgImg)
        #endif
    }

    // MARK: - Thumbnail

    static func renderThumbnail(
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        isDarkMode: Bool,
        size: CGSize
    ) -> PlatformImage? {
        let w = Int(size.width.rounded()), h = Int(size.height.rounded())
        guard w > 0, h > 0 else { return nil }
        guard let bounds = GeometryEngine.boundingBox(of: strokes, images: placedImages, fills: fills, shapes: shapes, textLabels: textLabels, padding: 10) else {
            return nil
        }

        var pixels = [UInt8](repeating: 255, count: w * h * 4)
        guard let ctx = CGContext(
            data: &pixels, width: w, height: h,
            bitsPerComponent: 8, bytesPerRow: w * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }

        ctx.setFillColor(isDarkMode ? CGColor(gray: 0, alpha: 1) : CGColor(gray: 1, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))

        let sc = min(CGFloat(w) / bounds.width, CGFloat(h) / bounds.height) * 0.9
        let ox = (CGFloat(w) - bounds.width * sc) / 2 - bounds.minX * sc
        let oy = (CGFloat(h) - bounds.height * sc) / 2 - bounds.minY * sc

        ctx.translateBy(x: ox, y: CGFloat(h) - oy)
        ctx.scaleBy(x: sc, y: -sc)

        for img in placedImages {
            drawPlacedImage(img, in: ctx, isDarkMode: isDarkMode)
        }
        let resolvedFillPresets = fillPresets.isEmpty ? penPresets : fillPresets
        let resolvedShapePresets = shapePresets.isEmpty ? penPresets : shapePresets
        let resolvedTextPresets = textPresets.isEmpty ? penPresets : textPresets
        for f in fills {
            drawFill(f, in: ctx, fillPresets: resolvedFillPresets)
        }
        let pngBg = canvasBackgroundCGColor(isDarkMode: isDarkMode, isWarmPaper: false)
        for sh in shapes {
            drawShape(sh, in: ctx, shapePresets: resolvedShapePresets, canvasBackgroundColor: pngBg)
        }
        for s in strokes where !s.isEraser {
            drawStroke(s, in: ctx, penPresets: penPresets, sharpiePresets: sharpiePresets, isDarkMode: isDarkMode)
        }
        for lbl in textLabels {
            drawTextLabel(lbl, in: ctx, textPresets: resolvedTextPresets, isDarkMode: isDarkMode)
        }

        guard let cgImg = ctx.makeImage() else { return nil }
        #if os(macOS)
        return NSImage(cgImage: cgImg, size: size)
        #else
        return UIImage(cgImage: cgImg)
        #endif
    }

    static func encodeThumbnailPNG(_ image: PlatformImage) -> Data? {
        #if os(macOS)
        var proposed = NSRect(origin: .zero, size: image.size)
        guard let cgImg = image.cgImage(forProposedRect: &proposed, context: nil, hints: nil) else { return nil }
        #else
        guard let cgImg = image.cgImage else { return nil }
        #endif
        guard let cfData = CFDataCreateMutable(nil, 0),
              let dest = CGImageDestinationCreateWithData(cfData, UTType.png.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(dest, cgImg, nil)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return cfData as Data
    }
}

/// FileDocument wrapper used by SwiftUI `.fileExporter`.
struct ExportDocument: FileDocument {
    let data: Data

    static var wbType: UTType {
        UTType("com.tissuebox.wb") ?? UTType(filenameExtension: "wb") ?? .data
    }
    static var markdownType: UTType {
        UTType("net.daringfireball.markdown") ?? UTType(filenameExtension: "md") ?? .plainText
    }
    static var readableContentTypes: [UTType] { [wbType, markdownType, .json, .plainText, .data] }
    static var writableContentTypes: [UTType] { [wbType, markdownType, .html, .plainText, .data, .png, .jpeg, .pdf, .json] }

    init(data: Data) { self.data = data }

    init(configuration: ReadConfiguration) throws {
        self.data = configuration.file.regularFileContents ?? Data()
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}
