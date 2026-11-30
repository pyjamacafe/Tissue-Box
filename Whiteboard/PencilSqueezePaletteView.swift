import SwiftUI

/// Freeform / Element-inspired circular radial Liquid Glass palette summoned directly
/// around the Apple Pencil Pro tip on squeeze (iPadOS + macOS Sidecar).
///
/// - Tap a tool to switch to it.
/// - Tap an already-selected tool again (extra tap) to flip the wheel into that tool's radial options ring:
///   - Pen / Sharpie -> stroke widths + Color Ring
///   - Fill -> opacity presets, gap closing, replace/blend + Color Ring
///   - Shapes -> 6 shape kinds + Style sub-ring (widths / fill / connector routing & caps) + Color Ring
///   - Text -> S/M/L/XL sizes, Bold, Italic, Underline + Color Ring
///   - Eraser -> partial/full mode, target layer + 5 sizes
///   - Select -> Copy, Paste, Duplicate, Enlarge, Delete, Shrink, Rotate +15°, Recolor
struct PencilSqueezePaletteView: View {
    @Bindable var model: DrawingModel
    var onDismiss: () -> Void

    indirect enum RingMode: Equatable {
        case tools
        case toolOptions(Tool)
        case shapeStyle
        case colors(returnTo: RingMode)
    }

