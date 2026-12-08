import Foundation
import PDFKit
import XCTest
@testable import Whiteboard

@MainActor
final class MarkdownSupportTests: XCTestCase {

    private var tempDir: URL!
    private var store: BoardStore!
    private var defaultsSuiteName: String!
    private var testDefaults: UserDefaults!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("MarkdownSupportTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        store = BoardStore(baseDirectory: tempDir)
        defaultsSuiteName = "com.whiteboard.mdtests.\(UUID().uuidString)"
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

    // MARK: - 1. GFM Parsing, Frontmatter, TOC, Slugs, Tables, Alerts, Footnotes, XSS, Images

    func testGFMParsingFrontmatterHeadingsSlugsAndOutline() {
        let md = """
        ---
        title: Architecture Spec
        author: Jane Doe
        tags: [swift, markdown]
        ---

        # Overview
        ## Heading
        Some **bold** and *italic* and ~~struck~~ text.
        ### Heading
        #### Heading
        """

        let res = MarkdownDocumentEngine.parse(md)

        XCTAssertEqual(res.frontmatter.count, 3)
        XCTAssertEqual(res.frontmatter[0].key, "title")
        XCTAssertEqual(res.frontmatter[0].value, "Architecture Spec")
        XCTAssertEqual(res.frontmatter[2].value, "swift, markdown")
        XCTAssertTrue(res.bodyHTML.contains("class=\"md-frontmatter\""))

        XCTAssertEqual(res.outline.map(\.id), ["overview", "heading", "heading-2", "heading-3"])
        XCTAssertEqual(res.outline.map(\.level), [1, 2, 3, 4])
        XCTAssertTrue(res.bodyHTML.contains("<h2 id=\"heading\""))
        XCTAssertTrue(res.bodyHTML.contains("<h3 id=\"heading-2\""))
        XCTAssertTrue(res.bodyHTML.contains("<h4 id=\"heading-3\""))
        XCTAssertTrue(res.bodyHTML.contains("<strong>bold</strong>"))
        XCTAssertTrue(res.bodyHTML.contains("<em>italic</em>"))
        XCTAssertTrue(res.bodyHTML.contains("<del>struck</del>"))
        XCTAssertEqual(res.stats.headingCount, 4)
        XCTAssertGreaterThan(res.stats.wordCount, 5)
    }

    func testGFMTablesAlertsFootnotesCodeBlocksAndTaskToggle() {
        let md = """
        | Feature | Status | Count |
        | :--- | :---: | ---: |
        | MathML | Ready | 42 |

        > [!WARNING]
        > Be careful with **unsaved** edits.

        - [ ] First task
        - [x] Done task

        Here is a reference[^note1].

        [^note1]: Detailed footnote text.

        ```swift
        let answer = 42
        ```
        """

        let res = MarkdownDocumentEngine.parse(md)
        XCTAssertEqual(res.stats.tableCount, 1)
        XCTAssertEqual(res.stats.codeBlockCount, 1)
        XCTAssertEqual(res.codeBlocks.first, "let answer = 42")

        XCTAssertTrue(res.bodyHTML.contains("class=\"md-table-wrap\""))
        XCTAssertTrue(res.bodyHTML.contains("text-align:left;"))
        XCTAssertTrue(res.bodyHTML.contains("text-align:center;"))
        XCTAssertTrue(res.bodyHTML.contains("text-align:right;"))

        XCTAssertTrue(res.bodyHTML.contains("class=\"md-alert md-alert-warning\""))
        XCTAssertTrue(res.bodyHTML.contains("md-fn-ref"))
        XCTAssertTrue(res.bodyHTML.contains("class=\"md-footnotes\""))
        XCTAssertTrue(res.bodyHTML.contains("Detailed footnote text."))

        XCTAssertTrue(res.bodyHTML.contains("data-task-line=\"8\""))
        XCTAssertTrue(res.bodyHTML.contains("data-task-line=\"9\""))
        XCTAssertTrue(res.bodyHTML.contains("tok-kw"))
        XCTAssertTrue(res.bodyHTML.contains("data-copy-code=\"0\""))

        // Toggle line 8 (`- [ ] First task` -> `- [x] First task`)
        let toggled = MarkdownDocumentEngine.toggleTaskCheckbox(in: md, atOneBasedLine: 8)
        XCTAssertTrue(toggled.contains("- [x] First task"))
        let toggledBack = MarkdownDocumentEngine.toggleTaskCheckbox(in: toggled, atOneBasedLine: 8)
        XCTAssertEqual(toggledBack, md)
    }

    func testXSSSanitizationAndRemoteImageAutoLoad() {
        let md = """
        <script>alert('xss')</script>
        <iframe src="https://evil.example"></iframe>
        <img src="x" onerror="alert(1)">
        [Click me](javascript:alert(1))
        ![Evil](javascript:alert(2))
        ![Logo](https://example.com/logo.png)
        ![Data](data:image/png;base64,iVBORw0KGgo=)
        """

        let res = MarkdownDocumentEngine.parse(md)
        XCTAssertFalse(res.bodyHTML.contains("<script>"))
        XCTAssertFalse(res.bodyHTML.contains("<iframe"))
        XCTAssertFalse(res.bodyHTML.contains("onerror="))
        XCTAssertFalse(res.bodyHTML.contains("javascript:"))
        // Safe remote HTTPS image & raster data URI are allowed and auto-loaded
        XCTAssertTrue(res.bodyHTML.contains("<img src=\"https://example.com/logo.png\" alt=\"Logo\""))
        XCTAssertTrue(res.bodyHTML.contains("<img src=\"data:image/png;base64,iVBORw0KGgo=\" alt=\"Data\""))
    }

    func testHTMLDocumentThemesAndThumbnailRendering() {
        let source = "# Hello Tissue Box\n\nSome content with **formatting**."
        let warmDoc = MarkdownDocumentEngine.buildHTMLDocument(
            source: source,
            options: MarkdownRenderOptions(isDarkMode: false, warmPaper: true, fontSize: 18, fontFamily: .serif, pageWidth: .narrow, interactive: false, title: "Notes")
        )
        XCTAssertTrue(warmDoc.html.contains("class=\"theme-warm\""))
        XCTAssertTrue(warmDoc.html.contains("max-width: 640px;"))
        XCTAssertTrue(warmDoc.html.contains("font-size: 18.0px;"))
        XCTAssertFalse(warmDoc.html.contains("window.webkit.messageHandlers"))

        let darkThumb = MarkdownDocumentEngine.renderThumbnail(source: source, title: "Notes", isDarkMode: true)
        XCTAssertNotNil(darkThumb)
        let lightThumb = MarkdownDocumentEngine.renderThumbnail(source: source, title: "Notes", isDarkMode: false, warmPaper: true)
        XCTAssertNotNil(lightThumb)
    }

    // MARK: - 2. LaTeX MathML Converter

    func testLaTeXMathMLInlineDisplayFractionsRootsMatricesAndCurrencyGuard() {
        let inlineMath = LaTeXMathMLConverter.render("x^2 + \\alpha", display: false)
        XCTAssertTrue(inlineMath.contains("<math"))
        XCTAssertTrue(inlineMath.contains("display=\"inline\""))
        XCTAssertTrue(inlineMath.contains("<msup>"))
        XCTAssertTrue(inlineMath.contains("&#x03B1;"))

        let complex = LaTeXMathMLConverter.render(
            "\\sum_{i=1}^{n} \\frac{\\sqrt[3]{x_i}}{\\mathbb{R}} = \\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}",
            display: true
        )
        XCTAssertTrue(complex.contains("display=\"block\""))
        XCTAssertTrue(complex.contains("<munderover>"))
        XCTAssertTrue(complex.contains("<mfrac>"))
        XCTAssertTrue(complex.contains("<mroot>"))
        XCTAssertTrue(complex.contains("ℝ"))
        XCTAssertTrue(complex.contains("<mtable>"))

        // Currency MUST remain plain text and NOT be parsed as math
        let mdWithCurrency = "The ticket costs $5 and $10 depending on seat, while $E = mc^2$ is physics."
        let parsed = MarkdownDocumentEngine.parse(mdWithCurrency)
        XCTAssertTrue(parsed.bodyHTML.contains("$5 and $10"))
        XCTAssertTrue(parsed.bodyHTML.contains("<math"))
        XCTAssertTrue(parsed.bodyHTML.contains("<msup>"))
    }

    // MARK: - 3. Mermaid SVG Renderer

    func testMermaidSVGRendersAllSupportedDiagramsAndFallback() {
        let samples: [(String, String)] = [
            ("flowchart", """
            flowchart LR
                subgraph Pipeline
                    A[Start] --> B{Valid?}
                    B -->|Yes| C((Done))
                    B -.->|No| D[(Retry DB)]
                end
            """),
            ("sequenceDiagram", """
            sequenceDiagram
                actor User
                participant API as Backend API
                User->>API: POST /login
                alt Success
                    API-->>User: 200 OK
                else Failure
                    API--xUser: 401 Unauthorized
                end
                Note right of API: Stateless JWT
            """),
            ("stateDiagram-v2", """
            stateDiagram-v2
                [*] --> Idle
                Idle --> Editing : open
                Editing --> [*] : close
            """),
            ("classDiagram", """
            classDiagram
                class Document {
                    +String title
                    +render() String
                }
                class MarkdownDoc
                Document <|-- MarkdownDoc
            """),
            ("erDiagram", """
            erDiagram
                USER ||--o{ BOARD : owns
                USER {
                    string id PK
                    string email
                }
            """),
            ("pie", """
            pie title Languages
                "Swift" : 70
                "TypeScript" : 30
            """),
            ("gantt", """
            gantt
                title Release Plan
                dateFormat YYYY-MM-DD
                section Core
                Parser :done, p1, 2026-01-01, 5d
                UI :active, after p1, 4d
            """),
            ("mindmap", """
            mindmap
                root((Tissue Box))
                    Canvas
                    PDF
                    Markdown
                        MathML
                        Mermaid
            """),
            ("gitGraph", """
            gitGraph
                commit id: "init"
                branch feat
                checkout feat
                commit id: "md-engine" tag: "v1"
                checkout main
                merge feat
            """)
        ]

        for (name, diagram) in samples {
            let rendered = MermaidSVGRenderer.render(diagram)
            XCTAssertTrue(rendered.contains("<svg"), "\(name) should render inline SVG")
            XCTAssertTrue(rendered.contains("class=\"mermaid-svg\""), "\(name) should include mermaid-svg class")
            XCTAssertTrue(rendered.contains("</svg>"), "\(name) SVG should be properly closed")
        }

        let fallback = MermaidSVGRenderer.render("unknownDiagramType\n  foo -> bar")
        XCTAssertTrue(fallback.contains("md-mermaid-fallback"))
        XCTAssertTrue(fallback.contains("unknownDiagramType"))
    }

    // MARK: - 4. WBBinaryCodec & SaveData Cross-Platform Codec Round-Trip

    func testWBBinaryCodecAndSaveDataJSONRoundTripOmitsLocalPaths() throws {
        let bookmark = MarkdownBookmark(id: "bm-1", headingId: "intro", title: "Intro", line: 1, createdAt: 1700000000000)
        let mdDoc = MarkdownDocument(
            source: "# Intro\n\nHello $x^2$!",
            fileName: "notes.md",
            viewMode: .split,
            fontSize: 18.0,
            fontFamily: .serif,
            pageWidth: .wide,
            warmPaper: true,
            bookmarks: [bookmark],
            embeddedAssets: ["img/pic.png": "data:image/png;base64,AAAA"],
            linkedFilePath: "/Users/secret/private/notes.md",
            linkedBookmarkData: Data([0xDE, 0xAD, 0xBE, 0xEF])
        )

        let save = SaveData(
            strokes: [],
            placedImages: [],
            fills: [],
            scenes: [],
            shapes: [],
            textLabels: [],
            pdfDocument: nil,
            markdownDocument: mdDoc
        )

        // 1. Binary TBWB v2 Codec Round-Trip
        let encodedWB = try WBBinaryCodec.encode(save)
        XCTAssertTrue(WBBinaryCodec.isBinaryWB(encodedWB))

        // Verify headerFlags at bytes 6..7 includes flagMarkdownDocument (0x0010)
        let flagsLo = UInt16(encodedWB[6])
        let flagsHi = UInt16(encodedWB[7])
        let headerFlags = flagsLo | (flagsHi << 8)
        XCTAssertEqual(headerFlags & WBBinaryCodec.flagMarkdownDocument, WBBinaryCodec.flagMarkdownDocument)

        // Verify raw local path never leaks into portable binary .wb
        let rawStringCheck = String(decoding: encodedWB, as: UTF8.self)
        XCTAssertFalse(rawStringCheck.contains("/Users/secret/private/notes.md"))

        let decodedWB = try WBBinaryCodec.decode(encodedWB)
        let decodedMD = try XCTUnwrap(decodedWB.markdownDocument)
        XCTAssertEqual(decodedMD.source, mdDoc.source)
        XCTAssertEqual(decodedMD.fileName, "notes.md")
        XCTAssertEqual(decodedMD.viewMode, .split)
        XCTAssertEqual(decodedMD.fontSize, 18.0)
        XCTAssertEqual(decodedMD.fontFamily, .serif)
        XCTAssertEqual(decodedMD.pageWidth, .wide)
        XCTAssertTrue(decodedMD.warmPaper)
        XCTAssertEqual(decodedMD.bookmarks, [bookmark])
        XCTAssertEqual(decodedMD.embeddedAssets?["img/pic.png"], "data:image/png;base64,AAAA")
        XCTAssertNil(decodedMD.linkedFilePath, "linkedFilePath MUST be omitted from portable .wb")
        XCTAssertNil(decodedMD.linkedBookmarkData, "linkedBookmarkData MUST be omitted from portable .wb")

        // 2. Portable JSON SaveData Round-Trip (exact camelCase keys)
        let jsonData = try JSONEncoder().encode(save)
        let jsonStr = try XCTUnwrap(String(data: jsonData, encoding: .utf8))
        XCTAssertTrue(jsonStr.contains("\"markdownDocument\""))
        XCTAssertTrue(jsonStr.contains("\"viewMode\":\"split\""))
        XCTAssertTrue(jsonStr.contains("\"fontFamily\":\"serif\""))
        XCTAssertTrue(jsonStr.contains("\"pageWidth\":\"wide\""))
        XCTAssertTrue(jsonStr.contains("\"warmPaper\":true"))
        XCTAssertFalse(jsonStr.contains("linkedFilePath"))
        XCTAssertFalse(jsonStr.contains("linkedBookmarkData"))

        let decodedJSON = try JSONDecoder().decode(SaveData.self, from: jsonData)
        XCTAssertEqual(decodedJSON.markdownDocument?.source, mdDoc.source)
        XCTAssertNil(decodedJSON.markdownDocument?.linkedFilePath)

        // 3. Internal BoardStore Binary Plist preserves local-only linkedFilePath & linkedBookmarkData
        try store.saveBoardSync(id: "md_local", saveData: save)
        let loadedLocal = try store.loadBoard(id: "md_local")
        XCTAssertEqual(loadedLocal.markdownDocument?.linkedFilePath, "/Users/secret/private/notes.md")
        XCTAssertEqual(loadedLocal.markdownDocument?.linkedBookmarkData, Data([0xDE, 0xAD, 0xBE, 0xEF]))

        // 4. Backward compatibility for legacy BoardMeta without Markdown fields
        let legacyMetaJSON = """
        {"id":"abc","name":"Legacy","created":0,"modified":0,"isPinned":false}
        """.data(using: .utf8)!
        let legacyMeta = try JSONDecoder().decode(BoardMeta.self, from: legacyMetaJSON)
        XCTAssertFalse(legacyMeta.isMarkdown)
        XCTAssertNil(legacyMeta.markdownWordCount)
        XCTAssertNil(legacyMeta.linkedMarkdownPath)
    }

    // MARK: - 5. DrawingModel Markdown Create, Import & Disk Sync

    func testDrawingModelCreateImportSaveAndOpenExternalMarkdown() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)

