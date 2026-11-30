import CoreGraphics
import CoreImage
import CoreText
import Foundation
import ImageIO
import PDFKit
import UniformTypeIdentifiers
import Vision
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - PDF Export Filter & Permanent Redaction Engine

/// Cross-platform (macOS + iPadOS) PDF export filter and permanent redaction baking engine.
///
/// - When `filter == .none` and no redactions need baking, returns the original PDF bytes untouched
///   (zero quality loss, 100% vector preservation).
/// - When `filter == .none` and only some pages contain redactions, leaves all unredacted pages as
///   original vectors and rasterizes ONLY the redacted pages at high DPI with opaque `#000000` boxes
///   painted directly onto the bitmap so zero underlying text or vector operators survive.
/// - When an export filter (`.reduceSize`, `.grayscale`, `.blackAndWhite`, `.sepia`) is chosen,
///   re-renders pages at the appropriate DPI, applies CoreImage filtering, bakes any redactions,
///   and embeds JPEG/PNG streams directly into a clean `CGPDFContext` PDF.
nonisolated enum PDFExportFilterEngine: Sendable {
    private static let sharedCIContext = CIContext(options: nil)
    private static let maxRasterEdgePx: CGFloat = 4200
    private static let maxReduceSizeEdgePx: CGFloat = 2400

    /// Applies export filters and/or permanently bakes redaction boxes into `basePDFData`.
    static func processPDFData(
        _ basePDFData: Data,
        filter: PDFExportFilter,
        redactions: [PDFRedaction],
        bakeRedactions: Bool
    ) -> Data? {
        guard !basePDFData.isEmpty else { return nil }
        let shouldBake = bakeRedactions && !redactions.isEmpty
        if filter == .none && !shouldBake {
            return basePDFData
        }

        guard let provider = CGDataProvider(data: basePDFData as CFData),
              let sourceDoc = CGPDFDocument(provider),
              sourceDoc.numberOfPages > 0 else {
            return nil
        }

        let redactionsByPage: [Int: [PDFRedaction]] = shouldBake
            ? Dictionary(grouping: redactions, by: \.pageIndex)
            : [:]

        let totalPages = sourceDoc.numberOfPages
        let allPagesRasterized = (filter != .none) || (0..<totalPages).allSatisfy { !(redactionsByPage[$0]?.isEmpty ?? true) }

        // Hybrid path: preserve untouched vector pages when `filter == .none` and only a subset of pages have redactions.
        if !allPagesRasterized,
           let outDoc = PDFKit.PDFDocument(data: basePDFData),
           outDoc.pageCount == totalPages {
            var anyReplaced = false
            for pageIndex in 0..<totalPages {
                let pageRedactions = redactionsByPage[pageIndex] ?? []
                guard !pageRedactions.isEmpty,
                      let cgPage = sourceDoc.page(at: pageIndex + 1) else {
                    continue
                }
                guard let singlePageData = renderSingleProcessedPagePDF(
                    page: cgPage,
                    filter: filter,
                    pageRedactions: pageRedactions
                ),
                      let replacementPage = PDFKit.PDFDocument(data: singlePageData)?.page(at: 0) else {
                    continue
                }
                outDoc.removePage(at: pageIndex)
                outDoc.insert(replacementPage, at: pageIndex)
                anyReplaced = true
            }
            if !anyReplaced {
                return basePDFData
            }
            if let result = outDoc.dataRepresentation() {
                return result
            }
        }

        // Full rebuild path: writes a fresh, lean multi-page CGPDFContext (ideal for `.reduceSize` and full-document filters).
        guard let firstPage = sourceDoc.page(at: 1) else { return nil }
        var defaultMediaBox = CGRect(origin: .zero, size: PDFCanvasCache.effectivePageSize(for: firstPage))
        guard let cfData = CFDataCreateMutable(nil, 0),
              let consumer = CGDataConsumer(data: cfData),
              let pdfCtx = CGContext(consumer: consumer, mediaBox: &defaultMediaBox, nil) else {
            return nil
        }

        for pageIndex in 0..<totalPages {
            guard let cgPage = sourceDoc.page(at: pageIndex + 1) else { continue }
            let pageSize = PDFCanvasCache.effectivePageSize(for: cgPage)
            var mediaBox = CGRect(origin: .zero, size: pageSize)
            let mediaBoxData = Data(bytes: &mediaBox, count: MemoryLayout<CGRect>.size) as CFData
            let pageInfo = [kCGPDFContextMediaBox: mediaBoxData] as CFDictionary
            pdfCtx.beginPDFPage(pageInfo)

            let pageRedactions = redactionsByPage[pageIndex] ?? []
            let needsRaster = (filter != .none) || !pageRedactions.isEmpty
            if needsRaster,
               let processedImage = rasterizeAndProcessPage(
                   page: cgPage,
                   pageSize: pageSize,
                   filter: filter,
                   pageRedactions: pageRedactions
               ) {
                pdfCtx.saveGState()
                pdfCtx.interpolationQuality = .high
                pdfCtx.draw(processedImage, in: mediaBox)
                pdfCtx.restoreGState()
            } else {
                PDFCanvasCache.drawPDFPage(cgPage, into: mediaBox, in: pdfCtx)
            }

            pdfCtx.endPDFPage()
        }

        pdfCtx.closePDF()
        return cfData as Data
    }

    /// Applies password protection and permission flags (`PDFSecurityOptions`) to exported PDF bytes.
    /// Returns `pdfData` unchanged when `security.isEnabled == false`.
    static func applySecurity(_ security: PDFSecurityOptions, to pdfData: Data) -> Data? {
        guard !pdfData.isEmpty else { return nil }
        guard security.isEnabled else { return pdfData }

        let userPw = security.userPassword
        let ownerPw = security.ownerPassword.isEmpty ? security.userPassword : security.ownerPassword
        let hasPermissionRestrictions = !security.allowPrinting || !security.allowCopying

        // When no permission restrictions are set beyond open/owner passwords, PDFKit preserves outlines & forms directly.
        if !hasPermissionRestrictions, let doc = PDFKit.PDFDocument(data: pdfData) {
            var writeOptions: [PDFDocumentWriteOption: Any] = [:]
            if !userPw.isEmpty {
                writeOptions[.userPasswordOption] = userPw
            }
            if !ownerPw.isEmpty {
                writeOptions[.ownerPasswordOption] = ownerPw
            }
            if let secured = doc.dataRepresentation(options: writeOptions) {
                return secured
            }
        }

        // CoreGraphics PDF context path supports explicit printing/copying permission flags on both macOS and iOS.
        guard let provider = CGDataProvider(data: pdfData as CFData),
              let sourceDoc = CGPDFDocument(provider),
              sourceDoc.numberOfPages > 0,
              let firstPage = sourceDoc.page(at: 1) else {
            return pdfData
        }

        var auxInfo: [CFString: Any] = [
            kCGPDFContextAllowsPrinting: security.allowPrinting ? kCFBooleanTrue as Any : kCFBooleanFalse as Any,
            kCGPDFContextAllowsCopying: security.allowCopying ? kCFBooleanTrue as Any : kCFBooleanFalse as Any,
        ]
        if !userPw.isEmpty {
            auxInfo[kCGPDFContextUserPassword] = userPw as CFString
        }
        if !ownerPw.isEmpty {
            auxInfo[kCGPDFContextOwnerPassword] = ownerPw as CFString
        }

        var defaultMediaBox = CGRect(origin: .zero, size: PDFCanvasCache.effectivePageSize(for: firstPage))
        guard let cfData = CFDataCreateMutable(nil, 0),
              let consumer = CGDataConsumer(data: cfData),
              let pdfCtx = CGContext(consumer: consumer, mediaBox: &defaultMediaBox, auxInfo as CFDictionary) else {
            return nil
        }

        for pageIndex in 1...sourceDoc.numberOfPages {
            guard let cgPage = sourceDoc.page(at: pageIndex) else { continue }
            let pageSize = PDFCanvasCache.effectivePageSize(for: cgPage)
            var mediaBox = CGRect(origin: .zero, size: pageSize)
            let mediaBoxData = Data(bytes: &mediaBox, count: MemoryLayout<CGRect>.size) as CFData
            let pageInfo = [kCGPDFContextMediaBox: mediaBoxData] as CFDictionary
            pdfCtx.beginPDFPage(pageInfo)
            PDFCanvasCache.drawPDFPage(cgPage, into: mediaBox, in: pdfCtx)
            pdfCtx.endPDFPage()
        }

        pdfCtx.closePDF()
        return cfData as Data
    }

    /// Rough output size estimate for UI previews before exporting.
    static func estimatedOutputBytes(
        baseByteCount: Int,
        pageCount: Int,
        filter: PDFExportFilter,
        redactedPageCount: Int,
        bakeRedactions: Bool
    ) -> Int {
        guard baseByteCount > 0 else { return 0 }
        let safePages = max(1, pageCount)
        let bakedPages = bakeRedactions ? min(safePages, max(0, redactedPageCount)) : 0

        switch filter {
        case .none:
            if bakedPages == 0 {
                return baseByteCount
            }
            // Only redacted pages are rasterized at high DPI; untouched pages keep original bytes.
            let untouchedRatio = Double(safePages - bakedPages) / Double(safePages)
            let rasterOverhead = bakedPages * 320_000
            return max(Int(Double(baseByteCount) * untouchedRatio) + rasterOverhead, 16_384)
        case .reduceSize:
            let perPageBudget = safePages * 115_000
            return min(Int(Double(baseByteCount) * 0.45), max(perPageBudget, 24_576))
        case .grayscale:
            return max(safePages * 240_000, Int(Double(baseByteCount) * 0.65))
        case .blackAndWhite:
            return max(safePages * 180_000, Int(Double(baseByteCount) * 0.55))
        case .sepia:
            return max(safePages * 310_000, Int(Double(baseByteCount) * 0.85))
        }
    }

    // MARK: - Single-Page Rasterization, CoreImage Filtering & Redaction Baking

    private static func renderSingleProcessedPagePDF(
        page: CGPDFPage,
        filter: PDFExportFilter,
        pageRedactions: [PDFRedaction]
    ) -> Data? {
        let pageSize = PDFCanvasCache.effectivePageSize(for: page)
        guard let processedImage = rasterizeAndProcessPage(
            page: page,
            pageSize: pageSize,
            filter: filter,
            pageRedactions: pageRedactions
        ) else {
            return nil
        }

        var mediaBox = CGRect(origin: .zero, size: pageSize)
        guard let cfData = CFDataCreateMutable(nil, 0),
              let consumer = CGDataConsumer(data: cfData),
              let pdfCtx = CGContext(consumer: consumer, mediaBox: &mediaBox, nil) else {
            return nil
        }
        let mediaBoxData = Data(bytes: &mediaBox, count: MemoryLayout<CGRect>.size) as CFData
        let pageInfo = [kCGPDFContextMediaBox: mediaBoxData] as CFDictionary
        pdfCtx.beginPDFPage(pageInfo)
        pdfCtx.saveGState()
        pdfCtx.interpolationQuality = .high
        pdfCtx.draw(processedImage, in: mediaBox)
        pdfCtx.restoreGState()
        pdfCtx.endPDFPage()
        pdfCtx.closePDF()
        return cfData as Data
    }

    private static func rasterizeAndProcessPage(
        page: CGPDFPage,
        pageSize: CGSize,
        filter: PDFExportFilter,
        pageRedactions: [PDFRedaction]
    ) -> CGImage? {
        let hasRedactions = !pageRedactions.isEmpty
        let desiredScale: CGFloat
        let maxEdge: CGFloat
        let jpegQuality: CGFloat

        switch filter {
        case .reduceSize:
            desiredScale = hasRedactions ? 2.0 : 1.5
            maxEdge = hasRedactions ? 3000 : maxReduceSizeEdgePx
            jpegQuality = hasRedactions ? 0.65 : 0.62
        case .none:
            // Triggered only when baking redactions on this page.
            desiredScale = 2.5
            maxEdge = maxRasterEdgePx
            jpegQuality = 0.90
        case .grayscale, .blackAndWhite, .sepia:
            desiredScale = 2.5
            maxEdge = maxRasterEdgePx
            jpegQuality = 0.88
        }

        let longestPt = max(pageSize.width, pageSize.height, 1)
        let effectiveScale = min(desiredScale, maxEdge / longestPt)
        let pxW = max(2, Int((pageSize.width * effectiveScale).rounded()))
        let pxH = max(2, Int((pageSize.height * effectiveScale).rounded()))

        guard let baseImage = PDFCanvasCache.renderPageCGImage(
            page: page,
            pixelWidth: pxW,
            pixelHeight: pxH,
            smartInvert: false
        ) else {
            return nil
        }

        // Step 1: Apply CoreImage color filter (before painting opaque black redactions so redactions stay pure #000000).
        var workingImage = applyCoreImageFilter(filter, to: baseImage) ?? baseImage

        // Step 2: Permanently bake opaque black redaction rectangles directly onto raster pixels.
        if hasRedactions, let redactedImage = bakeRedactionsOntoImage(workingImage, redactions: pageRedactions) {
            workingImage = redactedImage
        }

        // Step 3: Encode as JPEG-backed CGImage so CGPDFContext embeds passthrough DCTDecode bytes
        // instead of re-inflating into raw Flate pixel buffers.
        if let encodedJPEG = makeJPEGBackedCGImage(from: workingImage, quality: jpegQuality) {
            return encodedJPEG
        }
        return workingImage
    }

    private static func applyCoreImageFilter(_ filter: PDFExportFilter, to image: CGImage) -> CGImage? {
        switch filter {
        case .none, .reduceSize:
            return image

        case .grayscale:
            let input = CIImage(cgImage: image)
            guard let mono = CIFilter(name: "CIPhotoEffectMono") else { return image }
            mono.setValue(input, forKey: kCIInputImageKey)
            guard let out = mono.outputImage else { return image }
            return sharedCIContext.createCGImage(out, from: input.extent)

        case .blackAndWhite:
            let input = CIImage(cgImage: image)
            var current = input
            if let noir = CIFilter(name: "CIPhotoEffectNoir") {
                noir.setValue(current, forKey: kCIInputImageKey)
                if let noirOut = noir.outputImage {
                    current = noirOut
                }
            }
            if let controls = CIFilter(name: "CIColorControls") {
                controls.setValue(current, forKey: kCIInputImageKey)
                controls.setValue(0.0, forKey: kCIInputSaturationKey)
                controls.setValue(2.2, forKey: kCIInputContrastKey)
                controls.setValue(0.06, forKey: kCIInputBrightnessKey)
                if let out = controls.outputImage {
                    current = out
                }
            }
            return sharedCIContext.createCGImage(current, from: input.extent)

        case .sepia:
            let input = CIImage(cgImage: image)
            guard let sepia = CIFilter(name: "CISepiaTone") else { return image }
            sepia.setValue(input, forKey: kCIInputImageKey)
            sepia.setValue(0.88, forKey: kCIInputIntensityKey)
            guard let out = sepia.outputImage else { return image }
            return sharedCIContext.createCGImage(out, from: input.extent)
        }
    }

    private static func bakeRedactionsOntoImage(_ image: CGImage, redactions: [PDFRedaction]) -> CGImage? {
        let pxW = image.width
        let pxH = image.height
        guard pxW > 0, pxH > 0 else { return image }

        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: pxW,
            height: pxH,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ) else {
            return image
        }

        let fullRect = CGRect(x: 0, y: 0, width: CGFloat(pxW), height: CGFloat(pxH))
        ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        ctx.fill(fullRect)
        ctx.draw(image, in: fullRect)

        let pureBlack = CGColor(red: 0, green: 0, blue: 0, alpha: 1)
        let labelWhite = CGColor(red: 1, green: 1, blue: 1, alpha: 0.82)

        for redaction in redactions {
            let rx = CGFloat(redaction.rect.x) * CGFloat(pxW)
            let rw = CGFloat(redaction.rect.width) * CGFloat(pxW)
            let rh = CGFloat(redaction.rect.height) * CGFloat(pxH)
            // PDFNormalizedRect uses top-left origin; CGContext bitmap uses bottom-left origin.
            let ry = CGFloat(1.0 - redaction.rect.y - redaction.rect.height) * CGFloat(pxH)
            let box = CGRect(x: rx, y: ry, width: rw, height: rh)
            guard box.width > 0.5, box.height > 0.5 else { continue }

            ctx.saveGState()
            ctx.setFillColor(pureBlack)
            ctx.fill(box)

            if let rawLabel = redaction.label?.trimmingCharacters(in: .whitespacesAndNewlines),
               !rawLabel.isEmpty {
                drawCenteredCoreTextLabel(rawLabel, in: box, color: labelWhite, ctx: ctx)
            }
            ctx.restoreGState()
        }

        return ctx.makeImage()
    }

    private static func drawCenteredCoreTextLabel(
        _ text: String,
        in box: CGRect,
        color: CGColor,
        ctx: CGContext
    ) {
        let initialSize = max(8.0, min(box.height * 0.50, 32.0))
        let font = CTFontCreateWithName("Helvetica-Bold" as CFString, initialSize, nil)
        let attrs: [CFString: Any] = [
            kCTFontAttributeName: font,
            kCTForegroundColorAttributeName: color,
        ]
        guard let attrStr = CFAttributedStringCreate(kCFAllocatorDefault, text as CFString, attrs as CFDictionary) else {
            return
        }
        var line = CTLineCreateWithAttributedString(attrStr)
        var ascent: CGFloat = 0
        var descent: CGFloat = 0
        var leading: CGFloat = 0
        var textWidth = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, &leading))

        let maxAllowedWidth = max(4.0, box.width - 8.0)
        if textWidth > maxAllowedWidth, textWidth > 0 {
            let shrink = max(0.35, maxAllowedWidth / textWidth)
            let fittedSize = max(7.0, initialSize * shrink)
            let fittedFont = CTFontCreateWithName("Helvetica-Bold" as CFString, fittedSize, nil)
            let fittedAttrs: [CFString: Any] = [
                kCTFontAttributeName: fittedFont,
                kCTForegroundColorAttributeName: color,
            ]
            if let fittedStr = CFAttributedStringCreate(kCFAllocatorDefault, text as CFString, fittedAttrs as CFDictionary) {
                line = CTLineCreateWithAttributedString(fittedStr)
                textWidth = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, &leading))
            }
        }

        ctx.saveGState()
        ctx.clip(to: box)
        ctx.textMatrix = .identity
        let drawX = box.midX - textWidth / 2.0
        let drawY = box.midY - (ascent - descent) / 2.0
        ctx.textPosition = CGPoint(x: drawX, y: drawY)
        CTLineDraw(line, ctx)
        ctx.restoreGState()
    }

    private static func makeJPEGBackedCGImage(from image: CGImage, quality: CGFloat) -> CGImage? {
        guard let mutableData = CFDataCreateMutable(kCFAllocatorDefault, 0),
              let dest = CGImageDestinationCreateWithData(
                  mutableData,
                  UTType.jpeg.identifier as CFString,
                  1,
                  nil
              ) else {
            return nil
        }
        let props: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: min(max(quality, 0.2), 1.0),
        ]
        CGImageDestinationAddImage(dest, image, props as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }

        guard let provider = CGDataProvider(data: mutableData) else { return nil }
        return CGImage(
            jpegDataProviderSource: provider,
            decode: nil,
            shouldInterpolate: true,
            intent: .defaultIntent
        )
    }
}

