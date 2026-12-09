import CoreGraphics
import Foundation
import XCTest
@testable import Whiteboard

@MainActor
final class FileLocationStoreTests: XCTestCase {

    private var tempDir: URL!
    private var store: BoardStore!
    private var defaultsSuiteName: String!
    private var testDefaults: UserDefaults!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("FileLocationStoreTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        store = BoardStore(baseDirectory: tempDir)
        defaultsSuiteName = "com.whiteboard.filelocationtests.\(UUID().uuidString)"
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

    func testPersistsAndReloadsPDFMarkdownAndCanvasLocationsAcrossStoreInstances() {
        let locStore = FileLocationStore(userDefaults: testDefaults)
        locStore.save(
            .pdf(pageIndex: 6, center: CGPoint(x: 10, y: 4800), scale: 1.6, scrollMode: .continuous, zoomMode: .free),
            for: "pdf-board"
        )
        locStore.save(
            .markdown(scrollRatio: 0.45, scrollTop: 900, maxScroll: 2000, editorScrollRatio: 0.42),
            for: "md-board"
        )
        locStore.scheduleSave(
            .canvas(center: CGPoint(x: -320, y: 640), scale: 1.4),
            for: "canvas-board"
        )
        locStore.flush()

        // Simulate app restart with a fresh FileLocationStore backed by the same UserDefaults
        let reloaded = FileLocationStore(userDefaults: testDefaults)
        let pdfLoc = reloaded.location(for: "pdf-board")
        XCTAssertEqual(pdfLoc?.kind, .pdf)
        XCTAssertEqual(pdfLoc?.pageIndex, 6)
        XCTAssertEqual(pdfLoc?.zoomMode, .free)
        XCTAssertEqual(pdfLoc?.scale ?? 0, 1.6, accuracy: 0.001)

        let mdLoc = reloaded.location(for: "md-board")
        XCTAssertEqual(mdLoc?.kind, .markdown)
        XCTAssertEqual(mdLoc?.scrollRatio ?? 0, 0.45, accuracy: 0.001)
        XCTAssertEqual(mdLoc?.scrollTop ?? 0, 900, accuracy: 0.001)
        XCTAssertEqual(mdLoc?.editorScrollRatio ?? 0, 0.42, accuracy: 0.001)

        let canvasLoc = reloaded.location(for: "canvas-board")
        XCTAssertEqual(canvasLoc?.kind, .canvas)
        XCTAssertEqual(canvasLoc?.centerX ?? 0, -320, accuracy: 0.001)
        XCTAssertEqual(canvasLoc?.centerY ?? 0, 640, accuracy: 0.001)
        XCTAssertEqual(canvasLoc?.scale ?? 0, 1.4, accuracy: 0.001)

        reloaded.remove(for: "pdf-board")
        XCTAssertNil(reloaded.location(for: "pdf-board"))
    }

    func testRestoredPDFViewportAndMarkdownScrollCalculations() {
        let pdf = PDFCanvasDocument(
            pdfData: Data(),
            pageSizes: Array(repeating: CodablePoint(CGPoint(x: 612, y: 792)), count: 8),
            pageGap: 24,
            scrollMode: .continuous,
            appearance: .original
        )
        let savedPDF = FileLastLocation.pdf(
            pageIndex: 4,
            center: CGPoint(x: 0, y: 3660),
            scale: 1.75,
            scrollMode: .continuous,
            zoomMode: .free
        )
        let restored = savedPDF.restoredPDFViewport(
            for: pdf,
            viewportSize: CGSize(width: 1200, height: 800),
            fallbackZoomMode: .fitWidth
        )
        XCTAssertEqual(restored.pageIndex, 4)
        XCTAssertEqual(restored.zoomMode, PDFZoomMode.free)
        XCTAssertEqual(restored.scale, 1.75, accuracy: 0.01)
        let restoredCenterY = (800 / 2 - restored.offset.height) / restored.scale
        XCTAssertEqual(restoredCenterY, 3660, accuracy: 2.0)

        // Markdown exact pixel vs proportional fallback
        let savedMD = FileLastLocation.markdown(scrollRatio: 0.5, scrollTop: 1000, maxScroll: 2000)
        XCTAssertEqual(savedMD.restoredMarkdownScrollTop(currentMaxScroll: 2020), 1000, accuracy: 0.1)
        XCTAssertEqual(savedMD.restoredMarkdownScrollTop(currentMaxScroll: 3000), 1500, accuracy: 0.1)
    }

    func testDrawingModelRestoresSavedCanvasAndPDFLocationsOnLoadBoard() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)

