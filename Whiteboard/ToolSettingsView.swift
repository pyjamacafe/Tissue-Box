import SwiftUI
#if os(macOS)
import AppKit

/// Shared AppKit `NSColorPanel` coordinator so macOS color pickers open the native
/// Colors window directly instead of attaching popovers to clipped/transparent `NSColorWell`s
/// or presenting blank SwiftUI sheets.
@MainActor
final class MacColorPanelCoordinator: NSObject, NSWindowDelegate {
    static let shared = MacColorPanelCoordinator()

    private var activeOwnerID: UUID?
    private var onColorChange: ((Color) -> Void)?
    private var supportsOpacity: Bool = false
    private var isApplyingInitialColor: Bool = false

    func present(
        initialColor: Color,
        supportsOpacity: Bool = false,
        owner: UUID,
        onChange: @escaping (Color) -> Void
    ) {
        let panel = NSColorPanel.shared
        // Detach previous callback before updating panel.color so the prior owner is never overwritten.
        isApplyingInitialColor = true
        activeOwnerID = owner
        self.supportsOpacity = supportsOpacity
        onColorChange = onChange

        panel.showsAlpha = supportsOpacity
        panel.isContinuous = true
        panel.worksWhenModal = true
        panel.setTarget(self)
        panel.setAction(#selector(handleColorPanelChange(_:)))
        panel.delegate = self

        let nsColor = NSColor(initialColor)
        panel.color = nsColor.usingColorSpace(.sRGB) ?? nsColor
        isApplyingInitialColor = false

        panel.orderFront(nil)
        panel.makeKeyAndOrderFront(nil)
    }

    func detach(owner: UUID) {
        guard activeOwnerID == owner else { return }
        activeOwnerID = nil
        onColorChange = nil
    }

    /// Testable helper invoked by `NSColorPanel` target-action.
    func deliverColor(_ nsColor: NSColor) {
        guard !isApplyingInitialColor, let callback = onColorChange else { return }
        let resolved = nsColor.usingColorSpace(.sRGB) ?? nsColor
        let finalColor = supportsOpacity
            ? Color(nsColor: resolved)
            : Color(nsColor: resolved.withAlphaComponent(1.0))
        callback(finalColor)
    }

    @objc private func handleColorPanelChange(_ sender: NSColorPanel) {
        deliverColor(sender.color)
    }

    func windowWillClose(_ notification: Notification) {
        activeOwnerID = nil
        onColorChange = nil
    }
}
#endif

struct ToolSettingsView: View {
    @Bindable var model: DrawingModel
    let tool: Tool

