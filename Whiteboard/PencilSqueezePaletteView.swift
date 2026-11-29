import SwiftUI

/// Freeform / Element-inspired circular radial Liquid Glass palette summoned directly
/// around the Apple Pencil Pro tip on squeeze (iPadOS + macOS Sidecar).
///
/// - Tap a tool to switch to it.
/// - Tap an already-selected tool again (extra tap) to reveal its options:
///   - Select -> radial Select Options ring (Copy, Paste, Duplicate, Recolor, Shrink, Grow, Rotate, Delete)
///   - Pen / Sharpie / Fill / Shapes / Text / Eraser -> contextual `ToolSettingsView` strip below the ring
struct PencilSqueezePaletteView: View {
    @Bindable var model: DrawingModel
    var onDismiss: () -> Void

    enum RingMode: Equatable {
        case tools
        case colors
        case selectOptions
    }

    @State private var ringMode: RingMode = .tools
    @State private var expandedToolOptions: Tool? = nil

    /// Outer ring diameter (pt) and overall bounding box including the compact Undo/Redo pill below.
    static let ringDiameter: CGFloat = 224
    static let ringRadius: CGFloat = 78
    static let estimatedSize = CGSize(width: 236, height: 274)

    /// Clamps the circular wheel center cleanly inside the viewport so it surrounds
    /// the Pencil tip without ever clipping off-screen.
    static func clampedCenter(
        for raw: CGPoint,
        in containerSize: CGSize,
        paletteSize: CGSize = estimatedSize,
        margin: CGFloat = 14
    ) -> CGPoint {
        let halfW = paletteSize.width / 2
        let halfH = paletteSize.height / 2
        let maxX = max(halfW + margin, containerSize.width - halfW - margin)
        let maxY = max(halfH + margin, containerSize.height - halfH - margin)
        let clampedX = min(max(raw.x, halfW + margin), maxX)
        let clampedY = min(max(raw.y, halfH + margin), maxY)
        return CGPoint(x: clampedX, y: clampedY)
    }

    /// 7 tools around the 8-slot radial wheel; slot 7 (top-left) is the active Color / Swatch ring toggle.
    private static let toolSlots: [(index: Int, tool: Tool, icon: String, title: String)] = [
        (0, .pen, "pencil.tip", "Pen"),
        (1, .sharpie, "highlighter", "Sharpie"),
        (2, .shape, "square.on.circle", "Shapes"),
        (3, .text, "character.textbox", "Text"),
        (4, .fill, "paint.bucket.classic", "Fill"),
        (5, .select, "lasso", "Select"),
        (6, .eraser, "eraser", "Eraser"),
    ]

    private var activeToolColor: Color {
        switch model.currentTool {
        case .pen: return model.penColor
        case .sharpie: return model.sharpieColor
        case .fill: return model.fillColor
        case .shape: return model.shapeColor
        case .text: return model.textColor
        default: return model.penColor
        }
    }

    private var activeToolPresets: [Color] {
        switch model.currentTool {
        case .pen: return model.penPresets
        case .sharpie: return model.sharpiePresets
        case .fill: return model.fillPresets
        case .shape: return model.shapePresets
        case .text: return model.textPresets
        default: return model.penPresets
        }
    }

    private var activePresetIndex: Int {
        switch model.currentTool {
        case .pen: return model.penPresetIndex
        case .sharpie: return model.sharpiePresetIndex
        case .fill: return model.fillPresetIndex
        case .shape: return model.shapePresetIndex
        case .text: return model.textPresetIndex
        default: return model.penPresetIndex
        }
    }

