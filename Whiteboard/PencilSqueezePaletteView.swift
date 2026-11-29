import SwiftUI

/// Freeform / Element-inspired floating Liquid Glass ribbon palette summoned at the
/// Apple Pencil Pro tip on squeeze (works natively on iPadOS and over macOS Sidecar).
struct PencilSqueezePaletteView: View {
    @Bindable var model: DrawingModel
    var onDismiss: () -> Void

    private static let tools: [(tool: Tool, icon: String, title: String)] = [
        (.pen, "pencil.tip", "Pen"),
        (.sharpie, "highlighter", "Sharpie"),
        (.fill, "paint.bucket.classic", "Fill"),
        (.shape, "square.on.circle", "Shapes"),
        (.text, "character.textbox", "Text"),
        (.eraser, "eraser", "Eraser"),
        (.select, "lasso", "Select"),
    ]

    /// Estimated bounding size for safe viewport clamping.
    static let estimatedSize = CGSize(width: 392, height: 92)

    /// Computes a viewport-clamped center position slightly above the Pencil tip so the
    /// user's hand does not obscure the floating ribbon.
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

        // Prefer floating slightly above the Pencil tip; flip below if near the top edge.
        let verticalOffset: CGFloat = 62
        let preferredY = (raw.y - verticalOffset - halfH >= margin)
            ? (raw.y - verticalOffset)
            : (raw.y + verticalOffset)

