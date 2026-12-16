import Foundation
import XCTest
@testable import Whiteboard

@MainActor
final class TabbedSidebarTests: XCTestCase {

    private var tempDir: URL!
    private var store: BoardStore!
    private var defaultsSuiteName: String!
    private var testDefaults: UserDefaults!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TabbedSidebarTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        store = BoardStore(baseDirectory: tempDir)
        defaultsSuiteName = "com.whiteboard.tabbedtests.\(UUID().uuidString)"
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

    func testSidebarWidthClamping() {
        XCTAssertEqual(TabbedSidebarSpec.clampedWidth(100), TabbedSidebarSpec.minWidth)
        XCTAssertEqual(TabbedSidebarSpec.clampedWidth(900), TabbedSidebarSpec.maxWidth)
        XCTAssertEqual(TabbedSidebarSpec.clampedWidth(284.4), 284)
        XCTAssertEqual(TabbedSidebarSpec.clampedWidth(.nan), CGFloat(TabbedSidebarSpec.defaultWidth))
    }

    func testCollapsedKeysEncodeDecodeDefaults() {
        XCTAssertEqual(
            TabbedSidebarSpec.decodeCollapsedKeys(from: ""),
            [TabbedSidebarSpec.trashGroupKey]
        )
        XCTAssertEqual(
            TabbedSidebarSpec.decodeCollapsedKeys(from: "not-json"),
            [TabbedSidebarSpec.trashGroupKey]
        )

        let keys: Set<String> = ["folder-a", TabbedSidebarSpec.recentsGroupKey, TabbedSidebarSpec.trashGroupKey]
        let encoded = TabbedSidebarSpec.encodeCollapsedKeys(keys)
        XCTAssertEqual(TabbedSidebarSpec.decodeCollapsedKeys(from: encoded), keys)
    }

    func testBuildFolderSectionsGroupsIncludesEmptyAndUnfiledAndFiltersSearch() {
        let now = Date()
        let b1 = BoardMeta(id: "b1", name: "Architecture Notes", created: now, modified: now, isMarkdown: true)
        let b2 = BoardMeta(id: "b2", name: "Wireframe Sketch", created: now, modified: now.addingTimeInterval(-60))
        let b3 = BoardMeta(id: "b3", name: "Spec Document", created: now, modified: now.addingTimeInterval(-120), pdfPageCount: 12)
        let b4 = BoardMeta(id: "b4", name: "Loose Napkin", created: now, modified: now.addingTimeInterval(-180), isPinned: true)

        let fWork = BoardFolder(id: "f1", name: "Work", boardIds: ["b1", "b3"])
        let fEmpty = BoardFolder(id: "f2", name: "Archive", boardIds: [])

        let full = TabbedSidebarSpec.buildFolderSections(
            boards: [b1, b2, b3, b4],
            folders: [fWork, fEmpty],
            searchQuery: "",
            sortMode: .name,
            ascending: true
        )

        XCTAssertEqual(full.folders.map(\.name), ["Archive", "Work"])
        XCTAssertTrue(full.folders[0].boards.isEmpty)
        XCTAssertEqual(full.folders[1].boards.map(\.id), ["b1", "b3"])
        // Pinned items sort first inside Unfiled
        XCTAssertEqual(full.unfiled.boards.map(\.id), ["b4", "b2"])

        // Search hides non-matching empty folders and filters across titles & kind labels
        let pdfSearch = TabbedSidebarSpec.buildFolderSections(
            boards: [b1, b2, b3, b4],
            folders: [fWork, fEmpty],
            searchQuery: "pdf",
            sortMode: .modified,
            ascending: false
        )
        XCTAssertEqual(pdfSearch.folders.map(\.id), ["f1"])
        XCTAssertEqual(pdfSearch.folders[0].boards.map(\.id), ["b3"])
        XCTAssertTrue(pdfSearch.unfiled.boards.isEmpty)
    }

