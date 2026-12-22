import SwiftUI
import UniformTypeIdentifiers

struct SettingsView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(DrawingModel.self) private var model
    #if os(macOS)
    @Environment(UpdateManager.self) private var updater
    @State private var colorPanelOwnerID = UUID()
    #endif

    enum SettingsTab: String, CaseIterable, Identifiable {
        case appearance
        case tools
        case toolbar
        case palettes
        case pdf
        case markdown
        case backup
        case diagnostics
        #if os(macOS)
        case updates
        #endif

        var id: String { rawValue }

        var title: String {
            switch self {
            case .appearance: return "Appearance"
            case .tools: return "Tools & Input"
            case .toolbar: return "Toolbar"
            case .palettes: return "Color Palettes"
            case .pdf: return "PDF Reader"
            case .markdown: return "Markdown"
            case .backup: return "Backup & Restore"
            case .diagnostics: return "Diagnostics"
            #if os(macOS)
            case .updates: return "Updates"
            #endif
            }
        }

        var subtitle: String {
            switch self {
            case .appearance: return "Theme, canvas paper, background, and toolbar dock."
            case .tools: return "Default tool, shape detection, stroke widths, shapes, fill, and eraser."
            case .toolbar: return "Pin, reorder, or hide tools on your toolbar and choose dock position."
            case .palettes: return "Customize the 9 preset swatches for Light and Dark mode."
            case .pdf: return "Default layout, fitment, appearance, and sidebar for PDFs."
            case .markdown: return "Default view mode and quick edit shortcuts for Markdown files."
            case .backup: return "Export, import, or reset all Whiteboard preferences."
            case .diagnostics: return "Local troubleshooting logs (never leave your device)."
            #if os(macOS)
            case .updates: return "Automatic release checks and version info."
            #endif
            }
        }

        var icon: String {
            switch self {
            case .appearance: return "paintbrush"
            case .tools: return "pencil.and.outline"
            case .toolbar: return "slider.horizontal.3"
            case .palettes: return "paintpalette"
            case .pdf: return "doc.richtext"
            case .markdown: return "doc.text"
            case .backup: return "externaldrive"
            case .diagnostics: return "stethoscope"
            #if os(macOS)
            case .updates: return "arrow.down.circle"
            #endif
            }
        }
    }

    @State private var selectedTab: SettingsTab = .appearance
    @State private var hoveredTab: SettingsTab?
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
        (.sharpie, "Sharpie", "pencil.line"),
        (.highlighter, "Highlighter", "highlighter"),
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

        HStack(spacing: 0) {
            sidebarView

            Divider()

            VStack(spacing: 0) {
                detailHeader

                Divider()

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

                    tabContent(model: model)
                }
                .formStyle(.grouped)
                .contentMargins(.horizontal, 20, for: .scrollContent)
                .contentMargins(.vertical, 12, for: .scrollContent)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        #if os(macOS)
        .frame(minWidth: 680, idealWidth: 740, minHeight: 500, idealHeight: 580)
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
            if let req = model.requestedSettingsTab, let tab = SettingsTab(rawValue: req) {
                selectedTab = tab
                model.requestedSettingsTab = nil
            }
        }
        .onChange(of: model.requestedSettingsTab) { _, newValue in
            if let req = newValue, let tab = SettingsTab(rawValue: req) {
                selectedTab = tab
                model.requestedSettingsTab = nil
            }
        }
        #if os(macOS)
        .onDisappear {
            MacColorPanelCoordinator.shared.detach(owner: colorPanelOwnerID)
        }
        #endif
        .confirmationDialog("Reset All Settings?", isPresented: $showResetConfirm, titleVisibility: .visible) {
            Button("Reset to Factory Defaults", role: .destructive) {
                model.resetToFactory()
                showStatus("Settings reset to factory defaults.")
            }
            Button("Cancel", role: .cancel) { }
        } message: {
            Text("This will restore appearance, tool defaults, color presets, and toolbar layout to their original values. Your boards will not be affected.")
        }
    }

    // MARK: - Sidebar & Header

    private var sidebarView: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Image(systemName: "gearshape.fill")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundColor(.accentColor)
                    .frame(width: 26, height: 26)
                    .background(Color.accentColor.opacity(0.14))
                    .clipShape(RoundedRectangle(cornerRadius: 7))

                Text("Settings")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundColor(.primary)
            }
            .padding(.horizontal, 10)
            .padding(.top, 14)
            .padding(.bottom, 10)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(SettingsTab.allCases) { tab in
                        let isSelected = selectedTab == tab
                        let isHovered = hoveredTab == tab
                        Button {
                            withAnimation(.easeOut(duration: 0.14)) {
                                selectedTab = tab
                            }
                        } label: {
                            HStack(spacing: 9) {
                                Image(systemName: tab.icon)
                                    .font(.system(size: 13.5, weight: .semibold))
                                    .frame(width: 18, alignment: .center)
                                Text(tab.title)
                                    .font(.system(size: 13, weight: isSelected ? .semibold : .medium))
                                    .lineLimit(1)
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7.5)
                            .background(
                                isSelected
                                    ? Color.accentColor
                                    : (isHovered ? Color.primary.opacity(0.08) : Color.clear)
                            )
                            .foregroundColor(isSelected ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 8))
                            .contentShape(RoundedRectangle(cornerRadius: 8))
                        }
                        .buttonStyle(.plain)
                        .onHover { hovering in
                            hoveredTab = hovering ? tab : nil
                        }
                        .pointingHand()
                    }
                }
                .padding(.horizontal, 8)
            }
            .liquidGlassSoftScrollEdges(.vertical)

            Spacer(minLength: 0)
        }
        #if os(iOS)
        .frame(width: 180)
        #else
        .frame(width: 196)
        #endif
        .liquidGlassSidebarSurface(isDark: model.appSettings.isDarkMode)
    }

    private var detailHeader: some View {
        HStack(spacing: 10) {
            Image(systemName: selectedTab.icon)
                .font(.system(size: 15, weight: .semibold))
                .foregroundColor(.accentColor)
                .frame(width: 30, height: 30)
                .background(Color.accentColor.opacity(0.14))
                .clipShape(RoundedRectangle(cornerRadius: 8))

            VStack(alignment: .leading, spacing: 1) {
                Text(selectedTab.title)
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundColor(.primary)
                Text(selectedTab.subtitle)
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Spacer()

            Button("Done") { dismiss() }
                .keyboardShortcut(.defaultAction)
                .liquidGlassProminentButton()
                .pointingHand()
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
    }

    // MARK: - Tab Content

    @ViewBuilder
    private func tabContent(model: DrawingModel) -> some View {
        switch selectedTab {
        case .appearance:
            appearanceSettingsTab(model: model)
        case .tools:
            toolsSettingsTab(model: model)
        case .toolbar:
            toolbarSettingsTab(model: model)
        case .palettes:
            palettesSettingsTab(model: model)
        case .pdf:
            pdfSettingsTab(model: model)
        case .markdown:
            markdownSettingsTab(model: model)
        case .backup:
            backupSettingsTab(model: model)
        case .diagnostics:
            diagnosticsSettingsTab(model: model)
        #if os(macOS)
        case .updates:
            updatesSettingsTab()
        #endif
        }
    }

    @ViewBuilder
    private func appearanceSettingsTab(model: DrawingModel) -> some View {
        @Bindable var model = model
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

                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text("Grid / Dots / Ruled Size")
                        Spacer()
                        Text("\(Int(model.appSettings.canvasBackgroundSize.rounded())) pt")
                            .font(.caption.monospacedDigit())
                            .foregroundColor(.secondary)
                    }
                    Slider(
                        value: $model.appSettings.canvasBackgroundSize,
                        in: AppSettings.canvasBackgroundSizeRange,
                        step: 2
                    )
                }
                .disabled(model.appSettings.canvasBackground == .none)
                .opacity(model.appSettings.canvasBackground == .none ? 0.5 : 1.0)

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

        Section {
                let leadingResolved = TabbedSwipeSpec.resolveActions(
                    side: .leading,
                    primary: model.appSettings.tabbedSwipeRightAction,
                    secondary: model.appSettings.tabbedSwipeRightSecondaryAction
                )
                let trailingResolved = TabbedSwipeSpec.resolveActions(
                    side: .trailing,
                    primary: model.appSettings.tabbedSwipeLeftAction,
                    secondary: model.appSettings.tabbedSwipeLeftSecondaryAction
                )
                HStack(spacing: 6) {
                    HStack(spacing: 4) {
                        if leadingResolved.isEmpty {
                            Text("Off")
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundColor(.secondary)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(Color.primary.opacity(0.06))
                                .clipShape(Capsule())
                        } else {
                            ForEach(leadingResolved) { action in
                                Text(action.shortTitle)
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .foregroundColor(.white)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 3)
                                    .background(action.tintColor)
                                    .clipShape(Capsule())
                            }
                        }
                    }
                    Spacer()
                    Text("← Swipe tab →")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundColor(.secondary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                    Spacer()
                    HStack(spacing: 4) {
                        if trailingResolved.isEmpty {
                            Text("Off")
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundColor(.secondary)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(Color.primary.opacity(0.06))
                                .clipShape(Capsule())
                        } else {
                            ForEach(trailingResolved) { action in
                                Text(action.shortTitle)
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .foregroundColor(.white)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 3)
                                    .background(action.tintColor)
                                    .clipShape(Capsule())
                            }
                        }
                    }
                }
                .padding(.vertical, 2)

                Picker("Swipe Left (Primary)", selection: $model.appSettings.tabbedSwipeLeftAction) {
                    ForEach(TabbedSwipeAction.allCases) { action in
                        Text(action.settingsTitle).tag(action)
                    }
                }

                Picker("Swipe Left (Secondary)", selection: $model.appSettings.tabbedSwipeLeftSecondaryAction) {
                    ForEach(TabbedSwipeAction.allCases) { action in
                        Text(action.settingsTitle).tag(action)
                    }
                }

                Picker("Swipe Right (Primary)", selection: $model.appSettings.tabbedSwipeRightAction) {
                    ForEach(TabbedSwipeAction.allCases) { action in
                        Text(action.settingsTitle).tag(action)
                    }
                }

                Picker("Swipe Right (Secondary)", selection: $model.appSettings.tabbedSwipeRightSecondaryAction) {
                    ForEach(TabbedSwipeAction.allCases) { action in
                        Text(action.settingsTitle).tag(action)
                    }
                }

                let isDefaultSwipe = model.appSettings.tabbedSwipeLeftAction == .trash
                    && model.appSettings.tabbedSwipeLeftSecondaryAction == .none
                    && model.appSettings.tabbedSwipeRightAction == .pin
                    && model.appSettings.tabbedSwipeRightSecondaryAction == .none
                if !isDefaultSwipe {
                    Button("Reset Swipe Actions to Defaults") {
                        model.appSettings.tabbedSwipeLeftAction = .trash
                        model.appSettings.tabbedSwipeLeftSecondaryAction = .none
                        model.appSettings.tabbedSwipeRightAction = .pin
                        model.appSettings.tabbedSwipeRightSecondaryAction = .none
                    }
                    .font(.callout)
                }
        } header: {
            Text("Tabbed Sidebar Swipe Actions")
        } footer: {
            Text("Swipe left or right with two fingers on a trackpad (or touch on iPad) over any tab in Tabbed view to reveal quick actions.")
                .font(.caption)
                .foregroundColor(.secondary)
        }
    }

    @ViewBuilder
    private func toolsSettingsTab(model: DrawingModel) -> some View {
        @Bindable var model = model
        Section {
                Picker("Default Tool", selection: $model.currentTool) {
                    Text("Pen").tag(Tool.pen)
                    Text("Sharpie").tag(Tool.sharpie)
                    Text("Highlighter").tag(Tool.highlighter)
                    Text("Fill").tag(Tool.fill)
                    Text("Shapes").tag(Tool.shape)
                    Text("Text").tag(Tool.text)
                    Text("Select (Pointer)").tag(Tool.pointer)
                    Text("Select (Lasso)").tag(Tool.select)
                    Text("Eraser").tag(Tool.eraser)
                }

                Toggle("Auto-Detect Shapes (Draw & Hold)", isOn: $model.appSettings.enableShapeDetection)

                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text("Stroke Smoothing")
                        Spacer()
                        Text("\(AppSettings.strokeSmoothingDescriptor(for: model.appSettings.strokeSmoothing)) · \(Int((model.appSettings.strokeSmoothing * 100).rounded()))%")
                            .font(.caption.monospacedDigit())
                            .foregroundColor(.secondary)
                    }
                    Slider(
                        value: $model.appSettings.strokeSmoothing,
                        in: AppSettings.strokeSmoothingRange,
                        step: 0.05
                    )
                }

                Toggle("Reveal Tool Options on Single Tap", isOn: $model.appSettings.revealSettingsOnSingleTap)

                Toggle("Auto-Hide Tool Options When Drawing", isOn: $model.appSettings.autoHideToolOptionsOnDraw)

                Toggle("Apple Pencil / Stylus Only", isOn: $model.appSettings.pencilOnly)
        } header: {
            Text("General & Input")
        } footer: {
            Text("When Auto-Detect Shapes is enabled, pausing briefly at the end of a drawn stroke snaps it into a clean line, ellipse, or rectangle. Stroke Smoothing gently stabilizes pen, sharpie, and highlighter curves for a natural paper feel while preserving sharp corners.")
                .font(.caption)
                .foregroundColor(.secondary)
        }

        Section("Drawing Tools") {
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

                Picker("Highlighter Width", selection: $model.highlighterSettings.thickness) {
                    ForEach(model.highlighterSettings.widthOptions, id: \.self) { w in
                        Text(formatNumber(w) + " pt").tag(w)
                    }
                }

                Picker("Highlighter Opacity", selection: $model.highlighterSettings.opacity) {
                    ForEach(model.highlighterSettings.opacityOptions, id: \.self) { op in
                        Text("\(Int((op * 100).rounded()))%").tag(op)
                    }
                }

                Picker("Text Font Size", selection: $model.textSettings.fontSize) {
                    ForEach(model.textSettings.sizeOptions, id: \.self) { size in
                        Text("\(Int(size)) pt").tag(size)
                    }
                }
        }

        Section {
                Picker("Shape Style", selection: $model.shapeSettings.kind) {
                    ForEach(ShapeKind.allCases) { kind in
                        Text(kind.title).tag(kind)
                    }
                }

                Toggle("Filled Shapes by Default", isOn: $model.shapeSettings.isFilled)

                Picker("Fill Overlap Mode", selection: $model.fillSettings.overlapMode) {
                    ForEach(FillOverlapMode.allCases, id: \.self) { mode in
                        Text(mode.rawValue).tag(mode)
                    }
                }

                Toggle("Auto-Close Drawn Fill Shapes", isOn: $model.fillSettings.autoCloseDrawnShape)

                Toggle("Draw Outline on Fill Shapes", isOn: $model.fillSettings.drawOutline)
        } header: {
            Text("Shapes & Fill")
        } footer: {
            Text("Drawn fill outlines use your active pen color and stay grouped with their fill color when selected or moved.")
                .font(.caption)
                .foregroundColor(.secondary)
        }

        Section("Eraser") {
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
        }

        Section {
            Toggle("Tool Pointer Shadows", isOn: $model.appSettings.showToolPointerShadow)
        } header: {
            Text("Tool Pointer")
        } footer: {
            Text("Shows progressive Freeform-style cast shadows with conical pen, marker, highlighter, fill, and eraser silhouettes.")
                .font(.caption)
                .foregroundColor(.secondary)
        }

        Section {
            Toggle("Show Zoom Indicator", isOn: $model.appSettings.showZoomIndicator)
        } header: {
            Text("Zoom Indicator")
        } footer: {
            Text("Briefly shows the zoom percentage and lock controls while zooming.")
                .font(.caption)
                .foregroundColor(.secondary)
        }

        #if os(iOS)
        Section {
            Picker("", selection: $model.appSettings.touchPanMode) {
                ForEach(CanvasTouchPanMode.allCases) { mode in
                    Text(mode.title).tag(mode)
                }
            }
            .labelsHidden()
            .pickerStyle(.segmented)
        } header: {
            Text("Canvas Touch Pan")
        } footer: {
            Text("Choose 1 Finger or 2 Fingers to pan the canvas with touch. Two-finger pan also works whenever zoom is locked.")
                .font(.caption)
                .foregroundColor(.secondary)
        }
        #endif
    }

    @ViewBuilder
    private func toolbarSettingsTab(model: DrawingModel) -> some View {
        @Bindable var model = model
        Section {
                Picker("", selection: $model.appSettings.toolbarDockEdge) {
                    ForEach(ToolbarDockEdge.allCases, id: \.self) { edge in
                        Text(edge.rawValue).tag(edge)
                    }
                }
                .labelsHidden()
                .pickerStyle(.segmented)

                Toggle("Auto-Hide Tool Options When Drawing", isOn: $model.appSettings.autoHideToolOptionsOnDraw)
        } header: {
            Text("Toolbar Dock & Behavior")
        } footer: {
            Text("Drag the toolbar handle to any edge snap zone to re-dock open, or push past an edge to tuck it away.")
                .font(.caption)
                .foregroundColor(.secondary)
        }

        Section {
                HStack(spacing: 8) {
                    ForEach(ToolbarPreset.allCases) { preset in
                        let isActive = model.activeToolbarPreset == preset
                        Button {
                            withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                                model.applyToolbarPreset(preset)
                            }
                            showStatus("Applied \(preset.rawValue) toolbar preset.")
                        } label: {
                            Text(preset.rawValue)
                                .font(.caption.weight(.semibold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 6)
                                .background(isActive ? Color.accentColor : Color.primary.opacity(0.08))
                                .foregroundColor(isActive ? .white : .primary)
                                .clipShape(RoundedRectangle(cornerRadius: 8))
                        }
                        .buttonStyle(.plain)
                        .pointingHand()
                    }
                }
                .padding(.vertical, 2)
        } header: {
            Text("Toolbar Presets")
        }

        let pinnedItems = model.pinnedToolbarItems.filter { $0 != .home }
        Section {
                if pinnedItems.isEmpty {
                    Text("No tools pinned. Add tools from the Available section below.")
                        .font(.callout)
                        .foregroundColor(.secondary)
                } else {
                    ForEach(Array(pinnedItems.enumerated()), id: \.element.id) { idx, item in
                        HStack(spacing: 10) {
                            Image(systemName: item.systemImage)
                                .font(.system(size: 13.5, weight: .medium))
                                .frame(width: 22)
                                .foregroundColor(.accentColor)
                            Text(item.title)
                                .font(.callout)
                            if let sc = item.shortcutLabel {
                                Text(sc)
                                    .font(.caption2.monospaced())
                                    .foregroundColor(.secondary)
                                    .padding(.horizontal, 5)
                                    .padding(.vertical, 1)
                                    .background(Color.primary.opacity(0.06))
                                    .clipShape(RoundedRectangle(cornerRadius: 4))
                            }
                            Spacer()
                            Button {
                                if idx > 0 {
                                    model.pinToolbarItem(item, before: pinnedItems[idx - 1])
                                }
                            } label: {
                                Image(systemName: "chevron.up")
                                    .font(.system(size: 11, weight: .semibold))
                            }
                            .buttonStyle(.borderless)
                            .disabled(idx == 0)
                            .help("Move Up")

                            Button {
                                if idx + 2 < pinnedItems.count {
                                    model.pinToolbarItem(item, before: pinnedItems[idx + 2])
                                } else if idx + 1 < pinnedItems.count {
                                    model.pinToolbarItem(item, before: nil)
                                }
                            } label: {
                                Image(systemName: "chevron.down")
                                    .font(.system(size: 11, weight: .semibold))
                            }
                            .buttonStyle(.borderless)
                            .disabled(idx >= pinnedItems.count - 1)
                            .help("Move Down")

                            Button {
                                model.unpinToolbarItem(item)
                            } label: {
                                Image(systemName: "minus.circle.fill")
                                    .foregroundColor(.red.opacity(0.85))
                            }
                            .buttonStyle(.borderless)
                            .help("Remove from Toolbar")
                        }
                        .draggable(item.rawValue)
                        .dropDestination(for: String.self) { payloads, _ in
                            guard let raw = payloads.first, let dropped = ToolbarItemID(rawValue: raw) else { return false }
                            model.pinToolbarItem(dropped, before: item)
                            return true
                        }
                    }
                }
        } header: {
            Text("Pinned on Toolbar (\(pinnedItems.count))")
        }

        let availableItems = model.unpinnedToolbarItems.filter { $0 != .home }
        Section {
                ForEach(availableItems) { item in
                    HStack(spacing: 10) {
                        Image(systemName: item.systemImage)
                            .font(.system(size: 13.5, weight: .medium))
                            .frame(width: 22)
                            .foregroundColor(.secondary)
                        Text(item.title)
                            .font(.callout)
                        if let sc = item.shortcutLabel {
                            Text(sc)
                                .font(.caption2.monospaced())
                                .foregroundColor(.secondary)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .background(Color.primary.opacity(0.06))
                                .clipShape(RoundedRectangle(cornerRadius: 4))
                        }
                        Spacer()
                        Button {
                            model.pinToolbarItem(item, before: nil)
                        } label: {
                            Label("Pin", systemImage: "plus.circle.fill")
                                .font(.callout)
                        }
                        .buttonStyle(.borderless)
                    }
                }
        } header: {
            Text("Available Tools & Actions")
        } footer: {
            Text("Pin Shapes, Text, Cut, Bring to Front, Send to Back, or any other tool directly onto your main toolbar and radial wheel.")
                .font(.caption)
                .foregroundColor(.secondary)
        }

        Section {
                Button {
                    model.resetToolbarLayout()
                    showStatus("Toolbar layout reset to defaults.")
                } label: {
                    Label("Reset to Default Toolbar", systemImage: "arrow.counterclockwise")
                }
        }
    }

    @ViewBuilder
    private func palettesSettingsTab(model: DrawingModel) -> some View {
        Section {
                Picker("", selection: $paletteEditDark) {
                    Text("Light Mode").tag(false)
                    Text("Dark Mode").tag(true)
                }
                .labelsHidden()
                .pickerStyle(.segmented)
        } header: {
            Text("Palette Theme")
        }

        Section {
                ForEach(Self.paletteTools, id: \.tool) { entry in
                    paletteEditorRow(tool: entry.tool, name: entry.name, icon: entry.icon)
                }
        } header: {
            Text("Tool Swatches")
        } footer: {
            Text("Customize the 9 preset swatches for each tool in Light and Dark mode. Custom palettes are saved automatically and included in exported settings files.")
                .font(.caption)
                .foregroundColor(.secondary)
        }
    }

    @ViewBuilder
    private func pdfSettingsTab(model: DrawingModel) -> some View {
        @Bindable var model = model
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
                .font(.caption)
                .foregroundColor(.secondary)
        }
    }

    @ViewBuilder
    private func markdownSettingsTab(model: DrawingModel) -> some View {
        @Bindable var model = model
        Section {
                Picker("Default View", selection: $model.appSettings.defaultMarkdownViewMode) {
                    Text("Read").tag(MarkdownViewMode.read)
                    Text("Split").tag(MarkdownViewMode.split)
                    Text("Edit").tag(MarkdownViewMode.edit)
                }

                Toggle(
                    "Double-Click Read View to Edit",
                    isOn: $model.appSettings.markdownDoubleClickToEdit
                )
        } header: {
            Text("Markdown")
        } footer: {
            Text("Applied automatically whenever you create or open a Markdown (.md) file. You can still switch between Read, Split, and Edit per file from the toolbar. When quick edit is enabled, double-clicking in Read view switches to Edit view and pressing Esc returns to Read view.")
                .font(.caption)
                .foregroundColor(.secondary)
        }
    }

    @ViewBuilder
    private func backupSettingsTab(model: DrawingModel) -> some View {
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
                .font(.caption)
                .foregroundColor(.secondary)
        }
    }

    @ViewBuilder
    private func diagnosticsSettingsTab(model: DrawingModel) -> some View {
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
                .font(.caption)
                .foregroundColor(.secondary)
            #else
            Text("Disabled by default. Enable this when the app is misbehaving to save local troubleshooting logs to Documents/tissue-box-diagnostics.log. Logs never leave your device.")
                .font(.caption)
                .foregroundColor(.secondary)
            #endif
        }
    }

    #if os(macOS)
    @ViewBuilder
    private func updatesSettingsTab() -> some View {
        Section("Software Updates") {
                Toggle("Automatically Check for Updates", isOn: Binding(
                    get: { updater.automaticChecksEnabled },
                    set: { updater.automaticChecksEnabled = $0 }
                ))

                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Whiteboard v\(updater.currentAppVersion)")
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
    }
    #endif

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
        let columns = Array(repeating: GridItem(.flexible(minimum: 22), spacing: 6), count: 9)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: icon)
                    .font(.callout)
                    .foregroundColor(.secondary)
                    .frame(width: 18, alignment: .center)
                Text(name)
                    .font(.callout.weight(.semibold))
                    .foregroundColor(.primary)
                Spacer(minLength: 8)
                Button {
                    model.resetPresets(for: tool, dark: paletteEditDark)
                    showStatus("Reset \(name) \(paletteEditDark ? "Dark" : "Light") palette.")
                } label: {
                    Label("Reset", systemImage: "arrow.counterclockwise")
                        .font(.caption.weight(.medium))
                        .foregroundColor(.secondary)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Reset \(name) palette")
                .help("Reset \(name) palette to default colors")
                .pointingHand()
            }

            LazyVGrid(columns: columns, alignment: .center, spacing: 6) {
                ForEach(colors.indices, id: \.self) { idx in
                    let swatchColor = colors[idx]
                    #if os(macOS)
                    Button {
                        MacColorPanelCoordinator.shared.present(
                            initialColor: swatchColor,
                            supportsOpacity: false,
                            owner: colorPanelOwnerID
                        ) { newColor in
                            model.updatePresetColor(for: tool, index: idx, dark: paletteEditDark, to: newColor)
                        }
                    } label: {
                        Circle()
                            .fill(swatchColor)
                            .overlay(
                                Circle()
                                    .strokeBorder(Color.primary.opacity(0.22), lineWidth: 1)
                            )
                            .shadow(color: Color.black.opacity(0.14), radius: 1.5, y: 0.75)
                            .frame(width: 24, height: 24)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .frame(width: 26, height: 26)
                    .help("\(name) preset \(idx + 1)")
                    .pointingHand()
                    #else
                    ZStack {
                        Circle()
                            .fill(swatchColor)
                            .overlay(
                                Circle()
                                    .strokeBorder(Color.primary.opacity(0.22), lineWidth: 1)
                            )
                            .shadow(color: Color.black.opacity(0.14), radius: 1.5, y: 0.75)
                            .frame(width: 24, height: 24)
                            .allowsHitTesting(false)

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
                        .frame(width: 24, height: 24)
                        .clipped()
                        .opacity(0.02)
                        .contentShape(Circle())
                    }
                    .frame(width: 26, height: 26)
                    .help("\(name) preset \(idx + 1)")
                    .pointingHand()
                    #endif
                }
            }
        }
        .padding(.vertical, 4)
    }
}