        let clampedX = min(max(raw.x, halfW + margin), maxX)
        let clampedY = min(max(preferredY, halfH + margin), maxY)
        return CGPoint(x: clampedX, y: clampedY)
    }

    var body: some View {
        VStack(spacing: 8) {
            // Row 1: Core tools + Undo / Redo + Dismiss
            HStack(spacing: 4) {
                ForEach(Self.tools, id: \.tool) { item in
                    let isSelected = model.currentTool == item.tool
                    Button {
                        model.selectTool(item.tool)
                    } label: {
                        Image(systemName: item.icon)
                            .font(.system(size: 15, weight: isSelected ? .semibold : .medium))
                            .frame(width: 32, height: 32)
                            .background(isSelected ? Color.accentColor : Color.clear)
                            .foregroundColor(isSelected ? .white : .primary)
                            .clipShape(Circle())
                            .contentShape(Circle())
                            .pencilHoverEffect()
                    }
                    .buttonStyle(.plain)
                    .help(item.title)
                    .pointingHand()
                }

                Divider().frame(height: 20).padding(.horizontal, 2)

                Button {
                    model.undo()
                } label: {
                    Image(systemName: "arrow.uturn.backward")
                        .font(.system(size: 13.5, weight: .medium))
                        .frame(width: 28, height: 28)
                        .foregroundColor(model.canUndo ? .primary : .secondary.opacity(0.4))
                        .contentShape(Circle())
                        .pencilHoverEffect()
                }
                .buttonStyle(.plain)
                .disabled(!model.canUndo)
                .help("Undo")
                .pointingHand()

                Button {
                    model.redo()
                } label: {
                    Image(systemName: "arrow.uturn.forward")
                        .font(.system(size: 13.5, weight: .medium))
                        .frame(width: 28, height: 28)
                        .foregroundColor(model.canRedo ? .primary : .secondary.opacity(0.4))
                        .contentShape(Circle())
                        .pencilHoverEffect()
                }
                .buttonStyle(.plain)
                .disabled(!model.canRedo)
                .help("Redo")
                .pointingHand()

                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(.secondary)
                        .frame(width: 24, height: 24)
                        .background(Color.primary.opacity(0.08))
                        .clipShape(Circle())
                        .contentShape(Circle())
                        .pencilHoverEffect()
                }
                .buttonStyle(.plain)
                .help("Dismiss Palette")
                .pointingHand()
            }

            Divider().opacity(0.35)

            // Row 2: Contextual quick options for the active tool
            contextualRow
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .fixedSize(horizontal: true, vertical: true)
        .liquidGlassSurface(cornerRadius: 20)
        .shadow(color: Color.black.opacity(model.appSettings.isDarkMode ? 0.45 : 0.16), radius: 18, x: 0, y: 8)
        .onTapGesture { } // prevent click-through to canvas
    }

    @ViewBuilder
    private var contextualRow: some View {
        switch model.currentTool {
        case .pen:
            HStack(spacing: 8) {
                presetDots(
                    presets: model.penPresets,
                    selectedIndex: model.penPresetIndex,
                    onSelect: { idx in
                        model.penPresetIndex = idx
                        if model.appSettings.isDarkMode {
                            model.penSettings.darkColor = model.penSettings.darkPresets[idx]
                        } else {
                            model.penSettings.lightColor = model.penSettings.lightPresets[idx]
                        }
                    }
                )
                Divider().frame(height: 18)
                widthDots(options: model.penSettings.widthOptions, selected: model.penSettings.thickness) { w in
                    model.penSettings.thickness = w
                }
            }

        case .sharpie:
            HStack(spacing: 8) {
                presetDots(
                    presets: model.sharpiePresets,
                    selectedIndex: model.sharpiePresetIndex,
                    onSelect: { idx in
                        model.sharpiePresetIndex = idx
                        if model.appSettings.isDarkMode {
                            model.sharpieSettings.darkColor = model.sharpieSettings.darkPresets[idx]
                        } else {
                            model.sharpieSettings.lightColor = model.sharpieSettings.lightPresets[idx]
                        }
                    }
                )
                Divider().frame(height: 18)
                widthDots(options: model.sharpieSettings.widthOptions, selected: model.sharpieSettings.thickness) { w in
                    model.sharpieSettings.thickness = w
                }
            }

        case .fill:
            HStack(spacing: 8) {
                presetDots(
                    presets: model.fillPresets,
                    selectedIndex: model.fillPresetIndex,
                    onSelect: { idx in
                        model.fillPresetIndex = idx
                        if model.appSettings.isDarkMode {
                            model.fillSettings.darkColor = model.fillSettings.darkPresets[idx]
                        } else {
                            model.fillSettings.lightColor = model.fillSettings.lightPresets[idx]
                        }
                    }
                )
                Divider().frame(height: 18)
                Button {
                    let opts = model.fillSettings.opacityOptions
                    if let idx = opts.firstIndex(where: { abs($0 - model.fillSettings.opacity) < 0.01 }) {
                        model.fillSettings.opacity = opts[(idx + 1) % opts.count]
                    } else if let first = opts.first {
                        model.fillSettings.opacity = first
                    }
                } label: {
                    Text("\(Int((model.fillSettings.opacity * 100).rounded()))%")
                        .font(.system(size: 11, weight: .semibold).monospacedDigit())
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(Color.primary.opacity(0.08))
                        .clipShape(Capsule())
                }
                .buttonStyle(.plain)
                .help("Cycle Fill Opacity")
                .pointingHand()
            }

        case .shape:
            HStack(spacing: 8) {
                HStack(spacing: 3) {
                    ForEach(ShapeKind.allCases) { kind in
                        let isSelected = model.shapeSettings.kind == kind
                        Button {
                            model.shapeSettings.kind = kind
                            if kind == .line {
                                model.shapeSettings.startArrowhead = .none
                                model.shapeSettings.endArrowhead = .none
                            } else if kind == .arrow && model.shapeSettings.startArrowhead == .none && model.shapeSettings.endArrowhead == .none {
                                model.shapeSettings.endArrowhead = .arrow
                            }
                        } label: {
                            Image(systemName: kind.systemImage)
                                .font(.system(size: 12, weight: .medium))
                                .frame(width: 24, height: 24)
                                .background(isSelected ? Color.accentColor : Color.primary.opacity(0.07))
                                .foregroundColor(isSelected ? .white : .primary)
                                .clipShape(RoundedRectangle(cornerRadius: 6))
                        }
                        .buttonStyle(.plain)
                        .help(kind.title)
                        .pointingHand()
                    }
                }
                Divider().frame(height: 18)
                presetDots(
                    presets: Array(model.shapePresets.prefix(6)),
                    selectedIndex: model.shapePresetIndex,
                    onSelect: { idx in
                        model.shapePresetIndex = idx
                        if model.appSettings.isDarkMode {
                            model.shapeSettings.darkColor = model.shapeSettings.darkPresets[idx]
                        } else {
                            model.shapeSettings.lightColor = model.shapeSettings.lightPresets[idx]
                        }
                    }
                )
            }

        case .text:
            let sizeLabels = ["S", "M", "L", "XL"]
            HStack(spacing: 8) {
                presetDots(
                    presets: Array(model.textPresets.prefix(6)),
                    selectedIndex: model.textPresetIndex,
                    onSelect: { idx in
                        model.selectTextPreset(idx)
                    }
                )
                Divider().frame(height: 18)
                HStack(spacing: 3) {
                    ForEach(Array(model.textSettings.sizeOptions.enumerated()), id: \.offset) { idx, sz in
                        let isSelected = abs(model.activeTextFontSize - sz) < 0.5
                        Button {
                            model.setTextFontSize(sz)
                        } label: {
                            Text(idx < sizeLabels.count ? sizeLabels[idx] : "\(Int(sz))")
                                .font(.system(size: 10.5, weight: .semibold))
                                .frame(width: 24, height: 22)
                                .background(isSelected ? Color.accentColor : Color.primary.opacity(0.08))
                                .foregroundColor(isSelected ? .white : .primary)
                                .clipShape(RoundedRectangle(cornerRadius: 6))
                        }
                        .buttonStyle(.plain)
                        .pointingHand()
                    }
                }
            }

        case .eraser:
            HStack(spacing: 8) {
                HStack(spacing: 3) {
                    ForEach(EraserMode.allCases, id: \.self) { mode in
                        let isSelected = model.eraserSettings.mode == mode
                        Button {
                            model.eraserSettings.mode = mode
                        } label: {
                            Text(mode == .full ? "Stroke" : "Partial")
                                .font(.system(size: 11, weight: .semibold))
                                .padding(.horizontal, 8)
                                .padding(.vertical, 4)
                                .background(isSelected ? Color.accentColor : Color.primary.opacity(0.08))
                                .foregroundColor(isSelected ? .white : .primary)
                                .clipShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .pointingHand()
                    }
                }
                Divider().frame(height: 18)
                Button {
                    let all = EraseTarget.allCases
                    if let idx = all.firstIndex(of: model.eraserSettings.eraseTarget) {
                        model.eraserSettings.eraseTarget = all[(idx + 1) % all.count]
                    }
                } label: {
                    Text(model.eraserSettings.eraseTarget.rawValue)
                        .font(.system(size: 11, weight: .medium))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(Color.primary.opacity(0.08))
                        .clipShape(Capsule())
                }
                .buttonStyle(.plain)
                .help("Cycle Erase Target")
                .pointingHand()
            }

        case .select:
            HStack(spacing: 6) {
                if model.hasSelectedItems {
                    quickActionChip("Copy", icon: "doc.on.doc") { model.copySelected() }
                    quickActionChip("Duplicate", icon: "plus.square.on.square") { model.duplicateSelected() }
                    quickActionChip("Delete", icon: "trash", destructive: true) {
                        model.deleteSelected()
                        onDismiss()
                    }
                } else {
                    quickActionChip("Paste", icon: "doc.on.clipboard") {
                        model.paste()
                        onDismiss()
                    }
                    Text("Tap or lasso items on canvas")
                        .font(.system(size: 11))
                        .foregroundColor(.secondary)
                        .padding(.leading, 4)
                }
            }
        }
    }

    private func presetDots(presets: [Color], selectedIndex: Int, onSelect: @escaping (Int) -> Void) -> some View {
        HStack(spacing: 5) {
            ForEach(Array(presets.enumerated()), id: \.offset) { idx, color in
                let isSelected = selectedIndex == idx
                Button {
                    onSelect(idx)
                } label: {
                    Circle()
                        .fill(color)
                        .frame(width: 17, height: 17)
                        .overlay(
                            Circle()
                                .stroke(isSelected ? Color.accentColor : Color.primary.opacity(0.22), lineWidth: isSelected ? 2 : 0.75)
                                .padding(isSelected ? -2.5 : 0)
                        )
                        .frame(width: 22, height: 22)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .pointingHand()
            }
        }
    }

    private func widthDots(options: [CGFloat], selected: CGFloat, onSelect: @escaping (CGFloat) -> Void) -> some View {
        HStack(spacing: 3) {
            ForEach(options, id: \.self) { w in
                let isSelected = abs(selected - w) < 0.01
                Button {
                    onSelect(w)
                } label: {
                    Circle()
                        .fill(isSelected ? Color.accentColor : Color.primary.opacity(0.45))
                        .frame(width: 4 + w * 2, height: 4 + w * 2)
                        .frame(width: 20, height: 20)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .pointingHand()
            }
        }
    }

    private func quickActionChip(_ title: String, icon: String, destructive: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: icon)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundColor(destructive ? .red : .primary)
                .padding(.horizontal, 9)
                .padding(.vertical, 5)
                .background(destructive ? Color.red.opacity(0.12) : Color.primary.opacity(0.08))
                .clipShape(Capsule())
        }
        .buttonStyle(.plain)
        .pointingHand()
    }
}
