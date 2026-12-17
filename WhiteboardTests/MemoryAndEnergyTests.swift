import CoreGraphics
import PDFKit
import SwiftUI
import XCTest
@testable import Whiteboard

@MainActor
final class MemoryAndEnergyTests: XCTestCase {

    private var tempDir: URL!
    private var store: BoardStore!
    private var defaultsSuiteName: String!
    private var testDefaults: UserDefaults!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("MemoryEnergyTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        store = BoardStore(baseDirectory: tempDir)
        defaultsSuiteName = "com.whiteboard.memtests.\(UUID().uuidString)"
        testDefaults = UserDefaults(suiteName: defaultsSuiteName)!
    }

    override func tearDownWithError() throws {
        if let tempDir {
            try? FileManager.default.removeItem(at: tempDir)
        }
        if let defaultsSuiteName {
            UserDefaults.standard.removePersistentDomain(forName: defaultsSuiteName)
        }
    }

    // MARK: - CanvasHistory Byte-Budget & Memory Pressure Tests

    func testCanvasHistoryDeduplicatesImageBytesAndEnforcesByteBudget() {
        let sharedImg = PlacedImage(
            id: UUID(),
            position: .zero,
            size: CGSize(width: 100, height: 100),
            imageData: Data(repeating: 0xAB, count: 400_000)
        )
        let deletedImg = PlacedImage(
            id: UUID(),
            position: CGPoint(x: 120, y: 0),
            size: CGSize(width: 100, height: 100),
            imageData: Data(repeating: 0xCD, count: 500_000)
        )

        var history = CanvasHistory(
            maxSnapshots: 50,
            maxRetainedBytes: 750_000,
            minRetainedSnapshots: 3
        )

        // Snap 0 contains deletedImg (500KB)
        history.push(CanvasSnapshot(
            strokes: [],
            placedImages: [deletedImg],
            selectedStrokeIds: [],
            selectedImageIds: [],
            selectionBoundary: []
        ))

        // Snaps 1..6 contain sharedImg (400KB shared across snapshots) -> deletedImg (500KB) + sharedImg (400KB) = 900KB > 750KB
        for _ in 0..<6 {
            history.push(CanvasSnapshot(
                strokes: [],
                placedImages: [sharedImg],
                selectedStrokeIds: [],
                selectedImageIds: [],
                selectionBoundary: []
            ))
        }

        // Oldest snapshot pinning deletedImg (500KB) should be evicted so remaining <= maxRetainedBytes,
        // while keeping >= minRetainedSnapshots (6 snapshots sharing 400KB fit well under 750KB).
        XCTAssertLessThanOrEqual(history.estimatedUndoBytes, 750_000)
        XCTAssertEqual(history.undoStack.count, 6)
        XCTAssertFalse(history.undoStack[0].placedImages.contains { $0.id == deletedImg.id })
    }

    func testCanvasHistoryTrimForMemoryPressureKeepsRecentAndClearsRedo() {
        var history = CanvasHistory(maxSnapshots: 20)
        for i in 0..<12 {
            let stroke = Stroke(
                points: [CGPoint(x: i, y: 0), CGPoint(x: i + 10, y: 10)],
                color: .black,
                lineWidth: 2,
                isEraser: false
            )
            history.push(CanvasSnapshot(
                strokes: [stroke],
                placedImages: [],
                selectedStrokeIds: [],
                selectedImageIds: [],
                selectionBoundary: []
            ))
        }
        _ = history.undo(current: CanvasSnapshot(
            strokes: [],
            placedImages: [],
            selectedStrokeIds: [],
            selectedImageIds: [],
            selectionBoundary: []
        ))
        XCTAssertTrue(history.canRedo)

        history.trimForMemoryPressure(keepCount: 4)
        XCTAssertEqual(history.undoStack.count, 4)
        XCTAssertFalse(history.canRedo)
    }

    // MARK: - ImageDecodeHelper Downsampling Tests

