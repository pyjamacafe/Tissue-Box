import CoreGraphics
import PDFKit
import SwiftUI
import XCTest
@testable import Whiteboard

@MainActor
final class WhiteboardTests: XCTestCase {

    private var tempDir: URL!
    private var store: BoardStore!
    private var defaultsSuiteName: String!
    private var testDefaults: UserDefaults!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("WhiteboardTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        store = BoardStore(baseDirectory: tempDir)
        defaultsSuiteName = "com.whiteboard.tests.\(UUID().uuidString)"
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

    // MARK: - GeometryEngine Tests

    func testMakeCGPathHandlesTwoPointCatmullRomStroke() {
        let stroke = Stroke(
            points: [CGPoint(x: 10, y: 20), CGPoint(x: 50, y: 80)],
            color: .black,
            lineWidth: 3,
            isEraser: false,
            presetIndex: 0,
            isCatmullRom: true
        )
        let path = GeometryEngine.makeCGPath(for: stroke)
        XCTAssertNotNil(path)
        XCTAssertFalse(path!.isEmpty)
    }

    func testBoundingBoxSupportsNegativeCoordinatesAndPlacedImages() {
        let negStroke = Stroke(
            points: [CGPoint(x: -200, y: -150), CGPoint(x: -50, y: -25)],
            color: .black,
            lineWidth: 4,
            isEraser: false
        )
        let img = PlacedImage(
            position: CGPoint(x: -300, y: -250),
            size: CGSize(width: 40, height: 30),
            imageData: Data([0x00])
        )

        let box = GeometryEngine.boundingBox(of: [negStroke], images: [img], padding: 10)
        XCTAssertNotNil(box)
        XCTAssertEqual(box!.minX, -310, accuracy: 0.01)
        XCTAssertEqual(box!.minY, -260, accuracy: 0.01)
        XCTAssertEqual(box!.maxX, -38, accuracy: 0.01) // -50 + halfWidth(2) + padding(10)
        XCTAssertEqual(box!.maxY, -13, accuracy: 0.01) // -25 + halfWidth(2) + padding(10)

        // Image-only board still produces a valid bounding box
        let imgOnlyBox = GeometryEngine.boundingBox(of: [], images: [img], padding: 0)
        XCTAssertNotNil(imgOnlyBox)
        XCTAssertEqual(imgOnlyBox!.width, 40, accuracy: 0.01)
        XCTAssertEqual(imgOnlyBox!.height, 30, accuracy: 0.01)
    }

    func testResizedRectGuardsAgainstZeroDimensions() {
        XCTAssertNil(GeometryEngine.resizedRect(start: .zero, corner: 2, offset: CGSize(width: 10, height: 10)))
        XCTAssertNil(GeometryEngine.resizedRect(start: CGRect(x: 0, y: 0, width: 100, height: 0), corner: 2, offset: CGSize(width: 10, height: 10)))

        let valid = GeometryEngine.resizedRect(
            start: CGRect(x: 0, y: 0, width: 100, height: 50),
            corner: 2,
            offset: CGSize(width: 20, height: 5)
        )
        XCTAssertNotNil(valid)
        XCTAssertEqual(valid!.width, 120, accuracy: 0.01)
        XCTAssertEqual(valid!.height, 60, accuracy: 0.01) // aspect ratio preserved (2:1)
    }

    func testEraseFullStrokeDetectsSparseCrossingSegments() {
        // Long horizontal pen stroke with only 2 endpoints
        let penStroke = Stroke(
            points: [CGPoint(x: 0, y: 50), CGPoint(x: 200, y: 50)],
            color: .black,
            lineWidth: 2,
            isEraser: false,
            isSharpie: false
        )
        let sharpieStroke = Stroke(
            points: [CGPoint(x: 0, y: 50), CGPoint(x: 200, y: 50)],
            color: .red,
            lineWidth: 4,
            isEraser: false,
            isSharpie: true
        )
        // Vertical eraser crossing at x = 100 (far from both endpoints!)
        let eraser = Stroke(
            points: [CGPoint(x: 100, y: 0), CGPoint(x: 100, y: 100)],
            color: .white,
            lineWidth: 10,
            isEraser: true
        )

        let afterPenErase = GeometryEngine.erase(
            strokes: [penStroke, sharpieStroke],
            with: eraser,
            mode: .full,
            target: .pen
        )
        XCTAssertEqual(afterPenErase.count, 1)
        XCTAssertTrue(afterPenErase[0].isSharpie)
    }

    func testErasePartialSplitsStroke() {
        let penStroke = Stroke(
            points: (0...10).map { CGPoint(x: CGFloat($0) * 10, y: 0) },
            color: .black,
            lineWidth: 2,
            isEraser: false
        )
        let eraser = Stroke(
            points: [CGPoint(x: 50, y: -10), CGPoint(x: 50, y: 10)],
            color: .white,
            lineWidth: 12,
            isEraser: true
        )

        let result = GeometryEngine.erase(strokes: [penStroke], with: eraser, mode: .partial, target: .all)
        XCTAssertEqual(result.count, 2, "Stroke should be split into two segments around x=50")
    }

    // MARK: - CanvasHistory Tests

    func testCanvasHistoryEnforcesMaxSnapshotsAndRestoresImages() {
        var history = CanvasHistory(maxSnapshots: 3)
        let img = PlacedImage(position: CGPoint(x: 10, y: 10), size: CGSize(width: 50, height: 50), imageData: Data([1, 2, 3]))

        for i in 0..<5 {
            history.push(CanvasSnapshot(
                strokes: [Stroke(points: [CGPoint(x: CGFloat(i), y: 0), CGPoint(x: CGFloat(i + 1), y: 0)], color: .black, lineWidth: 2, isEraser: false)],
                placedImages: i == 4 ? [img] : [],
                selectedStrokeIds: [],
                selectedImageIds: [],
                selectionBoundary: []
            ))
        }

        XCTAssertEqual(history.undoStack.count, 3)

        let current = CanvasSnapshot(strokes: [], placedImages: [], selectedStrokeIds: [], selectedImageIds: [], selectionBoundary: [])
        let restored = history.undo(current: current)
        XCTAssertEqual(restored?.placedImages.count, 1)
        XCTAssertEqual(restored?.placedImages.first?.id, img.id)
    }

    // MARK: - BoardStore Tests

    func testBoardStoreCorruptedIndexIsBackedUpAndThrows() throws {
        try Data("not valid json".utf8).write(to: store.indexURL)
        XCTAssertThrowsError(try store.loadIndex()) { error in
            guard case BoardStoreError.corruptedIndex(let backupURL, _) = error else {
                XCTFail("Expected corruptedIndex error, got \(error)")
                return
            }
            XCTAssertNotNil(backupURL)
            XCTAssertTrue(FileManager.default.fileExists(atPath: backupURL!.path))
        }
    }

    func testBoardStoreTrashCleanupAndRestore() throws {
        let stroke = Stroke(points: [CGPoint(x: 0, y: 0), CGPoint(x: 20, y: 20)], color: .black, lineWidth: 2, isEraser: false)
        let img = PlacedImage(position: CGPoint(x: 5, y: 5), size: CGSize(width: 20, height: 20), imageData: Data([9, 8, 7]))
        try store.saveBoardSync(id: "board1", saveData: SaveData(strokes: [stroke], placedImages: [img]))

        let t0 = Date(timeIntervalSince1970: 1_700_000_000)
        let trashed = try store.trashBoard(id: "board1", name: "My Board", now: t0)
        XCTAssertEqual(trashed.count, 1)
        XCTAssertNotNil(trashed[0].fileName)
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.boardURL(for: "board1").path))

        // Restore into a new board ID and verify both strokes and placedImages survive
        let restored = try store.restoreBoard(id: "board1", newBoardId: "board2")
        XCTAssertEqual(restored.name, "My Board")
        XCTAssertEqual(restored.saveData.strokes.count, 1)
        XCTAssertEqual(restored.saveData.placedImages.count, 1)
        XCTAssertTrue(restored.remainingTrash.isEmpty)

        // Trash board2 and verify 31-day cleanup removes the file from .trash/
        let trashed2 = try store.trashBoard(id: "board2", name: "My Board", now: t0)
        let fileName = try XCTUnwrap(trashed2.first?.fileName)
        let trashedFileURL = store.trashDirectory.appendingPathComponent(fileName)
        XCTAssertTrue(FileManager.default.fileExists(atPath: trashedFileURL.path))

        let t31 = t0.addingTimeInterval(31 * 24 * 3600)
        let afterClean = store.cleanTrash(now: t31)
        XCTAssertTrue(afterClean.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: trashedFileURL.path))
    }

    // MARK: - DrawingModel Integration Tests

    func testLoadBoardClearsUndoStackAndFlushesPreviousBoard() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.createBoard(name: "Board A")
        let boardAId = try XCTUnwrap(model.currentBoardId)

        model.beginStroke(at: CGPoint(x: 0, y: 0), isEraser: false)
        model.addPoint(CGPoint(x: 100, y: 100))
        model.endStroke()
        XCTAssertEqual(model.strokes.count, 1)
        XCTAssertTrue(model.canUndo)

        // Immediately create & switch to Board B without waiting for 0.5s debounce
        model.createBoard(name: "Board B")
        XCTAssertFalse(model.canUndo)
        XCTAssertTrue(model.strokes.isEmpty)

        // Board A's stroke must have been flushed to disk before switching
        let savedA = try store.loadBoard(id: boardAId)
        XCTAssertEqual(savedA.strokes.count, 1)

        // Loading Board A must NOT push Board B onto undoStack
        model.loadBoard(id: boardAId)
        XCTAssertEqual(model.strokes.count, 1)
        XCTAssertFalse(model.canUndo)
    }

    func testMoveUndoRevertsToPreMovePosition() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.beginStroke(at: CGPoint(x: 10, y: 10), isEraser: false)
        model.addPoint(CGPoint(x: 50, y: 10))
        model.endStroke()
        let strokeId = model.strokes[0].id

        model.selectedStrokeIds = [strokeId]
        model.beginMove(at: CGPoint(x: 20, y: 10))
        model.moveSelected(by: CGSize(width: 100, height: 50))
        model.commitMove()

        XCTAssertEqual(model.strokes[0].points[0].x, 110, accuracy: 0.01)
        XCTAssertEqual(model.strokes[0].points[0].y, 60, accuracy: 0.01)

        // A single undo must revert directly to the pre-move position
        model.undo()
        XCTAssertEqual(model.strokes[0].points[0].x, 10, accuracy: 0.01)
        XCTAssertEqual(model.strokes[0].points[0].y, 10, accuracy: 0.01)
    }

    func testExportPNGAndPDFProduceValidData() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.beginStroke(at: CGPoint(x: -50, y: -50), isEraser: false)
        model.addPoint(CGPoint(x: 50, y: 50))
        model.endStroke()

        let (size, offset) = model.canvasBoundingRect()
        let png = model.pngData(size: size, offset: offset, scale: 2)
        let pdf = model.pdfData(size: size, offset: offset)

        XCTAssertNotNil(png)
        XCTAssertGreaterThan(png?.count ?? 0, 100)
        XCTAssertNotNil(pdf)
        XCTAssertGreaterThan(pdf?.count ?? 0, 100)
    }

    func testMigrateLegacyPresetIndices() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.appSettings.isDarkMode = false
        let redPreset = model.penSettings.lightPresets[1]
        model.strokes = [
            Stroke(points: [CGPoint(x: 0, y: 0), CGPoint(x: 10, y: 10)], color: redPreset, lineWidth: 2, isEraser: false, presetIndex: -1)
        ]

        model.migratePresetIndices()
        XCTAssertEqual(model.strokes[0].presetIndex, 1)
    }

    // MARK: - Performance & Storage Optimization Tests

    func testSpatialHashGridQueryAndIncrementalSync() {
        let grid = SpatialHashGrid(cellSize: 100)
        let s1 = Stroke(points: [CGPoint(x: 10, y: 10), CGPoint(x: 50, y: 50)], color: .black, lineWidth: 2, isEraser: false)
        let s2 = Stroke(points: [CGPoint(x: 1000, y: 1000), CGPoint(x: 1050, y: 1050)], color: .black, lineWidth: 2, isEraser: false)
        var strokes = [s1, s2]
        grid.sync(with: strokes)

        XCTAssertEqual(grid.queryIndices(in: CGRect(x: 0, y: 0, width: 100, height: 100)), [0])
        XCTAssertEqual(grid.queryIndices(in: CGRect(x: 950, y: 950, width: 150, height: 150)), [1])

        // Incremental single-stroke append
        let s3 = Stroke(points: [CGPoint(x: 20, y: 20), CGPoint(x: 40, y: 40)], color: .red, lineWidth: 2, isEraser: false)
        strokes.append(s3)
        grid.sync(with: strokes)
        XCTAssertEqual(grid.queryIndices(in: CGRect(x: 0, y: 0, width: 100, height: 100)), [0, 2])
    }

    func testRDPSimplificationReducesCollinearPoints() {
        // 50 collinear points along y = 0, then a sharp corner to (500, 100)
        var pts = (0..<50).map { CGPoint(x: CGFloat($0) * 10, y: 0) }
        pts.append(CGPoint(x: 490, y: 100))

        let simplified = GeometryEngine.simplifyRDP(pts, tolerance: 0.3)
        XCTAssertEqual(simplified.count, 3)
        XCTAssertEqual(simplified.first, pts.first)
        XCTAssertEqual(simplified.last, pts.last)
    }

    func testBoardStoreBinaryAssetRoundTripAndLegacyJSONCompat() throws {
        // 1. Binary plist + external image asset round-trip
        let stroke = Stroke(points: [CGPoint(x: 0, y: 0), CGPoint(x: 40, y: 40)], color: .blue, lineWidth: 3, isEraser: false)
        let imgData = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
        let img = PlacedImage(position: CGPoint(x: 10, y: 20), size: CGSize(width: 80, height: 60), imageData: imgData)

        try store.saveBoardSync(id: "bin1", saveData: SaveData(strokes: [stroke], placedImages: [img]))
        XCTAssertTrue(FileManager.default.fileExists(atPath: store.assetURL(for: img.id).path))

        let loaded = try store.loadBoard(id: "bin1")
        XCTAssertEqual(loaded.strokes.count, 1)
        XCTAssertEqual(loaded.placedImages.count, 1)
        XCTAssertEqual(loaded.placedImages[0].imageData, imgData)

        // 2. Legacy JSON `.wb` file written directly still decodes cleanly
        let legacyJSON = try JSONEncoder().encode(SaveData(strokes: [stroke], placedImages: [img]))
        try legacyJSON.write(to: store.boardURL(for: "legacy1"), options: .atomic)
        let loadedLegacy = try store.loadBoard(id: "legacy1")
        XCTAssertEqual(loadedLegacy.strokes.count, 1)
        XCTAssertEqual(loadedLegacy.placedImages.count, 1)
    }

    func testBoardStoreDiskThumbnails() {
        let fakePNG = Data([1, 2, 3, 4])
        XCTAssertNil(store.loadDiskThumbnail(for: "b1", isDark: false))
        store.saveDiskThumbnail(for: "b1", isDark: false, pngData: fakePNG)
        XCTAssertEqual(store.loadDiskThumbnail(for: "b1", isDark: false), fakePNG)

        store.invalidateDiskThumbnails(for: "b1")
        XCTAssertNil(store.loadDiskThumbnail(for: "b1", isDark: false))
    }

    func testStrokePathCacheCachesAndInvalidatesOnMove() {
        let cache = StrokePathCache()
        let stroke = Stroke(points: [CGPoint(x: 10, y: 10), CGPoint(x: 100, y: 100)], color: .black, lineWidth: 2, isEraser: false, isCatmullRom: true)
        let entry1 = cache.entry(for: stroke)
        XCTAssertNotNil(entry1)

        // Same stroke returns cached entry
        let entry2 = cache.entry(for: stroke)
        XCTAssertEqual(entry1?.bounds, entry2?.bounds)

        // Moved stroke (same ID, shifted points) invalidates and updates bounds
        let moved = Stroke(id: stroke.id, points: [CGPoint(x: 210, y: 210), CGPoint(x: 300, y: 300)], color: .black, lineWidth: 2, isEraser: false, isCatmullRom: true)
        let entry3 = cache.entry(for: moved)
        XCTAssertNotNil(entry3)
        XCTAssertNotEqual(entry1?.bounds, entry3?.bounds)
    }

    func testAddPointFiltersSubPixelDuplicates() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.beginStroke(at: CGPoint(x: 10, y: 10), isEraser: false)
        model.addPoint(CGPoint(x: 10.2, y: 10.2)) // too close, filtered
        model.addPoint(CGPoint(x: 10.5, y: 10.5)) // still too close, filtered
        model.addPoint(CGPoint(x: 20, y: 20))     // kept
        XCTAssertEqual(model.currentStroke?.points.count, 2)
    }

    func testToolHighlightColorAlwaysMatchesStrokeDisplayColor() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.selectPenPreset(5) // Blue
        model.beginStroke(at: CGPoint(x: 0, y: 0), isEraser: false)
        model.addPoint(CGPoint(x: 20, y: 20))
        model.endStroke()

        XCTAssertEqual(CodableColor(model.penColor), CodableColor(model.strokes[0].displayColor(for: model)))

        // Toggle Dark Mode — highlight and stroke must remain identical
        model.appSettings.isDarkMode = true
        XCTAssertEqual(CodableColor(model.penColor), CodableColor(model.strokes[0].displayColor(for: model)))

        // Persist and reload defaults in a new model instance
        model.saveDefaults()
        let reloaded = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertEqual(reloaded.penPresetIndex, 5)
        XCTAssertEqual(CodableColor(reloaded.penColor), CodableColor(reloaded.penPresets[5]))
    }

    func testQuickBoardCreationAndPermanentTrashDelete() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.createFolder(name: "Work")
        let folderId = model.folders[0].id

        let id1 = model.createQuickBoard(folderId: folderId)
        let id2 = model.createQuickBoard(folderId: folderId)

        XCTAssertEqual(model.boards.first(where: { $0.id == id1 })?.name, "Untitled Board")
        XCTAssertEqual(model.boards.first(where: { $0.id == id2 })?.name, "Untitled Board 2")
        XCTAssertEqual(model.folderName(forBoardId: id1), "Work")

        model.trashBoard(id: id1, name: "Untitled Board")
        model.trashBoard(id: id2, name: "Untitled Board 2")
        XCTAssertEqual(model.trashedBoards.count, 2)

        model.permanentlyDeleteTrashedBoard(id: id1)
        XCTAssertEqual(model.trashedBoards.count, 1)

        model.emptyTrash()
        XCTAssertTrue(model.trashedBoards.isEmpty)
    }

    // MARK: - Flood Fill (Option #2) Tests

    private func makeBoxStroke(rect: CGRect, closed: Bool = true, gap: CGFloat = 0) -> Stroke {
        var pts: [CGPoint] = [
            CGPoint(x: rect.minX, y: rect.minY),
            CGPoint(x: rect.maxX, y: rect.minY),
            CGPoint(x: rect.maxX, y: rect.maxY),
            CGPoint(x: rect.minX, y: rect.maxY),
        ]
        if closed {
            pts.append(CGPoint(x: rect.minX, y: rect.minY + gap))
        }
        return Stroke(points: pts, color: .black, lineWidth: 2, isEraser: false, isCatmullRom: false)
    }

    func testFloodFillEnclosedSquareSucceedsAndOpenShapeAborts() {
        let closedBox = makeBoxStroke(rect: CGRect(x: 0, y: 0, width: 100, height: 100), closed: true)
        let contours = FloodFillEngine.computeContours(at: CGPoint(x: 50, y: 50), strokes: [closedBox], gapTolerance: 0)
        XCTAssertNotNil(contours)
        XCTAssertEqual(contours?.count, 1)

        let shape = FillShape(contours: contours!, color: .blue, opacity: 0.5, presetIndex: 5)
        let path = shape.makeCGPath()
        XCTAssertTrue(path.contains(CGPoint(x: 50, y: 50), using: .evenOdd))
        XCTAssertFalse(path.contains(CGPoint(x: 150, y: 150), using: .evenOdd))

        // Sharp 4-edge rectangle must fill all four corners without cutting corner triangles
        let rectEdges = [
            Stroke(points: [CGPoint(x: 0, y: 0), CGPoint(x: 100, y: 0)], color: .black, lineWidth: 2, isEraser: false, isCatmullRom: false),
            Stroke(points: [CGPoint(x: 100, y: 0), CGPoint(x: 100, y: 100)], color: .black, lineWidth: 2, isEraser: false, isCatmullRom: false),
            Stroke(points: [CGPoint(x: 100, y: 100), CGPoint(x: 0, y: 100)], color: .black, lineWidth: 2, isEraser: false, isCatmullRom: false),
            Stroke(points: [CGPoint(x: 0, y: 100), CGPoint(x: 0, y: 0)], color: .black, lineWidth: 2, isEraser: false, isCatmullRom: false),
        ]
        let rectContours = FloodFillEngine.computeContours(at: CGPoint(x: 50, y: 50), strokes: rectEdges, gapTolerance: 2.5)
        XCTAssertNotNil(rectContours)
        let rectPath = FillShape(contours: rectContours!, color: .blue).makeCGPath()
        XCTAssertTrue(rectPath.contains(CGPoint(x: 2, y: 2), using: .evenOdd), "Top-left corner should be filled")
        XCTAssertTrue(rectPath.contains(CGPoint(x: 98, y: 2), using: .evenOdd), "Top-right corner should be filled")
        XCTAssertTrue(rectPath.contains(CGPoint(x: 98, y: 98), using: .evenOdd), "Bottom-right corner should be filled")
        XCTAssertTrue(rectPath.contains(CGPoint(x: 2, y: 98), using: .evenOdd), "Bottom-left corner should be filled")

        // Open shape (missing left edge) must abort with nil (no bleeding!)
        let openBox = makeBoxStroke(rect: CGRect(x: 0, y: 0, width: 100, height: 100), closed: false)
        XCTAssertNil(FloodFillEngine.computeContours(at: CGPoint(x: 50, y: 50), strokes: [openBox], gapTolerance: 2.5))
    }

    func testFloodFillPreservesInteriorHoleWithEvenOddRule() {
        let outer = makeBoxStroke(rect: CGRect(x: 0, y: 0, width: 120, height: 120), closed: true)
        let inner = makeBoxStroke(rect: CGRect(x: 40, y: 40, width: 40, height: 40), closed: true)

        // Tap inside the ring (between outer and inner)
        let contours = FloodFillEngine.computeContours(at: CGPoint(x: 20, y: 60), strokes: [outer, inner], gapTolerance: 0)
        XCTAssertNotNil(contours)
        XCTAssertEqual(contours?.count, 2, "Ring fill should produce outer contour + inner hole contour")

        let path = FillShape(contours: contours!, color: .red).makeCGPath()
        XCTAssertTrue(path.contains(CGPoint(x: 20, y: 60), using: .evenOdd), "Ring interior should be filled")
        XCTAssertFalse(path.contains(CGPoint(x: 60, y: 60), using: .evenOdd), "Center hole should remain unfilled")
    }

    func testFloodFillGapToleranceAndPersistenceAndUndo() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.createBoard(name: "Fill Test")
        let boardId = try XCTUnwrap(model.currentBoardId)

        // Small 4pt gap at top-left corner
        let gappedBox = makeBoxStroke(rect: CGRect(x: 0, y: 0, width: 100, height: 100), closed: true, gap: 4)
        model.strokes = [gappedBox]

        // Strict mode (gapTolerance = 0) should refuse to bleed through the 4pt gap
        model.fillSettings.gapTolerance = 0
        XCTAssertFalse(model.floodFill(at: CGPoint(x: 50, y: 50)))

        // Auto mode (gapTolerance = 2.5 => 5pt closing) should fill cleanly
        model.fillSettings.gapTolerance = 2.5
        XCTAssertTrue(model.floodFill(at: CGPoint(x: 50, y: 50)))
        XCTAssertEqual(model.fills.count, 1)

        // Persist and reload from BoardStore
        model.flushAutoSave()
        let loaded = try store.loadBoard(id: boardId)
        XCTAssertEqual(loaded.fills.count, 1)

        // Undo removes the fill, Redo restores it
        model.undo()
        XCTAssertTrue(model.fills.isEmpty)
        model.redo()
        XCTAssertEqual(model.fills.count, 1)

        // Replace mode (default): refilling the same region replaces the prior fill
        model.fillSettings.overlapMode = .replace
        model.selectFillPreset(1) // Red
        XCTAssertTrue(model.floodFill(at: CGPoint(x: 50, y: 50)))
        XCTAssertEqual(model.fills.count, 1, "Replace mode should replace the existing fill in that region")
        XCTAssertEqual(model.fills[0].presetIndex, 1)

        // Blend mode: refilling the same region layers a new fill on top
        model.fillSettings.overlapMode = .blend
        model.selectFillPreset(4) // Green
        XCTAssertTrue(model.floodFill(at: CGPoint(x: 50, y: 50)))
        XCTAssertEqual(model.fills.count, 2, "Blend mode should keep both fills layered")
    }

    func testPencilDoubleTapTogglesEraserAndRestoresPreviousTool() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertEqual(model.eraserSettings.eraseTarget, .all)

        // Pen -> Eraser (preserves .all) -> Pen
        model.selectTool(.pen)
        model.toggleEraserFromPencil()
        XCTAssertEqual(model.currentTool, .eraser)
        XCTAssertEqual(model.eraserSettings.eraseTarget, .all)
        model.toggleEraserFromPencil()
        XCTAssertEqual(model.currentTool, .pen)

        // User-chosen eraseTarget (.sharpie) is preserved across tool switches and toggles
        model.eraserSettings.eraseTarget = .sharpie
        model.selectTool(.sharpie)
        model.toggleEraserFromPencil()
        XCTAssertEqual(model.currentTool, .eraser)
        XCTAssertEqual(model.eraserSettings.eraseTarget, .sharpie)
        model.toggleEraserFromPencil()
        XCTAssertEqual(model.currentTool, .sharpie)

        model.selectTool(.fill)
        model.toggleEraserFromPencil()
        XCTAssertEqual(model.currentTool, .eraser)
        XCTAssertEqual(model.eraserSettings.eraseTarget, .sharpie)
        model.toggleEraserFromPencil()
        XCTAssertEqual(model.currentTool, .fill)

        model.selectTool(.highlighter)
        model.toggleEraserFromPencil()
        XCTAssertEqual(model.currentTool, .eraser)
        XCTAssertEqual(model.eraserSettings.eraseTarget, .sharpie)
        model.toggleEraserFromPencil()
        XCTAssertEqual(model.currentTool, .highlighter)

        // Squeeze cycles Pen -> Sharpie -> Highlighter -> Fill -> Select -> Pen (and Eraser -> Pen)
        model.selectTool(.pen)
        model.cycleToolFromPencil()
        XCTAssertEqual(model.currentTool, .sharpie)
        model.cycleToolFromPencil()
        XCTAssertEqual(model.currentTool, .highlighter)
        model.cycleToolFromPencil()
        XCTAssertEqual(model.currentTool, .fill)
        model.cycleToolFromPencil()
        XCTAssertEqual(model.currentTool, .select)
        model.cycleToolFromPencil()
        XCTAssertEqual(model.currentTool, .pen)

        model.selectTool(.eraser)
        model.cycleToolFromPencil()
        XCTAssertEqual(model.currentTool, .pen)
    }

    func testScenesCRUDNavigationAndPersistence() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.createBoard(name: "Scenes Test")
        let boardId = try XCTUnwrap(model.currentBoardId)

        // New tissue automatically starts with Scene 1 capturing the default canvas view
        XCTAssertEqual(model.scenes.count, 1)
        let s1 = model.scenes[0]
        XCTAssertEqual(s1.name, "Scene 1")
        XCTAssertEqual(model.activeSceneId, s1.id)
        model.currentViewportCenter = CGPoint(x: 500, y: 350)
        model.currentViewportScale = 1.0
        model.captureDefaultSceneIfNeeded()
        XCTAssertEqual(model.scenes[0].center.x, 500, accuracy: 0.01)
        XCTAssertEqual(model.scenes[0].center.y, 350, accuracy: 0.01)

        // Subsequent panning must not overwrite Scene 1
        model.currentViewportCenter = CGPoint(x: 1200, y: 900)
        model.captureDefaultSceneIfNeeded()
        XCTAssertEqual(model.scenes[0].center.x, 500, accuracy: 0.01)
        XCTAssertEqual(model.scenes[0].center.y, 350, accuracy: 0.01)

        // Creating another board must clear stale viewport coordinates before capture
        let secondModel = DrawingModel(store: store, userDefaults: testDefaults)
        secondModel.currentViewportCenter = CGPoint(x: 2400, y: 1800)
        secondModel.createBoard(name: "Fresh Tissue")
        XCTAssertEqual(secondModel.scenes[0].center.x, 0, accuracy: 0.01)
        XCTAssertEqual(secondModel.scenes[0].center.y, 0, accuracy: 0.01)
        secondModel.currentViewportCenter = CGPoint(x: 597, y: 417)
        secondModel.captureDefaultSceneIfNeeded()
        XCTAssertEqual(secondModel.scenes[0].center.x, 597, accuracy: 0.01)
        XCTAssertEqual(secondModel.scenes[0].center.y, 417, accuracy: 0.01)

        model.currentViewportCenter = CGPoint(x: 800, y: -300)
        model.currentViewportScale = 0.75
        let s2 = model.addScene(name: "Architecture")
        XCTAssertEqual(s2.name, "Architecture")
        XCTAssertEqual(model.scenes.count, 2)
        XCTAssertEqual(model.activeSceneId, s2.id)

        // Navigation wraps around cleanly
        model.goToNextScene()
        XCTAssertEqual(model.activeSceneId, s1.id)
        XCTAssertEqual(model.pendingSceneNavigation?.id, s1.id)
        model.goToPreviousScene()
        XCTAssertEqual(model.activeSceneId, s2.id)

        // Rename, update viewport, and reorder
        model.renameScene(id: s1.id, to: "Intro")
        XCTAssertEqual(model.scenes[0].name, "Intro")
        model.currentViewportCenter = CGPoint(x: 42, y: 84)
        model.updateSceneToCurrentView(id: s1.id)
        XCTAssertEqual(model.scenes[0].center.x, 42, accuracy: 0.01)
        model.moveScene(id: s2.id, direction: -1)
        XCTAssertEqual(model.scenes[0].id, s2.id)
        model.moveScenes(fromOffsets: IndexSet(integer: 1), toOffset: 0)
        XCTAssertEqual(model.scenes[0].id, s1.id)
        model.moveScenes(fromOffsets: IndexSet(integer: 1), toOffset: 0)
        XCTAssertEqual(model.scenes[0].id, s2.id)

        // Persist and reload from disk
        model.flushAutoSave()
        let loaded = try store.loadBoard(id: boardId)
        XCTAssertEqual(loaded.scenes.count, 2)
        XCTAssertEqual(loaded.scenes[0].name, "Architecture")
        XCTAssertEqual(loaded.scenes[1].name, "Intro")

        // Delete
        model.deleteScene(id: s2.id)
        XCTAssertEqual(model.scenes.count, 1)
    }

    func testEraserFillTargetErasesOnlyFillsAndNotStrokes() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let rectEdges = [
            Stroke(points: [CGPoint(x: 0, y: 0), CGPoint(x: 100, y: 0)], color: .black, lineWidth: 2, isEraser: false, isCatmullRom: false),
            Stroke(points: [CGPoint(x: 100, y: 0), CGPoint(x: 100, y: 100)], color: .black, lineWidth: 2, isEraser: false, isCatmullRom: false),
            Stroke(points: [CGPoint(x: 100, y: 100), CGPoint(x: 0, y: 100)], color: .black, lineWidth: 2, isEraser: false, isCatmullRom: false),
            Stroke(points: [CGPoint(x: 0, y: 100), CGPoint(x: 0, y: 0)], color: .black, lineWidth: 2, isEraser: false, isCatmullRom: false),
        ]
        model.strokes = rectEdges
        XCTAssertTrue(model.floodFill(at: CGPoint(x: 50, y: 50)))
        XCTAssertEqual(model.fills.count, 1)

        // Erase across both the fill and the border strokes with target = .fill
        model.eraserSettings.eraseTarget = .fill
        model.beginStroke(at: CGPoint(x: 0, y: 50), isEraser: true)
        model.addPoint(CGPoint(x: 50, y: 50))
        model.addPoint(CGPoint(x: 100, y: 50))
        model.endStroke()

        XCTAssertTrue(model.fills.isEmpty, "Fill target should erase the touched fill")
        XCTAssertEqual(model.strokes.count, 4, "Fill target must leave pen/sharpie strokes untouched")
    }

    func testCopyPasteLassoMovesOnlyPastedItems() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let origStroke = Stroke(points: [CGPoint(x: 10, y: 10), CGPoint(x: 40, y: 40)], color: .black, lineWidth: 2, isEraser: false)
        let origFill = FillShape(contours: [[CGPoint(x: 10, y: 10), CGPoint(x: 40, y: 10), CGPoint(x: 40, y: 40), CGPoint(x: 10, y: 40)]], color: .blue)
        model.strokes = [origStroke]
        model.fills = [origFill]
        model.selectedStrokeIds = [origStroke.id]
        model.selectedFillIds = [origFill.id]
        model.selectionBoundary = [CGPoint(x: 0, y: 0), CGPoint(x: 50, y: 0), CGPoint(x: 50, y: 50), CGPoint(x: 0, y: 50)]
        model.lastCanvasTapLocation = CGPoint(x: 25, y: 25)

        model.copySelected()
        model.paste()

        XCTAssertEqual(model.strokes.count, 2)
        XCTAssertEqual(model.fills.count, 2)
        // Original IDs must NOT remain selected
        XCTAssertFalse(model.selectedStrokeIds.contains(origStroke.id))
        XCTAssertFalse(model.selectedFillIds.contains(origFill.id))

        // Dragging the pasted selection must move ONLY the pasted copy, leaving originals at (10, 10)
        model.beginMove(at: CGPoint(x: 40, y: 40))
        model.moveSelected(by: CGSize(width: 200, height: 100))
        model.commitMove()

        let stillOrigStroke = model.strokes.first(where: { $0.id == origStroke.id })!
        let stillOrigFill = model.fills.first(where: { $0.id == origFill.id })!
        XCTAssertEqual(stillOrigStroke.points[0].x, 10, accuracy: 0.01)
        XCTAssertEqual(stillOrigFill.contours[0][0].x, 10, accuracy: 0.01)

        let pastedStroke = model.strokes.first(where: { $0.id != origStroke.id })!
        let pastedFill = model.fills.first(where: { $0.id != origFill.id })!
        XCTAssertEqual(pastedStroke.points[0].x, 234, accuracy: 0.01) // 10 + 24 + 200
        XCTAssertEqual(pastedFill.contours[0][0].x, 234, accuracy: 0.01)
    }

    private func makeTestPNGData(width: Int, height: Int, opaque: Bool = false) -> Data {
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = opaque ? CGImageAlphaInfo.noneSkipLast.rawValue : CGImageAlphaInfo.premultipliedLast.rawValue
        let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: colorSpace, bitmapInfo: bitmapInfo)!
        ctx.setFillColor(CGColor(red: 0.2, green: 0.6, blue: 0.9, alpha: 1.0))
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let cgImg = ctx.makeImage()!
        let rep = NSBitmapImageRep(cgImage: cgImg)
        return rep.representation(using: .png, properties: [:])!
    }

    func testAddImagePreservesRetinaResolutionCentersInViewportAndClearsFillSelection() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.currentViewportCenter = CGPoint(x: 1500, y: -600)
        model.selectedFillIds = [UUID()]

        // 2000x1000 image -> visual size 400x200, stored pixel resolution 1200x600 (Retina-sharp)
        let pngData = makeTestPNGData(width: 2000, height: 1000, opaque: false)
        XCTAssertTrue(model.addImage(data: pngData))
        XCTAssertEqual(model.placedImages.count, 1)

        let placed = model.placedImages[0]
        XCTAssertEqual(placed.cgSize.width, 400, accuracy: 1)
        XCTAssertEqual(placed.cgSize.height, 200, accuracy: 1)
        // Centered on currentViewportCenter (1500, -600) -> origin (1300, -700)
        XCTAssertEqual(placed.cgPosition.x, 1300, accuracy: 1)
        XCTAssertEqual(placed.cgPosition.y, -700, accuracy: 1)
        // Stored pixels should be 1200x600 (not blurry 400x200)
        let decoded = NSBitmapImageRep(data: placed.imageData)
        XCTAssertEqual(decoded?.pixelsWide, 1200)
        XCTAssertEqual(decoded?.pixelsHigh, 600)
        // Stale fill selection must be cleared
        XCTAssertTrue(model.selectedFillIds.isEmpty)
        XCTAssertEqual(model.selectedImageIds, [placed.id])
    }

    func testPasteSystemClipboardImage() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let pngData = makeTestPNGData(width: 300, height: 200, opaque: true)
        let pb = NSPasteboard.general
        let savedString = pb.string(forType: .string)
        defer {
            pb.clearContents()
            if let savedString {
                pb.setString(savedString, forType: .string)
            }
        }
        pb.clearContents()
        pb.setData(pngData, forType: .png)

        model.paste()
        XCTAssertEqual(model.placedImages.count, 1)
        XCTAssertEqual(model.placedImages[0].cgSize.width, 300, accuracy: 1)
        XCTAssertEqual(model.placedImages[0].cgSize.height, 200, accuracy: 1)
    }

    func testConfigurableToolbarPinReorderUnpinAndPersistence() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertEqual(model.pinnedToolbarItems, ToolbarItemID.defaultPinned)
        XCTAssertTrue(model.unpinnedToolbarItems.contains(.undo))

        // Pin Undo before Scenes
        model.pinToolbarItem(.undo, before: .scenes)
        XCTAssertTrue(model.pinnedToolbarItems.contains(.undo))
        XCTAssertFalse(model.unpinnedToolbarItems.contains(.undo))
        let undoIdx = model.pinnedToolbarItems.firstIndex(of: .undo)!
        let scenesIdx = model.pinnedToolbarItems.firstIndex(of: .scenes)!
        XCTAssertLessThan(undoIdx, scenesIdx)

        // Unpin Sharpie -> moves to unpinned list
        model.unpinToolbarItem(.sharpie)
        XCTAssertFalse(model.pinnedToolbarItems.contains(.sharpie))
        XCTAssertTrue(model.unpinnedToolbarItems.contains(.sharpie))

        // Persists across reload
        let reloaded = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertEqual(reloaded.pinnedToolbarItems, model.pinnedToolbarItems)

        // Reset restores defaults
        reloaded.resetToolbarLayout()
        XCTAssertEqual(reloaded.pinnedToolbarItems, ToolbarItemID.defaultPinned)
    }

    func testShapeRecognitionSnapsLineCircleAndRectangle() {
        // Straight-ish line
        let linePts = (0...10).map { i in CGPoint(x: CGFloat(i) * 15, y: sin(CGFloat(i)) * 1.5) }
        let snappedLine = GeometryEngine.recognizeShape(from: linePts)
        XCTAssertNotNil(snappedLine)
        XCTAssertEqual(snappedLine?.first?.x ?? -1, 0, accuracy: 0.1)
        XCTAssertEqual(snappedLine?.last?.x ?? -1, 150, accuracy: 0.1)

        // Circle
        let circlePts = (0...32).map { i -> CGPoint in
            let a = (CGFloat(i) / 32.0) * .pi * 2
            return CGPoint(x: 100 + cos(a) * 50, y: 100 + sin(a) * 50)
        }
        let snappedCircle = GeometryEngine.recognizeShape(from: circlePts)
        XCTAssertNotNil(snappedCircle)
        XCTAssertEqual(snappedCircle?.count, 65)

        // Rectangle
        var rectPts: [CGPoint] = []
        for i in 0..<10 { rectPts.append(CGPoint(x: CGFloat(i) * 10, y: 0)) }
        for i in 0..<10 { rectPts.append(CGPoint(x: 100, y: CGFloat(i) * 8)) }
        for i in 0..<10 { rectPts.append(CGPoint(x: 100 - CGFloat(i) * 10, y: 80)) }
        for i in 0...10 { rectPts.append(CGPoint(x: 0, y: 80 - CGFloat(i) * 8)) }
        let snappedRect = GeometryEngine.recognizeShape(from: rectPts)
        XCTAssertNotNil(snappedRect)
    }

    func testDuplicateRecolorTransformPinAndScenesPDFExport() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.createBoard(name: "Deck")
        let boardId = try XCTUnwrap(model.currentBoardId)

        // Pin/favorite board
        model.togglePinBoard(id: boardId)
        XCTAssertTrue(model.boards.first(where: { $0.id == boardId })?.isPinned == true)

        // Stroke + selection duplicate, recolor, transform
        model.beginStroke(at: CGPoint(x: 0, y: 0), isEraser: false)
        model.addPoint(CGPoint(x: 100, y: 0))
        model.endStroke()
        let origId = model.strokes[0].id
        model.selectedStrokeIds = [origId]

        model.duplicateSelected()
        XCTAssertEqual(model.strokes.count, 2)
        XCTAssertFalse(model.selectedStrokeIds.contains(origId))

        model.recolorSelected(to: model.penPresets[1], presetIndex: 1)
        let dupStroke = model.strokes.first(where: { $0.id != origId })!
        XCTAssertEqual(dupStroke.presetIndex, 1)

        let beforeWidth = abs(dupStroke.points.last!.x - dupStroke.points.first!.x)
        model.transformSelected(scale: 1.5, rotation: 0)
        let scaledDup = model.strokes.first(where: { $0.id != origId })!
        let afterWidth = abs(scaledDup.points.last!.x - scaledDup.points.first!.x)
        XCTAssertEqual(afterWidth, beforeWidth * 1.5, accuracy: 0.5)

        // Multi-page Scenes PDF export
        model.addScene(name: "Slide 2")
        let pdf = model.scenesPDFData()
        XCTAssertNotNil(pdf)
        XCTAssertGreaterThan(pdf?.count ?? 0, 200)
    }

    func testRotationAngleSnappingCardinalAndStep() {
        // Light cardinal snap within 4° of 0°, 90°, -90°, 180°
        let near90 = (90.0 - 2.5) * .pi / 180.0
        let snap90 = GeometryEngine.snapRotationAngle(near90, snapToStep: false)
        XCTAssertTrue(snap90.snapped)
        XCTAssertEqual(snap90.angle, .pi / 2, accuracy: 1e-5)

        let nearZero = (3.0) * .pi / 180.0
        let snap0 = GeometryEngine.snapRotationAngle(nearZero, snapToStep: false)
        XCTAssertTrue(snap0.snapped)
        XCTAssertEqual(snap0.angle, 0, accuracy: 1e-5)

        // Outside cardinal threshold should not snap when Shift is not held
        let freeAngle = 37.0 * .pi / 180.0
        let unsnapped = GeometryEngine.snapRotationAngle(freeAngle, snapToStep: false)
        XCTAssertFalse(unsnapped.snapped)
        XCTAssertEqual(unsnapped.angle, freeAngle, accuracy: 1e-5)

        // Shift-snap locks to nearest 15°
        let stepSnapped = GeometryEngine.snapRotationAngle(37.0 * .pi / 180.0, snapToStep: true)
        XCTAssertTrue(stepSnapped.snapped)
        XCTAssertEqual(stepSnapped.angle, 30.0 * .pi / 180.0, accuracy: 1e-5)
    }

    func testRotationHandleDragAndResetForStrokesAndPlacedImages() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.currentTool = .select

        // 1) Stroke drag-rotation via handle + single undo + reset
        let s = Stroke(points: [CGPoint(x: 0, y: 0), CGPoint(x: 100, y: 0)], color: .black, lineWidth: 2, isEraser: false)
        model.strokes = [s]
        model.selectedStrokeIds = [s.id]
        XCTAssertFalse(model.canResetSelectionRotation)

        let geom = try XCTUnwrap(model.rotationHandleGeometry(scale: 1.0))
        XCTAssertTrue(model.hitTestRotateHandle(geom.handleCenter, scale: 1.0))
        XCTAssertFalse(model.hitTestRotateHandle(CGPoint(x: 500, y: 500), scale: 1.0))

        // Drag handle 90° clockwise (from north (50, -28) to east (50 + 28, 0))
        model.beginRotate(at: geom.handleCenter, scale: 1.0)
        XCTAssertTrue(model.isRotating)
        model.updateRotate(to: CGPoint(x: geom.pivot.x + 15, y: geom.pivot.y - 25), snapTo15Degrees: false)
        model.updateRotate(to: CGPoint(x: geom.pivot.x + 28, y: geom.pivot.y), snapTo15Degrees: false)
        model.commitRotate()

        XCTAssertFalse(model.isRotating)
        XCTAssertTrue(model.canResetSelectionRotation)
        XCTAssertEqual(model.selectionRotationAngle, .pi / 2, accuracy: 1e-4)
        XCTAssertEqual(model.activeRotationLabel, "90°")
        // Horizontal segment (0,0)-(100,0) rotated +90° around (50,0) -> vertical (50,-50)-(50,50)
        XCTAssertEqual(model.strokes[0].points[0].x, 50, accuracy: 0.1)
        XCTAssertEqual(model.strokes[0].points[0].y, -50, accuracy: 0.1)
        XCTAssertEqual(model.strokes[0].points[1].x, 50, accuracy: 0.1)
        XCTAssertEqual(model.strokes[0].points[1].y, 50, accuracy: 0.1)

        // Reset Rotation brings stroke back to horizontal (0,0)-(100,0)
        model.resetSelectionRotation()
        XCTAssertFalse(model.canResetSelectionRotation)
        XCTAssertEqual(model.strokes[0].points[0].x, 0, accuracy: 0.1)
        XCTAssertEqual(model.strokes[0].points[0].y, 0, accuracy: 0.1)
        XCTAssertEqual(model.strokes[0].points[1].x, 100, accuracy: 0.1)
        XCTAssertEqual(model.strokes[0].points[1].y, 0, accuracy: 0.1)

        // Undo reverts Reset Rotation (back to 90°), second undo reverts the whole handle drag in 1 step
        model.undo()
        XCTAssertEqual(model.strokes[0].points[0].x, 50, accuracy: 0.1)
        model.undo()
        XCTAssertEqual(model.strokes[0].points[0].x, 0, accuracy: 0.1)

        // 2) PlacedImage rotation via handle, persistence across re-select, rotated corner hit-test, and BoardStore round-trip
        model.clearSelection()
        let imgData = makeTestPNGData(width: 80, height: 40, opaque: true)
        let img = PlacedImage(position: CGPoint(x: 100, y: 100), size: CGSize(width: 80, height: 40), imageData: imgData)
        model.placedImages = [img]
        model.selectedImageIds = [img.id]

        let imgGeom = try XCTUnwrap(model.rotationHandleGeometry(scale: 1.0))
        model.beginRotate(at: imgGeom.handleCenter, scale: 1.0)
        // Drag 45° clockwise with Shift-snap
        let targetPt = CGPoint(x: imgGeom.pivot.x + 40, y: imgGeom.pivot.y - 40)
        model.updateRotate(to: targetPt, snapTo15Degrees: true)
        model.commitRotate()

        XCTAssertEqual(model.placedImages[0].rotation, .pi / 4, accuracy: 1e-4)
        // Rotated corner hit-test should hit the rotated top-left corner
        let rotatedCorners = model.placedImages[0].rotatedCorners()
        let cornerHit = model.hitTestResizeHandle(rotatedCorners[0], scale: 1.0)
        XCTAssertEqual(cornerHit?.imgId, img.id)
        XCTAssertEqual(cornerHit?.corner, 0)

        // Persist through BoardStore binary plist and verify rotation survives
        try store.saveBoardSync(id: "rot_board", saveData: SaveData(strokes: [], placedImages: model.placedImages))
        let reloaded = try store.loadBoard(id: "rot_board")
        XCTAssertEqual(reloaded.placedImages.count, 1)
        XCTAssertEqual(reloaded.placedImages[0].rotation, .pi / 4, accuracy: 1e-4)

        // Deselect and re-select: Reset Rotation should STILL be enabled for rotated image
        model.clearSelection()
        model.selectedImageIds = [img.id]
        XCTAssertTrue(model.canResetSelectionRotation)
        XCTAssertEqual(model.activeRotationLabel, "45°")
        model.resetSelectionRotation()
        XCTAssertEqual(model.placedImages[0].rotation, 0, accuracy: 1e-5)
        XCTAssertFalse(model.canResetSelectionRotation)
    }

    func testLassoTapToSelectElementsAndClearSelection() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.currentTool = .select

        let pen = Stroke(points: [CGPoint(x: 0, y: 0), CGPoint(x: 80, y: 0)], color: .black, lineWidth: 2, isEraser: false, isSharpie: false)
        let sharpie = Stroke(points: [CGPoint(x: 0, y: 100), CGPoint(x: 80, y: 100)], color: .orange, lineWidth: 3, isEraser: false, isSharpie: true)
        let fill = FillShape(
            contours: [[CGPoint(x: 200, y: 0), CGPoint(x: 280, y: 0), CGPoint(x: 280, y: 80), CGPoint(x: 200, y: 80)]],
            color: .blue,
            opacity: 0.5
        )
        model.strokes = [pen, sharpie]
        model.fills = [fill]

        // Tap on pen stroke via beginLasso + endLasso (no drag) selects just pen
        model.beginLasso(at: CGPoint(x: 40, y: 2))
        model.endLasso(scale: 1.0)
        XCTAssertEqual(model.selectedStrokeIds, [pen.id])
        XCTAssertTrue(model.selectedFillIds.isEmpty)
        XCTAssertFalse(model.selectionBoundary.isEmpty)

        // Tap on sharpie stroke selects just sharpie
        XCTAssertTrue(model.selectElement(at: CGPoint(x: 40, y: 100), scale: 1.0))
        XCTAssertEqual(model.selectedStrokeIds, [sharpie.id])
        XCTAssertFalse(model.selectionBoundary.isEmpty)

        // Tap inside fill selects just fill
        XCTAssertTrue(model.selectElement(at: CGPoint(x: 240, y: 40), scale: 1.0))
        XCTAssertEqual(model.selectedFillIds, [fill.id])
        XCTAssertTrue(model.selectedStrokeIds.isEmpty)
        XCTAssertFalse(model.selectionBoundary.isEmpty)

        // Escape / clearLassoSelection clears active selection while staying in .select tool
        model.clearLassoSelection()
        XCTAssertEqual(model.currentTool, .select)
        XCTAssertFalse(model.hasAnySelectionOrLasso)

        // Tap in free area selects nothing
        model.beginLasso(at: CGPoint(x: 500, y: 500))
        model.endLasso(scale: 1.0)
        XCTAssertFalse(model.hasAnySelectionOrLasso)

        // Dragging a lasso around empty space leaves no stale boundary
        model.beginLasso(at: CGPoint(x: 450, y: 450))
        model.addLassoPoint(CGPoint(x: 550, y: 450))
        model.addLassoPoint(CGPoint(x: 550, y: 550))
        model.addLassoPoint(CGPoint(x: 450, y: 550))
        model.endLasso(scale: 1.0)
        XCTAssertTrue(model.selectionBoundary.isEmpty)
    }

    func testCanvasShapeAndTextLabelPersistenceGeometryAndFloodFill() throws {
        let rectShape = CanvasShape(
            kind: .rectangle,
            start: CGPoint(x: 20, y: 20),
            end: CGPoint(x: 120, y: 100),
            color: .blue,
            presetIndex: 5,
            lineWidth: 3,
            isFilled: false,
            rotation: 0
        )
        let arrowShape = CanvasShape(
            kind: .arrow,
            start: CGPoint(x: 0, y: 0),
            end: CGPoint(x: 100, y: 0),
            color: .red,
            presetIndex: 1,
            lineWidth: 2.5
        )
        let label = TextLabel(
            text: "Hello\nTissue Box",
            position: CGPoint(x: 150, y: 50),
            fontSize: 24,
            color: .black,
            presetIndex: 0,
            isBold: true,
            rotation: .pi / 6
        )

        // Geometry & hit-testing
        XCTAssertTrue(rectShape.containsPoint(CGPoint(x: 20, y: 60)))
        XCTAssertFalse(rectShape.containsPoint(CGPoint(x: 70, y: 60))) // unfilled interior
        XCTAssertTrue(arrowShape.containsPoint(CGPoint(x: 50, y: 1)))
        XCTAssertTrue(label.containsPoint(label.cgCenter))

        // Shift-constrain for square & 45-degree arrow
        let constrainedSquare = GeometryEngine.constrainShapeEnd(
            start: CGPoint(x: 10, y: 10),
            end: CGPoint(x: 90, y: 40),
            kind: .rectangle
        )
        XCTAssertEqual(constrainedSquare.x, 90, accuracy: 0.1)
        XCTAssertEqual(constrainedSquare.y, 90, accuracy: 0.1)

        // Flood fill works inside a closed CanvasShape
        let fillContours = FloodFillEngine.computeContours(
            at: CGPoint(x: 70, y: 60),
            strokes: [],
            shapes: [rectShape],
            gapTolerance: 2.0
        )
        XCTAssertNotNil(fillContours)
        XCTAssertGreaterThanOrEqual(fillContours?.count ?? 0, 1)

        // Round-trip through BoardStore binary plist AND portable JSON SaveData
        let save = SaveData(
            strokes: [],
            placedImages: [],
            fills: [],
            scenes: [],
            shapes: [rectShape, arrowShape],
            textLabels: [label]
        )
        try store.saveBoardSync(id: "shapes_text_bin", saveData: save)
        let loaded = try store.loadBoard(id: "shapes_text_bin")
        XCTAssertEqual(loaded.shapes.count, 2)
        XCTAssertEqual(loaded.shapes[0].kind, .rectangle)
        XCTAssertEqual(loaded.shapes[1].kind, .arrow)
        XCTAssertEqual(loaded.textLabels.count, 1)
        XCTAssertEqual(loaded.textLabels[0].text, "Hello\nTissue Box")
        XCTAssertTrue(loaded.textLabels[0].isBold)
        XCTAssertEqual(loaded.textLabels[0].rotation, .pi / 6, accuracy: 1e-4)

        let json = try JSONEncoder().encode(save)
        let decodedJson = try JSONDecoder().decode(SaveData.self, from: json)
        XCTAssertEqual(decodedJson.shapes.count, 2)
        XCTAssertEqual(decodedJson.textLabels.count, 1)
    }

    func testShapeAndTextWorkflowSelectResizeRotateRecolorUndoAndExport() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.createBoard(name: "Shapes & Text Board")

        // 1) Draw a rectangle with Shift-constrain -> square 100x100
        model.selectTool(.shape)
        model.shapeSettings.kind = .rectangle
        model.shapeSettings.isFilled = true
        model.selectShapePreset(5) // Blue
        model.beginShape(at: CGPoint(x: 20, y: 20))
        model.updateShape(to: CGPoint(x: 120, y: 70), constrain: true)
        model.endShape()
        XCTAssertEqual(model.shapes.count, 1)
        let rectId = model.shapes[0].id
        XCTAssertEqual(model.shapes[0].rect.width, 100, accuracy: 0.5)
        XCTAssertEqual(model.shapes[0].rect.height, 100, accuracy: 0.5)
        XCTAssertTrue(model.shapes[0].isFilled)

        // 2) Draw an arrow
        model.shapeSettings.kind = .arrow
        model.beginShape(at: CGPoint(x: 200, y: 20))
        model.updateShape(to: CGPoint(x: 320, y: 20), constrain: true)
        model.endShape()
        XCTAssertEqual(model.shapes.count, 2)
        let arrowId = model.shapes[1].id

        // 3) Create and re-edit a multi-line TextLabel
        model.selectTool(.text)
        model.setTextFontSize(30)
        model.toggleTextBold()
        model.selectTextPreset(1) // Red
        model.beginTextEditing(at: CGPoint(x: 40, y: 160))
        model.editingTextDraft = "Architecture\nDiagram"
        model.commitTextEditing()
        XCTAssertFalse(model.isEditingText)
        XCTAssertEqual(model.textLabels.count, 1)
        let labelId = model.textLabels[0].id
        XCTAssertEqual(model.textLabels[0].fontSize, 30)
        XCTAssertTrue(model.textLabels[0].isBold)

        // Re-edit existing text label
        model.beginTextEditing(at: model.textLabels[0].cgPosition, existingId: labelId)
        XCTAssertEqual(model.editingTextDraft, "Architecture\nDiagram")
        model.editingTextDraft = "Updated Title"
        model.commitTextEditing()
        XCTAssertEqual(model.textLabels[0].text, "Updated Title")

        // 4) Select rectangle, resize via bottom-right corner handle, rotate 45°, recolor
        model.selectTool(.select)
        XCTAssertTrue(model.selectElement(at: CGPoint(x: 20, y: 60), scale: 1.0))
        XCTAssertEqual(model.selectedShapeIds, [rectId])
        let brCorner = model.shapes[0].rotatedCorners()[2]
        let handleHit = model.hitTestShapeHandle(brCorner, scale: 1.0)
        XCTAssertEqual(handleHit?.shapeId, rectId)
        XCTAssertEqual(handleHit?.handleIndex, 2)
        model.beginMove(at: brCorner, scale: 1.0)
        model.moveSelected(by: CGSize(width: 40, height: 20))
        model.commitMove()
        XCTAssertEqual(model.shapes[0].rect.width, 140, accuracy: 0.5)
        XCTAssertEqual(model.shapes[0].rect.height, 120, accuracy: 0.5)

        // Rotate rectangle via handle
        let rotGeom = try XCTUnwrap(model.rotationHandleGeometry(scale: 1.0))
        model.beginRotate(at: rotGeom.handleCenter, scale: 1.0)
        model.updateRotate(to: CGPoint(x: rotGeom.pivot.x + 50, y: rotGeom.pivot.y - 50), snapTo15Degrees: true)
        model.commitRotate()
        XCTAssertEqual(model.shapes[0].rotation, .pi / 4, accuracy: 1e-4)
        XCTAssertTrue(model.canResetSelectionRotation)
        model.resetSelectionRotation()
        XCTAssertEqual(model.shapes[0].rotation, 0, accuracy: 1e-5)

        // 5) Drag arrow endpoint handle
        XCTAssertTrue(model.selectElement(at: CGPoint(x: 260, y: 20), scale: 1.0))
        XCTAssertEqual(model.selectedShapeIds, [arrowId])
        model.beginMove(at: CGPoint(x: 320, y: 20), scale: 1.0)
        model.moveSelected(by: CGSize(width: 30, height: 40))
        model.commitMove()
        let movedArrow = try XCTUnwrap(model.shapes.first(where: { $0.id == arrowId }))
        XCTAssertEqual(movedArrow.cgEnd.x, 350, accuracy: 0.5)
        XCTAssertEqual(movedArrow.cgEnd.y, 60, accuracy: 0.5)

        // 6) Select text label, scale it, recolor it, duplicate it, undo
        XCTAssertTrue(model.selectElement(at: model.textLabels[0].cgCenter, scale: 1.0))
        XCTAssertEqual(model.selectedTextIds, [labelId])
        model.transformSelected(scale: 1.2, rotation: 0)
        XCTAssertEqual(model.textLabels[0].fontSize, 36, accuracy: 0.5)
        model.recolorSelected(to: model.textPresets[4], presetIndex: 4)
        XCTAssertEqual(model.textLabels[0].presetIndex, 4)
        model.duplicateSelected()
        XCTAssertEqual(model.textLabels.count, 2)
        model.undo()
        XCTAssertEqual(model.textLabels.count, 1)

        // 7) PNG and PDF exports include shapes and text cleanly
        let (size, offset) = model.canvasBoundingRect()
        let png = model.pngData(size: size, offset: offset, scale: 2)
        XCTAssertNotNil(png)
        XCTAssertGreaterThan(png?.count ?? 0, 500)
        let pdf = model.pdfData(size: size, offset: offset)
        XCTAssertNotNil(pdf)
        XCTAssertGreaterThan(pdf?.count ?? 0, 500)
    }

    func testMarkdownTextParsingFormattingToggleAndExport() throws {
        let md = """
        # Title
        ## Subheading
        Plain **bold** *italic* <u>under</u> ~~strike~~ `code` snake_case
        - Bullet item
        1. Numbered item
        - [ ] Todo
        - [x] Done
        > Quoted note
        ```swift
        let x = **not_bold**
        print(x)
        ```
        """
        let lines = MarkdownTextEngine.parse(md)
        XCTAssertEqual(lines.count, 10)
        XCTAssertEqual(lines[0].kind, .heading(level: 1))
        XCTAssertEqual(lines[1].kind, .heading(level: 2))
        XCTAssertEqual(lines[2].kind, .paragraph)
        XCTAssertTrue(lines[2].spans.contains(where: { $0.text == "bold" && $0.isBold }))
        XCTAssertTrue(lines[2].spans.contains(where: { $0.text == "italic" && $0.isItalic }))
        XCTAssertTrue(lines[2].spans.contains(where: { $0.text == "under" && $0.isUnderline }))
        XCTAssertTrue(lines[2].spans.contains(where: { $0.text == "strike" && $0.isStrikethrough }))
        XCTAssertTrue(lines[2].spans.contains(where: { $0.text == "code" && $0.isCode }))
        XCTAssertTrue(lines[2].spans.contains(where: { $0.text.contains("snake_case") && !$0.isItalic }))
        XCTAssertEqual(lines[3].kind, .bullet(indentLevel: 0))
        XCTAssertEqual(lines[4].kind, .numbered(marker: "1.", indentLevel: 0))
        XCTAssertEqual(lines[5].kind, .checklist(checked: false, indentLevel: 0))
        XCTAssertEqual(lines[6].kind, .checklist(checked: true, indentLevel: 0))
        XCTAssertEqual(lines[7].kind, .blockquote)
        XCTAssertEqual(lines[8].kind, .codeBlock(language: "swift", isFirst: true, isLast: false))
        XCTAssertEqual(lines[8].spans.first?.text, "let x = **not_bold**")
        XCTAssertEqual(lines[9].kind, .codeBlock(language: nil, isFirst: false, isLast: true))
        XCTAssertTrue(MarkdownTextEngine.isInsideUnclosedCodeFence("```swift\nlet x = 1"))
        XCTAssertFalse(MarkdownTextEngine.isInsideUnclosedCodeFence("```swift\nlet x = 1\n```"))

        // Syntax tokenizer & multi-line block comment handling
        let tokenized = MarkdownTextEngine.tokenizeCodeBlock(
            ["@MainActor func greet(name: String) -> Int {", "  let msg = \"hi\" /* block", "  comment */ return 42 // end", "}"],
            language: "swift"
        )
        XCTAssertEqual(tokenized.count, 4)
        XCTAssertTrue(tokenized[0].contains(where: { $0.text == "@MainActor" && $0.kind == .annotation }))
        XCTAssertTrue(tokenized[0].contains(where: { $0.text == "func" && $0.kind == .keyword }))
        XCTAssertTrue(tokenized[0].contains(where: { $0.text == "String" && $0.kind == .type }))
        XCTAssertTrue(tokenized[1].contains(where: { $0.text == "\"hi\"" && $0.kind == .string }))
        XCTAssertTrue(tokenized[2].contains(where: { $0.text.contains("comment */") && $0.kind == .comment }))
        XCTAssertTrue(tokenized[2].contains(where: { $0.text == "42" && $0.kind == .number }))
        XCTAssertTrue(tokenized[2].contains(where: { $0.text == "// end" && $0.kind == .comment }))

        // Formatting shortcut wrap & unwrap toggle
        let wrapped = MarkdownTextEngine.toggleWrap(in: "hello world", selection: NSRange(location: 6, length: 5), open: "**", close: "**")
        XCTAssertEqual(wrapped.text, "hello **world**")
        XCTAssertEqual(wrapped.selectionLocation, 8)
        XCTAssertEqual(wrapped.selectionLength, 5)

        let unwrapped = MarkdownTextEngine.toggleWrap(in: wrapped.text, selection: NSRange(location: wrapped.selectionLocation, length: wrapped.selectionLength), open: "**", close: "**")
        XCTAssertEqual(unwrapped.text, "hello world")
        XCTAssertEqual(unwrapped.selectionLocation, 6)
        XCTAssertEqual(unwrapped.selectionLength, 5)

        let collapsed = MarkdownTextEngine.toggleWrap(in: "abc", selection: NSRange(location: 3, length: 0), open: "*", close: "*")
        XCTAssertEqual(collapsed.text, "abc**")
        XCTAssertEqual(collapsed.selectionLocation, 4)
        XCTAssertEqual(collapsed.selectionLength, 0)

        let collapsedUnwrap = MarkdownTextEngine.toggleWrap(in: collapsed.text, selection: NSRange(location: 4, length: 0), open: "*", close: "*")
        XCTAssertEqual(collapsedUnwrap.text, "abc")
        XCTAssertEqual(collapsedUnwrap.selectionLocation, 3)

        // Heading label measures taller than plain single-line text and renders cleanly to PNG & PDF
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.createBoard(name: "Markdown Test")
        let plainLabel = TextLabel(text: "Title", position: .zero, fontSize: 22, color: .black)
        let headingLabel = TextLabel(text: "# Title", position: .zero, fontSize: 22, color: .black)
        XCTAssertGreaterThan(headingLabel.measuredSize().height, plainLabel.measuredSize().height)

        model.beginTextEditing(at: CGPoint(x: 40, y: 40))
        model.editingTextDraft = md
        model.commitTextEditing()
        let (size, offset) = model.canvasBoundingRect()
        XCTAssertGreaterThan(model.pngData(size: size, offset: offset, scale: 2)?.count ?? 0, 500)
        XCTAssertGreaterThan(model.pdfData(size: size, offset: offset)?.count ?? 0, 500)
    }

    func testGitHubUpdateVersionComparisonAssetSelectionAndChecksums() throws {
        // SemVer parsing and comparison
        XCTAssertTrue(UpdateReleaseHelper.isNewerVersion("v1.8.0", than: "1.7.0"))
        XCTAssertTrue(UpdateReleaseHelper.isNewerVersion("1.10.0", than: "1.9.9"))
        XCTAssertTrue(UpdateReleaseHelper.isNewerVersion("2.0", than: "1.9.9"))
        XCTAssertTrue(UpdateReleaseHelper.isNewerVersion("1.8.0", than: "1.8.0-beta.1"))
        XCTAssertFalse(UpdateReleaseHelper.isNewerVersion("v1.7.0", than: "1.7.0"))
        XCTAssertFalse(UpdateReleaseHelper.isNewerVersion("1.6.9", than: "1.7.0"))
        XCTAssertFalse(UpdateReleaseHelper.isNewerVersion("invalid", than: "1.7.0"))

        // GitHub Release JSON decoding & macOS asset selection
        let json = """
        {
          "tag_name": "v1.8.0",
          "name": "Tissue Box 1.8.0",
          "body": "- Auto update checker\\n- Bug fixes",
          "html_url": "https://github.com/pyjamacafe/Tissue-Box/releases/tag/v1.8.0",
          "published_at": "2026-11-28T10:00:00Z",
          "draft": false,
          "prerelease": false,
          "assets": [
            {
              "name": "TissueBox-1.8.0-iOS-arm64.ipa",
              "browser_download_url": "https://github.com/pyjamacafe/Tissue-Box/releases/download/v1.8.0/TissueBox-1.8.0-iOS-arm64.ipa",
              "size": 123456
            },
            {
              "name": "TissueBox-1.8.0-macOS-arm64.dmg",
              "browser_download_url": "https://github.com/pyjamacafe/Tissue-Box/releases/download/v1.8.0/TissueBox-1.8.0-macOS-arm64.dmg",
              "size": 4500000
            },
            {
              "name": "TissueBox-1.8.0-macOS-arm64.zip",
              "browser_download_url": "https://github.com/pyjamacafe/Tissue-Box/releases/download/v1.8.0/TissueBox-1.8.0-macOS-arm64.zip",
              "size": 4200000
            },
            {
              "name": "SHA256SUMS.txt",
              "browser_download_url": "https://github.com/pyjamacafe/Tissue-Box/releases/download/v1.8.0/SHA256SUMS.txt",
              "size": 320
            }
          ]
        }
        """
        let release = try JSONDecoder().decode(GitHubRelease.self, from: Data(json.utf8))
        let info = UpdateReleaseHelper.makeUpdateInfo(from: release)
        XCTAssertEqual(info.version, "1.8.0")
        XCTAssertEqual(info.dmgAsset?.name, "TissueBox-1.8.0-macOS-arm64.dmg")
        XCTAssertEqual(info.zipAsset?.name, "TissueBox-1.8.0-macOS-arm64.zip")
        XCTAssertEqual(info.checksumAsset?.name, "SHA256SUMS.txt")
        XCTAssertNotNil(info.publishedAt)

        // SHA256SUMS.txt parsing
        let digestA = String(repeating: "a", count: 64)
        let digestB = String(repeating: "f", count: 64)
        let sums = """
        \(digestA)  TissueBox-1.8.0-macOS-arm64.dmg
        \(digestB) *TissueBox-1.8.0-macOS-arm64.zip
        badline
        """
        let parsed = UpdateReleaseHelper.parseSHA256Sums(sums)
        XCTAssertEqual(parsed["TissueBox-1.8.0-macOS-arm64.dmg"], digestA)
        XCTAssertEqual(parsed["TissueBox-1.8.0-macOS-arm64.zip"], digestB)
        XCTAssertEqual(parsed.count, 2)
    }

    #if os(macOS)
    func testMacLegacyStorageMigrationToTissueBoxDirectory() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("TissueBoxMigrationTest-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let legacyDir = root.appendingPathComponent("com.whiteboard.boards", isDirectory: true)
        let targetDir = root.appendingPathComponent("Tissue Box", isDirectory: true)
        let legacyStore = BoardStore(baseDirectory: legacyDir)

        let meta = BoardMeta(id: "b1", name: "Napkin Sketch", created: Date(), modified: Date())
        try legacyStore.saveIndex(BoardIndex(boards: [meta], folders: []))
        try legacyStore.saveBoardSync(id: "b1", saveData: SaveData(strokes: [], placedImages: [], fills: []))

        // First migration copies boards into the new Tissue Box folder
        let migrated = BoardStore.migrateLegacyMacStorageIfNeeded(to: targetDir, legacyCandidates: [legacyDir])
        XCTAssertTrue(migrated)

        let newStore = BoardStore(baseDirectory: targetDir)
        let loadedIdx = try newStore.loadIndex()
        XCTAssertEqual(loadedIdx.boards.count, 1)
        XCTAssertEqual(loadedIdx.boards[0].name, "Napkin Sketch")
        XCTAssertTrue(FileManager.default.fileExists(atPath: newStore.boardURL(for: "b1").path))

        // Running migration again is a no-op once boards.json exists in target
        let secondRun = BoardStore.migrateLegacyMacStorageIfNeeded(to: targetDir, legacyCandidates: [legacyDir])
        XCTAssertFalse(secondRun)

        // Default macOS boards directory now ends with "Tissue Box"
        XCTAssertEqual(BoardStore.defaultBoardsDirectory().lastPathComponent, "Tissue Box")
    }
    #endif

    func testPortableSettingsExportImportRoundTripAndValidation() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.appSettings.isDarkMode = true
        model.appSettings.isWarmPaper = false
        model.appSettings.canvasBackground = .dots
        model.appSettings.toolbarDockEdge = .left
        model.appSettings.revealSettingsOnSingleTap = true
        model.appSettings.pencilOnly = true
        model.currentTool = .shape
        model.penSettings.thickness = 3.5
        model.selectPenPreset(3)
        model.sharpieSettings.thickness = 4.0
        model.selectSharpiePreset(2)
        model.fillSettings.opacity = 0.75
        model.fillSettings.gapTolerance = 5.0
        model.fillSettings.overlapMode = .blend
        model.shapeSettings.kind = .diamond
        model.shapeSettings.lineWidth = 3.0
        model.shapeSettings.isFilled = true
        model.textSettings.fontSize = 30
        model.textSettings.isBold = true
        model.eraserSettings.mode = .partial
        model.eraserSettings.size = 18
        model.eraserSettings.eraseTarget = .sharpie
        model.pinnedToolbarItems = [.pen, .shape, .text, .eraser, .home]

        let exportedData = try model.exportSettingsData()

        // Import into a brand new DrawingModel backed by fresh UserDefaults
        let otherSuite = "com.whiteboard.tests.import.\(UUID().uuidString)"
        let otherDefaults = UserDefaults(suiteName: otherSuite)!
        defer { otherDefaults.removePersistentDomain(forName: otherSuite) }

        let target = DrawingModel(store: store, userDefaults: otherDefaults)
        try target.importSettingsData(exportedData)

        XCTAssertEqual(target.appSettings.isDarkMode, true)
        XCTAssertEqual(target.appSettings.canvasBackground, .dots)
        XCTAssertEqual(target.appSettings.toolbarDockEdge, .left)
        XCTAssertEqual(target.appSettings.revealSettingsOnSingleTap, true)
        XCTAssertEqual(target.appSettings.pencilOnly, true)
        XCTAssertEqual(target.currentTool, .shape)
        XCTAssertEqual(target.penSettings.thickness, 3.5)
        XCTAssertEqual(target.penPresetIndex, 3)
        XCTAssertEqual(target.sharpieSettings.thickness, 4.0)
        XCTAssertEqual(target.sharpiePresetIndex, 2)
        XCTAssertEqual(target.fillSettings.opacity, 0.75)
        XCTAssertEqual(target.fillSettings.gapTolerance, 5.0)
        XCTAssertEqual(target.fillSettings.overlapMode, .blend)
        XCTAssertEqual(target.shapeSettings.kind, .diamond)
        XCTAssertEqual(target.shapeSettings.lineWidth, 3.0)
        XCTAssertEqual(target.shapeSettings.isFilled, true)
        XCTAssertEqual(target.textSettings.fontSize, 30)
        XCTAssertEqual(target.textSettings.isBold, true)
        XCTAssertEqual(target.eraserSettings.mode, .partial)
        XCTAssertEqual(target.eraserSettings.size, 18)
        XCTAssertEqual(target.eraserSettings.eraseTarget, .sharpie)
        XCTAssertEqual(target.pinnedToolbarItems, [.pen, .shape, .text, .eraser, .home])

        // Verify persistence after import (reload from UserDefaults into a 3rd instance)
        let reloaded = DrawingModel(store: store, userDefaults: otherDefaults)
        XCTAssertEqual(reloaded.appSettings.canvasBackground, .dots)
        XCTAssertEqual(reloaded.appSettings.toolbarDockEdge, .left)
        XCTAssertEqual(reloaded.shapeSettings.kind, .diamond)
        XCTAssertEqual(reloaded.pinnedToolbarItems, [.pen, .shape, .text, .eraser, .home])

        // Reject invalid payloads
        XCTAssertThrowsError(try target.importSettingsData(Data("not json".utf8)))
        XCTAssertThrowsError(try target.importSettingsData(Data("{}".utf8)))
        XCTAssertThrowsError(try target.importSettingsData(Data(#"{"format":"other-app","version":1}"#.utf8)))
        XCTAssertThrowsError(try target.importSettingsData(Data(#"{"format":"tissue-box-settings","version":99}"#.utf8)))

        // Default text font size is Small (16 pt) and tabs expand cleanly to 4 spaces
        let fresh = DrawingModel(store: store, userDefaults: UserDefaults(suiteName: "com.whiteboard.tests.fresh.\(UUID().uuidString)")!)
        XCTAssertEqual(fresh.textSettings.fontSize, 16)
        let tabLines = MarkdownTextEngine.parse("col1\tcol2\n```\n\tindented\n```")
        XCTAssertEqual(tabLines[0].spans.first?.text, "col1    col2")
        XCTAssertEqual(tabLines[1].spans.first?.text, "    indented")

        // Per-tool palette customization and reset (Light & Dark independently)
        let customColor = Color(.sRGB, red: 0.2, green: 0.8, blue: 0.4, opacity: 1)
        fresh.updatePresetColor(for: .shape, index: 1, dark: true, to: customColor)
        XCTAssertEqual(CodableColor(fresh.presetColors(for: .shape, dark: true)[1]), CodableColor(customColor))
        fresh.resetPresets(for: .shape, dark: true)
        XCTAssertEqual(CodableColor(fresh.presetColors(for: .shape, dark: true)[1]), CodableColor(ShapeSettings().darkPresets[1]))

        // Default toolbar layout and 3-way theme cycle (Light -> Dark -> System -> Light)
        XCTAssertEqual(fresh.pinnedToolbarItems, [.pen, .sharpie, .highlighter, .fill, .eraser, .pointer, .scenes])
        XCTAssertEqual(fresh.appSettings.themeMode, .light)
        fresh.cycleThemeMode()
        XCTAssertEqual(fresh.appSettings.themeMode, .dark)
        XCTAssertTrue(fresh.appSettings.isDarkMode)
        fresh.cycleThemeMode()
        XCTAssertEqual(fresh.appSettings.themeMode, .system)
        fresh.updateSystemDarkMode(true)
        XCTAssertTrue(fresh.appSettings.isDarkMode)
        fresh.updateSystemDarkMode(false)
        XCTAssertFalse(fresh.appSettings.isDarkMode)
        fresh.cycleThemeMode()
        XCTAssertEqual(fresh.appSettings.themeMode, .light)

        // Substring text coloring via <c:N>...</c> without overriding entire text box
        let wrapped = MarkdownTextEngine.applyColorTag(
            in: "Hello world!",
            selection: NSRange(location: 6, length: 5),
            presetIndex: 1
        )
        XCTAssertEqual(wrapped.text, "Hello <c:2>world</c>!")
        XCTAssertEqual(wrapped.selectionLocation, 11)
        XCTAssertEqual(wrapped.selectionLength, 5)

        // Switching color on same selection replaces tag instead of double-wrapping
        let switched = MarkdownTextEngine.applyColorTag(
            in: wrapped.text,
            selection: NSRange(location: wrapped.selectionLocation, length: wrapped.selectionLength),
            presetIndex: 5
        )
        XCTAssertEqual(switched.text, "Hello <c:6>world</c>!")

        // Clicking the same color again unwraps it
        let unwrapped = MarkdownTextEngine.applyColorTag(
            in: switched.text,
            selection: NSRange(location: switched.selectionLocation, length: switched.selectionLength),
            presetIndex: 5
        )
        XCTAssertEqual(unwrapped.text, "Hello world!")

        // Parsing preserves per-span colorPresetIndex and composes with bold/italic
        let colorLines = MarkdownTextEngine.parse("Hello <c:2>**world**</c>!")
        XCTAssertEqual(colorLines[0].spans.count, 3)
        XCTAssertNil(colorLines[0].spans[0].colorPresetIndex)
        XCTAssertEqual(colorLines[0].spans[1].text, "world")
        XCTAssertTrue(colorLines[0].spans[1].isBold)
        XCTAssertEqual(colorLines[0].spans[1].colorPresetIndex, 1)
        XCTAssertNil(colorLines[0].spans[2].colorPresetIndex)

        // While editing text with a substring selected, selectTextPreset colors ONLY that substring
        fresh.beginTextEditing(at: .zero)
        fresh.editingTextDraft = "Alpha Beta"
        fresh.editingTextSelection = NSRange(location: 6, length: 4)
        fresh.selectTextPreset(2)
        XCTAssertEqual(fresh.editingTextDraft, "Alpha <c:3>Beta</c>")
        XCTAssertEqual(fresh.editingTextPresetIndex, 0) // base text box color unchanged
    }

    func testImportWebAndNativeWBFilesFromWelcomeScreen() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertTrue(model.showWelcome)

        // Web-style portable .wb JSON (including non-UUID ids, [x,y] points, data-URL imageData)
        let webWB = """
        {
          "strokes": [
            {
              "id": "web-stroke-1",
              "points": [[10, 20], [50, 80]],
              "color": { "r": 0.1, "g": 0.2, "b": 0.9, "a": 1 },
              "lineWidth": 3,
              "isEraser": false,
              "presetIndex": 5,
              "isCatmullRom": false,
              "isSharpie": false
            }
          ],
          "placedImages": [
            {
              "id": "web-img-1",
              "position": { "x": 15, "y": 25 },
              "size": { "x": 100, "y": 60 },
              "imageData": "data:image/png;base64,iVBORw0KGgo=",
              "rotation": 0
            }
          ],
          "fills": [],
          "scenes": [
            { "id": "scene-1", "name": "Scene 1", "centerX": 30, "centerY": 40, "scale": 1 }
          ],
          "shapes": [
            {
              "id": "shape-1",
              "kind": "rectangle",
              "start": { "x": 0, "y": 0 },
              "end": { "x": 100, "y": 50 },
              "color": { "r": 0, "g": 0, "b": 0, "a": 1 },
              "presetIndex": 0,
              "lineWidth": 2.5,
              "isFilled": false,
              "rotation": 0
            }
          ],
          "textLabels": [
            {
              "id": "txt-1",
              "text": "Hello <c:2>World</c>",
              "position": { "x": 5, "y": 10 },
              "fontSize": 16,
              "color": { "r": 0, "g": 0, "b": 0, "a": 1 },
              "presetIndex": 0,
              "isBold": false,
              "rotation": 0
            }
          ]
        }
        """

        let ok = model.importWBFile(data: Data(webWB.utf8), suggestedName: "Web Export")
        XCTAssertTrue(ok)
        XCTAssertFalse(model.showWelcome)
        XCTAssertTrue(model.needsRecenter)
        XCTAssertEqual(model.boards.first?.name, "Web Export")
        XCTAssertEqual(model.strokes.count, 1)
        XCTAssertEqual(model.placedImages.count, 1)
        XCTAssertFalse(model.placedImages[0].imageData.isEmpty)
        XCTAssertEqual(model.shapes.count, 1)
        XCTAssertEqual(model.textLabels.count, 1)
        XCTAssertEqual(model.scenes.count, 1)

        // Importing a second file with the same name auto-uniquifies and binary plist also decodes
        let plistData = try PropertyListEncoder().encode(
            SaveData(strokes: model.strokes, placedImages: [], fills: [], scenes: model.scenes)
        )
        let ok2 = model.importWBFile(data: plistData, suggestedName: "Web Export")
        XCTAssertTrue(ok2)
        XCTAssertEqual(model.boards.first?.name, "Web Export 2")
        XCTAssertEqual(model.strokes.count, 1)
    }

    func testBinaryWBv2LosslessRoundTripAndImageDeduplication() throws {
        // Synthetic 32 KB non-compressible binary image payload (e.g. PNG/JPEG-like bytes)
        var rawImgA = Data(count: 32_768)
        rawImgA.withUnsafeMutableBytes { buf in
            let ptr = buf.bindMemory(to: UInt8.self)
            // PNG signature prefix + deterministic high-entropy bytes
            let pngSig: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
            for i in 0..<pngSig.count { ptr[i] = pngSig[i] }
            var state: UInt32 = 0x1234_5678
            for i in pngSig.count..<ptr.count {
                state = state &* 1_664_525 &+ 1_013_904_223
                ptr[i] = UInt8((state >> 24) & 0xFF)
            }
        }
        let rawImgB = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01])

        let strokeId = UUID()
        let stroke = Stroke(
            id: strokeId,
            points: [
                CGPoint(x: 12.345678901234567, y: -98.76543210987654),
                CGPoint(x: 100.125, y: 200.875),
                CGPoint(x: 333.3333333333333, y: 444.4444444444444)
            ],
            codableColor: CodableColor(r: 0.25471553206443787, g: 0.5019488334655762, b: 1.0, a: 0.95),
            lineWidth: 3.75,
            isEraser: false,
            presetIndex: 5,
            isCatmullRom: true,
            isSharpie: true
        )
        let img1 = PlacedImage(
            id: UUID(),
            position: CGPoint(x: 10.5, y: 20.25),
            size: CGSize(width: 400.0, height: 300.0),
            imageData: rawImgA,
            rotation: 0.42
        )
        // Second image uses the exact same raw bytes — should be deduplicated in the blob table!
        let img2 = PlacedImage(
            id: UUID(),
            position: CGPoint(x: 500.0, y: 60.0),
            size: CGSize(width: 200.0, height: 150.0),
            imageData: rawImgA,
            rotation: -1.15
        )
        let img3 = PlacedImage(
            id: UUID(),
            position: CGPoint(x: -50.0, y: 400.0),
            size: CGSize(width: 64.0, height: 64.0),
            imageData: rawImgB,
            rotation: 0
        )
        let fill = FillShape(
            id: UUID(),
            contours: [
                [CGPoint(x: 0, y: 0), CGPoint(x: 100, y: 0), CGPoint(x: 100, y: 100), CGPoint(x: 0, y: 100)],
                [CGPoint(x: 25, y: 25), CGPoint(x: 75, y: 25), CGPoint(x: 75, y: 75), CGPoint(x: 25, y: 75)]
            ],
            codableColor: CodableColor(r: 0.1907230019569397, g: 0.9801076054573059, b: 0.47457998991012573, a: 1.0),
            opacity: 0.35,
            presetIndex: 4
        )
        let scene = CanvasScene(id: UUID(), name: "Architecture Overview 🎯", centerX: 123.456, centerY: -789.012, scale: 1.75)
        let shape = CanvasShape(
            id: UUID(),
            kind: .arrow,
            start: CGPoint(x: 1.25, y: 2.5),
            end: CGPoint(x: 250.75, y: 180.125),
            codableColor: CodableColor(r: 1.0, g: 0.15, b: 0.0, a: 1.0),
            presetIndex: 1,
            lineWidth: 4.0,
            isFilled: true,
            rotation: 0.7853981633974483
        )
        let label = TextLabel(
            id: UUID(),
            text: "# Notes\nHello <c:2>**World**</c> — 日本語 🚀",
            position: CGPoint(x: 88.88, y: 99.99),
            fontSize: 16.0,
            codableColor: CodableColor(r: 0.05, g: 0.05, b: 0.05, a: 1.0),
            presetIndex: 0,
            isBold: true,
            rotation: -0.25
        )

        let original = SaveData(
            strokes: [stroke],
            placedImages: [img1, img2, img3],
            fills: [fill],
            scenes: [scene],
            shapes: [shape],
            textLabels: [label]
        )

        let binary = try WBBinaryCodec.encode(original)
        let json = try JSONEncoder().encode(original)

        XCTAssertTrue(WBBinaryCodec.isBinaryWB(binary))
        // Binary with raw deduplicated images must be dramatically smaller than JSON with Base64 (+33% & duplicated 2x)
        XCTAssertLessThan(binary.count, json.count / 2)
        // Specifically, 32 KB image stored once + tiny vector payload should be well under 36 KB
        XCTAssertLessThan(binary.count, 36_000)

        let decoded = try DrawingModel.decodeWBData(binary)
        XCTAssertEqual(decoded.strokes.count, 1)
        XCTAssertEqual(decoded.strokes[0].id, strokeId)
        XCTAssertEqual(decoded.strokes[0].points.count, 3)
        // Exact bit-for-bit Float64 precision preserved (lossless!)
        XCTAssertEqual(Double(decoded.strokes[0].points[0].x).bitPattern, Double(stroke.points[0].x).bitPattern)
        XCTAssertEqual(Double(decoded.strokes[0].points[0].y).bitPattern, Double(stroke.points[0].y).bitPattern)
        XCTAssertEqual(decoded.strokes[0].color, stroke.color)
        XCTAssertEqual(decoded.strokes[0].lineWidth, stroke.lineWidth)
        XCTAssertEqual(decoded.strokes[0].presetIndex, stroke.presetIndex)
        XCTAssertEqual(decoded.strokes[0].isCatmullRom, true)
        XCTAssertEqual(decoded.strokes[0].isSharpie, true)
        XCTAssertEqual(decoded.strokes[0].isEraser, false)

        // Images decoded losslessly (exact raw bytes restored for both deduplicated copies & unique blob)
        XCTAssertEqual(decoded.placedImages.count, 3)
        XCTAssertEqual(decoded.placedImages[0].imageData, rawImgA)
        XCTAssertEqual(decoded.placedImages[1].imageData, rawImgA)
        XCTAssertEqual(decoded.placedImages[2].imageData, rawImgB)
        XCTAssertEqual(decoded.placedImages[0].rotation, 0.42)
        XCTAssertEqual(decoded.placedImages[1].rotation, -1.15)

        // Fills, scenes, shapes, textLabels preserved losslessly
        XCTAssertEqual(decoded.fills.count, 1)
        XCTAssertEqual(decoded.fills[0].contours.count, 2)
        XCTAssertEqual(decoded.fills[0].color, fill.color)
        XCTAssertEqual(decoded.fills[0].opacity, fill.opacity)
        XCTAssertEqual(decoded.scenes, [scene])
        XCTAssertEqual(decoded.shapes, [shape])
        XCTAssertEqual(decoded.textLabels, [label])

        // Model export (`saveData()` / `wbData(forBoardId:)`) writes binary TBWB v2 and imports cleanly
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertTrue(model.importWBFile(data: binary, suggestedName: "Binary Board"))
        let reexported = try XCTUnwrap(model.saveData())
        XCTAssertTrue(WBBinaryCodec.isBinaryWB(reexported))
        let redecoded = try DrawingModel.decodeWBData(reexported)
        XCTAssertEqual(redecoded.placedImages[0].imageData, rawImgA)
        XCTAssertEqual(redecoded.textLabels[0].text, label.text)

        // Truncated data throws cleanly
        XCTAssertThrowsError(try WBBinaryCodec.decode(binary.prefix(20)))

        // Cross-platform interop: decode exact TBWB v2 bytes encoded by Web `encodeWBBinary`
        let webEncodedBase64 = "VEJXQgIAAQDwAAAAvwIAAGNkYGBgxIJVgNgQCnSNgEDXGAh0TYBA1xQJMIDBBXsI/QBKf0CjWRxYgSQTEwMM/IBKMB0AUxyRDmBaJtMBZLERFKDZqWuGBCD6VSD6GEygdByUDnFAdhDITGMoQDNO1xwJoDoaHcDEL9jDAokZu0Ikd6HzVcD+M4ECNGfoWiABdqC64OTUvFQFQ4hWT6gRflD6iz3IKFg8oJmia4kEoM4UgWqUgNAN3lA6AM2t6P7/YM8CZ3M4MMICAWQ7LDLQLNZNRAIiQHUeqTk5+Qo2yVZGdiFO4U42+sl2ihBzZKCWK0BpAzTHoAOI46COOLAfAAEAAAAIAAAAiVBORw0KGgo="
        let webBytes = try XCTUnwrap(Data(base64Encoded: webEncodedBase64))
        let fromWeb = try DrawingModel.decodeWBData(webBytes)
        XCTAssertEqual(fromWeb.strokes.count, 1)
        XCTAssertEqual(fromWeb.strokes[0].id.uuidString.lowercased(), "11111111-2222-3333-4444-555555555555")
        XCTAssertEqual(fromWeb.strokes[0].points, [CGPoint(x: 1.5, y: -2.25), CGPoint(x: 100.125, y: 200.875)])
        XCTAssertEqual(fromWeb.strokes[0].color, CodableColor(r: 0.25, g: 0.5, b: 1, a: 1))
        XCTAssertEqual(fromWeb.strokes[0].lineWidth, 2.5)
        XCTAssertEqual(fromWeb.strokes[0].presetIndex, 5)
        XCTAssertTrue(fromWeb.strokes[0].isCatmullRom)
        XCTAssertFalse(fromWeb.strokes[0].isSharpie)
        XCTAssertEqual(fromWeb.placedImages.count, 1)
        XCTAssertEqual(fromWeb.placedImages[0].imageData, Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))
        XCTAssertEqual(fromWeb.placedImages[0].cgPosition, CGPoint(x: 10, y: 20))
        XCTAssertEqual(fromWeb.placedImages[0].cgSize, CGSize(width: 120, height: 80))
        XCTAssertEqual(fromWeb.placedImages[0].rotation, 0.5)
        XCTAssertEqual(fromWeb.fills.count, 1)
        XCTAssertEqual(fromWeb.fills[0].opacity, 0.25)
        XCTAssertEqual(fromWeb.scenes.count, 1)
        XCTAssertEqual(fromWeb.scenes[0].name, "Scene 1")
        XCTAssertEqual(fromWeb.scenes[0].scale, 1.25)
        XCTAssertEqual(fromWeb.shapes.count, 1)
        XCTAssertEqual(fromWeb.shapes[0].kind, .diamond)
        XCTAssertTrue(fromWeb.shapes[0].isFilled)
        XCTAssertEqual(fromWeb.textLabels.count, 1)
        XCTAssertEqual(fromWeb.textLabels[0].text, "Hello <c:2>TBWB</c>!")
        XCTAssertTrue(fromWeb.textLabels[0].isBold)
        XCTAssertEqual(fromWeb.textLabels[0].rotation, -0.125)
    }

    @MainActor
    func testSuperscriptSubscriptAndSelectedTextHitZones() {
        let lines = MarkdownTextEngine.parse("E = mc<sup>2</sup> + H<sub>2</sub>O")
        XCTAssertEqual(lines.count, 1)
        XCTAssertTrue(lines[0].spans.contains(where: { $0.text == "2" && $0.isSuperscript && !$0.isSubscript }))
        XCTAssertTrue(lines[0].spans.contains(where: { $0.text == "2" && $0.isSubscript && !$0.isSuperscript }))

        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.beginTextEditing(at: CGPoint(x: 100, y: 100))
        model.editingTextDraft = "x2 + y0"
        model.editingTextSelection = NSRange(location: 1, length: 1)
        model.applyTextFormat(open: "<sup>", close: "</sup>")
        XCTAssertEqual(model.editingTextDraft, "x<sup>2</sup> + y0")
        model.commitTextEditing()

        guard let lbl = model.textLabels.first else {
            XCTFail("Expected committed text label")
            return
        }
        model.selectedTextIds = [lbl.id]
        let size = lbl.measuredSize()
        let centerPt = CGPoint(x: lbl.cgPosition.x + size.width / 2, y: lbl.cgPosition.y + size.height / 2)
        let edgePt = CGPoint(x: lbl.cgPosition.x - 3, y: lbl.cgPosition.y + size.height / 2)
        XCTAssertEqual(model.hitTestSelectedTextZone(at: centerPt, scale: 1)?.zone, .interior)
        XCTAssertEqual(model.hitTestSelectedTextZone(at: edgePt, scale: 1)?.zone, .edge)
    }

    @MainActor
    func testImageStylesBinaryRoundTripExportThemeAndBackgroundCycle() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)

        // Background cycling order: none -> grid -> dots -> ruled -> none
        model.appSettings.canvasBackground = .none
        model.cycleCanvasBackground()
        XCTAssertEqual(model.appSettings.canvasBackground, .grid)
        model.cycleCanvasBackground()
        XCTAssertEqual(model.appSettings.canvasBackground, .dots)
        model.cycleCanvasBackground()
        XCTAssertEqual(model.appSettings.canvasBackground, .ruled)
        model.cycleCanvasBackground()
        XCTAssertEqual(model.appSettings.canvasBackground, .none)

        // Export theme mode: Match Theme vs Always Light
        model.setThemeMode(.dark)
        model.appSettings.exportThemeMode = .matchTheme
        XCTAssertTrue(model.exportIsDarkMode)
        model.appSettings.exportThemeMode = .alwaysLight
        XCTAssertFalse(model.exportIsDarkMode)

        // Image border, blurEdges, and caption round-trip through TBWB v2 binary codec
        let styledImg = PlacedImage(
            position: CGPoint(x: 10, y: 20),
            size: CGSize(width: 120, height: 80),
            imageData: Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
            rotation: 0.1,
            hasBorder: true,
            blurEdges: true,
            caption: "fig 1. architecture"
        )
        let save = SaveData(
            strokes: [],
            placedImages: [styledImg],
            fills: [],
            scenes: [CanvasScene(name: "Overview", center: .zero, scale: 1)],
            shapes: [],
            textLabels: []
        )
        let encoded = try WBBinaryCodec.encode(save)
        let decoded = try WBBinaryCodec.decode(encoded)
        XCTAssertEqual(decoded.placedImages.count, 1)
        XCTAssertTrue(decoded.placedImages[0].hasBorder)
        XCTAssertTrue(decoded.placedImages[0].blurEdges)
        XCTAssertEqual(decoded.placedImages[0].caption, "fig 1. architecture")

        // Single-scene PDF export succeeds
        let scenePDF = model.scenePDFData(for: save.scenes[0])
        XCTAssertNotNil(scenePDF)
        XCTAssertGreaterThan(scenePDF?.count ?? 0, 100)
    }

    func testFirstTimeWalkthroughAndStarterTissueOnboarding() throws {
        // 1. Fresh install (0 boards): seeds "Getting Started" with 3 scenes & starts Welcome walkthrough
        let freshModel = DrawingModel(store: store, userDefaults: testDefaults)

        XCTAssertTrue(freshModel.boards.isEmpty)
        freshModel.prepareFirstLaunchOnboardingIfNeeded()
        XCTAssertEqual(freshModel.boards.count, 1)
        XCTAssertEqual(freshModel.boards.first?.name, "Getting Started")
        XCTAssertTrue(freshModel.showWelcomeWalkthrough)
        XCTAssertFalse(freshModel.hasCompletedWelcomeWalkthrough)
        XCTAssertFalse(freshModel.hasCompletedCanvasWalkthrough)

        // Transition from Welcome walkthrough into Canvas walkthrough with sample tissue loaded
        freshModel.finishWelcomeWalkthroughAndOpenCanvas()
        XCTAssertFalse(freshModel.showWelcomeWalkthrough)
        XCTAssertTrue(freshModel.hasCompletedWelcomeWalkthrough)
        XCTAssertFalse(freshModel.showWelcome)
        XCTAssertTrue(freshModel.showCanvasWalkthrough)
        XCTAssertEqual(freshModel.scenes.count, 3)
        XCTAssertFalse(freshModel.strokes.isEmpty)
        XCTAssertFalse(freshModel.fills.isEmpty)
        XCTAssertFalse(freshModel.shapes.isEmpty)
        XCTAssertFalse(freshModel.textLabels.isEmpty)
        XCTAssertEqual(freshModel.placedImages.count, 1)
        XCTAssertTrue(freshModel.placedImages[0].hasBorder)

        // Complete canvas walkthrough — should not auto-show again
        freshModel.completeCanvasWalkthrough()
        XCTAssertFalse(freshModel.showCanvasWalkthrough)
        XCTAssertTrue(freshModel.hasCompletedCanvasWalkthrough)
        freshModel.notifyEnteredCanvasForWalkthrough()
        XCTAssertFalse(freshModel.showCanvasWalkthrough)

        // Replay from Help re-opens walkthrough from step 0
        freshModel.canvasWalkthroughStep = 4
        freshModel.startWalkthroughFromHelp()
        XCTAssertTrue(freshModel.showCanvasWalkthrough)
        XCTAssertEqual(freshModel.canvasWalkthroughStep, 0)

        // 2. Existing user (already has a board): upgrading must NOT interrupt or seed starter
        let existingDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("WhiteboardTests-existing-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: existingDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: existingDir) }
        let existingSuite = "com.whiteboard.tests.existing.\(UUID().uuidString)"
        let existingDefaults = UserDefaults(suiteName: existingSuite)!
        defer { UserDefaults.standard.removePersistentDomain(forName: existingSuite) }

        let existingModel = DrawingModel(store: BoardStore(baseDirectory: existingDir), userDefaults: existingDefaults)
        existingModel.createBoard(name: "Existing Work")
        existingModel.showWelcome = true
        existingModel.prepareFirstLaunchOnboardingIfNeeded()
        XCTAssertEqual(existingModel.boards.count, 1)
        XCTAssertEqual(existingModel.boards.first?.name, "Existing Work")
        XCTAssertFalse(existingModel.showWelcomeWalkthrough)
        XCTAssertTrue(existingModel.hasCompletedWelcomeWalkthrough)
        XCTAssertTrue(existingModel.hasCompletedCanvasWalkthrough)
    }

    func testSmartShapeConnectorsSnapBindRouteAndRoundTrip() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        // 1. Create Rectangle A (0,0 -> 100,80) and Ellipse B (260,100 -> 360,180)
        model.shapeSettings.kind = .rectangle
        model.beginShape(at: CGPoint(x: 0, y: 0))
        model.updateShape(to: CGPoint(x: 100, y: 80))
        model.endShape()

        model.shapeSettings.kind = .ellipse
        model.beginShape(at: CGPoint(x: 260, y: 100))
        model.updateShape(to: CGPoint(x: 360, y: 180))
        model.endShape()

        XCTAssertEqual(model.shapes.count, 2)
        let boxA = model.shapes[0]
        let boxB = model.shapes[1]

        // 2. Draw a curved arrow near A's right anchor (100, 40) -> B's left anchor (260, 140)
        model.shapeSettings.kind = .arrow
        model.shapeSettings.connectorStyle = .curved
        model.beginShape(at: CGPoint(x: 105, y: 42), scale: 1.0)
        model.updateShape(to: CGPoint(x: 256, y: 138), constrain: false, scale: 1.0)
        model.endShape()

        XCTAssertEqual(model.shapes.count, 3)
        let conn = model.shapes[2]
        XCTAssertEqual(conn.kind, .arrow)
        XCTAssertEqual(conn.connectorStyle, .curved)
        XCTAssertEqual(conn.startBinding, ConnectorBinding(shapeId: boxA.id, anchor: .right))
        XCTAssertEqual(conn.endBinding, ConnectorBinding(shapeId: boxB.id, anchor: .left))
        XCTAssertEqual(conn.cgStart.x, 100, accuracy: 0.5)
        XCTAssertEqual(conn.cgStart.y, 40, accuracy: 0.5)
        XCTAssertEqual(conn.cgEnd.x, 260, accuracy: 0.5)
        XCTAssertEqual(conn.cgEnd.y, 140, accuracy: 0.5)

        // 3. Moving Rectangle A automatically drags the bound connector's start point along with it
        model.currentTool = .select
        model.selectedShapeIds = [boxA.id]
        model.beginMove(at: CGPoint(x: 50, y: 40), scale: 1.0)
        model.moveSelected(by: CGSize(width: 20, height: 30))
        model.commitMove()

        let movedConn = try XCTUnwrap(model.shapes.first(where: { $0.id == conn.id }))
        XCTAssertEqual(movedConn.cgStart.x, 120, accuracy: 0.5)
        XCTAssertEqual(movedConn.cgStart.y, 70, accuracy: 0.5)
        XCTAssertEqual(movedConn.cgEnd.x, 260, accuracy: 0.5)
        XCTAssertEqual(movedConn.cgEnd.y, 140, accuracy: 0.5)

        // 4. Quick-connect handle drag from Box B creates a new bound connector
        model.selectedShapeIds = [boxB.id]
        let qcHandles = model.activeQuickConnectHandles(scale: 1.0)
        XCTAssertEqual(qcHandles.count, 4)
        let topHandle = try XCTUnwrap(qcHandles.first(where: { $0.anchor == .top }))
        model.beginQuickConnect(from: topHandle, at: topHandle.handlePoint, scale: 1.0)
        model.updateShape(to: CGPoint(x: 70, y: 29), constrain: false, scale: 1.0) // near A's top anchor (70, 30)
        model.endShape()

        XCTAssertEqual(model.shapes.count, 4)
        let qcConn = model.shapes[3]
        XCTAssertEqual(qcConn.startBinding, ConnectorBinding(shapeId: boxB.id, anchor: .top))
        XCTAssertEqual(qcConn.endBinding, ConnectorBinding(shapeId: boxA.id, anchor: .top))

        // 5. Switch connector style to elbow, verify path/hit-test & PDF export
        model.selectedShapeIds = [conn.id]
        XCTAssertTrue(model.hasSelectedConnectors)
        model.setSelectedConnectorsStyle(.elbow)
        let elbowConn = try XCTUnwrap(model.shapes.first(where: { $0.id == conn.id }))
        XCTAssertEqual(elbowConn.connectorStyle, .elbow)
        let elbowPts = elbowConn.connectorElbowPoints()
        XCTAssertGreaterThanOrEqual(elbowPts.count, 4)
        XCTAssertTrue(elbowConn.containsPoint(elbowPts[1], tolerance: 10))
        XCTAssertFalse(elbowConn.makeCGPath().isEmpty)

        let scene = model.addScene(name: "Connectors")
        let pdf = model.scenePDFData(for: scene)
        XCTAssertNotNil(pdf)
        XCTAssertGreaterThan(pdf?.count ?? 0, 200)

        // 6. Duplicating a connected group remaps bindings to the newly duplicated shapes
        model.selectedShapeIds = [boxA.id, boxB.id, conn.id]
        model.duplicateSelected()
        XCTAssertEqual(model.shapes.count, 7)
        let dupConn = try XCTUnwrap(model.shapes.first(where: { model.selectedShapeIds.contains($0.id) && $0.kind == .arrow }))
        XCTAssertNotNil(dupConn.startBinding)
        XCTAssertNotNil(dupConn.endBinding)
        XCTAssertNotEqual(dupConn.startBinding?.shapeId, boxA.id)
        XCTAssertNotEqual(dupConn.endBinding?.shapeId, boxB.id)
        XCTAssertTrue(model.selectedShapeIds.contains(dupConn.startBinding!.shapeId))
        XCTAssertTrue(model.selectedShapeIds.contains(dupConn.endBinding!.shapeId))

        // 7. TBWB v2 binary + JSON round-trip preserves connectorStyle and bindings losslessly
        let save = SaveData(strokes: [], placedImages: [], fills: [], scenes: [], shapes: model.shapes, textLabels: [])
        let binary = try WBBinaryCodec.encode(save)
        let decodedBin = try WBBinaryCodec.decode(binary)
        let decodedConn = try XCTUnwrap(decodedBin.shapes.first(where: { $0.id == conn.id }))
        XCTAssertEqual(decodedConn.connectorStyle, .elbow)
        XCTAssertEqual(decodedConn.startBinding, ConnectorBinding(shapeId: boxA.id, anchor: .right))
        XCTAssertEqual(decodedConn.endBinding, ConnectorBinding(shapeId: boxB.id, anchor: .left))

        let json = try JSONEncoder().encode(save)
        let decodedJson = try JSONDecoder().decode(SaveData.self, from: json)
        let decodedJsonConn = try XCTUnwrap(decodedJson.shapes.first(where: { $0.id == conn.id }))
        XCTAssertEqual(decodedJsonConn.connectorStyle, .elbow)
        XCTAssertEqual(decodedJsonConn.startBinding, ConnectorBinding(shapeId: boxA.id, anchor: .right))

        // 8. Deleting target shape cleanly detaches attached connector without removing it
        model.selectedShapeIds = [boxA.id]
        model.deleteSelected()
        let detached = try XCTUnwrap(model.shapes.first(where: { $0.id == conn.id }))
        XCTAssertNil(detached.startBinding)
        XCTAssertEqual(detached.endBinding, ConnectorBinding(shapeId: boxB.id, anchor: .left))
    }

    func testEditableConnectorEdgesArrowheadsDirectionFlipDashAndUndo() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.shapeSettings.kind = .arrow
        model.shapeSettings.startArrowhead = .none
        model.shapeSettings.endArrowhead = .arrow
        model.shapeSettings.strokeDash = .solid
        model.beginShape(at: CGPoint(x: 20, y: 40))
        model.updateShape(to: CGPoint(x: 220, y: 120))
        model.endShape()

        let conn = try XCTUnwrap(model.shapes.first)
        XCTAssertEqual(conn.startArrowhead, .none)
        XCTAssertEqual(conn.endArrowhead, .arrow)
        XCTAssertEqual(conn.strokeDash, .solid)

        // Select connector and cycle start cap, end cap, dash style, and swap direction
        model.currentTool = .select
        model.selectedShapeIds = [conn.id]
        XCTAssertEqual(model.activeSelectedStartArrowhead, ConnectorArrowhead.none)
        XCTAssertEqual(model.activeSelectedEndArrowhead, .arrow)
        XCTAssertEqual(model.activeSelectedStrokeDash, .solid)

        model.cycleSelectedStartArrowhead()
        XCTAssertEqual(model.activeSelectedStartArrowhead, .arrow)
        model.cycleSelectedStartArrowhead()
        XCTAssertEqual(model.activeSelectedStartArrowhead, .filledArrow)

        model.cycleSelectedEndArrowhead()
        XCTAssertEqual(model.activeSelectedEndArrowhead, .filledArrow)
        model.cycleSelectedEndArrowhead()
        XCTAssertEqual(model.activeSelectedEndArrowhead, .dot)

        // Swap direction: start (.filledArrow) <-> end (.dot)
        model.swapSelectedConnectorDirection()
        XCTAssertEqual(model.activeSelectedStartArrowhead, .dot)
        XCTAssertEqual(model.activeSelectedEndArrowhead, .filledArrow)

        // Undo swap restores (.filledArrow, .dot)
        model.undo()
        XCTAssertEqual(model.activeSelectedStartArrowhead, .filledArrow)
        XCTAssertEqual(model.activeSelectedEndArrowhead, .dot)

        // Direct setter + dash cycling
        model.setSelectedConnectorArrowheads(start: .diamond, end: .filledArrow)
        XCTAssertEqual(model.activeSelectedStartArrowhead, .diamond)
        XCTAssertEqual(model.activeSelectedEndArrowhead, .filledArrow)

        model.cycleSelectedStrokeDash()
        XCTAssertEqual(model.activeSelectedStrokeDash, .dashed)
        model.cycleSelectedStrokeDash()
        XCTAssertEqual(model.activeSelectedStrokeDash, .dotted)
        model.cycleSelectedStrokeDash()
        XCTAssertEqual(model.activeSelectedStrokeDash, .solid)

        model.setSelectedStrokeDash(.dashed)
        XCTAssertEqual(model.activeSelectedStrokeDash, .dashed)

        // Undo dash change restores .solid
        model.undo()
        XCTAssertEqual(model.activeSelectedStrokeDash, .solid)

        // Verify arrowhead path builders for all arrowhead types
        for head in ConnectorArrowhead.allCases {
            let probe = CanvasShape(
                kind: .arrow,
                start: CGPoint(x: 0, y: 0),
                end: CGPoint(x: 150, y: 0),
                color: .black,
                startArrowhead: head,
                endArrowhead: head
            )
            let heads = probe.makeArrowheadPaths()
            switch head {
            case .none:
                XCTAssertTrue(heads.stroked.isEmpty)
                XCTAssertTrue(heads.filled.isEmpty)
            case .arrow:
                XCTAssertFalse(heads.stroked.isEmpty)
                XCTAssertTrue(heads.filled.isEmpty)
            case .filledArrow, .dot, .diamond:
                XCTAssertTrue(heads.stroked.isEmpty)
                XCTAssertFalse(heads.filled.isEmpty)
            }
            XCTAssertFalse(probe.makeShaftCGPath().isEmpty)
            XCTAssertFalse(probe.makeCGPath().isEmpty)
        }

        // Portable settings export/import preserves connector arrowhead & dash defaults
        model.shapeSettings.startArrowhead = .dot
        model.shapeSettings.endArrowhead = .diamond
        model.shapeSettings.strokeDash = .dotted
        let exportedSettings = try model.exportSettingsData()
        model.resetToFactory()
        XCTAssertEqual(model.shapeSettings.startArrowhead, .none)
        XCTAssertEqual(model.shapeSettings.endArrowhead, .arrow)
        XCTAssertEqual(model.shapeSettings.strokeDash, .solid)
        try model.importSettingsData(exportedSettings)
        XCTAssertEqual(model.shapeSettings.startArrowhead, .dot)
        XCTAssertEqual(model.shapeSettings.endArrowhead, .diamond)
        XCTAssertEqual(model.shapeSettings.strokeDash, .dotted)
    }

    func testShapeAndConnectorLabelsPreservationRoundTripAndPDFExport() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)

        // 1. Create a 2D rectangle and a curved connector
        model.shapeSettings.kind = .rectangle
        model.beginShape(at: CGPoint(x: 40, y: 40))
        model.updateShape(to: CGPoint(x: 200, y: 120))
        model.endShape()

        model.shapeSettings.kind = .arrow
        model.shapeSettings.connectorStyle = .curved
        model.shapeSettings.startArrowhead = .dot
        model.shapeSettings.endArrowhead = .filledArrow
        model.shapeSettings.strokeDash = .dashed
        model.beginShape(at: CGPoint(x: 200, y: 80))
        model.updateShape(to: CGPoint(x: 380, y: 180))
        model.endShape()

        XCTAssertEqual(model.shapes.count, 2)
        let rectId = model.shapes[0].id
        let connId = model.shapes[1].id

        // 2. Add labels via selectedSingleShape / setShapeLabel (verifying whitespace trimming)
        model.currentTool = .select
        model.selectedShapeIds = [rectId]
        XCTAssertEqual(model.selectedSingleShape?.id, rectId)
        model.setSelectedShapeLabel("  API Gateway  ")
        XCTAssertEqual(model.selectedShapeLabel, "API Gateway")

        model.selectedShapeIds = [connId]
        XCTAssertEqual(model.selectedSingleShape?.id, connId)
        model.setSelectedShapeLabel("HTTPS / gRPC")
        XCTAssertEqual(model.selectedShapeLabel, "HTTPS / gRPC")

        // Verify labelAnchorPoint & connectorMidpoint on straight, curved, and elbow connectors
        let rectShape = try XCTUnwrap(model.shapes.first(where: { $0.id == rectId }))
        XCTAssertEqual(rectShape.labelAnchorPoint().x, 120, accuracy: 0.5)
        XCTAssertEqual(rectShape.labelAnchorPoint().y, 80, accuracy: 0.5)

        let straightProbe = CanvasShape(kind: .line, start: CGPoint(x: 0, y: 0), end: CGPoint(x: 100, y: 40), color: .black, connectorStyle: .straight)
        XCTAssertEqual(straightProbe.connectorMidpoint().x, 50, accuracy: 0.5)
        XCTAssertEqual(straightProbe.connectorMidpoint().y, 20, accuracy: 0.5)

        let elbowProbe = CanvasShape(kind: .arrow, start: CGPoint(x: 0, y: 0), end: CGPoint(x: 200, y: 100), color: .black, connectorStyle: .elbow)
        let elbowMid = elbowProbe.connectorMidpoint()
        XCTAssertTrue(elbowMid.x >= 0 && elbowMid.x <= 200)
        XCTAssertTrue(elbowMid.y >= 0 && elbowMid.y <= 100)

        // 3. Verify preservation across move, resize, rotate, recolor, and duplicate
        // Move both
        model.selectedShapeIds = [rectId, connId]
        model.beginMove(at: CGPoint(x: 100, y: 80), scale: 1.0)
        model.moveSelected(by: CGSize(width: 15, height: 25))
        model.commitMove()
        XCTAssertEqual(model.shapes.first(where: { $0.id == rectId })?.label, "API Gateway")
        let movedConn = try XCTUnwrap(model.shapes.first(where: { $0.id == connId }))
        XCTAssertEqual(movedConn.label, "HTTPS / gRPC")
        XCTAssertEqual(movedConn.startArrowhead, .dot)
        XCTAssertEqual(movedConn.endArrowhead, .filledArrow)
        XCTAssertEqual(movedConn.strokeDash, .dashed)

        // Resize rectangle
        model.selectedShapeIds = [rectId]
        let rectBeforeResize = try XCTUnwrap(model.shapes.first(where: { $0.id == rectId }))
        let brCorner = rectBeforeResize.rotatedCorners()[2]
        model.beginMove(at: brCorner, scale: 1.0)
        model.moveSelected(by: CGSize(width: 20, height: 10))
        model.commitMove()
        XCTAssertEqual(model.shapes.first(where: { $0.id == rectId })?.label, "API Gateway")

        // Rotate + transform + recolor both
        model.selectedShapeIds = [rectId, connId]
        model.transformSelected(scale: 1.05, rotation: 0.25)
        model.recolorSelected(to: .blue, presetIndex: 5)
        let afterTransformRect = try XCTUnwrap(model.shapes.first(where: { $0.id == rectId }))
        let afterTransformConn = try XCTUnwrap(model.shapes.first(where: { $0.id == connId }))
        XCTAssertEqual(afterTransformRect.label, "API Gateway")
        XCTAssertEqual(afterTransformConn.label, "HTTPS / gRPC")
        XCTAssertEqual(afterTransformConn.startArrowhead, .dot)
        XCTAssertEqual(afterTransformConn.endArrowhead, .filledArrow)
        XCTAssertEqual(afterTransformConn.strokeDash, .dashed)

        // Duplicate both
        model.duplicateSelected()
        XCTAssertEqual(model.shapes.count, 4)
        let dupRect = try XCTUnwrap(model.shapes.first(where: { model.selectedShapeIds.contains($0.id) && $0.kind == .rectangle }))
        let dupConn = try XCTUnwrap(model.shapes.first(where: { model.selectedShapeIds.contains($0.id) && $0.kind == .arrow }))
        XCTAssertEqual(dupRect.label, "API Gateway")
        XCTAssertEqual(dupConn.label, "HTTPS / gRPC")
        XCTAssertEqual(dupConn.startArrowhead, .dot)
        XCTAssertEqual(dupConn.endArrowhead, .filledArrow)
        XCTAssertEqual(dupConn.strokeDash, .dashed)

        // 4. TBWB v2 binary + JSON round-trip (including legacy default shape without extras)
        let legacyLine = CanvasShape(kind: .line, start: CGPoint(x: 0, y: 0), end: CGPoint(x: 80, y: 0), color: .black)
        let legacyArrow = CanvasShape(kind: .arrow, start: CGPoint(x: 0, y: 20), end: CGPoint(x: 80, y: 20), color: .black)
        let allShapes = [afterTransformRect, afterTransformConn, legacyLine, legacyArrow]
        let save = SaveData(strokes: [], placedImages: [], fills: [], scenes: [], shapes: allShapes, textLabels: [])

        let binary = try WBBinaryCodec.encode(save)
        let decodedBin = try WBBinaryCodec.decode(binary)
        XCTAssertEqual(decodedBin.shapes.count, 4)

        let binRect = try XCTUnwrap(decodedBin.shapes.first(where: { $0.id == rectId }))
        XCTAssertEqual(binRect.label, "API Gateway")

        let binConn = try XCTUnwrap(decodedBin.shapes.first(where: { $0.id == connId }))
        XCTAssertEqual(binConn.label, "HTTPS / gRPC")
        XCTAssertEqual(binConn.startArrowhead, .dot)
        XCTAssertEqual(binConn.endArrowhead, .filledArrow)
        XCTAssertEqual(binConn.strokeDash, .dashed)

        let binLegacyLine = try XCTUnwrap(decodedBin.shapes.first(where: { $0.id == legacyLine.id }))
        XCTAssertEqual(binLegacyLine.startArrowhead, .none)
        XCTAssertEqual(binLegacyLine.endArrowhead, .none)
        XCTAssertEqual(binLegacyLine.strokeDash, .solid)
        XCTAssertNil(binLegacyLine.label)

        let binLegacyArrow = try XCTUnwrap(decodedBin.shapes.first(where: { $0.id == legacyArrow.id }))
        XCTAssertEqual(binLegacyArrow.startArrowhead, .none)
        XCTAssertEqual(binLegacyArrow.endArrowhead, .arrow)
        XCTAssertEqual(binLegacyArrow.strokeDash, .solid)
        XCTAssertNil(binLegacyArrow.label)

        // JSON round-trip + legacy JSON without new keys
        let jsonData = try JSONEncoder().encode(save)
        let decodedJson = try JSONDecoder().decode(SaveData.self, from: jsonData)
        let jsonConn = try XCTUnwrap(decodedJson.shapes.first(where: { $0.id == connId }))
        XCTAssertEqual(jsonConn.label, "HTTPS / gRPC")
        XCTAssertEqual(jsonConn.startArrowhead, .dot)
        XCTAssertEqual(jsonConn.endArrowhead, .filledArrow)
        XCTAssertEqual(jsonConn.strokeDash, .dashed)

        let legacyJSON = """
        {"id":"11111111-1111-1111-1111-111111111111","kind":"arrow","start":{"x":0,"y":0},"end":{"x":100,"y":0},"color":{"r":0,"g":0,"b":0,"a":1},"presetIndex":0,"lineWidth":2.5,"isFilled":false,"rotation":0}
        """.data(using: .utf8)!
        let decodedLegacyShape = try JSONDecoder().decode(CanvasShape.self, from: legacyJSON)
        XCTAssertEqual(decodedLegacyShape.startArrowhead, .none)
        XCTAssertEqual(decodedLegacyShape.endArrowhead, .arrow)
        XCTAssertEqual(decodedLegacyShape.strokeDash, .solid)
        XCTAssertNil(decodedLegacyShape.label)

        // 5. Clearing label with whitespace/empty string sets nil and is undoable
        model.setShapeLabel("   ", for: rectId)
        XCTAssertNil(model.shapes.first(where: { $0.id == rectId })?.label)
        model.undo()
        XCTAssertEqual(model.shapes.first(where: { $0.id == rectId })?.label, "API Gateway")

        // 6. Vector PDF export with arrowheads, dashed connectors, and shape/connector labels
        let pdfData = StrokeRenderer.pdfData(
            strokes: [],
            placedImages: [],
            fills: [],
            shapes: allShapes,
            textLabels: [],
            penPresets: model.penPresets,
            sharpiePresets: model.sharpiePresets,
            fillPresets: model.fillPresets,
            shapePresets: model.shapePresets,
            textPresets: model.textPresets,
            isDarkMode: false,
            isWarmPaper: true,
            size: CGSize(width: 600, height: 400),
            offset: .zero
        )
        XCTAssertNotNil(pdfData)
        XCTAssertGreaterThan(pdfData?.count ?? 0, 500)
    }

    func testJPEGExportRespectsExportThemeBackground() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.shapeSettings.kind = .rectangle
        model.beginShape(at: CGPoint(x: 40, y: 40))
        model.updateShape(to: CGPoint(x: 120, y: 100))
        model.endShape()

        func sampleCornerRGB(jpeg: Data) throws -> (r: UInt8, g: UInt8, b: UInt8) {
            XCTAssertGreaterThan(jpeg.count, 32)
            // JPEG magic bytes FF D8 FF
            XCTAssertEqual(jpeg[0], 0xFF)
            XCTAssertEqual(jpeg[1], 0xD8)
            XCTAssertEqual(jpeg[2], 0xFF)
            let src = try XCTUnwrap(CGImageSourceCreateWithData(jpeg as CFData, nil))
            let img = try XCTUnwrap(CGImageSourceCreateImageAtIndex(src, 0, nil))
            var px = [UInt8](repeating: 0, count: 4)
            let ctx = try XCTUnwrap(CGContext(
                data: &px, width: 1, height: 1,
                bitsPerComponent: 8, bytesPerRow: 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ))
            ctx.draw(img, in: CGRect(x: 0, y: 0, width: CGFloat(img.width), height: CGFloat(img.height)))
            return (px[0], px[1], px[2])
        }

        let bounds = model.canvasBoundingRect()

        // 1. Dark mode + matchTheme -> dark background
        model.appSettings.isDarkMode = true
        model.appSettings.isWarmPaper = false
        model.appSettings.exportThemeMode = .matchTheme
        let darkJpeg = try XCTUnwrap(model.jpegData(size: bounds.size, offset: bounds.offset, scale: 1))
        let darkPx = try sampleCornerRGB(jpeg: darkJpeg)
        XCTAssertLessThan(darkPx.r, 15)
        XCTAssertLessThan(darkPx.g, 15)
        XCTAssertLessThan(darkPx.b, 15)

        // 2. Dark mode + alwaysLight -> pure white background
        model.appSettings.exportThemeMode = .alwaysLight
        let whiteFromDarkJpeg = try XCTUnwrap(model.jpegData(size: bounds.size, offset: bounds.offset, scale: 1))
        let whitePx = try sampleCornerRGB(jpeg: whiteFromDarkJpeg)
        XCTAssertGreaterThan(whitePx.r, 245)
        XCTAssertGreaterThan(whitePx.g, 245)
        XCTAssertGreaterThan(whitePx.b, 245)

        // 3. Light mode + Warm Paper + matchTheme -> warm paper background; alwaysLight -> pure white
        model.appSettings.isDarkMode = false
        model.appSettings.isWarmPaper = true
        model.appSettings.exportThemeMode = .matchTheme
        let warmJpeg = try XCTUnwrap(model.jpegData(size: bounds.size, offset: bounds.offset, scale: 1))
        let warmPx = try sampleCornerRGB(jpeg: warmJpeg)
        XCTAssertGreaterThan(warmPx.r, 240)
        XCTAssertGreaterThan(warmPx.g, 235)
        XCTAssertLessThan(warmPx.b, 242)

        model.appSettings.exportThemeMode = .alwaysLight
        XCTAssertFalse(model.exportIsWarmPaper)
        let pureWhiteJpeg = try XCTUnwrap(model.jpegData(size: bounds.size, offset: bounds.offset, scale: 1))
        let pureWhitePx = try sampleCornerRGB(jpeg: pureWhiteJpeg)
        XCTAssertGreaterThan(pureWhitePx.r, 248)
        XCTAssertGreaterThan(pureWhitePx.g, 248)
        XCTAssertGreaterThan(pureWhitePx.b, 248)
    }

    func testPencilSqueezePaletteAnchoringClampingAndToolSwitch() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let viewport = CGSize(width: 1000, height: 700)

        // 1. Explicit hoverPose location opens palette at exact coordinates
        XCTAssertFalse(model.showPencilSqueezePalette)
        model.togglePencilSqueezePalette(at: CGPoint(x: 420, y: 310), fallbackSize: viewport)
        XCTAssertTrue(model.showPencilSqueezePalette)
        XCTAssertEqual(model.pencilSqueezePaletteLocation, CGPoint(x: 420, y: 310))

        // Squeezing again toggles it closed
        model.togglePencilSqueezePalette(at: CGPoint(x: 420, y: 310), fallbackSize: viewport)
        XCTAssertFalse(model.showPencilSqueezePalette)

        // 2. Sidecar nil hoverPose falls back to lastPencilHoverScreenPoint
        model.lastPencilHoverScreenPoint = CGPoint(x: 640, y: 280)
        model.togglePencilSqueezePalette(at: nil, fallbackSize: viewport)
        XCTAssertTrue(model.showPencilSqueezePalette)
        XCTAssertEqual(model.pencilSqueezePaletteLocation, CGPoint(x: 640, y: 280))
        model.dismissPencilSqueezePalette()
        XCTAssertFalse(model.showPencilSqueezePalette)

        // 3. When both are nil, falls back to viewport center
        model.lastPencilHoverScreenPoint = nil
        model.togglePencilSqueezePalette(at: nil, fallbackSize: viewport)
        XCTAssertEqual(model.pencilSqueezePaletteLocation, CGPoint(x: 500, y: 350))

        // 4. Clamping keeps the circular wheel centered on the tip and inside viewport bounds
        let topCorner = PencilSqueezePaletteView.clampedCenter(
            for: CGPoint(x: 20, y: 18),
            in: viewport
        )
        XCTAssertGreaterThanOrEqual(topCorner.x, PencilSqueezePaletteView.estimatedSize.width / 2 + 14)
        XCTAssertGreaterThanOrEqual(topCorner.y, PencilSqueezePaletteView.estimatedSize.height / 2 + 14)

        let rightEdge = PencilSqueezePaletteView.clampedCenter(
            for: CGPoint(x: 995, y: 400),
            in: viewport
        )
        XCTAssertLessThanOrEqual(rightEdge.x, viewport.width - PencilSqueezePaletteView.estimatedSize.width / 2 - 14)
        XCTAssertEqual(rightEdge.y, 400, accuracy: 0.5)

        // 5. switchToPreviousToolFromPencil toggles cleanly
        model.selectTool(.pen)
        model.selectTool(.shape)
        model.switchToPreviousToolFromPencil()
        XCTAssertEqual(model.currentTool, .pen)
        model.switchToPreviousToolFromPencil()
        XCTAssertEqual(model.currentTool, .shape)

        // 6. Pinned 10:30 color sector & marking-menu flick hit-testing
        for count in [6, 7, 8, 9] {
            let sectors = PencilSqueezePaletteView.computeSectors(count: count, pinLastToColorSlot: true)
            XCTAssertEqual(sectors.count, count)
            XCTAssertEqual(sectors[count - 1].midAngle, PencilSqueezePaletteView.colorSlotAngle, accuracy: 0.001)
            let farX = cos(PencilSqueezePaletteView.colorSlotAngle) * 260
            let farY = sin(PencilSqueezePaletteView.colorSlotAngle) * 260
            XCTAssertEqual(PencilSqueezePaletteView.hitTestSector(dx: farX, dy: farY, sectors: sectors), count - 1)
        }
        let toolSectors = PencilSqueezePaletteView.computeSectors(count: 8, pinLastToColorSlot: true)
        XCTAssertNil(PencilSqueezePaletteView.hitTestSector(dx: 0, dy: 0, sectors: toolSectors))
        XCTAssertEqual(PencilSqueezePaletteView.hitTestSector(dx: 0, dy: -90, sectors: toolSectors), 0)

        // 7. Ring tool order mirrors visible pinnedToolbarItems (7-item default without .select)
        XCTAssertEqual(
            PencilSqueezePaletteView.resolveRadialToolbarItems(from: ToolbarItemID.defaultPinned, isPDFMode: false),
            [.pen, .sharpie, .highlighter, .fill, .eraser, .pointer, .scenes]
        )
        XCTAssertEqual(
            PencilSqueezePaletteView.resolveRadialToolbarItems(from: [.eraser, .pen, .undo, .scenes, .pointer], isPDFMode: true),
            [.eraser, .pen, .pointer]
        )

        // 8. 9th custom color preset slot exists and is selectable at index 8 (shortcut 9)
        XCTAssertEqual(model.penPresets.count, 9)
        model.selectPenPreset(PencilSqueezePaletteView.customColorPresetIndex)
        XCTAssertEqual(model.penPresetIndex, 8)
    }

    // MARK: - Bounded PDF Document Canvas Mode Tests

    private func makeTestMultiPagePDFData(pageSizes: [CGSize]) -> Data {
        var firstBox = CGRect(origin: .zero, size: pageSizes.first ?? CGSize(width: 612, height: 792))
        let cfData = CFDataCreateMutable(nil, 0)!
        let consumer = CGDataConsumer(data: cfData)!
        let pdf = CGContext(consumer: consumer, mediaBox: &firstBox, nil)!
        for (idx, sz) in pageSizes.enumerated() {
            var box = CGRect(origin: .zero, size: sz)
            let boxData = Data(bytes: &box, count: MemoryLayout<CGRect>.size) as CFData
            let info = [kCGPDFContextMediaBox: boxData] as CFDictionary
            pdf.beginPDFPage(info)
            pdf.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
            pdf.fill(box)
            pdf.setFillColor(CGColor(red: 0.1 * CGFloat(idx + 1), green: 0.2, blue: 0.3, alpha: 1))
            pdf.fill(CGRect(x: 40, y: 40, width: min(120, sz.width - 80), height: min(80, sz.height - 80)))
            pdf.endPDFPage()
        }
        pdf.closePDF()
        return cfData as Data
    }

    func testPDFCanvasDocumentLayoutVisibilityAndClamping() {
        // Mixed portrait (600x800) + landscape (800x600) + portrait (600x800)
        let doc = PDFCanvasDocument(
            pdfData: Data([0x25, 0x50, 0x44, 0x46]),
            pageSizes: [
                CodablePoint(CGPoint(x: 600, y: 800)),
                CodablePoint(CGPoint(x: 800, y: 600)),
                CodablePoint(CGPoint(x: 600, y: 800)),
            ],
            pageGap: 24.0,
            scrollMode: .continuous,
            appearance: .original
        )

        // Deterministic page rects
        let r0 = doc.pageRect(at: 0)
        let r1 = doc.pageRect(at: 1)
        let r2 = doc.pageRect(at: 2)
        XCTAssertEqual(r0, CGRect(x: -300, y: 0, width: 600, height: 800))
        XCTAssertEqual(r1, CGRect(x: -400, y: 824, width: 800, height: 600))
        XCTAssertEqual(r2, CGRect(x: -300, y: 1448, width: 600, height: 800))

        // Total bounds
        let total = doc.totalBounds
        XCTAssertEqual(total.minX, -400, accuracy: 0.01)
        XCTAssertEqual(total.minY, 0, accuracy: 0.01)
        XCTAssertEqual(total.width, 800, accuracy: 0.01)
        XCTAssertEqual(total.height, 800 + 24 + 600 + 24 + 800, accuracy: 0.01)

        // pageIndex(at:) in continuous mode
        XCTAssertEqual(doc.pageIndex(at: CGPoint(x: 0, y: 100)), 0)
        XCTAssertNil(doc.pageIndex(at: CGPoint(x: 0, y: 812)), "Dead gutter between pages must return nil")
        XCTAssertNil(doc.pageIndex(at: CGPoint(x: 350, y: 100)), "Desk backdrop to right of narrow page 0 must return nil")
        XCTAssertEqual(doc.pageIndex(at: CGPoint(x: 350, y: 900)), 1, "Wide page 1 covers x=350")
        XCTAssertEqual(doc.pageIndex(at: CGPoint(x: -250, y: 1500)), 2)

        // visiblePageIndices(in:) in continuous mode
        XCTAssertEqual(doc.visiblePageIndices(in: CGRect(x: -500, y: 0, width: 1000, height: 500)), [0])
        XCTAssertEqual(doc.visiblePageIndices(in: CGRect(x: -500, y: 750, width: 1000, height: 200)), [0, 1])
        XCTAssertEqual(doc.visiblePageIndices(in: CGRect(x: -500, y: 1400, width: 1000, height: 900)), [1, 2])
        XCTAssertTrue(doc.visiblePageIndices(in: CGRect(x: -500, y: 5000, width: 1000, height: 200)).isEmpty)

        // Single-page mode restricts pageIndex and visiblePageIndices to activeSinglePage
        var singleDoc = doc
        singleDoc.scrollMode = .singlePage
        XCTAssertEqual(singleDoc.pageIndex(at: CGPoint(x: 0, y: 900), activeSinglePage: 1), 1)
        XCTAssertNil(singleDoc.pageIndex(at: CGPoint(x: 0, y: 100), activeSinglePage: 1))
        XCTAssertEqual(singleDoc.visiblePageIndices(in: CGRect(x: -500, y: 0, width: 1000, height: 2500), activeSinglePage: 1), [1])

        // Viewport clamping (continuous vs single-page)
        let vp = CGSize(width: 1200, height: 800)
        let fit = doc.pageFitScale(for: vp, pageIndex: 0)
        let minAllowed = max(0.15, fit * 0.85)

        // Scale clamped to [minAllowed, 6.0]
        let tooZoomedOut = doc.clampedViewport(offset: CGSize(width: 5000, height: 5000), scale: 0.05, viewportSize: vp, currentPageIndex: 0)
        XCTAssertEqual(tooZoomedOut.scale, minAllowed, accuracy: 0.001)
        // Horizontally centered when narrower than viewport
        XCTAssertEqual(tooZoomedOut.offset.width, vp.width / 2, accuracy: 0.5)
        // Vertically clamped near top margin (cannot drift to +5000)
        XCTAssertLessThanOrEqual(tooZoomedOut.offset.height, 80)

        let tooZoomedIn = doc.clampedViewport(offset: .zero, scale: 20.0, viewportSize: vp, currentPageIndex: 0)
        XCTAssertEqual(tooZoomedIn.scale, 6.0, accuracy: 0.001)

        // Single-page clamping locks tightly to page 1 bounds
        let singleFit = singleDoc.clampedViewport(offset: CGSize(width: -9999, height: -9999), scale: fit, viewportSize: vp, currentPageIndex: 1)
        XCTAssertEqual(singleFit.offset.width, vp.width / 2, accuracy: 0.5)
    }

    func testWBBinaryCodecPDFDocumentRoundTripAndFlagBit() throws {
        let rawPDF = makeTestMultiPagePDFData(pageSizes: [
            CGSize(width: 612, height: 792),
            CGSize(width: 792, height: 612),
        ])
        let sizes = try XCTUnwrap(PDFCanvasCache.extractPageSizes(from: rawPDF))
        XCTAssertEqual(sizes.count, 2)
        XCTAssertEqual(sizes[0].x, 612, accuracy: 0.5)
        XCTAssertEqual(sizes[0].y, 792, accuracy: 0.5)
        XCTAssertEqual(sizes[1].x, 792, accuracy: 0.5)
        XCTAssertEqual(sizes[1].y, 612, accuracy: 0.5)

        let pdfDoc = PDFCanvasDocument(
            pdfData: rawPDF,
            pageSizes: sizes,
            pageGap: 32.0,
            scrollMode: .singlePage,
            appearance: .smartInvert
        )
        let stroke = Stroke(
            points: [CGPoint(x: -100, y: 100), CGPoint(x: 100, y: 200)],
            color: .yellow,
            lineWidth: 3,
            isEraser: false,
            presetIndex: 3,
            isCatmullRom: true,
            isSharpie: true
        )
        let img = PlacedImage(
            position: CGPoint(x: -50, y: 50),
            size: CGSize(width: 100, height: 80),
            imageData: Data([0x89, 0x50, 0x4E, 0x47]),
            hasBorder: true,
            caption: "Figure 1"
        )
        let save = SaveData(
            strokes: [stroke],
            placedImages: [img],
            fills: [],
            scenes: [],
            shapes: [],
            textLabels: [],
            pdfDocument: pdfDoc
        )

        // 1. TBWB v2 Binary round-trip + verify header flag 0x0004 (and flagImageStyles 0x0002 coexist cleanly!)
        let encoded = try WBBinaryCodec.encode(save)
        XCTAssertTrue(WBBinaryCodec.isBinaryWB(encoded))
        let headerFlags = UInt16(encoded[6]) | (UInt16(encoded[7]) << 8)
        XCTAssertNotEqual(headerFlags & WBBinaryCodec.flagPDFDocument, 0, "flagPDFDocument (0x0004) must be set")
        XCTAssertNotEqual(headerFlags & WBBinaryCodec.flagImageStyles, 0, "flagImageStyles (0x0002) must coexist")

        let decoded = try WBBinaryCodec.decode(encoded)
        let decodedPDF = try XCTUnwrap(decoded.pdfDocument)
        XCTAssertEqual(decodedPDF.pdfData, rawPDF, "Raw PDF bytes must round-trip losslessly")
        XCTAssertEqual(decodedPDF.pageGap, 32.0, accuracy: 0.001)
        XCTAssertEqual(decodedPDF.scrollMode, .singlePage)
        XCTAssertEqual(decodedPDF.appearance, .smartInvert)
        XCTAssertEqual(decodedPDF.pageSizes, sizes)
        XCTAssertEqual(decoded.strokes.count, 1)
        XCTAssertEqual(decoded.placedImages.first?.caption, "Figure 1")

        // 2. JSON Codable round-trip + legacy SaveData without pdfDocument
        let jsonEncoded = try JSONEncoder().encode(save)
        let jsonDecoded = try JSONDecoder().decode(SaveData.self, from: jsonEncoded)
        XCTAssertEqual(jsonDecoded.pdfDocument, pdfDoc)

        let plainSave = SaveData(strokes: [stroke], placedImages: [])
        let plainEncoded = try WBBinaryCodec.encode(plainSave)
        let plainFlags = UInt16(plainEncoded[6]) | (UInt16(plainEncoded[7]) << 8)
        XCTAssertEqual(plainFlags & WBBinaryCodec.flagPDFDocument, 0)
        XCTAssertNil(try WBBinaryCodec.decode(plainEncoded).pdfDocument)

        // 3. BoardStore internal binary plist + external PDF asset persistence
        try store.saveBoardSync(id: "pdf_board", saveData: save)
        let loadedFromStore = try store.loadBoard(id: "pdf_board")
        XCTAssertEqual(loadedFromStore.pdfDocument, pdfDoc)
    }

    func testPDFModeContainmentFloodFillAndLosslessVectorExport() throws {
        let rawPDF = makeTestMultiPagePDFData(pageSizes: [
            CGSize(width: 612, height: 792),
            CGSize(width: 500, height: 700),
            CGSize(width: 800, height: 600),
        ])
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertTrue(model.importPDFFile(data: rawPDF, suggestedName: "Lecture Notes"))
        XCTAssertTrue(model.isPDFMode)
        XCTAssertEqual(model.pdfDocument?.pageCount, 3)
        XCTAssertEqual(model.boards.first?.pdfPageCount, 3)

        // Dead gutter / desk backdrop taps must NOT start strokes, shapes, text, or fills
        model.selectTool(.pen)
        model.beginStroke(at: CGPoint(x: 0, y: 804), isEraser: false) // gap between page 0 (0..792) and page 1 (816..1516)
        XCTAssertNil(model.currentStroke)
        model.beginStroke(at: CGPoint(x: 400, y: 100), isEraser: false) // outside right edge (306) of page 0
        XCTAssertNil(model.currentStroke)

        model.beginShape(at: CGPoint(x: 400, y: 100))
        XCTAssertNil(model.currentShape)

        model.beginTextEditing(at: CGPoint(x: 400, y: 100))
        XCTAssertFalse(model.isEditingText)

        XCTAssertFalse(model.floodFill(at: CGPoint(x: 400, y: 100)))

        // Drawing inside Page 0 succeeds and tracks activeDrawingPDFPageIndex
        model.beginStroke(at: CGPoint(x: 0, y: 100), isEraser: false)
        XCTAssertEqual(model.activeDrawingPDFPageIndex, 0)
        model.addPoint(CGPoint(x: 100, y: 100))
        model.addPoint(CGPoint(x: 100, y: 200))
        model.endStroke()
        XCTAssertEqual(model.strokes.count, 1)
        XCTAssertNil(model.activeDrawingPDFPageIndex)

        // Draw a closed rectangle shape inside Page 0 for flood fill
        model.shapeSettings.kind = .rectangle
        model.beginShape(at: CGPoint(x: 0, y: 100))
        XCTAssertEqual(model.activeDrawingPDFPageIndex, 0)
        model.updateShape(to: CGPoint(x: 100, y: 200))
        model.endShape()
        XCTAssertEqual(model.shapes.count, 1)
        XCTAssertNil(model.activeDrawingPDFPageIndex)

        // Sharpie highlighter on Page 1
        model.selectTool(.sharpie)
        model.beginStroke(at: CGPoint(x: -100, y: 900), isEraser: false)
        XCTAssertEqual(model.activeDrawingPDFPageIndex, 1)
        model.addPoint(CGPoint(x: 100, y: 900))
        model.endStroke()
        XCTAssertEqual(model.strokes.count, 2)

        // Flood fill inside the closed rectangle on Page 0 succeeds and stays inside Page 0 bounds
        XCTAssertTrue(model.floodFill(at: CGPoint(x: 50, y: 150)))
        XCTAssertEqual(model.fills.count, 1)
        let firstFill = try XCTUnwrap(model.fills.first)
        let page0Rect = try XCTUnwrap(model.pdfDocument?.pageRect(at: 0))
        for contour in firstFill.contours {
            for pt in contour {
                XCTAssertTrue(pt.x >= page0Rect.minX && pt.x <= page0Rect.maxX)
                XCTAssertTrue(pt.y >= page0Rect.minY && pt.y <= page0Rect.maxY)
            }
        }

        // Page navigation & scroll mode / appearance toggles
        model.nextPDFPage()
        XCTAssertEqual(model.currentPDFPageIndex, 1)
        model.previousPDFPage()
        XCTAssertEqual(model.currentPDFPageIndex, 0)
        model.togglePDFScrollMode()
        XCTAssertEqual(model.pdfDocument?.scrollMode, .continuousHorizontal)
        model.togglePDFScrollMode()
        XCTAssertEqual(model.pdfDocument?.scrollMode, .twoPage)
        model.togglePDFScrollMode()
        XCTAssertEqual(model.pdfDocument?.scrollMode, .singlePage)
        model.setPDFAppearance(.dim)
        XCTAssertEqual(model.pdfDocument?.appearance, .dim)

        // Lossless vector annotated PDF re-export preserves all 3 pages & exact dimensions
        let exportedPDF = try XCTUnwrap(model.pdfData(size: CGSize(width: 612, height: 792)))
        let provider = try XCTUnwrap(CGDataProvider(data: exportedPDF as CFData))
        let exportedDoc = try XCTUnwrap(CGPDFDocument(provider))
        XCTAssertEqual(exportedDoc.numberOfPages, 3)

        let p1 = try XCTUnwrap(exportedDoc.page(at: 1))
        let p2 = try XCTUnwrap(exportedDoc.page(at: 2))
        let p3 = try XCTUnwrap(exportedDoc.page(at: 3))
        XCTAssertEqual(p1.getBoxRect(.mediaBox).width, 612, accuracy: 0.5)
        XCTAssertEqual(p1.getBoxRect(.mediaBox).height, 792, accuracy: 0.5)
        XCTAssertEqual(p2.getBoxRect(.mediaBox).width, 500, accuracy: 0.5)
        XCTAssertEqual(p2.getBoxRect(.mediaBox).height, 700, accuracy: 0.5)
        XCTAssertEqual(p3.getBoxRect(.mediaBox).width, 800, accuracy: 0.5)
        XCTAssertEqual(p3.getBoxRect(.mediaBox).height, 600, accuracy: 0.5)

        // Card thumbnail rendering for PDF tissue succeeds
        let thumb = StrokeRenderer.renderPDFThumbnail(
            pdfDocument: try XCTUnwrap(model.pdfDocument),
            strokes: model.strokes,
            placedImages: [],
            fills: model.fills,
            shapes: [],
            textLabels: [],
            penPresets: model.penSettings.lightPresets,
            sharpiePresets: model.sharpieSettings.lightPresets,
            isDarkMode: false,
            size: CGSize(width: 320, height: 240)
        )
        XCTAssertNotNil(thumb)
    }

    func testPDFPageUpscalingFillsFullBitmapWithoutShrinking() throws {
        // Create a 200x300 PDF page filled edge-to-edge with solid blue.
        let cfData = NSMutableData()
        guard let consumer = CGDataConsumer(data: cfData as CFMutableData) else {
            XCTFail("Failed to create PDF consumer")
            return
        }
        var box = CGRect(x: 0, y: 0, width: 200, height: 300)
        guard let pdfCtx = CGContext(consumer: consumer, mediaBox: &box, nil) else {
            XCTFail("Failed to create PDF context")
            return
        }
        pdfCtx.beginPDFPage(nil)
        pdfCtx.setFillColor(CGColor(red: 0, green: 0, blue: 1, alpha: 1))
        pdfCtx.fill(box)
        pdfCtx.endPDFPage()
        pdfCtx.closePDF()

        let provider = try XCTUnwrap(CGDataProvider(data: cfData as CFData))
        let doc = try XCTUnwrap(CGPDFDocument(provider))
        let page = try XCTUnwrap(doc.page(at: 1))

        // Render at 3x resolution (600x900 px). Previously `getDrawingTransform` clamped scale to 1.0,
        // leaving a 200x300 blue rectangle centered inside a 600x900 white bitmap!
        let cgImg = try XCTUnwrap(
            PDFCanvasCache.renderPageCGImage(page: page, pixelWidth: 600, pixelHeight: 900, smartInvert: false)
        )
        XCTAssertEqual(cgImg.width, 600)
        XCTAssertEqual(cgImg.height, 900)

        var rgba = [UInt8](repeating: 0, count: 600 * 900 * 4)
        let readCtx = try XCTUnwrap(
            CGContext(
                data: &rgba,
                width: 600,
                height: 900,
                bitsPerComponent: 8,
                bytesPerRow: 600 * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            )
        )
        readCtx.draw(cgImg, in: CGRect(x: 0, y: 0, width: 600, height: 900))

        func pixelRGB(x: Int, y: Int) -> (r: UInt8, g: UInt8, b: UInt8) {
            let off = (y * 600 + x) * 4
            return (rgba[off], rgba[off + 1], rgba[off + 2])
        }

        // Corners and center must all be blue (R≈0, B≈255), NOT white padding!
        for (px, py) in [(4, 4), (595, 4), (4, 895), (595, 895), (300, 450)] {
            let c = pixelRGB(x: px, y: py)
            XCTAssertLessThan(c.r, 20, "Corner/pixel (\(px),\(py)) should be blue, not white margin")
            XCTAssertGreaterThan(c.b, 235, "Corner/pixel (\(px),\(py)) should be blue, not white margin")
        }
    }

    @MainActor
    func testPDFJumpHistoryReturnPillAndPageQueryParsing() {
        let model = DrawingModel()
        let sizes = (0..<20).map { _ in CodablePoint(CGPoint(x: 612, y: 792)) }
        model.pdfDocument = PDFCanvasDocument(pdfData: Data(), pageSizes: sizes)
        model.currentPDFPageIndex = 2
        model.currentViewportOffset = CGSize(width: 40, height: -1800)
        model.currentViewportScale = 1.5

        // Stepping via nextPDFPage does NOT pollute jump history
        model.nextPDFPage()
        XCTAssertEqual(model.currentPDFPageIndex, 3)
        XCTAssertFalse(model.canGoBackPDFHistory)
        XCTAssertNil(model.pdfReturnPill)

        // Direct jump records origin + shows "Back to p. 4" pill
        model.goToPDFPage(14, recordHistory: true)
        XCTAssertEqual(model.currentPDFPageIndex, 14)
        XCTAssertTrue(model.canGoBackPDFHistory)
        XCTAssertEqual(model.pdfReturnPill, .init(direction: .back, targetPageIndex: 3))

        // Going back restores page 3 + exact viewport, and flips pill to Forward to p. 15
        model.goBackPDFHistory()
        XCTAssertEqual(model.currentPDFPageIndex, 3)
        XCTAssertEqual(model.pendingPDFNavigation?.restoreViewport?.viewportScale, 1.5)
        XCTAssertEqual(model.pendingPDFNavigation?.restoreViewport?.viewportOffset, CGSize(width: 40, height: -1800))
        XCTAssertTrue(model.canGoForwardPDFHistory)
        XCTAssertEqual(model.pdfReturnPill, .init(direction: .forward, targetPageIndex: 14))

        // Going forward returns to page 14
        model.goForwardPDFHistory()
        XCTAssertEqual(model.currentPDFPageIndex, 14)
        XCTAssertEqual(model.pdfReturnPill, .init(direction: .back, targetPageIndex: 3))

        // Page query parsing (absolute & relative)
        XCTAssertEqual(PDFSidebarView.parsePageQuery("10", currentPageIndex: 3, pageCount: 20), 9)
        XCTAssertEqual(PDFSidebarView.parsePageQuery("+5", currentPageIndex: 3, pageCount: 20), 8)
        XCTAssertEqual(PDFSidebarView.parsePageQuery("-10", currentPageIndex: 3, pageCount: 20), 0)
        XCTAssertNil(PDFSidebarView.parsePageQuery("chapter 2", currentPageIndex: 3, pageCount: 20))
    }

    @MainActor
    func testPDFTwoPageAnnotationTranslationUndoAndSpreadNavigation() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let pdfBytes = makeTestMultiPagePDFData(pageSizes: [
            CGSize(width: 600, height: 800),
            CGSize(width: 600, height: 800),
            CGSize(width: 600, height: 800),
            CGSize(width: 600, height: 800),
        ])
        XCTAssertTrue(model.importPDFFile(data: pdfBytes, suggestedName: "SpreadTest"))
        let contDoc = try XCTUnwrap(model.pdfDocument)
        XCTAssertEqual(contDoc.scrollMode, .continuous)

        let contR0 = contDoc.pageRect(at: 0)
        let contR1 = contDoc.pageRect(at: 1)

        // Draw stroke on Page 0 at relative offset (+100, +120)
        model.selectTool(.pen)
        let p0Start = CGPoint(x: contR0.minX + 100, y: contR0.minY + 120)
        let p0End = CGPoint(x: contR0.minX + 200, y: contR0.minY + 160)
        model.beginStroke(at: p0Start, isEraser: false)
        model.addPoint(p0End)
        model.endStroke()

        // Draw shape on Page 1 at relative offset (+80, +90)
        model.selectTool(.shape)
        model.shapeSettings.kind = .rectangle
        model.beginShape(at: CGPoint(x: contR1.minX + 80, y: contR1.minY + 90))
        model.updateShape(to: CGPoint(x: contR1.minX + 180, y: contR1.minY + 190))
        model.endShape()

        // Draw text on Page 1 at relative offset (+50, +300)
        model.selectTool(.text)
        model.beginTextEditing(at: CGPoint(x: contR1.minX + 50, y: contR1.minY + 300))
        model.editingTextDraft = "Page 2 Note"
        model.commitTextEditing()

        // Switch to Two-Page View: every annotation must translate to stay at exact same relative page offsets
        model.setPDFScrollMode(.twoPage)
        let twoDoc = try XCTUnwrap(model.pdfDocument)
        XCTAssertEqual(twoDoc.scrollMode, .twoPage)
        let twoR0 = twoDoc.pageRect(at: 0)
        let twoR1 = twoDoc.pageRect(at: 1)

        let movedStroke = try XCTUnwrap(model.strokes.first)
        XCTAssertEqual(movedStroke.points[0].x - twoR0.minX, 100, accuracy: 0.5)
        XCTAssertEqual(movedStroke.points[0].y - twoR0.minY, 120, accuracy: 0.5)

        let movedShape = try XCTUnwrap(model.shapes.first)
        XCTAssertEqual(movedShape.cgStart.x - twoR1.minX, 80, accuracy: 0.5)
        XCTAssertEqual(movedShape.cgStart.y - twoR1.minY, 90, accuracy: 0.5)

        let movedText = try XCTUnwrap(model.textLabels.first)
        XCTAssertEqual(movedText.cgPosition.x - twoR1.minX, 50, accuracy: 0.5)
        XCTAssertEqual(movedText.cgPosition.y - twoR1.minY, 300, accuracy: 0.5)

        // Undo in Two-Page mode must keep earlier annotations aligned in Two-Page coordinates (not revert to Continuous!)
        model.undo()
        XCTAssertTrue(model.textLabels.isEmpty)
        let shapeAfterUndo = try XCTUnwrap(model.shapes.first)
        XCTAssertEqual(shapeAfterUndo.cgStart.x - twoR1.minX, 80, accuracy: 0.5)
        XCTAssertEqual(shapeAfterUndo.cgStart.y - twoR1.minY, 90, accuracy: 0.5)

        // Switching back to Continuous + Redo restores exact original Continuous coordinates
        model.setPDFScrollMode(.continuous)
        model.redo()
        let restoredText = try XCTUnwrap(model.textLabels.first)
        XCTAssertEqual(restoredText.cgPosition.x - contR1.minX, 50, accuracy: 0.5)
        XCTAssertEqual(restoredText.cgPosition.y - contR1.minY, 300, accuracy: 0.5)

        // Spread-aligned next/prev navigation in Two-Page mode never stalls on same spread
        model.setPDFScrollMode(.twoPage)
        model.currentPDFPageIndex = 0
        model.nextPDFPage()
        XCTAssertEqual(model.currentPDFPageIndex, 2)
        model.nextPDFPage()
        XCTAssertEqual(model.currentPDFPageIndex, 2, "Already on last spread (2,3); must not stall onto 3")
        model.currentPDFPageIndex = 3
        model.previousPDFPage()
        XCTAssertEqual(model.currentPDFPageIndex, 0, "From right page of spread (2,3) must jump directly to spread (0,1)")
        model.currentPDFPageIndex = 1
        model.previousPDFPage()
        XCTAssertEqual(model.currentPDFPageIndex, 1, "Already on first spread (0,1); must not stall onto 0")

        // togglePDFScrollMode cycles continuous -> continuousHorizontal -> twoPage -> singlePage -> continuous
        model.setPDFScrollMode(.continuous)
        model.togglePDFScrollMode()
        XCTAssertEqual(model.pdfDocument?.scrollMode, .continuousHorizontal)
        model.togglePDFScrollMode()
        XCTAssertEqual(model.pdfDocument?.scrollMode, .twoPage)
        model.togglePDFScrollMode()
        XCTAssertEqual(model.pdfDocument?.scrollMode, .singlePage)
        model.togglePDFScrollMode()
        XCTAssertEqual(model.pdfDocument?.scrollMode, .continuous)
    }

    @MainActor
    func testExternalPDFOpensAsNormalLocalTissueAndExportsPortableWB() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let pdfBytes = makeTestMultiPagePDFData(pageSizes: [CGSize(width: 600, height: 800)])
        let externalURL = tempDir.appendingPathComponent("external_notes.pdf")
        try pdfBytes.write(to: externalURL)

        // Opening an external PDF saves it immediately as a normal local Tissue (isUnimported == false)
        model.openExternalFile(url: externalURL)
        let boardId = try XCTUnwrap(model.currentBoardId)
        let meta = try XCTUnwrap(model.boards.first(where: { $0.id == boardId }))
        XCTAssertFalse(meta.isUnimported, "Opened external PDF must be saved as a normal local Tissue")
        XCTAssertNil(meta.linkedPDFPath)
        XCTAssertEqual(meta.pdfPageCount, 1)
        XCTAssertFalse(model.pdfDocument?.isUnimported ?? true)
        XCTAssertTrue(
            model.recentFiles.contains(where: { $0.deletingPathExtension().lastPathComponent == boardId }),
            "Opened PDF Tissue must appear immediately in Recents"
        )

        // Add an annotation, save, and delete the original external PDF on disk to verify self-contained local storage
        model.strokes.append(Stroke(
            points: [CGPoint(x: 50, y: 50), CGPoint(x: 180, y: 120)],
            codableColor: CodableColor(r: 0, g: 0, b: 0, a: 1),
            lineWidth: 3.0,
            isEraser: false,
            presetIndex: 0
        ))
        model.save()
        try FileManager.default.removeItem(at: externalURL)

        let savedOnDisk = try Data(contentsOf: store.boardURL(for: boardId))
        XCTAssertFalse(WBBinaryCodec.isBinaryWB(savedOnDisk), "Managed board Cmd+S should use BoardStore binary plist")

        // Reloading after external source deletion still succeeds with full PDF bytes & annotations intact
        let reloadedModel = DrawingModel(store: store, userDefaults: testDefaults)
        reloadedModel.loadBoard(id: boardId)
        XCTAssertEqual(reloadedModel.pdfDocument?.pdfData, pdfBytes)
        XCTAssertEqual(reloadedModel.strokes.count, 1)

        // Exporting as .wb produces a complete portable TBWB package containing full PDF bytes + annotations
        let exportedWB = try XCTUnwrap(reloadedModel.wbData(forBoardId: boardId))
        XCTAssertTrue(WBBinaryCodec.isBinaryWB(exportedWB))
        let decodedWB = try DrawingModel.decodeWBData(exportedWB)
        XCTAssertEqual(decodedWB.pdfDocument?.pdfData, pdfBytes)
        XCTAssertEqual(decodedWB.strokes.count, 1)
        XCTAssertFalse(decodedWB.pdfDocument?.isUnimported ?? true)

        // Backward compatibility: pre-existing boards.json entries with isUnimported: true still decode cleanly
        let legacyJSON = """
        {"id":"legacy01","name":"Legacy PDF","created":0,"modified":0,"isPinned":false,"pdfPageCount":2,"isUnimported":true}
        """.data(using: .utf8)!
        let decodedLegacyMeta = try JSONDecoder().decode(BoardMeta.self, from: legacyJSON)
        XCTAssertTrue(decodedLegacyMeta.isUnimported)
        XCTAssertEqual(decodedLegacyMeta.pdfPageCount, 2)

        // Resetting canvas state via createBoard clears fast-scroll and pending zoom step
        model.isPDFScrollingFast = true
        model.zoomInPDF()
        XCTAssertNotNil(model.pendingPDFZoomStep)
        model.createBoard(name: "Blank")
        XCTAssertFalse(model.isPDFScrollingFast)
        XCTAssertNil(model.pendingPDFZoomStep)

        // Trashing and restoring preserves PDF Tissue cleanly as a normal local Tissue
        model.trashBoard(id: boardId, name: meta.name)
        let trashId = try XCTUnwrap(model.trashedBoards.first?.id)
        XCTAssertTrue(model.restoreBoard(id: trashId))
        let restoredMeta = try XCTUnwrap(model.boards.first)
        XCTAssertFalse(restoredMeta.isUnimported)
        XCTAssertEqual(restoredMeta.pdfPageCount, 1)
    }

    // MARK: - Preview PDF Expansion (Phases 1–5) Regression Tests

    private func makeTestPDFWithText(pages: [(size: CGSize, text: String)]) -> Data {
        let out = NSMutableData()
        guard let consumer = CGDataConsumer(data: out as CFMutableData) else { return Data() }
        var defaultBox = CGRect(origin: .zero, size: pages.first?.size ?? CGSize(width: 612, height: 792))
        guard let ctx = CGContext(consumer: consumer, mediaBox: &defaultBox, nil) else { return Data() }

        for entry in pages {
            var box = CGRect(origin: .zero, size: entry.size)
            ctx.beginPage(mediaBox: &box)
            ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
            ctx.fill(box)

            let font = CTFontCreateWithName("Helvetica" as CFString, 22, nil)
            let attrs: [NSAttributedString.Key: Any] = [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(red: 0, green: 0, blue: 0, alpha: 1),
            ]
            let attrStr = NSAttributedString(string: entry.text, attributes: attrs)
            let line = CTLineCreateWithAttributedString(attrStr)
            ctx.saveGState()
            ctx.textMatrix = .identity
            ctx.textPosition = CGPoint(x: 48, y: entry.size.height - 96)
            CTLineDraw(line, ctx)
            ctx.restoreGState()
            ctx.endPage()
        }
        ctx.closePDF()
        return out as Data
    }

    func testPDFExtrasWBBinaryJSONAndBoardStoreRoundTrip() throws {
        let pdfBytes = makeTestMultiPagePDFData(pageSizes: [
            CGSize(width: 612, height: 792),
            CGSize(width: 612, height: 792),
        ])
        let markup = PDFTextMarkup(
            pageIndex: 0,
            kind: .highlight,
            rects: [PDFNormalizedRect(x: 0.1, y: 0.2, width: 0.35, height: 0.04)],
            color: CodableColor(r: 1.0, g: 0.92, b: 0.23, a: 0.45),
            quotedText: "Executive Summary"
        )
        let note = PDFStickyNote(
            pageIndex: 1,
            x: 0.42,
            y: 0.31,
            text: "Double check Q4 figures",
            color: CodableColor(r: 1.0, g: 0.85, b: 0.25, a: 1.0),
            style: .callout
        )
        let bookmark = PDFBookmark(pageIndex: 1, title: "Financials")
        let redaction = PDFRedaction(
            pageIndex: 0,
            rect: PDFNormalizedRect(x: 0.2, y: 0.5, width: 0.25, height: 0.05),
            label: "SSN"
        )
        let loupe = PDFLoupe(pageIndex: 0, centerX: 0.65, centerY: 0.45, radius: 0.14, magnification: 2.5)
        let formField = PDFStoredFormField(fieldName: "full_name", kind: .text, textValue: "Ada Lovelace", boolValue: false)
        let metadata = PDFDocumentMetadata(title: "Annual Report", author: "Tissue Box", subject: "Finance", keywords: "q4, summary")

        let pdfDoc = PDFCanvasDocument(
            pdfData: pdfBytes,
            pageSizes: [CodablePoint(CGPoint(x: 612, y: 792)), CodablePoint(CGPoint(x: 612, y: 792))],
            pageGap: 24,
            scrollMode: .continuous,
            appearance: .original,
            textMarkups: [markup],
            stickyNotes: [note],
            bookmarks: [bookmark],
            redactions: [redaction],
            loupes: [loupe],
            formFields: [formField],
            metadata: metadata
        )
        let save = SaveData(strokes: [], placedImages: [], fills: [], scenes: [], pdfDocument: pdfDoc)

        // 1. TBWB v2 Binary Codec with flagPDFExtras (0x0008)
        let binary = try WBBinaryCodec.encode(save)
        XCTAssertTrue(WBBinaryCodec.isBinaryWB(binary))
        let flags = UInt16(binary[6]) | (UInt16(binary[7]) << 8)
        XCTAssertNotEqual(flags & 0x0004, 0, "flagPDFDocument must be set")
        XCTAssertNotEqual(flags & 0x0008, 0, "flagPDFExtras must be set when extras exist")

        let decodedBin = try WBBinaryCodec.decode(binary)
        let binPDF = try XCTUnwrap(decodedBin.pdfDocument)
        XCTAssertEqual(binPDF.textMarkups, [markup])
        XCTAssertEqual(binPDF.stickyNotes, [note])
        XCTAssertEqual(binPDF.bookmarks, [bookmark])
        XCTAssertEqual(binPDF.redactions, [redaction])
        XCTAssertEqual(binPDF.loupes, [loupe])
        XCTAssertEqual(binPDF.formFields, [formField])
        XCTAssertEqual(binPDF.metadata, metadata)

        // 2. JSON round-trip
        let json = try JSONEncoder().encode(save)
        let decodedJson = try JSONDecoder().decode(SaveData.self, from: json)
        let jsonPDF = try XCTUnwrap(decodedJson.pdfDocument)
        XCTAssertEqual(jsonPDF.textMarkups.count, 1)
        XCTAssertEqual(jsonPDF.stickyNotes.first?.style, .callout)
        XCTAssertEqual(jsonPDF.bookmarks.first?.title, "Financials")
        XCTAssertEqual(jsonPDF.redactions.first?.label, "SSN")
        XCTAssertEqual(jsonPDF.loupes.first?.magnification, 2.5)
        XCTAssertEqual(jsonPDF.formFields.first?.textValue, "Ada Lovelace")
        XCTAssertEqual(jsonPDF.metadata?.author, "Tissue Box")

        // 3. BoardStore binary plist persistence round-trip
        try store.saveBoardSync(id: "pdf_extras_board", saveData: save)
        let loaded = try store.loadBoard(id: "pdf_extras_board")
        let storedPDF = try XCTUnwrap(loaded.pdfDocument)
        XCTAssertEqual(storedPDF.textMarkups, [markup])
        XCTAssertEqual(storedPDF.stickyNotes, [note])
        XCTAssertEqual(storedPDF.bookmarks, [bookmark])
        XCTAssertEqual(storedPDF.redactions, [redaction])
        XCTAssertEqual(storedPDF.loupes, [loupe])
        XCTAssertEqual(storedPDF.formFields, [formField])
        XCTAssertEqual(storedPDF.metadata, metadata)

        // 4. Backward compatibility: empty extras does NOT set flagPDFExtras bit
        let plainPDF = PDFCanvasDocument(
            pdfData: pdfBytes,
            pageSizes: [CodablePoint(CGPoint(x: 612, y: 792)), CodablePoint(CGPoint(x: 612, y: 792))]
        )
        let plainBin = try WBBinaryCodec.encode(SaveData(strokes: [], placedImages: [], fills: [], scenes: [], pdfDocument: plainPDF))
        let plainFlags = UInt16(plainBin[6]) | (UInt16(plainBin[7]) << 8)
        XCTAssertEqual(plainFlags & 0x0008, 0, "Empty extras should omit flagPDFExtras for clean backward compatibility")
    }

    @MainActor
    func testPDFTextSearchMarkupsBookmarksStickyNotesSignaturesRedactionsAndLoupes() throws {
        let pdfBytes = makeTestPDFWithText(pages: [
            (CGSize(width: 612, height: 792), "Tissue Box Preview Reader Alpha"),
            (CGSize(width: 612, height: 792), "Quarterly Preview Summary Beta"),
        ])

        // Phase 1: Full-text search across pages
        let matches = PDFTextEngine.search(query: "Preview", in: pdfBytes)
        XCTAssertEqual(matches.count, 2)
        XCTAssertEqual(matches[0].pageIndex, 0)
        XCTAssertEqual(matches[1].pageIndex, 1)
        XCTAssertFalse(matches[0].rects.isEmpty)
        XCTAssertTrue(matches[0].snippet.localizedCaseInsensitiveContains("Preview"))

        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertTrue(model.importPDFFile(data: pdfBytes, suggestedName: "SearchAndMarkup"))

        // Bookmarks toggle + rename + delete
        model.currentPDFPageIndex = 0
        model.toggleBookmarkCurrentPDFPage()
        XCTAssertEqual(model.pdfDocument?.bookmarks.count, 1)
        let bmId = try XCTUnwrap(model.pdfDocument?.bookmarks.first?.id)
        model.renamePDFBookmark(id: bmId, title: "Cover")
        XCTAssertEqual(model.pdfDocument?.bookmarks.first?.title, "Cover")
        model.toggleBookmarkCurrentPDFPage()
        XCTAssertTrue(model.pdfDocument?.bookmarks.isEmpty ?? false)

        // Text markups
        model.addPDFTextMarkup(
            pageIndex: 0,
            kind: .underline,
            rects: [PDFNormalizedRect(x: 0.1, y: 0.1, width: 0.3, height: 0.04)],
            color: CodableColor(r: 0, g: 0.5, b: 1, a: 0.9),
            quotedText: "Preview"
        )
        XCTAssertEqual(model.pdfDocument?.textMarkups.count, 1)

        // Phase 2: Sticky Notes, Redactions, Loupes
        model.addPDFStickyNote(pageIndex: 0, normalizedX: 0.5, normalizedY: 0.5, style: .sticky)
        XCTAssertEqual(model.pdfDocument?.stickyNotes.count, 1)
        var note = try XCTUnwrap(model.pdfDocument?.stickyNotes.first)
        note.text = "Check footnote"
        model.updatePDFStickyNote(note)
        XCTAssertEqual(model.pdfDocument?.stickyNotes.first?.text, "Check footnote")

        model.addPDFRedaction(pageIndex: 0, rect: PDFNormalizedRect(x: 0.1, y: 0.2, width: 0.2, height: 0.06), label: "REDACTED")
        XCTAssertEqual(model.pdfDocument?.redactions.count, 1)

        model.addPDFLoupe(pageIndex: 0, centerX: 0.4, centerY: 0.4)
        XCTAssertEqual(model.pdfDocument?.loupes.count, 1)

        // Phase 2: SavedSignature normalize + insert as editable vector strokes
        let rawSigStrokes: [[CGPoint]] = [
            [CGPoint(x: 10, y: 40), CGPoint(x: 60, y: 10), CGPoint(x: 120, y: 45)],
            [CGPoint(x: 130, y: 20), CGPoint(x: 180, y: 35)],
        ]
        let sig = try XCTUnwrap(SavedSignatureStore.normalize(rawStrokes: rawSigStrokes, name: "Test Sig"))
        XCTAssertEqual(sig.strokes.count, 2)
        XCTAssertGreaterThan(sig.aspectRatio, 1.0)
        model.insertSavedSignature(sig)
        XCTAssertEqual(model.strokes.count, 2)
        XCTAssertEqual(model.selectedStrokeIds.count, 2)
        XCTAssertTrue(model.isPDFAnnotationMode)
    }

    func testPDFPageEditorRotateDeleteReorderInsertMergeExtractAndCrop() throws {
        let pdfBytes = makeTestMultiPagePDFData(pageSizes: [
            CGSize(width: 600, height: 800),
            CGSize(width: 600, height: 800),
            CGSize(width: 600, height: 800),
        ])
        let baseDoc = PDFCanvasDocument(
            pdfData: pdfBytes,
            pageSizes: [
                CodablePoint(CGPoint(x: 600, y: 800)),
                CodablePoint(CGPoint(x: 600, y: 800)),
                CodablePoint(CGPoint(x: 600, y: 800)),
            ],
            pageGap: 24,
            scrollMode: .continuous,
            appearance: .original,
            textMarkups: [
                PDFTextMarkup(pageIndex: 0, kind: .highlight, rects: [PDFNormalizedRect(x: 0.1, y: 0.2, width: 0.2, height: 0.05)], color: CodableColor(r: 1, g: 0.9, b: 0.2, a: 0.5)),
                PDFTextMarkup(pageIndex: 2, kind: .underline, rects: [PDFNormalizedRect(x: 0.2, y: 0.3, width: 0.2, height: 0.05)], color: CodableColor(r: 0, g: 0.48, b: 1, a: 0.9)),
            ],
            stickyNotes: [
                PDFStickyNote(pageIndex: 1, x: 0.25, y: 0.25, text: "Middle page note"),
            ],
            bookmarks: [
                PDFBookmark(pageIndex: 0, title: "Start"),
                PDFBookmark(pageIndex: 2, title: "End"),
            ]
        )
        let r0 = baseDoc.pageRect(at: 0)
        let strokeOnP0 = Stroke(
            points: [CGPoint(x: r0.minX + 100, y: r0.minY + 120), CGPoint(x: r0.minX + 200, y: r0.minY + 120)],
            color: .black,
            lineWidth: 3,
            isEraser: false
        )
        let state0 = PDFEditableState(
            pdfDocument: baseDoc,
            strokes: [strokeOnP0],
            placedImages: [],
            fills: [],
            shapes: [],
            textLabels: []
        )

        // 1. Rotate page 0 clockwise: 600×800 -> 800×600
        let rotated = try XCTUnwrap(PDFPageEditor.rotatePages([0], clockwise: true, state: state0))
        XCTAssertEqual(rotated.pdfDocument.pageSizes[0].x, 800, accuracy: 1.0)
        XCTAssertEqual(rotated.pdfDocument.pageSizes[0].y, 600, accuracy: 1.0)
        XCTAssertEqual(rotated.pdfDocument.pageSizes[1].x, 600, accuracy: 1.0)
        XCTAssertEqual(rotated.strokes.count, 1)

        // 2. Reorder [2, 0, 1]: old page 2 -> index 0, old page 0 -> index 1, old page 1 -> index 2
        let reordered = try XCTUnwrap(PDFPageEditor.reorderPages(newOrder: [2, 0, 1], state: PDFEditableState(
            pdfDocument: rotated.pdfDocument,
            strokes: rotated.strokes,
            placedImages: rotated.placedImages,
            fills: rotated.fills,
            shapes: rotated.shapes,
            textLabels: rotated.textLabels
        )))
        XCTAssertEqual(reordered.pdfDocument.pageCount, 3)
        XCTAssertEqual(reordered.pdfDocument.bookmarks.first(where: { $0.title == "End" })?.pageIndex, 0)
        XCTAssertEqual(reordered.pdfDocument.bookmarks.first(where: { $0.title == "Start" })?.pageIndex, 1)
        XCTAssertEqual(reordered.pdfDocument.stickyNotes.first?.pageIndex, 2)

        // 3. Delete page 2 (which has the sticky note) -> 2 pages remain, sticky note removed
        let deleted = try XCTUnwrap(PDFPageEditor.deletePages([2], state: PDFEditableState(
            pdfDocument: reordered.pdfDocument,
            strokes: reordered.strokes,
            placedImages: reordered.placedImages,
            fills: reordered.fills,
            shapes: reordered.shapes,
            textLabels: reordered.textLabels
        )))
        XCTAssertEqual(deleted.pdfDocument.pageCount, 2)
        XCTAssertTrue(deleted.pdfDocument.stickyNotes.isEmpty)
        // Guard: deleting all pages returns nil
        XCTAssertNil(PDFPageEditor.deletePages([0, 1], state: PDFEditableState(
            pdfDocument: deleted.pdfDocument, strokes: [], placedImages: [], fills: [], shapes: [], textLabels: []
        )))

        // 4. Insert Blank Page at index 0 -> shifts existing bookmarks by +1
        let inserted = try XCTUnwrap(PDFPageEditor.insertBlankPage(at: 0, state: PDFEditableState(
            pdfDocument: deleted.pdfDocument,
            strokes: deleted.strokes,
            placedImages: deleted.placedImages,
            fills: deleted.fills,
            shapes: deleted.shapes,
            textLabels: deleted.textLabels
        )))
        XCTAssertEqual(inserted.pdfDocument.pageCount, 3)
        XCTAssertEqual(inserted.pdfDocument.bookmarks.first(where: { $0.title == "End" })?.pageIndex, 1)
        XCTAssertEqual(inserted.pdfDocument.bookmarks.first(where: { $0.title == "Start" })?.pageIndex, 2)

        // 5. Merge a 2-page PDF at the end -> 5 pages total
        let otherPDF = makeTestMultiPagePDFData(pageSizes: [CGSize(width: 500, height: 700), CGSize(width: 500, height: 700)])
        let merged = try XCTUnwrap(PDFPageEditor.mergePDF(otherPDFData: otherPDF, insertAt: 3, state: PDFEditableState(
            pdfDocument: inserted.pdfDocument,
            strokes: inserted.strokes,
            placedImages: inserted.placedImages,
            fills: inserted.fills,
            shapes: inserted.shapes,
            textLabels: inserted.textLabels
        )))
        XCTAssertEqual(merged.pdfDocument.pageCount, 5)

        // 6. Extract subset of pages [0, 3] -> standalone 2-page PDF
        let extractedData = try XCTUnwrap(PDFPageEditor.extractPages([0, 3], from: merged.pdfDocument.pdfData))
        let extractedDoc = try XCTUnwrap(PDFKit.PDFDocument(data: extractedData))
        XCTAssertEqual(extractedDoc.pageCount, 2)

        // 7. Crop page 0 to inner 50% × 50% -> dimensions halved
        let origSize0 = merged.pdfDocument.pageSizes[0]
        let cropped = try XCTUnwrap(PDFPageEditor.cropPages(
            [0],
            normalizedCropRect: PDFNormalizedRect(x: 0.25, y: 0.25, width: 0.5, height: 0.5),
            state: PDFEditableState(
                pdfDocument: merged.pdfDocument,
                strokes: merged.strokes,
                placedImages: merged.placedImages,
                fills: merged.fills,
                shapes: merged.shapes,
                textLabels: merged.textLabels
            )
        ))
        XCTAssertEqual(cropped.pdfDocument.pageSizes[0].x, origSize0.x * 0.5, accuracy: 2.0)
        XCTAssertEqual(cropped.pdfDocument.pageSizes[0].y, origSize0.y * 0.5, accuracy: 2.0)
    }

    func testPDFFormsSecurityMetadataExportFiltersAndRedactionBaking() throws {
        let pdfBytes = makeTestPDFWithText(pages: [
            (CGSize(width: 612, height: 792), "CONFIDENTIAL SECRET CODE 12345"),
            (CGSize(width: 612, height: 792), "PUBLIC SUMMARY PAGE TWO"),
        ])

        // Phase 4: Metadata update + Document Inspector
        let customMeta = PDFDocumentMetadata(
            title: "Project Orion",
            author: "Piyush",
            subject: "Confidential Brief",
            keywords: "orion, pdf"
        )
        let withMeta = try XCTUnwrap(PDFFormAndSecurityEngine.applyFormFieldsAndMetadata(
            to: pdfBytes,
            formFields: [],
            metadata: customMeta,
            security: nil
        ))
        let info = PDFFormAndSecurityEngine.inspectDocument(pdfData: withMeta, overrideMetadata: nil)
        XCTAssertEqual(info.pageCount, 2)
        XCTAssertEqual(info.metadata.title, "Project Orion")
        XCTAssertEqual(info.metadata.author, "Piyush")
        XCTAssertFalse(info.isEncrypted)

        // Phase 4: Password protection + unlock verification
        let security = PDFSecurityOptions(
            userPassword: "open-secret",
            ownerPassword: "owner-secret",
            allowPrinting: true,
            allowCopying: false,
            allowModifying: false
        )
        let encryptedData = try XCTUnwrap(PDFExportFilterEngine.applySecurity(security, to: withMeta))
        XCTAssertTrue(PDFFormAndSecurityEngine.isPasswordProtected(encryptedData))
        XCTAssertNil(PDFFormAndSecurityEngine.unlockPDF(encryptedData, password: "wrong-password"))
        let unlockedData = try XCTUnwrap(PDFFormAndSecurityEngine.unlockPDF(encryptedData, password: "open-secret"))
        XCTAssertFalse(PDFFormAndSecurityEngine.isPasswordProtected(unlockedData))

        // Phase 5: Permanent Redaction Baking on page 0 ONLY (hybrid vector/raster)
        let redaction = PDFRedaction(
            pageIndex: 0,
            rect: PDFNormalizedRect(x: 0.02, y: 0.02, width: 0.96, height: 0.25),
            label: "REDACTED"
        )
        let bakedData = try XCTUnwrap(PDFExportFilterEngine.processPDFData(
            pdfBytes,
            filter: .none,
            redactions: [redaction],
            bakeRedactions: true
        ))
        // Page 0 was rasterized -> underlying text "SECRET" is PERMANENTLY DESTROYED
        let secretHits = PDFTextEngine.search(query: "SECRET", in: bakedData)
        XCTAssertTrue(secretHits.isEmpty, "Redacted page 0 text must be permanently destroyed after raster baking")
        // Page 1 had no redactions -> stays crisp vector text ("SUMMARY" still searchable!)
        let publicHits = PDFTextEngine.search(query: "SUMMARY", in: bakedData)
        XCTAssertEqual(publicHits.count, 1)
        XCTAssertEqual(publicHits[0].pageIndex, 1)

        // Phase 5: Export Filters (Grayscale, B&W, Sepia, Reduce Size) produce valid 2-page PDFs
        for filter in [PDFExportFilter.reduceSize, .grayscale, .blackAndWhite, .sepia] {
            let filtered = try XCTUnwrap(PDFExportFilterEngine.processPDFData(
                pdfBytes,
                filter: filter,
                redactions: [],
                bakeRedactions: false
            ))
            let filteredDoc = try XCTUnwrap(PDFKit.PDFDocument(data: filtered))
            XCTAssertEqual(filteredDoc.pageCount, 2, "Filter \(filter.rawValue) must preserve 2 pages")
        }
    }

    func testPDFUXRefinementsPointerOverlayUndoDragRedactAndWYSIWYG() throws {
        let model = DrawingModel(store: store, userDefaults: UserDefaults(suiteName: "com.whiteboard.tests.pdfux.\(UUID().uuidString)")!)
        let pdfBytes = makeTestPDFWithText(pages: [
            (CGSize(width: 612, height: 792), "Sample PDF Page One"),
        ])
        model.pdfDocument = PDFCanvasDocument(
            pdfData: pdfBytes,
            pageSizes: [CodablePoint(CGPoint(x: 612, y: 792))]
        )
        model.isPDFAnnotationMode = true

        // 1. Persistent overlay tools: placing a redaction, loupe, or sticky note keeps the tool active
        model.activePDFOverlayTool = .redaction
        model.beginPDFRedactionDrag(pageIndex: 0, startNorm: CGPoint(x: 0.4, y: 0.3))
        model.updatePDFRedactionDrag(to: CGPoint(x: 0.1, y: 0.15))
        model.commitPDFRedactionDrag()
        XCTAssertEqual(model.activePDFOverlayTool, .redaction, "Redaction tool must stay active for consecutive placements")
        XCTAssertEqual(model.pdfDocument?.redactions.count, 1)
        let firstRed = try XCTUnwrap(model.pdfDocument?.redactions.first)
        XCTAssertEqual(firstRed.rect.x, 0.1, accuracy: 0.001)
        XCTAssertEqual(firstRed.rect.y, 0.15, accuracy: 0.001)
        XCTAssertEqual(firstRed.rect.width, 0.3, accuracy: 0.001)
        XCTAssertEqual(firstRed.rect.height, 0.15, accuracy: 0.001)

        // Tiny accidental drag is ignored
        model.beginPDFRedactionDrag(pageIndex: 0, startNorm: CGPoint(x: 0.5, y: 0.5))
        model.updatePDFRedactionDrag(to: CGPoint(x: 0.502, y: 0.502))
        model.commitPDFRedactionDrag()
        XCTAssertEqual(model.pdfDocument?.redactions.count, 1)

        // Loupe stays active and is undoable
        model.activePDFOverlayTool = .loupe
        model.addPDFLoupe(pageIndex: 0, centerX: 0.5, centerY: 0.5)
        XCTAssertEqual(model.activePDFOverlayTool, .loupe, "Loupe tool must stay active for consecutive placements")
        XCTAssertEqual(model.pdfDocument?.loupes.count, 1)

        // Sticky note stays active and is undoable
        model.activePDFOverlayTool = .stickyNote
        model.addPDFStickyNote(pageIndex: 0, normalizedX: 0.2, normalizedY: 0.2, style: .sticky)
        XCTAssertEqual(model.activePDFOverlayTool, .stickyNote)
        XCTAssertEqual(model.pdfDocument?.stickyNotes.count, 1)

        // Text markup is undoable
        model.addPDFTextMarkup(
            pageIndex: 0,
            kind: .highlight,
            rects: [PDFNormalizedRect(x: 0.1, y: 0.1, width: 0.2, height: 0.04)],
            color: CodableColor(r: 1, g: 0.9, b: 0.2, a: 0.5),
            quotedText: "Sample"
        )
        XCTAssertEqual(model.pdfDocument?.textMarkups.count, 1)

        // 2. Undo / Redo across TextMarkup, StickyNote, Loupe, and Redaction
        model.undo() // undo text markup
        XCTAssertEqual(model.pdfDocument?.textMarkups.count, 0)
        model.undo() // undo sticky note
        XCTAssertEqual(model.pdfDocument?.stickyNotes.count, 0)
        model.undo() // undo loupe
        XCTAssertEqual(model.pdfDocument?.loupes.count, 0)
        model.undo() // undo redaction
        XCTAssertEqual(model.pdfDocument?.redactions.count, 0)

        model.redo() // restore redaction
        XCTAssertEqual(model.pdfDocument?.redactions.count, 1)
        model.redo() // restore loupe
        XCTAssertEqual(model.pdfDocument?.loupes.count, 1)

        // 3. Pointer tool: rectangular marquee selection + selecting & deleting redaction/loupe with undo
        model.selectTool(.pointer)
        XCTAssertEqual(model.currentTool, .pointer)
        XCTAssertTrue(model.currentTool.isSelectionTool)
        XCTAssertEqual(model.activePDFOverlayTool, .none)

        let insideStroke = Stroke(
            points: [CGPoint(x: 120, y: 120), CGPoint(x: 160, y: 160)],
            color: .black,
            lineWidth: 3,
            isEraser: false
        )
        let outsideStroke = Stroke(
            points: [CGPoint(x: 500, y: 500), CGPoint(x: 540, y: 540)],
            color: .black,
            lineWidth: 3,
            isEraser: false
        )
        model.strokes = [insideStroke, outsideStroke]
        model.beginMarqueeSelection(at: CGPoint(x: 100, y: 100))
        model.updateMarqueeSelection(from: CGPoint(x: 100, y: 100), to: CGPoint(x: 200, y: 200))
        model.endMarqueeSelection(scale: 1.0)
        XCTAssertEqual(model.selectedStrokeIds, [insideStroke.id])

        // Delete selected redaction via Pointer tool and undo it back
        let redId = try XCTUnwrap(model.pdfDocument?.redactions.first?.id)
        model.clearSelection()
        model.selectedPDFRedactionId = redId
        model.deleteSelected()
        XCTAssertEqual(model.pdfDocument?.redactions.count, 0)
        model.undo()
        XCTAssertEqual(model.pdfDocument?.redactions.count, 1)

        // 4. WYSIWYG rich-text <-> Markdown round-trip (zero visible formatting tokens)
        let presets = TextSettings().lightPresets
        let sampleMd = "Plain **bold** *italic* <u>under</u> ~~strike~~ `code` <sup>2</sup> <sub>n</sub> <c:2>red</c>"
        let attr = MarkdownTextEngine.attributedString(
            fromMarkdown: sampleMd,
            baseFontSize: 16,
            baseBold: false,
            baseColor: .labelColor,
            presets: presets
        )
        XCTAssertEqual(attr.string, "Plain bold italic under strike code 2 n red")
        XCTAssertFalse(attr.string.contains("**"))
        XCTAssertFalse(attr.string.contains("<u>"))
        XCTAssertFalse(attr.string.contains("<c:2>"))

        let serialized = MarkdownTextEngine.markdown(from: attr, baseBold: false)
        XCTAssertEqual(serialized, sampleMd)

        // Applying a rich command to a subrange mutates formatting live without inserting raw tokens
        let storage = NSTextStorage(string: "Hello World", attributes: MarkdownTextEngine.richAttributes(
            baseFontSize: 16,
            isBold: false,
            isItalic: false,
            isUnderline: false,
            isStrikethrough: false,
            isCode: false,
            script: nil,
            colorPresetIndex: nil,
            baseColor: .labelColor,
            presets: presets
        ))
        var typing: [NSAttributedString.Key: Any] = [:]
        MarkdownTextEngine.applyRichCommand(
            .toggleBold,
            to: storage,
            selectedRange: NSRange(location: 6, length: 5),
            typingAttributes: &typing,
            baseFontSize: 16,
            baseBold: false,
            baseColor: .labelColor,
            presets: presets
        )
        XCTAssertEqual(storage.string, "Hello World")
        XCTAssertEqual(MarkdownTextEngine.markdown(from: storage, baseBold: false), "Hello **World**")

        // 5. PDF Zoom Mode 3-way cycle (Free Zoom -> Vertical Fit -> Horizontal Fit -> Free Zoom)
        let wideViewport = CGSize(width: 1200, height: 800)
        let pdfDoc = try XCTUnwrap(model.pdfDocument)
        let fitW = pdfDoc.fitWidthScale(for: wideViewport, pageIndex: 0)
        let fitH = pdfDoc.fitHeightScale(for: wideViewport, pageIndex: 0)
        XCTAssertGreaterThan(fitW, fitH, "Portrait PDF page on landscape window must zoom larger in Fit Width than Fit Height")
        model.setPDFZoomMode(.free)
        XCTAssertEqual(model.pdfZoomMode, .free)
        model.cyclePDFZoomMode()
        XCTAssertEqual(model.pdfZoomMode, .fitHeight)
        model.cyclePDFZoomMode()
        XCTAssertEqual(model.pdfZoomMode, .fitWidth)
        model.cyclePDFZoomMode()
        XCTAssertEqual(model.pdfZoomMode, .free)
        model.setPDFZoomMode(.fitWidth)
        model.zoomInPDF()
        XCTAssertEqual(model.pdfZoomMode, .free, "Manual zoom step must transition to Free Zoom")

        // 6. Selectable text line hit-testing & line selection for I-beam cursor / drag selection
        let lineRects = PDFTextEngine.selectableTextLineRects(for: 0, in: pdfBytes)
        XCTAssertFalse(lineRects.isEmpty, "Generated text PDF must expose selectable line rects")
        if let firstLine = lineRects.first {
            let midPt = CGPoint(x: firstLine.x + firstLine.width * 0.5, y: firstLine.y + firstLine.height * 0.5)
            XCTAssertTrue(PDFTextEngine.hasSelectableText(at: midPt, pageIndex: 0, in: pdfBytes))
            let lineSel = PDFTextEngine.selectLine(at: midPt, pageIndex: 0, in: pdfBytes)
            XCTAssertNotNil(lineSel)
            XCTAssertTrue(lineSel?.text.contains("Sample") == true)
        }
        XCTAssertFalse(PDFTextEngine.hasSelectableText(at: CGPoint(x: 0.98, y: 0.98), pageIndex: 0, in: pdfBytes))

        // 7. Close icon replaces Home icon on toolbar
        XCTAssertEqual(ToolbarItemID.home.systemImage, "xmark")

        // 8. Radial palette is strictly blocked in PDF Reading Mode and allowed only in Annotation Mode
        model.setPDFAnnotationMode(false)
        XCTAssertFalse(model.isPDFAnnotationMode)
        model.togglePencilSqueezePalette(at: CGPoint(x: 320, y: 240), fallbackSize: wideViewport)
        XCTAssertFalse(model.showPencilSqueezePalette, "Radial palette must never open in PDF Reading Mode")

        model.setPDFAnnotationMode(true)
        model.togglePencilSqueezePalette(at: CGPoint(x: 320, y: 240), fallbackSize: wideViewport)
        XCTAssertTrue(model.showPencilSqueezePalette, "Radial palette must open in PDF Annotation Mode")
        XCTAssertEqual(model.pencilSqueezePaletteLocation, CGPoint(x: 320, y: 240))

        model.setPDFAnnotationMode(false)
        XCTAssertFalse(model.showPencilSqueezePalette, "Exiting PDF Annotation Mode must dismiss radial palette")

        // 9. Inline page input (⌘G) & Find (⌘F) reveal toolbar and bump triggers
        model.isToolbarVisible = false
        let beforeFocus = model.pdfPageInputFocusTrigger
        model.focusPDFPageInput()
        XCTAssertTrue(model.isToolbarVisible)
        XCTAssertEqual(model.pdfPageInputFocusTrigger, beforeFocus + 1)

        model.isToolbarVisible = false
        model.openPDFSearch()
        XCTAssertTrue(model.isToolbarVisible)
        XCTAssertTrue(model.showPDFSearchBar)
        model.closePDFSearch()
        XCTAssertFalse(model.showPDFSearchBar)

        // 10. 100% actual-size reset via setPDFZoomMode(.free) computes 1.0 scale & smart invert icon
        let revBefore = model.pdfZoomModeRevision
        model.setPDFZoomMode(.free)
        XCTAssertEqual(model.pdfZoomMode, .free)
        XCTAssertEqual(model.pendingPDFZoomModeApply, .free)
        XCTAssertEqual(model.pdfZoomModeRevision, revBefore + 1)
        let actualViewport = pdfDoc.viewport(for: .free, pageIndex: 0, viewportSize: wideViewport)
        XCTAssertEqual(actualViewport.scale, 1.0, accuracy: 0.0001)
        XCTAssertEqual(PDFPageAppearance.smartInvert.systemImage, "moon.fill")
    }

    @MainActor
    func testPDFZoomLockPreventsAllZoomChangesAndUnlockRestoresZoom() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let pdfBytes = makeTestMultiPagePDFData(pageSizes: [
            CGSize(width: 612, height: 792),
            CGSize(width: 612, height: 792),
        ])
        XCTAssertTrue(model.importPDFFile(data: pdfBytes, suggestedName: "ZoomLockDoc"))
        let pdfDoc = try XCTUnwrap(model.pdfDocument)

        // Establish a known zoom mode and viewport scale before locking
        model.setPDFZoomMode(.fitWidth)
        model.pendingPDFZoomModeApply = nil
        model.pendingPDFZoomStep = nil
        model.zoomDisplayScale = 1.45
        model.currentViewportScale = 1.45
        let revBeforeLock = model.pdfZoomModeRevision

        // Lock zoom
        model.togglePDFZoomLock()
        XCTAssertTrue(model.isPDFZoomLocked)

        // All zoom commands must be complete no-ops while locked
        model.zoomInPDF()
        XCTAssertNil(model.pendingPDFZoomStep, "zoomInPDF must be ignored when zoom is locked")
        XCTAssertEqual(model.pdfZoomMode, .fitWidth, "zoomInPDF must not alter pdfZoomMode when locked")
        XCTAssertEqual(model.zoomDisplayScale, 1.45, accuracy: 0.0001)

        model.zoomOutPDF()
        XCTAssertNil(model.pendingPDFZoomStep, "zoomOutPDF must be ignored when zoom is locked")
        XCTAssertEqual(model.pdfZoomMode, .fitWidth, "zoomOutPDF must not alter pdfZoomMode when locked")
        XCTAssertEqual(model.zoomDisplayScale, 1.45, accuracy: 0.0001)

        for targetMode in [PDFZoomMode.fitHeight, PDFZoomMode.free, PDFZoomMode.fitWidth] {
            model.setPDFZoomMode(targetMode)
            XCTAssertEqual(model.pdfZoomMode, .fitWidth, "setPDFZoomMode(\(targetMode)) must be ignored when locked")
            XCTAssertNil(model.pendingPDFZoomModeApply)
            XCTAssertEqual(model.pdfZoomModeRevision, revBeforeLock)
        }

        model.cyclePDFZoomMode()
        XCTAssertEqual(model.pdfZoomMode, .fitWidth, "cyclePDFZoomMode must be ignored when locked")
        XCTAssertNil(model.pendingPDFZoomModeApply)
        XCTAssertEqual(model.pdfZoomModeRevision, revBeforeLock)

        // Viewport clamping & page navigation with lockScale: true preserve exact scale across window resizes
        let lockedScale: CGFloat = 0.65
        let hugeWindow = CGSize(width: 2400, height: 1800)
        let clampedLocked = pdfDoc.clampedViewport(
            offset: CGSize(width: 0, height: -200),
            scale: lockedScale,
            viewportSize: hugeWindow,
            currentPageIndex: 0,
            lockScale: true
        )
        XCTAssertEqual(clampedLocked.scale, lockedScale, accuracy: 0.0001, "Locked clamp must preserve scale on resize")

        let navLocked = pdfDoc.viewportForPage(1, scale: lockedScale, viewportSize: hugeWindow, lockScale: true)
        XCTAssertEqual(navLocked.scale, lockedScale, accuracy: 0.0001, "Locked page navigation must preserve scale")

        // Locking clears any pending zoom requests queued right before lock
        model.togglePDFZoomLock()
        XCTAssertFalse(model.isPDFZoomLocked)
        model.zoomInPDF()
        XCTAssertNotNil(model.pendingPDFZoomStep)
        model.togglePDFZoomLock()
        XCTAssertTrue(model.isPDFZoomLocked)
        XCTAssertNil(model.pendingPDFZoomStep, "Locking zoom must cancel any pending zoom step")

        // Unlocking restores full zoom control
        model.togglePDFZoomLock()
        XCTAssertFalse(model.isPDFZoomLocked)

        model.setPDFZoomMode(.fitHeight)
        XCTAssertEqual(model.pdfZoomMode, .fitHeight)
        XCTAssertEqual(model.pendingPDFZoomModeApply, .fitHeight)
        XCTAssertGreaterThan(model.pdfZoomModeRevision, revBeforeLock)

        model.cyclePDFZoomMode()
        XCTAssertEqual(model.pdfZoomMode, .fitWidth)

        model.cyclePDFZoomMode()
        XCTAssertEqual(model.pdfZoomMode, .free)

        model.zoomInPDF()
        XCTAssertNotNil(model.pendingPDFZoomStep)
        XCTAssertEqual(model.pendingPDFZoomStep?.factor ?? 0, 1.25, accuracy: 0.0001)

        model.zoomOutPDF()
        XCTAssertEqual(model.pendingPDFZoomStep?.factor ?? 0, 0.8, accuracy: 0.0001)
    }

    @MainActor
    func testPDFPortraitThumbnailAndViewOptionSetters() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let pdfBytes = makeTestMultiPagePDFData(pageSizes: [
            CGSize(width: 612, height: 792),
            CGSize(width: 612, height: 792),
        ])
        XCTAssertTrue(model.importPDFFile(data: pdfBytes, suggestedName: "PortraitCard"))
        let pdfDoc = try XCTUnwrap(model.pdfDocument)

        // Direct view option setters work for expanded View Options sub-toolbar
        model.setPDFScrollMode(.twoPage)
        XCTAssertEqual(model.pdfDocument?.scrollMode, .twoPage)
        model.setPDFScrollMode(.singlePage)
        XCTAssertEqual(model.pdfDocument?.scrollMode, .singlePage)
        model.setPDFScrollMode(.continuous)
        XCTAssertEqual(model.pdfDocument?.scrollMode, .continuous)

        model.setPDFAppearance(.dim)
        XCTAssertEqual(model.pdfDocument?.appearance, .dim)
        model.setPDFAppearance(.smartInvert)
        XCTAssertEqual(model.pdfDocument?.appearance, .smartInvert)
        model.setPDFAppearance(.original)
        XCTAssertEqual(model.pdfDocument?.appearance, .original)

        model.setPDFPageShadow(false)
        XCTAssertFalse(model.appSettings.showPDFPageShadow)
        model.setPDFPageShadow(true)
        XCTAssertTrue(model.appSettings.showPDFPageShadow)

        // Portrait PDF thumbnail renders at exact vertical portrait dimensions (276x372)
        let portraitSize = CGSize(width: 276, height: 372)
        let thumb = StrokeRenderer.renderPDFThumbnail(
            pdfDocument: pdfDoc,
            strokes: [],
            placedImages: [],
            penPresets: model.penSettings.lightPresets,
            sharpiePresets: model.sharpieSettings.lightPresets,
            isDarkMode: false,
            size: portraitSize
        )
        let rendered = try XCTUnwrap(thumb)
        XCTAssertEqual(rendered.size.width, portraitSize.width, accuracy: 1.0)
        XCTAssertEqual(rendered.size.height, portraitSize.height, accuracy: 1.0)
    }

    // MARK: - Blank PDF Fix, Deduplication, Jump History Stack & Universal PDF Settings Tests

    private func countNonWhitePixels(in cgImage: CGImage) -> Int {
        let w = cgImage.width
        let h = cgImage.height
        guard w > 0, h > 0 else { return 0 }
        var rgba = [UInt8](repeating: 255, count: w * h * 4)
        guard let ctx = CGContext(
            data: &rgba,
            width: w,
            height: h,
            bitsPerComponent: 8,
            bytesPerRow: w * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return 0 }
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: w, height: h))
        var count = 0
        for i in stride(from: 0, to: rgba.count, by: 4) {
            if rgba[i] < 245 || rgba[i + 1] < 245 || rgba[i + 2] < 245 {
                count += 1
            }
        }
        return count
    }

    func testPDFBlankFixAnnotationsRotationCropBoxAndOwnerEncryption() throws {
        // (a) Annotation-only PDF (empty content stream + Ink & Square annotations)
        let annotDoc = PDFKit.PDFDocument()
        let blankPage = PDFPage()
        blankPage.setBounds(CGRect(x: 0, y: 0, width: 300, height: 400), for: .mediaBox)

        let square = PDFAnnotation(bounds: CGRect(x: 40, y: 80, width: 220, height: 180), forType: .square, withProperties: nil)
        #if os(macOS)
        square.color = NSColor(calibratedRed: 0.1, green: 0.3, blue: 0.9, alpha: 1.0)
        square.interiorColor = NSColor(calibratedRed: 0.2, green: 0.5, blue: 0.95, alpha: 1.0)
        #else
        square.color = UIColor(red: 0.1, green: 0.3, blue: 0.9, alpha: 1.0)
        square.interiorColor = UIColor(red: 0.2, green: 0.5, blue: 0.95, alpha: 1.0)
        #endif
        let border = PDFBorder()
        border.lineWidth = 4
        square.border = border
        blankPage.addAnnotation(square)

        let ink = PDFAnnotation(bounds: CGRect(x: 20, y: 20, width: 260, height: 360), forType: .ink, withProperties: nil)
        #if os(macOS)
        let inkPath = NSBezierPath()
        inkPath.move(to: NSPoint(x: 30, y: 30))
        inkPath.line(to: NSPoint(x: 240, y: 320))
        ink.add(inkPath)
        ink.color = NSColor(calibratedRed: 0.9, green: 0.1, blue: 0.1, alpha: 1.0)
        #else
        let inkPath = UIBezierPath()
        inkPath.move(to: CGPoint(x: 30, y: 30))
        inkPath.addLine(to: CGPoint(x: 240, y: 320))
        ink.add(inkPath)
        ink.color = UIColor(red: 0.9, green: 0.1, blue: 0.1, alpha: 1.0)
        #endif
        let inkBorder = PDFBorder()
        inkBorder.lineWidth = 8
        ink.border = inkBorder
        blankPage.addAnnotation(ink)

        annotDoc.insert(blankPage, at: 0)
        let annotPDFData = try XCTUnwrap(annotDoc.dataRepresentation())

        let annotCGImage = try XCTUnwrap(
            PDFCanvasCache.renderPageCGImage(
                pdfData: annotPDFData,
                pageIndex: 0,
                pixelWidth: 300,
                pixelHeight: 400,
                smartInvert: false
            )
        )
        let annotNonWhite = countNonWhitePixels(in: annotCGImage)
        XCTAssertGreaterThan(annotNonWhite, 5000, "PDFKit renderer must draw PDF /Annots (Ink & Square) instead of blank white")

        // Welcome thumbnail must also render annotations non-blank
        let annotSizes = try XCTUnwrap(PDFCanvasCache.extractPageSizes(from: annotPDFData))
        let annotCanvasDoc = PDFCanvasDocument(pdfData: annotPDFData, pageSizes: annotSizes)
        let annotThumb = try XCTUnwrap(
            StrokeRenderer.renderPDFThumbnail(
                pdfDocument: annotCanvasDoc,
                strokes: [],
                placedImages: [],
                penPresets: [.black],
                sharpiePresets: [.yellow],
                isDarkMode: false,
                size: CGSize(width: 240, height: 320)
            )
        )
        #if os(macOS)
        let thumbCG = try XCTUnwrap(annotThumb.cgImage(forProposedRect: nil, context: nil, hints: nil))
        #else
        let thumbCG = try XCTUnwrap(annotThumb.cgImage)
        #endif
        XCTAssertGreaterThan(countNonWhitePixels(in: thumbCG), 2000, "PDF thumbnail must render annotation-only PDFs non-blank")

        // (b) Rotated 0°/90°/180°/270° pages with negative MediaBox and offset CropBox
        for rotation in [0, 90, 180, 270] {
            let cfData = NSMutableData()
            let consumer = try XCTUnwrap(CGDataConsumer(data: cfData as CFMutableData))
            var mediaBox = CGRect(x: -100, y: -100, width: 400, height: 500)
            var cropBox = CGRect(x: -20, y: 10, width: 200, height: 300)
            let pdfCtx = try XCTUnwrap(CGContext(consumer: consumer, mediaBox: &mediaBox, nil))
            let mediaBoxData = Data(bytes: &mediaBox, count: MemoryLayout<CGRect>.size) as CFData
            let cropBoxData = Data(bytes: &cropBox, count: MemoryLayout<CGRect>.size) as CFData
            let pageInfo: [CFString: Any] = [
                kCGPDFContextMediaBox: mediaBoxData,
                kCGPDFContextCropBox: cropBoxData,
            ]
            pdfCtx.beginPDFPage(pageInfo as CFDictionary)
            pdfCtx.setFillColor(CGColor(red: 0.15, green: 0.45, blue: 0.85, alpha: 1.0))
            pdfCtx.fill(cropBox)
            pdfCtx.endPDFPage()
            pdfCtx.closePDF()

            let kitDoc = try XCTUnwrap(PDFKit.PDFDocument(data: cfData as Data))
            let kitPage = try XCTUnwrap(kitDoc.page(at: 0))
            kitPage.rotation = rotation
            let rotatedData = try XCTUnwrap(kitDoc.dataRepresentation())

            let sizes = try XCTUnwrap(PDFCanvasCache.extractPageSizes(from: rotatedData))
            XCTAssertEqual(sizes.count, 1)
            let expectedW: CGFloat = (rotation == 90 || rotation == 270) ? 300 : 200
            let expectedH: CGFloat = (rotation == 90 || rotation == 270) ? 200 : 300
            XCTAssertEqual(sizes[0].x, Double(expectedW), accuracy: 1.0, "Rotation \(rotation)° width mismatch")
            XCTAssertEqual(sizes[0].y, Double(expectedH), accuracy: 1.0, "Rotation \(rotation)° height mismatch")

            let renderedImg = try XCTUnwrap(
                PDFCanvasCache.renderPageCGImage(
                    pdfData: rotatedData,
                    pageIndex: 0,
                    pixelWidth: Int(expectedW),
                    pixelHeight: Int(expectedH),
                    smartInvert: false
                )
            )
            let totalPixels = Int(expectedW) * Int(expectedH)
            let coloredPixels = countNonWhitePixels(in: renderedImg)
            XCTAssertGreaterThan(
                coloredPixels,
                Int(Double(totalPixels) * 0.90),
                "Rotation \(rotation)° with negative MediaBox & offset CropBox must fill bitmap without clipping or shifting"
            )
        }

        // (c) Owner-password encrypted PDF with empty user password
        let encData = NSMutableData()
        let encConsumer = try XCTUnwrap(CGDataConsumer(data: encData as CFMutableData))
        var encBox = CGRect(x: 0, y: 0, width: 240, height: 320)
        let encAux: [CFString: Any] = [
            kCGPDFContextOwnerPassword: "owner-only-secret" as CFString,
            kCGPDFContextUserPassword: "" as CFString,
            kCGPDFContextAllowsPrinting: kCFBooleanTrue as Any,
            kCGPDFContextAllowsCopying: kCFBooleanFalse as Any,
        ]
        let encCtx = try XCTUnwrap(CGContext(consumer: encConsumer, mediaBox: &encBox, encAux as CFDictionary))
        encCtx.beginPDFPage(nil)
        encCtx.setFillColor(CGColor(red: 0.1, green: 0.65, blue: 0.3, alpha: 1.0))
        encCtx.fill(CGRect(x: 20, y: 20, width: 200, height: 280))
        encCtx.endPDFPage()
        encCtx.closePDF()

        let ownerEncryptedBytes = encData as Data
        XCTAssertFalse(
            PDFFormAndSecurityEngine.isPasswordProtected(ownerEncryptedBytes),
            "Owner-password-only PDF with empty user password must unlock silently without prompting"
        )
        let encSizes = try XCTUnwrap(PDFCanvasCache.extractPageSizes(from: ownerEncryptedBytes))
        XCTAssertEqual(encSizes.count, 1)
        let encImg = try XCTUnwrap(
            PDFCanvasCache.renderPageCGImage(
                pdfData: ownerEncryptedBytes,
                pageIndex: 0,
                pixelWidth: 240,
                pixelHeight: 320,
                smartInvert: false
            )
        )
        XCTAssertGreaterThan(
            countNonWhitePixels(in: encImg),
            40_000,
            "Owner-password-only encrypted PDF must render non-blank"
        )
    }

    @MainActor
    func testPDFDeduplicationReusesExistingBoardAndPreservesAnnotations() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let pdfA = makeTestMultiPagePDFData(pageSizes: [
            CGSize(width: 612, height: 792),
            CGSize(width: 612, height: 792),
        ])
        let pdfB = makeTestMultiPagePDFData(pageSizes: [
            CGSize(width: 500, height: 700),
        ])

        XCTAssertTrue(model.importPDFFile(data: pdfA, suggestedName: "Lecture 1"))
        let firstBoardId = try XCTUnwrap(model.currentBoardId)
        XCTAssertEqual(model.boards.count, 1)
        XCTAssertEqual(model.boards[0].sourcePDFHash, BoardStore.sha256Hex(pdfA))

        // Add an annotation + bookmark and save
        model.strokes.append(Stroke(
            points: [CGPoint(x: 40, y: 40), CGPoint(x: 160, y: 120)],
            codableColor: CodableColor(r: 0, g: 0, b: 0, a: 1),
            lineWidth: 2.5,
            isEraser: false,
            presetIndex: 0
        ))
        model.addPDFBookmark(pageIndex: 1, title: "Important Theorem")
        model.save()

        // Re-opening the same PDF bytes (even with a different filename or via external URL) must reuse the single board
        XCTAssertTrue(model.importPDFFile(data: pdfA, suggestedName: "Lecture 1 Copy"))
        XCTAssertEqual(model.boards.count, 1, "Re-importing identical PDF bytes must NOT create a duplicate board")
        XCTAssertEqual(model.currentBoardId, firstBoardId)
        XCTAssertEqual(model.strokes.count, 1, "Existing strokes on deduplicated PDF must be preserved")
        XCTAssertEqual(model.pdfDocument?.bookmarks.count, 1, "Existing bookmarks on deduplicated PDF must be preserved")

        let externalURL = tempDir.appendingPathComponent("DuplicateOpen.pdf")
        try pdfA.write(to: externalURL)
        model.openExternalFile(url: externalURL)
        XCTAssertEqual(model.boards.count, 1, "Opening same PDF via URL must NOT create a duplicate board")
        XCTAssertEqual(model.currentBoardId, firstBoardId)

        let recentMatches = model.recentFiles.filter { $0.deletingPathExtension().lastPathComponent == firstBoardId }
        XCTAssertEqual(recentMatches.count, 1, "Recents must contain the deduplicated PDF board only once")

        // Simulate legacy board index where `sourcePDFHash` was nil: must lazily backfill & still deduplicate
        var legacyBoards = model.boards
        legacyBoards[0].sourcePDFHash = nil
        try store.saveIndex(BoardIndex(boards: legacyBoards, folders: model.folders))

        let freshModel = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertNil(freshModel.boards.first?.sourcePDFHash)
        XCTAssertTrue(freshModel.importPDFFile(data: pdfA, suggestedName: "Lecture 1 Legacy Reopen"))
        XCTAssertEqual(freshModel.boards.count, 1, "Legacy PDF board with nil sourcePDFHash must still deduplicate")
        XCTAssertEqual(freshModel.currentBoardId, firstBoardId)
        XCTAssertEqual(freshModel.boards[0].sourcePDFHash, BoardStore.sha256Hex(pdfA))
        XCTAssertEqual(freshModel.strokes.count, 1)

        // Importing a genuinely distinct PDF creates a second board
        XCTAssertTrue(freshModel.importPDFFile(data: pdfB, suggestedName: "Lecture 2"))
        XCTAssertEqual(freshModel.boards.count, 2)
        XCTAssertNotEqual(freshModel.currentBoardId, firstBoardId)
    }

    @MainActor
    func testPDFMultiStepBackForwardJumpHistoryStackAndPill() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let sizes = (0..<25).map { _ in CodablePoint(CGPoint(x: 612, y: 792)) }
        model.pdfDocument = PDFCanvasDocument(pdfData: Data(), pageSizes: sizes)

        // Start at p.0 and perform 3 sequential jumps: 0 -> 5 -> 12 -> 20
        model.currentPDFPageIndex = 0
        model.currentViewportOffset = CGSize(width: 10, height: -20)
        model.currentViewportScale = 1.1
        model.goToPDFPage(5, recordHistory: true)

        model.currentViewportOffset = CGSize(width: 20, height: -500)
        model.currentViewportScale = 1.25
        model.goToPDFPage(12, recordHistory: true)

        model.currentViewportOffset = CGSize(width: 30, height: -1200)
        model.currentViewportScale = 1.5
        model.goToPDFPage(20, recordHistory: true)

        model.currentViewportOffset = CGSize(width: 40, height: -2000)
        model.currentViewportScale = 1.75

        XCTAssertEqual(model.currentPDFPageIndex, 20)
        XCTAssertEqual(model.pdfBackStack.map(\.pageIndex), [0, 5, 12])
        XCTAssertTrue(model.pdfForwardStack.isEmpty)
        XCTAssertTrue(model.showPDFJumpHistoryPill)

        // Back 3 times: 20 -> 12 -> 5 -> 0
        model.goBackPDFHistory()
        XCTAssertEqual(model.currentPDFPageIndex, 12)
        XCTAssertEqual(model.pendingPDFNavigation?.restoreViewport?.viewportOffset, CGSize(width: 30, height: -1200))
        XCTAssertEqual(model.pendingPDFNavigation?.restoreViewport?.viewportScale ?? 0, 1.5, accuracy: 0.0001)
        XCTAssertEqual(model.pdfBackStack.map(\.pageIndex), [0, 5])
        XCTAssertEqual(model.pdfForwardStack.map(\.pageIndex), [20])
        XCTAssertTrue(model.showPDFJumpHistoryPill)
        model.currentViewportOffset = CGSize(width: 30, height: -1200)
        model.currentViewportScale = 1.5

        model.goBackPDFHistory()
        XCTAssertEqual(model.currentPDFPageIndex, 5)
        XCTAssertEqual(model.pendingPDFNavigation?.restoreViewport?.viewportOffset, CGSize(width: 20, height: -500))
        XCTAssertEqual(model.pendingPDFNavigation?.restoreViewport?.viewportScale ?? 0, 1.25, accuracy: 0.0001)
        XCTAssertEqual(model.pdfBackStack.map(\.pageIndex), [0])
        XCTAssertEqual(model.pdfForwardStack.map(\.pageIndex), [20, 12])
        XCTAssertTrue(model.showPDFJumpHistoryPill)
        model.currentViewportOffset = CGSize(width: 20, height: -500)
        model.currentViewportScale = 1.25

        model.goBackPDFHistory()
        XCTAssertEqual(model.currentPDFPageIndex, 0)
        XCTAssertEqual(model.pendingPDFNavigation?.restoreViewport?.viewportOffset, CGSize(width: 10, height: -20))
        XCTAssertEqual(model.pendingPDFNavigation?.restoreViewport?.viewportScale ?? 0, 1.1, accuracy: 0.0001)
        XCTAssertTrue(model.pdfBackStack.isEmpty)
        XCTAssertEqual(model.pdfForwardStack.map(\.pageIndex), [20, 12, 5])
        XCTAssertTrue(model.showPDFJumpHistoryPill)
        model.currentViewportOffset = CGSize(width: 10, height: -20)
        model.currentViewportScale = 1.1

        // Forward 3 times: 0 -> 5 -> 12 -> 20
        model.goForwardPDFHistory()
        XCTAssertEqual(model.currentPDFPageIndex, 5)
        XCTAssertEqual(model.pendingPDFNavigation?.restoreViewport?.viewportOffset, CGSize(width: 20, height: -500))
        XCTAssertEqual(model.pdfBackStack.map(\.pageIndex), [0])
        XCTAssertEqual(model.pdfForwardStack.map(\.pageIndex), [20, 12])
        model.currentViewportOffset = CGSize(width: 20, height: -500)
        model.currentViewportScale = 1.25

        model.goForwardPDFHistory()
        XCTAssertEqual(model.currentPDFPageIndex, 12)
        XCTAssertEqual(model.pendingPDFNavigation?.restoreViewport?.viewportOffset, CGSize(width: 30, height: -1200))
        XCTAssertEqual(model.pdfBackStack.map(\.pageIndex), [0, 5])
        XCTAssertEqual(model.pdfForwardStack.map(\.pageIndex), [20])
        model.currentViewportOffset = CGSize(width: 30, height: -1200)
        model.currentViewportScale = 1.5

        model.goForwardPDFHistory()
        XCTAssertEqual(model.currentPDFPageIndex, 20)
        XCTAssertEqual(model.pendingPDFNavigation?.restoreViewport?.viewportOffset, CGSize(width: 40, height: -2000))
        XCTAssertEqual(model.pdfBackStack.map(\.pageIndex), [0, 5, 12])
        XCTAssertTrue(model.pdfForwardStack.isEmpty)
        XCTAssertTrue(model.showPDFJumpHistoryPill)

        // Dismissing pill hides UI without wiping the Back/Forward stacks
        model.dismissPDFReturnPill()
        XCTAssertFalse(model.showPDFJumpHistoryPill)
        XCTAssertNil(model.pdfReturnPill)
        XCTAssertEqual(model.pdfBackStack.map(\.pageIndex), [0, 5, 12])

        // Overlap-based active page selection picks the page with largest visible area
        let pdf = model.pdfDocument!
        let p2Rect = pdf.pageRect(at: 2)
        let visMostlyPage2 = CGRect(x: -400, y: p2Rect.minY - 80, width: 800, height: 600)
        XCTAssertEqual(pdf.activePageIndex(inVisibleRect: visMostlyPage2), 2)
    }

    @MainActor
    func testUniversalPDFSettingsPersistenceExportImportAndApplication() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.appSettings.defaultPDFScrollMode = .twoPage
        model.appSettings.defaultPDFZoomMode = .free
        model.appSettings.defaultPDFAppearance = .smartInvert
        model.appSettings.defaultPDFZoomLocked = true
        model.appSettings.defaultShowPDFSidebar = true
        model.appSettings.showPDFPageShadow = false
        model.saveDefaults()

        // Direct AppSettings Codable round-trip + backward-compatible empty JSON decode
        let encodedApp = try JSONEncoder().encode(model.appSettings)
        let decodedApp = try JSONDecoder().decode(AppSettings.self, from: encodedApp)
        XCTAssertEqual(decodedApp.defaultPDFScrollMode, .twoPage)
        XCTAssertEqual(decodedApp.defaultPDFZoomMode, .free)
        XCTAssertEqual(decodedApp.defaultPDFAppearance, .smartInvert)
        XCTAssertTrue(decodedApp.defaultPDFZoomLocked)
        XCTAssertTrue(decodedApp.defaultShowPDFSidebar)
        XCTAssertFalse(decodedApp.showPDFPageShadow)

        let emptyDecoded = try JSONDecoder().decode(AppSettings.self, from: Data("{}".utf8))
        XCTAssertEqual(emptyDecoded.defaultPDFScrollMode, .continuous)
        XCTAssertEqual(emptyDecoded.defaultPDFZoomMode, .fitWidth)
        XCTAssertEqual(emptyDecoded.defaultPDFAppearance, .original)
        XCTAssertFalse(emptyDecoded.defaultPDFZoomLocked)
        XCTAssertFalse(emptyDecoded.defaultShowPDFSidebar)
        XCTAssertTrue(emptyDecoded.showPDFPageShadow)

        // Portable settings export -> import round-trip into an isolated model
        let exportedJSON = try model.exportSettingsData()
        let otherSuite = "com.whiteboard.tests.\(UUID().uuidString)"
        let otherDefaults = UserDefaults(suiteName: otherSuite)!
        defer { otherDefaults.removePersistentDomain(forName: otherSuite) }
        let importedModel = DrawingModel(store: store, userDefaults: otherDefaults)
        try importedModel.importSettingsData(exportedJSON)
        XCTAssertEqual(importedModel.appSettings.defaultPDFScrollMode, .twoPage)
        XCTAssertEqual(importedModel.appSettings.defaultPDFZoomMode, .free)
        XCTAssertEqual(importedModel.appSettings.defaultPDFAppearance, .smartInvert)
        XCTAssertTrue(importedModel.appSettings.defaultPDFZoomLocked)
        XCTAssertTrue(importedModel.appSettings.defaultShowPDFSidebar)
        XCTAssertFalse(importedModel.appSettings.showPDFPageShadow)

        // Opening a new PDF applies all universal PDF defaults AND flags initial fit override for zoom lock
        let pdfBytes = makeTestMultiPagePDFData(pageSizes: [
            CGSize(width: 612, height: 792),
            CGSize(width: 612, height: 792),
        ])
        XCTAssertTrue(importedModel.importPDFFile(data: pdfBytes, suggestedName: "UniversalDefaultsDoc"))
        let boardId = try XCTUnwrap(importedModel.currentBoardId)
        XCTAssertEqual(importedModel.pdfDocument?.scrollMode, .twoPage)
        XCTAssertEqual(importedModel.pdfDocument?.appearance, .smartInvert)
        XCTAssertEqual(importedModel.pdfZoomMode, .free)
        XCTAssertTrue(importedModel.isPDFZoomLocked)
        XCTAssertTrue(importedModel.showPDFSidebar)
        XCTAssertTrue(importedModel.needsPDFFit)
        XCTAssertTrue(importedModel.needsInitialPDFFitOverrideLock)

        // Reloading the PDF in a new window instance backed by the same UserDefaults also applies defaults
        let secondWindowModel = DrawingModel(store: store, userDefaults: testDefaults)
        secondWindowModel.loadBoard(id: boardId)
        XCTAssertEqual(secondWindowModel.pdfZoomMode, .free)
        XCTAssertTrue(secondWindowModel.isPDFZoomLocked)
        XCTAssertTrue(secondWindowModel.showPDFSidebar)
        XCTAssertTrue(secondWindowModel.needsInitialPDFFitOverrideLock)

        // Cross-window sync: changing settings in model updates secondWindowModel without disturbing its canvas
        secondWindowModel.strokes.append(Stroke(
            points: [CGPoint(x: 10, y: 10), CGPoint(x: 50, y: 50)],
            codableColor: CodableColor(r: 0, g: 0, b: 0, a: 1),
            lineWidth: 2,
            isEraser: false,
            presetIndex: 0
        ))
        model.appSettings.defaultPDFZoomMode = .fitHeight
        model.saveDefaults()
        XCTAssertEqual(secondWindowModel.appSettings.defaultPDFZoomMode, .fitHeight)
        XCTAssertEqual(secondWindowModel.strokes.count, 1, "Cross-window settings sync must not disturb open canvas")

        // Reset to factory restores all universal PDF defaults
        model.resetToFactory()
        XCTAssertEqual(model.appSettings.defaultPDFScrollMode, .continuous)
        XCTAssertEqual(model.appSettings.defaultPDFZoomMode, .fitWidth)
        XCTAssertEqual(model.appSettings.defaultPDFAppearance, .original)
        XCTAssertFalse(model.appSettings.defaultPDFZoomLocked)
        XCTAssertFalse(model.appSettings.defaultShowPDFSidebar)
        XCTAssertTrue(model.appSettings.showPDFPageShadow)
    }

    func testDiagnosticLoggerDisabledByDefaultAndGitHubIssueURL() throws {
        // Default AppSettings keeps diagnostic logs disabled
        let defaults = AppSettings()
        XCTAssertFalse(defaults.enableDiagnosticLogs)

        // Isolated logger writes nothing while disabled and records only when enabled
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("tb-diag-test-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let logURL = tempDir.appendingPathComponent(DiagnosticLogger.logFileName)
        let logger = DiagnosticLogger(logFileURL: logURL)
        XCTAssertFalse(logger.isEnabled)
        logger.log(.error, scope: "test", "ignored while disabled")
        XCTAssertFalse(logger.logExists, "Log file must not be created while disabled")

        logger.setEnabled(true, reason: "Unit test")
        XCTAssertTrue(logger.isEnabled)
        XCTAssertTrue(logger.logExists)
        logger.log(.error, scope: "pdf:open", "Simulated failure", details: "Line 1\nLine 2")

        let content = try XCTUnwrap(String(data: try XCTUnwrap(logger.readLogData()), encoding: .utf8))
        XCTAssertTrue(content.contains("Whiteboard Diagnostic Log"))
        XCTAssertTrue(content.contains("[ERROR] [pdf:open] Simulated failure"))
        XCTAssertTrue(content.contains("Line 2"))

        // Disabling stops further writes
        logger.setEnabled(false)
        let sizeBefore = logger.logFileSizeBytes
        logger.log(.error, scope: "test", "should not append after disable")
        XCTAssertEqual(logger.logFileSizeBytes, sizeBefore)

        // Clearing removes the log file when disabled
        logger.clearLog()
        XCTAssertFalse(logger.logExists)

        // Report Issue URL points to GitHub issues/new with prefilled body
        let issueURL = AboutView.reportIssueURL()
        XCTAssertTrue(issueURL.absoluteString.hasPrefix("https://github.com/pyjamacafe/Tissue-Box/issues/new?"))
        let comps = try XCTUnwrap(URLComponents(url: issueURL, resolvingAgainstBaseURL: false))
        let body = try XCTUnwrap(comps.queryItems?.first(where: { $0.name == "body" })?.value)
        XCTAssertTrue(body.contains("tissue-box-diagnostics.log"))
    }

    func testFinderListViewColumnSorting() {
        let b1 = BoardMeta(id: "t10", name: "Tissue 10", created: Date(timeIntervalSince1970: 100), modified: Date(timeIntervalSince1970: 500), isPinned: false)
        let b2 = BoardMeta(id: "t2", name: "Tissue 2", created: Date(timeIntervalSince1970: 300), modified: Date(timeIntervalSince1970: 200), isPinned: false)
        let b3 = BoardMeta(id: "pdf1", name: "Architecture Spec", created: Date(timeIntervalSince1970: 200), modified: Date(timeIntervalSince1970: 400), isPinned: false, pdfPageCount: 8)
        let b4 = BoardMeta(id: "pin", name: "Zeta Pinned", created: Date(timeIntervalSince1970: 50), modified: Date(timeIntervalSince1970: 50), isPinned: true)
        let all = [b1, b2, b3, b4]
        let folders: [String: String] = ["t10": "Work", "pdf1": "Design"]

        XCTAssertEqual(WelcomeView.boardKindLabel(b1), "Board")
        XCTAssertEqual(WelcomeView.boardKindLabel(b3), "PDF · 8p")

        // Sorting by name sorts by folder name first (Design -> Work -> unfiled), then filename within folder
        XCTAssertEqual(
            WelcomeView.sortBoards(all, folderName: { folders[$0] }, by: .name, ascending: true).map(\.id),
            ["pin", "pdf1", "t10", "t2"]
        )
        XCTAssertEqual(
            WelcomeView.sortBoards(all, folderName: { folders[$0] }, by: .name, ascending: false).map(\.id),
            ["pin", "t10", "pdf1", "t2"]
        )
        XCTAssertEqual(
            WelcomeView.sortBoards(all, folderName: { folders[$0] }, by: .modified, ascending: false).map(\.id),
            ["pin", "t10", "pdf1", "t2"]
        )
        XCTAssertEqual(
            WelcomeView.sortBoards(all, folderName: { folders[$0] }, by: .created, ascending: false).map(\.id),
            ["pin", "t2", "pdf1", "t10"]
        )
        XCTAssertEqual(
            WelcomeView.sortBoards(all, folderName: { folders[$0] }, by: .kind, ascending: false).map(\.id),
            ["pin", "pdf1", "t2", "t10"]
        )
        XCTAssertEqual(
            WelcomeView.sortBoards(all, folderName: { folders[$0] }, by: .folder, ascending: true).map(\.id),
            ["pin", "pdf1", "t10", "t2"]
        )
    }

    func testFinderListColumnWidthClampingAndDefaults() {
        typealias Spec = WelcomeView.FinderColumnSpec
        XCTAssertEqual(Spec.defaultWidth(for: .name), 220)
        XCTAssertEqual(Spec.defaultWidth(for: .modified), 140)
        XCTAssertEqual(Spec.defaultWidth(for: .created), 140)
        XCTAssertEqual(Spec.defaultWidth(for: .kind), 80)
        XCTAssertEqual(Spec.defaultWidth(for: .folder), 108)

        // Min/max clamping & non-finite fallback
        XCTAssertEqual(Spec.clamped(20, for: .name), 110)
        XCTAssertEqual(Spec.clamped(2500, for: .name), 900)
        XCTAssertEqual(Spec.clamped(Double.nan, for: .modified), 140)
        XCTAssertEqual(Spec.clamped(195.4, for: .folder), 195)
        XCTAssertEqual(Spec.clamped(10, for: .kind), 56)
        XCTAssertEqual(Spec.clamped(500, for: .kind), 240)
    }

    @MainActor
    func testPDFAnnotatedPageTrackingHistoryStackJumpAndSidebarAutoCollapse() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let pdfBytes = makeTestMultiPagePDFData(pageSizes: [
            CGSize(width: 600, height: 800),
            CGSize(width: 600, height: 800),
            CGSize(width: 600, height: 800),
            CGSize(width: 600, height: 800),
            CGSize(width: 600, height: 800),
        ])
        XCTAssertTrue(model.importPDFFile(data: pdfBytes, suggestedName: "AnnotatedNavDoc"))
        let pdfDoc = try XCTUnwrap(model.pdfDocument)

        // Add freehand stroke on page 1, text markup + redaction on page 2, sticky note on page 4
        let p1Rect = pdfDoc.pageRect(at: 1)
        model.strokes.append(Stroke(
            points: [
                CGPoint(x: p1Rect.minX + 40, y: p1Rect.minY + 40),
                CGPoint(x: p1Rect.minX + 120, y: p1Rect.minY + 90),
            ],
            color: .black,
            lineWidth: 2,
            isEraser: false
        ))
        model.pdfDocument?.textMarkups.append(PDFTextMarkup(
            pageIndex: 2,
            kind: .highlight,
            rects: [PDFNormalizedRect(x: 0.1, y: 0.1, width: 0.3, height: 0.05)],
            color: CodableColor(.yellow),
            quotedText: "Key point"
        ))
        model.pdfDocument?.redactions.append(PDFRedaction(
            pageIndex: 2,
            rect: PDFNormalizedRect(x: 0.4, y: 0.4, width: 0.2, height: 0.05)
        ))
        model.pdfDocument?.stickyNotes.append(PDFStickyNote(
            pageIndex: 4,
            x: 0.25,
            y: 0.25,
            text: "Follow up"
        ))

        let annotated = model.pdfAnnotatedPages()
        XCTAssertEqual(annotated.map(\.pageIndex), [1, 2, 4])
        XCTAssertEqual(annotated[0].drawingCount, 1)
        XCTAssertEqual(annotated[0].totalCount, 1)
        XCTAssertEqual(annotated[1].markupCount, 1)
        XCTAssertEqual(annotated[1].redactionCount, 1)
        XCTAssertEqual(annotated[1].totalCount, 2)
        XCTAssertEqual(annotated[2].noteCount, 1)
        XCTAssertEqual(annotated[2].totalCount, 1)

        // Multi-step history stack jump preserves exact intermediate pages for round-tripping
        model.goToPDFPage(2, recordHistory: true)
        model.goToPDFPage(4, recordHistory: true)
        model.goToPDFPage(1, recordHistory: true)
        XCTAssertEqual(model.pdfBackStack.map(\.pageIndex), [0, 2, 4])

        model.jumpBackPDFHistory(toStackIndex: 0)
        XCTAssertEqual(model.currentPDFPageIndex, 0)
        XCTAssertEqual(model.pdfBackStack.map(\.pageIndex), [])
        XCTAssertEqual(model.pdfForwardStack.map(\.pageIndex), [1, 4, 2])

        model.jumpForwardPDFHistory(toStackIndex: 0)
        XCTAssertEqual(model.currentPDFPageIndex, 1)
        XCTAssertEqual(model.pdfBackStack.map(\.pageIndex), [0, 2, 4])
        XCTAssertEqual(model.pdfForwardStack.map(\.pageIndex), [])

        // Horizontal window shrink zero-right-margin sidebar auto-collapse check
        let updatedDoc = try XCTUnwrap(model.pdfDocument)
        XCTAssertFalse(
            updatedDoc.shouldAutoCollapseSidebarOnHorizontalShrink(
                pageIndex: 0,
                zoomMode: .free,
                isZoomLocked: false,
                currentOffset: .zero,
                currentScale: 1.0,
                previousOuterWidth: 1100,
                newOuterWidth: 1009,
                newCanvasPaneSize: CGSize(width: 760, height: 900)
            )
        )
        XCTAssertTrue(
            updatedDoc.shouldAutoCollapseSidebarOnHorizontalShrink(
                pageIndex: 0,
                zoomMode: .free,
                isZoomLocked: false,
                currentOffset: .zero,
                currentScale: 1.0,
                previousOuterWidth: 900,
                newOuterWidth: 849,
                newCanvasPaneSize: CGSize(width: 600, height: 900)
            )
        )
        XCTAssertFalse(
            updatedDoc.shouldAutoCollapseSidebarOnHorizontalShrink(
                pageIndex: 0,
                zoomMode: .free,
                isZoomLocked: false,
                currentOffset: .zero,
                currentScale: 1.5,
                previousOuterWidth: 900,
                newOuterWidth: 900,
                newCanvasPaneSize: CGSize(width: 651, height: 900)
            ),
            "Opening sidebar without outer window shrink must never auto-collapse"
        )
    }

    @MainActor
    func testHorizontalContinuousPDFScrollModeAndFolderGroupedListSorting() throws {
        // 1. Horizontal Continuous PDF scroll layout, active page tracking, annotation translation, and binary .wb codec
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let pdfBytes = makeTestMultiPagePDFData(pageSizes: [
            CGSize(width: 600, height: 800),
            CGSize(width: 500, height: 700),
            CGSize(width: 600, height: 800),
        ])
        XCTAssertTrue(model.importPDFFile(data: pdfBytes, suggestedName: "HorizScrollDoc"))
        let vertDoc = try XCTUnwrap(model.pdfDocument)
        let p1Vert = vertDoc.pageRect(at: 1)
        model.strokes.append(Stroke(
            points: [
                CGPoint(x: p1Vert.minX + 50, y: p1Vert.minY + 60),
                CGPoint(x: p1Vert.minX + 150, y: p1Vert.minY + 120),
            ],
            color: .black,
            lineWidth: 2,
            isEraser: false
        ))

        model.setPDFScrollMode(.continuousHorizontal)
        let horizDoc = try XCTUnwrap(model.pdfDocument)
        XCTAssertEqual(horizDoc.scrollMode, .continuousHorizontal)
        XCTAssertEqual(horizDoc.pageRect(at: 0), CGRect(x: 0, y: -400, width: 600, height: 800))
        XCTAssertEqual(horizDoc.pageRect(at: 1), CGRect(x: 624, y: -350, width: 500, height: 700))
        XCTAssertEqual(horizDoc.pageRect(at: 2), CGRect(x: 1148, y: -400, width: 600, height: 800))
        XCTAssertEqual(horizDoc.totalBounds, CGRect(x: 0, y: -400, width: 1748, height: 800))

        // Horizontal active page detection
        XCTAssertEqual(horizDoc.activePageIndex(inVisibleRect: CGRect(x: 0, y: -400, width: 600, height: 800)), 0)
        XCTAssertEqual(horizDoc.activePageIndex(inVisibleRect: CGRect(x: 610, y: -400, width: 520, height: 800)), 1)
        XCTAssertEqual(horizDoc.activePageIndex(inVisibleRect: CGRect(x: 1140, y: -400, width: 600, height: 800)), 2)

        // Zero vertical wobble in Horizontal Continuous + Vertical Fit (fitHeight)
        let vpSize = CGSize(width: 900, height: 800)
        let fitH = horizDoc.viewport(for: .fitHeight, pageIndex: 0, viewportSize: vpSize)
        let wobbleUp = horizDoc.clampedViewport(
            offset: CGSize(width: fitH.offset.width - 200, height: fitH.offset.height + 240),
            scale: fitH.scale,
            viewportSize: vpSize,
            currentPageIndex: 0
        )
        let wobbleDown = horizDoc.clampedViewport(
            offset: CGSize(width: fitH.offset.width - 200, height: fitH.offset.height - 240),
            scale: fitH.scale,
            viewportSize: vpSize,
            currentPageIndex: 0
        )
        XCTAssertEqual(wobbleUp.offset.height, fitH.offset.height, accuracy: 0.001)
        XCTAssertEqual(wobbleDown.offset.height, fitH.offset.height, accuracy: 0.001)
        XCTAssertEqual(wobbleUp.offset.width, fitH.offset.width - 200, accuracy: 0.5)

        // Annotation stayed anchored to page 1 after layout switch
        let p1Horiz = horizDoc.pageRect(at: 1)
        XCTAssertEqual(model.strokes[0].points[0].x, p1Horiz.minX + 50, accuracy: 0.01)
        XCTAssertEqual(model.strokes[0].points[0].y, p1Horiz.minY + 60, accuracy: 0.01)

        // Binary .wb round-trip preserves .continuousHorizontal
        let saveData = SaveData(strokes: [], placedImages: [], fills: [], scenes: [], pdfDocument: horizDoc)
        let bin = try WBBinaryCodec.encode(saveData)
        let decoded = try WBBinaryCodec.decode(bin)
        XCTAssertEqual(decoded.pdfDocument?.scrollMode, .continuousHorizontal)

        // 2. Collapsible folder grouping + folder-name-then-filename sorting
        let w2 = BoardMeta(id: "w2", name: "Notes 10", created: Date(timeIntervalSince1970: 100), modified: Date(timeIntervalSince1970: 500), isPinned: false)
        let w1 = BoardMeta(id: "w1", name: "Notes 2", created: Date(timeIntervalSince1970: 200), modified: Date(timeIntervalSince1970: 300), isPinned: false)
        let d2 = BoardMeta(id: "d2", name: "Wireframe", created: Date(timeIntervalSince1970: 300), modified: Date(timeIntervalSince1970: 400), isPinned: false)
        let d1 = BoardMeta(id: "d1", name: "Architecture", created: Date(timeIntervalSince1970: 400), modified: Date(timeIntervalSince1970: 200), isPinned: false)
        let u1 = BoardMeta(id: "u1", name: "Scratchpad", created: Date(timeIntervalSince1970: 50), modified: Date(timeIntervalSince1970: 600), isPinned: false)
        let folders = [
            BoardFolder(id: "f-work", name: "Work", boardIds: ["w2", "w1"]),
            BoardFolder(id: "f-design", name: "Design", boardIds: ["d2", "d1"]),
        ]

        let ascGroups = WelcomeView.groupBoardsByFolder([w2, w1, d2, d1, u1], folders: folders, by: .name, ascending: true)
        XCTAssertEqual(ascGroups.map(\.name), ["Design", "Work", "Unfiled"])
        XCTAssertEqual(ascGroups[0].boards.map(\.name), ["Architecture", "Wireframe"])
        XCTAssertEqual(ascGroups[1].boards.map(\.name), ["Notes 2", "Notes 10"])
        XCTAssertEqual(ascGroups[2].boards.map(\.name), ["Scratchpad"])

        let descGroups = WelcomeView.groupBoardsByFolder([w2, w1, d2, d1, u1], folders: folders, by: .name, ascending: false)
        XCTAssertEqual(descGroups.map(\.name), ["Work", "Design", "Unfiled"])
        XCTAssertEqual(descGroups[0].boards.map(\.name), ["Notes 10", "Notes 2"])
        XCTAssertEqual(descGroups[1].boards.map(\.name), ["Wireframe", "Architecture"])
    }

    func testFinderListSelectionMultiSelectKeyboardAndPrune() {
        let ids = ["a", "b", "c", "d", "e"]
        var sel = WelcomeView.FinderListSelection()

        // Single click selects one row
        sel.click(id: "b", orderedIds: ids, toggleModifier: false, rangeModifier: false)
        XCTAssertEqual(sel.orderedSelectedIds(in: ids), ["b"])
        XCTAssertEqual(sel.anchorId, "b")
        XCTAssertEqual(sel.cursorId, "b")

        // Cmd+Click adds a non-contiguous row
        sel.click(id: "d", orderedIds: ids, toggleModifier: true, rangeModifier: false)
        XCTAssertEqual(sel.orderedSelectedIds(in: ids), ["b", "d"])

        // Cmd+Click on an already-selected row toggles it off
        sel.click(id: "b", orderedIds: ids, toggleModifier: true, rangeModifier: false)
        XCTAssertEqual(sel.orderedSelectedIds(in: ids), ["d"])

        // Shift+Click selects a contiguous range from anchor to target
        sel.click(id: "b", orderedIds: ids, toggleModifier: false, rangeModifier: false)
        sel.click(id: "e", orderedIds: ids, toggleModifier: false, rangeModifier: true)
        XCTAssertEqual(sel.orderedSelectedIds(in: ids), ["b", "c", "d", "e"])
        XCTAssertEqual(sel.anchorId, "b")
        XCTAssertEqual(sel.cursorId, "e")

        // Shift+Up contracts the range back toward anchor
        sel.move(direction: -1, extend: true, orderedIds: ids)
        XCTAssertEqual(sel.orderedSelectedIds(in: ids), ["b", "c", "d"])
        XCTAssertEqual(sel.cursorId, "d")

        // Plain Down collapses selection to single row at next index
        sel.move(direction: 1, extend: false, orderedIds: ids)
        XCTAssertEqual(sel.orderedSelectedIds(in: ids), ["e"])
        XCTAssertEqual(sel.anchorId, "e")

        // Plain Up moves to previous row
        sel.move(direction: -1, extend: false, orderedIds: ids)
        XCTAssertEqual(sel.orderedSelectedIds(in: ids), ["d"])

        // Shift+Up extends upward from anchor
        sel.move(direction: -1, extend: true, orderedIds: ids)
        sel.move(direction: -1, extend: true, orderedIds: ids)
        XCTAssertEqual(sel.orderedSelectedIds(in: ids), ["b", "c", "d"])

        // Select All and prune when an item is removed/filtered out
        sel.selectAll(orderedIds: ids)
        XCTAssertEqual(sel.orderedSelectedIds(in: ids), ids)
        sel.prune(validIds: Set(["a", "c", "e"]))
        XCTAssertEqual(sel.orderedSelectedIds(in: ids), ["a", "c", "e"])

        // Clear empties selection
        sel.clear()
        XCTAssertTrue(sel.selectedIds.isEmpty)
        XCTAssertNil(sel.anchorId)
        XCTAssertNil(sel.cursorId)
    }

    // MARK: - Issue #1 Feedback Tests (Recolor, Cut, No-Overlap Highlighter, Z-Order)

    func testIssue1RecolorCutHighlighterAndZOrder() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)

        // 1. Highlighter strokes record isHighlighter, opacity, and zOrder
        model.selectTool(.pen)
        model.beginStroke(at: CGPoint(x: 10, y: 10), isEraser: false)
        model.addPoint(CGPoint(x: 100, y: 10))
        model.endStroke()

        model.selectTool(.highlighter)
        model.highlighterSettings.opacity = 0.52
        model.beginStroke(at: CGPoint(x: 10, y: 40), isEraser: false)
        model.addPoint(CGPoint(x: 100, y: 40))
        model.endStroke()

        XCTAssertEqual(model.strokes.count, 2)
        let penId = model.strokes[0].id
        let hlId = model.strokes[1].id
        XCTAssertFalse(model.strokes[0].isHighlighter)
        XCTAssertTrue(model.strokes[1].isHighlighter)
        XCTAssertEqual(model.strokes[1].highlighterOpacity, 0.52, accuracy: 0.01)

        // 2. Recolor works for Pointer selection + custom color (presetIndex = -1) without preset override
        model.selectTool(.pointer)
        XCTAssertTrue(model.selectElement(at: CGPoint(x: 50, y: 10)))
        XCTAssertEqual(model.selectedStrokeIds, [penId])
        let customColor = Color(.sRGB, red: 0.52, green: 0.14, blue: 0.88, opacity: 1)
        model.recolorSelected(to: customColor, presetIndex: -1)

        let updatedPen = try XCTUnwrap(model.strokes.first(where: { $0.id == penId }))
        XCTAssertEqual(updatedPen.presetIndex, -1)
        let resolvedPen = CodableColor(StrokeRenderer.resolveDisplayColor(
            for: updatedPen,
            penPresets: model.penPresets,
            sharpiePresets: model.sharpiePresets,
            highlighterPresets: model.highlighterPresets
        ))
        XCTAssertEqual(resolvedPen.r, 0.52, accuracy: 0.02)
        XCTAssertEqual(resolvedPen.g, 0.14, accuracy: 0.02)
        XCTAssertEqual(resolvedPen.b, 0.88, accuracy: 0.02)

        // Recoloring a highlighter preserves its translucency
        XCTAssertTrue(model.selectElement(at: CGPoint(x: 50, y: 40)))
        XCTAssertEqual(model.selectedStrokeIds, [hlId])
        model.recolorSelected(to: Color(.sRGB, red: 0.2, green: 0.9, blue: 0.4, opacity: 1), presetIndex: -1)
        let updatedHL = try XCTUnwrap(model.strokes.first(where: { $0.id == hlId }))
        XCTAssertEqual(updatedHL.presetIndex, -1)
        XCTAssertEqual(updatedHL.highlighterOpacity, 0.52, accuracy: 0.01)

        // 3. Cut copies and deletes in one undoable step, and paste restores it
        model.cutSelected()
        XCTAssertEqual(model.strokes.count, 1)
        XCTAssertFalse(model.hasSelectedItems)
        model.undo()
        XCTAssertEqual(model.strokes.count, 2)
        model.redo()
        XCTAssertEqual(model.strokes.count, 1)
        model.paste()
        XCTAssertEqual(model.strokes.count, 2)
        XCTAssertTrue(model.strokes.last?.isHighlighter == true)

        // 4. Unified Z-Order Bring to Front / Send to Back / Forward / Backward + Hit-Testing
        model.clear()
        model.selectTool(.shape)
        model.shapeSettings.kind = .rectangle
        model.shapeSettings.isFilled = true
        model.beginShape(at: CGPoint(x: 10, y: 10))
        model.updateShape(to: CGPoint(x: 100, y: 100))
        model.endShape()

        model.selectTool(.pen)
        model.beginStroke(at: CGPoint(x: 10, y: 50), isEraser: false)
        model.addPoint(CGPoint(x: 100, y: 50))
        model.endStroke()

        let shapeId = try XCTUnwrap(model.shapes.first?.id)
        let strokeId = try XCTUnwrap(model.strokes.first?.id)

        model.selectTool(.pointer)
        XCTAssertTrue(model.selectElement(at: CGPoint(x: 50, y: 50)))
        XCTAssertEqual(model.selectedStrokeIds, [strokeId])

        model.sendSelectedToBack()
        model.clearLassoSelection()
        XCTAssertTrue(model.selectElement(at: CGPoint(x: 50, y: 50)))
        XCTAssertEqual(model.selectedShapeIds, [shapeId])

        model.sendSelectedBackward()
        let shapeRankAfterBack = model.effectiveZOrderRank(
            explicit: model.shapes[0].zOrder,
            legacyBucket: 2,
            arrayIndex: 0
        )
        let strokeRankAfterBack = model.effectiveZOrderRank(
            explicit: model.strokes[0].zOrder,
            legacyBucket: 3,
            arrayIndex: 0
        )
        XCTAssertTrue(shapeRankAfterBack < strokeRankAfterBack)

        model.bringSelectedForward()
        let shapeRankAfterFwd = model.effectiveZOrderRank(
            explicit: model.shapes[0].zOrder,
            legacyBucket: 2,
            arrayIndex: 0
        )
        let strokeRankAfterFwd = model.effectiveZOrderRank(
            explicit: model.strokes[0].zOrder,
            legacyBucket: 3,
            arrayIndex: 0
        )
        XCTAssertTrue(shapeRankAfterFwd > strokeRankAfterFwd)

        // 5. Binary v2 .wb codec round-trip for isHighlighter + zOrder
        model.selectTool(.highlighter)
        model.beginStroke(at: CGPoint(x: 5, y: 5), isEraser: false)
        model.addPoint(CGPoint(x: 45, y: 5))
        model.endStroke()
        let saveData = SaveData(
            strokes: model.strokes,
            placedImages: model.placedImages,
            fills: model.fills,
            scenes: model.scenes,
            shapes: model.shapes,
            textLabels: model.textLabels
        )
        let encodedBin = try WBBinaryCodec.encode(saveData)
        XCTAssertTrue(WBBinaryCodec.isBinaryWB(encodedBin))
        let decodedBin = try WBBinaryCodec.decode(encodedBin)
        XCTAssertEqual(decodedBin.strokes.count, saveData.strokes.count)
        let decodedLastStroke = try XCTUnwrap(decodedBin.strokes.last)
        let origLastStroke = try XCTUnwrap(saveData.strokes.last)
        XCTAssertTrue(decodedLastStroke.isHighlighter)
        XCTAssertEqual(decodedLastStroke.zOrder, origLastStroke.zOrder)
        let decodedFirstShape = try XCTUnwrap(decodedBin.shapes.first)
        let origFirstShape = try XCTUnwrap(saveData.shapes.first)
        XCTAssertEqual(decodedFirstShape.zOrder, origFirstShape.zOrder)
    }

    func testNoOverlapHighlighterPixelsMatchSingleStroke() throws {
        // Render 1 yellow highlighter stroke vs 2 crossing yellow highlighter strokes of identical opacity
        // on a white background, and verify the intersection pixel matches the single-stroke pixel exactly!
        let yellow = CodableColor(r: 1.0, g: 0.92, b: 0.12, a: 0.38)
        let strokeA = Stroke(
            points: [CGPoint(x: 10, y: 40), CGPoint(x: 70, y: 40)],
            codableColor: yellow,
            lineWidth: 18,
            isEraser: false,
            presetIndex: -1,
            isCatmullRom: false,
            isSharpie: false,
            isHighlighter: true,
            zOrder: 1
        )
        let strokeB = Stroke(
            points: [CGPoint(x: 40, y: 10), CGPoint(x: 40, y: 70)],
            codableColor: yellow,
            lineWidth: 18,
            isEraser: false,
            presetIndex: -1,
            isCatmullRom: false,
            isSharpie: false,
            isHighlighter: true,
            zOrder: 2
        )

        func sampleCenterRGB(strokes: [Stroke]) throws -> (UInt8, UInt8, UInt8) {
            let w = 80, h = 80
            var pixels = [UInt8](repeating: 255, count: w * h * 4)
            let cs = CGColorSpaceCreateDeviceRGB()
            let ctx = try XCTUnwrap(CGContext(
                data: &pixels,
                width: w,
                height: h,
                bitsPerComponent: 8,
                bytesPerRow: w * 4,
                space: cs,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ))
            ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
            ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
            StrokeRenderer.drawCanvasItemsInZOrder(
                in: ctx,
                strokes: strokes,
                placedImages: [],
                penPresets: PenSettings().lightPresets,
                sharpiePresets: SharpieSettings().lightPresets,
                highlighterPresets: HighlighterSettings().lightPresets,
                isDarkMode: false,
                canvasBackgroundColor: CGColor(red: 1, green: 1, blue: 1, alpha: 1)
            )
            let idx = (40 * w + 40) * 4
            return (pixels[idx], pixels[idx + 1], pixels[idx + 2])
        }

        let singleRGB = try sampleCenterRGB(strokes: [strokeA])
        let overlapRGB = try sampleCenterRGB(strokes: [strokeA, strokeB])

        // Must actually be tinted yellow (blue channel clearly reduced from 255)
        XCTAssertLessThan(singleRGB.2, 200)
        // Intersection of two overlapping highlighter strokes must NOT darken!
        XCTAssertEqual(Int(overlapRGB.0), Int(singleRGB.0), accuracy: 2)
        XCTAssertEqual(Int(overlapRGB.1), Int(singleRGB.1), accuracy: 2)
        XCTAssertEqual(Int(overlapRGB.2), Int(singleRGB.2), accuracy: 2)
    }

    func testCopyCutPastePreservesObjectTypeOverridesStaleImageAndEnablesRadialPaste() throws {
        let pb = NSPasteboard.general
        let savedString = pb.string(forType: .string)
        defer {
            pb.clearContents()
            if let savedString {
                pb.setString(savedString, forType: .string)
            }
        }

        // Seed the system pasteboard with a stale solid-rectangle PNG image
        pb.clearContents()
        pb.setData(makeTestPNGData(width: 300, height: 200, opaque: true), forType: .png)

        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertFalse(model.hasClipboardContent)

        let ellipse = CanvasShape(
            kind: .ellipse,
            start: CGPoint(x: 40, y: 50),
            end: CGPoint(x: 160, y: 150),
            color: .black,
            presetIndex: 0,
            lineWidth: 2.5,
            isFilled: false
        )
        model.shapes = [ellipse]
        model.selectTool(.pointer)
        model.lastCanvasTapLocation = CGPoint(x: 40, y: 100)
        XCTAssertTrue(model.selectElement(at: CGPoint(x: 40, y: 100)))
        XCTAssertTrue(model.selectionBoundary.isEmpty)

        // Copy overwrites the stale OS image and enables radial Paste
        model.copySelected()
        XCTAssertTrue(model.hasClipboardContent)
        XCTAssertTrue(model.canPasteFromRadialMenu)

        // Paste produces an unfilled ellipse offset by (+24, +24), NEVER the stale PNG image
        model.paste()
        XCTAssertTrue(model.placedImages.isEmpty)
        XCTAssertEqual(model.shapes.count, 2)
        XCTAssertEqual(model.currentTool, .pointer)
        let pasted = try XCTUnwrap(model.shapes.first(where: { $0.id != ellipse.id }))
        XCTAssertEqual(pasted.kind, .ellipse)
        XCTAssertFalse(pasted.isFilled)
        XCTAssertEqual(pasted.cgStart.x, 64, accuracy: 0.5)
        XCTAssertEqual(pasted.cgStart.y, 74, accuracy: 0.5)

        // Cut removes the pasted ellipse while keeping radial Paste active
        model.cutSelected()
        XCTAssertEqual(model.shapes.count, 1)
        XCTAssertFalse(model.hasSelectedItems)
        XCTAssertTrue(model.hasClipboardContent)
        XCTAssertTrue(model.canPasteFromRadialMenu)

        // Right-clicking at (420, 260) sets lastCanvasTapLocation and Paste lands right there
        model.lastCanvasTapLocation = CGPoint(x: 420, y: 260)
        model.paste()
        XCTAssertEqual(model.shapes.count, 2)
        let repasted = try XCTUnwrap(model.shapes.first(where: { $0.id != ellipse.id }))
        XCTAssertEqual(repasted.kind, .ellipse)
        XCTAssertFalse(repasted.isFilled)
        XCTAssertEqual(repasted.rotatedBoundingBox().minX, 420, accuracy: 0.5)
        XCTAssertEqual(repasted.rotatedBoundingBox().minY, 260, accuracy: 0.5)
    }

    // MARK: - P0 Performance & Correctness Regression Tests

    func testPDFPageLayoutIndexParityAcrossAllFourScrollModes() throws {
        // Mixed portrait, landscape, square, and odd-count pages (7 pages) with non-trivial pageGap (24 -> spreadGap 16)
        let pageSizes: [CodablePoint] = [
            CodablePoint(CGPoint(x: 612, y: 792)),
            CodablePoint(CGPoint(x: 792, y: 612)),
            CodablePoint(CGPoint(x: 500, y: 700)),
            CodablePoint(CGPoint(x: 840, y: 595)),
            CodablePoint(CGPoint(x: 612, y: 792)),
            CodablePoint(CGPoint(x: 420, y: 880)),
            CodablePoint(CGPoint(x: 650, y: 650)),
        ]
        let pageGap: Double = 24.0
        let spreadGap: Double = min(pageGap, 16.0)

        func oraclePageRect(at index: Int, mode: PDFScrollMode) -> CGRect {
            switch mode {
            case .continuousHorizontal:
                var minX: Double = 0
                for k in 0..<index { minX += pageSizes[k].x + pageGap }
                let w = pageSizes[index].x
                let h = pageSizes[index].y
                return CGRect(x: minX, y: -h / 2.0, width: w, height: h)
            case .twoPage:
                let row = index / 2
                var rowY: Double = 0
                for r in 0..<row {
                    let l = r * 2
                    let rt = l + 1
                    rowY += max(pageSizes[l].y, rt < pageSizes.count ? pageSizes[rt].y : 0) + pageGap
                }
                let leftIdx = row * 2
                let rightIdx = leftIdx + 1
                let leftSz = pageSizes[leftIdx]
                let hasRight = rightIdx < pageSizes.count
                let rightSz = hasRight ? pageSizes[rightIdx] : CodablePoint(CGPoint.zero)
                let rowW = hasRight ? (leftSz.x + spreadGap + rightSz.x) : leftSz.x
                let rowH = max(leftSz.y, rightSz.y)
                let sz = pageSizes[index]
                let x = (index == leftIdx) ? (-rowW / 2.0) : (-rowW / 2.0 + leftSz.x + spreadGap)
                let y = rowY + (rowH - sz.y) / 2.0
                return CGRect(x: x, y: y, width: sz.x, height: sz.y)
            case .continuous, .singlePage:
                var minY: Double = 0
                for k in 0..<index { minY += pageSizes[k].y + pageGap }
                let w = pageSizes[index].x
                let h = pageSizes[index].y
                return CGRect(x: -w / 2.0, y: minY, width: w, height: h)
            }
        }

        func oracleOwningPage(for bounds: CGRect, mode: PDFScrollMode) -> Int? {
            let center = CGPoint(x: bounds.midX, y: bounds.midY)
            var bestOverlapIdx: Int?
            var bestOverlapArea: CGFloat = 0
            var nearestIdx = 0
            var nearestDistSq = CGFloat.greatestFiniteMagnitude
            for i in 0..<pageSizes.count {
                let r = oraclePageRect(at: i, mode: mode)
                if r.contains(center) { return i }
                let inter = r.intersection(bounds)
                if !inter.isNull && !inter.isEmpty {
                    let area = inter.width * inter.height
                    if area > bestOverlapArea {
                        bestOverlapArea = area
                        bestOverlapIdx = i
                    }
                }
                let dx = center.x - r.midX
                let dy = center.y - r.midY
                let distSq = dx * dx + dy * dy
                if distSq < nearestDistSq {
                    nearestDistSq = distSq
                    nearestIdx = i
                }
            }
            return bestOverlapIdx ?? nearestIdx
        }

        for mode in PDFScrollMode.allCases {
            var doc = PDFCanvasDocument(
                pdfData: Data(),
                pageSizes: pageSizes,
                pageGap: pageGap,
                scrollMode: mode
            )

            // 1. O(1) pageRect parity
            let oracleRects = (0..<pageSizes.count).map { oraclePageRect(at: $0, mode: mode) }
            for i in 0..<pageSizes.count {
                let actual = doc.pageRect(at: i)
                let expected = oracleRects[i]
                XCTAssertEqual(actual.minX, expected.minX, accuracy: 1e-9, "mode=\(mode) page=\(i) minX")
                XCTAssertEqual(actual.minY, expected.minY, accuracy: 1e-9, "mode=\(mode) page=\(i) minY")
                XCTAssertEqual(actual.width, expected.width, accuracy: 1e-9, "mode=\(mode) page=\(i) width")
                XCTAssertEqual(actual.height, expected.height, accuracy: 1e-9, "mode=\(mode) page=\(i) height")
            }

            // 2. pageIndex(at:) parity for interior points, gutters, corners, and desk backdrop
            var samplePoints: [CGPoint] = [
                CGPoint(x: -5000, y: -5000),
                CGPoint(x: 5000, y: 5000),
            ]
            for r in oracleRects {
                samplePoints.append(CGPoint(x: r.midX, y: r.midY))
                samplePoints.append(CGPoint(x: r.minX, y: r.minY))
                samplePoints.append(CGPoint(x: r.maxX, y: r.maxY))
                samplePoints.append(CGPoint(x: r.midX, y: r.maxY + 12)) // vertical gutter
                samplePoints.append(CGPoint(x: r.maxX + 8, y: r.midY)) // horizontal / spread gutter
            }
            for pt in samplePoints {
                let expected: Int?
                if mode == .singlePage {
                    expected = oracleRects[2].contains(pt) ? 2 : nil
                } else {
                    expected = oracleRects.firstIndex(where: { $0.contains(pt) })
                }
                XCTAssertEqual(
                    doc.pageIndex(at: pt, activeSinglePage: 2),
                    expected,
                    "mode=\(mode) pageIndex(at: \(pt))"
                )
            }

            // 3. visiblePageIndices(in:) parity across varied viewports
            let probeRects: [CGRect] = [
                CGRect(x: -2000, y: -2000, width: 4000, height: 4000),
                CGRect(x: -300, y: 500, width: 600, height: 900),
                CGRect(x: 700, y: -400, width: 1400, height: 800),
                CGRect(x: -100, y: 2100, width: 300, height: 1500),
                CGRect(x: 10000, y: 10000, width: 100, height: 100),
            ]
            for rect in probeRects {
                let expected: [Int]
                if mode == .singlePage {
                    expected = oracleRects[3].intersects(rect) ? [3] : []
                } else {
                    expected = oracleRects.enumerated().compactMap { $0.element.intersects(rect) ? $0.offset : nil }
                }
                XCTAssertEqual(
                    doc.visiblePageIndices(in: rect, activeSinglePage: 3),
                    expected,
                    "mode=\(mode) visiblePageIndices(in: \(rect))"
                )
            }

            // 4. owningPageIndex(for:) parity (containment, overlap tie-break, far-away Euclidean nearest)
            var owningProbes: [CGRect] = [
                CGRect(x: 2000, y: 1200, width: 40, height: 40),
                CGRect(x: -2000, y: 1200, width: 40, height: 40),
                CGRect(x: 0, y: -500, width: 10, height: 10),
                CGRect(x: 0, y: 9000, width: 10, height: 10),
                CGRect(x: 9000, y: 0, width: 10, height: 10),
            ]
            for r in oracleRects {
                owningProbes.append(CGRect(x: r.midX - 5, y: r.midY - 5, width: 10, height: 10))
                // Straddling gutter with unequal overlap
                owningProbes.append(CGRect(x: r.midX - 20, y: r.maxY - 5, width: 40, height: 45))
                owningProbes.append(CGRect(x: r.maxX - 5, y: r.midY - 20, width: 45, height: 40))
            }
            for b in owningProbes {
                XCTAssertEqual(
                    doc.owningPageIndex(for: b),
                    oracleOwningPage(for: b, mode: mode),
                    "mode=\(mode) owningPageIndex(for: \(b))"
                )
            }

            // 5. Mutation refreshes transient layoutIndex and Codable omits layoutIndex
            let encoded = try JSONEncoder().encode(doc)
            let jsonObj = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
            XCTAssertNil(jsonObj["layoutIndex"], "Transient layoutIndex must never be serialized")
            let decoded = try JSONDecoder().decode(PDFCanvasDocument.self, from: encoded)
            XCTAssertEqual(decoded, doc)
            XCTAssertEqual(decoded.pageRect(at: 6), doc.pageRect(at: 6))

            doc.scrollMode = (mode == .twoPage) ? .continuousHorizontal : .twoPage
            let mutatedExpected = oraclePageRect(at: 5, mode: doc.scrollMode)
            XCTAssertEqual(doc.pageRect(at: 5), mutatedExpected)
        }

        // 6. pageTranslationDeltas parity between modes
        let docContinuous = PDFCanvasDocument(pdfData: Data(), pageSizes: pageSizes, pageGap: pageGap, scrollMode: .continuous)
        let docTwoPage = PDFCanvasDocument(pdfData: Data(), pageSizes: pageSizes, pageGap: pageGap, scrollMode: .twoPage)
        let deltas = docContinuous.pageTranslationDeltas(to: docTwoPage)
        XCTAssertEqual(deltas.count, pageSizes.count)
        for i in 0..<pageSizes.count {
            let oldR = oraclePageRect(at: i, mode: .continuous)
            let newR = oraclePageRect(at: i, mode: .twoPage)
            XCTAssertEqual(deltas[i].width, newR.minX - oldR.minX, accuracy: 1e-9)
            XCTAssertEqual(deltas[i].height, newR.minY - oldR.minY, accuracy: 1e-9)
        }
    }

    private nonisolated static func runConcurrentFeatherStress(source: CGImage, iterations: Int) -> Bool {
        final class AtomicFailureFlag: @unchecked Sendable {
            private let lock = NSLock()
            private var failed = false
            func markFailed() {
                lock.lock()
                failed = true
                lock.unlock()
            }
            var hasFailed: Bool {
                lock.lock()
                let v = failed
                lock.unlock()
                return v
            }
        }
        let flag = AtomicFailureFlag()
        DispatchQueue.concurrentPerform(iterations: iterations) { idx in
            // Mix overlapping keys (hot cache hits/races) and unique keys (cache inserts/evictions)
            let key = (idx % 3 == 0) ? "shared-key-\(idx % 4)" : "unique-key-\(idx)"
            let out = StrokeRenderer.featheredCGImage(from: source, cacheKey: key)
            if out.width != source.width || out.height != source.height {
                flag.markFailed()
            }
        }
        return !flag.hasFailed
    }

    func testFeatheredImageCacheConcurrentThreadSafety() throws {
        StrokeRenderer.clearFeatheredImageCache()
        defer { StrokeRenderer.clearFeatheredImageCache() }

        let width = 64
        let height = 48
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            XCTFail("Failed to allocate test CGContext")
            return
        }
        ctx.setFillColor(CGColor(red: 0.2, green: 0.5, blue: 0.9, alpha: 1.0))
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let source = try XCTUnwrap(ctx.makeImage())

        let succeeded = Self.runConcurrentFeatherStress(source: source, iterations: 96)
        XCTAssertTrue(succeeded, "Concurrent featheredCGImage calls must remain thread-safe and valid")
    }

    func testPureSelectionTapDoesNotTriggerAutosaveAndMapSnapshotsPreservesPDFOverlays() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.createBoard(name: "Selection No-Autosave")
        let boardId = try XCTUnwrap(model.currentBoardId)

        // Draw one stroke and flush autosave so the board starts clean
        model.beginStroke(at: CGPoint(x: 50, y: 50), isEraser: false)
        model.addPoint(CGPoint(x: 150, y: 50))
        model.endStroke()
        XCTAssertTrue(model.hasPendingAutoSave, "Real content edit must schedule autosave")
        model.flushAutoSave(drainBackgroundQueue: true)
        XCTAssertFalse(model.hasPendingAutoSave, "Flush must clear pending autosave")

        let modifiedBeforeSelection = try XCTUnwrap(model.boards.first(where: { $0.id == boardId })).modified

        // Pure selection via selectElement must NOT schedule autosave
        model.selectTool(.pointer)
        XCTAssertTrue(model.selectElement(at: CGPoint(x: 100, y: 50), scale: 1.0))
        XCTAssertEqual(model.selectedStrokeIds.count, 1)
        XCTAssertFalse(model.hasPendingAutoSave, "Pure selection tap must not schedule a full-board autosave")
        XCTAssertEqual(model.boards.first(where: { $0.id == boardId })?.modified, modifiedBeforeSelection)

        // Pure selection via endLasso must NOT schedule autosave
        model.clearSelection()
        model.beginLasso(at: CGPoint(x: 30, y: 30))
        model.addLassoPoint(CGPoint(x: 170, y: 30))
        model.addLassoPoint(CGPoint(x: 170, y: 70))
        model.addLassoPoint(CGPoint(x: 30, y: 70))
        model.endLasso(scale: 1.0)
        XCTAssertEqual(model.selectedStrokeIds.count, 1)
        XCTAssertFalse(model.hasPendingAutoSave, "Pure lasso selection must not schedule a full-board autosave")

        // Pure selection via endMarqueeSelection must NOT schedule autosave
        model.clearSelection()
        model.beginMarqueeSelection(at: CGPoint(x: 30, y: 30))
        model.updateMarqueeSelection(from: CGPoint(x: 30, y: 30), to: CGPoint(x: 170, y: 70))
        model.endMarqueeSelection(scale: 1.0)
        XCTAssertEqual(model.selectedStrokeIds.count, 1)
        XCTAssertFalse(model.hasPendingAutoSave, "Pure marquee selection must not schedule a full-board autosave")

        // Verify mapSnapshots preserves PDF overlays across scroll mode switches
        let pdfSizes = [CodablePoint(CGPoint(x: 612, y: 792)), CodablePoint(CGPoint(x: 612, y: 792))]
        model.pdfDocument = PDFCanvasDocument(pdfData: Data(), pageSizes: pdfSizes, scrollMode: .continuous)
        model.addPDFTextMarkup(
            pageIndex: 0,
            kind: .highlight,
            rects: [PDFNormalizedRect(x: 0.1, y: 0.2, width: 0.3, height: 0.05)],
            color: CodableColor(r: 1, g: 0.9, b: 0.2, a: 0.5)
        )
        model.addPDFStickyNote(pageIndex: 0, normalizedX: 0.4, normalizedY: 0.4)
        model.addPDFRedaction(pageIndex: 0, rect: PDFNormalizedRect(x: 0.2, y: 0.5, width: 0.2, height: 0.1))
        model.addPDFLoupe(pageIndex: 0, centerX: 0.6, centerY: 0.6)
        // Push one more stroke so the latest undo snapshot contains all 4 PDF overlays
        model.selectTool(.pen)
        model.beginStroke(at: CGPoint(x: 0, y: 100), isEraser: false)
        model.addPoint(CGPoint(x: 40, y: 100))
        model.endStroke()

        // Switching scroll mode invokes translatePDFAnnotations -> history.mapSnapshots
        model.setPDFScrollMode(.twoPage)
        // Undo the stroke and confirm the snapshot retained all 4 PDF overlay types
        model.undo()
        let restoredPDF = try XCTUnwrap(model.pdfDocument)
        XCTAssertEqual(restoredPDF.textMarkups.count, 1)
        XCTAssertEqual(restoredPDF.stickyNotes.count, 1)
        XCTAssertEqual(restoredPDF.redactions.count, 1)
        XCTAssertEqual(restoredPDF.loupes.count, 1)
    }

    func testSessionPasswordEarlyExitsBeforeHashingWhenEmpty() {
        PDFFormAndSecurityEngine.clearSessionPasswords()
        defer { PDFFormAndSecurityEngine.clearSessionPasswords() }

        let payload = Data(repeating: 0xAB, count: 65_536)
        let hashesBefore = PDFFormAndSecurityEngine.contentHashEvaluationCount

        // With empty session password store, lookup must return nil WITHOUT computing SHA-256
        XCTAssertNil(PDFFormAndSecurityEngine.sessionPassword(for: payload))
        XCTAssertEqual(
            PDFFormAndSecurityEngine.contentHashEvaluationCount,
            hashesBefore,
            "sessionPassword(for:) must early-exit before hashing when no session passwords are stored"
        )

        // Once a password is recorded, lookup computes hash and returns the stored password
        PDFFormAndSecurityEngine.recordSessionPassword("open-sesame", for: payload)
        XCTAssertEqual(PDFFormAndSecurityEngine.sessionPassword(for: payload), "open-sesame")
        XCTAssertGreaterThan(PDFFormAndSecurityEngine.contentHashEvaluationCount, hashesBefore)
    }

    func testStrokePathCachePruneIfNeededOnlyPrunesOnCountDrop() {
        let cache = StrokePathCache()
        let s1 = Stroke(points: [CGPoint(x: 0, y: 0), CGPoint(x: 40, y: 40)], color: .black, lineWidth: 2, isEraser: false, isCatmullRom: true)
        let s2 = Stroke(points: [CGPoint(x: 10, y: 0), CGPoint(x: 50, y: 40)], color: .black, lineWidth: 2, isEraser: false, isCatmullRom: true)
        let s3 = Stroke(points: [CGPoint(x: 20, y: 0), CGPoint(x: 60, y: 40)], color: .black, lineWidth: 2, isEraser: false, isCatmullRom: true)

        _ = cache.entry(for: s1)
        _ = cache.entry(for: s2)
        _ = cache.entry(for: s3)
        cache.pruneIfNeeded(strokes: [s1, s2, s3])
        XCTAssertEqual(cache.cachedEntryCount, 3)

        // Same count keeps entries intact
        cache.pruneIfNeeded(strokes: [s1, s2, s3])
        XCTAssertEqual(cache.cachedEntryCount, 3)

        // Count drop prunes removed stroke immediately
        cache.pruneIfNeeded(strokes: [s1, s3])
        XCTAssertEqual(cache.cachedEntryCount, 2)

        // Dropping to zero clears all entries without building a Set
        cache.pruneIfNeeded(strokes: [])
        XCTAssertEqual(cache.cachedEntryCount, 0)
    }

    func testUpdateMarkdownDocumentDefersMetadataSyncUntilFlushOrModeSwitch() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let mdURL = tempDir.appendingPathComponent("deferred-sync.md")
        try "Initial one two".write(to: mdURL, atomically: true, encoding: .utf8)
        XCTAssertTrue(model.importMarkdownFile(url: mdURL))
        let boardId = try XCTUnwrap(model.currentBoardId)
        let initialWordCount = try XCTUnwrap(model.boards.first(where: { $0.id == boardId })?.markdownWordCount)
        XCTAssertEqual(initialWordCount, 3)
        XCTAssertFalse(model.markdownHasUnsavedDiskEdits)

        // Keystroke edit flips markdownHasUnsavedDiskEdits immediately, while deferring boards[idx] sync
        model.updateMarkdownDocument({ $0.source = "One two three four five six seven" }, markDiskDirty: true)
        XCTAssertTrue(model.markdownHasUnsavedDiskEdits, "Unsaved disk edit indicator must flip immediately on first edit")
        XCTAssertEqual(
            model.boards.first(where: { $0.id == boardId })?.markdownWordCount,
            initialWordCount,
            "Per-keystroke edit must defer boards[idx] word count / hash recomputation off the keystroke"
        )

        // Switching viewMode immediately flushes deferred metadata sync
        let nextMode: MarkdownViewMode = (model.markdownDocument?.viewMode == .edit) ? .read : .edit
        model.updateMarkdownDocument({ $0.viewMode = nextMode }, isContentModification: false)
        XCTAssertEqual(model.boards.first(where: { $0.id == boardId })?.markdownWordCount, 7)

        // Another edit flushed via flushAutoSave updates metadata cleanly
        model.updateMarkdownDocument({ $0.source = "SingleWord" }, markDiskDirty: true)
        XCTAssertEqual(model.boards.first(where: { $0.id == boardId })?.markdownWordCount, 7)
        model.flushAutoSave(drainBackgroundQueue: true)
        XCTAssertEqual(model.boards.first(where: { $0.id == boardId })?.markdownWordCount, 1)
    }

    // MARK: - Phase P1 Canvas, MarkdownTextEngine & Eraser Optimization Tests

    private func cgPathElements(_ path: CGPath) -> [(CGPathElementType, [CGPoint])] {
        var elements: [(CGPathElementType, [CGPoint])] = []
        path.applyWithBlock { ptr in
            let el = ptr.pointee
            switch el.type {
            case .moveToPoint, .addLineToPoint:
                elements.append((el.type, [el.points[0]]))
            case .addQuadCurveToPoint:
                elements.append((el.type, [el.points[0], el.points[1]]))
            case .addCurveToPoint:
                elements.append((el.type, [el.points[0], el.points[1], el.points[2]]))
            case .closeSubpath:
                elements.append((el.type, []))
            @unknown default:
                break
            }
        }
        return elements
    }

    func testIncrementalStrokePathExactCatmullRomAndSnapResetParity() throws {
        let incremental = IncrementalStrokePath()
        let strokeId = UUID()
        var points: [CGPoint] = [CGPoint(x: 10, y: 20)]

        // Feed points 1-by-1 from n=2 to n=35 and assert exact bit-identical CGPath elements
        for step in 1..<35 {
            let x = 10 + CGFloat(step) * 7.5 + sin(CGFloat(step) * 0.45) * 14.0
            let y = 20 + CGFloat(step) * 4.2 + cos(CGFloat(step) * 0.35) * 18.0
            points.append(CGPoint(x: x, y: y))

            let stroke = Stroke(
                id: strokeId,
                points: points,
                color: .black,
                lineWidth: 3,
                isEraser: false,
                isCatmullRom: true
            )
            let incPath = try XCTUnwrap(incremental.path(for: stroke))
            let refPath = try XCTUnwrap(GeometryEngine.makeCGPath(for: stroke))

            let incEls = cgPathElements(incPath)
            let refEls = cgPathElements(refPath)
            XCTAssertEqual(incEls.count, refEls.count, "Element count mismatch at n=\(points.count)")
            for (idx, pair) in zip(incEls, refEls).enumerated() {
                XCTAssertEqual(pair.0.0, pair.1.0, "Element type mismatch at n=\(points.count), el=\(idx)")
                XCTAssertEqual(pair.0.1.count, pair.1.1.count)
                for (pA, pB) in zip(pair.0.1, pair.1.1) {
                    XCTAssertEqual(pA.x, pB.x, accuracy: 1e-10, "X mismatch at n=\(points.count), el=\(idx)")
                    XCTAssertEqual(pA.y, pB.y, accuracy: 1e-10, "Y mismatch at n=\(points.count), el=\(idx)")
                }
            }
        }

        // Simulate Draw-&-Hold shape snap (same strokeId, isCatmullRom flips to false, points replaced)
        let snappedStroke = Stroke(
            id: strokeId,
            points: [CGPoint(x: 10, y: 20), CGPoint(x: 250, y: 20), CGPoint(x: 250, y: 140), CGPoint(x: 10, y: 140), CGPoint(x: 10, y: 20)],
            color: .black,
            lineWidth: 3,
            isEraser: false,
            isCatmullRom: false
        )
        let snappedInc = try XCTUnwrap(incremental.path(for: snappedStroke))
        let snappedRef = try XCTUnwrap(GeometryEngine.makeCGPath(for: snappedStroke))
        let snappedIncEls = cgPathElements(snappedInc)
        let snappedRefEls = cgPathElements(snappedRef)
        XCTAssertEqual(snappedIncEls.count, snappedRefEls.count)
        for (pairA, pairB) in zip(snappedIncEls, snappedRefEls) {
            XCTAssertEqual(pairA.0, pairB.0)
            for (pA, pB) in zip(pairA.1, pairB.1) {
                XCTAssertEqual(pA.x, pB.x, accuracy: 1e-10)
                XCTAssertEqual(pA.y, pB.y, accuracy: 1e-10)
            }
        }
    }

    func testMarkdownTextEngineCachesAndTokenizeCodeBlockPlainRuns() {
        MarkdownTextEngine.clearCaches()
        let sample = """
        # Title <c:1>Accent</c>
        - [x] **Done** `inline` _italic_
        ```swift
        @MainActor func compute(x: Int) -> Int { // comment
            let value = 0x2A + 3.14 /* block
               continues */
            return value + x
        }
        ```
        """

        // Parse & measurement caches return identical results across cold and warm hits
        let parsedCold = MarkdownTextEngine.parse(sample)
        let parsedWarm = MarkdownTextEngine.parse(sample)
        XCTAssertEqual(parsedCold, parsedWarm)

        let sizeCold = MarkdownTextEngine.measureLabelSize(text: sample, fontSize: 16, baseBold: false)
        let sizeWarm = MarkdownTextEngine.measureLabelSize(text: sample, fontSize: 16, baseBold: false)
        let sizeBold = MarkdownTextEngine.measureLabelSize(text: sample, fontSize: 16, baseBold: true)
        XCTAssertEqual(sizeCold, sizeWarm)
        XCTAssertGreaterThan(sizeCold.width, 48)
        XCTAssertGreaterThan(sizeCold.height, 40)
        XCTAssertGreaterThanOrEqual(sizeBold.width, sizeCold.width * 0.9)

        // Font cache returns identical font instances for identical (size, bold, italic)
        let f1 = MarkdownTextEngine.monospaceFont(size: 14, bold: false, italic: true)
        let f2 = MarkdownTextEngine.monospaceFont(size: 14, bold: false, italic: true)
        XCTAssertEqual(f1, f2)

        // tokenizeCodeBlock slice-based .plain accumulation preserves exact tokens with zero adjacent .plain splits
        let longPlainIndent = String(repeating: " ", count: 256)
        let codeLines = [
            "\(longPlainIndent)let count = 42 + foo_bar // trailing comment",
            "/* start block",
            "end block */ @MainActor var label: String = \"hi\\\"there\"",
        ]
        let tokenized = MarkdownTextEngine.tokenizeCodeBlock(codeLines, language: "swift")
        XCTAssertEqual(tokenized.count, 3)

        // Reconstructing raw line text from tokens must be 100% lossless
        for (rawLine, lineTokens) in zip(codeLines, tokenized) {
            XCTAssertEqual(lineTokens.map(\.text).joined(), rawLine)
            // Adjacent tokens must never share the same kind (all contiguous .plain runs merged)
            for idx in 1..<lineTokens.count {
                XCTAssertNotEqual(lineTokens[idx - 1].kind, lineTokens[idx].kind)
            }
        }
        XCTAssertEqual(tokenized[0].first, SyntaxToken(text: longPlainIndent, kind: .plain))
        XCTAssertTrue(tokenized[0].contains(SyntaxToken(text: "let", kind: .keyword)))
        XCTAssertTrue(tokenized[0].contains(SyntaxToken(text: "42", kind: .number)))
        XCTAssertTrue(tokenized[0].contains(SyntaxToken(text: "// trailing comment", kind: .comment)))
        XCTAssertTrue(tokenized[2].contains(SyntaxToken(text: "@MainActor", kind: .annotation)))
        XCTAssertTrue(tokenized[2].contains(SyntaxToken(text: "String", kind: .type)))
        XCTAssertTrue(tokenized[2].contains(SyntaxToken(text: "\"hi\\\"there\"", kind: .string)))
    }

    func testEraserAABBPreFilterAccuracyAndNoOpSkip() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.eraserSettings.mode = .partial
        model.eraserSettings.eraseTarget = .all
        model.eraserSettings.size = 20

        // Near elements (around x=50, y=50) and far-away elements (around x=2000, y=2000)
        let nearStroke = Stroke(
            points: [CGPoint(x: 0, y: 50), CGPoint(x: 50, y: 50), CGPoint(x: 100, y: 50)],
            color: .black,
            lineWidth: 3,
            isEraser: false
        )
        let farStroke = Stroke(
            points: [CGPoint(x: 2000, y: 2000), CGPoint(x: 2100, y: 2000)],
            color: .black,
            lineWidth: 3,
            isEraser: false
        )
        let nearFill = FillShape(
            contours: [[CGPoint(x: 30, y: 30), CGPoint(x: 70, y: 30), CGPoint(x: 70, y: 70), CGPoint(x: 30, y: 70)]],
            color: .blue,
            opacity: 0.5
        )
        let farFill = FillShape(
            contours: [[CGPoint(x: 2000, y: 2000), CGPoint(x: 2050, y: 2000), CGPoint(x: 2050, y: 2050), CGPoint(x: 2000, y: 2050)]],
            color: .green,
            opacity: 0.5
        )
        let nearShape = CanvasShape(kind: .rectangle, start: CGPoint(x: 25, y: 25), end: CGPoint(x: 75, y: 75), color: .red)
        let farShape = CanvasShape(kind: .rectangle, start: CGPoint(x: 2000, y: 2000), end: CGPoint(x: 2100, y: 2100), color: .red)
        let nearText = TextLabel(text: "Erase me", position: CGPoint(x: 30, y: 35), fontSize: 18, color: .black)
        let farText = TextLabel(text: "Keep me safe", position: CGPoint(x: 2000, y: 2000), fontSize: 18, color: .black)

        model.strokes = [nearStroke, farStroke]
        model.fills = [nearFill, farFill]
        model.shapes = [nearShape, farShape]
        model.textLabels = [nearText, farText]
        model.spatialGrid.rebuild(with: model.strokes)

        // 1) Erasing empty canvas space must NOT bump committedRevision or record undo state
        let revBeforeMiss = model.committedRevision
        model.beginStroke(at: CGPoint(x: 900, y: 900), isEraser: true)
        model.addPoint(CGPoint(x: 950, y: 950))
        model.endStroke()
        XCTAssertEqual(model.committedRevision, revBeforeMiss)
        XCTAssertFalse(model.canUndo)
        XCTAssertEqual(model.strokes.count, 2)
        XCTAssertEqual(model.strokes[0].id, nearStroke.id)
        XCTAssertEqual(model.strokes[1].id, farStroke.id)

        // 2) Erasing across (50, 50) erases near elements while preserving far elements with original UUIDs
        model.beginStroke(at: CGPoint(x: 50, y: 20), isEraser: true)
        model.addPoint(CGPoint(x: 50, y: 50))
        model.addPoint(CGPoint(x: 50, y: 80))
        model.endStroke()

        XCTAssertTrue(model.strokes.contains(where: { $0.id == farStroke.id }))
        XCTAssertFalse(model.strokes.contains(where: { $0.id == nearStroke.id }))
        XCTAssertEqual(model.fills.map(\.id), [farFill.id])
        XCTAssertEqual(model.shapes.map(\.id), [farShape.id])
        XCTAssertEqual(model.textLabels.map(\.id), [farText.id])
    }

    func testLiveMoveAndRotateTransformFastPathAndCachedRotationHandle() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.currentTool = .select

        let stroke = Stroke(points: [CGPoint(x: 0, y: 0), CGPoint(x: 60, y: 0)], color: .black, lineWidth: 2, isEraser: false)
        let boxA = CanvasShape(kind: .rectangle, start: CGPoint(x: 0, y: 0), end: CGPoint(x: 100, y: 80), color: .black)
        let boxB = CanvasShape(kind: .rectangle, start: CGPoint(x: 260, y: 100), end: CGPoint(x: 360, y: 180), color: .black)
        let conn = CanvasShape(
            kind: .arrow,
            start: boxA.anchorPoint(for: .right),
            end: boxB.anchorPoint(for: .left),
            color: .black,
            startBinding: ConnectorBinding(shapeId: boxA.id, anchor: .right),
            endBinding: ConnectorBinding(shapeId: boxB.id, anchor: .left)
        )
        model.strokes = [stroke]
        model.shapes = [boxA, boxB, conn]
        model.spatialGrid.rebuild(with: model.strokes)

        // Select stroke + boxA and drag via live GPU transform fast-path
        model.selectedStrokeIds = [stroke.id]
        model.selectedShapeIds = [boxA.id]
        let geomBefore = try XCTUnwrap(model.rotationHandleGeometry(scale: 1.0))

        model.beginMove(at: CGPoint(x: 40, y: 40), scale: 1.0)
        model.moveSelected(by: CGSize(width: 25, height: 35), scale: 1.0)

        // Mid-drag: arrays stay immutable while live preview & bound connector rubber-banding update
        XCTAssertTrue(model.liveTransformActive)
        XCTAssertEqual(model.strokes[0].points[0].x, 0, accuracy: 0.01)
        let liveConns = model.liveTransformedBoundConnectors()
        XCTAssertEqual(liveConns.count, 1)
        XCTAssertEqual(liveConns[0].cgStart.x, boxA.anchorPoint(for: .right).x + 25, accuracy: 0.1)
        XCTAssertEqual(liveConns[0].cgStart.y, boxA.anchorPoint(for: .right).y + 35, accuracy: 0.1)
        XCTAssertEqual(liveConns[0].cgEnd.x, boxB.anchorPoint(for: .left).x, accuracy: 0.1)
        let geomDuring = try XCTUnwrap(model.rotationHandleGeometry(scale: 1.0))
        XCTAssertEqual(geomDuring.pivot.x, geomBefore.pivot.x + 25, accuracy: 0.1)
        XCTAssertEqual(geomDuring.pivot.y, geomBefore.pivot.y + 35, accuracy: 0.1)

        // Commit bakes final geometry cleanly and clears liveTransformActive
        model.commitMove()
        XCTAssertFalse(model.liveTransformActive)
        XCTAssertEqual(model.strokes[0].points[0].x, 25, accuracy: 0.01)
        XCTAssertEqual(model.strokes[0].points[0].y, 35, accuracy: 0.01)
        let committedConn = try XCTUnwrap(model.shapes.first(where: { $0.id == conn.id }))
        XCTAssertEqual(committedConn.cgStart.x, boxA.anchorPoint(for: .right).x + 25, accuracy: 0.1)

        // Single undo reverts cleanly to pre-move state
        model.undo()
        XCTAssertEqual(model.strokes[0].points[0].x, 0, accuracy: 0.01)
        XCTAssertEqual(model.strokes[0].points[0].y, 0, accuracy: 0.01)
    }

    // MARK: - P2 Engine Optimization Tests

    func testSpatialHashGridGenerationStampedAndAppendRange() {
        let grid = SpatialHashGrid(cellSize: 128)
        let s0 = Stroke(
            points: [CGPoint(x: -200, y: -150), CGPoint(x: 350, y: 260)], // spans many cells
            color: .black,
            lineWidth: 4,
            isEraser: false
        )
        let s1 = Stroke(
            points: [CGPoint(x: 10, y: 10), CGPoint(x: 40, y: 40)],
            color: .black,
            lineWidth: 2,
            isEraser: false
        )
        let s2 = Stroke(
            points: [CGPoint(x: 1500, y: 1500), CGPoint(x: 1600, y: 1600)],
            color: .black,
            lineWidth: 2,
            isEraser: false
        )
        var strokes = [s0, s1, s2]
        grid.rebuild(with: strokes)

        // Multiple queries across generations must deduplicate multi-cell strokes and stay sorted.
        let nearRect = CGRect(x: -10, y: -10, width: 300, height: 300)
        for _ in 0..<10 {
            XCTAssertEqual(grid.queryIndices(in: nearRect), [0, 1])
        }
        XCTAssertEqual(grid.queryIndices(in: CGRect(x: 1450, y: 1450, width: 200, height: 200)), [2])
        XCTAssertEqual(grid.queryIndices(in: CGRect(x: -1000, y: -1000, width: 100, height: 100)), [])

        // Append-only insertion must index new strokes without rebuilding existing ones.
        let prevCount = strokes.count
        let s3 = Stroke(
            points: [CGPoint(x: 15, y: 15), CGPoint(x: 30, y: 30)],
            color: .blue,
            lineWidth: 3,
            isEraser: false
        )
        let s4 = Stroke(
            points: [CGPoint(x: -950, y: -950), CGPoint(x: -920, y: -920)],
            color: .red,
            lineWidth: 3,
            isEraser: false
        )
        strokes.append(contentsOf: [s3, s4])
        grid.appendRange(of: strokes, from: prevCount)

        XCTAssertEqual(grid.queryIndices(in: nearRect), [0, 1, 3])
        XCTAssertEqual(grid.queryIndices(in: CGRect(x: -1000, y: -1000, width: 100, height: 100)), [4])
        XCTAssertNotNil(grid.bounds(at: 3))
        XCTAssertTrue(grid.bounds(at: 3)?.intersects(nearRect) == true)

        // Single-pass tap selection preserves unified Z-order topmost hit and skips non-intersecting fills.
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        let bgFill = FillShape(
            contours: [[CGPoint(x: 0, y: 0), CGPoint(x: 100, y: 0), CGPoint(x: 100, y: 100), CGPoint(x: 0, y: 100)]],
            color: .yellow,
            opacity: 0.6,
            zOrder: 1
        )
        let farFill = FillShape(
            contours: [[CGPoint(x: 2000, y: 2000), CGPoint(x: 2100, y: 2000), CGPoint(x: 2100, y: 2100), CGPoint(x: 2000, y: 2100)]],
            color: .green,
            opacity: 0.6,
            zOrder: 5
        )
        let topStroke = Stroke(
            points: [CGPoint(x: 10, y: 50), CGPoint(x: 90, y: 50)],
            color: .black,
            lineWidth: 4,
            isEraser: false,
            zOrder: 10
        )
        model.fills = [bgFill, farFill]
        model.strokes = [topStroke]
        model.spatialGrid.rebuild(with: model.strokes)

        XCTAssertTrue(model.selectElement(at: CGPoint(x: 50, y: 50), scale: 1.0))
        XCTAssertEqual(model.selectedStrokeIds, [topStroke.id])
        XCTAssertTrue(model.selectedFillIds.isEmpty)

        XCTAssertTrue(model.selectElement(at: CGPoint(x: 50, y: 10), scale: 1.0))
        XCTAssertEqual(model.selectedFillIds, [bgFill.id])
        XCTAssertTrue(model.selectedStrokeIds.isEmpty)

        XCTAssertFalse(model.selectElement(at: CGPoint(x: 500, y: 500), scale: 1.0))
    }

    func testFloodFillSpatialIndexedAndFlatBitmaskHoleParity() throws {
        // Outer 160x160 closed box [0..160] + inner 60x60 closed island [50..110] -> ring with interior hole.
        let outer = Stroke(
            points: [
                CGPoint(x: 0, y: 0), CGPoint(x: 160, y: 0),
                CGPoint(x: 160, y: 160), CGPoint(x: 0, y: 160),
                CGPoint(x: 0, y: 0)
            ],
            color: .black,
            lineWidth: 4,
            isEraser: false,
            isCatmullRom: false
        )
        let inner = Stroke(
            points: [
                CGPoint(x: 50, y: 50), CGPoint(x: 110, y: 50),
                CGPoint(x: 110, y: 110), CGPoint(x: 50, y: 110),
                CGPoint(x: 50, y: 50)
            ],
            color: .black,
            lineWidth: 4,
            isEraser: false,
            isCatmullRom: false
        )
        var allStrokes = [outer, inner]
        // Add 40 distant strokes that SpatialHashGrid should prune completely.
        for i in 0..<40 {
            let base = CGFloat(2000 + i * 200)
            allStrokes.append(Stroke(
                points: [CGPoint(x: base, y: base), CGPoint(x: base + 80, y: base + 80)],
                color: .black,
                lineWidth: 3,
                isEraser: false
            ))
        }
        let grid = SpatialHashGrid(cellSize: 256)
        grid.rebuild(with: allStrokes)

        let tapInRing = CGPoint(x: 20, y: 80)
        let contoursWithGrid = try XCTUnwrap(FloodFillEngine.computeContours(
            at: tapInRing,
            strokes: allStrokes,
            gapTolerance: 2.0,
            spatialGrid: grid
        ))
        let contoursNoGrid = try XCTUnwrap(FloodFillEngine.computeContours(
            at: tapInRing,
            strokes: allStrokes,
            gapTolerance: 2.0,
            spatialGrid: nil
        ))

        // Must produce identical contour count (outer loop + interior hole loop) with and without spatialGrid.
        XCTAssertEqual(contoursWithGrid.count, contoursNoGrid.count)
        XCTAssertGreaterThanOrEqual(contoursWithGrid.count, 2)

        let fillPath = FillShape(contours: contoursWithGrid, color: .blue, opacity: 0.7).makeCGPath()
        XCTAssertTrue(fillPath.contains(CGPoint(x: 20, y: 80), using: .evenOdd))   // inside ring
        XCTAssertTrue(fillPath.contains(CGPoint(x: 140, y: 80), using: .evenOdd))  // opposite side of ring
        XCTAssertFalse(fillPath.contains(CGPoint(x: 80, y: 80), using: .evenOdd))  // inside interior hole
        XCTAssertFalse(fillPath.contains(CGPoint(x: -30, y: 80), using: .evenOdd)) // outside outer boundary

        // Open 3-sided shape must abort cleanly via bleed guard.
        let openU = Stroke(
            points: [
                CGPoint(x: 0, y: 0), CGPoint(x: 100, y: 0),
                CGPoint(x: 100, y: 100), CGPoint(x: 0, y: 100)
            ],
            color: .black,
            lineWidth: 4,
            isEraser: false,
            isCatmullRom: false
        )
        XCTAssertNil(FloodFillEngine.computeContours(at: CGPoint(x: 50, y: 50), strokes: [openU], gapTolerance: 2.0))

        // Clip bounds (PDF page clipping): tap outside returns nil; tap inside clamps contours to clipBounds.
        let clipRect = CGRect(x: 0, y: 0, width: 160, height: 160)
        XCTAssertNil(FloodFillEngine.computeContours(
            at: CGPoint(x: 200, y: 80),
            strokes: allStrokes,
            gapTolerance: 2.0,
            clipBounds: clipRect,
            spatialGrid: grid
        ))
        let clipped = try XCTUnwrap(FloodFillEngine.computeContours(
            at: tapInRing,
            strokes: allStrokes,
            gapTolerance: 2.0,
            clipBounds: clipRect,
            spatialGrid: grid
        ))
        for loop in clipped {
            for pt in loop {
                XCTAssertGreaterThanOrEqual(pt.x, clipRect.minX)
                XCTAssertLessThanOrEqual(pt.x, clipRect.maxX)
                XCTAssertGreaterThanOrEqual(pt.y, clipRect.minY)
                XCTAssertLessThanOrEqual(pt.y, clipRect.maxY)
            }
        }

        // Replace-mode subtractFill punches a clean hole using flat-bitmask traceContours.
        let baseFill = FillShape(
            contours: [[CGPoint(x: 0, y: 0), CGPoint(x: 120, y: 0), CGPoint(x: 120, y: 120), CGPoint(x: 0, y: 120)]],
            color: .red
        )
        let cutFill = FillShape(
            contours: [[CGPoint(x: 40, y: 40), CGPoint(x: 80, y: 40), CGPoint(x: 80, y: 80), CGPoint(x: 40, y: 80)]],
            color: .blue
        )
        let subtracted = try XCTUnwrap(FloodFillEngine.subtractFill(baseFill, removing: cutFill))
        XCTAssertGreaterThanOrEqual(subtracted.count, 2)
        let subPath = FillShape(contours: subtracted, color: .red).makeCGPath()
        XCTAssertTrue(subPath.contains(CGPoint(x: 15, y: 60), using: .evenOdd))
        XCTAssertFalse(subPath.contains(CGPoint(x: 60, y: 60), using: .evenOdd))
    }

    func testWBBinaryCodecFastFloat64AndLengthBucketedDedupParity() throws {
        let preciseStroke = Stroke(
            id: UUID(),
            points: [
                CGPoint(x: Double.pi, y: -Double.pi),
                CGPoint(x: 123456.7890123456, y: -0.000123456789),
                CGPoint(x: 0.0, y: 9876543.21098765)
            ],
            codableColor: CodableColor(r: 0.123456789012345, g: 0.5, b: 0.876543210987654, a: 0.75),
            lineWidth: 4.125,
            isEraser: false,
            presetIndex: 3,
            isCatmullRom: true,
            isSharpie: false,
            isHighlighter: true,
            zOrder: 7
        )
        let multiContourFill = FillShape(
            id: UUID(),
            contours: [
                [CGPoint(x: 1.5, y: 2.25), CGPoint(x: 101.75, y: 2.25), CGPoint(x: 101.75, y: 102.5), CGPoint(x: 1.5, y: 102.5)],
                [CGPoint(x: 30.125, y: 30.875), CGPoint(x: 70.625, y: 30.875), CGPoint(x: 70.625, y: 70.375), CGPoint(x: 30.125, y: 70.375)]
            ],
            codableColor: CodableColor(r: 0.2, g: 0.4, b: 0.6, a: 0.9),
            opacity: 0.85,
            presetIndex: 2,
            zOrder: 4
        )

        // Blobs exercising all length-bucketed internBlob branches:
        // - unique-length large blob (skips SHA-256)
        // - 4 distinct same-length blobs + 1 duplicate (triggers lazy SHA-256 bucket > 2)
        // - duplicate pair in a small bucket (bucket <= 2 direct compare)
        let dupSmall = Data(repeating: 0xAB, count: 4096)
        var sameLen1 = Data(repeating: 0x11, count: 512); sameLen1[250] = 0x01
        var sameLen2 = Data(repeating: 0x11, count: 512); sameLen2[250] = 0x02
        var sameLen3 = Data(repeating: 0x11, count: 512); sameLen3[250] = 0x03
        var sameLen4 = Data(repeating: 0x11, count: 512); sameLen4[250] = 0x04
        let uniqueLargePDF = Data((0..<8197).map { UInt8($0 & 0xFF) })

        let images = [
            PlacedImage(id: UUID(), position: CGPoint(x: 1.5, y: 2.5), size: CGSize(width: 50, height: 60), imageData: dupSmall, rotation: 0.25),
            PlacedImage(id: UUID(), position: CGPoint(x: 10.5, y: 20.5), size: CGSize(width: 50, height: 60), imageData: dupSmall, rotation: -0.5),
            PlacedImage(id: UUID(), position: CGPoint(x: 30, y: 40), size: CGSize(width: 20, height: 20), imageData: sameLen1, rotation: 0),
            PlacedImage(id: UUID(), position: CGPoint(x: 50, y: 60), size: CGSize(width: 20, height: 20), imageData: sameLen2, rotation: 0),
            PlacedImage(id: UUID(), position: CGPoint(x: 70, y: 80), size: CGSize(width: 20, height: 20), imageData: sameLen3, rotation: 0),
            PlacedImage(id: UUID(), position: CGPoint(x: 90, y: 100), size: CGSize(width: 20, height: 20), imageData: sameLen4, rotation: 0),
            PlacedImage(id: UUID(), position: CGPoint(x: 110, y: 120), size: CGSize(width: 20, height: 20), imageData: sameLen3, rotation: 0)
        ]
        let pdfDoc = PDFCanvasDocument(pdfData: uniqueLargePDF, pageSizes: [CodablePoint(CGPoint(x: 612, y: 792))])
        let saveData = SaveData(
            strokes: [preciseStroke],
            placedImages: images,
            fills: [multiContourFill],
            pdfDocument: pdfDoc
        )

        let encoded = try WBBinaryCodec.encode(saveData)
        XCTAssertTrue(WBBinaryCodec.isBinaryWB(encoded))
        // Deduplication check: dupSmall (4096) + sameLen3 (512) are stored only once.
        let unDedupedBlobBytes = 4096 * 2 + 512 * 5 + uniqueLargePDF.count
        XCTAssertLessThan(encoded.count, unDedupedBlobBytes - 3000)

        let decoded = try WBBinaryCodec.decode(encoded)
        XCTAssertEqual(decoded.strokes.count, 1)
        let ds = decoded.strokes[0]
        XCTAssertEqual(ds.id, preciseStroke.id)
        XCTAssertEqual(ds.points.count, preciseStroke.points.count)
        for (a, b) in zip(ds.points, preciseStroke.points) {
            XCTAssertEqual(Double(a.x).bitPattern, Double(b.x).bitPattern)
            XCTAssertEqual(Double(a.y).bitPattern, Double(b.y).bitPattern)
        }
        XCTAssertEqual(ds.color.r.bitPattern, preciseStroke.color.r.bitPattern)
        XCTAssertEqual(ds.color.b.bitPattern, preciseStroke.color.b.bitPattern)
        XCTAssertEqual(Double(ds.lineWidth).bitPattern, Double(preciseStroke.lineWidth).bitPattern)
        XCTAssertEqual(ds.isHighlighter, true)
        XCTAssertEqual(ds.zOrder, 7)

        XCTAssertEqual(decoded.fills.count, 1)
        XCTAssertEqual(decoded.fills[0].contours.count, 2)
        for (ca, cb) in zip(decoded.fills[0].contours, multiContourFill.contours) {
            for (pa, pb) in zip(ca, cb) {
                XCTAssertEqual(Double(pa.x).bitPattern, Double(pb.x).bitPattern)
                XCTAssertEqual(Double(pa.y).bitPattern, Double(pb.y).bitPattern)
            }
        }

        XCTAssertEqual(decoded.placedImages.count, images.count)
        for (ia, ib) in zip(decoded.placedImages, images) {
            XCTAssertEqual(ia.imageData, ib.imageData)
        }
        XCTAssertEqual(decoded.pdfDocument?.pdfData, uniqueLargePDF)
    }

    func testExternalizedMarkdownAssetsAndLegacyInlineDecodeFallback() throws {
        // 1. Save a Markdown board with large embeddedAssets -> must externalize into .assets/md_<sha256>.asset
        let bigAssetA = "data:image/png;base64," + String(repeating: "QUJDREVGR0hJSktMTU5PUA==", count: 1000)
        let bigAssetB = "data:image/jpeg;base64," + String(repeating: "MTIzNDU2Nzg5MEFCQ0RFRg==", count: 600)
        let mdDoc = MarkdownDocument(
            source: "# Notes\n\n![A](assets/a.png)\n![B](assets/b.jpg)\n",
            fileName: "Notes.md",
            viewMode: .split,
            embeddedAssets: [
                "assets/a.png": bigAssetA,
                "assets/b.jpg": bigAssetB
            ]
        )
        let saveData = SaveData(strokes: [], placedImages: [], markdownDocument: mdDoc)
        try store.saveBoardSync(id: "md-externalized", saveData: saveData)

        let wbData = try Data(contentsOf: store.boardURL(for: "md-externalized"))
        // The .wb binary plist must NOT inline the ~38 KB asset payloads!
        XCTAssertLessThan(wbData.count, 4096)

        let assetFiles = try FileManager.default.contentsOfDirectory(atPath: store.assetsDirectory.path)
            .filter { $0.hasPrefix("md_") && $0.hasSuffix(".asset") }
        XCTAssertEqual(assetFiles.count, 2)

        // Fresh BoardStore instance (cold session) transparently restores externalized embeddedAssets.
        let freshStore = BoardStore(baseDirectory: tempDir)
        let loaded = try freshStore.loadBoard(id: "md-externalized")
        XCTAssertEqual(loaded.markdownDocument?.source, mdDoc.source)
        XCTAssertEqual(loaded.markdownDocument?.embeddedAssets?["assets/a.png"], bigAssetA)
        XCTAssertEqual(loaded.markdownDocument?.embeddedAssets?["assets/b.jpg"], bigAssetB)

        // 2. Legacy v7 BinaryBoardData with inline `embeddedAssets` (no `embeddedAssetRefs`) must still decode cleanly.
        struct LegacyStoredMarkdownRef: Encodable {
            let source: String
            let fileName: String?
            let embeddedAssets: [String: String]
        }
        struct LegacyBinaryBoardData: Encodable {
            let version: Int
            let strokes: [Stroke]
            let imageRefs: [Int]
            let markdownRef: LegacyStoredMarkdownRef
        }
        let legacyPayload = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk"
        let legacyBoard = LegacyBinaryBoardData(
            version: 7,
            strokes: [],
            imageRefs: [],
            markdownRef: LegacyStoredMarkdownRef(
                source: "# Legacy Inline",
                fileName: "Legacy.md",
                embeddedAssets: ["legacy/pixel.png": legacyPayload]
            )
        )
        let plistEncoder = PropertyListEncoder()
        plistEncoder.outputFormat = .binary
        let legacyData = try plistEncoder.encode(legacyBoard)
        try legacyData.write(to: store.boardURL(for: "md-legacy-inline"), options: .atomic)

        let decodedLegacy = try freshStore.loadBoard(id: "md-legacy-inline")
        XCTAssertEqual(decodedLegacy.markdownDocument?.source, "# Legacy Inline")
        XCTAssertEqual(decodedLegacy.markdownDocument?.embeddedAssets?["legacy/pixel.png"], legacyPayload)
    }

    func testShapeColorFillFullCoverageAndLinearSwipeFloodFill() throws {
        // 1. Flood-filling all closed ShapeKinds (including rotated shapes) must cover the full interior,
        // not split diagonally or leave half unfilled.
        let kinds: [(ShapeKind, CGPoint, [CGPoint])] = [
            (
                .rectangle,
                CGPoint(x: 200, y: 200),
                [CGPoint(x: 120, y: 120), CGPoint(x: 280, y: 120), CGPoint(x: 280, y: 280), CGPoint(x: 120, y: 280)]
            ),
            (
                .ellipse,
                CGPoint(x: 200, y: 200),
                [CGPoint(x: 150, y: 150), CGPoint(x: 250, y: 150), CGPoint(x: 250, y: 250), CGPoint(x: 150, y: 250)]
            ),
            (
                .triangle,
                CGPoint(x: 200, y: 220),
                [CGPoint(x: 200, y: 145), CGPoint(x: 140, y: 280), CGPoint(x: 260, y: 280)]
            ),
            (
                .diamond,
                CGPoint(x: 200, y: 200),
                [CGPoint(x: 200, y: 130), CGPoint(x: 270, y: 200), CGPoint(x: 200, y: 270), CGPoint(x: 130, y: 200)]
            ),
        ]

        for (kind, seed, interiorSamples) in kinds {
            let shape = CanvasShape(
                kind: kind,
                start: CGPoint(x: 100, y: 100),
                end: CGPoint(x: 300, y: 300),
                color: .black,
                lineWidth: 3,
                isFilled: false,
                rotation: 0.35
            )
            let contours = try XCTUnwrap(
                FloodFillEngine.computeContours(at: seed, strokes: [], shapes: [shape], gapTolerance: 2.5),
                "Expected closed fill contours for \(kind)"
            )
            let fill = FillShape(contours: contours, color: .blue, opacity: 1.0)
            let cgPath = fill.makeCGPath()
            let rotCenter = shape.cgCenter
            for sample in interiorSamples {
                let dx = sample.x - rotCenter.x
                let dy = sample.y - rotCenter.y
                let rotatedSample = CGPoint(
                    x: rotCenter.x + dx * cos(0.35) - dy * sin(0.35),
                    y: rotCenter.y + dx * sin(0.35) + dy * cos(0.35)
                )
                XCTAssertTrue(
                    cgPath.contains(rotatedSample, using: .evenOdd),
                    "\(kind) fill must cover interior sample \(rotatedSample)"
                )
            }
        }

        // 2. endFillDraw on DrawingModel: slight pointer drift (~9px) or diagonal open swipe inside a shape
        // must flood-fill the entire enclosed shape instead of auto-closing diagonally into a thin wedge.
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.createBoard(name: "shape-fill-regression")
        model.selectTool(.shape)
        model.shapeSettings.kind = .rectangle
        model.shapeSettings.isFilled = false
        model.beginShape(at: CGPoint(x: 100, y: 100))
        model.updateShape(to: CGPoint(x: 300, y: 300))
        model.endShape()
        XCTAssertEqual(model.shapes.count, 1)

        // Slight drag (~9px) inside rectangle
        model.selectTool(.fill)
        model.beginFillDraw(at: CGPoint(x: 150, y: 150))
        model.addFillDrawPoint(CGPoint(x: 155, y: 154))
        model.addFillDrawPoint(CGPoint(x: 158, y: 156))
        XCTAssertTrue(model.endFillDraw(scale: 1.0))
        XCTAssertEqual(model.fills.count, 1)
        XCTAssertEqual(model.strokes.count, 0, "Slight tap-drift must flood-fill without creating a pen outline")
        let driftFillPath = model.fills[0].makeCGPath()
        XCTAssertTrue(driftFillPath.contains(CGPoint(x: 270, y: 270), using: .evenOdd))
        XCTAssertTrue(driftFillPath.contains(CGPoint(x: 130, y: 270), using: .evenOdd))

        // Diagonal open swipe across rectangle interior
        model.fills.removeAll()
        model.beginFillDraw(at: CGPoint(x: 140, y: 140))
        model.addFillDrawPoint(CGPoint(x: 200, y: 200))
        model.addFillDrawPoint(CGPoint(x: 260, y: 260))
        XCTAssertTrue(model.endFillDraw(scale: 1.0))
        XCTAssertEqual(model.fills.count, 1)
        XCTAssertEqual(model.strokes.count, 0, "Diagonal swipe inside shape must flood-fill, not create a diagonal wedge")
        let swipeFillPath = model.fills[0].makeCGPath()
        XCTAssertTrue(swipeFillPath.contains(CGPoint(x: 270, y: 130), using: .evenOdd))
        XCTAssertTrue(swipeFillPath.contains(CGPoint(x: 130, y: 270), using: .evenOdd))

        // 3. Intentional freehand 2D polygon on open canvas still creates a drawn fill + outline
        model.fills.removeAll()
        model.strokes.removeAll()
        model.beginFillDraw(at: CGPoint(x: 500, y: 100))
        model.addFillDrawPoint(CGPoint(x: 620, y: 100))
        model.addFillDrawPoint(CGPoint(x: 620, y: 220))
        XCTAssertTrue(model.endFillDraw(scale: 1.0))
        XCTAssertEqual(model.fills.count, 1)
        XCTAssertEqual(model.strokes.count, 1)
    }

    func testAuditV3BinaryZeroIndexedPDFGroupIDsPersistenceAndMarkdownTraversal() throws {
        // 1. WBBinaryCodec returns 0-indexed pdfData and preserves groupId across Stroke, FillShape, CanvasShape
        let gid = UUID()
        let rawPDF = Data("%PDF-1.7\n".utf8) + Data(repeating: 0x41, count: 200) + Data("\n%%EOF\n".utf8)
        let pdfDoc = PDFCanvasDocument(pdfData: rawPDF, pageSizes: [CodablePoint(CGPoint(x: 612, y: 792))])
        let stroke = Stroke(
            points: [CGPoint(x: 10, y: 10), CGPoint(x: 40, y: 40)],
            color: .black,
            lineWidth: 2,
            isEraser: false,
            presetIndex: 0,
            groupId: gid
        )
        let fill = FillShape(
            contours: [[CGPoint(x: 10, y: 10), CGPoint(x: 40, y: 10), CGPoint(x: 40, y: 40)]],
            color: .red,
            opacity: 0.8,
            presetIndex: 0,
            groupId: gid
        )
        let shape = CanvasShape(
            kind: .rectangle,
            start: CGPoint(x: 10, y: 10),
            end: CGPoint(x: 40, y: 40),
            color: .blue,
            presetIndex: 0,
            lineWidth: 2,
            isFilled: false,
            groupId: gid
        )
        let saveData = SaveData(
            strokes: [stroke],
            placedImages: [],
            fills: [fill],
            scenes: [],
            shapes: [shape],
            textLabels: [],
            pdfDocument: pdfDoc
        )
        let encoded = try WBBinaryCodec.encode(saveData)
        let decoded = try WBBinaryCodec.decode(encoded)
        XCTAssertEqual(decoded.pdfDocument?.pdfData.startIndex, 0)
        XCTAssertEqual(decoded.pdfDocument?.pdfData, rawPDF)
        XCTAssertEqual(decoded.strokes.first?.groupId, gid)
        XCTAssertEqual(decoded.fills.first?.groupId, gid)
        XCTAssertEqual(decoded.shapes.first?.groupId, gid)

        // 2. BoardStore write-generation serialization prevents older async save from clobbering newer sync save
        let tmpDir = FileManager.default.temporaryDirectory.appendingPathComponent("cs-audit-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }
        try FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
        let store = BoardStore(baseDirectory: tmpDir)
        let older = SaveData(
            strokes: [Stroke(points: [CGPoint(x: 1, y: 1)], color: .black, lineWidth: 1, isEraser: false, presetIndex: 0)],
            placedImages: [],
            fills: [],
            scenes: []
        )
        let newer = SaveData(
            strokes: [
                Stroke(points: [CGPoint(x: 1, y: 1)], color: .black, lineWidth: 1, isEraser: false, presetIndex: 0),
                Stroke(points: [CGPoint(x: 9, y: 9)], color: .red, lineWidth: 3, isEraser: false, presetIndex: 1),
            ],
            placedImages: [],
            fills: [],
            scenes: []
        )
        let exp = expectation(description: "async save drained")
        store.saveBoardAsync(id: "race-board", saveData: older) { _ in exp.fulfill() }
        try store.saveBoardSync(id: "race-board", saveData: newer)
        wait(for: [exp], timeout: 5.0)
        store.drainPendingWrites()
        let reloaded = try store.loadBoard(id: "race-board")
        XCTAssertEqual(reloaded.strokes.count, 2, "Newer sync save must win over earlier async save")

        // 3. Interior PDF byte mutation (identical length + head/tail 64 bytes) persists updated PDF asset
        var mutatedPDF = rawPDF
        mutatedPDF[100] = 0x5A // 'Z' inside interior
        let mutatedDoc = PDFCanvasDocument(pdfData: mutatedPDF, pageSizes: [CodablePoint(CGPoint(x: 612, y: 792))])
        try store.saveBoardSync(id: "pdf-mut", saveData: SaveData(strokes: [], placedImages: [], fills: [], scenes: [], pdfDocument: pdfDoc))
        try store.saveBoardSync(id: "pdf-mut", saveData: SaveData(strokes: [], placedImages: [], fills: [], scenes: [], pdfDocument: mutatedDoc))
        let reloadedPDF = try store.loadBoard(id: "pdf-mut")
        XCTAssertEqual(reloadedPDF.pdfDocument?.pdfData[100], 0x5A)

        // 4. MarkdownDocumentEngine.resolveImageSource blocks path traversal outside baseDirectoryURL
        let rootDir = tmpDir.appendingPathComponent("md-root", isDirectory: true)
        let subDir = rootDir.appendingPathComponent("notes/sub", isDirectory: true)
        try FileManager.default.createDirectory(at: subDir, withIntermediateDirectories: true)
        let secretPNG = rootDir.appendingPathComponent("secret.png")
        try Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]).write(to: secretPNG)
        let parsed = MarkdownDocumentEngine.parse("![leak](../../secret.png)", baseDirectoryURL: subDir)
        XCTAssertFalse(parsed.bodyHTML.contains("data:image/png;base64,"))
    }

    func testPDFStampAnnotationWithSoftMaskRendersFullUnclippedBoundsAtRetinaScale() throws {
        // Build a valid 1-page PDF (400 x 300) with an opaque white background in /Contents
        // and two annotations in back-to-front order:
        // - Annot[0]: /Stamp at /Rect [50 60 350 260] (300 x 200) whose /AP /N uses /ExtGState /Gs1
        //   with a luminosity /SMask transparency group /G (all-opaque white) filling solid blue.
        // - Annot[1]: /Stamp (no /SMask) at /Rect [180 130 220 170] filling solid red on top.
        func makeStreamObject(_ dictEntries: String, body: String) -> Data {
            let bodyData = Data(body.utf8)
            var d = Data("<< \(dictEntries) /Length \(bodyData.count) >>\nstream\n".utf8)
            d.append(bodyData)
            d.append(Data("\nendstream".utf8))
            return d
        }

        let maskGroupBody = "1 g 0 0 300 200 re f"
        let stampBlueBody = "q /Gs1 gs 0 0.35 0.85 rg 0 0 300 200 re f Q"
        let stampRedBody = "0.9 0.1 0.1 rg 0 0 40 40 re f"
        let pageContentBody = "1 1 1 rg 0 0 400 300 re f"

        let objects: [Data] = [
            // 1: Catalog
            Data("<< /Type /Catalog /Pages 2 0 R >>".utf8),
            // 2: Pages
            Data("<< /Type /Pages /Kids [3 0 R] /Count 1 >>".utf8),
            // 3: Page
            Data("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Contents 4 0 R /Annots [8 0 R 10 0 R] >>".utf8),
            // 4: Page /Contents (opaque white fill)
            makeStreamObject("", body: pageContentBody),
            // 5: /SMask /G transparency group Form XObject
            makeStreamObject(
                "/Type /XObject /Subtype /Form /FormType 1 /BBox [0 0 300 200] /Group << /S /Transparency /CS /DeviceGray /I true /K false >>",
                body: maskGroupBody
            ),
            // 6: /ExtGState /Gs1 referencing /SMask /G
            Data("<< /Type /ExtGState /SMask << /Type /Mask /S /Luminosity /G 5 0 R >> >>".utf8),
            // 7: Annot[0] /AP /N Form XObject
            makeStreamObject(
                "/Type /XObject /Subtype /Form /FormType 1 /BBox [0 0 300 200] /Resources << /ExtGState << /Gs1 6 0 R >> >>",
                body: stampBlueBody
            ),
            // 8: Annot[0] (/Subtype /Stamp with /SMask)
            Data("<< /Type /Annot /Subtype /Stamp /Rect [50 60 350 260] /F 4 /AP << /N 7 0 R >> >>".utf8),
            // 9: Annot[1] /AP /N Form XObject (plain red overlay, no /SMask)
            makeStreamObject(
                "/Type /XObject /Subtype /Form /FormType 1 /BBox [0 0 40 40] /Resources << >>",
                body: stampRedBody
            ),
            // 10: Annot[1] (/Subtype /Stamp on top of Annot[0])
            Data("<< /Type /Annot /Subtype /Stamp /Rect [180 130 220 170] /F 4 /AP << /N 9 0 R >> >>".utf8),
        ]

        var syntheticPDF = Data("%PDF-1.7\n".utf8)
        var offsets: [Int] = [0]
        for (i, obj) in objects.enumerated() {
            offsets.append(syntheticPDF.count)
            syntheticPDF.append(Data("\(i + 1) 0 obj\n".utf8))
            syntheticPDF.append(obj)
            syntheticPDF.append(Data("\nendobj\n".utf8))
        }
        let xrefOffset = syntheticPDF.count
        let total = objects.count + 1
        var trailer = "xref\n0 \(total)\n0000000000 65535 f \n"
        for i in 1..<total {
            trailer += String(format: "%010d 00000 n \n", offsets[i])
        }
        trailer += "trailer\n<< /Size \(total) /Root 1 0 R >>\nstartxref\n\(xrefOffset)\n%%EOF\n"
        syntheticPDF.append(Data(trailer.utf8))

        func extractRGBAPixels(from image: CGImage) throws -> (bytes: [UInt8], width: Int, height: Int) {
            let w = image.width
            let h = image.height
            var bytes = [UInt8](repeating: 0, count: w * h * 4)
            let ctx = try XCTUnwrap(CGContext(
                data: &bytes,
                width: w,
                height: h,
                bitsPerComponent: 8,
                bytesPerRow: w * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ))
            ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
            return (bytes, w, h)
        }

        func pixel(_ buf: [UInt8], width: Int, x: Int, y: Int) -> (r: UInt8, g: UInt8, b: UInt8) {
            let idx = (y * width + x) * 4
            return (buf[idx], buf[idx + 1], buf[idx + 2])
        }

        // 1. Standard 2x Retina render (800 x 600)
        let img = try XCTUnwrap(PDFCanvasCache.renderPageCGImage(
            pdfData: syntheticPDF,
            pageIndex: 0,
            pixelWidth: 800,
            pixelHeight: 600,
            smartInvert: false
        ))
        XCTAssertEqual(img.width, 800)
        XCTAssertEqual(img.height, 600)

        let rgba = try extractRGBAPixels(from: img)
        // Annot[0] /Rect [50, 60, 350, 260] -> bitmap top-down x ∈ [100..700], y ∈ [80..480]
        let blueSamples: [(String, Int, Int)] = [
            ("upper-left", 140, 120),
            ("upper-right", 660, 120),
            ("lower-left", 140, 440),
            ("lower-right", 660, 440),
        ]
        for (label, x, y) in blueSamples {
            let p = pixel(rgba.bytes, width: rgba.width, x: x, y: y)
            XCTAssertGreaterThan(p.b, 180, "Expected blue stamp in \(label) quadrant (\(x), \(y)), got RGB(\(p.r), \(p.g), \(p.b))")
            XCTAssertLessThan(p.r, 40, "Expected blue stamp in \(label) quadrant (\(x), \(y)), got RGB(\(p.r), \(p.g), \(p.b))")
        }

        // Exterior white margins
        for (label, x, y) in [("top-left margin", 40, 40), ("bottom-right margin", 760, 560)] {
            let p = pixel(rgba.bytes, width: rgba.width, x: x, y: y)
            XCTAssertGreaterThan(p.r, 245, "Expected white \(label), got RGB(\(p.r), \(p.g), \(p.b))")
            XCTAssertGreaterThan(p.g, 245, "Expected white \(label), got RGB(\(p.r), \(p.g), \(p.b))")
            XCTAssertGreaterThan(p.b, 245, "Expected white \(label), got RGB(\(p.r), \(p.g), \(p.b))")
        }

        // Z-order overlay Annot[1] center at PDF (200, 150) -> bitmap (400, 300)
        let centerRed = pixel(rgba.bytes, width: rgba.width, x: 400, y: 300)
        XCTAssertGreaterThan(centerRed.r, 190, "Expected red Annot[1] above blue Annot[0], got RGB(\(centerRed.r), \(centerRed.g), \(centerRed.b))")
        XCTAssertLessThan(centerRed.b, 50, "Expected red Annot[1] above blue Annot[0], got RGB(\(centerRed.r), \(centerRed.g), \(centerRed.b))")

        // 2. Smart Invert 2x Retina render (800 x 600)
        let invertedImg = try XCTUnwrap(PDFCanvasCache.renderPageCGImage(
            pdfData: syntheticPDF,
            pageIndex: 0,
            pixelWidth: 800,
            pixelHeight: 600,
            smartInvert: true
        ))
        XCTAssertEqual(invertedImg.width, 800)
        XCTAssertEqual(invertedImg.height, 600)
        let invRGBA = try extractRGBAPixels(from: invertedImg)
        let invBg = pixel(invRGBA.bytes, width: invRGBA.width, x: 40, y: 40)
        let invStamp = pixel(invRGBA.bytes, width: invRGBA.width, x: 660, y: 120)
        let diff = abs(Int(invStamp.r) - Int(invBg.r))
            + abs(Int(invStamp.g) - Int(invBg.g))
            + abs(Int(invStamp.b) - Int(invBg.b))
        XCTAssertGreaterThan(diff, 60, "Expected smart-inverted upper-right stamp pixel to differ from background")
    }

    func testStrokeSmoothingSettingPersistenceCornerPreservationAndJitterReduction() throws {
        // 1. Default, clamping, descriptors, and JSON round-trip
        var settings = AppSettings()
        XCTAssertEqual(settings.strokeSmoothing, 0.50, accuracy: 1e-6)
        XCTAssertEqual(AppSettings.clampedStrokeSmoothing(-1.0), 0.0)
        XCTAssertEqual(AppSettings.clampedStrokeSmoothing(2.5), 1.0)
        XCTAssertEqual(AppSettings.clampedStrokeSmoothing(.nan), 0.50)
        XCTAssertEqual(AppSettings.strokeSmoothingDescriptor(for: 0.0), "Light")
        XCTAssertEqual(AppSettings.strokeSmoothingDescriptor(for: 0.25), "Natural")
        XCTAssertEqual(AppSettings.strokeSmoothingDescriptor(for: 0.50), "Smooth")
        XCTAssertEqual(AppSettings.strokeSmoothingDescriptor(for: 0.75), "Silky")
        XCTAssertEqual(AppSettings.strokeSmoothingDescriptor(for: 0.95), "Ultra")

        settings.strokeSmoothing = 0.65
        let encoded = try JSONEncoder().encode(settings)
        let decoded = try JSONDecoder().decode(AppSettings.self, from: encoded)
        XCTAssertEqual(decoded.strokeSmoothing, 0.65, accuracy: 1e-6)

        // Portable settings export/import round-trip
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.appSettings.strokeSmoothing = 0.75
        let portableData = try model.exportSettingsData()
        model.appSettings.strokeSmoothing = 0.1
        try model.importSettingsData(portableData)
        XCTAssertEqual(model.appSettings.strokeSmoothing, 0.75, accuracy: 1e-6)

        // 2. GeometryEngine.smoothStrokePoints monotonically smooths from 0% (old 50%) -> 50% (old 100%) -> 100% (ultra),
        //    pins endpoints, and preserves 90° corners.
        let jitter: [CGPoint] = (0..<16).map { i in
            CGPoint(x: CGFloat(i) * 4.0, y: i % 2 == 0 ? 0.0 : 1.5)
        }
        let yEnergy: ([CGPoint]) -> CGFloat = { pts in
            zip(pts, pts.dropFirst()).reduce(0) { $0 + abs($1.1.y - $1.0.y) }
        }
        let s0 = GeometryEngine.smoothStrokePoints(jitter, amount: 0.0)
        let s50 = GeometryEngine.smoothStrokePoints(jitter, amount: 0.5)
        let s100 = GeometryEngine.smoothStrokePoints(jitter, amount: 1.0)
        for res in [s0, s50, s100] {
            XCTAssertEqual(res.first, jitter.first)
            XCTAssertEqual(res.last, jitter.last)
        }
        XCTAssertLessThan(yEnergy(s0), yEnergy(jitter))
        XCTAssertLessThan(yEnergy(s50), yEnergy(s0))
        XCTAssertLessThan(yEnergy(s100), yEnergy(s50))

        let wobble: [CGPoint] = (0..<36).map { i in
            CGPoint(x: CGFloat(i) * 4.0, y: 3.0 * sin(CGFloat(i) * .pi / 3.0))
        }
        let w0 = GeometryEngine.smoothStrokePoints(wobble, amount: 0.0)
        let w50 = GeometryEngine.smoothStrokePoints(wobble, amount: 0.5)
        let w100 = GeometryEngine.smoothStrokePoints(wobble, amount: 1.0)
        XCTAssertLessThan(yEnergy(w0), yEnergy(wobble))
        XCTAssertLessThan(yEnergy(w50), yEnergy(w0))
        XCTAssertLessThan(yEnergy(w100), yEnergy(w50) * 0.8)

        let corner: [CGPoint] = [
            CGPoint(x: 0, y: 0), CGPoint(x: 10, y: 0), CGPoint(x: 20, y: 0),
            CGPoint(x: 30, y: 0),
            CGPoint(x: 30, y: 10), CGPoint(x: 30, y: 20), CGPoint(x: 30, y: 30),
        ]
        let smoothedCorner = GeometryEngine.smoothStrokePoints(corner, amount: 1.0)
        XCTAssertEqual(smoothedCorner[3].x, 30, accuracy: 1e-10)
        XCTAssertEqual(smoothedCorner[3].y, 0, accuracy: 1e-10)

        // 3. DrawingModel end-to-end: smooths monotonically at 0.0, 0.5, 1.0 with pinned endpoints
        model.createBoard(name: "smoothing-test")
        model.selectTool(.pen)
        let drawWobble: (Double) throws -> Stroke = { amount in
            model.appSettings.strokeSmoothing = amount
            model.beginStroke(at: wobble[0], isEraser: false)
            for p in wobble.dropFirst() { model.addPoint(p) }
            model.endStroke()
            return try XCTUnwrap(model.strokes.last)
        }
        let stroke0 = try drawWobble(0.0)
        let stroke50 = try drawWobble(0.5)
        let stroke100 = try drawWobble(1.0)
        XCTAssertLessThan(yEnergy(stroke0.points), yEnergy(wobble))
        XCTAssertLessThan(yEnergy(stroke50.points), yEnergy(stroke0.points))
        XCTAssertLessThan(yEnergy(stroke100.points), yEnergy(stroke50.points))
        for st in [stroke0, stroke50, stroke100] {
            XCTAssertEqual(st.points.first!.x, wobble.first!.x, accuracy: 1e-6)
            XCTAssertEqual(st.points.first!.y, wobble.first!.y, accuracy: 1e-6)
            XCTAssertEqual(st.points.last!.x, wobble.last!.x, accuracy: 1e-6)
            XCTAssertEqual(st.points.last!.y, wobble.last!.y, accuracy: 1e-6)
        }

        // Draw-&-Hold snapped shape must not be smoothed
        model.appSettings.strokeSmoothing = 1.0
        model.appSettings.enableShapeDetection = true
        model.beginStroke(at: CGPoint(x: 0, y: 0), isEraser: false)
        for i in 1...12 {
            model.addPoint(CGPoint(x: CGFloat(i) * 10, y: CGFloat(i % 2)))
        }
        XCTAssertTrue(model.snapCurrentStrokeToShape())
        let snappedBefore = try XCTUnwrap(model.currentStroke?.points)
        model.endStroke()
        let snappedAfter = try XCTUnwrap(model.strokes.last?.points)
        XCTAssertEqual(snappedAfter, snappedBefore)
    }

    #if os(macOS)
    @MainActor
    func testMacColorPanelCoordinatorSwitchingAndDetach() {
        let coordinator = MacColorPanelCoordinator.shared
        let ownerA = UUID()
        let ownerB = UUID()
        var receivedA: [Color] = []
        var receivedB: [Color] = []

        defer {
            coordinator.detach(owner: ownerA)
            coordinator.detach(owner: ownerB)
            NSColorPanel.shared.orderOut(nil)
        }

        coordinator.present(initialColor: .red, supportsOpacity: false, owner: ownerA) { color in
            receivedA.append(color)
        }
        coordinator.deliverColor(NSColor(srgbRed: 0.2, green: 0.4, blue: 0.8, alpha: 0.35))
        XCTAssertEqual(receivedA.count, 1)
        let alphaA = NSColor(receivedA[0]).usingColorSpace(.sRGB)?.alphaComponent ?? 0
        XCTAssertEqual(alphaA, 1.0, accuracy: 1e-4)

        // Switching to Owner B must NOT invoke Owner A while initializing panel.color
        coordinator.present(initialColor: .green, supportsOpacity: false, owner: ownerB) { color in
            receivedB.append(color)
        }
        XCTAssertEqual(receivedA.count, 1)
        XCTAssertEqual(receivedB.count, 0)

        coordinator.deliverColor(NSColor(srgbRed: 0.9, green: 0.5, blue: 0.1, alpha: 1.0))
        XCTAssertEqual(receivedA.count, 1)
        XCTAssertEqual(receivedB.count, 1)

        // Detaching stale Owner A must not affect Owner B
        coordinator.detach(owner: ownerA)
        coordinator.deliverColor(NSColor(srgbRed: 0.1, green: 0.8, blue: 0.3, alpha: 1.0))
        XCTAssertEqual(receivedB.count, 2)

        // Detaching Owner B stops further callbacks
        coordinator.detach(owner: ownerB)
        coordinator.deliverColor(NSColor(srgbRed: 0.0, green: 0.0, blue: 0.0, alpha: 1.0))
        XCTAssertEqual(receivedB.count, 2)
    }

    @MainActor
    func testCanvasScrollAndMagnifyIgnoreOverlayAndScrollViewHitTargets() {
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 800, height: 600))
        let canvasInput = NSView(frame: root.bounds)
        let canvasChild = NSView(frame: NSRect(x: 10, y: 10, width: 100, height: 100))
        canvasInput.addSubview(canvasChild)
        root.addSubview(canvasInput)

        let overlay = NSView(frame: NSRect(x: 200, y: 200, width: 360, height: 240))
        let scrollView = NSScrollView(frame: NSRect(x: 12, y: 12, width: 336, height: 180))
        let docView = NSView(frame: NSRect(x: 0, y: 0, width: 336, height: 420))
        scrollView.documentView = docView
        overlay.addSubview(scrollView)
        root.addSubview(overlay)

        let textView = NSTextView(frame: NSRect(x: 20, y: 20, width: 200, height: 60))
        canvasInput.addSubview(textView)

        XCTAssertTrue(DrawingInputOverlay.InputView.shouldForwardCanvasWheelOrMagnify(hitView: canvasInput, canvasInputView: canvasInput))
        XCTAssertTrue(DrawingInputOverlay.InputView.shouldForwardCanvasWheelOrMagnify(hitView: canvasChild, canvasInputView: canvasInput))
        XCTAssertFalse(DrawingInputOverlay.InputView.shouldForwardCanvasWheelOrMagnify(hitView: nil, canvasInputView: canvasInput))
        XCTAssertFalse(DrawingInputOverlay.InputView.shouldForwardCanvasWheelOrMagnify(hitView: overlay, canvasInputView: canvasInput))
        XCTAssertFalse(DrawingInputOverlay.InputView.shouldForwardCanvasWheelOrMagnify(hitView: scrollView, canvasInputView: canvasInput))
        XCTAssertFalse(DrawingInputOverlay.InputView.shouldForwardCanvasWheelOrMagnify(hitView: docView, canvasInputView: canvasInput))
        XCTAssertFalse(DrawingInputOverlay.InputView.shouldForwardCanvasWheelOrMagnify(hitView: textView, canvasInputView: canvasInput))
    }
    #endif

    @MainActor
    func testToolbarDragActionPresetsCategoriesAndAutoHidePersistence() throws {
        let container = CGSize(width: 1000, height: 700)

        // Snap-to-dock inside edge band without triggering tuck
        XCTAssertEqual(
            DrawingModel.evaluateToolbarDragAction(dockEdge: .top, translation: CGSize(width: -440, height: 220), pointerLocation: CGPoint(x: 60, y: 240), containerSize: container),
            .dock(.left)
        )
        XCTAssertEqual(
            DrawingModel.evaluateToolbarDragAction(dockEdge: .top, translation: CGSize(width: 0, height: 610), pointerLocation: CGPoint(x: 500, y: 640), containerSize: container),
            .dock(.bottom)
        )
        // Push outward past threshold still triggers tuck
        XCTAssertEqual(
            DrawingModel.evaluateToolbarDragAction(dockEdge: .top, translation: CGSize(width: 0, height: -32), pointerLocation: CGPoint(x: 500, y: 8), containerSize: container),
            .tuck(.top)
        )
        // Mid-canvas drag returns .none
        XCTAssertEqual(
            DrawingModel.evaluateToolbarDragAction(dockEdge: .top, translation: CGSize(width: 20, height: 240), pointerLocation: CGPoint(x: 520, y: 280), containerSize: container),
            .none
        )

        // Every ToolbarItemID maps cleanly to a category
        for item in ToolbarItemID.allCases {
            XCTAssertTrue(ToolbarItemCategory.allCases.contains(item.category))
        }

        // Presets + activeToolbarPreset detection (isolated UserDefaults so host prefs stay untouched)
        let suiteA = "WhiteboardTests.toolbar.\(UUID().uuidString)"
        let suiteB = "WhiteboardTests.toolbar.\(UUID().uuidString)"
        let defaultsA = UserDefaults(suiteName: suiteA)!
        let defaultsB = UserDefaults(suiteName: suiteB)!
        defer {
            defaultsA.removePersistentDomain(forName: suiteA)
            defaultsB.removePersistentDomain(forName: suiteB)
        }

        let model = DrawingModel(userDefaults: defaultsA)
        model.applyToolbarPreset(.diagramming)
        XCTAssertEqual(model.activeToolbarPreset, .diagramming)
        XCTAssertTrue(model.pinnedToolbarItems.contains(.shape))
        XCTAssertTrue(model.pinnedToolbarItems.contains(.text))

        model.applyToolbarPreset(.minimal)
        XCTAssertEqual(model.activeToolbarPreset, .minimal)
        XCTAssertEqual(model.pinnedToolbarItems, [.pen, .highlighter, .eraser, .pointer])

        // autoHideToolOptionsOnDraw defaults true and round-trips through settings export/import
        XCTAssertTrue(model.appSettings.autoHideToolOptionsOnDraw)
        model.appSettings.autoHideToolOptionsOnDraw = false
        let exported = try model.exportSettingsData()

        let decoded = DrawingModel(userDefaults: defaultsB)
        XCTAssertTrue(decoded.appSettings.autoHideToolOptionsOnDraw)
        try decoded.importSettingsData(exported)
        XCTAssertFalse(decoded.appSettings.autoHideToolOptionsOnDraw)
    }

    func testShowZoomIndicatorSettingDefaultsPersistsAndRoundTripsPortableJSON() throws {
        // Default is true
        var defaultsSettings = AppSettings()
        XCTAssertTrue(defaultsSettings.showZoomIndicator)

        // Legacy JSON missing showZoomIndicator decodes to true
        let legacyDecoded = try JSONDecoder().decode(AppSettings.self, from: Data("{}".utf8))
        XCTAssertTrue(legacyDecoded.showZoomIndicator)

        // Codable persistence round-trips false
        defaultsSettings.showZoomIndicator = false
        let encoded = try JSONEncoder().encode(defaultsSettings)
        let redecoded = try JSONDecoder().decode(AppSettings.self, from: encoded)
        XCTAssertFalse(redecoded.showZoomIndicator)

        // Portable settings export/import round-trips showZoomIndicator
        let suiteA = "WhiteboardTests.zoomHUD.a.\(UUID().uuidString)"
        let suiteB = "WhiteboardTests.zoomHUD.b.\(UUID().uuidString)"
        let defaultsA = UserDefaults(suiteName: suiteA)!
        let defaultsB = UserDefaults(suiteName: suiteB)!
        defer {
            defaultsA.removePersistentDomain(forName: suiteA)
            defaultsB.removePersistentDomain(forName: suiteB)
        }

        let modelA = DrawingModel(userDefaults: defaultsA)
        XCTAssertTrue(modelA.appSettings.showZoomIndicator)
        modelA.appSettings.showZoomIndicator = false
        let exported = try modelA.exportSettingsData()

        let modelB = DrawingModel(userDefaults: defaultsB)
        XCTAssertTrue(modelB.appSettings.showZoomIndicator)
        try modelB.importSettingsData(exported)
        XCTAssertFalse(modelB.appSettings.showZoomIndicator)
    }

    func testRadialPaletteConcentricHitTestingAndNoFrostedBackdropRegression() throws {
        let inner = PencilSqueezePaletteView.computeSectors(count: 6, radius: 62)
        let outer = PencilSqueezePaletteView.computeSectors(count: 8, radius: 120)

        // Center dead-zone returns nil
        XCTAssertNil(PencilSqueezePaletteView.hitTestConcentric(dx: 2, dy: 2, innerSectors: inner, outerSectors: outer))

        // Mid-inner ring hits .inner(...)
        if case .inner = PencilSqueezePaletteView.hitTestConcentric(dx: 62, dy: 0, innerSectors: inner, outerSectors: outer) {
            // OK
        } else {
            XCTFail("Expected hit inside inner tool ring")
        }

        // Mid-outer ring hits .outer(...)
        if case .outer = PencilSqueezePaletteView.hitTestConcentric(dx: 120, dy: 0, innerSectors: inner, outerSectors: outer) {
            // OK
        } else {
            XCTFail("Expected hit inside outer submenu ring")
        }

        // Guard against v3.3.1 Liquid Glass frosting regression where a sibling Color.clear.liquidGlassShape
        // backdrop hoisted blur on top of the radial ring icons.
        let sourceURL = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Whiteboard/PencilSqueezePaletteView.swift")
        let source = try String(contentsOf: sourceURL, encoding: .utf8)
        XCTAssertFalse(source.contains("ConcentricRingsBackdropView"), "Removed frosted sibling backdrop must not return")
        XCTAssertFalse(source.contains(".liquidGlassShape("), "Avoid sibling liquidGlassShape that hoists glass over icons")
        XCTAssertTrue(source.contains(".liquidGlassCircle()"), "Expected direct liquidGlassCircle on ringsContent")
    }
}
