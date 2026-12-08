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

    func testBuildRecentBoardsPrioritizesRecentURLsAndDeduplicates() {
        let now = Date()
        let b1 = BoardMeta(id: "b1", name: "Old But Opened", created: now, modified: now.addingTimeInterval(-1000))
        let b2 = BoardMeta(id: "b2", name: "Newest Modified", created: now, modified: now)
        let b3 = BoardMeta(id: "b3", name: "Middle", created: now, modified: now.addingTimeInterval(-100))

        let urls = [
            URL(fileURLWithPath: "/tmp/b1.wb"),
            URL(fileURLWithPath: "/tmp/b1.wb"),
            URL(fileURLWithPath: "/tmp/missing.wb")
        ]
        let recents = TabbedSidebarSpec.buildRecentBoards(boards: [b1, b2, b3], recentFileURLs: urls, limit: 2)
        XCTAssertEqual(recents.map(\.id), ["b1", "b2"])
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
}
