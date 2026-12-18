import Foundation
import SwiftUI
import XCTest
@testable import Whiteboard

@MainActor
final class IPadUXImprovementsTests: XCTestCase {

    private var tempDir: URL!
    private var store: BoardStore!
    private var defaultsSuiteName: String!
    private var testDefaults: UserDefaults!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("IPadUXImprovementsTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        store = BoardStore(baseDirectory: tempDir)
        defaultsSuiteName = "com.whiteboard.ipaduxtests.\(UUID().uuidString)"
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

    func testDefaultPinnedToolbarHasSevenItemsWithoutSelect() {
        XCTAssertEqual(
            ToolbarItemID.defaultPinned,
            [.pen, .sharpie, .highlighter, .fill, .eraser, .pointer, .scenes]
        )
        XCTAssertEqual(ToolbarItemID.defaultPinned.count, 7)
        XCTAssertFalse(ToolbarItemID.defaultPinned.contains(.select))
        XCTAssertTrue(ToolbarItemID.allCases.contains(.select))

        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertEqual(model.pinnedToolbarItems, ToolbarItemID.defaultPinned)
        XCTAssertTrue(model.unpinnedToolbarItems.contains(.select))
    }

    func testEraserTargetDefaultsToAllPersistsAndPreservesAcrossToolSwitches() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertEqual(model.eraserSettings.eraseTarget, .all)

        // Switching tools and toggling eraser does not auto-overwrite eraseTarget
        model.selectTool(.pen)
        model.selectTool(.eraser)
        XCTAssertEqual(model.eraserSettings.eraseTarget, .all)
        model.selectTool(.sharpie)
        model.toggleEraserFromPencil()
        XCTAssertEqual(model.currentTool, .eraser)
        XCTAssertEqual(model.eraserSettings.eraseTarget, .all)

        // User chooses .highlighter and switches across tools
        model.eraserSettings.eraseTarget = .highlighter
        model.selectTool(.fill)
        model.selectTool(.pen)
        model.selectTool(.eraser)
        XCTAssertEqual(model.eraserSettings.eraseTarget, .highlighter)

        // Persists across relaunch
        model.saveDefaults()
        let relaunched = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertEqual(relaunched.eraserSettings.eraseTarget, .highlighter)

        // Hover pointer clears when leaving .eraser
        relaunched.selectTool(.eraser)
        relaunched.eraserHoverCanvasPoint = CGPoint(x: 42, y: 84)
        XCTAssertEqual(relaunched.eraserHoverCanvasPoint, CGPoint(x: 42, y: 84))
        relaunched.selectTool(.pen)
        XCTAssertNil(relaunched.eraserHoverCanvasPoint)
    }

    func testCanvasTouchPanModePersistenceAndPortableExportImport() throws {
        XCTAssertEqual(CanvasTouchPanMode.singleFinger.rawValue, "singleFinger")
        XCTAssertEqual(CanvasTouchPanMode.twoFingers.rawValue, "twoFingers")
        XCTAssertEqual(CanvasTouchPanMode.singleFinger.title, "1 Finger")
        XCTAssertEqual(CanvasTouchPanMode.twoFingers.title, "2 Fingers")

        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertEqual(model.appSettings.touchPanMode, .singleFinger)

        model.appSettings.touchPanMode = .twoFingers
        model.saveDefaults()

        // Codable + Equatable + backward-compatible empty JSON decode
        let encoded = try JSONEncoder().encode(model.appSettings)
        let decoded = try JSONDecoder().decode(AppSettings.self, from: encoded)
        XCTAssertEqual(decoded.touchPanMode, .twoFingers)
        XCTAssertEqual(decoded, model.appSettings)

        let legacyEmpty = try JSONDecoder().decode(AppSettings.self, from: Data("{}".utf8))
        XCTAssertEqual(legacyEmpty.touchPanMode, .singleFinger)

        // UserDefaults reload
        let reloaded = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertEqual(reloaded.appSettings.touchPanMode, .twoFingers)

        // Portable export / import round-trip
        let exported = try model.exportSettingsData()
        let otherSuite = "com.whiteboard.ipaduxtests.import.\(UUID().uuidString)"
        let otherDefaults = UserDefaults(suiteName: otherSuite)!
        defer { otherDefaults.removePersistentDomain(forName: otherSuite) }
        let imported = DrawingModel(store: store, userDefaults: otherDefaults)
        XCTAssertEqual(imported.appSettings.touchPanMode, .singleFinger)
        try imported.importSettingsData(exported)
        XCTAssertEqual(imported.appSettings.touchPanMode, .twoFingers)
    }

