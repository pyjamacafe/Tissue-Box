import SwiftUI
#if os(macOS)
import AppKit
#elseif os(iOS)
import UIKit
#endif

// MARK: - Radial Geometry & Sector Math

struct RadialSectorSpec: Equatable {
    let startAngle: CGFloat
    let endAngle: CGFloat
    let midAngle: CGFloat
    let offset: CGSize
}

/// Pie-wedge annular shape used both for crisp visual sector highlighting and dead-space-free hit testing.
struct AnnularWedgeShape: Shape {
    let innerRadius: CGFloat
    let outerRadius: CGFloat
    let startAngle: CGFloat
    let endAngle: CGFloat
    let gapRadians: CGFloat

    init(
        innerRadius: CGFloat,
        outerRadius: CGFloat,
        startAngle: CGFloat,
        endAngle: CGFloat,
        gapRadians: CGFloat = 0.016
    ) {
        self.innerRadius = innerRadius
        self.outerRadius = outerRadius
        self.startAngle = startAngle
        self.endAngle = endAngle
        self.gapRadians = gapRadians
    }

    func path(in rect: CGRect) -> Path {
        let center = CGPoint(x: rect.midX, y: rect.midY)
        let s = startAngle + gapRadians
        let e = endAngle - gapRadians
        guard e > s else { return Path() }

        var p = Path()
        p.addArc(
            center: center,
            radius: outerRadius,
            startAngle: Angle(radians: Double(s)),
            endAngle: Angle(radians: Double(e)),
            clockwise: false
        )
        p.addArc(
            center: center,
            radius: innerRadius,
            startAngle: Angle(radians: Double(e)),
            endAngle: Angle(radians: Double(s)),
            clockwise: true
        )
        p.closeSubpath()
        return p
    }
}

/// Closed circular donut band shape used to clip Liquid Glass cleanly to each concentric ring.
private struct AnnularRingShape: Shape {
    let innerRadius: CGFloat
    let outerRadius: CGFloat

    func path(in rect: CGRect) -> Path {
        let center = CGPoint(x: rect.midX, y: rect.midY)
        var p = Path()
        p.addArc(center: center, radius: outerRadius, startAngle: .zero, endAngle: .degrees(360), clockwise: false)
        p.addArc(center: center, radius: innerRadius, startAngle: .degrees(360), endAngle: .zero, clockwise: true)
        p.closeSubpath()
        return p
    }
}

/// Curved satellite arc shape for the integrated Undo / Redo wings hugging the lower outer rim.
struct SatelliteArcShape: Shape {
    let radius: CGFloat
    let startDegrees: Double
    let endDegrees: Double

    func path(in rect: CGRect) -> Path {
        let center = CGPoint(x: rect.midX, y: rect.midY)
        var p = Path()
        p.addArc(
            center: center,
            radius: radius,
            startAngle: Angle(degrees: startDegrees),
            endAngle: Angle(degrees: endDegrees),
            clockwise: false
        )
        return p
    }
}

/// Filled curved wing shape for native Liquid Glass Undo / Redo satellite arcs.
struct SatelliteWingShape: Shape {
    let radius: CGFloat
    let startDegrees: Double
    let endDegrees: Double
    let lineWidth: CGFloat

    func path(in rect: CGRect) -> Path {
        SatelliteArcShape(radius: radius, startDegrees: startDegrees, endDegrees: endDegrees)
            .path(in: rect)
            .strokedPath(StrokeStyle(lineWidth: lineWidth, lineCap: .round))
    }
}

/// Subtle cross-platform haptics for sector boundary crossings and radial selections.
enum RadialHaptics {
    static func tick() {
        #if os(macOS)
        NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
        #elseif os(iOS)
        let gen = UIImpactFeedbackGenerator(style: .light)
        gen.impactOccurred()
        #endif
    }

    static func confirm() {
        #if os(macOS)
        NSHapticFeedbackManager.defaultPerformer.perform(.generic, performanceTime: .now)
        #elseif os(iOS)
        let gen = UIImpactFeedbackGenerator(style: .medium)
        gen.impactOccurred()
        #endif
    }
}

// MARK: - Circular Liquid Glass Radial Palette

/// Freeform / Element-inspired circular radial Liquid Glass palette summoned directly
/// around the Apple Pencil Pro tip on squeeze (iPadOS + macOS Sidecar) or right-click (macOS).
///
/// Supports:
/// - Full pie-wedge hit targets & live sector highlights
/// - Press-and-flick marking-menu selection on macOS right-click drag
/// - Selection-aware initial mode (opens straight to Select actions when items are selected)
/// - Live context-aware center hub readout & scroll-wheel parameter scrubbing
/// - Fixed 10:30 clock position for Colors / Recolor / Eyedropper muscle memory
/// - Integrated curved Undo / Redo satellite arcs hugging the lower rim
/// - Long-press on any tool to open its options ring, and Eyedropper / custom swatch picker
struct PencilSqueezePaletteView: View {
    @Bindable var model: DrawingModel
    var onOpenScenes: (() -> Void)? = nil
    var onDismiss: () -> Void

    indirect enum RingMode: Equatable {
        case tools
        case toolOptions(Tool)
        case shapeStyle
        case colors(returnTo: RingMode)

        var key: String {
            switch self {
            case .tools: return "tools"
            case .shapeStyle: return "shapeStyle"
            case .colors(let ret): return "colors:\(ret.key)"
            case .toolOptions(let t): return "toolOptions:\(t.rawValue)"
            }
        }
    }

    enum ConcentricRingHit: Equatable {
        case inner(Int)
        case outer(Int)
    }

    private enum NavDirection {
        case none, forward, back
    }

    private struct ScrubReadout {
        let label: String
        let detail: String
        let dotSize: CGFloat?
        let color: Color?
    }

    private struct SectorCacheKey: Hashable {
        let count: Int
        let pinLastToColorSlot: Bool
        let radiusBits: UInt64
    }

    @MainActor
    private static var sectorCache: [SectorCacheKey: [RadialSectorSpec]] = [:]

    @MainActor
    private static func cachedSectors(
        count: Int,
        pinLastToColorSlot: Bool,
        radius: CGFloat = ringRadius
    ) -> [RadialSectorSpec] {
        let key = SectorCacheKey(
            count: max(count, 1),
            pinLastToColorSlot: pinLastToColorSlot,
            radiusBits: Double(radius).bitPattern
        )
        if let cached = sectorCache[key] {
            return cached
        }
        let computed = computeSectors(count: count, pinLastToColorSlot: pinLastToColorSlot, radius: radius)
        sectorCache[key] = computed
        return computed
    }

    @MainActor
    private enum RadialPasteboardCache {
        #if os(macOS)
        private static var lastChangeCount: Int = Int.min
        private static var lastResult: Bool = false
        #endif

        static func canPaste(model: DrawingModel) -> Bool {
            if model.hasClipboardContent { return true }
            #if os(macOS)
            let count = NSPasteboard.general.changeCount
            if count == lastChangeCount {
                return lastResult
            }
            let result = model.canPasteFromRadialMenu
            lastChangeCount = count
            lastResult = result
            return result
            #else
            return model.canPasteFromRadialMenu
            #endif
        }
    }

    private enum RecolorPaletteKind: Equatable {
        case pen, sharpie, highlighter, fill, shape, text
    }

    private enum SlotIcon {
        case colorTrigger(Color)
        case systemImage(name: String, size: CGFloat, weight: Font.Weight, color: Color?)
        case toolIcon(name: String, isSelected: Bool)
        case colorSwatch(color: Color, isSelected: Bool)
        case widthDot(size: CGFloat, color: Color)
        case highlighterOpacity(color: Color, opacity: Double, percent: Int)
        case fillOpacity(color: Color, opacity: Double, percent: Int, isSelected: Bool)
        case textBadge(text: String, isSelected: Bool)
    }

    private struct SlotIconView: View {
        let icon: SlotIcon

        var body: some View {
            switch icon {
            case .colorTrigger(let color):
                Circle()
                    .fill(color)
                    .frame(width: 19, height: 19)
                    .overlay(
                        Circle()
                            .strokeBorder(
                                AngularGradient(
                                    colors: [.red, .orange, .yellow, .green, .blue, .purple, .red],
                                    center: .center
                                ),
                                lineWidth: 2
                            )
                            .frame(width: 26, height: 26)
                    )

            case .systemImage(let name, let size, let weight, let color):
                if let color {
                    Image(systemName: name)
                        .font(.system(size: size, weight: weight))
                        .foregroundColor(color)
                } else {
                    Image(systemName: name)
                        .font(.system(size: size, weight: weight))
                }

            case .toolIcon(let name, let isSelected):
                Image(systemName: name)
                    .font(.system(size: 15, weight: isSelected ? .semibold : .medium))
                    .foregroundColor(isSelected ? .white : .primary)

            case .colorSwatch(let color, let isSelected):
                Circle()
                    .fill(color)
                    .frame(width: 24, height: 24)
                    .overlay(
                        Circle()
                            .stroke(isSelected ? Color.accentColor : Color.primary.opacity(0.22), lineWidth: isSelected ? 2.5 : 1)
                            .padding(isSelected ? -3.5 : 0)
                    )

            case .widthDot(let size, let color):
                Circle()
                    .fill(color)
                    .frame(width: size, height: size)

            case .highlighterOpacity(let color, let opacity, let percent):
                ZStack {
                    Circle()
                        .fill(color.opacity(opacity))
                        .frame(width: 24, height: 24)
                    Text("\(percent)")
                        .font(.system(size: 8.5, weight: .bold))
                        .foregroundColor(.primary)
                }
                .overlay(
                    Circle()
                        .stroke(Color.primary.opacity(0.22), lineWidth: 1)
                        .frame(width: 26, height: 26)
                )

            case .fillOpacity(let color, let opacity, let percent, let isSelected):
                ZStack {
                    Circle()
                        .fill(Color.primary.opacity(0.08))
                        .frame(width: 28, height: 28)
                    Circle()
                        .fill(color.opacity(opacity))
                        .frame(width: 24, height: 24)
                    Text("\(percent)")
                        .font(.system(size: 8.5, weight: .bold))
                        .foregroundColor(opacity > 0.55 ? .white : .primary)
                        .shadow(color: Color.black.opacity(opacity > 0.55 ? 0.35 : 0), radius: 1)
                }
                .overlay(
                    Circle()
                        .stroke(isSelected ? Color.accentColor : Color.primary.opacity(0.22), lineWidth: isSelected ? 2.5 : 1)
                        .frame(width: 30, height: 30)
                )

            case .textBadge(let text, let isSelected):
                Text(text)
                    .font(.system(size: 13, weight: .bold))
                    .foregroundColor(isSelected ? .white : .primary)
            }
        }
    }

