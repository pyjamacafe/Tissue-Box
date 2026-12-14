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

    func testTabbedSwipeActionResolutionPhysicsAndSettingsRoundTrip() throws {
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

        // Drag clamping blocks sides without configured actions
        XCTAssertEqual(TabbedSwipeSpec.clampedDragOffset(proposed: 30, leadingWidth: 0, trailingWidth: 58), 0)
        XCTAssertEqual(TabbedSwipeSpec.clampedDragOffset(proposed: -90, leadingWidth: 0, trailingWidth: 58), -58)
        XCTAssertEqual(TabbedSwipeSpec.clampedDragOffset(proposed: 90, leadingWidth: 58, trailingWidth: 58), 58)

        // Snap threshold & quick flicks
        let snapOpenTrail = TabbedSwipeSpec.snapOffset(currentOffset: -30, lastDeltaX: 0, leadingWidth: 58, trailingWidth: 58)
        XCTAssertEqual(snapOpenTrail.offset, -58)
        XCTAssertEqual(snapOpenTrail.revealed, .trailing)

        let snapClosed = TabbedSwipeSpec.snapOffset(currentOffset: -15, lastDeltaX: 0, leadingWidth: 58, trailingWidth: 58)
        XCTAssertEqual(snapClosed.offset, 0)
        XCTAssertNil(snapClosed.revealed)

        let snapFlickLead = TabbedSwipeSpec.snapOffset(currentOffset: 14, lastDeltaX: 6, leadingWidth: 58, trailingWidth: 58)
        XCTAssertEqual(snapFlickLead.offset, 58)
        XCTAssertEqual(snapFlickLead.revealed, .leading)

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
}