// MARK: - Cross-Platform Native Print Manager

@MainActor
enum PDFPrintManager {
    /// Presents the native system Print sheet/dialog for the supplied PDF bytes.
    /// Returns `true` if the print dialog was presented successfully.
    @discardableResult
    static func printPDF(data: Data, jobName: String) -> Bool {
        let safeJobName = jobName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? "Tissue Box PDF"
            : jobName

        #if os(macOS)
        guard !data.isEmpty, let doc = PDFKit.PDFDocument(data: data) else {
            return false
        }
        let printInfo = (NSPrintInfo.shared.copy() as? NSPrintInfo) ?? NSPrintInfo.shared
        printInfo.isHorizontallyCentered = true
        printInfo.isVerticallyCentered = true
        printInfo.scalingFactor = 1.0

        guard let op = doc.printOperation(
            for: printInfo,
            scalingMode: .pageScaleToFit,
            autoRotate: true
        ) else {
            return false
        }
        op.jobTitle = safeJobName
        op.showsPrintPanel = true
        op.showsProgressPanel = true

        if let hostWindow = NSApp.keyWindow
            ?? NSApp.mainWindow
            ?? NSApp.windows.first(where: { $0.isVisible && !$0.isMiniaturized }) {
            op.runModal(for: hostWindow, delegate: nil, didRun: nil, contextInfo: nil)
            return true
        }
        return op.run()
        #else
        guard !data.isEmpty,
              UIPrintInteractionController.canPrint(data) else {
            return false
        }
        let controller = UIPrintInteractionController.shared
        let printInfo = UIPrintInfo(dictionary: nil)
        printInfo.outputType = .general
        printInfo.jobName = safeJobName
        controller.printInfo = printInfo
        controller.printingItem = data

        if UIDevice.current.userInterfaceIdiom == .pad,
           let windowScene = UIApplication.shared.connectedScenes
               .compactMap({ $0 as? UIWindowScene })
               .first(where: { $0.activationState == .foregroundActive })
               ?? UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first,
           let keyWindow = windowScene.windows.first(where: { $0.isKeyWindow }) ?? windowScene.windows.first,
           let rootView = keyWindow.rootViewController?.view,
           rootView.window != nil {
            let anchorRect = CGRect(
                x: rootView.bounds.midX,
                y: min(rootView.bounds.minY + 80, rootView.bounds.midY),
                width: 1,
                height: 1
            )
            controller.present(from: anchorRect, in: rootView, animated: true, completionHandler: nil)
        } else {
            controller.present(animated: true, completionHandler: nil)
        }
        return true
        #endif
    }
}

