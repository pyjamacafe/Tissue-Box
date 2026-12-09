import Foundation
import XCTest
@testable import Whiteboard

final class DictionaryLookupTests: XCTestCase {

    func testExtractLookupTermCleansWordsAndShortPhrases() {
        XCTAssertEqual(DictionaryLookup.extractLookupTerm(from: "  “serendipity,” "), "serendipity")
        XCTAssertEqual(DictionaryLookup.extractLookupTerm(from: "(architecture)."), "architecture")
        XCTAssertEqual(DictionaryLookup.extractLookupTerm(from: "well-known"), "well-known")
        XCTAssertEqual(DictionaryLookup.extractLookupTerm(from: "  machine   learning  "), "machine learning")
        XCTAssertEqual(DictionaryLookup.extractLookupTerm(from: "state of art"), "state of art")
        XCTAssertEqual(DictionaryLookup.extractLookupTerm(from: "«naïve»"), "naïve")
    }

    func testExtractLookupTermRejectsInvalidSelections() {
        XCTAssertNil(DictionaryLookup.extractLookupTerm(from: ""))
        XCTAssertNil(DictionaryLookup.extractLookupTerm(from: "   \n\t  "))
        XCTAssertNil(DictionaryLookup.extractLookupTerm(from: "123456"))
        XCTAssertNil(DictionaryLookup.extractLookupTerm(from: "— … !?"))
        XCTAssertNil(DictionaryLookup.extractLookupTerm(from: "this selection has four words"))
        XCTAssertNil(DictionaryLookup.extractLookupTerm(from: String(repeating: "a", count: 49)))
    }

    #if os(macOS)
    func testMacOSOfflineDictionaryLookupHandlesCommonWordWithoutCrashing() {
        // Exercise CoreServices.DictionaryServices offline query. On systems with English
        // dictionaries enabled, "apple" resolves to a non-empty definition; on headless CI
        // runners without dictionary assets installed, nil is also valid.
        if let definition = DictionaryLookup.offlineDefinitionText(for: "apple") {
            XCTAssertFalse(definition.isEmpty)
        }
        XCTAssertNil(DictionaryLookup.offlineDefinitionText(fromInvalid: "12345"))
    }
    #endif

    func testInteractiveMarkdownHTMLIncludesWordSelectionAndDoubleClickBridge() {
        let built = MarkdownDocumentEngine.buildHTMLDocument(
            source: "# Title\n\nDouble-click a word to look it up.",
            options: MarkdownRenderOptions(
                isDarkMode: false,
                warmPaper: false,
                fontSize: 16,
                fontFamily: .sans,
                pageWidth: .comfortable,
                interactive: true,
                title: "Lookup Test"
            )
        )
        XCTAssertTrue(built.html.contains("type: 'textSelection'"))
        XCTAssertTrue(built.html.contains("type: 'clearSelection'"))
        XCTAssertTrue(built.html.contains("type: 'doubleClickPreview'"))
        XCTAssertTrue(built.html.contains("emitTextSelection"))
    }
}

#if os(macOS)
private extension DictionaryLookup {
    static func offlineDefinitionText(fromInvalid text: String) -> String? {
        offlineDefinitionText(for: text)
    }
}
#endif
