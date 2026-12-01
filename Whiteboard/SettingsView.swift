import SwiftUI
import UniformTypeIdentifiers

struct SettingsView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(DrawingModel.self) private var model
    #if os(macOS)
    @Environment(UpdateManager.self) private var updater
    #endif

    @State private var showExporter = false
    @State private var exportDocument = ExportDocument(data: Data())
    @State private var showLogExporter = false
    @State private var logExportDocument = ExportDocument(data: Data())
    @State private var showImporter = false
    @State private var showResetConfirm = false
    @State private var statusBanner: StatusBanner?
    @State private var paletteEditDark: Bool = false
    @State private var logRefreshTick: Int = 0

    private static let paletteTools: [(tool: Tool, name: String, icon: String)] = [
        (.pen, "Pen", "pencil.tip"),
        (.sharpie, "Sharpie", "highlighter"),
        (.fill, "Fill", "paint.bucket.classic"),
        (.shape, "Shapes", "square.on.circle"),
        (.text, "Text", "character.textbox"),
    ]

    private struct StatusBanner: Equatable {
        let message: String
        let isError: Bool
    }

    var body: some View {
        @Bindable var model = model

        NavigationStack {
            Form {
                if let banner = statusBanner {
                    Section {
                        HStack(spacing: 8) {
                            Image(systemName: banner.isError ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                                .foregroundColor(banner.isError ? .red : .green)
                            Text(banner.message)
                                .font(.callout)
                                .foregroundColor(.primary)
                            Spacer()
                            Button {
                                statusBanner = nil
                            } label: {
                                Image(systemName: "xmark")
                                    .font(.caption.weight(.semibold))
                                    .foregroundColor(.secondary)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }

                // MARK: Appearance & Canvas
                Section("Appearance & Canvas") {
                    Picker("Theme", selection: Binding(
                        get: { model.appSettings.themeMode },
                        set: { model.setThemeMode($0) }
                    )) {
                        ForEach(ThemeMode.allCases, id: \.self) { mode in
                            Label(mode.title, systemImage: mode.systemImage).tag(mode)
                        }
                    }

                    Toggle("Warm Paper", isOn: Binding(
                        get: { model.appSettings.isWarmPaper && !model.appSettings.isDarkMode },
                        set: { newVal in
                            model.appSettings.isWarmPaper = newVal
                            if newVal && model.appSettings.isDarkMode {
                                model.setThemeMode(.light)
                            }
                        }
                    ))

                    Picker("Canvas Background", selection: $model.appSettings.canvasBackground) {
                        Text("Plain").tag(CanvasBackground.none)
                        Text("Grid").tag(CanvasBackground.grid)
                        Text("Dots").tag(CanvasBackground.dots)
                        Text("Ruled").tag(CanvasBackground.ruled)
                    }

                    Picker("Toolbar Position", selection: $model.appSettings.toolbarDockEdge) {
                        ForEach(ToolbarDockEdge.allCases, id: \.self) { edge in
                            Text(edge.rawValue).tag(edge)
                        }
                    }

                    Picker("Export Theme", selection: $model.appSettings.exportThemeMode) {
                        ForEach(ExportThemeMode.allCases, id: \.self) { mode in
                            Text(mode.title).tag(mode)
                        }
                    }
                }

                // MARK: PDF Reader
                Section {
                    Picker("Default Page Layout", selection: $model.appSettings.defaultPDFScrollMode) {
                        Text("Continuous (Vertical)").tag(PDFScrollMode.continuous)
                        Text("Continuous (Horizontal)").tag(PDFScrollMode.continuousHorizontal)
                        Text("Two Page").tag(PDFScrollMode.twoPage)
                        Text("Single Page").tag(PDFScrollMode.singlePage)
                    }

                    Picker("Default Page Fitment", selection: $model.appSettings.defaultPDFZoomMode) {
                        Text("Fit Width").tag(PDFZoomMode.fitWidth)
                        Text("Fit Height").tag(PDFZoomMode.fitHeight)
                        Text("Free Zoom (100%)").tag(PDFZoomMode.free)
                    }

                    Picker("Default Page Appearance", selection: $model.appSettings.defaultPDFAppearance) {
                        Text("Original").tag(PDFPageAppearance.original)
                        Text("Dim").tag(PDFPageAppearance.dim)
                        Text("Smart Invert").tag(PDFPageAppearance.smartInvert)
                    }

                    Picker("Page Edge Style", selection: Binding(
                        get: { model.appSettings.showPDFPageShadow },
                        set: { model.setPDFPageShadow($0) }
                    )) {
                        Text("Drop Shadow").tag(true)
                        Text("Crisp Border").tag(false)
                    }

                    Toggle("Lock Zoom by Default", isOn: $model.appSettings.defaultPDFZoomLocked)

                    Toggle("Show Sidebar When Opening PDFs", isOn: $model.appSettings.defaultShowPDFSidebar)
                } header: {
                    Text("PDF Reader")
                } footer: {
                    Text("Applied automatically whenever you open a PDF document. You can still override view options per document from the PDF toolbar.")
                }

                // MARK: Tools & Input
                Section("Tools & Input") {
                    Picker("Default Tool", selection: $model.currentTool) {
                        Text("Pen").tag(Tool.pen)
                        Text("Sharpie").tag(Tool.sharpie)
                        Text("Fill").tag(Tool.fill)
                        Text("Shapes").tag(Tool.shape)
                        Text("Text").tag(Tool.text)
                        Text("Select").tag(Tool.select)
                        Text("Eraser").tag(Tool.eraser)
                    }

                    Toggle("Reveal Tool Options on Single Tap", isOn: $model.appSettings.revealSettingsOnSingleTap)

                    Toggle("Apple Pencil / Stylus Only", isOn: $model.appSettings.pencilOnly)

                    Picker("Pen Width", selection: $model.penSettings.thickness) {
                        ForEach(model.penSettings.widthOptions, id: \.self) { w in
                            Text(formatNumber(w) + " pt").tag(w)
                        }
                    }

                    Picker("Sharpie Width", selection: $model.sharpieSettings.thickness) {
                        ForEach(model.sharpieSettings.widthOptions, id: \.self) { w in
                            Text(formatNumber(w) + " pt").tag(w)
                        }
                    }

                    Picker("Shape Style", selection: $model.shapeSettings.kind) {
                        ForEach(ShapeKind.allCases) { kind in
                            Text(kind.title).tag(kind)
                        }
                    }

                    Toggle("Filled Shapes by Default", isOn: $model.shapeSettings.isFilled)

                    Picker("Text Font Size", selection: $model.textSettings.fontSize) {
                        ForEach(model.textSettings.sizeOptions, id: \.self) { size in
                            Text("\(Int(size)) pt").tag(size)
                        }
                    }

                    Picker("Fill Overlap Mode", selection: $model.fillSettings.overlapMode) {
                        ForEach(FillOverlapMode.allCases, id: \.self) { mode in
                            Text(mode.rawValue).tag(mode)
                        }
                    }

                    Picker("Eraser Mode", selection: $model.eraserSettings.mode) {
                        ForEach(EraserMode.allCases, id: \.self) { mode in
                            Text(mode.rawValue).tag(mode)
                        }
                    }

                    Picker("Eraser Target", selection: $model.eraserSettings.eraseTarget) {
                        ForEach(EraseTarget.allCases, id: \.self) { target in
                            Text(target.rawValue).tag(target)
                        }
                    }

                    Button {
                        model.resetToolbarLayout()
                        showStatus("Toolbar layout reset to defaults.")
                    } label: {
                        Label("Reset Toolbar Layout", systemImage: "arrow.counterclockwise")
                    }
                }

                // MARK: Color Palettes
                Section {
                    Picker("Palette Theme", selection: $paletteEditDark) {
                        Text("Light Mode").tag(false)
                        Text("Dark Mode").tag(true)
                    }
                    .pickerStyle(.segmented)

                    ForEach(Self.paletteTools, id: \.tool) { entry in
                        paletteEditorRow(tool: entry.tool, name: entry.name, icon: entry.icon)
                    }
                } header: {
                    Text("Color Palettes")
                } footer: {
                    Text("Customize the 8 preset swatches for each tool in Light and Dark mode. Custom palettes are saved automatically and included in exported settings files.")
                }

                #if os(macOS)
                // MARK: Updates (macOS)
                Section("Software Updates") {
                    Toggle("Automatically Check for Updates", isOn: Binding(
                        get: { updater.automaticChecksEnabled },
                        set: { updater.automaticChecksEnabled = $0 }
                    ))

                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Tissue Box v\(updater.currentAppVersion)")
                                .font(.callout.weight(.medium))
                            if let available = updater.availableUpdate {
                                Text("Version \(available.version) is available")
                                    .font(.caption)
                                    .foregroundColor(.accentColor)
                            } else {
                                Text("Check GitHub Releases for newer versions")
                                    .font(.caption)
                                    .foregroundColor(.secondary)
                            }
                        }
                        Spacer()
                        Button(updater.availableUpdate != nil ? "Install Update…" : "Check Now") {
                            let hasUpdate = updater.availableUpdate != nil
                            dismiss()
                            DispatchQueue.main.async {
                                if hasUpdate {
                                    updater.presentAvailableUpdate()
                                } else {
                                    updater.checkForUpdates(userInitiated: true)
                                }
                            }
                        }
                        .liquidGlassButton()
                        .pointingHand()
                    }
                }
                #endif

                // MARK: Diagnostics & Troubleshooting
                Section {
                    Toggle("Enable Diagnostic Logs", isOn: Binding(
                        get: { model.appSettings.enableDiagnosticLogs },
                        set: { enabled in
                            model.appSettings.enableDiagnosticLogs = enabled
                            logRefreshTick += 1
                            showStatus(
                                enabled
                                    ? "Diagnostic logging enabled (\(DiagnosticLogger.shared.displayPath))."
                                    : "Diagnostic logging disabled."
                            )
                        }
                    ))

                    HStack {
                        Text("Log File")
                        Spacer()
                        Text(DiagnosticLogger.shared.displayPath)
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundColor(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .textSelection(.enabled)
                    }
                    .id(logRefreshTick)

                    HStack(spacing: 10) {
                        #if os(macOS)
                        Button {
                            DiagnosticLogger.shared.revealInFinder()
                        } label: {
                            Label("Reveal in Finder", systemImage: "folder")
                                .frame(maxWidth: .infinity)
                        }
                        .liquidGlassButton()
                        .pointingHand()
                        #else
                        Button {
                            let data = DiagnosticLogger.shared.readLogData() ?? Data()
                            logExportDocument = ExportDocument(data: data)
                            showLogExporter = true
                        } label: {
                            Label("Export Log…", systemImage: "square.and.arrow.up")
                                .frame(maxWidth: .infinity)
                        }
                        .disabled(!DiagnosticLogger.shared.logExists)
                        .liquidGlassButton()
                        .pointingHand()
                        #endif

                        Button {
                            DiagnosticLogger.shared.clearLog()
                            logRefreshTick += 1
                            showStatus("Diagnostic log cleared.")
                        } label: {
                            Label("Clear Log", systemImage: "trash")
                                .frame(maxWidth: .infinity)
                        }
                        .disabled(!DiagnosticLogger.shared.logExists)
                        .liquidGlassButton()
                        .pointingHand()
                    }
                } header: {
                    Text("Diagnostics & Troubleshooting")
                } footer: {
                    #if os(macOS)
                    Text("Disabled by default. Enable this when the app is misbehaving to save local troubleshooting logs to ~/tissue-box-diagnostics.log in your home directory. Logs never leave your device.")
                    #else
                    Text("Disabled by default. Enable this when the app is misbehaving to save local troubleshooting logs to Documents/tissue-box-diagnostics.log. Logs never leave your device.")
                    #endif
                }

                // MARK: Backup & Restore
                Section {
                    HStack(spacing: 10) {
                        Button {
                            prepareExport()
                        } label: {
                            Label("Export Settings…", systemImage: "square.and.arrow.up")
                                .frame(maxWidth: .infinity)
                        }
                        .liquidGlassButton()
                        .pointingHand()

                        Button {
                            showImporter = true
                        } label: {
                            Label("Import Settings…", systemImage: "square.and.arrow.down")
                                .frame(maxWidth: .infinity)
                        }
                        .liquidGlassButton()
                        .pointingHand()
                    }

                    Button(role: .destructive) {
                        showResetConfirm = true
                    } label: {
                        Label("Reset All Settings to Factory Defaults", systemImage: "arrow.counterclockwise")
                    }
                    .pointingHand()
                } header: {
                    Text("Backup & Restore")
                } footer: {
                    Text("Exported settings files (.json) include appearance, canvas defaults, tool preferences, color palettes, and toolbar layout — and can be imported across macOS, iPadOS, and Web.")
                }
            }
            #if os(macOS)
            .formStyle(.grouped)
            #endif
            .navigationTitle("Settings")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 500, idealWidth: 540, minHeight: 540, idealHeight: 620)
        #endif
        .fileExporter(
            isPresented: $showExporter,
            document: exportDocument,
            contentType: .json,
            defaultFilename: "tissue-box-settings.json"
        ) { result in
            switch result {
            case .success:
                showStatus("Settings exported successfully.")
            case .failure(let error):
                showStatus("Export failed: \(error.localizedDescription)", isError: true)
            }
        }
        .fileExporter(
            isPresented: $showLogExporter,
            document: logExportDocument,
            contentType: .plainText,
            defaultFilename: DiagnosticLogger.logFileName
        ) { result in
            switch result {
            case .success:
                showStatus("Diagnostic log exported.")
            case .failure(let error):
                showStatus("Log export failed: \(error.localizedDescription)", isError: true)
            }
        }
        .fileImporter(
            isPresented: $showImporter,
            allowedContentTypes: [.json]
        ) { result in
            switch result {
            case .success(let url):
                let shouldStop = url.startAccessingSecurityScopedResource()
                defer { if shouldStop { url.stopAccessingSecurityScopedResource() } }
                do {
                    let data = try Data(contentsOf: url)
                    try model.importSettingsData(data)
                    showStatus("Settings imported and applied.")
                } catch {
                    showStatus(error.localizedDescription, isError: true)
                }
            case .failure(let error):
                showStatus("Import failed: \(error.localizedDescription)", isError: true)
            }
        }
        .onAppear {
            paletteEditDark = model.appSettings.isDarkMode
        }
        .confirmationDialog("Reset All Settings?", isPresented: $showResetConfirm, titleVisibility: .visible) {
            Button("Reset to Factory Defaults", role: .destructive) {
                model.resetToFactory()
                showStatus("Settings reset to factory defaults.")
            }
            Button("Cancel", role: .cancel) { }
        } message: {
            Text("This will restore appearance, tool defaults, color presets, and toolbar layout to their original values. Your tissues will not be affected.")
        }
    }

    private func prepareExport() {
        do {
            let data = try model.exportSettingsData()
            exportDocument = ExportDocument(data: data)
            showExporter = true
        } catch {
            showStatus("Could not prepare export: \(error.localizedDescription)", isError: true)
        }
    }

    private func showStatus(_ message: String, isError: Bool = false) {
        withAnimation(.easeOut(duration: 0.18)) {
            statusBanner = StatusBanner(message: message, isError: isError)
        }
    }

    private func formatNumber(_ value: CGFloat) -> String {
        value.truncatingRemainder(dividingBy: 1) == 0 ? "\(Int(value))" : String(format: "%.1f", value)
    }

    private func paletteEditorRow(tool: Tool, name: String, icon: String) -> some View {
        let colors = model.presetColors(for: tool, dark: paletteEditDark)
        return HStack(alignment: .center, spacing: 10) {
            HStack(spacing: 7) {
                Image(systemName: icon)
                    .font(.callout)
                    .foregroundColor(.secondary)
                    .frame(width: 16, alignment: .center)
                Text(name)
                    .font(.callout.weight(.medium))
                    .lineLimit(1)
            }
            .frame(width: 92, alignment: .leading)

            HStack(spacing: 7) {
                ForEach(colors.indices, id: \.self) { idx in
                    let swatchColor = colors[idx]
                    ColorPicker(
                        "",
                        selection: Binding(
                            get: {
                                let current = model.presetColors(for: tool, dark: paletteEditDark)
                                return current.indices.contains(idx) ? current[idx] : .black
                            },
                            set: { newColor in
                                model.updatePresetColor(for: tool, index: idx, dark: paletteEditDark, to: newColor)
                            }
                        ),
                        supportsOpacity: false
                    )
                    .labelsHidden()
                    .frame(width: 22, height: 22)
                    .opacity(0.02)
                    .clipShape(Circle())
                    .overlay {
                        Circle()
                            .fill(swatchColor)
                            .overlay(
                                Circle()
                                    .strokeBorder(Color.primary.opacity(0.2), lineWidth: 1)
                            )
                            .shadow(color: Color.black.opacity(0.14), radius: 1.5, y: 0.75)
                            .allowsHitTesting(false)
                    }
                    .frame(width: 22, height: 22)
                    .contentShape(Circle())
                    .help("\(name) preset \(idx + 1)")
                    .pointingHand()
                }
            }

            Spacer(minLength: 6)

            Button {
                model.resetPresets(for: tool, dark: paletteEditDark)
                showStatus("Reset \(name) \(paletteEditDark ? "Dark" : "Light") palette.")
            } label: {
                Image(systemName: "arrow.counterclockwise")
                    .font(.caption.weight(.medium))
                    .foregroundColor(.secondary)
                    .frame(width: 24, height: 24)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Reset \(name) palette")
            .help("Reset \(name) palette to default colors")
            .pointingHand()
        }
        .padding(.vertical, 3)
    }
}