        // Create new Markdown board in-app
        let createdId = model.createNewMarkdownBoard()
        XCTAssertFalse(createdId.isEmpty)
        XCTAssertTrue(model.isMarkdownMode)
        XCTAssertFalse(model.showWelcome)
        XCTAssertEqual(model.markdownDocument?.viewMode, model.appSettings.defaultMarkdownViewMode)
        XCTAssertEqual(model.markdownDocument?.viewMode, .read)

        let createdMeta = try XCTUnwrap(model.boards.first(where: { $0.id == createdId }))
        XCTAssertTrue(createdMeta.isMarkdown)
        XCTAssertGreaterThan(createdMeta.markdownWordCount ?? 0, 0)

        // Persist & reload from BoardStore
        model.updateMarkdownDocument { $0.source = "# Updated Title\n\nBody text here." }
        model.flushAutoSave(drainBackgroundQueue: true)
        model.closeBoard()
        XCTAssertTrue(model.showWelcome)

        model.loadBoard(id: createdId)
        XCTAssertTrue(model.isMarkdownMode)
        XCTAssertEqual(model.markdownDocument?.source, "# Updated Title\n\nBody text here.")

        // Import external .md file via openExternalFile(url:) & test save back to disk
        let sampleURL = tempDir.appendingPathComponent("design-notes.md")
        try "# Design Notes\n\n- [ ] Ship Markdown".write(to: sampleURL, atomically: true, encoding: .utf8)