    @State private var ringMode: RingMode = .tools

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
            // Extra tap on any already-selected tool reveals its radial options ring.
            withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                ringMode = .toolOptions(tool)
            }
        } else {
            model.selectTool(tool)
        }
    }

    private func slotOffset(index: Int, total: Int = 8, radius: CGFloat = ringRadius) -> CGSize {
        let safeTotal = max(total, 1)
        let angle = -CGFloat.pi / 2 + (2 * .pi * CGFloat(index) / CGFloat(safeTotal))
        return CGSize(width: cos(angle) * radius, height: sin(angle) * radius)
    }

    private func backLabel(for mode: RingMode) -> String {
        switch mode {
        case .tools: return "Tools"
        case .shapeStyle: return "Style"
        case .colors: return "Colors"
        case .toolOptions(let tool):
            switch tool {
            case .pen: return "Pen"
            case .sharpie: return "Sharpie"
            case .fill: return "Fill"
            case .shape: return "Shapes"
            case .text: return "Text"
            case .eraser: return "Eraser"
            case .pointer: return "Pointer"
            case .select: return "Lasso"
            }
        }
    }

    var body: some View {
        VStack(spacing: 10) {
            ZStack {
                // Circular Liquid Glass Donut Ring
                donutBackdrop

                switch ringMode {
                case .tools:
                    toolsRingContent
                case .colors(let returnTo):
                    colorRingContent(returnTo: returnTo)
                case .shapeStyle:
                    shapeStyleRingContent
                case .toolOptions(let tool):
                    toolOptionsRingContent(for: tool)
                }
            }
            .frame(width: Self.ringDiameter, height: Self.ringDiameter)

            undoRedoCapsule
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

                    // Subtle indicator dot when an extra tap opens this tool's radial options ring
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
        colorWheelTriggerSlot(
            index: 7,
            total: 8,
            returnTo: .tools,
            tooltip: model.currentTool == .select && model.hasSelectedItems ? "Recolor Selection" : "Colors"
        )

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
    private func colorRingContent(returnTo: RingMode) -> some View {
        let presets = Array(activeToolPresets.prefix(8))
        ForEach(Array(presets.enumerated()), id: \.offset) { idx, color in
            let isSelected = model.currentTool != .select && activePresetIndex == idx
            let offset = slotOffset(index: idx, total: max(presets.count, 1))
            Button {
                selectPreset(idx)
                withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                    ringMode = returnTo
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

        centerBackHub(title: backLabel(for: returnTo)) {
            ringMode = returnTo
        }
    }

    // MARK: - Ring Mode 3: Tool Options Dispatcher

    @ViewBuilder
    private func toolOptionsRingContent(for tool: Tool) -> some View {
        switch tool {
        case .pen:
            strokeWidthOptionsRing(
                widths: model.penSettings.widthOptions,
                currentWidth: model.penSettings.thickness,
                returnTo: .toolOptions(.pen),
                onSelectWidth: { model.penSettings.thickness = $0 }
            )
        case .sharpie:
            strokeWidthOptionsRing(
                widths: model.sharpieSettings.widthOptions,
                currentWidth: model.sharpieSettings.thickness,
                returnTo: .toolOptions(.sharpie),
                onSelectWidth: { model.sharpieSettings.thickness = $0 }
            )
        case .fill:
            fillOptionsRingContent
        case .shape:
            shapeOptionsRingContent
        case .text:
            textOptionsRingContent
        case .eraser:
            eraserOptionsRingContent
        case .pointer, .select:
            selectOptionsRingContent
        }
    }

    // MARK: - Pen / Sharpie Options Ring (5 Widths + Colors = 6 radial slots)

    @ViewBuilder
    private func strokeWidthOptionsRing(
        widths: [CGFloat],
        currentWidth: CGFloat,
        returnTo: RingMode,
        onSelectWidth: @escaping (CGFloat) -> Void
    ) -> some View {
        let total = widths.count + 1
        ForEach(Array(widths.enumerated()), id: \.offset) { idx, w in
            let isSelected = abs(currentWidth - w) < 0.01
            let dotSize = min(22, 5 + w * 3.5)
            Button {
                onSelectWidth(w)
            } label: {
                Circle()
                    .fill(isSelected ? Color.white : Color.primary.opacity(0.72))
                    .frame(width: dotSize, height: dotSize)
                    .frame(width: 38, height: 38)
                    .background(isSelected ? Color.accentColor : Color.clear)
                    .clipShape(Circle())
                    .contentShape(Circle())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .help("Width \(String(format: "%g", w)) pt")
            .offset(slotOffset(index: idx, total: total))
            .pointingHand()
        }

        colorWheelTriggerSlot(index: widths.count, total: total, returnTo: returnTo, tooltip: "Colors")

        centerBackHub(title: "Tools") {
            ringMode = .tools
        }
    }

    // MARK: - Fill Options Ring (4 Opacities + Gap + Blend + Colors = 7 radial slots)

    @ViewBuilder
    private var fillOptionsRingContent: some View {
        let opacities = model.fillSettings.opacityOptions
        let total = opacities.count + 3

        ForEach(Array(opacities.enumerated()), id: \.offset) { idx, op in
            let isSelected = abs(model.fillSettings.opacity - op) < 0.02
            let pct = Int((op * 100).rounded())
            Button {
                model.fillSettings.opacity = op
            } label: {
                ZStack {
                    Circle()
                        .fill(Color.primary.opacity(0.08))
                        .frame(width: 28, height: 28)
                    Circle()
                        .fill(model.fillColor.opacity(op))
                        .frame(width: 24, height: 24)
                    Text("\(pct)")
                        .font(.system(size: 8.5, weight: .bold))
                        .foregroundColor(op > 0.55 ? .white : .primary)
                        .shadow(color: Color.black.opacity(op > 0.55 ? 0.35 : 0), radius: 1)
                }
                .overlay(
                    Circle()
                        .stroke(isSelected ? Color.accentColor : Color.primary.opacity(0.22), lineWidth: isSelected ? 2.5 : 1)
                        .frame(width: 30, height: 30)
                )
                .frame(width: 38, height: 38)
                .contentShape(Circle())
                .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .help("Opacity \(pct)%")
            .offset(slotOffset(index: idx, total: total))
            .pointingHand()
        }

        // Gap Closing cycle (Strict -> Auto -> Wide)
        let gapIcon: String = {
            if model.fillSettings.gapTolerance < 1.0 { return "lock.fill" }
            if model.fillSettings.gapTolerance < 4.0 { return "wand.and.stars" }
            return "arrow.left.and.right"
        }()
        let gapLabel: String = {
            if model.fillSettings.gapTolerance < 1.0 { return "Strict" }
            if model.fillSettings.gapTolerance < 4.0 { return "Auto" }
            return "Wide"
        }()
        radialIconSlot(
            index: opacities.count,
            total: total,
            icon: gapIcon,
            title: "Gap Closing: \(gapLabel) (tap to cycle)",
            isActive: model.fillSettings.gapTolerance >= 4.0
        ) {
            if model.fillSettings.gapTolerance < 1.0 {
                model.fillSettings.gapTolerance = 2.5
            } else if model.fillSettings.gapTolerance < 4.0 {
                model.fillSettings.gapTolerance = 5.0
            } else {
                model.fillSettings.gapTolerance = 0
            }
        }

        // Replace / Blend toggle
        let isBlend = model.fillSettings.overlapMode == .blend
        radialIconSlot(
            index: opacities.count + 1,
            total: total,
            icon: isBlend ? "square.on.square" : "square.filled.on.square",
            title: isBlend ? "Blend Mode (tap for Replace)" : "Replace Mode (tap for Blend)",
            isActive: isBlend
        ) {
            model.fillSettings.overlapMode = isBlend ? .replace : .blend
        }

        colorWheelTriggerSlot(index: opacities.count + 2, total: total, returnTo: .toolOptions(.fill), tooltip: "Colors")

        centerBackHub(title: "Tools") {
            ringMode = .tools
        }
    }

    // MARK: - Shape Options Ring (6 Shapes + Style Sub-Ring + Colors = 8 radial slots)

    @ViewBuilder
    private var shapeOptionsRingContent: some View {
        let kinds = ShapeKind.allCases
        let total = kinds.count + 2

        ForEach(Array(kinds.enumerated()), id: \.element.id) { idx, kind in
            let isSelected = model.shapeSettings.kind == kind
            radialIconSlot(
                index: idx,
                total: total,
                icon: kind.systemImage,
                title: kind.title,
                isActive: isSelected
            ) {
                model.shapeSettings.kind = kind
                if kind == .line {
                    model.shapeSettings.startArrowhead = .none
                    model.shapeSettings.endArrowhead = .none
                } else if kind == .arrow {
                    if model.shapeSettings.startArrowhead == .none && model.shapeSettings.endArrowhead == .none {
                        model.shapeSettings.endArrowhead = .arrow
                    }
                }
            }
        }

        // Slot 6: Shape / Connector Style sub-ring
        radialIconSlot(
            index: kinds.count,
            total: total,
            icon: "slider.horizontal.3",
            title: model.shapeSettings.kind.isLineLike ? "Connector Style & Caps" : "Stroke Width & Fill"
        ) {
            withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                ringMode = .shapeStyle
            }
        }

        // Slot 7: Colors
        colorWheelTriggerSlot(index: kinds.count + 1, total: total, returnTo: .toolOptions(.shape), tooltip: "Colors")

        centerBackHub(title: "Tools") {
            ringMode = .tools
        }
    }

    // MARK: - Shape Style Sub-Ring

    @ViewBuilder
    private var shapeStyleRingContent: some View {
        if model.shapeSettings.kind.isLineLike {
            // 8 radial slots for line/arrow connectors: 3 routing styles + start cap + swap + end cap + dash + width cycle
            let styles = ConnectorStyle.allCases
            ForEach(Array(styles.enumerated()), id: \.element.id) { idx, style in
                radialIconSlot(
                    index: idx,
                    total: 8,
                    icon: style.systemImage,
                    title: "\(style.title) Connector",
                    isActive: model.shapeSettings.connectorStyle == style
                ) {
                    model.shapeSettings.connectorStyle = style
                }
            }

            radialIconSlot(
                index: 3,
                total: 8,
                icon: model.shapeSettings.startArrowhead.startSystemImage,
                title: "Start Cap: \(model.shapeSettings.startArrowhead.title) (tap to cycle)",
                isActive: model.shapeSettings.startArrowhead != .none
            ) {
                model.shapeSettings.startArrowhead = model.shapeSettings.startArrowhead.next
            }

            radialIconSlot(
                index: 4,
                total: 8,
                icon: "arrow.left.arrow.right",
                title: "Swap Start & End Caps"
            ) {
                let tmp = model.shapeSettings.startArrowhead
                model.shapeSettings.startArrowhead = model.shapeSettings.endArrowhead
                model.shapeSettings.endArrowhead = tmp
            }

            radialIconSlot(
                index: 5,
                total: 8,
                icon: model.shapeSettings.endArrowhead.systemImage,
                title: "End Cap: \(model.shapeSettings.endArrowhead.title) (tap to cycle)",
                isActive: model.shapeSettings.endArrowhead != .none
            ) {
                model.shapeSettings.endArrowhead = model.shapeSettings.endArrowhead.next
            }

            radialIconSlot(
                index: 6,
                total: 8,
                icon: model.shapeSettings.strokeDash.systemImage,
                title: "Line Style: \(model.shapeSettings.strokeDash.title) (tap to cycle)",
                isActive: model.shapeSettings.strokeDash != .solid
            ) {
                model.shapeSettings.strokeDash = model.shapeSettings.strokeDash.next
            }

            // Slot 7: Cycle stroke width
            let currentW = model.shapeSettings.lineWidth
            Button {
                let opts = model.shapeSettings.widthOptions
                if let idx = opts.firstIndex(where: { abs($0 - currentW) < 0.01 }) {
                    model.shapeSettings.lineWidth = opts[(idx + 1) % opts.count]
                } else if let first = opts.first {
                    model.shapeSettings.lineWidth = first
                }
            } label: {
                Circle()
                    .fill(Color.primary.opacity(0.75))
                    .frame(width: min(20, 5 + currentW * 3.5), height: min(20, 5 + currentW * 3.5))
                    .frame(width: 38, height: 38)
                    .contentShape(Circle())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .help("Stroke Width: \(String(format: "%g", currentW)) pt (tap to cycle)")
            .offset(slotOffset(index: 7, total: 8))
            .pointingHand()
        } else {
            // Closed shapes: 5 widths + Fill/Outline toggle + Colors = 7 slots
            let widths = model.shapeSettings.widthOptions
            let total = widths.count + 2
            ForEach(Array(widths.enumerated()), id: \.offset) { idx, w in
                let isSelected = abs(model.shapeSettings.lineWidth - w) < 0.01
                let dotSize = min(22, 5 + w * 3.5)
                Button {
                    model.shapeSettings.lineWidth = w
                } label: {
                    Circle()
                        .fill(isSelected ? Color.white : Color.primary.opacity(0.72))
                        .frame(width: dotSize, height: dotSize)
                        .frame(width: 38, height: 38)
                        .background(isSelected ? Color.accentColor : Color.clear)
                        .clipShape(Circle())
                        .contentShape(Circle())
                        .pencilHoverEffect()
                }
                .buttonStyle(.plain)
                .help("Stroke Width \(String(format: "%g", w)) pt")
                .offset(slotOffset(index: idx, total: total))
                .pointingHand()
            }

            radialIconSlot(
                index: widths.count,
                total: total,
                icon: model.shapeSettings.isFilled ? "square.fill" : "square",
                title: model.shapeSettings.isFilled ? "Filled Shape (tap for Outline)" : "Outline Only (tap for Fill)",
                isActive: model.shapeSettings.isFilled
            ) {
                model.shapeSettings.isFilled.toggle()
            }

            colorWheelTriggerSlot(index: widths.count + 1, total: total, returnTo: .shapeStyle, tooltip: "Colors")
        }

        centerBackHub(title: "Shapes") {
            ringMode = .toolOptions(.shape)
        }
    }

    // MARK: - Text Options Ring (S/M/L/XL + Bold + Italic + Underline + Colors = 8 radial slots)

    @ViewBuilder
    private var textOptionsRingContent: some View {
        let labels = ["S", "M", "L", "XL"]
        let sizes = Array(model.textSettings.sizeOptions.prefix(4))

        ForEach(Array(sizes.enumerated()), id: \.offset) { idx, sz in
            let isSelected = abs(model.activeTextFontSize - sz) < 0.5
            Button {
                model.setTextFontSize(sz)
            } label: {
                Text(idx < labels.count ? labels[idx] : "\(Int(sz))")
                    .font(.system(size: 13, weight: .bold))
                    .frame(width: 38, height: 38)
                    .background(isSelected ? Color.accentColor : Color.clear)
                    .foregroundColor(isSelected ? .white : .primary)
                    .clipShape(Circle())
                    .contentShape(Circle())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .help("Font Size \(Int(sz)) pt")
            .offset(slotOffset(index: idx, total: 8))
            .pointingHand()
        }

        radialIconSlot(
            index: 4,
            total: 8,
            icon: "bold",
            title: "Bold",
            isActive: model.activeTextIsBold && model.editingTextSelection.length == 0
        ) {
            model.toggleTextBold()
        }

        radialIconSlot(index: 5, total: 8, icon: "italic", title: "Italic") {
            model.applyTextFormat(open: "*", close: "*")
        }

        radialIconSlot(index: 6, total: 8, icon: "underline", title: "Underline") {
            model.applyTextFormat(open: "<u>", close: "</u>")
        }

        colorWheelTriggerSlot(index: 7, total: 8, returnTo: .toolOptions(.text), tooltip: "Text Colors")

        centerBackHub(title: "Tools") {
            ringMode = .tools
        }
    }

    // MARK: - Eraser Options Ring (Partial + Full + Target + 5 Sizes = 8 radial slots)

    @ViewBuilder
    private var eraserOptionsRingContent: some View {
        let sizes = [10, 20, 30, 40, 60]

        radialIconSlot(
            index: 0,
            total: 8,
            icon: "circle.dotted",
            title: "Partial Erase",
            isActive: model.eraserSettings.mode == .partial
        ) {
            model.eraserSettings.mode = .partial
        }

        radialIconSlot(
            index: 1,
            total: 8,
            icon: "circle.fill",
            title: "Full Stroke Erase",
            isActive: model.eraserSettings.mode == .full
        ) {
            model.eraserSettings.mode = .full
        }

        let targetIcon: String = {
            switch model.eraserSettings.eraseTarget {
            case .all: return "square.stack.3d.up"
            case .pen: return "pencil.tip"
            case .sharpie: return "highlighter"
            case .fill: return "paint.bucket.classic"
            }
        }()
        radialIconSlot(
            index: 2,
            total: 8,
            icon: targetIcon,
            title: "Erase Target: \(model.eraserSettings.eraseTarget.rawValue) (tap to cycle)",
            isActive: model.eraserSettings.eraseTarget != .all
        ) {
            let all = EraseTarget.allCases
            if let idx = all.firstIndex(of: model.eraserSettings.eraseTarget) {
                model.eraserSettings.eraseTarget = all[(idx + 1) % all.count]
            } else {
                model.eraserSettings.eraseTarget = .all
            }
        }

        ForEach(Array(sizes.enumerated()), id: \.offset) { idx, s in
            let isSelected = abs(Int(model.eraserSettings.size) - s) <= 5
            let dotSize = min(26, CGFloat(s) * 0.34 + 6)
            Button {
                model.eraserSettings.size = CGFloat(s)
            } label: {
                Circle()
                    .fill(isSelected ? Color.white : Color.primary.opacity(0.65))
                    .frame(width: dotSize, height: dotSize)
                    .frame(width: 38, height: 38)
                    .background(isSelected ? Color.accentColor : Color.clear)
                    .clipShape(Circle())
                    .contentShape(Circle())
                    .pencilHoverEffect()
            }
            .buttonStyle(.plain)
            .help("Eraser Size \(s)")
            .offset(slotOffset(index: 3 + idx, total: 8))
            .pointingHand()
        }

        centerBackHub(title: "Tools") {
            ringMode = .tools
        }
    }

    // MARK: - Select Options Ring (8 radial slots)

    @ViewBuilder
    private var selectOptionsRingContent: some View {
        let hasSelection = model.hasSelectedItems
        let canRecolor = !model.selectedStrokeIds.isEmpty || !model.selectedFillIds.isEmpty || !model.selectedShapeIds.isEmpty || !model.selectedTextIds.isEmpty

        // 0 (Top): Copy
        radialIconSlot(index: 0, total: 8, icon: "doc.on.doc", title: "Copy", enabled: hasSelection) {
            model.copySelected()
        }
        // 1 (Top-Right): Paste
        radialIconSlot(index: 1, total: 8, icon: "doc.on.clipboard", title: "Paste", enabled: true) {
            model.paste()
            onDismiss()
        }
        // 2 (Right): Duplicate
        radialIconSlot(index: 2, total: 8, icon: "plus.square.on.square", title: "Duplicate", enabled: hasSelection) {
            model.duplicateSelected()
        }
        // 3 (Bottom-Right): Grow (+15%)
        radialIconSlot(index: 3, total: 8, icon: "plus.magnifyingglass", title: "Enlarge Selection", enabled: hasSelection) {
            model.transformSelected(scale: 1.15, rotation: 0)
        }
        // 4 (Bottom): Delete
        radialIconSlot(index: 4, total: 8, icon: "trash", title: "Delete Selection", enabled: hasSelection, destructive: true) {
            model.deleteSelected()
            onDismiss()
        }
        // 5 (Bottom-Left): Shrink (-15%)
        radialIconSlot(index: 5, total: 8, icon: "minus.magnifyingglass", title: "Shrink Selection", enabled: hasSelection) {
            model.transformSelected(scale: 0.85, rotation: 0)
        }
        // 6 (Left): Rotate +15°
        radialIconSlot(index: 6, total: 8, icon: "rotate.right", title: "Rotate +15°", enabled: hasSelection) {
            model.transformSelected(scale: 1.0, rotation: .pi / 12)
        }
        // 7 (Top-Left): Recolor (opens Color Ring)
        radialIconSlot(index: 7, total: 8, icon: "paintpalette", title: "Recolor Selection", enabled: canRecolor) {
            withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                ringMode = .colors(returnTo: .toolOptions(.select))
            }
        }

        centerBackHub(title: "Tools") {
            ringMode = .tools
        }
    }

    // MARK: - Shared Radial Slot Helpers

    private func colorWheelTriggerSlot(
        index: Int,
        total: Int,
        returnTo: RingMode,
        tooltip: String
    ) -> some View {
        Button {
            withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                ringMode = .colors(returnTo: returnTo)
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
        .help(tooltip)
        .offset(slotOffset(index: index, total: total))
        .pointingHand()
    }

    private func radialIconSlot(
        index: Int,
        total: Int,
        icon: String,
        title: String,
        isActive: Bool = false,
        enabled: Bool = true,
        destructive: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 15.5, weight: isActive ? .semibold : .medium))
                .frame(width: 38, height: 38)
                .foregroundColor(
                    !enabled
                        ? .secondary.opacity(0.35)
                        : (destructive ? .red : (isActive ? .white : .primary))
                )
                .background(
                    destructive && enabled
                        ? Color.red.opacity(0.12)
                        : (isActive && enabled ? Color.accentColor : Color.clear)
                )
                .clipShape(Circle())
                .contentShape(Circle())
                .pencilHoverEffect()
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .help(title)
        .offset(slotOffset(index: index, total: total))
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