    var body: some View {
        Group {
            if tool == .text {
                textSettings
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .liquidGlassSurface(cornerRadius: 16)
            } else {
                HStack(spacing: 8) {
                    switch tool {
                    case .pen: penSettings
                    case .sharpie: sharpieSettings
                    case .highlighter: highlighterSettings
                    case .fill: fillSettings
                    case .shape: shapeSettings
                    case .text: EmptyView()
                    case .eraser: eraserSettings
                    case .pointer, .select: EmptyView()
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .liquidGlassCapsule()
            }
        }
        .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
        .fixedSize()
        #if os(macOS)
        .onDisappear {
            MacColorPanelCoordinator.shared.detach(owner: colorPanelOwnerID)
        }
        #else
        .sheet(item: $activeColorEdit) { edit in
            ColorPickerView(currentColor: edit.initialColor, onSelect: edit.onSelect)
        }
        #endif
    }

    private func squarePresetRow(
        presets: Binding<[Color]>,
        selected: Binding<Color>,
        selectedIndex: Binding<Int>,
        lastTapIndex: Binding<Int?>,
        onSingleSelect: ((Int) -> Void)? = nil
    ) -> some View {
        HStack(spacing: 4) {
            ForEach(presets.wrappedValue.indices, id: \.self) { i in
                let color = presets.wrappedValue[i]
                ZStack {
                    RoundedRectangle(cornerRadius: 4)
                        .fill(color)
                        .frame(width: 20, height: 20)
                        .overlay(
                            i == selectedIndex.wrappedValue ?
                            RoundedRectangle(cornerRadius: 4).stroke(Color.primary, lineWidth: 1.5) : nil
                        )
                        .shadow(color: .black.opacity(0.1), radius: 0.5)
                        .onTapGesture {
                            if lastTapIndex.wrappedValue == i {
                                lastTapIndex.wrappedValue = nil
                                let initialColor = presets.wrappedValue[i]
                                #if os(macOS)
                                MacColorPanelCoordinator.shared.present(
                                    initialColor: initialColor,
                                    supportsOpacity: false,
                                    owner: colorPanelOwnerID
                                ) { newColor in
                                    if presets.wrappedValue.indices.contains(i) {
                                        presets.wrappedValue[i] = newColor
                                        if selectedIndex.wrappedValue == i {
                                            selected.wrappedValue = newColor
                                        }
                                    }
                                }
                                #else
                                activeColorEdit = ActiveColorEdit(index: i, initialColor: initialColor) { newColor in
                                    if presets.wrappedValue.indices.contains(i) {
                                        presets.wrappedValue[i] = newColor
                                        if selectedIndex.wrappedValue == i {
                                            selected.wrappedValue = newColor
                                        }
                                    }
                                }
                                #endif
                            } else {
                                lastTapIndex.wrappedValue = i
                                if let onSingleSelect {
                                    onSingleSelect(i)
                                } else {
                                    selected.wrappedValue = color
                                    selectedIndex.wrappedValue = i
                                }
                                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                                    if lastTapIndex.wrappedValue == i {
                                        lastTapIndex.wrappedValue = nil
                                    }
                                }
                            }
                        }
                        .pointingHand()
                }
            }
        }
    }

    #if os(macOS)
    @State private var colorPanelOwnerID = UUID()
    #else
    private struct ActiveColorEdit: Identifiable {
        let id = UUID()
        let index: Int
        let initialColor: Color
        let onSelect: (Color) -> Void
    }

    @State private var activeColorEdit: ActiveColorEdit?
    #endif

    private struct ColorPickerView: View {
        let currentColor: Color
        let onSelect: (Color) -> Void
        @Environment(\.dismiss) private var dismiss
        @State private var color: Color = .black

        var body: some View {
            VStack(spacing: 20) {
                ColorPicker("Choose color", selection: $color)
                    .labelsHidden()
                    .padding()
                Button("Done") {
                    onSelect(color)
                    dismiss()
                }
                .liquidGlassProminentButton()
            }
            .padding()
            .frame(width: 300, height: 400)
            .onAppear { color = currentColor }
        }
    }

    @State private var lastPenTapIndex: Int?
    @State private var lastSharpieTapIndex: Int?
    @State private var lastHighlighterTapIndex: Int?
    @State private var lastFillTapIndex: Int?
    @State private var lastShapeTapIndex: Int?
    @State private var lastTextTapIndex: Int?

    // MARK: - Pen

    private var penSettings: some View {
        HStack(spacing: 12) {
            squarePresetRow(presets: model.appSettings.isDarkMode ? $model.penSettings.darkPresets : $model.penSettings.lightPresets,
                           selected: model.appSettings.isDarkMode ? $model.penSettings.darkColor : $model.penSettings.lightColor,
                           selectedIndex: $model.penPresetIndex,
                           lastTapIndex: $lastPenTapIndex)

            // Width picker: dots of varying size (2–5pt)
            HStack(spacing: 4) {
                ForEach(model.penSettings.widthOptions, id: \.self) { w in
                    Button(action: { model.penSettings.thickness = w }) {
                        Circle()
                            .fill(model.penSettings.thickness == w ? Color.accentColor : Color.primary.opacity(0.4))
                            .frame(width: 4 + w * 2, height: 4 + w * 2)
                            .overlay(
                                model.penSettings.thickness == w ?
                                Circle().stroke(Color.primary, lineWidth: 1) : nil
                            )
                            .frame(width: 24, height: 24)
                            .contentShape(Circle())
                            .pencilHoverEffectCircle()
                    }
                    .buttonStyle(.plain)
                    .pointingHand()
                }
            }
        }
    }

    // MARK: - Sharpie

    private var sharpieSettings: some View {
        HStack(spacing: 12) {
            squarePresetRow(presets: model.appSettings.isDarkMode ? $model.sharpieSettings.darkPresets : $model.sharpieSettings.lightPresets,
                           selected: model.appSettings.isDarkMode ? $model.sharpieSettings.darkColor : $model.sharpieSettings.lightColor,
                           selectedIndex: $model.sharpiePresetIndex,
                           lastTapIndex: $lastSharpieTapIndex)

            // Width picker: dots of varying size (4–10pt)
            HStack(spacing: 4) {
                ForEach(model.sharpieSettings.widthOptions, id: \.self) { w in
                    Button(action: { model.sharpieSettings.thickness = w }) {
                        Circle()
                            .fill(model.sharpieSettings.thickness == w ? Color.accentColor : Color.primary.opacity(0.4))
                            .frame(width: 4 + w * 2, height: 4 + w * 2)
                            .overlay(
                                model.sharpieSettings.thickness == w ?
                                Circle().stroke(Color.primary, lineWidth: 1) : nil
                            )
                            .frame(width: 24, height: 24)
                            .contentShape(Circle())
                            .pencilHoverEffectCircle()
                    }
                    .buttonStyle(.plain)
                    .pointingHand()
                }
            }
        }
    }

    // MARK: - Highlighter

    private var highlighterSettings: some View {
        HStack(spacing: 12) {
            squarePresetRow(
                presets: model.appSettings.isDarkMode ? $model.highlighterSettings.darkPresets : $model.highlighterSettings.lightPresets,
                selected: model.appSettings.isDarkMode ? $model.highlighterSettings.darkColor : $model.highlighterSettings.lightColor,
                selectedIndex: $model.highlighterPresetIndex,
                lastTapIndex: $lastHighlighterTapIndex
            )

            Divider().frame(height: 24)

            // Width picker (10–36pt)
            HStack(spacing: 4) {
                ForEach(model.highlighterSettings.widthOptions, id: \.self) { w in
                    let dotSize = min(22, 6 + w * 0.42)
                    Button(action: { model.highlighterSettings.thickness = w }) {
                        Circle()
                            .fill(abs(model.highlighterSettings.thickness - w) < 0.5 ? Color.accentColor : Color.primary.opacity(0.4))
                            .frame(width: dotSize, height: dotSize)
                            .overlay(
                                abs(model.highlighterSettings.thickness - w) < 0.5 ?
                                Circle().stroke(Color.primary, lineWidth: 1) : nil
                            )
                            .frame(width: 24, height: 24)
                            .contentShape(Circle())
                            .pencilHoverEffectCircle()
                    }
                    .buttonStyle(.plain)
                    .help("Width \(Int(w)) pt")
                    .pointingHand()
                }
            }

            Divider().frame(height: 24)

            // Opacity cycle button (25% -> 38% -> 52%)
            Button(action: cycleHighlighterOpacity) {
                ZStack {
                    CheckerboardSwatch()
                    RoundedRectangle(cornerRadius: 6)
                        .fill(model.highlighterColor.opacity(model.highlighterSettings.opacity))
                }
                .frame(width: 26, height: 26)
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .overlay(
                    RoundedRectangle(cornerRadius: 6)
                        .stroke(Color.primary.opacity(0.25), lineWidth: 1)
                )
                .contentShape(RoundedRectangle(cornerRadius: 6))
                .pencilHoverEffect(cornerRadius: 6)
            }
            .buttonStyle(.plain)
            .help("Opacity: \(Int((model.highlighterSettings.opacity * 100).rounded()))% (tap to cycle 25% / 38% / 52%)")
            .pointingHand()
        }
    }

    private func cycleHighlighterOpacity() {
        let options = model.highlighterSettings.opacityOptions
        guard !options.isEmpty else { return }
        if let idx = options.firstIndex(where: { abs($0 - model.highlighterSettings.opacity) < 0.02 }) {
            model.highlighterSettings.opacity = options[(idx + 1) % options.count]
        } else {
            model.highlighterSettings.opacity = options[0]
        }
    }

    // MARK: - Fill

    private var fillSettings: some View {
        HStack(spacing: 12) {
            squarePresetRow(
                presets: model.appSettings.isDarkMode ? $model.fillSettings.darkPresets : $model.fillSettings.lightPresets,
                selected: model.appSettings.isDarkMode ? $model.fillSettings.darkColor : $model.fillSettings.lightColor,
                selectedIndex: $model.fillPresetIndex,
                lastTapIndex: $lastFillTapIndex
            )

            Divider().frame(height: 24)

            // Single opacity swatch cycling 25% -> 50% -> 75% -> 100% -> 25%
            Button(action: cycleFillOpacity) {
                ZStack {
                    CheckerboardSwatch()
                    RoundedRectangle(cornerRadius: 6)
                        .fill(model.fillColor.opacity(model.fillSettings.opacity))
                }
                .frame(width: 26, height: 26)
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .overlay(
                    RoundedRectangle(cornerRadius: 6)
                        .stroke(Color.primary.opacity(0.25), lineWidth: 1)
                )
                .contentShape(RoundedRectangle(cornerRadius: 6))
                .pencilHoverEffect(cornerRadius: 6)
            }
            .buttonStyle(.plain)
            .help("Opacity: \(Int((model.fillSettings.opacity * 100).rounded()))% (tap to cycle 25% / 50% / 75% / 100%)")
            .pointingHand()

            // Single icon-only cycle button for Gap Closing: Strict (0) -> Auto (2.5) -> Wide (5)
            Button(action: cycleFillGapTolerance) {
                Image(systemName: fillGapIcon)
                    .font(.system(size: 12, weight: .medium))
                    .frame(width: 26, height: 26)
                    .background(Color.primary.opacity(0.08))
                    .foregroundColor(.primary)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                    .contentShape(RoundedRectangle(cornerRadius: 6))
                    .pencilHoverEffect(cornerRadius: 6)
            }
            .buttonStyle(.plain)
            .help("Gap Closing: \(fillGapLabel) (tap to cycle Strict / Auto / Wide)")
            .pointingHand()

            // Icon-only toggle between Replace (default, no blending) and Blend
            Button(action: {
                model.fillSettings.overlapMode = model.fillSettings.overlapMode == .replace ? .blend : .replace
            }) {
                Image(systemName: model.fillSettings.overlapMode == .replace ? "square.filled.on.square" : "square.on.square")
                    .font(.system(size: 12, weight: .medium))
                    .frame(width: 26, height: 26)
                    .background(model.fillSettings.overlapMode == .blend ? Color.accentColor : Color.primary.opacity(0.08))
                    .foregroundColor(model.fillSettings.overlapMode == .blend ? .white : .primary)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                    .contentShape(RoundedRectangle(cornerRadius: 6))
                    .pencilHoverEffect(cornerRadius: 6)
            }
            .buttonStyle(.plain)
            .help(model.fillSettings.overlapMode == .replace
                  ? "Replace Mode: refilling replaces the existing color (tap to switch to Blend)"
                  : "Blend Mode: refilling layers colors together (tap to switch to Replace)")
            .pointingHand()

            Divider().frame(height: 24)

            // Toggle: Auto-Close drawn fill shape vs. Require Closed Loop
            Button(action: {
                model.fillSettings.autoCloseDrawnShape.toggle()
            }) {
                Image(systemName: model.fillSettings.autoCloseDrawnShape ? "circle.inset.filled" : "circle.dashed")
                    .font(.system(size: 12, weight: .medium))
                    .frame(width: 26, height: 26)
                    .background(model.fillSettings.autoCloseDrawnShape ? Color.accentColor : Color.primary.opacity(0.08))
                    .foregroundColor(model.fillSettings.autoCloseDrawnShape ? .white : .primary)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                    .contentShape(RoundedRectangle(cornerRadius: 6))
                    .pencilHoverEffect(cornerRadius: 6)
            }
            .buttonStyle(.plain)
            .help(model.fillSettings.autoCloseDrawnShape
                  ? "Drawn Fill: Auto-Close on release (tap to require closed loop)"
                  : "Drawn Fill: Require Closed Loop (tap to auto-close on release)")
            .pointingHand()

            // Toggle: Outline border (in Pen color & width) on drawn fill shape
            Button(action: {
                model.fillSettings.drawOutline.toggle()
            }) {
                Image(systemName: model.fillSettings.drawOutline ? "square" : "square.dashed")
                    .font(.system(size: 12, weight: .semibold))
                    .frame(width: 26, height: 26)
                    .background(model.fillSettings.drawOutline ? Color.accentColor : Color.primary.opacity(0.08))
                    .foregroundColor(model.fillSettings.drawOutline ? .white : .primary)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                    .contentShape(RoundedRectangle(cornerRadius: 6))
                    .pencilHoverEffect(cornerRadius: 6)
            }
            .buttonStyle(.plain)
            .help(model.fillSettings.drawOutline
                  ? "Outline: On (uses Pen color & width — tap for fill only)"
                  : "Outline: Off (fill only — tap to draw Pen-colored border)")
            .pointingHand()
        }
    }

    private var fillGapLabel: String {
        if model.fillSettings.gapTolerance < 1.0 { return "Strict" }
        if model.fillSettings.gapTolerance < 4.0 { return "Auto" }
        return "Wide"
    }

    private var fillGapIcon: String {
        if model.fillSettings.gapTolerance < 1.0 { return "lock.fill" }
        if model.fillSettings.gapTolerance < 4.0 { return "wand.and.stars" }
        return "arrow.left.and.right"
    }

    private var eraseTargetIcon: String {
        switch model.eraserSettings.eraseTarget {
        case .all: return "square.stack.3d.up"
        case .pen: return "pencil.tip"
        case .sharpie: return "pencil.line"
        case .highlighter: return "highlighter"
        case .fill: return "paint.bucket.classic"
        }
    }

    private func cycleEraseTarget() {
        let all = EraseTarget.allCases
        if let idx = all.firstIndex(of: model.eraserSettings.eraseTarget) {
            model.eraserSettings.eraseTarget = all[(idx + 1) % all.count]
        } else {
            model.eraserSettings.eraseTarget = .all
        }
    }

    private func cycleFillOpacity() {
        let options = model.fillSettings.opacityOptions
        guard !options.isEmpty else { return }
        if let idx = options.firstIndex(where: { abs($0 - model.fillSettings.opacity) < 0.01 }) {
            model.fillSettings.opacity = options[(idx + 1) % options.count]
        } else {
            model.fillSettings.opacity = options[0]
        }
    }

    private func cycleFillGapTolerance() {
        if model.fillSettings.gapTolerance < 1.0 {
            model.fillSettings.gapTolerance = 2.5
        } else if model.fillSettings.gapTolerance < 4.0 {
            model.fillSettings.gapTolerance = 5.0
        } else {
            model.fillSettings.gapTolerance = 0
        }
    }

    // MARK: - Shape

    private var shapeSettings: some View {
        HStack(spacing: 12) {
            HStack(spacing: 3) {
                ForEach(ShapeKind.allCases) { kind in
                    Button(action: {
                        model.shapeSettings.kind = kind
                        if kind == .line {
                            model.shapeSettings.startArrowhead = .none
                            model.shapeSettings.endArrowhead = .none
                        } else if kind == .arrow {
                            if model.shapeSettings.startArrowhead == .none && model.shapeSettings.endArrowhead == .none {
                                model.shapeSettings.endArrowhead = .arrow
                            }
                        }
                    }) {
                        Image(systemName: kind.systemImage)
                            .font(.system(size: 13, weight: .medium))
                            .frame(width: 26, height: 26)
                            .background(model.shapeSettings.kind == kind ? Color.accentColor : Color.clear)
                            .foregroundColor(model.shapeSettings.kind == kind ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .help(kind.title)
                    .pointingHand()
                }
            }

            Divider().frame(height: 24)

            squarePresetRow(
                presets: model.appSettings.isDarkMode ? $model.shapeSettings.darkPresets : $model.shapeSettings.lightPresets,
                selected: model.appSettings.isDarkMode ? $model.shapeSettings.darkColor : $model.shapeSettings.lightColor,
                selectedIndex: $model.shapePresetIndex,
                lastTapIndex: $lastShapeTapIndex
            )

            Divider().frame(height: 24)

            HStack(spacing: 4) {
                ForEach(model.shapeSettings.widthOptions, id: \.self) { w in
                    Button(action: { model.shapeSettings.lineWidth = w }) {
                        Circle()
                            .fill(model.shapeSettings.lineWidth == w ? Color.accentColor : Color.primary.opacity(0.4))
                            .frame(width: 4 + w * 2, height: 4 + w * 2)
                            .overlay(
                                model.shapeSettings.lineWidth == w ?
                                Circle().stroke(Color.primary, lineWidth: 1) : nil
                            )
                            .frame(width: 22, height: 22)
                            .contentShape(Circle())
                            .pencilHoverEffectCircle()
                    }
                    .buttonStyle(.plain)
                    .pointingHand()
                }
            }

            if model.shapeSettings.kind.isLineLike {
                Divider().frame(height: 24)

                HStack(spacing: 3) {
                    ForEach(ConnectorStyle.allCases) { style in
                        Button(action: { model.shapeSettings.connectorStyle = style }) {
                            Image(systemName: style.systemImage)
                                .font(.system(size: 12, weight: .medium))
                                .frame(width: 26, height: 26)
                                .background(model.shapeSettings.connectorStyle == style ? Color.accentColor : Color.primary.opacity(0.08))
                                .foregroundColor(model.shapeSettings.connectorStyle == style ? .white : .primary)
                                .clipShape(RoundedRectangle(cornerRadius: 6))
                                .contentShape(RoundedRectangle(cornerRadius: 6))
                                .pencilHoverEffect(cornerRadius: 6)
                        }
                        .buttonStyle(.plain)
                        .help("\(style.title) Connector")
                        .pointingHand()
                    }
                }

                Divider().frame(height: 24)

                HStack(spacing: 3) {
                    Button(action: {
                        model.shapeSettings.startArrowhead = model.shapeSettings.startArrowhead.next
                    }) {
                        Image(systemName: model.shapeSettings.startArrowhead.startSystemImage)
                            .font(.system(size: 11, weight: .semibold))
                            .frame(width: 26, height: 26)
                            .background(model.shapeSettings.startArrowhead != .none ? Color.accentColor : Color.primary.opacity(0.08))
                            .foregroundColor(model.shapeSettings.startArrowhead != .none ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .help("Start Cap: \(model.shapeSettings.startArrowhead.title) (tap to cycle)")
                    .pointingHand()

                    Button(action: {
                        let tmp = model.shapeSettings.startArrowhead
                        model.shapeSettings.startArrowhead = model.shapeSettings.endArrowhead
                        model.shapeSettings.endArrowhead = tmp
                    }) {
                        Image(systemName: "arrow.left.arrow.right")
                            .font(.system(size: 11, weight: .medium))
                            .frame(width: 26, height: 26)
                            .background(Color.primary.opacity(0.08))
                            .foregroundColor(.primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .help("Swap Start & End Arrowheads")
                    .pointingHand()

                    Button(action: {
                        model.shapeSettings.endArrowhead = model.shapeSettings.endArrowhead.next
                    }) {
                        Image(systemName: model.shapeSettings.endArrowhead.systemImage)
                            .font(.system(size: 11, weight: .semibold))
                            .frame(width: 26, height: 26)
                            .background(model.shapeSettings.endArrowhead != .none ? Color.accentColor : Color.primary.opacity(0.08))
                            .foregroundColor(model.shapeSettings.endArrowhead != .none ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .help("End Cap: \(model.shapeSettings.endArrowhead.title) (tap to cycle)")
                    .pointingHand()

                    Button(action: {
                        model.shapeSettings.strokeDash = model.shapeSettings.strokeDash.next
                    }) {
                        Image(systemName: model.shapeSettings.strokeDash.systemImage)
                            .font(.system(size: 11, weight: .semibold))
                            .frame(width: 26, height: 26)
                            .background(model.shapeSettings.strokeDash != .solid ? Color.accentColor : Color.primary.opacity(0.08))
                            .foregroundColor(model.shapeSettings.strokeDash != .solid ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .help("Line Style: \(model.shapeSettings.strokeDash.title) (tap to cycle)")
                    .pointingHand()
                }
            } else {
                Divider().frame(height: 24)

                Button(action: { model.shapeSettings.isFilled.toggle() }) {
                    Image(systemName: model.shapeSettings.isFilled ? "square.fill" : "square")
                        .font(.system(size: 13, weight: .medium))
                        .frame(width: 26, height: 26)
                        .background(model.shapeSettings.isFilled ? Color.accentColor : Color.primary.opacity(0.08))
                        .foregroundColor(model.shapeSettings.isFilled ? .white : .primary)
                        .clipShape(RoundedRectangle(cornerRadius: 6))
                        .contentShape(RoundedRectangle(cornerRadius: 6))
                        .pencilHoverEffect(cornerRadius: 6)
                }
                .buttonStyle(.plain)
                .help(model.shapeSettings.isFilled ? "Filled Shape (tap for Outline Only)" : "Outline Only (tap for Translucent Fill)")
                .pointingHand()
            }
        }
    }

    // MARK: - Text

    private var textSettings: some View {
        let currentSize = Int(round(model.activeTextFontSize))
        let fmt = model.activeTextFormatState
        return VStack(spacing: 7) {
            // Row 1: Color presets + Font Size Stepper (- [size] +)
            HStack(spacing: 10) {
                squarePresetRow(
                    presets: model.appSettings.isDarkMode ? $model.textSettings.darkPresets : $model.textSettings.lightPresets,
                    selected: model.appSettings.isDarkMode ? $model.textSettings.darkColor : $model.textSettings.lightColor,
                    selectedIndex: $model.textPresetIndex,
                    lastTapIndex: $lastTextTapIndex,
                    onSingleSelect: { idx in
                        if model.isEditingText && model.editingTextSelection.length > 0 {
                            model.dispatchTextFormatCommand(.setColorPreset(idx))
                        } else {
                            model.selectTextPreset(idx)
                        }
                    }
                )

                Divider().frame(height: 20)

                // Font Size Stepper: - [size] +
                HStack(spacing: 2) {
                    Button(action: {
                        let next = max(8, model.activeTextFontSize - 2)
                        model.setTextFontSize(next)
                    }) {
                        Image(systemName: "minus")
                            .font(.system(size: 11, weight: .bold))
                            .frame(width: 24, height: 24)
                            .background(Color.primary.opacity(0.08))
                            .foregroundColor(currentSize <= 8 ? .secondary.opacity(0.45) : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .disabled(currentSize <= 8)
                    .fastTooltip("Decrease Font Size")
                    .pointingHand()

                    Text("\(currentSize)")
                        .font(.system(size: 12, weight: .semibold).monospacedDigit())
                        .frame(minWidth: 28, minHeight: 24)
                        .foregroundColor(.primary)

                    Button(action: {
                        let next = min(144, model.activeTextFontSize + 2)
                        model.setTextFontSize(next)
                    }) {
                        Image(systemName: "plus")
                            .font(.system(size: 11, weight: .bold))
                            .frame(width: 24, height: 24)
                            .background(Color.primary.opacity(0.08))
                            .foregroundColor(currentSize >= 144 ? .secondary.opacity(0.45) : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .disabled(currentSize >= 144)
                    .fastTooltip("Increase Font Size")
                    .pointingHand()
                }
            }

            Divider()

            // Row 2: Live WYSIWYG rich-text formatting buttons
            HStack(spacing: 5) {
                textFormatButton(
                    systemImage: "bold",
                    tooltip: "Bold",
                    shortcut: "⌘B",
                    isActive: model.isEditingText ? fmt.isBold : model.activeTextIsBold
                ) {
                    if model.isEditingText {
                        model.dispatchTextFormatCommand(.toggleBold)
                    } else {
                        model.toggleTextBold()
                    }
                }
                textFormatButton(
                    systemImage: "italic",
                    tooltip: "Italic",
                    shortcut: "⌘I",
                    isActive: model.isEditingText && fmt.isItalic
                ) {
                    if model.isEditingText {
                        model.dispatchTextFormatCommand(.toggleItalic)
                    } else {
                        model.applyTextFormat(open: "*", close: "*")
                    }
                }
                textFormatButton(
                    systemImage: "underline",
                    tooltip: "Underline",
                    shortcut: "⌘U",
                    isActive: model.isEditingText && fmt.isUnderline
                ) {
                    if model.isEditingText {
                        model.dispatchTextFormatCommand(.toggleUnderline)
                    } else {
                        model.applyTextFormat(open: "<u>", close: "</u>")
                    }
                }
                textFormatButton(
                    systemImage: "strikethrough",
                    tooltip: "Strikethrough",
                    shortcut: "⌘⇧X",
                    isActive: model.isEditingText && fmt.isStrikethrough
                ) {
                    if model.isEditingText {
                        model.dispatchTextFormatCommand(.toggleStrikethrough)
                    } else {
                        model.applyTextFormat(open: "~~", close: "~~")
                    }
                }
                textFormatButton(
                    systemImage: "chevron.left.forwardslash.chevron.right",
                    tooltip: "Inline Code",
                    shortcut: "⌘E",
                    isActive: model.isEditingText && fmt.isCode
                ) {
                    if model.isEditingText {
                        model.dispatchTextFormatCommand(.toggleCode)
                    } else {
                        model.applyTextFormat(open: "`", close: "`")
                    }
                }

                Divider().frame(height: 18).padding(.horizontal, 2)

                textFormatButton(
                    systemImage: "textformat.superscript",
                    tooltip: "Superscript",
                    shortcut: "⌘⇧.",
                    isActive: model.isEditingText && fmt.isSuperscript
                ) {
                    if model.isEditingText {
                        model.dispatchTextFormatCommand(.toggleSuperscript)
                    } else {
                        model.applyTextFormat(open: "<sup>", close: "</sup>")
                    }
                }
                textFormatButton(
                    systemImage: "textformat.subscript",
                    tooltip: "Subscript",
                    shortcut: "⌘⇧,",
                    isActive: model.isEditingText && fmt.isSubscript
                ) {
                    if model.isEditingText {
                        model.dispatchTextFormatCommand(.toggleSubscript)
                    } else {
                        model.applyTextFormat(open: "<sub>", close: "</sub>")
                    }
                }
            }
        }
    }

    private func textFormatButton(
        systemImage: String,
        tooltip: String,
        shortcut: String,
        isActive: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 12.5, weight: .semibold))
                .frame(width: 28, height: 24)
                .background(isActive ? Color.accentColor : Color.primary.opacity(0.08))
                .foregroundColor(isActive ? .white : .primary)
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .contentShape(RoundedRectangle(cornerRadius: 6))
                .pencilHoverEffect(cornerRadius: 6)
        }
        .buttonStyle(.plain)
        .fastTooltip(tooltip, shortcut: shortcut)
        .pointingHand()
    }

    // MARK: - Eraser

    private var eraserSettings: some View {
        HStack(spacing: 12) {
            // Mode icons
            HStack(spacing: 4) {
                ForEach(EraserMode.allCases, id: \.self) { mode in
                    Button(action: { model.eraserSettings.mode = mode }) {
                        Image(systemName: mode == .partial ? "circle.dotted" : "circle.fill")
                            .font(.title3)
                            .frame(width: 32, height: 32)
                            .background(model.eraserSettings.mode == mode ? Color.accentColor : Color.clear)
                            .foregroundColor(model.eraserSettings.mode == mode ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .pointingHand()
                }
            }

            Divider().frame(height: 24)

            // Cycle pill for Erase Target: All -> Pen -> Sharpie -> Highlighter -> Fill
            Button(action: cycleEraseTarget) {
                HStack(spacing: 5) {
                    Image(systemName: eraseTargetIcon)
                        .font(.system(size: 13.5, weight: .semibold))
                    Text(model.eraserSettings.eraseTarget.rawValue)
                        .font(.system(size: 12, weight: .semibold))
                        .lineLimit(1)
                }
                .padding(.horizontal, 9)
                .frame(height: 32)
                .background(model.eraserSettings.eraseTarget == .all ? Color.primary.opacity(0.08) : Color.accentColor)
                .foregroundColor(model.eraserSettings.eraseTarget == .all ? .primary : .white)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .pencilHoverEffect(cornerRadius: 8)
            }
            .buttonStyle(.plain)
            .help("Erase Target: \(model.eraserSettings.eraseTarget.rawValue) (tap to cycle All / Pen / Sharpie / Highlighter / Fill)")
            .pointingHand()

            Divider().frame(height: 24)

            // Size dots
            HStack(spacing: 6) {
                ForEach([10, 20, 30, 40, 50, 60], id: \.self) { s in
                    Button(action: { model.eraserSettings.size = CGFloat(s) }) {
                        Circle()
                            .fill(Int(model.eraserSettings.size) == s ? Color.accentColor : Color.primary.opacity(0.4))
                            .frame(width: CGFloat(s) * 0.4 + 4, height: CGFloat(s) * 0.4 + 4)
                            .overlay(
                                Int(model.eraserSettings.size) == s ?
                                Circle().stroke(Color.primary, lineWidth: 1) : nil
                            )
                            .contentShape(Circle())
                            .pencilHoverEffectCircle()
                    }
                    .buttonStyle(.plain)
                    .pointingHand()
                }
            }
        }
    }
}

private struct CheckerboardSwatch: View {
    var body: some View {
        Canvas { context, size in
            let cell: CGFloat = 5
            let light = Color.white
            let dark = Color.gray.opacity(0.32)
            var y: CGFloat = 0
            var row = 0
            while y < size.height {
                var x: CGFloat = 0
                var col = 0
                while x < size.width {
                    let color = (row + col).isMultiple(of: 2) ? light : dark
                    context.fill(Path(CGRect(x: x, y: y, width: cell, height: cell)), with: .color(color))
                    x += cell
                    col += 1
                }
                y += cell
                row += 1
            }
        }
    }
}