    func testImageDecodeHelperDownsamplesOversizedImage() throws {
        // Generate a valid 1600x800 PNG in memory
        let width = 1600
        let height = 800
        let cs = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: cs,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            XCTFail("Failed to create bitmap context")
            return
        }
        ctx.setFillColor(CGColor(red: 0.2, green: 0.6, blue: 0.9, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        guard let cgImg = ctx.makeImage() else {
            XCTFail("Failed to make CGImage")
            return
        }
        let mutableData = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(mutableData, "public.png" as CFString, 1, nil) else {
            XCTFail("Failed to create PNG destination")
            return
        }
        CGImageDestinationAddImage(dest, cgImg, nil)
        XCTAssertTrue(CGImageDestinationFinalize(dest))

        let decoded = ImageDecodeHelper.decodeDownsampled(data: mutableData as Data, maxPixelDimension: 400)
        XCTAssertNotNil(decoded)
        #if os(iOS)
        let cgOut = decoded?.cgImage
        XCTAssertLessThanOrEqual(max(cgOut?.width ?? 0, cgOut?.height ?? 0), 400)
        #else
        let rep = decoded?.representations.first
        XCTAssertLessThanOrEqual(max(rep?.pixelsWide ?? 0, rep?.pixelsHigh ?? 0), 400)
        #endif
    }

    // MARK: - DrawingModel Memory Pressure Handling Tests

    func testDrawingModelHandleMemoryPressureClearsCachesAndPostsNotification() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let imgId = UUID()
        let imgData = makeSolidPNGData(width: 64, height: 64)
        let placed = PlacedImage(
            id: imgId,
            position: .zero,
            size: CGSize(width: 64, height: 64),
            imageData: imgData
        )
        if let decoded = ImageDecodeHelper.decodeForCanvas(placed) {
            model.imageCache[imgId] = decoded
        }
        XCTAssertNotNil(model.imageCache[imgId])

        let exp = expectation(forNotification: DrawingModel.trimCanvasCachesNotification, object: model)
        model.handleMemoryPressure(level: .background)
        wait(for: [exp], timeout: 2.0)

        // Image cache remains in background, clears on warning
        XCTAssertNotNil(model.imageCache[imgId])
        model.handleMemoryPressure(level: .warning)
        XCTAssertNil(model.imageCache[imgId])

        // Critical also trims undo history
        for i in 0..<15 {
            model.beginStroke(at: CGPoint(x: i * 10, y: 0), isEraser: false)
            model.addPoint(CGPoint(x: i * 10 + 5, y: 5))
            model.endStroke()
        }
        XCTAssertTrue(model.canUndo)
        model.handleMemoryPressure(level: .critical)
        XCTAssertTrue(model.canUndo)
    }

    // MARK: - PDFCanvasCache Lazy CGPDFDocument & Memory Trim Tests

    func testPDFCanvasCacheLazyDocumentAndMemoryTrim() throws {
        let pdfData = makeTwoPagePDFData()
        let sizes = [
            CodablePoint(CGPoint(x: 200, y: 300)),
            CodablePoint(CGPoint(x: 200, y: 300)),
        ]
        let cache = PDFCanvasCache(pdfData: pdfData, pageSizes: sizes)
        XCTAssertEqual(cache.pageCount, 2)

        let renderExp = expectation(description: "Render page 0 tile")
        var rendered = false
        cache.requestRender(pageIndex: 0, targetScale: 1.0, displayScale: 1.0, appearance: .original) {
            if !rendered {
                rendered = true
                renderExp.fulfill()
            }
        }
        wait(for: [renderExp], timeout: 5.0)
        XCTAssertNotNil(cache.bestCachedTile(for: 0, targetScale: 1.0, appearance: .original))

        cache.trimForMemoryPressure(keepVisiblePages: false)
        XCTAssertNil(cache.bestCachedTile(for: 0, targetScale: 1.0, appearance: .original))
    }

    // MARK: - MarkdownFileWatcher Parent-Dir Atomic Rename & App-Active Tests

    func testMarkdownFileWatcherDetectsAtomicRenameAndHonorsAppActive() throws {
        let mdURL = tempDir.appendingPathComponent("note.md")
        try "# Initial".write(to: mdURL, atomically: true, encoding: .utf8)

        let watcher = MarkdownFileWatcher()
        let changeExp = expectation(description: "Detected atomic write via parent directory")
        changeExp.assertForOverFulfill = false
        var observedText: String?

        watcher.startWatching(bookmarkData: nil, filePath: mdURL.path, initialContent: "# Initial") { newText in
            if newText == "# Updated Atomically" {
                observedText = newText
                changeExp.fulfill()
            }
        }

        // Suspend fallback poll so detection relies strictly on kernel event-driven sources
        watcher.setAppActive(false)
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.25) {
            try? "# Updated Atomically".write(to: mdURL, atomically: true, encoding: .utf8)
        }

        wait(for: [changeExp], timeout: 3.0)
        XCTAssertEqual(observedText, "# Updated Atomically")

        // Reactivate cleanly
        watcher.setAppActive(true)
        watcher.stop()
    }

    // MARK: - Helpers

    private func makeSolidPNGData(width: Int, height: Int) -> Data {
        let cs = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: cs,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ), let cg = ctx.makeImage() else {
            return Data()
        }
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil) else {
            return Data()
        }
        CGImageDestinationAddImage(dest, cg, nil)
        CGImageDestinationFinalize(dest)
        return data as Data
    }

    private func makeTwoPagePDFData() -> Data {
        let mutableData = NSMutableData()
        var mediaBox = CGRect(x: 0, y: 0, width: 200, height: 300)
        guard let consumer = CGDataConsumer(data: mutableData as CFMutableData),
              let ctx = CGContext(consumer: consumer, mediaBox: &mediaBox, nil) else {
            return Data()
        }
        for _ in 0..<2 {
            ctx.beginPDFPage(nil)
            ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
            ctx.fill(mediaBox)
            ctx.endPDFPage()
        }
        ctx.closePDF()
        return mutableData as Data
    }
}
