import XCTest
import CoreGraphics
@testable import Whiteboard

@MainActor
final class ExternalFileSessionTests: XCTestCase {
    private var tempDir: URL!
    private var externalDir: URL!
    private var store: BoardStore!
    private var testDefaults: UserDefaults!
    private var defaultsSuiteName: String!

    override func setUpWithError() throws {
        try super.setUpWithError()
        let base = FileManager.default.temporaryDirectory
            .appendingPathComponent("TissueBoxExternalSessionTests-\(UUID().uuidString)", isDirectory: true)
        tempDir = base.appendingPathComponent("Library", isDirectory: true)
        externalDir = base.appendingPathComponent("External", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: externalDir, withIntermediateDirectories: true)
        store = BoardStore(baseDirectory: tempDir)
        defaultsSuiteName = "com.tissuebox.tests.external.\(UUID().uuidString)"
        testDefaults = UserDefaults(suiteName: defaultsSuiteName)!
    }

    override func tearDownWithError() throws {
        if let suite = defaultsSuiteName {
            UserDefaults().removePersistentDomain(forName: suite)
        }
        if let base = tempDir?.deletingLastPathComponent() {
            try? FileManager.default.removeItem(at: base)
        }
        try super.tearDownWithError()
    }

    private func makeMinimalPDFData(pageCount: Int = 2) -> Data {
        let data = NSMutableData()
        guard let consumer = CGDataConsumer(data: data as CFMutableData) else { return Data() }
        var mediaBox = CGRect(x: 0, y: 0, width: 612, height: 792)
        guard let ctx = CGContext(consumer: consumer, mediaBox: &mediaBox, nil) else { return Data() }
        for _ in 0..<pageCount {
            ctx.beginPDFPage(nil)
            ctx.endPDFPage()
        }
        ctx.closePDF()
        return data as Data
    }

    func testDoubleClickWBFileDoesNotAutoAddUntilModifiedAndPromotesOnEdit() throws {
        let wbURL = externalDir.appendingPathComponent("Sketch.wb")
        let initialSave = SaveData(strokes: [], placedImages: [], fills: [], scenes: [])
        let encoded = try WBBinaryCodec.encode(initialSave)
        try encoded.write(to: wbURL)

        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertTrue(model.openDoubleClickedExternalFile(url: wbURL))

        // Opened transiently in standalone external mode: NOT added to boards or Recents
        XCTAssertTrue(model.isExternalFileSession)
        XCTAssertNil(model.currentBoardId)
        XCTAssertNotNil(model.pendingExternalFile)
        XCTAssertFalse(model.showWelcome)
        XCTAssertEqual(model.activeDisplayTitle, "Sketch")
        XCTAssertTrue(model.boards.isEmpty)
        XCTAssertTrue(model.recentFiles.isEmpty)

        let initialViewKey = model.workspaceViewKey
        let pendingLocKey = try XCTUnwrap(model.pendingExternalFile?.locationKey)
        model.fileLocationStore.save(.canvas(center: CGPoint(x: 120, y: 240), scale: 1.5), for: pendingLocKey)

        // First actual modification promotes into Tissue Box library & adds to Recents without changing workspaceViewKey
        model.selectTool(.pen)
        model.beginStroke(at: CGPoint(x: 10, y: 10), isEraser: false)
        model.addPoint(CGPoint(x: 50, y: 60))
        model.endStroke()

        let promotedId = try XCTUnwrap(model.currentBoardId)
        XCTAssertNil(model.pendingExternalFile)
        XCTAssertTrue(model.isExternalFileSession)
        XCTAssertEqual(model.workspaceViewKey, initialViewKey)
        XCTAssertEqual(model.boards.count, 1)
        XCTAssertEqual(model.boards.first?.id, promotedId)
        XCTAssertEqual(model.boards.first?.name, "Sketch")
        XCTAssertEqual(model.recentFiles.map { $0.deletingPathExtension().lastPathComponent }, [promotedId])

        // Last location migrated from transient locationKey to promoted library board ID
        let migratedLoc = model.fileLocationStore.location(for: promotedId)
        XCTAssertEqual(migratedLoc?.kind, .canvas)
        XCTAssertEqual(migratedLoc?.scale, 1.5)
        XCTAssertNil(model.fileLocationStore.location(for: pendingLocKey))

        // Double-clicking the same .wb file again reuses the existing Tissue Box board in standalone mode without duplicating
        let secondModel = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertTrue(secondModel.openDoubleClickedExternalFile(url: wbURL))
        XCTAssertTrue(secondModel.isExternalFileSession)
        XCTAssertEqual(secondModel.currentBoardId, promotedId)
        XCTAssertNil(secondModel.pendingExternalFile)
        XCTAssertEqual(secondModel.boards.count, 1)
        XCTAssertEqual(secondModel.strokes.count, 1)
    }