    private func selectPreset(_ idx: Int) {
        if model.currentTool == .select && model.hasSelectedItems {
            let presets = model.penPresets
            if presets.indices.contains(idx) {
                model.recolorSelected(to: presets[idx], presetIndex: idx)
            }
            return
        }
        switch model.currentTool {
        case .pen:
            model.penPresetIndex = idx
            if model.appSettings.isDarkMode {
                model.penSettings.darkColor = model.penSettings.darkPresets[idx]
            } else {
                model.penSettings.lightColor = model.penSettings.lightPresets[idx]
            }
        case .sharpie:
            model.sharpiePresetIndex = idx
            if model.appSettings.isDarkMode {
                model.sharpieSettings.darkColor = model.sharpieSettings.darkPresets[idx]
            } else {
                model.sharpieSettings.lightColor = model.sharpieSettings.lightPresets[idx]
            }
        case .fill:
            model.fillPresetIndex = idx
            if model.appSettings.isDarkMode {
                model.fillSettings.darkColor = model.fillSettings.darkPresets[idx]
            } else {
                model.fillSettings.lightColor = model.fillSettings.lightPresets[idx]
            }
        case .shape:
            model.shapePresetIndex = idx
            if model.appSettings.isDarkMode {
                model.shapeSettings.darkColor = model.shapeSettings.darkPresets[idx]
            } else {
                model.shapeSettings.lightColor = model.shapeSettings.lightPresets[idx]
            }
        case .text:
            model.selectTextPreset(idx)
        default:
            model.penPresetIndex = idx
            if model.appSettings.isDarkMode {
                model.penSettings.darkColor = model.penSettings.darkPresets[idx]
            } else {
                model.penSettings.lightColor = model.penSettings.lightPresets[idx]
            }
        }
    }