    func testUnifiedCanvasZoomLockAndZoomHUDTrigger() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertFalse(model.isPDFZoomLocked)
        XCTAssertFalse(model.isCanvasZoomLocked)
        XCTAssertEqual(model.zoomHUDTriggerCount, 0)

        model.notifyZoomInteraction()
        XCTAssertEqual(model.zoomHUDTriggerCount, 1)
        XCTAssertFalse(model.isCanvasZoomLocked)

        model.toggleZoomLock()
        XCTAssertTrue(model.isCanvasZoomLocked)
        XCTAssertTrue(model.isPDFZoomLocked)
        XCTAssertEqual(model.zoomHUDTriggerCount, 2)

        model.isCanvasZoomLocked = false
        XCTAssertFalse(model.isPDFZoomLocked)
        XCTAssertFalse(model.isCanvasZoomLocked)

        model.togglePDFZoomLock()
        XCTAssertTrue(model.isCanvasZoomLocked)
        XCTAssertEqual(model.zoomHUDTriggerCount, 3)
    }

    func testToolbarTuckedState() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertFalse(model.isToolbarTucked)
        model.isToolbarTucked = true
        XCTAssertTrue(model.isToolbarTucked)
        model.resetToFactory()
        XCTAssertFalse(model.isToolbarTucked)
    }

    func testSinglePointPencilTapDotPreservationAndWBRoundTrip() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.createBoard(name: "TapDots")
        let boardId = try XCTUnwrap(model.currentBoardId)

        let tapTools: [Tool] = [.pen, .sharpie, .highlighter]
        for (idx, tool) in tapTools.enumerated() {
            model.selectTool(tool)
            let p = CGPoint(x: 100 + CGFloat(idx) * 40, y: 120)
            model.beginStroke(at: p, isEraser: false)
            // Sub-1pt jitter move should keep the stroke at 1 point without discarding on endStroke
            model.addPoint(CGPoint(x: p.x + 0.4, y: p.y + 0.3))
            XCTAssertEqual(model.currentStroke?.points.count, 1)
            XCTAssertFalse(model.snapCurrentStrokeToShape())
            model.endStroke()
        }

        XCTAssertEqual(model.strokes.count, 3)
        XCTAssertEqual(model.strokes[0].points, [CGPoint(x: 100, y: 120)])
        XCTAssertFalse(model.strokes[0].isSharpie)
        XCTAssertFalse(model.strokes[0].isHighlighter)
        XCTAssertTrue(model.strokes[1].isSharpie)
        XCTAssertTrue(model.strokes[2].isHighlighter)

        // 0-point stroke is still discarded safely
        model.selectTool(.pen)
        model.beginStroke(at: CGPoint(x: 10, y: 10), isEraser: false)
        model.currentStroke?.points.removeAll()
        model.endStroke()
        XCTAssertEqual(model.strokes.count, 3)

        // .wb binary round-trip preserves 1-point dot strokes
        let save = SaveData(
            strokes: model.strokes,
            placedImages: [],
            fills: [],
            scenes: model.scenes,
            shapes: [],
            textLabels: []
        )
        let encoded = try WBBinaryCodec.encode(save)
        let decoded = try WBBinaryCodec.decode(encoded)
        XCTAssertEqual(decoded.strokes.count, 3)
        for (original, restored) in zip(model.strokes, decoded.strokes) {
            XCTAssertEqual(restored.points.count, 1)
            XCTAssertEqual(restored.points[0].x, original.points[0].x, accuracy: 0.001)
            XCTAssertEqual(restored.points[0].y, original.points[0].y, accuracy: 0.001)
            XCTAssertEqual(restored.isSharpie, original.isSharpie)
            XCTAssertEqual(restored.isHighlighter, original.isHighlighter)
        }

        // BoardStore save/reload round-trip
        try store.saveBoardSync(id: boardId, saveData: save)
        let reloaded = DrawingModel(store: store, userDefaults: testDefaults)
        reloaded.loadBoard(id: boardId)
        XCTAssertEqual(reloaded.strokes.count, 3)
        XCTAssertEqual(reloaded.strokes.map { $0.points.count }, [1, 1, 1])
    }

    func testConcentricRadialHitTesting() {
        let innerSectors = PencilSqueezePaletteView.computeSectors(
            count: 8,
            pinLastToColorSlot: true,
            radius: PencilSqueezePaletteView.ringRadius
        )
        let outerSectors = PencilSqueezePaletteView.computeSectors(
            count: 6,
            pinLastToColorSlot: false,
            radius: PencilSqueezePaletteView.submenuRingRadius
        )

        // Deadzone inside center hub returns nil
        XCTAssertNil(
            PencilSqueezePaletteView.hitTestConcentric(
                dx: 10,
                dy: -10,
                innerSectors: innerSectors,
                outerSectors: outerSectors
            )
        )

        // Mid-inner ring radius hits inner tools ring (top slot = index 0)
        XCTAssertEqual(
            PencilSqueezePaletteView.hitTestConcentric(
                dx: 0,
                dy: -PencilSqueezePaletteView.ringRadius,
                innerSectors: innerSectors,
                outerSectors: outerSectors
            ),
            .inner(0)
        )

        // Outer ring radius hits outer submenu ring (top slot = index 0)
        XCTAssertEqual(
            PencilSqueezePaletteView.hitTestConcentric(
                dx: 0,
                dy: -PencilSqueezePaletteView.submenuRingRadius,
                innerSectors: innerSectors,
                outerSectors: outerSectors
            ),
            .outer(0)
        )

        // Empty outer ring falls back to inner sector
        XCTAssertEqual(
            PencilSqueezePaletteView.hitTestConcentric(
                dx: 0,
                dy: -PencilSqueezePaletteView.submenuRingRadius,
                innerSectors: innerSectors,
                outerSectors: []
            ),
            .inner(0)
        )
    }

    func testCurrentSelectionBoundsRectCoversAllObjectTypes() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.createBoard(name: "SelectionBounds")
        XCTAssertNil(model.currentSelectionBoundsRect)

        // Stroke
        let stroke = Stroke(
            points: [CGPoint(x: 20, y: 30), CGPoint(x: 60, y: 70)],
            color: .black,
            lineWidth: 4,
            isEraser: false
        )
        model.strokes.append(stroke)
        model.selectedStrokeIds = [stroke.id]
        let strokeBounds = model.currentSelectionBoundsRect
        XCTAssertNotNil(strokeBounds)
        XCTAssertTrue(strokeBounds!.contains(CGPoint(x: 20, y: 30)))
        XCTAssertTrue(strokeBounds!.contains(CGPoint(x: 60, y: 70)))

        // Fill
        model.clearSelection()
        let fill = FillShape(
            contours: [[CGPoint(x: 100, y: 100), CGPoint(x: 180, y: 100), CGPoint(x: 180, y: 160), CGPoint(x: 100, y: 160)]],
            color: .blue,
            opacity: 0.4,
            presetIndex: 5
        )
        model.fills.append(fill)
        model.selectedFillIds = [fill.id]
        let fillBounds = model.currentSelectionBoundsRect
        XCTAssertNotNil(fillBounds)
        XCTAssertLessThanOrEqual(fillBounds!.minX, 100)
        XCTAssertGreaterThanOrEqual(fillBounds!.maxX, 180)

        // Shape
        model.clearSelection()
        let shape = CanvasShape(
            kind: .rectangle,
            start: CGPoint(x: 200, y: 40),
            end: CGPoint(x: 300, y: 120),
            color: .red,
            presetIndex: 1,
            lineWidth: 2
        )
        model.shapes.append(shape)
        model.selectedShapeIds = [shape.id]
        let shapeBounds = model.currentSelectionBoundsRect
        XCTAssertNotNil(shapeBounds)
        XCTAssertLessThanOrEqual(shapeBounds!.minX, 200)
        XCTAssertGreaterThanOrEqual(shapeBounds!.maxY, 120)

        // Text label
        model.clearSelection()
        let lbl = TextLabel(text: "Selected Note", position: CGPoint(x: 50, y: 220), fontSize: 20, color: .black)
        model.textLabels.append(lbl)
        model.selectedTextIds = [lbl.id]
        XCTAssertNotNil(model.currentSelectionBoundsRect)

        // Multi-selection spans union of stroke + shape
        model.selectedStrokeIds = [stroke.id]
        model.selectedShapeIds = [shape.id]
        model.selectedTextIds = []
        let multiBounds = model.currentSelectionBoundsRect
        XCTAssertNotNil(multiBounds)
        XCTAssertLessThanOrEqual(multiBounds!.minX, 20)
        XCTAssertGreaterThanOrEqual(multiBounds!.maxX, 300)
    }

    func testRecentsSurviveIOSSandboxContainerRotationAndRejectExternalFiles() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.createBoard(name: "Recent Tissue")
        let boardId = try XCTUnwrap(model.currentBoardId)
        XCTAssertEqual(model.recentFiles.map { $0.deletingPathExtension().lastPathComponent }, [boardId])

        // 1. Simulate iOS app rebuild / update rotating the sandbox container UUID while keeping UserDefaults + files
        let rotatedRoot = tempDir.deletingLastPathComponent()
            .appendingPathComponent("RotatedContainer-\(UUID().uuidString)", isDirectory: true)
        let rotatedLibrary = rotatedRoot
            .appendingPathComponent("Documents", isDirectory: true)
            .appendingPathComponent("com.whiteboard.boards", isDirectory: true)
        try FileManager.default.createDirectory(at: rotatedLibrary, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: rotatedRoot) }

        let indexData = try Data(contentsOf: store.indexURL)
        try indexData.write(to: rotatedLibrary.appendingPathComponent("boards.json"))
        let boardData = try Data(contentsOf: store.boardURL(for: boardId))
        try boardData.write(to: rotatedLibrary.appendingPathComponent("\(boardId).wb"))

        let rotatedStore = BoardStore(baseDirectory: rotatedLibrary)
        let relaunched = DrawingModel(store: rotatedStore, userDefaults: testDefaults)
        XCTAssertEqual(relaunched.recentFiles.map { $0.deletingPathExtension().lastPathComponent }, [boardId])
        XCTAssertEqual(relaunched.recentFiles.first?.path, rotatedStore.boardURL(for: boardId).path)

        // 2. Simulate legacy pre-upgrade UserDefaults (`recentFiles` paths only, no `recentBoardIds`)
        // from a previous iOS container UUID + an unmanaged external `.wb` file path.
        testDefaults.removeObject(forKey: "recentBoardIds")
        let legacyPaths = [
            "/var/mobile/Containers/Data/Application/OLD-UUID/Documents/com.whiteboard.boards/\(boardId).wb",
            "/tmp/NotInTissueBox.wb",
        ]
        testDefaults.set(try JSONEncoder().encode(legacyPaths), forKey: "recentFiles")

        let migrated = DrawingModel(store: rotatedStore, userDefaults: testDefaults)
        XCTAssertEqual(migrated.recentFiles.map { $0.deletingPathExtension().lastPathComponent }, [boardId])
        XCTAssertEqual(migrated.recentFiles.first?.path, rotatedStore.boardURL(for: boardId).path)
        XCTAssertFalse(migrated.recentFiles.contains { $0.lastPathComponent == "NotInTissueBox.wb" })
    }

    func testIntentionalPinchZoomThresholdIgnoresTwoFingerPanJitter() {
        XCTAssertFalse(DrawingModel.isIntentionalPinchZoom(cumulativeScale: 1.0))
        XCTAssertFalse(DrawingModel.isIntentionalPinchZoom(cumulativeScale: 1.02))
        XCTAssertFalse(DrawingModel.isIntentionalPinchZoom(cumulativeScale: 0.97))
        XCTAssertFalse(DrawingModel.isIntentionalPinchZoom(cumulativeScale: 1.05))
        XCTAssertTrue(DrawingModel.isIntentionalPinchZoom(cumulativeScale: 1.07))
        XCTAssertTrue(DrawingModel.isIntentionalPinchZoom(cumulativeScale: 0.93))
    }
}