        // 1. Create a canvas board, move viewport, flush, switch away, and reload
        let canvasId = model.createQuickBoard()
        model.canRecordLastLocation = true
        model.currentViewportCenter = CGPoint(x: 420, y: -280)
        model.currentViewportScale = 1.5
        model.flushLastLocations()

        // Create a second board so currentBoardId changes
        let otherId = model.createQuickBoard()
        XCTAssertNotEqual(canvasId, otherId)

        // Reopen the first board -> pendingInitialCanvasLocation should match
        model.loadBoard(id: canvasId)
        XCTAssertEqual(model.pendingInitialCanvasLocation?.kind, .canvas)
        XCTAssertEqual(model.pendingInitialCanvasLocation?.centerX ?? 0, 420, accuracy: 0.01)
        XCTAssertEqual(model.pendingInitialCanvasLocation?.centerY ?? 0, -280, accuracy: 0.01)
        XCTAssertEqual(model.pendingInitialCanvasLocation?.scale ?? 0, 1.5, accuracy: 0.01)

        // 2. Persist a PDF board with a saved page 3 location and verify loadBoard restores it
        let pdfId = "pdf-restore-test"
        let pdfDoc = PDFCanvasDocument(
            pdfData: Data([0x25, 0x50, 0x44, 0x46]),
            pageSizes: Array(repeating: CodablePoint(CGPoint(x: 612, y: 792)), count: 6),
            pageGap: 24,
            scrollMode: .continuous,
            appearance: .original
        )
        let pdfSave = SaveData(
            strokes: [],
            placedImages: [],
            fills: [],
            scenes: [],
            shapes: [],
            textLabels: [],
            pdfDocument: pdfDoc,
            markdownDocument: nil
        )
        try store.saveBoardSync(id: pdfId, saveData: pdfSave)
        model.boards.insert(BoardMeta(id: pdfId, name: "Sample PDF", created: Date(), modified: Date(), pdfPageCount: 6), at: 0)
        model.fileLocationStore.save(
            .pdf(pageIndex: 3, center: CGPoint(x: 0, y: 2844), scale: 1.35, scrollMode: .continuous, zoomMode: .free),
            for: pdfId
        )

        model.loadBoard(id: pdfId)
        XCTAssertEqual(model.currentPDFPageIndex, 3)
        XCTAssertEqual(model.pdfZoomMode, .free)
        XCTAssertEqual(model.pendingInitialPDFLocation?.pageIndex, 3)
        XCTAssertTrue(model.needsPDFFit)

        // Trashing removes stored last location
        model.trashBoard(id: pdfId, name: "Sample PDF")
        XCTAssertNil(model.fileLocationStore.location(for: pdfId))
    }

    func testInteractiveMarkdownHTMLIncludesScrollRestoreBridge() {
        let built = MarkdownDocumentEngine.buildHTMLDocument(
            source: "# Chapter 1\n\nLong reading content.",
            options: MarkdownRenderOptions(
                isDarkMode: false,
                warmPaper: false,
                fontSize: 16,
                fontFamily: .sans,
                pageWidth: .comfortable,
                interactive: true,
                title: "Scroll Restore Test"
            )
        )
        XCTAssertTrue(built.html.contains("__tbRestoreScroll"))
        XCTAssertTrue(built.html.contains("scrollY:"))
        XCTAssertTrue(built.html.contains("maxScroll:"))
    }
}