    func testDoubleClickPDFDoesNotPromoteOnViewChangesOnlyOnContentModification() throws {
        let pdfURL = externalDir.appendingPathComponent("Report.pdf")
        try makeMinimalPDFData(pageCount: 2).write(to: pdfURL)

        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertTrue(model.openDoubleClickedExternalFile(url: pdfURL))

        XCTAssertTrue(model.isExternalFileSession)
        XCTAssertTrue(model.isPDFMode)
        XCTAssertNil(model.currentBoardId)
        XCTAssertNotNil(model.pendingExternalFile)
        XCTAssertTrue(model.boards.isEmpty)
        XCTAssertTrue(model.recentFiles.isEmpty)

        // Pure viewing changes (scroll mode, appearance, page navigation) must NOT promote
        model.setPDFScrollMode(.twoPage)
        model.setPDFAppearance(.dim)
        model.goToPDFPage(1)
        XCTAssertNil(model.currentBoardId)
        XCTAssertNotNil(model.pendingExternalFile)
        XCTAssertTrue(model.boards.isEmpty)
        XCTAssertTrue(model.recentFiles.isEmpty)

        // Real modification (adding a bookmark) promotes into Tissue Box & Recents
        model.toggleBookmarkCurrentPDFPage()
        let promotedId = try XCTUnwrap(model.currentBoardId)
        XCTAssertNil(model.pendingExternalFile)
        XCTAssertEqual(model.boards.count, 1)
        XCTAssertEqual(model.boards.first?.id, promotedId)
        XCTAssertEqual(model.recentFiles.map { $0.deletingPathExtension().lastPathComponent }, [promotedId])
    }

    func testDoubleClickMarkdownDoesNotPromoteOnViewChangesOnlyOnContentModification() throws {
        let mdURL = externalDir.appendingPathComponent("README.md")
        try "# Hello\n\nInitial text".write(to: mdURL, atomically: true, encoding: .utf8)

        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertTrue(model.openDoubleClickedExternalFile(url: mdURL))

        XCTAssertTrue(model.isExternalFileSession)
        XCTAssertTrue(model.isMarkdownMode)
        XCTAssertNil(model.currentBoardId)
        XCTAssertNotNil(model.pendingExternalFile)
        XCTAssertTrue(model.boards.isEmpty)
        XCTAssertTrue(model.recentFiles.isEmpty)

        // View-only switches (double-click to edit, Esc to read, typography) must NOT promote
        model.updateMarkdownDocument({ $0.viewMode = .edit }, isContentModification: false)
        model.updateMarkdownDocument({ $0.viewMode = .read }, isContentModification: false)
        model.updateMarkdownDocument({ $0.fontSize = 19; $0.fontFamily = .serif }, isContentModification: false)
        XCTAssertNil(model.currentBoardId)
        XCTAssertNotNil(model.pendingExternalFile)
        XCTAssertTrue(model.boards.isEmpty)
        XCTAssertTrue(model.recentFiles.isEmpty)

        // Real edit promotes into Tissue Box & adds to Recents
        model.updateMarkdownDocument({ $0.source = "# Hello\n\nEdited text" }, markDiskDirty: true)
        let promotedId = try XCTUnwrap(model.currentBoardId)
        XCTAssertNil(model.pendingExternalFile)
        XCTAssertEqual(model.boards.count, 1)
        XCTAssertEqual(model.boards.first?.id, promotedId)
        XCTAssertEqual(model.boards.first?.linkedMarkdownPath, mdURL.standardizedFileURL.path)
        XCTAssertEqual(model.recentFiles.map { $0.deletingPathExtension().lastPathComponent }, [promotedId])
    }

    func testClosingExternalSessionInvokesCloseHookWithoutShowingWelcome() throws {
        let mdURL = externalDir.appendingPathComponent("Notes.md")
        try "# Quick Note".write(to: mdURL, atomically: true, encoding: .utf8)

        let model = DrawingModel(store: store, userDefaults: testDefaults)
        var closeExternalInvoked = false
        model.onRequestCloseExternalSession = {
            closeExternalInvoked = true
            return true
        }

        XCTAssertTrue(model.openDoubleClickedExternalFile(url: mdURL))
        XCTAssertFalse(model.showWelcome)

        model.closeBoard()
        XCTAssertTrue(closeExternalInvoked)
        XCTAssertFalse(model.showWelcome, "Closing a double-clicked file must never show the Welcome/Organizer window")
        XCTAssertTrue(model.boards.isEmpty, "Closing without modifying must not add the file to Tissue Box")
        XCTAssertTrue(model.recentFiles.isEmpty, "Closing without modifying must not add the file to Recents")
    }

    func testAddRecentStrictlyRejectsUnmanagedExternalURLsAndTrashingRemovesFromRecents() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let outsideURL = externalDir.appendingPathComponent("Outside.wb")
        try Data().write(to: outsideURL)

        // Unmanaged external URLs must never enter recentFiles
        model.addRecent(outsideURL)
        XCTAssertTrue(model.recentFiles.isEmpty)

        // Managed board added to Tissue Box enters recentFiles
        let boardId = model.createQuickBoard()
        XCTAssertEqual(model.recentFiles.map { $0.deletingPathExtension().lastPathComponent }, [boardId])

        // Trashing removes it from recentFiles too
        model.trashBoard(id: boardId, name: "Untitled Tissue")
        XCTAssertTrue(model.recentFiles.isEmpty)
    }
}
