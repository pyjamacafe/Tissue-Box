import CoreGraphics
import CryptoKit
import Foundation
import PDFKit

// MARK: - Interactive AcroForm Widget Model (Phase 4)

/// A normalized, renderable AcroForm widget extracted from a PDF page.
nonisolated struct PDFFormWidget: Identifiable, Equatable, Sendable {
    var id: String
    var fieldName: String
    var pageIndex: Int
    var kind: PDFFormFieldKind
    /// Normalized `[0...1]` rectangle in top-left page-local coordinates (accounting for cropBox & page rotation).
    var rect: PDFNormalizedRect
    /// Available choices for `.choice` dropdowns/lists or export values for `.radio` groups.
    var options: [String]
    /// Export "ON" state string for `.radio` / `.checkbox` widgets (e.g. `"Yes"`, `"Choice1"`).
    var onValue: String?
    var isMultiline: Bool
    var isReadOnly: Bool
    var defaultTextValue: String
    var defaultBoolValue: Bool

    init(
        id: String,
        fieldName: String,
        pageIndex: Int,
        kind: PDFFormFieldKind,
        rect: PDFNormalizedRect,
        options: [String] = [],
        onValue: String? = nil,
        isMultiline: Bool = false,
        isReadOnly: Bool = false,
        defaultTextValue: String = "",
        defaultBoolValue: Bool = false
    ) {
        self.id = id
        self.fieldName = fieldName
        self.pageIndex = pageIndex
        self.kind = kind
        self.rect = rect
        self.options = options
        self.onValue = onValue
        self.isMultiline = isMultiline
        self.isReadOnly = isReadOnly
        self.defaultTextValue = defaultTextValue
        self.defaultBoolValue = defaultBoolValue
    }
}

// MARK: - Document Inspector Metadata Snapshot (Phase 4)

/// Complete document properties & security summary shown in the Document Inspector (`⌘I`).
nonisolated struct PDFDocumentInfo: Equatable, Sendable {
    var metadata: PDFDocumentMetadata
    var pageCount: Int
    var fileSizeBytes: Int
    var pdfVersion: String
    var isEncrypted: Bool
    var allowsPrinting: Bool
    var allowsCopying: Bool
    var firstPageSizePt: CGSize

    init(
        metadata: PDFDocumentMetadata = PDFDocumentMetadata(),
        pageCount: Int = 0,
        fileSizeBytes: Int = 0,
        pdfVersion: String = "1.4",
        isEncrypted: Bool = false,
        allowsPrinting: Bool = true,
        allowsCopying: Bool = true,
        firstPageSizePt: CGSize = .zero
    ) {
        self.metadata = metadata
        self.pageCount = pageCount
        self.fileSizeBytes = fileSizeBytes
        self.pdfVersion = pdfVersion
        self.isEncrypted = isEncrypted
        self.allowsPrinting = allowsPrinting
        self.allowsCopying = allowsCopying
        self.firstPageSizePt = firstPageSizePt
    }
}

// MARK: - PDF AcroForm, Security & Inspector Engine