    private func handleToolTap(_ tool: Tool) {
        if model.currentTool == tool {
            // Extra tap on the already-selected tool reveals its options.
            withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                if tool == .select {
                    expandedToolOptions = nil
                    ringMode = .selectOptions
                } else {
                    expandedToolOptions = (expandedToolOptions == tool) ? nil : tool
                }
            }
        } else {
            model.selectTool(tool)
            withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                expandedToolOptions = nil
            }
        }
    }

    private func slotOffset(index: Int, total: Int = 8, radius: CGFloat = ringRadius) -> CGSize {
        let angle = -CGFloat.pi / 2 + (2 * .pi * CGFloat(index) / CGFloat(total))
        return CGSize(width: cos(angle) * radius, height: sin(angle) * radius)
    }

    var body: some View {
        VStack(spacing: 10) {
            ZStack {
                // Circular Liquid Glass Donut Ring
                donutBackdrop

                switch ringMode {
                case .colors:
                    colorRingContent
                case .selectOptions:
                    selectOptionsRingContent
                case .tools:
                    toolsRingContent
                }
            }
            .frame(width: Self.ringDiameter, height: Self.ringDiameter)

            // Bottom contextual bar: expanded ToolSettingsView (on extra tap) or compact Undo/Redo pill
            if let optionsTool = expandedToolOptions, ringMode == .tools {
                ToolSettingsView(model: model, tool: optionsTool)
                    .transition(.opacity.combined(with: .scale(scale: 0.92)))
            } else {
                undoRedoCapsule
            }
        }
        .fixedSize(horizontal: true, vertical: true)
        .onTapGesture { } // prevent click-through to canvas
    }

    // MARK: - Ring Mode 1: Tools

    @ViewBuilder
    private var toolsRingContent: some View {
        ForEach(Self.toolSlots, id: \.index) { item in
            let isSelected = model.currentTool == item.tool
            let offset = slotOffset(index: item.index)
            Button {
                handleToolTap(item.tool)
            } label: {
                ZStack {
                    Image(systemName: item.icon)
                        .font(.system(size: 16, weight: isSelected ? .semibold : .medium))
                        .frame(width: 38, height: 38)
                        .background(isSelected ? Color.accentColor : Color.clear)
                        .foregroundColor(isSelected ? .white : .primary)
                        .clipShape(Circle())

                    // Subtle indicator dot when an extra tap on the active tool opens options
                    if isSelected {
                        Circle()
                            .fill(Color.white.opacity(0.9))
                            .frame(width: 4, height: 4)
                            .offset(y: 13)
                    }
                }
                .contentShape(Circle())
                .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .help(isSelected ? "\(item.title) (tap again for options)" : item.title)
            .offset(offset)
            .pointingHand()
        }

        // Slot 7 (Top-Left): Active Color Swatch -> opens radial Color Wheel
        Button {
            withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                expandedToolOptions = nil
                ringMode = .colors
            }
        } label: {
            Circle()
                .fill(activeToolColor)
                .frame(width: 24, height: 24)
                .overlay(
                    Circle()
                        .strokeBorder(
                            AngularGradient(
                                colors: [.red, .orange, .yellow, .green, .blue, .purple, .red],
                                center: .center
                            ),
                            lineWidth: 2.5
                        )
                        .frame(width: 32, height: 32)
                )
                .frame(width: 38, height: 38)
                .contentShape(Circle())
                .pencilHoverEffect()
        }
        .buttonStyle(.plain)
        .help(model.currentTool == .select && model.hasSelectedItems ? "Recolor Selection" : "Colors")
        .offset(slotOffset(index: 7))
        .pointingHand()

        // Center hub: subtle dismiss button right over the squeeze point
        Button(action: onDismiss) {
            Image(systemName: "xmark")
                .font(.system(size: 13, weight: .semibold))
                .foregroundColor(.secondary)
                .frame(width: 44, height: 44)
                .background(Color.primary.opacity(0.06))
                .clipShape(Circle())
                .contentShape(Circle())
                .pencilHoverEffect()
        }
        .buttonStyle(.plain)
        .help("Dismiss Palette")
        .pointingHand()
    }

    // MARK: - Ring Mode 2: Colors

    @ViewBuilder
    private var colorRingContent: some View {
        let presets = Array(activeToolPresets.prefix(8))
        ForEach(Array(presets.enumerated()), id: \.offset) { idx, color in
            let isSelected = model.currentTool != .select && activePresetIndex == idx
            let offset = slotOffset(index: idx, total: max(presets.count, 1))
            Button {
                selectPreset(idx)
                withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                    ringMode = model.currentTool == .select ? .selectOptions : .tools
                }
            } label: {
                Circle()
                    .fill(color)
                    .frame(width: 26, height: 26)
                    .overlay(
                        Circle()
                            .stroke(isSelected ? Color.accentColor : Color.primary.opacity(0.22), lineWidth: isSelected ? 2.5 : 1)
                            .padding(isSelected ? -3.5 : 0)
                    )
                    .frame(width: 38, height: 38)
                    .contentShape(Circle())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .offset(offset)
            .pointingHand()
        }

        centerBackHub(title: model.currentTool == .select ? "Select" : "Tools") {
            ringMode = model.currentTool == .select ? .selectOptions : .tools
        }
    }

    // MARK: - Ring Mode 3: Select Options (revealed on extra tap of Select tool)

    @ViewBuilder
    private var selectOptionsRingContent: some View {
        let hasSelection = model.hasSelectedItems
        let canRecolor = !model.selectedStrokeIds.isEmpty || !model.selectedFillIds.isEmpty || !model.selectedShapeIds.isEmpty || !model.selectedTextIds.isEmpty

        // 0 (Top): Copy
        selectOptionSlot(index: 0, icon: "doc.on.doc", title: "Copy", enabled: hasSelection) {
            model.copySelected()
        }
        // 1 (Top-Right): Paste
        selectOptionSlot(index: 1, icon: "doc.on.clipboard", title: "Paste", enabled: true) {
            model.paste()
            onDismiss()
        }
        // 2 (Right): Duplicate
        selectOptionSlot(index: 2, icon: "plus.square.on.square", title: "Duplicate", enabled: hasSelection) {
            model.duplicateSelected()
        }
        // 3 (Bottom-Right): Grow (+15%)
        selectOptionSlot(index: 3, icon: "plus.magnifyingglass", title: "Enlarge Selection", enabled: hasSelection) {
            model.transformSelected(scale: 1.15, rotation: 0)
        }
        // 4 (Bottom): Delete
        selectOptionSlot(index: 4, icon: "trash", title: "Delete Selection", enabled: hasSelection, destructive: true) {
            model.deleteSelected()
            onDismiss()
        }
        // 5 (Bottom-Left): Shrink (-15%)
        selectOptionSlot(index: 5, icon: "minus.magnifyingglass", title: "Shrink Selection", enabled: hasSelection) {
            model.transformSelected(scale: 0.85, rotation: 0)
        }
        // 6 (Left): Rotate +15° (or Reset Rotation if already rotated and no further rotation needed)
        selectOptionSlot(index: 6, icon: "rotate.right", title: "Rotate +15°", enabled: hasSelection) {
            model.transformSelected(scale: 1.0, rotation: .pi / 12)
        }
        // 7 (Top-Left): Recolor (opens Color Ring)
        selectOptionSlot(index: 7, icon: "paintpalette", title: "Recolor Selection", enabled: canRecolor) {
            withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                ringMode = .colors
            }
        }

        centerBackHub(title: "Tools") {
            ringMode = .tools
        }
    }

    private func selectOptionSlot(
        index: Int,
        icon: String,
        title: String,
        enabled: Bool,
        destructive: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 15.5, weight: .medium))
                .frame(width: 38, height: 38)
                .foregroundColor(
                    !enabled
                        ? .secondary.opacity(0.35)
                        : (destructive ? .red : .primary)
                )
                .background(destructive && enabled ? Color.red.opacity(0.12) : Color.clear)
                .clipShape(Circle())
                .contentShape(Circle())
                .pencilHoverEffect()
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .help(title)
        .offset(slotOffset(index: index))
        .pointingHand()
    }

    private func centerBackHub(title: String, action: @escaping () -> Void) -> some View {
        Button {
            withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                action()
            }
        } label: {
            VStack(spacing: 2) {
                Image(systemName: "chevron.backward")
                    .font(.system(size: 13, weight: .semibold))
                Text(title)
                    .font(.system(size: 9.5, weight: .semibold))
            }
            .foregroundColor(.primary)
            .frame(width: 56, height: 56)
            .background(Color.primary.opacity(0.07))
            .clipShape(Circle())
            .contentShape(Circle())
            .pencilHoverEffect()
        }
        .buttonStyle(.plain)
        .help("Back to \(title)")
        .pointingHand()
    }

    // MARK: - Bottom Undo / Redo Capsule

    private var undoRedoCapsule: some View {
        HStack(spacing: 4) {
            Button {
                model.undo()
            } label: {
                Image(systemName: "arrow.uturn.backward")
                    .font(.system(size: 13, weight: .medium))
                    .frame(width: 32, height: 28)
                    .foregroundColor(model.canUndo ? .primary : .secondary.opacity(0.38))
                    .contentShape(Capsule())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .disabled(!model.canUndo)
            .help("Undo")
            .pointingHand()

            Divider().frame(height: 16)

            Button {
                model.redo()
            } label: {
                Image(systemName: "arrow.uturn.forward")
                    .font(.system(size: 13, weight: .medium))
                    .frame(width: 32, height: 28)
                    .foregroundColor(model.canRedo ? .primary : .secondary.opacity(0.38))
                    .contentShape(Capsule())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .disabled(!model.canRedo)
            .help("Redo")
            .pointingHand()
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .liquidGlassCapsule()
        .shadow(color: Color.black.opacity(model.appSettings.isDarkMode ? 0.45 : 0.14), radius: 10, x: 0, y: 4)
    }

    private var donutBackdrop: some View {
        let isDark = model.appSettings.isDarkMode
        return ZStack {
            Circle()
                .fill(.clear)
                .frame(width: Self.ringDiameter, height: Self.ringDiameter)
                .liquidGlassSurface(cornerRadius: Self.ringDiameter / 2)
                .mask(
                    ZStack {
                        Circle()
                            .frame(width: Self.ringDiameter, height: Self.ringDiameter)
                        Circle()
                            .frame(width: 86, height: 86)
                            .blendMode(.destinationOut)
                    }
                    .compositingGroup()
                )
                .shadow(color: Color.black.opacity(isDark ? 0.52 : 0.18), radius: 20, x: 0, y: 8)

            // Crisp outer & inner hairlines for glass definition
            Circle()
                .stroke(isDark ? Color.white.opacity(0.18) : Color.black.opacity(0.08), lineWidth: 0.75)
                .frame(width: Self.ringDiameter, height: Self.ringDiameter)
            Circle()
                .stroke(isDark ? Color.white.opacity(0.14) : Color.black.opacity(0.07), lineWidth: 0.75)
                .frame(width: 86, height: 86)
        }
        .allowsHitTesting(false)
    }
}