    /// Isolated observer for `model.radialDragOffset` and `model.radialDragCommitNonce` so 1px
    /// right-click flick deltas never invalidate `PencilSqueezePaletteView.body` unless the
    /// hit-tested concentric ring sector actually changes.
    private struct RadialDragObserver: View {
        var model: DrawingModel
        let innerSectors: [RadialSectorSpec]
        let outerSectors: [RadialSectorSpec]
        let onHitChanged: (ConcentricRingHit?) -> Void
        let onCommitOffset: (CGSize) -> Void

        var body: some View {
            Color.clear
                .frame(width: 0, height: 0)
                .allowsHitTesting(false)
                .onChange(of: model.radialDragOffset) { _, newOffset in
                    guard let off = newOffset else {
                        onHitChanged(nil)
                        return
                    }
                    let hit = PencilSqueezePaletteView.hitTestConcentric(
                        dx: off.width,
                        dy: off.height,
                        innerSectors: innerSectors,
                        outerSectors: outerSectors
                    )
                    onHitChanged(hit)
                }
                .onChange(of: model.radialDragCommitNonce) { _, _ in
                    guard let off = model.radialDragOffset else { return }
                    model.radialDragOffset = nil
                    onCommitOffset(off)
                }
        }
    }

    #if !os(iOS)
    private struct ConcentricRingsBackdropView: View, Equatable {
        let isDark: Bool
        let showOuterRing: Bool

        var body: some View {
            let innerRing = AnnularRingShape(
                innerRadius: PencilSqueezePaletteView.innerRadius,
                outerRadius: PencilSqueezePaletteView.outerRadius
            )
            let outerRing = AnnularRingShape(
                innerRadius: PencilSqueezePaletteView.submenuInnerRadius,
                outerRadius: PencilSqueezePaletteView.submenuOuterRadius
            )
            let size = PencilSqueezePaletteView.submenuRingDiameter
            let strokeColorOuter = isDark ? Color.white.opacity(0.20) : Color.black.opacity(0.09)
            let strokeColorInner = isDark ? Color.white.opacity(0.14) : Color.black.opacity(0.07)

            ZStack {
                if showOuterRing {
                    Color.clear
                        .frame(width: size, height: size)
                        .liquidGlassShape(outerRing)
                        .shadow(color: Color.black.opacity(isDark ? 0.45 : 0.14), radius: 18, x: 0, y: 7)

                    Circle()
                        .stroke(strokeColorOuter, lineWidth: 0.75)
                        .frame(width: size, height: size)
                    Circle()
                        .stroke(strokeColorInner, lineWidth: 0.75)
                        .frame(width: PencilSqueezePaletteView.submenuInnerRadius * 2, height: PencilSqueezePaletteView.submenuInnerRadius * 2)
                }

                Color.clear
                    .frame(width: size, height: size)
                    .liquidGlassShape(innerRing)
                    .shadow(color: Color.black.opacity(isDark ? 0.42 : 0.12), radius: 12, x: 0, y: 4)

                Circle()
                    .stroke(strokeColorOuter, lineWidth: 0.75)
                    .frame(width: PencilSqueezePaletteView.ringDiameter, height: PencilSqueezePaletteView.ringDiameter)
                Circle()
                    .stroke(strokeColorInner, lineWidth: 0.75)
                    .frame(width: PencilSqueezePaletteView.innerRadius * 2, height: PencilSqueezePaletteView.innerRadius * 2)
            }
            .frame(width: size, height: size)
            .allowsHitTesting(false)
        }
    }
    #endif

    private struct RadialWedgeRingLayer: View {
        let slots: [SlotSpec]
        let sectors: [RadialSectorSpec]
        let innerRadius: CGFloat
        let outerRadius: CGFloat
        let iconSize: CGFloat
        let highlightedIndex: Int?
        let isDark: Bool

        var body: some View {
            ZStack {
                ForEach(Array(slots.enumerated()), id: \.element.id) { idx, slot in
                    if idx < sectors.count {
                        let sec = sectors[idx]
                        let isHighlighted = highlightedIndex == idx
                        let wedge = AnnularWedgeShape(
                            innerRadius: innerRadius + 2,
                            outerRadius: outerRadius - 2,
                            startAngle: sec.startAngle,
                            endAngle: sec.endAngle
                        )

                        ZStack {
                            wedge
                                .fill(wedgeFillColor(slot: slot, isHighlighted: isHighlighted))
                                .overlay(
                                    wedge.stroke(
                                        isHighlighted && slot.isEnabled
                                            ? Color.primary.opacity(isDark ? 0.22 : 0.14)
                                            : Color.clear,
                                        lineWidth: 1
                                    )
                                )
                                .contentShape(wedge)
                                .onTapGesture {
                                    guard slot.isEnabled else { return }
                                    slot.onActivate()
                                }
                                .onLongPressGesture(minimumDuration: 0.32) {
                                    guard slot.isEnabled, let lp = slot.onLongPress else { return }
                                    lp()
                                }
                                .help(slot.tooltip)

                            SlotIconView(icon: slot.icon)
                                .frame(width: iconSize, height: iconSize)
                                .foregroundColor(
                                    !slot.isEnabled
                                        ? .secondary.opacity(0.35)
                                        : (slot.isDestructive
                                            ? .red
                                            : (slot.isActive
                                                ? .white
                                                : (slot.isAccent ? .accentColor : .primary)))
                                )
                                .background(
                                    slot.isDestructive && slot.isEnabled
                                        ? Color.red.opacity(0.12)
                                        : (slot.isActive && slot.isEnabled
                                            ? Color.accentColor
                                            : (slot.isAccent && slot.isEnabled ? Color.accentColor.opacity(0.14) : Color.clear))
                                )
                                .clipShape(Circle())
                                .scaleEffect(isHighlighted && slot.isEnabled ? 1.07 : 1.0)
                                .animation(.easeOut(duration: 0.12), value: isHighlighted)
                                .offset(sec.offset)
                                .allowsHitTesting(false)
                        }
                    }
                }
            }
        }

        private func wedgeFillColor(slot: SlotSpec, isHighlighted: Bool) -> Color {
            guard slot.isEnabled else { return .clear }
            if slot.isDestructive && isHighlighted {
                return Color.red.opacity(0.18)
            }
            if slot.isActive {
                return Color.accentColor.opacity(isHighlighted ? 0.26 : 0.14)
            }
            if slot.isAccent {
                return Color.accentColor.opacity(isHighlighted ? 0.22 : 0.08)
            }
            if isHighlighted {
                return Color.primary.opacity(isDark ? 0.18 : 0.11)
            }
            return .clear
        }
    }

    private struct SlotSpec: Identifiable {
        let id: String
        let label: String
        let detail: String?
        let tooltip: String
        let previewColor: Color?
        let previewDotSize: CGFloat?
        let isActive: Bool
        var isAccent: Bool = false
        let isEnabled: Bool
        let isDestructive: Bool
        let onActivate: () -> Void
        let onLongPress: (() -> Void)?
        let icon: SlotIcon
    }

    @State private var submenuMode: RingMode = .toolOptions(.pen)
    @State private var navDir: NavDirection = .none
    @State private var hoveredHit: ConcentricRingHit? = nil
    @State private var hoveredSatellite: String? = nil
    @State private var scrubReadout: ScrubReadout? = nil
    @State private var scrubClearWorkItem: DispatchWorkItem? = nil
    @State private var editingColorSwatchIndex: Int? = nil
    @State private var customColorDraft: Color = .accentColor
    @State private var showCustomColorPopover: Bool = false
    @State private var cachedRecolorKind: RecolorPaletteKind? = nil
    #if os(macOS)
    @State private var macEventMonitor: Any? = nil
    #endif

    /// Two concentric rings: inner ring for tools (38...86 pt) and outer ring for the active tool's submenu (92...148 pt).
    nonisolated static let innerRadius: CGFloat = 38
    nonisolated static let outerRadius: CGFloat = 86
    nonisolated static let ringRadius: CGFloat = 62
    nonisolated static let ringDiameter: CGFloat = 172

    static let submenuInnerRadius: CGFloat = 92
    static let submenuOuterRadius: CGFloat = 148
    static let submenuRingRadius: CGFloat = 120
    static let submenuRingDiameter: CGFloat = 296

    static let shellSize: CGFloat = 352
    static let flickDeadzone: CGFloat = 36
    static let colorSlotAngle: CGFloat = -3 * .pi / 4 // 10:30 clock position (-135 deg)
    static let estimatedSize = CGSize(width: shellSize, height: shellSize)

    /// Clamps the circular wheel center cleanly inside the viewport so it surrounds
    /// the Pencil tip or cursor without ever clipping off-screen.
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

    /// Computes angular sectors around the donut. When `pinLastToColorSlot` is true,
    /// the last slot is anchored at 10:30 (-135 deg) spanning 45 deg for spatial muscle memory.
    static func computeSectors(
        count: Int,
        pinLastToColorSlot: Bool = false,
        radius: CGFloat = ringRadius
    ) -> [RadialSectorSpec] {
        let safeCount = max(count, 1)
        var result: [RadialSectorSpec] = []
        result.reserveCapacity(safeCount)

        if pinLastToColorSlot && safeCount >= 2 {
            let pinnedHalf: CGFloat = .pi / 8 // 22.5 deg (45 deg total)
            let startBase = colorSlotAngle + pinnedHalf // -112.5 deg
            let span: CGFloat = 2 * .pi - 2 * pinnedHalf // 315 deg
            let otherCount = safeCount - 1
            let step = span / CGFloat(otherCount)

            for i in 0..<otherCount {
                let s = startBase + CGFloat(i) * step
                let e = s + step
                let mid = (s + e) / 2
                result.append(
                    RadialSectorSpec(
                        startAngle: s,
                        endAngle: e,
                        midAngle: mid,
                        offset: CGSize(width: cos(mid) * radius, height: sin(mid) * radius)
                    )
                )
            }

            let colorStart = colorSlotAngle - pinnedHalf
            let colorEnd = colorSlotAngle + pinnedHalf
            result.append(
                RadialSectorSpec(
                    startAngle: colorStart,
                    endAngle: colorEnd,
                    midAngle: colorSlotAngle,
                    offset: CGSize(width: cos(colorSlotAngle) * radius, height: sin(colorSlotAngle) * radius)
                )
            )
            return result
        }

        let step = (2 * .pi) / CGFloat(safeCount)
        let startBase = -CGFloat.pi / 2 - step / 2
        for i in 0..<safeCount {
            let s = startBase + CGFloat(i) * step
            let e = s + step
            let mid = (s + e) / 2
            result.append(
                RadialSectorSpec(
                    startAngle: s,
                    endAngle: e,
                    midAngle: mid,
                    offset: CGSize(width: cos(mid) * radius, height: sin(mid) * radius)
                )
            )
        }
        return result
    }