/// Cross-platform (macOS + iPadOS) PDFKit engine for interactive AcroForms,
/// password unlocking, encrypted export, and Document Inspector metadata.
nonisolated enum PDFFormAndSecurityEngine {

    // MARK: - Session Password Cache & Password Detection / Unlocking

    private final class SessionPasswordStore: @unchecked Sendable {
        private let lock = NSLock()
        private var passwordsByHash: [String: String] = [:]

        var isEmpty: Bool {
            lock.lock()
            let empty = passwordsByHash.isEmpty
            lock.unlock()
            return empty
        }

        func set(_ password: String, forHash hash: String) {
            lock.lock()
            passwordsByHash[hash] = password
            lock.unlock()
        }

        func get(forHash hash: String) -> String? {
            lock.lock()
            let pw = passwordsByHash[hash]
            lock.unlock()
            return pw
        }

        func clear() {
            lock.lock()
            passwordsByHash.removeAll()
            lock.unlock()
        }
    }

    private final class ContentHashCounter: @unchecked Sendable {
        private let lock = NSLock()
        private var count: Int = 0

        func increment() {
            lock.lock()
            count += 1
            lock.unlock()
        }

        var value: Int {
            lock.lock()
            let v = count
            lock.unlock()
            return v
        }
    }

    private static let sessionPasswordStore = SessionPasswordStore()
    private static let hashCounter = ContentHashCounter()

    static var contentHashEvaluationCount: Int { hashCounter.value }

    static func clearSessionPasswords() {
        sessionPasswordStore.clear()
    }

    private static func pdfContentHash(_ data: Data) -> String {
        hashCounter.increment()
        let digest = SHA256.hash(data: data)
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    static func recordSessionPassword(_ password: String, for pdfData: Data) {
        guard !pdfData.isEmpty else { return }
        sessionPasswordStore.set(password, forHash: pdfContentHash(pdfData))
    }

    static func sessionPassword(for pdfData: Data) -> String? {
        guard !pdfData.isEmpty, !sessionPasswordStore.isEmpty else { return nil }
        return sessionPasswordStore.get(forHash: pdfContentHash(pdfData))
    }

    /// Returns `true` when `pdfData` parses as a valid PDF that requires a non-empty user password.
    /// Owner-password-only PDFs with an empty user password unlock silently without prompting.
    static func isPasswordProtected(_ pdfData: Data) -> Bool {
        guard !pdfData.isEmpty, let doc = PDFKit.PDFDocument(data: pdfData) else {
            return false
        }
        if doc.isLocked {
            _ = doc.unlock(withPassword: "")
        }
        if doc.isLocked, let pw = sessionPassword(for: pdfData) {
            _ = doc.unlock(withPassword: pw)
        }
        return doc.isLocked
    }

    /// Attempts to unlock a password-protected PDF and returns genuinely unlocked PDF bytes
    /// (readable by both `PDFKit` and `CGPDFDocument` without prompting again), or `nil` if the
    /// password is incorrect.
    static func unlockPDF(_ pdfData: Data, password: String) -> Data? {
        guard !pdfData.isEmpty, let doc = PDFKit.PDFDocument(data: pdfData) else {
            return nil
        }
        if !doc.isLocked {
            return pdfData
        }
        guard doc.unlock(withPassword: password), !doc.isLocked else {
            return nil
        }
        recordSessionPassword(password, for: pdfData)

        // Note: calling `doc.dataRepresentation()` directly on a previously locked PDFDocument
        // preserves its encryption dictionary in PDFKit. Rebuilding into a fresh PDFDocument
        // copies pages, annotations/widgets, attributes, and outlines losslessly as unlocked PDF bytes.
        let unlockedDoc = PDFKit.PDFDocument()
        if let attrs = doc.documentAttributes {
            unlockedDoc.documentAttributes = attrs
        }
        for i in 0..<doc.pageCount {
            if let page = doc.page(at: i) {
                unlockedDoc.insert(page, at: unlockedDoc.pageCount)
            }
        }
        if let rootOutline = doc.outlineRoot {
            unlockedDoc.outlineRoot = cloneOutline(rootOutline, from: doc, to: unlockedDoc)
        }
        if unlockedDoc.pageCount == doc.pageCount,
           let rebuilt = unlockedDoc.dataRepresentation(),
           !rebuilt.isEmpty {
            return rebuilt
        }
        return doc.dataRepresentation()
    }

    // MARK: - AcroForm Extraction

    /// Extracts all interactive AcroForm widgets (`.text`, `.checkbox`, `.radio`, `.choice`)
    /// across every page, converting PDF page coordinates into normalized `[0...1]` top-left rects
    /// that properly account for each page's `cropBox` and `rotation`.
    static func extractFormWidgets(from pdfData: Data) -> [PDFFormWidget] {
        guard !pdfData.isEmpty,
              let doc = PDFKit.PDFDocument(data: pdfData),
              !doc.isLocked else {
            return []
        }

        var widgets: [PDFFormWidget] = []
        var radioOptionsByField: [String: [String]] = [:]

        for pageIndex in 0..<doc.pageCount {
            guard let page = doc.page(at: pageIndex) else { continue }
            let annotations = page.annotations
            guard !annotations.isEmpty else { continue }

            for (annotIndex, annotation) in annotations.enumerated() {
                guard isWidgetAnnotation(annotation) else { continue }
                guard let normRect = normalizedRect(for: annotation.bounds, on: page) else { continue }

                let trimmedName = (annotation.fieldName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let fieldName = trimmedName.isEmpty ? "field_p\(pageIndex)_\(annotIndex)" : trimmedName
                let widgetId = "p\(pageIndex)-\(fieldName)-\(annotIndex)"
                let readOnly = annotation.isReadOnly

                let rawFieldType = normalizedFieldTypeString(annotation.widgetFieldType)

                switch rawFieldType {
                case "Tx":
                    let defaultText = annotation.widgetStringValue ?? annotation.widgetDefaultStringValue ?? ""
                    widgets.append(PDFFormWidget(
                        id: widgetId,
                        fieldName: fieldName,
                        pageIndex: pageIndex,
                        kind: .text,
                        rect: normRect,
                        options: [],
                        onValue: nil,
                        isMultiline: annotation.isMultiline,
                        isReadOnly: readOnly,
                        defaultTextValue: defaultText,
                        defaultBoolValue: false
                    ))

                case "Btn":
                    let controlType = annotation.widgetControlType
                    if controlType == .pushButtonControl {
                        // Push buttons are action triggers, not fillable data fields.
                        continue
                    }

                    if controlType == .radioButtonControl {
                        let onVal = resolveButtonOnValue(for: annotation, fallbackIndex: annotIndex)
                        let currentString = annotation.widgetStringValue ?? ""
                        let isSelected = (annotation.buttonWidgetState == .onState)
                            || (!currentString.isEmpty && currentString == onVal)

                        var groupOpts = radioOptionsByField[fieldName] ?? []
                        if !groupOpts.contains(onVal) {
                            groupOpts.append(onVal)
                            radioOptionsByField[fieldName] = groupOpts
                        }

                        widgets.append(PDFFormWidget(
                            id: widgetId,
                            fieldName: fieldName,
                            pageIndex: pageIndex,
                            kind: .radio,
                            rect: normRect,
                            options: [],
                            onValue: onVal,
                            isMultiline: false,
                            isReadOnly: readOnly,
                            defaultTextValue: isSelected ? onVal : currentString,
                            defaultBoolValue: isSelected
                        ))
                    } else {
                        let onVal = resolveButtonOnValue(for: annotation, fallbackIndex: annotIndex)
                        let isChecked = (annotation.buttonWidgetState == .onState)
                            || {
                                let v = (annotation.widgetStringValue ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                                return !v.isEmpty && v.caseInsensitiveCompare("Off") != .orderedSame
                            }()

                        widgets.append(PDFFormWidget(
                            id: widgetId,
                            fieldName: fieldName,
                            pageIndex: pageIndex,
                            kind: .checkbox,
                            rect: normRect,
                            options: [],
                            onValue: onVal,
                            isMultiline: false,
                            isReadOnly: readOnly,
                            defaultTextValue: "",
                            defaultBoolValue: isChecked
                        ))
                    }

                case "Ch":
                    let rawChoices = (annotation.choices ?? []).filter { !$0.isEmpty }
                    let rawValues = (annotation.values ?? []).filter { !$0.isEmpty }
                    let options = rawChoices.isEmpty ? rawValues : rawChoices
                    let defaultText = annotation.widgetStringValue ?? annotation.widgetDefaultStringValue ?? ""

                    widgets.append(PDFFormWidget(
                        id: widgetId,
                        fieldName: fieldName,
                        pageIndex: pageIndex,
                        kind: .choice,
                        rect: normRect,
                        options: options,
                        onValue: nil,
                        isMultiline: false,
                        isReadOnly: readOnly,
                        defaultTextValue: defaultText,
                        defaultBoolValue: false
                    ))

                default:
                    continue
                }
            }
        }

        // Attach the aggregated radio export values to each radio widget in the same group.
        if !radioOptionsByField.isEmpty {
            for idx in widgets.indices where widgets[idx].kind == .radio {
                if let opts = radioOptionsByField[widgets[idx].fieldName] {
                    widgets[idx].options = opts
                }
            }
        }

        return widgets
    }

    // MARK: - Applying Form Fields, Metadata & Password Encryption

    /// Writes user-entered AcroForm values, editable document metadata, and optional password
    /// encryption & permission flags into a PDF byte stream.
    static func applyFormFieldsAndMetadata(
        to pdfData: Data,
        formFields: [PDFStoredFormField],
        metadata: PDFDocumentMetadata?,
        security: PDFSecurityOptions?
    ) -> Data? {
        guard !pdfData.isEmpty,
              let doc = PDFKit.PDFDocument(data: pdfData),
              !doc.isLocked else {
            return nil
        }

        // 1. Apply stored AcroForm values to matching widget annotations.
        if !formFields.isEmpty {
            var fieldLookup: [String: PDFStoredFormField] = [:]
            fieldLookup.reserveCapacity(formFields.count)
            for field in formFields {
                fieldLookup[field.fieldName] = field
            }

            for pageIndex in 0..<doc.pageCount {
                guard let page = doc.page(at: pageIndex) else { continue }
                for (annotIndex, annotation) in page.annotations.enumerated() {
                    guard isWidgetAnnotation(annotation) else { continue }
                    let trimmedName = (annotation.fieldName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    let key = trimmedName.isEmpty ? "field_p\(pageIndex)_\(annotIndex)" : trimmedName
                    guard let stored = fieldLookup[key] else { continue }

                    switch stored.kind {
                    case .text:
                        annotation.widgetStringValue = stored.textValue ?? ""

                    case .choice:
                        annotation.widgetStringValue = stored.textValue ?? ""

                    case .checkbox:
                        let isOn = stored.boolValue ?? false
                        annotation.buttonWidgetState = isOn ? .onState : .offState

                    case .radio:
                        let selected = stored.textValue ?? ""
                        let onVal = resolveButtonOnValue(for: annotation, fallbackIndex: annotIndex)
                        if !selected.isEmpty && selected == onVal {
                            annotation.buttonWidgetState = .onState
                            annotation.widgetStringValue = selected
                        } else {
                            annotation.buttonWidgetState = .offState
                        }
                    }
                }
            }
        }

        // 2. Apply Document Inspector metadata attributes.
        if let metadata {
            var attrs = doc.documentAttributes ?? [:]
            if metadata.title.isEmpty {
                attrs.removeValue(forKey: PDFDocumentAttribute.titleAttribute)
            } else {
                attrs[PDFDocumentAttribute.titleAttribute] = metadata.title
            }
            if metadata.author.isEmpty {
                attrs.removeValue(forKey: PDFDocumentAttribute.authorAttribute)
            } else {
                attrs[PDFDocumentAttribute.authorAttribute] = metadata.author
            }
            if metadata.subject.isEmpty {
                attrs.removeValue(forKey: PDFDocumentAttribute.subjectAttribute)
            } else {
                attrs[PDFDocumentAttribute.subjectAttribute] = metadata.subject
            }
            let keywordList = metadata.keywords
                .split(separator: ",")
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { !$0.isEmpty }
            if keywordList.isEmpty {
                attrs.removeValue(forKey: PDFDocumentAttribute.keywordsAttribute)
            } else {
                attrs[PDFDocumentAttribute.keywordsAttribute] = keywordList
            }
            doc.documentAttributes = attrs
        }

        // 3. Serialize with optional PDF password encryption & permissions.
        if let security, security.isEnabled {
            // PDFKit requires an owner password whenever encryption is enabled; if the user only
            // configured an open password, mirror it as the owner password so encryption activates.
            let effectiveOwner = security.ownerPassword.isEmpty ? security.userPassword : security.ownerPassword
            var writeOptions: [PDFDocumentWriteOption: Any] = [
                .ownerPasswordOption: effectiveOwner
            ]
            if !security.userPassword.isEmpty {
                writeOptions[.userPasswordOption] = security.userPassword
            }

            var permissionsMask: UInt = 0
            if security.allowPrinting {
                permissionsMask |= PDFAccessPermissions.allowsLowQualityPrinting.rawValue
                permissionsMask |= PDFAccessPermissions.allowsHighQualityPrinting.rawValue
            }
            if security.allowCopying {
                permissionsMask |= PDFAccessPermissions.allowsContentCopying.rawValue
                permissionsMask |= PDFAccessPermissions.allowsContentAccessibility.rawValue
            }
            if security.allowModifying {
                permissionsMask |= PDFAccessPermissions.allowsDocumentChanges.rawValue
                permissionsMask |= PDFAccessPermissions.allowsDocumentAssembly.rawValue
                permissionsMask |= PDFAccessPermissions.allowsCommenting.rawValue
                permissionsMask |= PDFAccessPermissions.allowsFormFieldEntry.rawValue
            }
            writeOptions[.accessPermissionsOption] = permissionsMask

            return doc.dataRepresentation(options: writeOptions)
        }

        return doc.dataRepresentation()
    }

    // MARK: - Document Inspection

    /// Inspects raw PDF bytes and overlays any user-edited `overrideMetadata` fields.
    static func inspectDocument(
        pdfData: Data,
        overrideMetadata: PDFDocumentMetadata?
    ) -> PDFDocumentInfo {
        guard !pdfData.isEmpty, let doc = PDFKit.PDFDocument(data: pdfData) else {
            return PDFDocumentInfo(
                metadata: overrideMetadata ?? PDFDocumentMetadata(),
                pageCount: 0,
                fileSizeBytes: pdfData.count,
                pdfVersion: "1.4",
                isEncrypted: false,
                allowsPrinting: true,
                allowsCopying: true,
                firstPageSizePt: .zero
            )
        }

        let attrs = doc.documentAttributes ?? [:]
        let rawTitle = (attrs[PDFDocumentAttribute.titleAttribute] as? String) ?? ""
        let rawAuthor = (attrs[PDFDocumentAttribute.authorAttribute] as? String) ?? ""
        let rawSubject = (attrs[PDFDocumentAttribute.subjectAttribute] as? String) ?? ""
        let rawKeywords: String = {
            if let arr = attrs[PDFDocumentAttribute.keywordsAttribute] as? [String] {
                return arr.joined(separator: ", ")
            }
            if let str = attrs[PDFDocumentAttribute.keywordsAttribute] as? String {
                return str
            }
            return ""
        }()

        var merged = PDFDocumentMetadata(
            title: rawTitle,
            author: rawAuthor,
            subject: rawSubject,
            keywords: rawKeywords
        )
        if let ov = overrideMetadata, !ov.isEmpty {
            if !ov.title.isEmpty { merged.title = ov.title }
            if !ov.author.isEmpty { merged.author = ov.author }
            if !ov.subject.isEmpty { merged.subject = ov.subject }
            if !ov.keywords.isEmpty { merged.keywords = ov.keywords }
        }

        let firstPageSize: CGSize = {
            guard let firstPage = doc.page(at: 0) else { return .zero }
            let box = effectiveCropBox(for: firstPage)
            let rot = ((firstPage.rotation % 360) + 360) % 360
            if rot == 90 || rot == 270 {
                return CGSize(width: max(0, box.height), height: max(0, box.width))
            }
            return CGSize(width: max(0, box.width), height: max(0, box.height))
        }()

        let versionString: String = {
            if doc.majorVersion > 0 {
                return "\(doc.majorVersion).\(doc.minorVersion)"
            }
            return "1.4"
        }()

        return PDFDocumentInfo(
            metadata: merged,
            pageCount: doc.pageCount,
            fileSizeBytes: pdfData.count,
            pdfVersion: versionString,
            isEncrypted: doc.isEncrypted,
            allowsPrinting: doc.allowsPrinting,
            allowsCopying: doc.allowsCopying,
            firstPageSizePt: firstPageSize
        )
    }

    // MARK: - Private Helpers

    private static func isWidgetAnnotation(_ annotation: PDFAnnotation) -> Bool {
        guard let t = annotation.type else { return false }
        return t == "Widget" || t == PDFAnnotationSubtype.widget.rawValue
    }

    private static func normalizedFieldTypeString(_ subtype: PDFAnnotationWidgetSubtype) -> String {
        let raw = subtype.rawValue
        if raw.hasPrefix("/") {
            return String(raw.dropFirst())
        }
        return raw
    }

    private static func effectiveCropBox(for page: PDFPage) -> CGRect {
        let crop = page.bounds(for: .cropBox)
        if !crop.isNull && !crop.isEmpty && crop.width > 0 && crop.height > 0 {
            return crop
        }
        return page.bounds(for: .mediaBox)
    }

    /// Converts an annotation's PDF page-space `bounds` (bottom-left origin, unrotated)
    /// into top-left normalized `[0...1]` page coordinates, accounting for both `cropBox`
    /// and `page.rotation` (0 / 90 / 180 / 270°).
    private static func normalizedRect(for annotBounds: CGRect, on page: PDFPage) -> PDFNormalizedRect? {
        guard !annotBounds.isNull, !annotBounds.isEmpty,
              annotBounds.width > 0.5, annotBounds.height > 0.5 else {
            return nil
        }

        let box = effectiveCropBox(for: page)
        let rot = ((page.rotation % 360) + 360) % 360
        let displayW = (rot == 90 || rot == 270) ? box.height : box.width
        let displayH = (rot == 90 || rot == 270) ? box.width : box.height
        guard displayW > 1, displayH > 1 else { return nil }

        // `page.transform(for: .cropBox)` maps unrotated PDF page space into bottom-left
        // display box space `[0...displayW] × [0...displayH]`.
        let transform = page.transform(for: .cropBox)
        let transformed = annotBounds.applying(transform).standardized

        let nx = Double(transformed.minX / displayW)
        let ny = Double((displayH - transformed.maxY) / displayH)
        let nw = Double(transformed.width / displayW)
        let nh = Double(transformed.height / displayH)

        let clampedX = min(max(nx, 0.0), 1.0)
        let clampedY = min(max(ny, 0.0), 1.0)
        let clampedW = min(max(nw, 0.0), 1.0 - clampedX)
        let clampedH = min(max(nh, 0.0), 1.0 - clampedY)

        guard clampedW > 0.0005, clampedH > 0.0005 else {
            return nil
        }
        return PDFNormalizedRect(x: clampedX, y: clampedY, width: clampedW, height: clampedH)
    }

    /// Resolves the export "ON" state name for a checkbox or radio button widget.
    private static func resolveButtonOnValue(for annotation: PDFAnnotation, fallbackIndex: Int) -> String {
        let direct = annotation.buttonWidgetStateString.trimmingCharacters(in: .whitespacesAndNewlines)
        if !direct.isEmpty && direct.caseInsensitiveCompare("Off") != .orderedSame {
            // For radio buttons, prefer a non-generic `/AP -> /N` export state key if present.
            if annotation.widgetControlType == .radioButtonControl,
               let apKey = appearanceOnStateKey(for: annotation),
               !apKey.isEmpty {
                return apKey
            }
            return direct
        }
        if let apKey = appearanceOnStateKey(for: annotation), !apKey.isEmpty {
            return apKey
        }
        return annotation.widgetControlType == .radioButtonControl ? "Option_\(fallbackIndex)" : "Yes"
    }

    /// Inspects the annotation's `/AP` normal appearance dictionary for a non-`"Off"` state key.
    private static func appearanceOnStateKey(for annotation: PDFAnnotation) -> String? {
        let values = annotation.annotationKeyValues
        if let ap = values[PDFAnnotationKey.appearanceDictionary] as? [AnyHashable: Any],
           let normal = ap["N"] as? [AnyHashable: Any] {
            for key in normal.keys {
                let s = String(describing: key).trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
                if !s.isEmpty && s.caseInsensitiveCompare("Off") != .orderedSame {
                    return s
                }
            }
        }
        return nil
    }

    /// Recursively clones outline bookmarks from `source` to `destination` with remapped page destinations.
    private static func cloneOutline(
        _ node: PDFOutline,
        from source: PDFKit.PDFDocument,
        to destination: PDFKit.PDFDocument,
        depth: Int = 0
    ) -> PDFOutline {
        let copy = PDFOutline()
        copy.label = node.label
        copy.isOpen = node.isOpen

        if let dest = node.destination, let srcPage = dest.page {
            let pageIdx = source.index(for: srcPage)
            if pageIdx != NSNotFound, let dstPage = destination.page(at: pageIdx) {
                copy.destination = PDFDestination(page: dstPage, at: dest.point)
            }
        } else if let goTo = node.action as? PDFActionGoTo, let srcPage = goTo.destination.page {
            let pageIdx = source.index(for: srcPage)
            if pageIdx != NSNotFound, let dstPage = destination.page(at: pageIdx) {
                copy.destination = PDFDestination(page: dstPage, at: goTo.destination.point)
            }
        }

        if depth < 16 {
            for i in 0..<node.numberOfChildren {
                if let child = node.child(at: i) {
                    copy.insertChild(
                        cloneOutline(child, from: source, to: destination, depth: depth + 1),
                        at: copy.numberOfChildren
                    )
                }
            }
        }
        return copy
    }
}