    func testBuildRecentBoardsStrictlyIncludesOnlyRecentlyOpenedLibraryBoards() {
        let now = Date()
        let b1 = BoardMeta(id: "b1", name: "Old But Opened", created: now, modified: now.addingTimeInterval(-1000))
        let b2 = BoardMeta(id: "b2", name: "Newest Modified But Unopened", created: now, modified: now)
        let b3 = BoardMeta(id: "b3", name: "Opened Second", created: now, modified: now.addingTimeInterval(-100))

        let urls = [
            URL(fileURLWithPath: "/tmp/b1.wb"),
            URL(fileURLWithPath: "/tmp/b1.wb"),
            URL(fileURLWithPath: "/tmp/missing.wb"),
            URL(fileURLWithPath: "/tmp/b3.wb")
        ]
        let recents = TabbedSidebarSpec.buildRecentBoards(boards: [b1, b2, b3], recentFileURLs: urls, limit: 10)
        // Must NOT backfill unopened board b2 or include missing/unmanaged URLs
        XCTAssertEqual(recents.map(\.id), ["b1", "b3"])
    }

    func testTabbedSidebarVisibilityPersistsAndCloseBoardBehavior() {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertTrue(model.isTabbedSidebarVisible)

        model.toggleTabbedSidebar()
        XCTAssertFalse(model.isTabbedSidebarVisible)

        let secondModel = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertFalse(secondModel.isTabbedSidebarVisible)

        // In tabbed mode with hidden sidebar, closeBoard reveals the sidebar instead of leaving the active note
        let boardId = model.createQuickBoard()
        model.isTabbedModeActive = true
        model.showWelcome = false
        model.closeBoard()
        XCTAssertTrue(model.isTabbedSidebarVisible)
        XCTAssertEqual(model.currentBoardId, boardId)
        XCTAssertFalse(model.showWelcome)

        // With sidebar already visible, closeBoard clears the right-pane selection
        model.closeBoard()
        XCTAssertNil(model.currentBoardId)
        XCTAssertTrue(model.showWelcome)

        // Dedicated window delegates close to hook when provided
        var closedDedicatedWindow = false
        model.isTabbedModeActive = false
        model.isDedicatedWindow = true
        model.showWelcome = false
        model.onRequestCloseDedicatedWindow = {
            closedDedicatedWindow = true
            return true
        }
        model.closeBoard()
        XCTAssertTrue(closedDedicatedWindow)
        XCTAssertTrue(model.isDedicatedWindow)
    }

    func testCrossWindowBoardContentSyncReloadsSiblingModel() {
        let windowA = DrawingModel(store: store, userDefaults: testDefaults)
        let windowB = DrawingModel(store: store, userDefaults: testDefaults)

        let mdId = windowA.createNewMarkdownBoard()
        windowA.showWelcome = false
        windowB.loadBoards()
        windowB.loadBoard(id: mdId)
        windowB.showWelcome = false

        windowA.updateMarkdownDocument { $0.source = "# Updated in Window A\n\nSynced content." }
        windowA.flushAutoSave(drainBackgroundQueue: true)

        XCTAssertEqual(windowB.markdownDocument?.source, "# Updated in Window A\n\nSynced content.")
    }

