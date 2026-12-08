import Foundation
import XCTest
@testable import Whiteboard

@MainActor
final class ExternalFileDropTests: XCTestCase {

    private var tempDir: URL!
    private var store: BoardStore!
    private var defaultsSuiteName: String!
    private var testDefaults: UserDefaults!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("ExternalFileDropTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        store = BoardStore(baseDirectory: tempDir)
        defaultsSuiteName = "com.whiteboard.droptests.\(UUID().uuidString)"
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

    func testClassifySupportedExtensionsAndSkipDirectories() throws {
        XCTAssertEqual(ExternalFileDrop.classify(url: tempDir.appendingPathComponent("board.wb")), .wb)
        XCTAssertEqual(ExternalFileDrop.classify(url: tempDir.appendingPathComponent("doc.PDF")), .pdf)
        XCTAssertEqual(ExternalFileDrop.classify(url: tempDir.appendingPathComponent("note.md")), .markdown)
        XCTAssertEqual(ExternalFileDrop.classify(url: tempDir.appendingPathComponent("guide.markdown")), .markdown)
        XCTAssertEqual(ExternalFileDrop.classify(url: tempDir.appendingPathComponent("shot.png")), .image)
        XCTAssertEqual(ExternalFileDrop.classify(url: tempDir.appendingPathComponent("pic.heic")), .image)
        XCTAssertNil(ExternalFileDrop.classify(url: tempDir.appendingPathComponent("archive.zip")))

        // Existing directory must return nil even if its name looks like a supported extension
        let fakeDir = tempDir.appendingPathComponent("folder.md", isDirectory: true)
        try FileManager.default.createDirectory(at: fakeDir, withIntermediateDirectories: true)
        XCTAssertNil(ExternalFileDrop.classify(url: fakeDir))
    }

    func testExtractURLFromMultiplePasteboardRepresentations() {
        let sample = tempDir.appendingPathComponent("dropped note.md").standardizedFileURL
        XCTAssertEqual(ExternalFileDrop.extractURL(from: sample), sample)
        XCTAssertEqual(ExternalFileDrop.extractURL(from: sample as NSURL), sample)
        XCTAssertEqual(ExternalFileDrop.extractURL(from: sample.dataRepresentation), sample)

        let utf8URLData = Data((sample.absoluteString + "\n").utf8)
        XCTAssertEqual(ExternalFileDrop.extractURL(from: utf8URLData), sample)
        XCTAssertEqual(ExternalFileDrop.extractURL(from: sample.path), sample)

        // Reject non-file URLs
        XCTAssertNil(ExternalFileDrop.extractURL(from: URL(string: "https://example.com/file.md")!))
        XCTAssertNil(ExternalFileDrop.extractURL(from: "not-a-path"))
    }

    func testHandleDroppedFilesImportsIntoFolderClearsTrashAndCleansTempCopy() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        model.createFolder(name: "Inbox")
        let folder = try XCTUnwrap(model.folders.first(where: { $0.name == "Inbox" }))
        model.selectedTabbedTrashId = "stale-trash-id"

        // 1. Direct disk-linked Markdown file
        let diskMD = tempDir.appendingPathComponent("LinkedNote.md")
        try "# Linked\n\nHello".write(to: diskMD, atomically: true, encoding: .utf8)

        // 2. Temporary-copy Markdown file (simulating iPadOS loadFileRepresentation)
        let dropTempDir = tempDir.appendingPathComponent("TissueBoxDrops-test", isDirectory: true)
        try FileManager.default.createDirectory(at: dropTempDir, withIntermediateDirectories: true)
        let tempMD = dropTempDir.appendingPathComponent("CopiedNote.md")
        try "# Copied\n\nWorld".write(to: tempMD, atomically: true, encoding: .utf8)

        model.handleDroppedFiles(
            [
                DroppedFilePayload(kind: .markdown, url: diskMD, imageData: nil, isTemporaryCopy: false),
                DroppedFilePayload(kind: .markdown, url: tempMD, imageData: nil, isTemporaryCopy: true),
            ],
            folderId: folder.id,
            allowImages: false
        )

        XCTAssertNil(model.selectedTabbedTrashId)
        XCTAssertFalse(model.showWelcome)
        XCTAssertEqual(model.boards.count, 2)

        let updatedFolder = try XCTUnwrap(model.folders.first(where: { $0.id == folder.id }))
        XCTAssertEqual(updatedFolder.boardIds.count, 2)

        let linkedBoard = try XCTUnwrap(model.boards.first(where: { $0.name == "LinkedNote" }))
        XCTAssertEqual(linkedBoard.linkedMarkdownPath, diskMD.standardizedFileURL.path)

        let copiedBoard = try XCTUnwrap(model.boards.first(where: { $0.name == "CopiedNote" }))
        XCTAssertNil(copiedBoard.linkedMarkdownPath, "Temporary drop copies must not be linked to deleted temp paths")
        XCTAssertFalse(FileManager.default.fileExists(atPath: dropTempDir.path))
    }

    func testStarterTemplateMentionsSaveAsPDF() {
        XCTAssertTrue(MarkdownDocumentEngine.defaultStarterTemplate.contains("Save as PDF"))
        XCTAssertFalse(MarkdownDocumentEngine.defaultStarterTemplate.contains("Annotate as PDF"))
    }
}