        model.openExternalFile(url: sampleURL)
        XCTAssertTrue(model.isMarkdownMode)
        XCTAssertEqual(model.markdownDocument?.linkedFilePath, sampleURL.standardizedFileURL.path)
        XCTAssertEqual(model.markdownDocument?.source, "# Design Notes\n\n- [ ] Ship Markdown")

        model.updateMarkdownDocument({ $0.source = "# Design Notes\n\n- [x] Ship Markdown" }, markDiskDirty: true)
        XCTAssertTrue(model.markdownHasUnsavedDiskEdits)
        XCTAssertTrue(model.saveMarkdownToDisk())
        XCTAssertFalse(model.markdownHasUnsavedDiskEdits)

        let diskAfterSave = try String(contentsOf: sampleURL, encoding: .utf8)
        XCTAssertEqual(diskAfterSave, "# Design Notes\n\n- [x] Ship Markdown")
    }

    // MARK: - 6. Non-Blocking Offscreen PDF Export & Smart Pagination

    func testSmartPageSliceComputationAvoidsOrphanHeadingsAndShortBlocks() {
        // Page height = 1000. Heading near bottom at y=910..940 should move to page 2.
        let blocks: [MarkdownWebViewController.PDFBlockMetric] = [
            .init(top: 0, bottom: 200, isHeading: true),
            .init(top: 220, bottom: 880, isHeading: false),
            .init(top: 910, bottom: 940, isHeading: true),
            .init(top: 950, bottom: 1400, isHeading: false),
        ]
        let slices = MarkdownWebViewController.computePageSlices(
            totalHeight: 1400,
            sourcePageHeight: 1000,
            blocks: blocks
        )
        XCTAssertEqual(slices.count, 2)
        XCTAssertEqual(slices[0].start, 0, accuracy: 0.01)
        XCTAssertLessThanOrEqual(slices[0].end, 910)
        XCTAssertEqual(slices[1].start, slices[0].end, accuracy: 0.01)
        XCTAssertEqual(slices[1].end, 1400, accuracy: 0.01)

        // Short paragraph straddling y=1000 (950..1080) should move cleanly to page 2.
        let straddleBlocks: [MarkdownWebViewController.PDFBlockMetric] = [
            .init(top: 0, bottom: 920, isHeading: false),
            .init(top: 950, bottom: 1080, isHeading: false),
            .init(top: 1100, bottom: 1500, isHeading: false),
        ]
        let straddleSlices = MarkdownWebViewController.computePageSlices(
            totalHeight: 1500,
            sourcePageHeight: 1000,
            blocks: straddleBlocks
        )
        XCTAssertEqual(straddleSlices.count, 2)
        XCTAssertLessThanOrEqual(straddleSlices[0].end, 950)
        XCTAssertEqual(straddleSlices[1].end, 1500, accuracy: 0.01)
    }

    func testOffscreenAsyncMarkdownPDFExportCompletesQuicklyWithMultiPageLetterAndOutline() async throws {
        var sections: [String] = ["# Export Regression Test\n\nIntro paragraph with math $E = mc^2$.\n"]
        sections.append("""
        ```mermaid
        flowchart LR
          A[Markdown] --> B[WKWebView]
          B --> C[Paginated PDF]
        ```
        """)
        for idx in 1...18 {
            sections.append("""
            ## Section \(idx)

            Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.
            """)
        }
        let source = sections.joined(separator: "\n\n")
        let built = MarkdownDocumentEngine.buildHTMLDocument(
            source: source,
            options: MarkdownRenderOptions(
                isDarkMode: false,
                warmPaper: false,
                fontSize: 16,
                fontFamily: .sans,
                pageWidth: .comfortable,
                interactive: false,
                title: "Export Regression Test"
            )
        )

        let start = Date()
        let pdfData = await MarkdownWebViewController.exportHTMLToPaginatedPDF(html: built.html, baseURL: nil)
        let elapsed = Date().timeIntervalSince(start)

        XCTAssertLessThan(elapsed, 6.0, "Offscreen PDF export should complete quickly without hanging")
        let data = try XCTUnwrap(pdfData, "PDF export must return non-nil Data")
        XCTAssertGreaterThan(data.count, 1000)

        let pdfDoc = try XCTUnwrap(PDFDocument(data: data))
        XCTAssertGreaterThanOrEqual(pdfDoc.pageCount, 2, "Multi-section Markdown should paginate across multiple US Letter pages")

        let firstPage = try XCTUnwrap(pdfDoc.page(at: 0))
        let bounds = firstPage.bounds(for: .mediaBox)
        XCTAssertEqual(bounds.width, 612, accuracy: 1.0)
        XCTAssertEqual(bounds.height, 792, accuracy: 1.0)

        let fullText = pdfDoc.string ?? ""
        XCTAssertTrue(fullText.contains("Export Regression Test"))
        XCTAssertTrue(fullText.contains("Section 18"))

        let outline = try XCTUnwrap(pdfDoc.outlineRoot)
        XCTAssertGreaterThan(outline.numberOfChildren, 0, "Exported PDF should include heading outline bookmarks")
    }

    // MARK: - 7. Default Markdown View Mode & Double-Click Quick Edit Settings

    func testDefaultMarkdownSettingsAppliedOnCreateImportLoadAndPortableRoundTrip() throws {
        let model = DrawingModel(store: store, userDefaults: testDefaults)
        XCTAssertEqual(model.appSettings.defaultMarkdownViewMode, .read)
        XCTAssertTrue(model.appSettings.markdownDoubleClickToEdit)

        // Creating & importing respect the configured default view mode
        model.appSettings.defaultMarkdownViewMode = .edit
        let editBoardId = model.createNewMarkdownBoard()
        XCTAssertEqual(model.markdownDocument?.viewMode, .edit)

        let mdURL = tempDir.appendingPathComponent("guide.md")
        try "# Guide\n\nHello".write(to: mdURL, atomically: true, encoding: .utf8)
        model.appSettings.defaultMarkdownViewMode = .split
        XCTAssertTrue(model.importMarkdownFile(url: mdURL))
        XCTAssertEqual(model.markdownDocument?.viewMode, .split)

        // Opening an existing board applies the current default view mode
        model.appSettings.defaultMarkdownViewMode = .read
        model.loadBoard(id: editBoardId)
        XCTAssertEqual(model.markdownDocument?.viewMode, .read)

        // Cross-window sync preserves the sibling window's active view mode
        let sibling = DrawingModel(store: store, userDefaults: testDefaults)
        sibling.loadBoards()
        sibling.loadBoard(id: editBoardId)
        sibling.showWelcome = false
        sibling.updateMarkdownDocument { $0.viewMode = .edit }
        sibling.flushAutoSave(drainBackgroundQueue: true)
        model.updateMarkdownDocument { $0.source = "# Updated from A" }
        model.flushAutoSave(drainBackgroundQueue: true)
        XCTAssertEqual(sibling.markdownDocument?.source, "# Updated from A")
        XCTAssertEqual(sibling.markdownDocument?.viewMode, .edit)

        // Portable settings export/import round-trips both Markdown settings
        model.appSettings.defaultMarkdownViewMode = .split
        model.appSettings.markdownDoubleClickToEdit = false
        let exported = try XCTUnwrap(model.exportSettingsData())

        let restoredSuite = "com.whiteboard.mdtests.restore.\(UUID().uuidString)"
        let restoredDefaults = UserDefaults(suiteName: restoredSuite)!
        defer { UserDefaults.standard.removePersistentDomain(forName: restoredSuite) }
        let restored = DrawingModel(store: store, userDefaults: restoredDefaults)
        try restored.importSettingsData(exported)
        XCTAssertEqual(restored.appSettings.defaultMarkdownViewMode, .split)
        XCTAssertFalse(restored.appSettings.markdownDoubleClickToEdit)

        // Interactive HTML includes the double-click preview bridge message
        let built = MarkdownDocumentEngine.buildHTMLDocument(
            source: "# Hello",
            options: MarkdownRenderOptions(
                isDarkMode: false,
                warmPaper: false,
                fontSize: 16,
                fontFamily: .sans,
                pageWidth: .comfortable,
                interactive: true,
                title: "Hello"
            )
        )
        XCTAssertTrue(built.html.contains("doubleClickPreview"))
        XCTAssertTrue(built.html.contains(".md-task-checkbox"))
    }
}