    func testTabbedSwipeActionResolutionAndSettingsRoundTrip() throws {
        // Deduplication, `.none` omission, and outer-edge ordering
        XCTAssertEqual(
            TabbedSwipeSpec.resolveActions(side: .trailing, primary: .trash, secondary: .rename),
            [.rename, .trash]
        )
        XCTAssertEqual(
            TabbedSwipeSpec.resolveActions(side: .leading, primary: .pin, secondary: .openWindow),
            [.pin, .openWindow]
        )
        XCTAssertEqual(
            TabbedSwipeSpec.resolveActions(side: .trailing, primary: .trash, secondary: .trash),
            [.trash]
        )
        XCTAssertEqual(
            TabbedSwipeSpec.resolveActions(side: .leading, primary: .none, secondary: .none),
            []
        )

        // Physical finger direction under natural scrolling vs classic scrolling
        XCTAssertEqual(TabbedSwipeSpec.fingerDeltaX(scrollingDeltaX: -12, isDirectionInvertedFromDevice: true), -12)
        XCTAssertEqual(TabbedSwipeSpec.fingerDeltaX(scrollingDeltaX: 12, isDirectionInvertedFromDevice: false), -12)
        XCTAssertEqual(TabbedSwipeSpec.fingerDeltaX(scrollingDeltaX: 10, isDirectionInvertedFromDevice: true), 10)
        XCTAssertEqual(TabbedSwipeSpec.fingerDeltaX(scrollingDeltaX: -10, isDirectionInvertedFromDevice: false), 10)

        // Defaults + portable settings JSON round-trip
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertEqual(model.appSettings.tabbedSwipeLeftAction, .trash)
        XCTAssertEqual(model.appSettings.tabbedSwipeLeftSecondaryAction, .none)
        XCTAssertEqual(model.appSettings.tabbedSwipeRightAction, .pin)
        XCTAssertEqual(model.appSettings.tabbedSwipeRightSecondaryAction, .none)

        model.appSettings.tabbedSwipeLeftAction = .exportPDF
        model.appSettings.tabbedSwipeLeftSecondaryAction = .rename
        model.appSettings.tabbedSwipeRightAction = .moveToFolder
        model.appSettings.tabbedSwipeRightSecondaryAction = .openWindow
        let exported = try XCTUnwrap(model.exportSettingsData())

        let restored = DrawingModel(store: store, userDefaults: testDefaults)
        restored.appSettings.tabbedSwipeLeftAction = .none
        restored.appSettings.tabbedSwipeRightAction = .none
        try restored.importSettingsData(exported)
        XCTAssertEqual(restored.appSettings.tabbedSwipeLeftAction, .exportPDF)
        XCTAssertEqual(restored.appSettings.tabbedSwipeLeftSecondaryAction, .rename)
        XCTAssertEqual(restored.appSettings.tabbedSwipeRightAction, .moveToFolder)
        XCTAssertEqual(restored.appSettings.tabbedSwipeRightSecondaryAction, .openWindow)
    }

    func testTabbedSwipeHorizontalIntentDeadzoneAndVerticalRejection() {
        // Light incidental trackpad brushing under 8pt deadzone stays undecided
        XCTAssertEqual(
            TabbedSwipeSpec.evaluateAxisIntent(
                accumX: 6,
                accumY: 0,
                leadingActionCount: 1,
                trailingActionCount: 1
            ),
            .undecided
        )
        XCTAssertEqual(
            TabbedSwipeSpec.evaluateAxisIntent(
                accumX: -7.9,
                accumY: 1,
                leadingActionCount: 1,
                trailingActionCount: 1
            ),
            .undecided
        )

        // Vertical and slightly-diagonal vertical scrolling lock vertical and reject horizontal translation
        XCTAssertEqual(
            TabbedSwipeSpec.evaluateAxisIntent(
                accumX: 2,
                accumY: 8,
                leadingActionCount: 1,
                trailingActionCount: 1
            ),
            .vertical
        )
        XCTAssertEqual(
            TabbedSwipeSpec.evaluateAxisIntent(
                accumX: 14,
                accumY: 10,
                leadingActionCount: 1,
                trailingActionCount: 1
            ),
            .vertical
        )

        // Deliberate horizontal swipe past 8pt deadzone with 1.75x horizontal dominance unlocks excess only
        XCTAssertEqual(
            TabbedSwipeSpec.evaluateAxisIntent(
                accumX: -14,
                accumY: 2,
                leadingActionCount: 1,
                trailingActionCount: 1
            ),
            .horizontal(initialExcessX: -6)
        )
        XCTAssertEqual(
            TabbedSwipeSpec.evaluateAxisIntent(
                accumX: 16,
                accumY: 3,
                leadingActionCount: 1,
                trailingActionCount: 1
            ),
            .horizontal(initialExcessX: 8)
        )

        // Swiping toward a side with zero configured actions from rest is rejected
        XCTAssertEqual(
            TabbedSwipeSpec.evaluateAxisIntent(
                accumX: 22,
                accumY: 0,
                leadingActionCount: 0,
                trailingActionCount: 1
            ),
            .vertical
        )

        // Swiping an already-open trailing row back right to close it is allowed even when leading has 0 actions
        XCTAssertEqual(
            TabbedSwipeSpec.evaluateAxisIntent(
                accumX: 14,
                accumY: 0,
                leadingActionCount: 0,
                trailingActionCount: 1,
                baseOffset: -64
            ),
            .horizontal(initialExcessX: 6)
        )
    }