    /// Returns the sector index matching an offset `(dx, dy)` from the ring center, or `nil` inside the dead-zone.
    static func hitTestSector(
        dx: CGFloat,
        dy: CGFloat,
        sectors: [RadialSectorSpec],
        minRadius: CGFloat = flickDeadzone
    ) -> Int? {
        guard hypot(dx, dy) >= minRadius, !sectors.isEmpty else { return nil }
        let angle = atan2(dy, dx)
        let twoPi = 2 * CGFloat.pi
        for (idx, sec) in sectors.enumerated() {
            let width = sec.endAngle - sec.startAngle
            var diff = (angle - sec.startAngle).truncatingRemainder(dividingBy: twoPi)
            if diff < 0 { diff += twoPi }
            if diff <= width + 1e-4 {
                return idx
            }
        }
        return 0
    }

    /// Hit-tests across the two concentric rings (inner tools ring and outer submenu ring), returning `nil` inside the center dead-zone.
    static func hitTestConcentric(
        dx: CGFloat,
        dy: CGFloat,
        innerSectors: [RadialSectorSpec],
        outerSectors: [RadialSectorSpec]
    ) -> ConcentricRingHit? {
        let dist = hypot(dx, dy)
        guard dist >= flickDeadzone else { return nil }
        if dist >= submenuInnerRadius,
           !outerSectors.isEmpty,
           let idx = hitTestSector(dx: dx, dy: dy, sectors: outerSectors, minRadius: submenuInnerRadius) {
            return .outer(idx)
        }
        if let idx = hitTestSector(dx: dx, dy: dy, sectors: innerSectors, minRadius: flickDeadzone) {
            return .inner(idx)
        }
        return nil
    }

    /// Index of the 9th (custom / eyedropper) color preset slot (keyboard shortcut 9).
    static let customColorPresetIndex: Int = 8

    private static let supportedRingToolbarItems: Set<ToolbarItemID> = [
        .pen, .sharpie, .highlighter, .fill, .shape, .text, .eraser, .pointer, .select, .scenes
    ]

    /// Resolves the visible radial ring items directly from the user's pinned toolbar order.
    /// Excludes `.scenes` in PDF mode where canvas scenes do not apply.
    static func resolveRadialToolbarItems(
        from pinned: [ToolbarItemID],
        isPDFMode: Bool = false
    ) -> [ToolbarItemID] {
        pinned.filter { item in
            if item == .scenes && isPDFMode { return false }
            return supportedRingToolbarItems.contains(item)
        }
    }

    private var isRecoloringSelection: Bool {
        guard model.hasSelectedItems else { return false }
        if model.currentTool.isSelectionTool { return true }
        if case .colors(let ret) = submenuMode,
           case .toolOptions(let t) = ret,
           t.isSelectionTool {
            return true
        }
        if case .toolOptions(let t) = submenuMode, t.isSelectionTool {
            return true
        }
        return false
    }

    /// Computes the selection's recolor palette category with zero-allocation early exit.
    private func computeRecolorPaletteKind() -> RecolorPaletteKind {
        if !model.selectedStrokeIds.isEmpty
            && model.selectedFillIds.isEmpty
            && model.selectedShapeIds.isEmpty
            && model.selectedTextIds.isEmpty {
            let targetCount = model.selectedStrokeIds.count
            var matched = 0
            var allHighlighter = true
            var allSharpie = true
            for stroke in model.strokes {
                guard model.selectedStrokeIds.contains(stroke.id) else { continue }
                matched += 1
                if !stroke.isHighlighter { allHighlighter = false }
                if !stroke.isSharpie { allSharpie = false }
                if !allHighlighter && !allSharpie {
                    return .pen
                }
                if matched == targetCount { break }
            }
            if matched > 0 {
                if allHighlighter { return .highlighter }
                if allSharpie { return .sharpie }
            }
        }
        if !model.selectedFillIds.isEmpty && model.selectedStrokeIds.isEmpty && model.selectedShapeIds.isEmpty && model.selectedTextIds.isEmpty {
            return .fill
        }
        if !model.selectedShapeIds.isEmpty && model.selectedStrokeIds.isEmpty && model.selectedFillIds.isEmpty && model.selectedTextIds.isEmpty {
            return .shape
        }
        if !model.selectedTextIds.isEmpty && model.selectedStrokeIds.isEmpty && model.selectedFillIds.isEmpty && model.selectedShapeIds.isEmpty {
            return .text
        }
        return .pen
    }

    /// Returns the most relevant preset palette when recoloring the current selection.
    private var recolorPalettePresets: [Color] {
        switch cachedRecolorKind ?? computeRecolorPaletteKind() {
        case .highlighter: return model.highlighterPresets
        case .sharpie: return model.sharpiePresets
        case .fill: return model.fillPresets
        case .shape: return model.shapePresets
        case .text: return model.textPresets
        case .pen: return model.penPresets
        }
    }

    private var activeToolColor: Color {
        switch model.currentTool {
        case .pen: return model.penColor
        case .sharpie: return model.sharpieColor
        case .highlighter: return model.highlighterColor
        case .fill: return model.fillColor
        case .shape: return model.shapeColor
        case .text: return model.textColor
        default: return model.penColor
        }
    }

    private var activeToolPresets: [Color] {
        if isRecoloringSelection {
            return recolorPalettePresets
        }
        switch model.currentTool {
        case .pen: return model.penPresets
        case .sharpie: return model.sharpiePresets
        case .highlighter: return model.highlighterPresets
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
        case .highlighter: return model.highlighterPresetIndex
        case .fill: return model.fillPresetIndex
        case .shape: return model.shapePresetIndex
        case .text: return model.textPresetIndex
        default: return model.penPresetIndex
        }
    }

