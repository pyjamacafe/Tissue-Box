import Foundation
import SwiftUI
#if os(macOS)
import AppKit
import CoreServices.DictionaryServices
#else
import UIKit
#endif

/// Shared offline Apple Dictionary lookup service & selection-term extractor
/// for both PDF Reader and Markdown Preview across macOS and iPadOS.
nonisolated enum DictionaryLookup {
    private static let edgeTrimCharacters: CharacterSet = {
        var set = CharacterSet.whitespacesAndNewlines
        set.formUnion(.punctuationCharacters)
        set.formUnion(.symbols)
        return set
    }()

    /// Extracts a clean word or short phrase (1–3 words, <= 48 chars, containing at least
    /// one letter) suitable for dictionary Look Up. Returns `nil` for long passages or pure numbers.
    static func extractLookupTerm(from rawText: String) -> String? {
        let collapsed = rawText
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        let stripped = collapsed.trimmingCharacters(in: edgeTrimCharacters)
        guard !stripped.isEmpty, stripped.count <= 48 else { return nil }
        guard stripped.unicodeScalars.contains(where: { CharacterSet.letters.contains($0) }) else {
            return nil
        }
        let words = stripped.split(separator: " ")
        guard !words.isEmpty, words.count <= 3 else { return nil }
        return stripped
    }

    #if os(macOS)
    /// Queries macOS's built-in offline Dictionary Services (`DCSCopyTextDefinition`) for `term`.
    static func offlineDefinitionText(for term: String) -> String? {
        guard let clean = extractLookupTerm(from: term) else { return nil }
        let cfStr = clean as CFString
        let range = CFRange(location: 0, length: CFStringGetLength(cfStr))
        guard let unmanaged = DCSCopyTextDefinition(nil, cfStr, range) else {
            return nil
        }
        let text = (unmanaged.takeRetainedValue() as String)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : text
    }

    /// Presents Apple's native offline macOS Look Up popover anchored near the active mouse/word location.
    @MainActor
    @discardableResult
    static func presentMacOSLookup(term: String, in window: NSWindow? = nil) -> Bool {
        guard let clean = extractLookupTerm(from: term),
              let targetWindow = window ?? NSApp.keyWindow ?? NSApp.mainWindow,
              let contentView = targetWindow.contentView else {
            return false
        }
        let screenPoint = NSEvent.mouseLocation
        let windowPoint = targetWindow.convertPoint(fromScreen: screenPoint)
        let localPoint = contentView.convert(windowPoint, from: nil)
        let attributed = NSAttributedString(
            string: clean,
            attributes: [.font: NSFont.systemFont(ofSize: 14)]
        )
        // Defer to next main-loop turn so the button's mouseUp completes before AppKit installs
        // the Look Up popover's dismissal event monitor.
        DispatchQueue.main.async {
            contentView.showDefinition(for: attributed, at: localPoint)
        }
        return true
    }
    #else
    /// Checks whether any installed iOS/iPadOS system dictionary has a definition for `term`.
    @MainActor
    static func hasOfflineDefinition(for term: String) -> Bool {
        guard let clean = extractLookupTerm(from: term) else { return false }
        return UIReferenceLibraryViewController.dictionaryHasDefinition(forTerm: clean)
    }
    #endif
}

struct DictionaryLookupSheetTerm: Identifiable, Equatable {
    let id = UUID()
    let term: String
}

#if os(iOS)
/// Native offline Apple Dictionary sheet (`UIReferenceLibraryViewController`) for iPadOS / iOS.
struct SystemDictionaryReferenceSheet: UIViewControllerRepresentable {
    let term: String

    func makeUIViewController(context: Context) -> UIReferenceLibraryViewController {
        UIReferenceLibraryViewController(term: term)
    }

    func updateUIViewController(_ uiViewController: UIReferenceLibraryViewController, context: Context) {}
}
#endif