    func testTabbedSwipeAppleMailThreeStagePhysicsAndHysteresis() {
        // 0-action sides resist completely at 0
        XCTAssertEqual(
            TabbedSwipeSpec.appleMailOffset(
                baseOffset: 0,
                rawDragX: 80,
                initialSide: .leading,
                leadingActionCount: 0,
                trailingActionCount: 1
            ),
            0
        )

        // Exact 1:1 finger tracking inside [0, trayWidth]
        let singleTrayW = TabbedSwipeSpec.trayWidth(actionCount: 1)
        let dualTrayW = TabbedSwipeSpec.trayWidth(actionCount: 2)
        XCTAssertEqual(singleTrayW, 64)
        XCTAssertEqual(dualTrayW, 128)
        XCTAssertEqual(
            TabbedSwipeSpec.appleMailOffset(
                baseOffset: 0,
                rawDragX: -40,
                initialSide: .trailing,
                leadingActionCount: 1,
                trailingActionCount: 1
            ),
            -40
        )
        XCTAssertEqual(
            TabbedSwipeSpec.appleMailOffset(
                baseOffset: 0,
                rawDragX: -64,
                initialSide: .trailing,
                leadingActionCount: 1,
                trailingActionCount: 1
            ),
            -64
        )

        // Beyond trayWidth applies progressive Apple rubber-band resistance
        let mildOver = TabbedSwipeSpec.appleMailOffset(
            baseOffset: 0,
            rawDragX: -120,
            initialSide: .trailing,
            leadingActionCount: 1,
            trailingActionCount: 1,
            rowWidth: 240
        )
        XCTAssertLessThan(mildOver, -64)
        XCTAssertGreaterThan(mildOver, -120)

        // Closing an open row stops cleanly at 0 without crossing into the opposite side
        let closedClamp = TabbedSwipeSpec.appleMailOffset(
            baseOffset: -64,
            rawDragX: 150,
            initialSide: .trailing,
            leadingActionCount: 1,
            trailingActionCount: 1
        )
        XCTAssertEqual(closedClamp, 0)

        // Stage 1: Short nudge without brisk flick snaps closed
        XCTAssertEqual(
            TabbedSwipeSpec.resolveRelease(
                visualOffset: -20,
                velocityX: -40,
                fullSwipeArmedSide: nil,
                leadingActionCount: 1,
                trailingActionCount: 1
            ),
            .closed
        )

        // Stage 2: Partial swipe past 42% of trayWidth (or brisk flick) snaps OPEN to ±trayWidth
        XCTAssertEqual(
            TabbedSwipeSpec.resolveRelease(
                visualOffset: -30,
                velocityX: 0,
                fullSwipeArmedSide: nil,
                leadingActionCount: 1,
                trailingActionCount: 1
            ),
            .open(side: .trailing, targetOffset: -64)
        )
        XCTAssertEqual(
            TabbedSwipeSpec.resolveRelease(
                visualOffset: 36,
                velocityX: 260,
                fullSwipeArmedSide: nil,
                leadingActionCount: 2,
                trailingActionCount: 1
            ),
            .open(side: .leading, targetOffset: 128)
        )

        // Stage 3: Full-swipe threshold + hysteresis + primary action commit (velocity alone never commits)
        let fullThresh = TabbedSwipeSpec.fullSwipeThreshold(trayWidth: 64, rowWidth: 240)
        XCTAssertNil(
            TabbedSwipeSpec.resolveFullSwipeArmed(
                visualOffset: -(fullThresh - 1),
                currentlyArmed: nil,
                leadingActionCount: 1,
                trailingActionCount: 1,
                rowWidth: 240
            )
        )
        XCTAssertEqual(
            TabbedSwipeSpec.resolveFullSwipeArmed(
                visualOffset: -fullThresh,
                currentlyArmed: nil,
                leadingActionCount: 1,
                trailingActionCount: 1,
                rowWidth: 240
            ),
            .trailing
        )
        // Hysteresis keeps it armed down to (threshold - 14), then disarms below that
        XCTAssertEqual(
            TabbedSwipeSpec.resolveFullSwipeArmed(
                visualOffset: -(fullThresh - 10),
                currentlyArmed: .trailing,
                leadingActionCount: 1,
                trailingActionCount: 1,
                rowWidth: 240
            ),
            .trailing
        )
        XCTAssertNil(
            TabbedSwipeSpec.resolveFullSwipeArmed(
                visualOffset: -(fullThresh - 16),
                currentlyArmed: .trailing,
                leadingActionCount: 1,
                trailingActionCount: 1,
                rowWidth: 240
            )
        )

        // Velocity alone never triggers commitPrimary when not armed
        XCTAssertEqual(
            TabbedSwipeSpec.resolveRelease(
                visualOffset: -80,
                velocityX: -1200,
                fullSwipeArmedSide: nil,
                leadingActionCount: 1,
                trailingActionCount: 1
            ),
            .open(side: .trailing, targetOffset: -64)
        )
        XCTAssertEqual(
            TabbedSwipeSpec.resolveRelease(
                visualOffset: -(fullThresh + 5),
                velocityX: 0,
                fullSwipeArmedSide: .trailing,
                leadingActionCount: 1,
                trailingActionCount: 1
            ),
            .commitPrimary(side: .trailing)
        )

        // Primary action resolution for full swipe
        let leadingActions = TabbedSwipeSpec.resolveActions(side: .leading, primary: .pin, secondary: .openWindow)
        let trailingActions = TabbedSwipeSpec.resolveActions(side: .trailing, primary: .trash, secondary: .rename)
        XCTAssertEqual(
            TabbedSwipeSpec.primaryAction(for: .leading, leadingActions: leadingActions, trailingActions: trailingActions),
            .pin
        )
        XCTAssertEqual(
            TabbedSwipeSpec.primaryAction(for: .trailing, leadingActions: leadingActions, trailingActions: trailingActions),
            .trash
        )
    }