    private func navigate(to next: RingMode, direction: NavDirection) {
        navDir = direction
        if case .outer = hoveredHit {
            hoveredHit = nil
        }
        RadialHaptics.tick()
        withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
            submenuMode = next
        }
    }

    private func selectPreset(_ idx: Int) {
        if isRecoloringSelection {
            let presets = recolorPalettePresets
            if presets.indices.contains(idx) {
                model.recolorSelected(to: presets[idx], presetIndex: idx)
            }
            return
        }
        switch model.currentTool {
        case .pen:
            model.selectPenPreset(idx)
        case .sharpie:
            model.selectSharpiePreset(idx)
        case .highlighter:
            model.selectHighlighterPreset(idx)
        case .fill:
            model.selectFillPreset(idx)
        case .shape:
            model.selectShapePreset(idx)
        case .text:
            model.selectTextPreset(idx)
        default:
            model.selectPenPreset(idx)
        }
    }

    private func updateCurrentToolPresetColor(at idx: Int, to color: Color) {
        let isDark = model.appSettings.isDarkMode
        if isRecoloringSelection {
            // Pass presetIndex: -1 so custom / eyedropper colors render directly instead of being overridden by preset slots.
            model.recolorSelected(to: color, presetIndex: -1)
            return
        }
        let targetTool: Tool = {
            switch model.currentTool {
            case .pen, .sharpie, .highlighter, .fill, .shape, .text: return model.currentTool
            default: return .pen
            }
        }()
        model.updatePresetColor(for: targetTool, index: idx, dark: isDark, to: color)
        selectPreset(idx)
    }

    private func triggerEyedropperOrCustomPicker() {
        // Always write picked custom colors into the 9th custom color slot (index 8, shortcut 9)
        let targetIdx = min(Self.customColorPresetIndex, max(0, activeToolPresets.count - 1))
        #if os(macOS)
        let sampler = NSColorSampler()
        sampler.show { selected in
            guard let nsColor = selected else { return }
            DispatchQueue.main.async {
                updateCurrentToolPresetColor(at: targetIdx, to: Color(nsColor: nsColor))
                RadialHaptics.confirm()
                onDismiss()
            }
        }
        #else
        editingColorSwatchIndex = targetIdx
        customColorDraft = activeToolPresets.indices.contains(targetIdx) ? activeToolPresets[targetIdx] : activeToolColor
        showCustomColorPopover = true
        #endif
    }

    private func openCustomColorEditor(for idx: Int) {
        let initial = activeToolPresets.indices.contains(idx) ? activeToolPresets[idx] : activeToolColor
        #if os(macOS)
        let targetModel = model
        let isRecolor = isRecoloringSelection
        let targetDark = targetModel.appSettings.isDarkMode
        let targetTool: Tool = {
            switch targetModel.currentTool {
            case .pen, .sharpie, .highlighter, .fill, .shape, .text: return targetModel.currentTool
            default: return .pen
            }
        }()
        MacColorPanelCoordinator.shared.present(
            initialColor: initial,
            supportsOpacity: false,
            owner: UUID()
        ) { newColor in
            if isRecolor {
                targetModel.recolorSelected(to: newColor, presetIndex: -1)
                return
            }
            targetModel.updatePresetColor(for: targetTool, index: idx, dark: targetDark, to: newColor)
            switch targetTool {
            case .pen: targetModel.selectPenPreset(idx)
            case .sharpie: targetModel.selectSharpiePreset(idx)
            case .highlighter: targetModel.selectHighlighterPreset(idx)
            case .fill: targetModel.selectFillPreset(idx)
            case .shape: targetModel.selectShapePreset(idx)
            case .text: targetModel.selectTextPreset(idx)
            default: targetModel.selectPenPreset(idx)
            }
        }
        onDismiss()
        #else
        editingColorSwatchIndex = idx
        customColorDraft = initial
        showCustomColorPopover = true
        #endif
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
            case .highlighter: return "Highlighter"
            case .fill: return "Fill"
            case .shape: return "Shapes"
            case .text: return "Text"
            case .eraser: return "Eraser"
            case .pointer: return "Pointer"
            case .select: return "Lasso"
            }
        }
    }

    private func showScrub(_ readout: ScrubReadout) {
        scrubReadout = readout
        scrubClearWorkItem?.cancel()
        let work = DispatchWorkItem {
            withAnimation(.easeOut(duration: 0.16)) {
                scrubReadout = nil
            }
        }
        scrubClearWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.95, execute: work)
    }

    // MARK: - Build Current Ring Slots

    private func colorTriggerSlot(returnTo: RingMode, tooltip: String) -> SlotSpec {
        let isColorsActive: Bool = {
            if case .colors = submenuMode { return true }
            return false
        }()
        return SlotSpec(
            id: "color-trigger",
            label: isRecoloringSelection ? "Recolor" : "Colors",
            detail: "Swatches",
            tooltip: tooltip,
            previewColor: activeToolColor,
            previewDotSize: nil,
            isActive: false,
            isAccent: isColorsActive,
            isEnabled: true,
            isDestructive: false,
            onActivate: {
                if case .colors(let ret) = submenuMode {
                    navigate(to: ret, direction: .back)
                } else {
                    navigate(to: .colors(returnTo: returnTo), direction: .forward)
                }
            },
            onLongPress: nil,
            icon: .colorTrigger(activeToolColor)
        )
    }

    private var rootSubmenuMode: RingMode {
        model.hasSelectedItems ? .toolOptions(.select) : .toolOptions(model.currentTool)
    }

    private var innerToolsSpec: (slots: [SlotSpec], pinLastToColorSlot: Bool) {
        func itemDetail(_ item: ToolbarItemID) -> String {
            switch item {
            case .pen: return "\(String(format: "%g", model.penSettings.thickness)) pt"
            case .sharpie: return "\(String(format: "%g", model.sharpieSettings.thickness)) pt"
            case .highlighter: return "\(String(format: "%g", model.highlighterSettings.thickness)) pt · \(Int((model.highlighterSettings.opacity * 100).rounded()))%"
            case .fill: return "\(Int((model.fillSettings.opacity * 100).rounded()))%"
            case .shape: return model.shapeSettings.kind.title
            case .text: return "\(Int(model.activeTextFontSize)) pt"
            case .eraser: return "\(Int(model.eraserSettings.size)) px"
            case .pointer: return model.hasSelectedItems ? "Selected" : "Marquee"
            case .select: return model.hasSelectedItems ? "Selected" : "Lasso"
            case .scenes: return "\(model.scenes.count) \(model.scenes.count == 1 ? "scene" : "scenes")"
            default: return item.title
            }
        }

        let visibleItems = Self.resolveRadialToolbarItems(
            from: model.pinnedToolbarItems,
            isPDFMode: model.isPDFMode
        )

        var items: [SlotSpec] = []
        if RadialPasteboardCache.canPaste(model: model) {
            items.append(
                SlotSpec(
                    id: "paste",
                    label: "Paste",
                    detail: "Clipboard",
                    tooltip: "Paste from Clipboard (⌘V)",
                    previewColor: nil,
                    previewDotSize: nil,
                    isActive: false,
                    isAccent: true,
                    isEnabled: true,
                    isDestructive: false,
                    onActivate: {
                        model.paste()
                        RadialHaptics.confirm()
                        onDismiss()
                    },
                    onLongPress: nil,
                    icon: .systemImage(name: "doc.on.clipboard", size: 15, weight: .semibold, color: nil)
                )
            )
        }
        items.append(contentsOf: visibleItems.map { item in
            if item == .scenes {
                return SlotSpec(
                    id: item.rawValue,
                    label: item.title,
                    detail: itemDetail(item),
                    tooltip: "Open Scenes",
                    previewColor: nil,
                    previewDotSize: nil,
                    isActive: false,
                    isEnabled: true,
                    isDestructive: false,
                    onActivate: {
                        RadialHaptics.confirm()
                        onDismiss()
                        onOpenScenes?()
                    },
                    onLongPress: nil,
                    icon: .systemImage(name: item.systemImage, size: 15, weight: .medium, color: .primary)
                )
            }

            let tool = item.associatedTool ?? .pen
            let isSelected = model.currentTool == tool
            return SlotSpec(
                id: item.rawValue,
                label: item.title,
                detail: isSelected ? "Active · Tap to close" : itemDetail(item),
                tooltip: isSelected ? "\(item.title) (tap again to close)" : "Switch to \(item.title)",
                previewColor: nil,
                previewDotSize: nil,
                isActive: isSelected,
                isEnabled: true,
                isDestructive: false,
                onActivate: {
                    if model.currentTool != tool {
                        model.selectTool(tool)
                        navigate(to: .toolOptions(tool), direction: .forward)
                    } else if submenuMode != .toolOptions(tool) {
                        navigate(to: .toolOptions(tool), direction: .back)
                    } else {
                        RadialHaptics.confirm()
                        onDismiss()
                    }
                },
                onLongPress: {
                    if model.currentTool != tool {
                        model.selectTool(tool)
                    }
                    navigate(to: .toolOptions(tool), direction: .forward)
                },
                icon: .toolIcon(name: item.systemImage, isSelected: isSelected)
            )
        })
        let backTarget: RingMode = {
            if case .colors(let ret) = submenuMode { return ret }
            return submenuMode
        }()
        items.append(
            colorTriggerSlot(
                returnTo: backTarget,
                tooltip: isRecoloringSelection ? "Recolor Selection" : "Colors"
            )
        )
        return (items, true)
    }

    private var outerSubmenuSpec: (slots: [SlotSpec], pinLastToColorSlot: Bool) {
        let resolvedMode: RingMode = (submenuMode == .tools) ? rootSubmenuMode : submenuMode
        switch resolvedMode {
        case .tools:
            return ([], false)

        case .colors(let returnTo):
            let presets = Array(activeToolPresets.prefix(9))
            var items: [SlotSpec] = presets.enumerated().map { idx, color in
                let isSelected = !isRecoloringSelection && activePresetIndex == idx
                let isCustomSlot = idx == Self.customColorPresetIndex
                return SlotSpec(
                    id: "swatch-\(idx)",
                    label: isCustomSlot ? "Custom" : "Color \(idx + 1)",
                    detail: isCustomSlot ? "Key 9 · Custom" : "Key \(idx + 1)",
                    tooltip: isCustomSlot
                        ? "Custom Color (Shortcut 9 · hold to edit)"
                        : "Color \(idx + 1) (Shortcut \(idx + 1) · hold to edit)",
                    previewColor: color,
                    previewDotSize: nil,
                    isActive: false,
                    isEnabled: true,
                    isDestructive: false,
                    onActivate: {
                        selectPreset(idx)
                        RadialHaptics.confirm()
                        if returnTo == .tools || isRecoloringSelection {
                            onDismiss()
                        } else {
                            navigate(to: returnTo, direction: .back)
                        }
                    },
                    onLongPress: {
                        openCustomColorEditor(for: idx)
                    },
                    icon: .colorSwatch(color: color, isSelected: isSelected)
                )
            }

            // Pinned at 10:30: Eyedropper / Custom Color Picker -> saves into 9th Custom Slot (Key 9)
            let customPreview = activeToolPresets.indices.contains(Self.customColorPresetIndex)
                ? activeToolPresets[Self.customColorPresetIndex]
                : activeToolColor
            items.append(
                SlotSpec(
                    id: "eyedropper",
                    label: "Eyedropper",
                    detail: "Sets Custom (9)",
                    tooltip: "Sample Screen Color into 9th Custom Slot (hold for Color Picker)",
                    previewColor: customPreview,
                    previewDotSize: nil,
                    isActive: false,
                    isEnabled: true,
                    isDestructive: false,
                    onActivate: { triggerEyedropperOrCustomPicker() },
                    onLongPress: {
                        let idx = min(Self.customColorPresetIndex, max(0, activeToolPresets.count - 1))
                        openCustomColorEditor(for: idx)
                    },
                    icon: .systemImage(name: "eyedropper", size: 15.5, weight: .medium, color: .primary)
                )
            )
            return (items, true)

        case .shapeStyle:
            if model.shapeSettings.kind.isLineLike {
                let styles = ConnectorStyle.allCases
                var items: [SlotSpec] = styles.map { style in
                    let isSelected = model.shapeSettings.connectorStyle == style
                    return SlotSpec(
                        id: "conn-\(style.id)",
                        label: style.title,
                        detail: "Connector",
                        tooltip: "\(style.title) Connector",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: isSelected,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.shapeSettings.connectorStyle = style
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: style.systemImage, size: 15.5, weight: isSelected ? .semibold : .medium, color: isSelected ? .white : .primary)
                    )
                }

                let startCap = model.shapeSettings.startArrowhead
                items.append(
                    SlotSpec(
                        id: "startCap",
                        label: "Start Cap",
                        detail: startCap.title,
                        tooltip: "Start Cap: \(startCap.title) (tap to cycle)",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: startCap != .none,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.shapeSettings.startArrowhead = startCap.next
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: startCap.startSystemImage, size: 15.5, weight: startCap != .none ? .semibold : .medium, color: startCap != .none ? .white : .primary)
                    )
                )

                items.append(
                    SlotSpec(
                        id: "swapCaps",
                        label: "Swap Caps",
                        detail: "Reverse",
                        tooltip: "Swap Start & End Caps",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: false,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            let tmp = model.shapeSettings.startArrowhead
                            model.shapeSettings.startArrowhead = model.shapeSettings.endArrowhead
                            model.shapeSettings.endArrowhead = tmp
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: "arrow.left.arrow.right", size: 15.5, weight: .medium, color: .primary)
                    )
                )

                let endCap = model.shapeSettings.endArrowhead
                items.append(
                    SlotSpec(
                        id: "endCap",
                        label: "End Cap",
                        detail: endCap.title,
                        tooltip: "End Cap: \(endCap.title) (tap to cycle)",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: endCap != .none,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.shapeSettings.endArrowhead = endCap.next
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: endCap.systemImage, size: 15.5, weight: endCap != .none ? .semibold : .medium, color: endCap != .none ? .white : .primary)
                    )
                )

                let dash = model.shapeSettings.strokeDash
                items.append(
                    SlotSpec(
                        id: "dash",
                        label: "Line Style",
                        detail: dash.title,
                        tooltip: "Line Style: \(dash.title) (tap to cycle)",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: dash != .solid,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.shapeSettings.strokeDash = dash.next
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: dash.systemImage, size: 15.5, weight: dash != .solid ? .semibold : .medium, color: dash != .solid ? .white : .primary)
                    )
                )

                let currentW = model.shapeSettings.lineWidth
                let dotSize = min(20, 5 + currentW * 3.5)
                items.append(
                    SlotSpec(
                        id: "widthCycle",
                        label: "Width",
                        detail: "\(String(format: "%g", currentW)) pt",
                        tooltip: "Stroke Width: \(String(format: "%g", currentW)) pt (tap to cycle)",
                        previewColor: nil,
                        previewDotSize: dotSize,
                        isActive: false,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            let opts = model.shapeSettings.widthOptions
                            if let idx = opts.firstIndex(where: { abs($0 - currentW) < 0.01 }) {
                                model.shapeSettings.lineWidth = opts[(idx + 1) % opts.count]
                            } else if let first = opts.first {
                                model.shapeSettings.lineWidth = first
                            }
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .widthDot(size: dotSize, color: Color.primary.opacity(0.75))
                    )
                )
                return (items, false)
            } else {
                var items: [SlotSpec] = model.shapeSettings.widthOptions.map { w in
                    let isSelected = abs(model.shapeSettings.lineWidth - w) < 0.01
                    let dotSize = min(22, 5 + w * 3.5)
                    return SlotSpec(
                        id: "shape-w-\(w)",
                        label: "Width",
                        detail: "\(String(format: "%g", w)) pt",
                        tooltip: "Stroke Width \(String(format: "%g", w)) pt",
                        previewColor: nil,
                        previewDotSize: dotSize,
                        isActive: isSelected,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.shapeSettings.lineWidth = w
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .widthDot(size: dotSize, color: isSelected ? Color.white : Color.primary.opacity(0.72))
                    )
                }

                let filled = model.shapeSettings.isFilled
                items.append(
                    SlotSpec(
                        id: "shapeFill",
                        label: filled ? "Filled" : "Outline",
                        detail: "Tap to toggle",
                        tooltip: filled ? "Filled Shape (tap for Outline)" : "Outline Only (tap for Fill)",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: filled,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.shapeSettings.isFilled.toggle()
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: filled ? "square.fill" : "square", size: 15.5, weight: filled ? .semibold : .medium, color: filled ? .white : .primary)
                    )
                )
                items.append(colorTriggerSlot(returnTo: .shapeStyle, tooltip: "Colors"))
                return (items, true)
            }

        case .toolOptions(let tool):
            switch tool {
            case .pen, .sharpie:
                let widths = tool == .pen ? model.penSettings.widthOptions : model.sharpieSettings.widthOptions
                let currentW = tool == .pen ? model.penSettings.thickness : model.sharpieSettings.thickness
                var items: [SlotSpec] = widths.map { w in
                    let isSelected = abs(currentW - w) < 0.01
                    let dotSize = min(22, 5 + w * 3.5)
                    return SlotSpec(
                        id: "w-\(w)",
                        label: tool == .pen ? "Pen" : "Sharpie",
                        detail: "\(String(format: "%g", w)) pt",
                        tooltip: "Width \(String(format: "%g", w)) pt",
                        previewColor: activeToolColor,
                        previewDotSize: dotSize,
                        isActive: isSelected,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            if tool == .pen {
                                model.penSettings.thickness = w
                            } else {
                                model.sharpieSettings.thickness = w
                            }
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .widthDot(size: dotSize, color: isSelected ? Color.white : Color.primary.opacity(0.72))
                    )
                }
                items.append(colorTriggerSlot(returnTo: .toolOptions(tool), tooltip: "Colors"))
                return (items, true)

            case .highlighter:
                var items: [SlotSpec] = model.highlighterSettings.widthOptions.map { w in
                    let isSelected = abs(model.highlighterSettings.thickness - w) < 0.5
                    let dotSize = min(24, 6 + w * 0.44)
                    return SlotSpec(
                        id: "hl-w-\(Int(w))",
                        label: "Highlighter",
                        detail: "\(Int(w)) pt",
                        tooltip: "Width \(Int(w)) pt",
                        previewColor: model.highlighterColor.opacity(model.highlighterSettings.opacity),
                        previewDotSize: dotSize,
                        isActive: isSelected,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.highlighterSettings.thickness = w
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .widthDot(size: dotSize, color: isSelected ? Color.white : Color.primary.opacity(0.72))
                    )
                }
                let pct = Int((model.highlighterSettings.opacity * 100).rounded())
                items.append(
                    SlotSpec(
                        id: "hl-opacity",
                        label: "Opacity",
                        detail: "\(pct)%",
                        tooltip: "Opacity \(pct)% (tap to cycle)",
                        previewColor: model.highlighterColor.opacity(model.highlighterSettings.opacity),
                        previewDotSize: nil,
                        isActive: false,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            let opts = model.highlighterSettings.opacityOptions
                            if let idx = opts.firstIndex(where: { abs($0 - model.highlighterSettings.opacity) < 0.02 }) {
                                model.highlighterSettings.opacity = opts[(idx + 1) % opts.count]
                            } else if let first = opts.first {
                                model.highlighterSettings.opacity = first
                            }
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .highlighterOpacity(color: model.highlighterColor, opacity: model.highlighterSettings.opacity, percent: pct)
                    )
                )
                items.append(colorTriggerSlot(returnTo: .toolOptions(.highlighter), tooltip: "Highlighter Colors"))
                return (items, true)

            case .fill:
                var items: [SlotSpec] = model.fillSettings.opacityOptions.map { op in
                    let isSelected = abs(model.fillSettings.opacity - op) < 0.02
                    let pct = Int((op * 100).rounded())
                    return SlotSpec(
                        id: "op-\(pct)",
                        label: "Opacity",
                        detail: "\(pct)%",
                        tooltip: "Opacity \(pct)%",
                        previewColor: model.fillColor.opacity(op),
                        previewDotSize: nil,
                        isActive: false,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.fillSettings.opacity = op
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .fillOpacity(color: model.fillColor, opacity: op, percent: pct, isSelected: isSelected)
                    )
                }

                let gapIcon: String = model.fillSettings.gapTolerance < 1.0 ? "lock.fill" : (model.fillSettings.gapTolerance < 4.0 ? "wand.and.stars" : "arrow.left.and.right")
                let gapLabel: String = model.fillSettings.gapTolerance < 1.0 ? "Strict" : (model.fillSettings.gapTolerance < 4.0 ? "Auto" : "Wide")
                let gapActive = model.fillSettings.gapTolerance >= 4.0
                items.append(
                    SlotSpec(
                        id: "fillGap",
                        label: "Gap Close",
                        detail: gapLabel,
                        tooltip: "Gap Closing: \(gapLabel) (tap to cycle)",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: gapActive,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            if model.fillSettings.gapTolerance < 1.0 {
                                model.fillSettings.gapTolerance = 2.5
                            } else if model.fillSettings.gapTolerance < 4.0 {
                                model.fillSettings.gapTolerance = 5.0
                            } else {
                                model.fillSettings.gapTolerance = 0
                            }
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: gapIcon, size: 15.5, weight: gapActive ? .semibold : .medium, color: gapActive ? .white : .primary)
                    )
                )

                let isBlend = model.fillSettings.overlapMode == .blend
                items.append(
                    SlotSpec(
                        id: "fillOverlap",
                        label: isBlend ? "Blend" : "Replace",
                        detail: "Overlap",
                        tooltip: isBlend ? "Blend Mode (tap for Replace)" : "Replace Mode (tap for Blend)",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: isBlend,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.fillSettings.overlapMode = isBlend ? .replace : .blend
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: isBlend ? "square.on.square" : "square.filled.on.square", size: 15.5, weight: isBlend ? .semibold : .medium, color: isBlend ? .white : .primary)
                    )
                )

                items.append(colorTriggerSlot(returnTo: .toolOptions(.fill), tooltip: "Colors"))
                return (items, true)

            case .shape:
                var items: [SlotSpec] = ShapeKind.allCases.map { kind in
                    let isSelected = model.shapeSettings.kind == kind
                    return SlotSpec(
                        id: "shape-\(kind.id)",
                        label: kind.title,
                        detail: "Shape",
                        tooltip: kind.title,
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: isSelected,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.shapeSettings.kind = kind
                            if kind == .line {
                                model.shapeSettings.startArrowhead = .none
                                model.shapeSettings.endArrowhead = .none
                            } else if kind == .arrow && model.shapeSettings.startArrowhead == .none && model.shapeSettings.endArrowhead == .none {
                                model.shapeSettings.endArrowhead = .arrow
                            }
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: kind.systemImage, size: 15.5, weight: isSelected ? .semibold : .medium, color: isSelected ? .white : .primary)
                    )
                }

                items.append(
                    SlotSpec(
                        id: "shapeStyle",
                        label: "Style",
                        detail: model.shapeSettings.kind.isLineLike ? "Caps & Line" : "Width & Fill",
                        tooltip: model.shapeSettings.kind.isLineLike ? "Connector Style & Caps" : "Stroke Width & Fill",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: false,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: { navigate(to: .shapeStyle, direction: .forward) },
                        onLongPress: nil,
                        icon: .systemImage(name: "slider.horizontal.3", size: 15.5, weight: .medium, color: .primary)
                    )
                )

                items.append(colorTriggerSlot(returnTo: .toolOptions(.shape), tooltip: "Colors"))
                return (items, true)

            case .text:
                let labels = ["S", "M", "L", "XL"]
                let sizes = Array(model.textSettings.sizeOptions.prefix(4))
                var items: [SlotSpec] = sizes.enumerated().map { idx, sz in
                    let isSelected = abs(model.activeTextFontSize - sz) < 0.5
                    let lbl = idx < labels.count ? labels[idx] : "\(Int(sz))"
                    return SlotSpec(
                        id: "txt-\(Int(sz))",
                        label: "Size \(lbl)",
                        detail: "\(Int(sz)) pt",
                        tooltip: "Font Size \(Int(sz)) pt",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: isSelected,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.setTextFontSize(sz)
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .textBadge(text: lbl, isSelected: isSelected)
                    )
                }

                let isBold = model.activeTextIsBold && model.editingTextSelection.length == 0
                items.append(
                    SlotSpec(
                        id: "bold",
                        label: "Bold",
                        detail: isBold ? "On" : "Off",
                        tooltip: "Bold",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: isBold,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.toggleTextBold()
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: "bold", size: 15.5, weight: isBold ? .semibold : .medium, color: isBold ? .white : .primary)
                    )
                )

                items.append(
                    SlotSpec(
                        id: "italic",
                        label: "Italic",
                        detail: "Format",
                        tooltip: "Italic",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: false,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.applyTextFormat(open: "*", close: "*")
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: "italic", size: 15.5, weight: .medium, color: .primary)
                    )
                )

                items.append(
                    SlotSpec(
                        id: "underline",
                        label: "Underline",
                        detail: "Format",
                        tooltip: "Underline",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: false,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.applyTextFormat(open: "<u>", close: "</u>")
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: "underline", size: 15.5, weight: .medium, color: .primary)
                    )
                )

                items.append(colorTriggerSlot(returnTo: .toolOptions(.text), tooltip: "Text Colors"))
                return (items, true)

            case .eraser:
                let sizes = [10, 20, 30, 40, 60]
                let isPartial = model.eraserSettings.mode == .partial
                let isFull = model.eraserSettings.mode == .full
                let targetIcon: String = {
                    switch model.eraserSettings.eraseTarget {
                    case .all: return "square.stack.3d.up"
                    case .pen: return "pencil.tip"
                    case .sharpie: return "pencil.line"
                    case .highlighter: return "highlighter"
                    case .fill: return "paint.bucket.classic"
                    }
                }()
                let targetActive = model.eraserSettings.eraseTarget != .all

                var items: [SlotSpec] = [
                    SlotSpec(
                        id: "partial",
                        label: "Partial",
                        detail: "Erase mode",
                        tooltip: "Partial Erase",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: isPartial,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.eraserSettings.mode = .partial
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: "circle.dotted", size: 15.5, weight: isPartial ? .semibold : .medium, color: isPartial ? .white : .primary)
                    ),
                    SlotSpec(
                        id: "full",
                        label: "Full Stroke",
                        detail: "Erase mode",
                        tooltip: "Full Stroke Erase",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: isFull,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.eraserSettings.mode = .full
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: "circle.fill", size: 15.5, weight: isFull ? .semibold : .medium, color: isFull ? .white : .primary)
                    ),
                    SlotSpec(
                        id: "target",
                        label: "Target",
                        detail: model.eraserSettings.eraseTarget.rawValue,
                        tooltip: "Erase Target: \(model.eraserSettings.eraseTarget.rawValue) (tap to cycle)",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: targetActive,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            let all = EraseTarget.allCases
                            if let idx = all.firstIndex(of: model.eraserSettings.eraseTarget) {
                                model.eraserSettings.eraseTarget = all[(idx + 1) % all.count]
                            } else {
                                model.eraserSettings.eraseTarget = .all
                            }
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: targetIcon, size: 15.5, weight: targetActive ? .semibold : .medium, color: targetActive ? .white : .primary)
                    ),
                ]

                for s in sizes {
                    let isSelected = abs(Int(model.eraserSettings.size) - s) <= 5
                    let dotSize = min(26, CGFloat(s) * 0.34 + 6)
                    items.append(
                        SlotSpec(
                            id: "er-\(s)",
                            label: "Eraser",
                            detail: "\(s) px",
                            tooltip: "Eraser Size \(s)",
                            previewColor: nil,
                            previewDotSize: dotSize,
                            isActive: isSelected,
                            isEnabled: true,
                            isDestructive: false,
                            onActivate: {
                                model.eraserSettings.size = CGFloat(s)
                                RadialHaptics.tick()
                            },
                            onLongPress: nil,
                            icon: .widthDot(size: dotSize, color: isSelected ? Color.white : Color.primary.opacity(0.65))
                        )
                    )
                }
                return (items, false)

            case .pointer, .select:
                let hasSelection = model.hasSelectedItems
                let canRecolor = !model.selectedStrokeIds.isEmpty || !model.selectedFillIds.isEmpty || !model.selectedShapeIds.isEmpty || !model.selectedTextIds.isEmpty
                let canPaste = RadialPasteboardCache.canPaste(model: model)

                let items: [SlotSpec] = [
                    SlotSpec(
                        id: "cut",
                        label: "Cut",
                        detail: "⌘X",
                        tooltip: "Cut Selection (⌘X)",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: false,
                        isEnabled: hasSelection,
                        isDestructive: false,
                        onActivate: {
                            model.cutSelected()
                            RadialHaptics.confirm()
                            onDismiss()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: "scissors", size: 15.5, weight: .medium, color: nil)
                    ),
                    SlotSpec(
                        id: "copy",
                        label: "Copy",
                        detail: "Selection",
                        tooltip: "Copy",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: false,
                        isEnabled: hasSelection,
                        isDestructive: false,
                        onActivate: {
                            model.copySelected()
                            RadialHaptics.confirm()
                            onDismiss()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: "doc.on.doc", size: 15.5, weight: .medium, color: nil)
                    ),
                    SlotSpec(
                        id: "paste",
                        label: "Paste",
                        detail: "Clipboard",
                        tooltip: "Paste (⌘V)",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: false,
                        isAccent: canPaste,
                        isEnabled: true,
                        isDestructive: false,
                        onActivate: {
                            model.paste()
                            RadialHaptics.confirm()
                            onDismiss()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: "doc.on.clipboard", size: 15.5, weight: canPaste ? .semibold : .medium, color: nil)
                    ),
                    SlotSpec(
                        id: "duplicate",
                        label: "Duplicate",
                        detail: "Selection",
                        tooltip: "Duplicate",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: false,
                        isEnabled: hasSelection,
                        isDestructive: false,
                        onActivate: {
                            model.duplicateSelected()
                            RadialHaptics.confirm()
                            onDismiss()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: "plus.square.on.square", size: 15.5, weight: .medium, color: nil)
                    ),
                    SlotSpec(
                        id: "bringToFront",
                        label: "To Front",
                        detail: "⌘] · hold Fwd",
                        tooltip: "Bring to Front (⌘] · hold for Bring Forward ⌥⌘])",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: false,
                        isEnabled: hasSelection,
                        isDestructive: false,
                        onActivate: {
                            model.bringSelectedToFront()
                            RadialHaptics.confirm()
                            onDismiss()
                        },
                        onLongPress: {
                            model.bringSelectedForward()
                            RadialHaptics.tick()
                        },
                        icon: .systemImage(name: "square.2.layers.3d.top.filled", size: 15.5, weight: .medium, color: nil)
                    ),
                    SlotSpec(
                        id: "sendToBack",
                        label: "To Back",
                        detail: "⌘[ · hold Back",
                        tooltip: "Send to Back (⌘[ · hold for Send Backward ⌥⌘[)",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: false,
                        isEnabled: hasSelection,
                        isDestructive: false,
                        onActivate: {
                            model.sendSelectedToBack()
                            RadialHaptics.confirm()
                            onDismiss()
                        },
                        onLongPress: {
                            model.sendSelectedBackward()
                            RadialHaptics.tick()
                        },
                        icon: .systemImage(name: "square.2.layers.3d.bottom.filled", size: 15.5, weight: .medium, color: nil)
                    ),
                    SlotSpec(
                        id: "delete",
                        label: "Delete",
                        detail: "Selection",
                        tooltip: "Delete Selection",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: false,
                        isEnabled: hasSelection,
                        isDestructive: true,
                        onActivate: {
                            model.deleteSelected()
                            RadialHaptics.confirm()
                            onDismiss()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: "trash", size: 15.5, weight: .medium, color: nil)
                    ),
                    SlotSpec(
                        id: "enlarge",
                        label: "Enlarge",
                        detail: "+15% · hold -",
                        tooltip: "Enlarge +15% (hold to Shrink -15%)",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: false,
                        isEnabled: hasSelection,
                        isDestructive: false,
                        onActivate: {
                            model.transformSelected(scale: 1.15, rotation: 0)
                            RadialHaptics.tick()
                        },
                        onLongPress: {
                            model.transformSelected(scale: 0.85, rotation: 0)
                            RadialHaptics.tick()
                        },
                        icon: .systemImage(name: "plus.magnifyingglass", size: 15.5, weight: .medium, color: nil)
                    ),
                    SlotSpec(
                        id: "rotate",
                        label: "Rotate",
                        detail: "+15°",
                        tooltip: "Rotate +15°",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: false,
                        isEnabled: hasSelection,
                        isDestructive: false,
                        onActivate: {
                            model.transformSelected(scale: 1.0, rotation: .pi / 12)
                            RadialHaptics.tick()
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: "rotate.right", size: 15.5, weight: .medium, color: nil)
                    ),
                    SlotSpec(
                        id: "recolor",
                        label: "Recolor",
                        detail: "Swatches",
                        tooltip: "Recolor Selection",
                        previewColor: nil,
                        previewDotSize: nil,
                        isActive: false,
                        isEnabled: canRecolor,
                        isDestructive: false,
                        onActivate: {
                            navigate(to: .colors(returnTo: .toolOptions(.select)), direction: .forward)
                        },
                        onLongPress: nil,
                        icon: .systemImage(name: "paintpalette", size: 15.5, weight: .medium, color: nil)
                    ),
                ]
                return (items, true)
            }
        }
    }

    // MARK: - Body

    var body: some View {
        let innerSpec = innerToolsSpec
        let outerSpec = outerSubmenuSpec
        let innerSlots = innerSpec.slots
        let outerSlots = outerSpec.slots
        let innerSectors = Self.cachedSectors(
            count: innerSlots.count,
            pinLastToColorSlot: innerSpec.pinLastToColorSlot,
            radius: Self.ringRadius
        )
        let outerSectors = outerSlots.isEmpty
            ? []
            : Self.cachedSectors(
                count: outerSlots.count,
                pinLastToColorSlot: outerSpec.pinLastToColorSlot,
                radius: Self.submenuRingRadius
            )

        let hoveredInnerIdx: Int? = {
            if case .inner(let idx) = hoveredHit { return idx }
            return nil
        }()
        let hoveredOuterIdx: Int? = {
            if case .outer(let idx) = hoveredHit { return idx }
            return nil
        }()
        let hoveredSlot: SlotSpec? = {
            switch hoveredHit {
            case .inner(let idx):
                return innerSlots.indices.contains(idx) ? innerSlots[idx] : nil
            case .outer(let idx):
                return outerSlots.indices.contains(idx) ? outerSlots[idx] : nil
            case nil:
                return nil
            }
        }()

        LiquidGlassContainer(spacing: 12) {
            ZStack {
                // Isolated drag observer so 1px right-click flick deltas never invalidate this body
                // unless the hit-tested sector across inner or outer concentric rings actually changes.
                RadialDragObserver(
                    model: model,
                    innerSectors: innerSectors,
                    outerSectors: outerSectors,
                    onHitChanged: { hit in
                        if hit != hoveredHit {
                            hoveredHit = hit
                            if hit != nil { RadialHaptics.tick() }
                        }
                    },
                    onCommitOffset: { off in
                        guard let hit = Self.hitTestConcentric(
                            dx: off.width,
                            dy: off.height,
                            innerSectors: innerSectors,
                            outerSectors: outerSectors
                        ) else { return }
                        switch hit {
                        case .inner(let idx):
                            if innerSlots.indices.contains(idx), innerSlots[idx].isEnabled {
                                innerSlots[idx].onActivate()
                            }
                        case .outer(let idx):
                            if outerSlots.indices.contains(idx), outerSlots[idx].isEnabled {
                                outerSlots[idx].onActivate()
                            }
                        }
                    }
                )

                // Integrated Curved Satellite Undo & Redo Wings
                satelliteWings

                // Two Concentric Liquid Glass Rings: Inner (Tools) + Outer (Submenu)
                concentricRingsContent(
                    innerSlots: innerSlots,
                    innerSectors: innerSectors,
                    hoveredInnerIdx: hoveredInnerIdx,
                    outerSlots: outerSlots,
                    outerSectors: outerSectors,
                    hoveredOuterIdx: hoveredOuterIdx,
                    hoveredSlot: hoveredSlot
                )
            }
            .frame(width: Self.shellSize, height: Self.shellSize)
        }
        .popover(isPresented: $showCustomColorPopover) {
            VStack(spacing: 10) {
                ColorPicker("Custom Swatch", selection: $customColorDraft, supportsOpacity: false)
                    .labelsHidden()
                Button("Apply") {
                    if let idx = editingColorSwatchIndex {
                        updateCurrentToolPresetColor(at: idx, to: customColorDraft)
                    }
                    showCustomColorPopover = false
                }
                .liquidGlassProminentButton()
                .controlSize(.small)
            }
            .padding(12)
        }
        .onAppear {
            submenuMode = model.hasSelectedItems ? .toolOptions(.select) : .toolOptions(model.currentTool)
            cachedRecolorKind = computeRecolorPaletteKind()
            navDir = .none
            hoveredHit = nil
            hoveredSatellite = nil
            scrubReadout = nil
            installMacEventMonitor()
        }
        .onDisappear {
            removeMacEventMonitor()
        }
        .onChange(of: model.selectedStrokeIds) { _, _ in
            cachedRecolorKind = computeRecolorPaletteKind()
        }
        .onChange(of: model.selectedFillIds) { _, _ in
            cachedRecolorKind = computeRecolorPaletteKind()
        }
        .onChange(of: model.selectedShapeIds) { _, _ in
            cachedRecolorKind = computeRecolorPaletteKind()
        }
        .onChange(of: model.selectedTextIds) { _, _ in
            cachedRecolorKind = computeRecolorPaletteKind()
        }
    }

    private var directionalTransition: AnyTransition {
        switch navDir {
        case .forward:
            return .asymmetric(
                insertion: .scale(scale: 0.90).combined(with: .opacity),
                removal: .scale(scale: 1.06).combined(with: .opacity)
            )
        case .back:
            return .asymmetric(
                insertion: .scale(scale: 1.06).combined(with: .opacity),
                removal: .scale(scale: 0.90).combined(with: .opacity)
            )
        case .none:
            return .opacity
        }
    }

    @ViewBuilder
    private func concentricRingsContent(
        innerSlots: [SlotSpec],
        innerSectors: [RadialSectorSpec],
        hoveredInnerIdx: Int?,
        outerSlots: [SlotSpec],
        outerSectors: [RadialSectorSpec],
        hoveredOuterIdx: Int?,
        hoveredSlot: SlotSpec?
    ) -> some View {
        let isDark = model.appSettings.isDarkMode
        let hasOuter = !outerSlots.isEmpty
        let activeDiameter = hasOuter ? Self.submenuRingDiameter : Self.ringDiameter
        let activeRadius = activeDiameter / 2

        let ringsContent = ZStack {
            #if os(iOS)
            let rimOuter = isDark ? Color.white.opacity(0.20) : Color.black.opacity(0.09)
            let rimInner = isDark ? Color.white.opacity(0.14) : Color.black.opacity(0.07)

            if hasOuter {
                AnnularRingShape(
                    innerRadius: Self.outerRadius,
                    outerRadius: Self.submenuInnerRadius
                )
                .fill(Color.primary.opacity(isDark ? 0.14 : 0.06))
                .frame(width: activeDiameter, height: activeDiameter)
                .allowsHitTesting(false)

                Circle()
                    .stroke(rimOuter, lineWidth: 0.75)
                    .frame(width: Self.submenuRingDiameter, height: Self.submenuRingDiameter)
                    .allowsHitTesting(false)
                Circle()
                    .stroke(rimInner, lineWidth: 0.75)
                    .frame(width: Self.submenuInnerRadius * 2, height: Self.submenuInnerRadius * 2)
                    .allowsHitTesting(false)
            }

            Circle()
                .stroke(rimOuter, lineWidth: 0.75)
                .frame(width: Self.ringDiameter, height: Self.ringDiameter)
                .allowsHitTesting(false)
            Circle()
                .stroke(rimInner, lineWidth: 0.75)
                .frame(width: Self.innerRadius * 2, height: Self.innerRadius * 2)
                .allowsHitTesting(false)
            #else
            ConcentricRingsBackdropView(isDark: isDark, showOuterRing: hasOuter)
                .equatable()
            #endif

            if hasOuter {
                RadialWedgeRingLayer(
                    slots: outerSlots,
                    sectors: outerSectors,
                    innerRadius: Self.submenuInnerRadius,
                    outerRadius: Self.submenuOuterRadius,
                    iconSize: 38,
                    highlightedIndex: hoveredOuterIdx,
                    isDark: isDark
                )
                .id(submenuMode.key)
                .transition(directionalTransition)
            }

            RadialWedgeRingLayer(
                slots: innerSlots,
                sectors: innerSectors,
                innerRadius: Self.innerRadius,
                outerRadius: Self.outerRadius,
                iconSize: 32,
                highlightedIndex: hoveredInnerIdx,
                isDark: isDark
            )

            centerHub(hoveredSlot: hoveredSlot)
        }
        .frame(width: activeDiameter, height: activeDiameter)

        #if os(iOS)
        ringsContent
            .liquidGlassCircle()
            .shadow(color: Color.black.opacity(isDark ? 0.52 : 0.18), radius: 20, x: 0, y: 8)
            .onContinuousHover { phase in
                switch phase {
                case .active(let pt):
                    let dx = pt.x - activeRadius
                    let dy = pt.y - activeRadius
                    let dist = hypot(dx, dy)
                    if dist >= Self.innerRadius && dist <= activeRadius {
                        let nextHit = Self.hitTestConcentric(
                            dx: dx,
                            dy: dy,
                            innerSectors: innerSectors,
                            outerSectors: outerSectors
                        )
                        if nextHit != hoveredHit {
                            hoveredHit = nextHit
                            switch nextHit {
                            case .inner(let i):
                                if innerSlots.indices.contains(i), innerSlots[i].isEnabled {
                                    RadialHaptics.tick()
                                }
                            case .outer(let i):
                                if outerSlots.indices.contains(i), outerSlots[i].isEnabled {
                                    RadialHaptics.tick()
                                }
                            case nil:
                                break
                            }
                        }
                    } else if hoveredHit != nil {
                        hoveredHit = nil
                    }
                case .ended:
                    if hoveredHit != nil {
                        hoveredHit = nil
                    }
                }
            }
            .pointingHand()
        #else
        ringsContent
            .onContinuousHover { phase in
                switch phase {
                case .active(let pt):
                    let dx = pt.x - activeRadius
                    let dy = pt.y - activeRadius
                    let dist = hypot(dx, dy)
                    if dist >= Self.innerRadius && dist <= activeRadius {
                        let nextHit = Self.hitTestConcentric(
                            dx: dx,
                            dy: dy,
                            innerSectors: innerSectors,
                            outerSectors: outerSectors
                        )
                        if nextHit != hoveredHit {
                            hoveredHit = nextHit
                            switch nextHit {
                            case .inner(let i):
                                if innerSlots.indices.contains(i), innerSlots[i].isEnabled {
                                    RadialHaptics.tick()
                                }
                            case .outer(let i):
                                if outerSlots.indices.contains(i), outerSlots[i].isEnabled {
                                    RadialHaptics.tick()
                                }
                            case nil:
                                break
                            }
                        }
                    } else if hoveredHit != nil {
                        hoveredHit = nil
                    }
                case .ended:
                    if hoveredHit != nil {
                        hoveredHit = nil
                    }
                }
            }
            .pointingHand()
        #endif
    }

    // MARK: - Live Center Hub

    private var centerBackText: String? {
        switch submenuMode {
        case .tools, .toolOptions:
            return nil
        case .colors(let ret):
            return backLabel(for: ret)
        case .shapeStyle:
            return "Shapes"
        }
    }

    private func handleCenterTap() {
        switch submenuMode {
        case .colors(let ret):
            navigate(to: ret, direction: .back)
        case .shapeStyle:
            navigate(to: .toolOptions(.shape), direction: .back)
        case .tools, .toolOptions:
            onDismiss()
        }
    }

    @ViewBuilder
    private func centerHub(hoveredSlot: SlotSpec?) -> some View {
        let isExpanded = centerBackText != nil || hoveredSlot != nil || hoveredSatellite != nil || scrubReadout != nil
        let hubSize: CGFloat = isExpanded ? 72 : 48

        Button(action: handleCenterTap) {
            Group {
                if let scrub = scrubReadout {
                    VStack(spacing: 2) {
                        if let ds = scrub.dotSize {
                            Circle()
                                .fill(scrub.color ?? Color.primary)
                                .frame(width: min(18, ds), height: min(18, ds))
                        }
                        Text(scrub.detail)
                            .font(.system(size: 10.5, weight: .bold))
                            .foregroundColor(.primary)
                            .lineLimit(1)
                    }
                } else if let sat = hoveredSatellite {
                    VStack(spacing: 1) {
                        Text(sat == "undo" ? "Undo" : "Redo")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundColor(.primary)
                        Text(sat == "undo" ? (model.canUndo ? "Step back" : "Empty") : (model.canRedo ? "Step fwd" : "Empty"))
                            .font(.system(size: 8.5, weight: .medium))
                            .foregroundColor(.secondary)
                    }
                } else if let slot = hoveredSlot {
                    VStack(spacing: 1.5) {
                        if centerBackText != nil {
                            Image(systemName: "chevron.backward")
                                .font(.system(size: 8.5, weight: .semibold))
                                .foregroundColor(.secondary)
                        }
                        if let dotSize = slot.previewDotSize {
                            Circle()
                                .fill(slot.previewColor ?? Color.primary)
                                .frame(width: min(15, dotSize * 0.78), height: min(15, dotSize * 0.78))
                        } else if let c = slot.previewColor {
                            Circle()
                                .fill(c)
                                .frame(width: 12, height: 12)
                                .overlay(Circle().stroke(Color.primary.opacity(0.2), lineWidth: 0.75))
                        }
                        Text(slot.label)
                            .font(.system(size: 10, weight: .bold))
                            .foregroundColor(.primary)
                            .lineLimit(1)
                        if let detail = slot.detail {
                            Text(detail)
                                .font(.system(size: 8.5, weight: .medium))
                                .foregroundColor(.secondary)
                                .lineLimit(1)
                        }
                    }
                    .padding(.horizontal, 4)
                } else if let back = centerBackText {
                    VStack(spacing: 2) {
                        Image(systemName: "chevron.backward")
                            .font(.system(size: 13, weight: .semibold))
                        Text(back)
                            .font(.system(size: 9.5, weight: .semibold))
                    }
                    .foregroundColor(.primary)
                } else {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(.secondary)
                }
            }
            .frame(width: hubSize, height: hubSize)
            .background(Color.primary.opacity(0.07))
            .clipShape(Circle())
            .contentShape(Circle())
            .pencilHoverEffectCircle()
            .animation(.spring(response: 0.2, dampingFraction: 0.82), value: isExpanded)
        }
        .buttonStyle(.plain)
        .help(centerBackText.map { "Back to \($0)" } ?? "Dismiss Palette")
        .pointingHand()
    }

    // MARK: - Integrated Curved Satellite Undo / Redo Wings

    private var satelliteWings: some View {
        let isDark = model.appSettings.isDarkMode
        let undoAngle = 135.0 * .pi / 180.0
        let redoAngle = 45.0 * .pi / 180.0

        #if os(iOS)
        let satRadius: CGFloat = Self.submenuOuterRadius + 16
        let undoOffset = CGSize(width: cos(undoAngle) * satRadius, height: sin(undoAngle) * satRadius)
        let redoOffset = CGSize(width: cos(redoAngle) * satRadius, height: sin(redoAngle) * satRadius)

        return ZStack {
            satelliteCircleButton(
                id: "undo",
                icon: "arrow.uturn.backward",
                iconOffset: undoOffset,
                tooltip: "Undo",
                enabled: model.canUndo
            ) {
                model.undo()
                RadialHaptics.tick()
            }

            satelliteCircleButton(
                id: "redo",
                icon: "arrow.uturn.forward",
                iconOffset: redoOffset,
                tooltip: "Redo",
                enabled: model.canRedo
            ) {
                model.redo()
                RadialHaptics.tick()
            }
        }
        .frame(width: Self.shellSize, height: Self.shellSize)
        #else
        let satRadius: CGFloat = Self.submenuOuterRadius + 16
        let undoOffset = CGSize(width: cos(undoAngle) * satRadius, height: sin(undoAngle) * satRadius)
        let redoOffset = CGSize(width: cos(redoAngle) * satRadius, height: sin(redoAngle) * satRadius)

        return ZStack {
            // Undo satellite wing (bottom-left)
            satelliteWingButton(
                id: "undo",
                startDegrees: 118,
                endDegrees: 152,
                radius: satRadius,
                icon: "arrow.uturn.backward",
                iconOffset: undoOffset,
                tooltip: "Undo",
                enabled: model.canUndo,
                isDark: isDark
            ) {
                model.undo()
                RadialHaptics.tick()
            }

            // Redo satellite wing (bottom-right)
            satelliteWingButton(
                id: "redo",
                startDegrees: 28,
                endDegrees: 62,
                radius: satRadius,
                icon: "arrow.uturn.forward",
                iconOffset: redoOffset,
                tooltip: "Redo",
                enabled: model.canRedo,
                isDark: isDark
            ) {
                model.redo()
                RadialHaptics.tick()
            }
        }
        .frame(width: Self.shellSize, height: Self.shellSize)
        .onContinuousHover(coordinateSpace: .local) { phase in
            switch phase {
            case .active(let pt):
                let half = Self.shellSize / 2
                let dx = pt.x - half
                let dy = pt.y - half
                let dist = hypot(dx, dy)
                if dist >= Self.submenuOuterRadius + 2 && dist <= Self.submenuOuterRadius + 34 {
                    let deg = atan2(dy, dx) * 180.0 / .pi
                    let nextSat: String? = (deg >= 112 && deg <= 158)
                        ? "undo"
                        : ((deg >= 22 && deg <= 68) ? "redo" : nil)
                    if nextSat != hoveredSatellite {
                        hoveredSatellite = nextSat
                    }
                } else if hoveredSatellite != nil {
                    hoveredSatellite = nil
                }
            case .ended:
                if hoveredSatellite != nil {
                    hoveredSatellite = nil
                }
            }
        }
        #endif
    }

    #if os(iOS)
    private func satelliteCircleButton(
        id: String,
        icon: String,
        iconOffset: CGSize,
        tooltip: String,
        enabled: Bool,
        action: @escaping () -> Void
    ) -> some View {
        let isHov = hoveredSatellite == id
        return Button(action: {
            guard enabled else { return }
            action()
        }) {
            Image(systemName: icon)
                .font(.system(size: 13.5, weight: .semibold))
                .foregroundColor(enabled ? .primary : .secondary.opacity(0.45))
                .frame(width: 38, height: 38)
                .contentShape(Circle())
                .scaleEffect(isHov && enabled ? 1.08 : 1.0)
                .animation(.easeOut(duration: 0.12), value: isHov)
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .liquidGlassCircle(interactive: enabled)
        .opacity(enabled ? 1.0 : 0.45)
        .pencilHoverEffectCircle()
        .onHover { hovering in
            if hovering {
                hoveredSatellite = id
            } else if hoveredSatellite == id {
                hoveredSatellite = nil
            }
        }
        .help(tooltip)
        .offset(iconOffset)
    }
    #endif

    private func satelliteWingButton(
        id: String,
        startDegrees: Double,
        endDegrees: Double,
        radius: CGFloat,
        icon: String,
        iconOffset: CGSize,
        tooltip: String,
        enabled: Bool,
        isDark: Bool,
        action: @escaping () -> Void
    ) -> some View {
        let wingShape = SatelliteWingShape(radius: radius, startDegrees: startDegrees, endDegrees: endDegrees, lineWidth: 26)
        let hitShape = SatelliteWingShape(radius: radius, startDegrees: startDegrees, endDegrees: endDegrees, lineWidth: 28)
        let isHov = hoveredSatellite == id

        return ZStack {
            wingShape
                .fill(isHov && enabled ? Color.primary.opacity(isDark ? 0.14 : 0.08) : Color.clear)
                .liquidGlassShape(wingShape, interactive: enabled)
                .opacity(enabled ? 1.0 : 0.45)
                .contentShape(hitShape)
                .onTapGesture {
                    guard enabled else { return }
                    action()
                }
                .help(tooltip)

            Image(systemName: icon)
                .font(.system(size: 13, weight: .medium))
                .foregroundColor(enabled ? .primary : .secondary.opacity(0.36))
                .scaleEffect(isHov && enabled ? 1.08 : 1.0)
                .animation(.easeOut(duration: 0.12), value: isHov)
                .offset(iconOffset)
                .allowsHitTesting(false)
        }
    }

    // MARK: - macOS Scroll Scrubbing & Keyboard Shortcuts Monitor

    private func installMacEventMonitor() {
        #if os(macOS)
        removeMacEventMonitor()
        macEventMonitor = NSEvent.addLocalMonitorForEvents(matching: [.scrollWheel, .keyDown]) { event in
            guard model.showPencilSqueezePalette else { return event }
            if let win = event.window, !win.isKeyWindow { return event }

            if event.type == .scrollWheel {
                let delta = abs(event.scrollingDeltaY) >= abs(event.scrollingDeltaX)
                    ? event.scrollingDeltaY
                    : event.scrollingDeltaX
                guard abs(delta) >= 0.5 else { return nil }
                let dir: CGFloat = delta > 0 ? 1 : -1
                scrubActiveTool(direction: dir)
                return nil
            }

            if event.type == .keyDown {
                let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
                if event.keyCode == 53 { // Escape
                    onDismiss()
                    return nil
                }
                if event.keyCode == 51 || event.keyCode == 123 { // Backspace or Left Arrow
                    handleCenterTap()
                    return nil
                }
                if flags.contains(.command), event.charactersIgnoringModifiers?.lowercased() == "z" {
                    if flags.contains(.shift) { model.redo() } else { model.undo() }
                    return nil
                }
                if flags.isEmpty, let ch = event.charactersIgnoringModifiers, let num = Int(ch), num >= 1, num <= 9 {
                    let slots = outerSubmenuSpec.slots
                    let idx = num - 1
                    if slots.indices.contains(idx), slots[idx].isEnabled {
                        slots[idx].onActivate()
                        return nil
                    }
                    let inner = innerToolsSpec.slots
                    if inner.indices.contains(idx), inner[idx].isEnabled {
                        inner[idx].onActivate()
                        return nil
                    }
                }
            }
            return event
        }
        #endif
    }

    private func removeMacEventMonitor() {
        #if os(macOS)
        if let monitor = macEventMonitor {
            NSEvent.removeMonitor(monitor)
            macEventMonitor = nil
        }
        #endif
    }

    private func scrubActiveTool(direction dir: CGFloat) {
        switch model.currentTool {
        case .pen:
            let next = (min(20, max(0.5, model.penSettings.thickness + dir * 0.5)) * 2).rounded() / 2
            model.penSettings.thickness = next
            showScrub(ScrubReadout(label: "Pen", detail: "\(String(format: "%g", next)) pt", dotSize: min(22, 5 + next * 3), color: model.penColor))
        case .sharpie:
            let next = (min(24, max(1, model.sharpieSettings.thickness + dir * 1)) * 2).rounded() / 2
            model.sharpieSettings.thickness = next
            showScrub(ScrubReadout(label: "Sharpie", detail: "\(String(format: "%g", next)) pt", dotSize: min(22, 5 + next * 1.5), color: model.sharpieColor))
        case .highlighter:
            let next = min(48, max(6, (model.highlighterSettings.thickness + dir * 2).rounded()))
            model.highlighterSettings.thickness = next
            showScrub(ScrubReadout(label: "Highlighter", detail: "\(Int(next)) pt", dotSize: min(24, 6 + next * 0.44), color: model.highlighterColor.opacity(model.highlighterSettings.opacity)))
        case .eraser:
            let next = min(80, max(6, (model.eraserSettings.size + dir * 4).rounded()))
            model.eraserSettings.size = next
            showScrub(ScrubReadout(label: "Eraser", detail: "\(Int(next)) px", dotSize: min(24, next * 0.32 + 6), color: nil))
        case .fill:
            let next = (min(1.0, max(0.1, model.fillSettings.opacity + dir * 0.05)) * 20).rounded() / 20
            model.fillSettings.opacity = next
            showScrub(ScrubReadout(label: "Opacity", detail: "\(Int((next * 100).rounded()))%", dotSize: 16, color: model.fillColor.opacity(next)))
        case .shape:
            let next = (min(20, max(0.5, model.shapeSettings.lineWidth + dir * 0.5)) * 2).rounded() / 2
            model.shapeSettings.lineWidth = next
            showScrub(ScrubReadout(label: "Shape", detail: "\(String(format: "%g", next)) pt", dotSize: min(22, 5 + next * 3), color: model.shapeColor))
        case .text:
            let next = min(72, max(10, (model.activeTextFontSize + dir * 2).rounded()))
            model.setTextFontSize(next)
            showScrub(ScrubReadout(label: "Font", detail: "\(Int(next)) pt", dotSize: nil, color: nil))
        default:
            break
        }
    }

    // (Glass concentric rings backdrop extracted to Equatable `ConcentricRingsBackdropView` above)
}
