import SwiftUI

/// Freeform / Element-inspired circular radial Liquid Glass palette summoned directly
/// around the Apple Pencil Pro tip on squeeze (iPadOS + macOS Sidecar).
struct PencilSqueezePaletteView: View {
    @Bindable var model: DrawingModel
    var onDismiss: () -> Void

    @State private var showingColorRing = false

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

    private func slotOffset(index: Int, total: Int = 8, radius: CGFloat = ringRadius) -> CGSize {
        let angle = -CGFloat.pi / 2 + (2 * .pi * CGFloat(index) / CGFloat(total))
        return CGSize(width: cos(angle) * radius, height: sin(angle) * radius)
    }

    var body: some View {
        VStack(spacing: 10) {
            ZStack {
                // Circular Liquid Glass Donut Ring
                donutBackdrop

                if showingColorRing {
                    // 8 Color Swatches arranged radially around the ring
                    let presets = Array(activeToolPresets.prefix(8))
                    ForEach(Array(presets.enumerated()), id: \.offset) { idx, color in
                        let isSelected = activePresetIndex == idx
                        let offset = slotOffset(index: idx, total: max(presets.count, 1))
                        Button {
                            selectPreset(idx)
                            withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                                showingColorRing = false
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

                    // Center hub: back to tools ring
                    Button {
                        withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                            showingColorRing = false
                        }
                    } label: {
                        VStack(spacing: 2) {
                            Image(systemName: "chevron.backward")
                                .font(.system(size: 13, weight: .semibold))
                            Text("Tools")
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
                    .help("Back to Tools")
                    .pointingHand()
                } else {
                    // 7 Tool Slots around the circular ring
                    ForEach(Self.toolSlots, id: \.index) { item in
                        let isSelected = model.currentTool == item.tool
                        let offset = slotOffset(index: item.index)
                        Button {
                            model.selectTool(item.tool)
                        } label: {
                            Image(systemName: item.icon)
                                .font(.system(size: 16, weight: isSelected ? .semibold : .medium))
                                .frame(width: 38, height: 38)
                                .background(isSelected ? Color.accentColor : Color.clear)
                                .foregroundColor(isSelected ? .white : .primary)
                                .clipShape(Circle())
                                .contentShape(Circle())
                                .pencilHoverEffect()
                        }
                        .buttonStyle(.plain)
                        .help(item.title)
                        .offset(offset)
                        .pointingHand()
                    }

                    // Slot 7 (Top-Left): Active Color Swatch -> opens radial Color Wheel
                    Button {
                        withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                            showingColorRing = true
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
                    .help("Colors")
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
            }
            .frame(width: Self.ringDiameter, height: Self.ringDiameter)

            // Compact Undo / Redo pill tucked cleanly under the circular wheel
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
        .fixedSize(horizontal: true, vertical: true)
        .onTapGesture { } // prevent click-through to canvas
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