// MARK: - On-Device Vision OCR / Live Text Engine

/// On-device OCR engine powered by Apple Vision (`VNRecognizeTextRequest`).
/// Renders scanned PDF pages at high resolution (~2200px long edge) and converts Vision's
/// bottom-left normalized bounding boxes into top-left `PDFNormalizedRect` blocks.
nonisolated enum PDFOCREngine: Sendable {
    private static let targetLongEdgePx: CGFloat = 2200

    /// Synchronously recognizes text on a single 0-based PDF page.
    /// Call off the main thread for large or multi-page documents.
    static func recognizeText(onPage pageIndex: Int, in pdfData: Data) -> [PDFOCRTextBlock] {
        guard !pdfData.isEmpty,
              pageIndex >= 0,
              let provider = CGDataProvider(data: pdfData as CFData),
              let doc = CGPDFDocument(provider) else {
            return []
        }
        return recognizeText(onPage: pageIndex, inDocument: doc)
    }

    /// Asynchronously recognizes text across all pages (or a chosen subset) off the main actor,
    /// invoking `progress(completed, total)` after each page finishes.
    static func recognizeAllPages(
        in pdfData: Data,
        pageIndices: [Int]? = nil,
        progress: (@Sendable (Int, Int) -> Void)? = nil
    ) async -> [Int: [PDFOCRTextBlock]] {
        await Task.detached(priority: .userInitiated) {
            guard !pdfData.isEmpty,
                  let provider = CGDataProvider(data: pdfData as CFData),
                  let doc = CGPDFDocument(provider),
                  doc.numberOfPages > 0 else {
                return [:]
            }

            let totalDocPages = doc.numberOfPages
            let targets: [Int]
            if let requested = pageIndices {
                var seen = Set<Int>()
                targets = requested.filter { $0 >= 0 && $0 < totalDocPages && seen.insert($0).inserted }
            } else {
                targets = Array(0..<totalDocPages)
            }

            let totalTargets = targets.count
            guard totalTargets > 0 else { return [:] }

            var results: [Int: [PDFOCRTextBlock]] = [:]
            results.reserveCapacity(totalTargets)

            for (offset, pageIndex) in targets.enumerated() {
                if Task.isCancelled { break }
                let blocks = recognizeText(onPage: pageIndex, inDocument: doc)
                results[pageIndex] = blocks
                progress?(offset + 1, totalTargets)
            }
            return results
        }.value
    }

    /// Sorts OCR blocks in natural reading order (page -> visual lines top-to-bottom -> left-to-right)
    /// and joins them into clean copyable text.
    static func copyAllRecognizedText(for blocks: [PDFOCRTextBlock]) -> String {
        guard !blocks.isEmpty else { return "" }

        let byPage = Dictionary(grouping: blocks, by: \.pageIndex)
        let sortedPageIndices = byPage.keys.sorted()
        var pageTexts: [String] = []
        pageTexts.reserveCapacity(sortedPageIndices.count)

        for pageIndex in sortedPageIndices {
            let pageBlocks = byPage[pageIndex] ?? []
            let lines = groupBlocksIntoVisualLines(pageBlocks)
            let joinedLines = lines
                .map { line in
                    line.map { $0.text.trimmingCharacters(in: .whitespacesAndNewlines) }
                        .filter { !$0.isEmpty }
                        .joined(separator: " ")
                }
                .filter { !$0.isEmpty }
                .joined(separator: "\n")
            if !joinedLines.isEmpty {
                pageTexts.append(joinedLines)
            }
        }

        return pageTexts.joined(separator: "\n\n")
    }

    // MARK: - Internal Vision Helpers

    private static func recognizeText(onPage pageIndex: Int, inDocument doc: CGPDFDocument) -> [PDFOCRTextBlock] {
        guard pageIndex >= 0,
              pageIndex < doc.numberOfPages,
              let page = doc.page(at: pageIndex + 1) else {
            return []
        }

        let pageSize = PDFCanvasCache.effectivePageSize(for: page)
        let longestPt = max(pageSize.width, pageSize.height, 1)
        let scale = min(max(targetLongEdgePx / longestPt, 1.0), 4.0)
        let pxW = max(2, Int((pageSize.width * scale).rounded()))
        let pxH = max(2, Int((pageSize.height * scale).rounded()))

        guard let cgImage = PDFCanvasCache.renderPageCGImage(
            page: page,
            pixelWidth: pxW,
            pixelHeight: pxH,
            smartInvert: false
        ) else {
            return []
        }

        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.automaticallyDetectsLanguage = true

        let handler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])
        do {
            try handler.perform([request])
        } catch {
            return []
        }

        guard let observations = request.results, !observations.isEmpty else {
            return []
        }

        var blocks: [PDFOCRTextBlock] = []
        blocks.reserveCapacity(observations.count)

        for observation in observations {
            guard let top = observation.topCandidates(1).first else { continue }
            let trimmed = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { continue }

            // Vision bounding boxes are normalized [0...1] with a bottom-left origin.
            // Convert to Tissue Box's top-left origin PDFNormalizedRect.
            let box = observation.boundingBox
            let nx = min(max(Double(box.origin.x), 0.0), 1.0)
            let ny = min(max(Double(1.0 - box.origin.y - box.size.height), 0.0), 1.0)
            let nw = min(max(Double(box.size.width), 0.0), 1.0 - nx)
            let nh = min(max(Double(box.size.height), 0.0), 1.0 - ny)

            let rect = PDFNormalizedRect(x: nx, y: ny, width: nw, height: nh)
            blocks.append(PDFOCRTextBlock(pageIndex: pageIndex, text: trimmed, rect: rect))
        }

        return groupBlocksIntoVisualLines(blocks).flatMap { $0 }
    }

    /// Clusters blocks on a single page into visual lines (strictly transitive sorting, never traps).
    private static func groupBlocksIntoVisualLines(_ pageBlocks: [PDFOCRTextBlock]) -> [[PDFOCRTextBlock]] {
        let sorted = pageBlocks.sorted { lhs, rhs in
            if lhs.rect.y != rhs.rect.y {
                return lhs.rect.y < rhs.rect.y
            }
            return lhs.rect.x < rhs.rect.x
        }

        var lines: [[PDFOCRTextBlock]] = []
        var lineMidYs: [Double] = []
        var lineHeights: [Double] = []

        for block in sorted {
            let midY = block.rect.y + block.rect.height * 0.5
            let h = max(block.rect.height, 0.008)

            if let lastIdx = lines.indices.last {
                let tolerance = max(0.008, min(lineHeights[lastIdx], h) * 0.55)
                if abs(midY - lineMidYs[lastIdx]) <= tolerance {
                    lines[lastIdx].append(block)
                    let count = Double(lines[lastIdx].count)
                    lineMidYs[lastIdx] = ((lineMidYs[lastIdx] * (count - 1)) + midY) / count
                    lineHeights[lastIdx] = ((lineHeights[lastIdx] * (count - 1)) + h) / count
                    continue
                }
            }
            lines.append([block])
            lineMidYs.append(midY)
            lineHeights.append(h)
        }

        for idx in lines.indices {
            lines[idx].sort { $0.rect.x < $1.rect.x }
        }
        return lines
    }
}