    func testTabbedSwipeSingleRowIsolationAndResetOnTabSelectionChange() {
        var session = TabbedSwipeSessionState()

        // Swipe starts on row A: deliberate partial swipe opens to -64 without committing action
        XCTAssertNil(session.begin(rowKey: "recents::b1", baseOffset: 0, rowWidth: 240))
        let moveA = session.processDelta(dx: -48, dy: 0, dt: 0.05, leadingActionCount: 1, trailingActionCount: 1)
        guard case .moved(let movedKeyA, let offsetA, let armedA) = moveA else {
            return XCTFail("Expected horizontal move on row A")
        }
        XCTAssertEqual(movedKeyA, "recents::b1")
        XCTAssertEqual(offsetA, -40)
        XCTAssertNil(armedA)

        let openOutcome = session.endGesture(leadingActionCount: 1, trailingActionCount: 1)
        XCTAssertEqual(openOutcome.affectedRowKey, "recents::b1")
        XCTAssertEqual(openOutcome.releaseOutcome, .open(side: .trailing, targetOffset: -64))

        // Starting a gesture on row B interrupts row A and isolates deltas strictly to row B
        _ = session.begin(rowKey: "recents::b1", baseOffset: -64, rowWidth: 240)
        _ = session.processDelta(dx: -16, dy: 0, leadingActionCount: 1, trailingActionCount: 1)
        let interrupted = session.begin(rowKey: "folder::b2", baseOffset: 0, rowWidth: 240)
        XCTAssertEqual(interrupted, "recents::b1")
        XCTAssertEqual(session.activeRowKey, "folder::b2")
        XCTAssertEqual(session.visualOffset, 0)

        let moveB = session.processDelta(dx: 50, dy: 0, leadingActionCount: 1, trailingActionCount: 1)
        guard case .moved(let movedKeyB, let offsetB, _) = moveB else {
            return XCTFail("Expected horizontal move on row B")
        }
        XCTAssertEqual(movedKeyB, "folder::b2")
        XCTAssertEqual(offsetB, 42)

        // Selecting a different tab resets active swipe state immediately without committing any action
        let resetOutcome = session.resetForSelectionChange()
        XCTAssertEqual(resetOutcome.affectedRowKey, "folder::b2")
        XCTAssertEqual(resetOutcome.releaseOutcome, .closed)
        XCTAssertNil(session.activeRowKey)
        XCTAssertEqual(session.visualOffset, 0)
        XCTAssertNil(session.fullSwipeArmedSide)
        XCTAssertEqual(session.axisLock, .undecided)
    }
}
