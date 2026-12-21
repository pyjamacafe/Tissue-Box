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
        XCTAssertFalse(ToolbarItemID.platformCases.contains(.select))

        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertEqual(model.pinnedToolbarItems, ToolbarItemID.defaultPinned)
        XCTAssertFalse(model.unpinnedToolbarItems.contains(.select))

        // Unified Select remembers the last-used mode (Pointer vs Lasso) across tool switches
        XCTAssertEqual(model.lastSelectionTool, .pointer)
        model.selectTool(.select)
        XCTAssertEqual(model.lastSelectionTool, .select)
        model.selectTool(.pen)
        XCTAssertEqual(model.lastSelectionTool, .select)
        model.selectTool(.pointer)
        XCTAssertEqual(model.lastSelectionTool, .pointer)

        // Legacy persisted .select toolbar items migrate to .pointer without duplicates
        if let legacyData = try? JSONEncoder().encode([ToolbarItemID.pen, .select, .pointer, .eraser]) {
            testDefaults.set(legacyData, forKey: "pinnedToolbarItems")
            let migrated = DrawingModel(store: store, userDefaults: testDefaults)
            XCTAssertEqual(migrated.pinnedToolbarItems, [.pen, .pointer, .eraser])
        }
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

    func testToolPointerShadowPhysicsAndSpritesAndSettingRoundTrip() throws {
        // Supports shadow only for drawing tools, and produces non-empty 2x continuous variable-blur sprites
        for tool in [Tool.pen, .sharpie, .highlighter, .fill, .eraser] {
            XCTAssertTrue(ToolPointerShadowPhysics.supportsShadow(for: tool), "\(tool) should cast shadow")
            for isDark in [false, true] {
                for bucket in [0, ToolPointerShadowPhysics.focusBucketCount - 1] {
                    let img = try XCTUnwrap(
                        ToolPointerShadowSpriteCache.shared.sprite(
                            for: tool,
                            isDarkSurface: isDark,
                            focusBucket: bucket
                        )
                    )
                    XCTAssertEqual(img.width, 416)
                    XCTAssertEqual(img.height, 192)
                    // Verify rendered sprite actually contains visible non-zero alpha pixels
                    var probe = [UInt8](repeating: 0, count: img.width * img.height * 4)
                    let probeCtx = CGContext(
                        data: &probe,
                        width: img.width,
                        height: img.height,
                        bitsPerComponent: 8,
                        bytesPerRow: img.width * 4,
                        space: CGColorSpaceCreateDeviceRGB(),
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
                    )
                    probeCtx?.draw(img, in: CGRect(x: 0, y: 0, width: img.width, height: img.height))
                    var maxAlpha: UInt8 = 0
                    var i = 3
                    while i < probe.count {
                        if probe[i] > maxAlpha { maxAlpha = probe[i] }
                        i += 4
                    }
                    XCTAssertGreaterThan(maxAlpha, 20, "\(tool) dark=\(isDark) bucket=\(bucket) sprite should not be blank")
                }
            }
        }
        for tool in [Tool.pointer, .select, .shape, .text] {
            XCTAssertFalse(ToolPointerShadowPhysics.supportsShadow(for: tool), "\(tool) should not cast shadow")
            XCTAssertNil(ToolPointerShadowSpriteCache.shared.sprite(for: tool, isDarkSurface: false))
        }

        // Elongates when tilted flat vs vertical
        let flat = ToolPointerShadowPhysics.computeLayout(
            tipPoint: CGPoint(x: 100, y: 120),
            azimuthAngle: 0.68,
            altitudeAngle: 0.35,
            zOffset: 0.0
        )
        let upright = ToolPointerShadowPhysics.computeLayout(
            tipPoint: CGPoint(x: 100, y: 120),
            azimuthAngle: 0.68,
            altitudeAngle: 1.40,
            zOffset: 0.0
        )
        XCTAssertGreaterThan(flat.scaleX, upright.scaleX)

        // Tightens contact offset and boosts opacity as pencil nears glass
        let hovering = ToolPointerShadowPhysics.computeLayout(
            tipPoint: CGPoint(x: 100, y: 120),
            azimuthAngle: 0.68,
            altitudeAngle: 0.72,
            zOffset: 0.9
        )
        let touching = ToolPointerShadowPhysics.computeLayout(
            tipPoint: CGPoint(x: 100, y: 120),
            azimuthAngle: 0.68,
            altitudeAngle: 0.72,
            zOffset: 0.0
        )
        XCTAssertEqual(touching.position, CGPoint(x: 100, y: 120))
        XCTAssertGreaterThan(hypot(hovering.position.x - 100, hovering.position.y - 120), 1.0)
        XCTAssertGreaterThan(touching.opacity, hovering.opacity)
        // Single-layer focus bucket transitions smoothly from sharp touchdown (0) to soft elevated hover (3)
        XCTAssertEqual(touching.focusBucket, 0)
        XCTAssertEqual(hovering.focusBucket, ToolPointerShadowPhysics.focusBucketCount - 1)

        // Default false and round-trips via portable settings JSON
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertFalse(model.appSettings.showToolPointerShadow)
        model.appSettings.showToolPointerShadow = true
        let exported = try model.exportSettingsData()
        let suiteName = "ShadowTest-\(UUID().uuidString)"
        let destDefaults = UserDefaults(suiteName: suiteName)!
        defer { destDefaults.removePersistentDomain(forName: suiteName) }
        let dest = DrawingModel(store: store, userDefaults: destDefaults)
        try dest.importSettingsData(exported)
        XCTAssertTrue(dest.appSettings.showToolPointerShadow)
    }

    func testHighlighterRendersBehindPenAndSharpieAndSharpieCoreIsOpaque() throws {
        let width = 80
        let height = 80
        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!

        func makeRGBA() -> (CGContext, UnsafeMutablePointer<UInt8>) {
            let bytesPerRow = width * 4
            let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: bytesPerRow * height)
            buffer.initialize(repeating: 0, count: bytesPerRow * height)
            let ctx = CGContext(
                data: buffer,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: bytesPerRow,
                space: colorSpace,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            )!
            return (ctx, buffer)
        }

        func pixel(at x: Int, _ y: Int, in buffer: UnsafeMutablePointer<UInt8>) -> (r: UInt8, g: UInt8, b: UInt8, a: UInt8) {
            // CoreGraphics bitmap row 0 corresponds to the top (max Y) when no flip CTM is applied.
            let o = ((height - 1 - y) * width + x) * 4
            return (buffer[o], buffer[o + 1], buffer[o + 2], buffer[o + 3])
        }

        // 1. Highlighter drawn AFTER pen & sharpie (higher explicit zOrder) must still render behind both.
        do {
            let (ctx, buf) = makeRGBA()
            defer { buf.deallocate() }
            ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))

            var pen = Stroke(
                points: [CGPoint(x: 10, y: 40), CGPoint(x: 70, y: 40)],
                color: Color(red: 0, green: 0, blue: 1),
                lineWidth: 10,
                isEraser: false,
                presetIndex: 0
            )
            pen.zOrder = 1

            var sharpie = Stroke(
                points: [CGPoint(x: 10, y: 20), CGPoint(x: 70, y: 20)],
                color: Color(red: 1, green: 0, blue: 0),
                lineWidth: 10,
                isEraser: false,
                isSharpie: true
            )
            sharpie.zOrder = 2

            var highlighter = Stroke(
                points: [CGPoint(x: 40, y: 5), CGPoint(x: 40, y: 75)],
                color: Color(red: 1, green: 1, blue: 0).opacity(0.6),
                lineWidth: 26,
                isEraser: false,
                isHighlighter: true
            )
            highlighter.zOrder = 10

            StrokeRenderer.drawCanvasItemsInZOrder(
                in: ctx,
                strokes: [pen, sharpie, highlighter],
                placedImages: [],
                penPresets: [Color(red: 0, green: 0, blue: 1)],
                sharpiePresets: [Color(red: 1, green: 0, blue: 0)],
                highlighterPresets: [Color(red: 1, green: 1, blue: 0)],
                isDarkMode: false
            )

            // Intersection with blue pen must remain pure blue (highlighter underneath).
            let penPx = pixel(at: 40, 40, in: buf)
            XCTAssertLessThan(Int(penPx.r), 20)
            XCTAssertLessThan(Int(penPx.g), 20)
            XCTAssertGreaterThan(Int(penPx.b), 235)

            // Intersection with sharpie core must remain solid opaque white (not tinted yellow).
            let sharpieCorePx = pixel(at: 40, 20, in: buf)
            XCTAssertEqual(sharpieCorePx.r, 255)
            XCTAssertEqual(sharpieCorePx.g, 255)
            XCTAssertEqual(sharpieCorePx.b, 255)
            XCTAssertEqual(sharpieCorePx.a, 255)

            // Uncovered highlighter region must be visibly yellow.
            let hlPx = pixel(at: 40, 65, in: buf)
            XCTAssertGreaterThan(Int(hlPx.r), 235)
            XCTAssertGreaterThan(Int(hlPx.g), 235)
            XCTAssertLessThan(Int(hlPx.b), 140)
        }

        // 2. Sharpie core is opaque white in Light & Original PDF, and opaque black in Dark & Smart-Invert PDF.
        let cases: [(dark: Bool, pdf: PDFPageAppearance?, expected: UInt8)] = [
            (false, nil, 255),
            (true, nil, 0),
            (false, .original, 255),
            (true, .smartInvert, 0),
        ]
        for c in cases {
            let (ctx, buf) = makeRGBA()
            defer { buf.deallocate() }
            // Paint a contrasting background so any transparency in the sharpie core leaks through.
            ctx.setFillColor(CGColor(red: 0.1, green: 0.8, blue: 0.2, alpha: 1))
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))

            let sharpie = Stroke(
                points: [CGPoint(x: 10, y: 40), CGPoint(x: 70, y: 40)],
                color: Color(red: 1, green: 0, blue: 0),
                lineWidth: 12,
                isEraser: false,
                isSharpie: true
            )
            StrokeRenderer.drawStroke(
                sharpie,
                in: ctx,
                penPresets: [],
                sharpiePresets: [Color(red: 1, green: 0, blue: 0)],
                isDarkMode: c.dark,
                pdfPageAppearance: c.pdf
            )

            let center = pixel(at: 40, 40, in: buf)
            XCTAssertEqual(center.r, c.expected)
            XCTAssertEqual(center.g, c.expected)
            XCTAssertEqual(center.b, c.expected)
            XCTAssertEqual(center.a, 255)
        }
    }

    func testShapeDetectionToggleGatesSnapAndPersists() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.createBoard(name: "ShapeDetectToggle")
        XCTAssertTrue(model.appSettings.enableShapeDetection)

        // Straight line points that normally snap via Draw & Hold
        let linePts = (0...12).map { i in CGPoint(x: 20 + Double(i) * 10, y: 100) }
        model.currentTool = .pen
        model.beginStroke(at: linePts[0], isEraser: false)
        for p in linePts.dropFirst() { model.addPoint(p) }
        XCTAssertTrue(model.snapCurrentStrokeToShape())
        model.endStroke()

        // Disabling shape detection prevents snapping
        model.appSettings.enableShapeDetection = false
        model.beginStroke(at: linePts[0], isEraser: false)
        for p in linePts.dropFirst() { model.addPoint(p) }
        XCTAssertFalse(model.snapCurrentStrokeToShape())
        model.endStroke()

        // Round-trips via portable settings JSON
        let exported = try model.exportSettingsData()
        let suiteName = "ShapeDetect-\(UUID().uuidString)"
        let destDefaults = UserDefaults(suiteName: suiteName)!
        defer { destDefaults.removePersistentDomain(forName: suiteName) }
        let dest = DrawingModel(store: store, userDefaults: destDefaults)
        XCTAssertTrue(dest.appSettings.enableShapeDetection)
        try dest.importSettingsData(exported)
        XCTAssertFalse(dest.appSettings.enableShapeDetection)
    }

    func testToolbarEdgeTuckEvaluation() {
        let container = CGSize(width: 1000, height: 700)

        // Pushing into current docked edge arms tuck on that edge
        XCTAssertEqual(
            DrawingModel.evaluateToolbarEdgeTuck(dockEdge: .top, translation: CGSize(width: 0, height: -30), pointerLocation: CGPoint(x: 500, y: 10), containerSize: container),
            .top
        )
        XCTAssertEqual(
            DrawingModel.evaluateToolbarEdgeTuck(dockEdge: .bottom, translation: CGSize(width: 0, height: 32), pointerLocation: CGPoint(x: 500, y: 690), containerSize: container),
            .bottom
        )
        XCTAssertEqual(
            DrawingModel.evaluateToolbarEdgeTuck(dockEdge: .left, translation: CGSize(width: -30, height: 0), pointerLocation: CGPoint(x: 10, y: 350), containerSize: container),
            .left
        )
        XCTAssertEqual(
            DrawingModel.evaluateToolbarEdgeTuck(dockEdge: .right, translation: CGSize(width: 30, height: 0), pointerLocation: CGPoint(x: 990, y: 350), containerSize: container),
            .right
        )

        // Dragging to another edge arms tuck on that target edge
        XCTAssertEqual(
            DrawingModel.evaluateToolbarEdgeTuck(dockEdge: .top, translation: CGSize(width: -400, height: 200), pointerLocation: CGPoint(x: 8, y: 240), containerSize: container),
            .left
        )

        // Small / mid-canvas drag returns nil (springs back)
        XCTAssertNil(
            DrawingModel.evaluateToolbarEdgeTuck(dockEdge: .top, translation: CGSize(width: 12, height: -10), pointerLocation: CGPoint(x: 500, y: 40), containerSize: container)
        )
        XCTAssertNil(
            DrawingModel.evaluateToolbarEdgeTuck(dockEdge: .top, translation: CGSize(width: 40, height: 120), pointerLocation: CGPoint(x: 540, y: 160), containerSize: container)
        )
    }

    func testShapeFillGroupsAndMovesTogetherWithBoundary() {
        // (a) Drawn fill with outline groups fill + outline and moves both together
        do {
            let model = DrawingModel(store: store, userDefaults: testDefaults)
            model.createBoard(name: "FillDrawGroup")
            model.fillSettings.drawOutline = true
            model.beginFillDraw(at: CGPoint(x: 100, y: 100))
            model.addFillDrawPoint(CGPoint(x: 200, y: 100))
            model.addFillDrawPoint(CGPoint(x: 200, y: 200))
            model.addFillDrawPoint(CGPoint(x: 100, y: 200))
            model.addFillDrawPoint(CGPoint(x: 100, y: 105))
            XCTAssertTrue(model.endFillDraw(scale: 1.0))
            XCTAssertEqual(model.fills.count, 1)
            XCTAssertEqual(model.strokes.count, 1)
            XCTAssertNotNil(model.fills[0].groupId)
            XCTAssertEqual(model.fills[0].groupId, model.strokes[0].groupId)

            // Tapping inside the fill selects both fill and outline
            model.currentTool = .pointer
            XCTAssertTrue(model.selectElement(at: CGPoint(x: 150, y: 150), scale: 1.0))
            XCTAssertEqual(model.selectedFillIds.count, 1)
            XCTAssertEqual(model.selectedStrokeIds.count, 1)

            // Moving shifts both fill and outline together
            model.beginMove(at: CGPoint(x: 150, y: 150), scale: 1.0)
            model.moveSelected(by: CGSize(width: 30, height: 20))
            model.commitMove()
            XCTAssertEqual(model.fills[0].boundingBox().minX, 130, accuracy: 2.0)
            XCTAssertEqual(model.strokes[0].points.map(\.x).min() ?? 0, 130, accuracy: 2.0)
        }

        // (b) Flood fill inside unfilled CanvasShape rectangle groups, moves, and resizes together
        do {
            let model = DrawingModel(store: store, userDefaults: testDefaults)
            model.createBoard(name: "CanvasShapeFillGroup")
            let rect = CanvasShape(
                kind: .rectangle,
                start: CGPoint(x: 80, y: 80),
                end: CGPoint(x: 200, y: 160),
                color: .black,
                lineWidth: 3,
                isFilled: false
            )
            model.shapes.append(rect)
            XCTAssertTrue(model.floodFill(at: CGPoint(x: 140, y: 120)))
            XCTAssertEqual(model.fills.count, 1)
            XCTAssertNotNil(model.fills[0].groupId)
            XCTAssertEqual(model.fills[0].groupId, model.shapes[0].groupId)

            // Selecting the rectangle boundary selects both rectangle + fill
            model.currentTool = .pointer
            XCTAssertTrue(model.selectElement(at: CGPoint(x: 140, y: 80), scale: 1.0))
            XCTAssertEqual(model.selectedShapeIds, [rect.id])
            XCTAssertEqual(model.selectedFillIds, [model.fills[0].id])
            XCTAssertNotNil(model.selectedSingleShape)

            // Moving moves both together
            let oldFillMidX = model.fills[0].boundingBox().midX
            model.beginMove(at: CGPoint(x: 140, y: 120), scale: 1.0)
            model.moveSelected(by: CGSize(width: 40, height: 15))
            model.commitMove()
            XCTAssertEqual(model.shapes[0].cgStart.x, 120, accuracy: 1.0)
            XCTAssertEqual(model.fills[0].boundingBox().midX, oldFillMidX + 40, accuracy: 1.5)

            // Resizing shape scales grouped fill in lockstep
            let oldFillW = model.fills[0].boundingBox().width
            model.beginMove(at: CGPoint(x: 240, y: 175), scale: 1.0)
            model.moveSelected(by: CGSize(width: 60, height: 0), scale: 1.0)
            model.commitMove()
            XCTAssertGreaterThan(model.shapes[0].rect.width, 175)
            XCTAssertGreaterThan(model.fills[0].boundingBox().width, oldFillW * 1.35)
        }

        // (c) Flood fill inside closed pen stroke still groups even after groupId is cleared (binary .wb fallback)
        do {
            let model = DrawingModel(store: store, userDefaults: testDefaults)
            model.createBoard(name: "StrokeFillFallback")
            let boxStroke = Stroke(
                points: [
                    CGPoint(x: 50, y: 50),
                    CGPoint(x: 170, y: 50),
                    CGPoint(x: 170, y: 150),
                    CGPoint(x: 50, y: 150),
                    CGPoint(x: 50, y: 50),
                ],
                color: .black,
                lineWidth: 3,
                isEraser: false
            )
            model.strokes.append(boxStroke)
            XCTAssertTrue(model.floodFill(at: CGPoint(x: 110, y: 100)))
            XCTAssertEqual(model.fills.count, 1)
            XCTAssertEqual(model.fills[0].groupId, model.strokes[0].groupId)

            // Simulate binary .wb reload where groupId is nil
            model.strokes[0].groupId = nil
            model.fills[0].groupId = nil
            model.clearSelection()
            model.currentTool = .pointer
            XCTAssertTrue(model.selectElement(at: CGPoint(x: 110, y: 100), scale: 1.0))
            XCTAssertEqual(model.selectedFillIds, [model.fills[0].id])
            XCTAssertEqual(model.selectedStrokeIds, [boxStroke.id])

            model.beginMove(at: CGPoint(x: 110, y: 100), scale: 1.0)
            model.moveSelected(by: CGSize(width: 25, height: 35))
            model.commitMove()
            XCTAssertEqual(model.fills[0].boundingBox().minX, 75, accuracy: 6.0)
            XCTAssertEqual(model.strokes[0].points.map(\.x).min() ?? 0, 75, accuracy: 2.0)
        }
    }

    func testCanvasBackgroundSizeDefaultsClampsDecodesAndRoundTrips() throws {
        XCTAssertEqual(AppSettings().canvasBackgroundSize, 30)
        XCTAssertEqual(AppSettings.clampedCanvasBackgroundSize(5), 16)
        XCTAssertEqual(AppSettings.clampedCanvasBackgroundSize(200), 80)
        XCTAssertEqual(AppSettings.clampedCanvasBackgroundSize(.nan), 30)
        XCTAssertEqual(AppSettings.clampedCanvasBackgroundSize(.infinity), 30)

        // Decoding legacy JSON without canvasBackgroundSize falls back to default 30
        let legacyDecoded = try JSONDecoder().decode(AppSettings.self, from: Data("{}".utf8))
        XCTAssertEqual(legacyDecoded.canvasBackgroundSize, 30)

        // Decoding out-of-range value clamps to [16, 80]
        let clampedDecoded = try JSONDecoder().decode(
            AppSettings.self,
            from: Data(#"{"canvasBackgroundSize":120}"#.utf8)
        )
        XCTAssertEqual(clampedDecoded.canvasBackgroundSize, 80)

        // Portable settings export/import round-trips custom size
        let src = DrawingModel(store: store, userDefaults: testDefaults)
        src.appSettings.canvasBackgroundSize = 56
        let data = try src.exportSettingsData()
        let suiteName = "BgSizeTest-\(UUID().uuidString)"
        let destDefaults = UserDefaults(suiteName: suiteName)!
        defer { destDefaults.removePersistentDomain(forName: suiteName) }
        let dest = DrawingModel(store: store, userDefaults: destDefaults)
        XCTAssertEqual(dest.appSettings.canvasBackgroundSize, 30)
        try dest.importSettingsData(data)
        XCTAssertEqual(dest.appSettings.canvasBackgroundSize, 56)
    }
}
