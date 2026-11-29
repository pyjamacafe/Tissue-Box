import AVKit
import SwiftUI

enum WalkthroughAnchorID: String, Hashable {
    case welcomeSidebar
    case welcomeContent
    case canvasDrawingTools
    case canvasSelectTool
    case canvasScenesGroup
    case canvasHomeMore
}

struct WalkthroughAnchorKey: PreferenceKey {
    static var defaultValue: [WalkthroughAnchorID: [Anchor<CGRect>]] = [:]
    static func reduce(
        value: inout [WalkthroughAnchorID: [Anchor<CGRect>]],
        nextValue: () -> [WalkthroughAnchorID: [Anchor<CGRect>]]
    ) {
        for (k, v) in nextValue() {
            value[k, default: []].append(contentsOf: v)
        }
    }
}

extension View {
    func walkthroughAnchor(_ id: WalkthroughAnchorID) -> some View {
        anchorPreference(key: WalkthroughAnchorKey.self, value: .bounds) { [id: [$0]] }
    }
}

enum WalkthroughMode {
    case welcome
    case canvas
}

struct WalkthroughStepSpec: Identifiable {
    let id: Int
    let title: String
    let subtitle: String
    let shortcuts: [(label: String, key: String)]
    let anchor: WalkthroughAnchorID?
    let demo: WalkthroughDemoKind
}

enum WalkthroughDemoKind {
    case welcomeLibrary
    case welcomeSidebar
    case canvasNapkin
    case canvasSketchFill
    case canvasSelectImage
    case canvasTextShapes
    case canvasScenesExport
    case canvasHomeMore
}

enum WalkthroughContent {
    static let welcomeSteps: [WalkthroughStepSpec] = [
        WalkthroughStepSpec(
            id: 0,
            title: "Welcome to Tissue Box",
            subtitle: "Each canvas is an infinite digital napkin. We created a \"Getting Started\" sample tissue you can explore or delete anytime — double-click any card to rename it.",
            shortcuts: [("New Tissue", "⌘N"), ("Search", "⌘F")],
            anchor: .welcomeContent,
            demo: .welcomeLibrary
        ),
        WalkthroughStepSpec(
            id: 1,
            title: "Folders & Recently Deleted",
            subtitle: "Organize tissues into folders by dragging cards onto the sidebar. Right-click Recently Deleted anytime to empty trash, or click Next to explore the canvas.",
            shortcuts: [("Settings", "⌘,"), ("Open .wb", "⌘O")],
            anchor: .welcomeSidebar,
            demo: .welcomeSidebar
        ),
    ]

    static let canvasSteps: [WalkthroughStepSpec] = [
        WalkthroughStepSpec(
            id: 0,
            title: "Your Infinite Napkin",
            subtitle: "Pan and zoom freely across an endless canvas. Press B anytime to cycle between Plain, Grid, Dots, and Ruled paper backgrounds.",
            shortcuts: [("Cycle Background", "B"), ("Toggle Toolbar", "Tab")],
            anchor: nil,
            demo: .canvasNapkin
        ),
        WalkthroughStepSpec(
            id: 1,
            title: "Sketch, Glow & Flood Fill",
            subtitle: "Use Pen for smooth vector ink, Sharpie for glowing highlights, and Fill to color inside closed loops without bleeding. Tap the active tool to open colors & widths.",
            shortcuts: [("Pen", "P"), ("Sharpie", "S"), ("Fill", "F")],
            anchor: .canvasDrawingTools,
            demo: .canvasSketchFill
        ),
        WalkthroughStepSpec(
            id: 2,
            title: "Select, Rotate & Style Images",
            subtitle: "Tap or lasso items to move and rotate them. Select any imported image to float Border, Soft Edges, and monospace Caption controls right above it.",
            shortcuts: [("Select", "⇧S"), ("Import Image", "⌘I")],
            anchor: .canvasSelectTool,
            demo: .canvasSelectImage
        ),
        WalkthroughStepSpec(
            id: 3,
            title: "Markdown Text & Crisp Shapes",
            subtitle: "Open More (or press T / R) for monospace Markdown notes with a floating formatting bar (Bold, Italic, Sup/Sub) and clean vector shapes.",
            shortcuts: [("Text", "T"), ("Shapes", "R")],
            anchor: .canvasHomeMore,
            demo: .canvasTextShapes
        ),
        WalkthroughStepSpec(
            id: 4,
            title: "Scenes & Theme-Aware Export",
            subtitle: "Bookmark regions of your tissue like slides. Jump smoothly with ‹ / › and export the active scene or all scenes as vector PDF in Match Theme or Always Light mode.",
            shortcuts: [("Add Scene", "⇧X"), ("Prev / Next", ", / .")],
            anchor: .canvasScenesGroup,
            demo: .canvasScenesExport
        ),
        WalkthroughStepSpec(
            id: 5,
            title: "Home, More & Customize",
            subtitle: "Jump Home anytime from the toolbar, or open the grouped More menu for Export, Background, and Toolbar Customization. Replay this tour anytime from Help (?).",
            shortcuts: [("Home", "H"), ("Settings", "⌘,")],
            anchor: .canvasHomeMore,
            demo: .canvasHomeMore
        ),
    ]
}

struct WalkthroughOverlayView: View {
    let mode: WalkthroughMode
    var model: DrawingModel
    let anchors: [WalkthroughAnchorID: [Anchor<CGRect>]]

    private var steps: [WalkthroughStepSpec] {
        mode == .welcome ? WalkthroughContent.welcomeSteps : WalkthroughContent.canvasSteps
    }

    private var stepIndex: Int {
        let raw = mode == .welcome ? model.welcomeWalkthroughStep : model.canvasWalkthroughStep
        return max(0, min(raw, steps.count - 1))
    }

    private var currentStep: WalkthroughStepSpec {
        steps[stepIndex]
    }

    private var isLastStep: Bool {
        stepIndex >= steps.count - 1
    }

    private func setStep(_ idx: Int) {
        let clamped = max(0, min(idx, steps.count - 1))
        withAnimation(.spring(response: 0.32, dampingFraction: 0.86)) {
            if mode == .welcome {
                model.welcomeWalkthroughStep = clamped
            } else {
                model.canvasWalkthroughStep = clamped
            }
        }
    }

    private func handleSkip() {
        withAnimation(.easeOut(duration: 0.2)) {
            if mode == .welcome {
                model.skipWelcomeWalkthrough()
            } else {
                model.completeCanvasWalkthrough()
            }
        }
    }

    private func handleNext() {
        if isLastStep {
            withAnimation(.easeOut(duration: 0.22)) {
                if mode == .welcome {
                    model.finishWelcomeWalkthroughAndOpenCanvas()
                } else {
                    model.completeCanvasWalkthrough()
                }
            }
        } else {
            setStep(stepIndex + 1)
        }
    }

    var body: some View {
        GeometryReader { geo in
            let size = geo.size
            let spotlightRect: CGRect? = {
                guard let anchorId = currentStep.anchor,
                      let list = anchors[anchorId],
                      !list.isEmpty else { return nil }
                var unionRect: CGRect? = nil
                for anchor in list {
                    let r = geo[anchor]
                    guard r.width > 1, r.height > 1 else { continue }
                    unionRect = unionRect.map { $0.union(r) } ?? r
                }
                guard let raw = unionRect, raw.width > 2, raw.height > 2 else { return nil }
                let pad: CGFloat = mode == .welcome ? 6 : 8
                let inset = raw.insetBy(dx: -pad, dy: -pad)
                return inset.intersection(CGRect(origin: .zero, size: size))
            }()

            let cardW: CGFloat = min(388, max(290, size.width - 32))
            let cardEstH: CGFloat = 332
            let cardCenter = computeCardPosition(
                spotlight: spotlightRect,
                container: size,
                cardSize: CGSize(width: cardW, height: cardEstH)
            )

            ZStack {
                // Dimmed scrim with live spotlight cutout
                SpotlightBackdropShape(spotlightRect: spotlightRect, cornerRadius: mode == .welcome ? 14 : 22)
                    .fill(Color.black.opacity(model.appSettings.isDarkMode ? 0.56 : 0.42), style: FillStyle(eoFill: true))
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture { } // absorb canvas clicks while tour is active

                // Accent highlight ring around the spotlighted UI region
                if let rect = spotlightRect {
                    RoundedRectangle(cornerRadius: mode == .welcome ? 14 : 22, style: .continuous)
                        .stroke(Color.accentColor.opacity(0.92), lineWidth: 2.2)
                        .shadow(color: Color.accentColor.opacity(0.45), radius: 10)
                        .frame(width: rect.width, height: rect.height)
                        .position(x: rect.midX, y: rect.midY)
                        .allowsHitTesting(false)
                }

                // Floating Liquid Glass Walkthrough Card
                walkthroughCard(width: cardW)
                    .position(cardCenter)
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))

                // Hidden keyboard controls (Left / Right / Esc)
                Group {
                    Button("") { handleNext() }
                        .keyboardShortcut(.rightArrow, modifiers: [])
                    Button("") { if stepIndex > 0 { setStep(stepIndex - 1) } }
                        .keyboardShortcut(.leftArrow, modifiers: [])
                    Button("") { handleSkip() }
                        .keyboardShortcut(.escape, modifiers: [])
                }
                .hidden()
                .frame(width: 0, height: 0)
            }
            .animation(.spring(response: 0.34, dampingFraction: 0.86), value: stepIndex)
        }
        .zIndex(80)
        .preferredColorScheme(model.appSettings.isDarkMode ? .dark : .light)
        .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
    }

    private func computeCardPosition(spotlight: CGRect?, container: CGSize, cardSize: CGSize) -> CGPoint {
        let margin: CGFloat = 18
        let halfW = cardSize.width / 2
        let halfH = cardSize.height / 2

        guard let rect = spotlight else {
            return CGPoint(x: container.width / 2, y: container.height / 2)
        }

        // Welcome screen: if spotlighting sidebar (tall left strip), place card to its right
        if mode == .welcome && currentStep.anchor == .welcomeSidebar {
            let x = min(max(rect.maxX + halfW + 20, halfW + margin), container.width - halfW - margin)
            let y = min(max(container.height * 0.48, halfH + margin), container.height - halfH - margin)
            return CGPoint(x: x, y: y)
        }

        // Welcome screen content area: float comfortably in the lower-center
        if mode == .welcome && currentStep.anchor == .welcomeContent {
            let x = container.width * 0.56
            let y = min(max(container.height * 0.52, halfH + margin), container.height - halfH - margin)
            return CGPoint(
                x: min(max(x, halfW + margin), container.width - halfW - margin),
                y: y
            )
        }

        // Canvas toolbar spotlight placement (supports top, bottom, left, right docked edges)
        let gap: CGFloat = 20
        let spaceBelow = container.height - rect.maxY
        let spaceAbove = rect.minY
        let spaceRight = container.width - rect.maxX
        let spaceLeft = rect.minX

        var rawX = rect.midX
        var rawY = container.height / 2

        if spaceBelow >= cardSize.height + gap + margin {
            rawY = rect.maxY + gap + halfH
        } else if spaceAbove >= cardSize.height + gap + margin {
            rawY = rect.minY - gap - halfH
        } else if spaceRight >= cardSize.width + gap + margin {
            rawX = rect.maxX + gap + halfW
            rawY = rect.midY
        } else if spaceLeft >= cardSize.width + gap + margin {
            rawX = rect.minX - gap - halfW
            rawY = rect.midY
        } else {
            rawX = container.width / 2
            rawY = container.height / 2
        }

        let clampedX = min(max(rawX, halfW + margin), max(halfW + margin, container.width - halfW - margin))
        let clampedY = min(max(rawY, halfH + margin), max(halfH + margin, container.height - halfH - margin))
        return CGPoint(x: clampedX, y: clampedY)
    }

    private func walkthroughCard(width: CGFloat) -> some View {
        let isDark = model.appSettings.isDarkMode
        return VStack(alignment: .leading, spacing: 12) {
            // Header row with badge + step counter + close
            HStack(spacing: 8) {
                Label(mode == .welcome ? "Quick Tour · Library" : "Quick Tour · Canvas", systemImage: "sparkles")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(.accentColor)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Color.accentColor.opacity(0.14))
                    .clipShape(Capsule())

                Spacer()

                Text("\(stepIndex + 1) / \(steps.count)")
                    .font(.system(size: 11, weight: .semibold).monospacedDigit())
                    .foregroundColor(.secondary)
            }

            // Animated visual mini-demo
            WalkthroughMiniDemoView(kind: currentStep.demo, isDark: isDark)
                .frame(height: 116)
                .frame(maxWidth: .infinity)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .stroke(Color.primary.opacity(isDark ? 0.14 : 0.10), lineWidth: 1)
                )

            // Title & description
            VStack(alignment: .leading, spacing: 5) {
                Text(currentStep.title)
                    .font(.system(size: 16, weight: .bold, design: .rounded))
                    .foregroundColor(.primary)

                Text(currentStep.subtitle)
                    .font(.system(size: 12.5))
                    .foregroundColor(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .lineSpacing(2)
            }

            // Shortcut pills
            if !currentStep.shortcuts.isEmpty {
                HStack(spacing: 8) {
                    ForEach(currentStep.shortcuts, id: \.label) { sc in
                        HStack(spacing: 5) {
                            Text(sc.label)
                                .font(.system(size: 11, weight: .medium))
                                .foregroundColor(.secondary)
                            Text(sc.key)
                                .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(.primary)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 2)
                                .background(Color.primary.opacity(0.08))
                                .clipShape(RoundedRectangle(cornerRadius: 4))
                        }
                        .padding(.horizontal, 7)
                        .padding(.vertical, 4)
                        .background(Color.primary.opacity(0.04))
                        .clipShape(Capsule())
                    }
                }
            }

            Divider().opacity(0.5)

            // Progress dots + navigation controls
            HStack(spacing: 8) {
                Button("Skip") {
                    handleSkip()
                }
                .font(.system(size: 12.5, weight: .medium))
                .foregroundColor(.secondary)
                .buttonStyle(.plain)
                .pointingHand()

                Spacer()

                HStack(spacing: 5) {
                    ForEach(0..<steps.count, id: \.self) { idx in
                        Capsule()
                            .fill(idx == stepIndex ? Color.accentColor : Color.primary.opacity(0.2))
                            .frame(width: idx == stepIndex ? 14 : 6, height: 6)
                            .onTapGesture { setStep(idx) }
                    }
                }

                Spacer()

                if stepIndex > 0 {
                    Button("Back") {
                        setStep(stepIndex - 1)
                    }
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundColor(.primary)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Color.primary.opacity(0.08))
                    .clipShape(Capsule())
                    .buttonStyle(.plain)
                    .pointingHand()
                }

                Button(action: handleNext) {
                    Text(isLastStep ? (mode == .welcome ? "Open Canvas Tour" : "Start Sketching") : "Next")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundColor(.white)
                        .padding(.horizontal, 13)
                        .padding(.vertical, 6)
                        .background(Color.accentColor)
                        .clipShape(Capsule())
                }
                .buttonStyle(.plain)
                .pointingHand()
            }
        }
        .padding(16)
        .frame(width: width)
        .liquidGlassSurface(cornerRadius: 18)
        .shadow(color: Color.black.opacity(isDark ? 0.45 : 0.20), radius: 24, y: 10)
    }
}

private struct SpotlightBackdropShape: Shape {
    let spotlightRect: CGRect?
    let cornerRadius: CGFloat

    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.addRect(rect)
        if let spot = spotlightRect, spot.width > 0, spot.height > 0 {
            path.addPath(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous).path(in: spot))
        }
        return path
    }
}

/// Lightweight, theme-adaptive vector animations illustrating each walkthrough step.
private struct WalkthroughMiniDemoView: View {
    let kind: WalkthroughDemoKind
    let isDark: Bool

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30.0)) { timeline in
            let t = timeline.date.timeIntervalSinceReferenceDate
            Canvas { ctx, size in
                let bg = isDark ? Color(white: 0.11) : Color(red: 0.985, green: 0.978, blue: 0.962)
                ctx.fill(Path(CGRect(origin: .zero, size: size)), with: .color(bg))

                switch kind {
                case .welcomeLibrary:
                    drawWelcomeLibrary(ctx: &ctx, size: size, t: t)
                case .welcomeSidebar:
                    drawWelcomeSidebar(ctx: &ctx, size: size, t: t)
                case .canvasNapkin:
                    drawCanvasNapkin(ctx: &ctx, size: size, t: t)
                case .canvasSketchFill:
                    drawCanvasSketchFill(ctx: &ctx, size: size, t: t)
                case .canvasSelectImage:
                    drawCanvasSelectImage(ctx: &ctx, size: size, t: t)
                case .canvasTextShapes:
                    drawCanvasTextShapes(ctx: &ctx, size: size, t: t)
                case .canvasScenesExport:
                    drawCanvasScenesExport(ctx: &ctx, size: size, t: t)
                case .canvasHomeMore:
                    drawCanvasHomeMore(ctx: &ctx, size: size, t: t)
                }
            }
        }
    }

    private func drawWelcomeLibrary(ctx: inout GraphicsContext, size: CGSize, t: Double) {
        let phase = sin(t * 1.6) * 4
        let cardColor = isDark ? Color(white: 0.18) : Color.white
        let border = isDark ? Color.white.opacity(0.16) : Color.black.opacity(0.10)
        for i in 0..<3 {
            let x = size.width * 0.16 + CGFloat(i) * (size.width * 0.25)
            let y = 18 + (i == 1 ? -phase * 0.6 : phase * 0.35)
            let r = CGRect(x: x, y: y, width: 78, height: 74)
            let p = Path(roundedRect: r, cornerRadius: 9)
            ctx.fill(p, with: .color(cardColor))
            ctx.stroke(p, with: .color(i == 0 ? Color.accentColor.opacity(0.85) : border), lineWidth: i == 0 ? 1.8 : 1)
            // Mini doodle inside card
            var wave = Path()
            wave.move(to: CGPoint(x: r.minX + 12, y: r.minY + 34))
            wave.addCurve(
                to: CGPoint(x: r.maxX - 12, y: r.minY + 26),
                control1: CGPoint(x: r.minX + 28, y: r.minY + 14),
                control2: CGPoint(x: r.maxX - 28, y: r.minY + 46)
            )
            let ink: Color = i == 0 ? .blue : (i == 1 ? .orange : .teal)
            ctx.stroke(wave, with: .color(ink.opacity(0.8)), style: StrokeStyle(lineWidth: 2, lineCap: .round))
            // Title bar
            ctx.fill(
                Path(roundedRect: CGRect(x: r.minX + 10, y: r.maxY - 16, width: r.width - 28, height: 5), cornerRadius: 2.5),
                with: .color(Color.primary.opacity(isDark ? 0.35 : 0.25))
            )
        }
    }

    private func drawWelcomeSidebar(ctx: inout GraphicsContext, size: CGSize, t: Double) {
        let cycle = fmod(t * 0.45, 1.0)
        // Mini sidebar on left
        let sidebarRect = CGRect(x: 16, y: 12, width: 96, height: size.height - 24)
        let sp = Path(roundedRect: sidebarRect, cornerRadius: 10)
        ctx.fill(sp, with: .color(isDark ? Color(white: 0.16) : Color.white.opacity(0.9)))
        ctx.stroke(sp, with: .color(Color.primary.opacity(0.1)), lineWidth: 1)

        for row in 0..<3 {
            let ry = sidebarRect.minY + 12 + CGFloat(row) * 24
            let rr = CGRect(x: sidebarRect.minX + 8, y: ry, width: sidebarRect.width - 16, height: 18)
            let highlight = row == 1 && cycle > 0.45
            ctx.fill(
                Path(roundedRect: rr, cornerRadius: 5),
                with: .color(highlight ? Color.accentColor.opacity(0.28) : Color.primary.opacity(0.06))
            )
            let dotCol: Color = row == 2 ? .red.opacity(0.75) : (row == 1 ? .accentColor : .secondary)
            ctx.fill(Path(ellipseIn: CGRect(x: rr.minX + 6, y: rr.midY - 3, width: 6, height: 6)), with: .color(dotCol))
        }

        // Animated card sliding toward Folder row
        let dragT = min(1.0, max(0.0, (cycle - 0.15) / 0.55))
        let eased = dragT * dragT * (3 - 2 * dragT)
        let startPt = CGPoint(x: size.width * 0.72, y: size.height * 0.52)
        let endPt = CGPoint(x: sidebarRect.maxX - 18, y: sidebarRect.minY + 45)
        let cx = startPt.x + (endPt.x - startPt.x) * eased
        let cy = startPt.y + (endPt.y - startPt.y) * eased
        let card = CGRect(x: cx - 34, y: cy - 22, width: 68, height: 44)
        let cp = Path(roundedRect: card, cornerRadius: 8)
        ctx.fill(cp, with: .color(isDark ? Color(white: 0.22) : .white))
        ctx.stroke(cp, with: .color(Color.accentColor.opacity(0.8)), lineWidth: 1.5)
    }

    private func drawCanvasNapkin(ctx: inout GraphicsContext, size: CGSize, t: Double) {
        let modeIdx = Int(fmod(t * 0.65, 4.0))
        let lineCol = isDark ? Color.white.opacity(0.18) : Color.black.opacity(0.14)
        let step: CGFloat = 20

        switch modeIdx {
        case 1: // Grid
            var p = Path()
            for x in stride(from: step, to: size.width, by: step) {
                p.move(to: CGPoint(x: x, y: 0)); p.addLine(to: CGPoint(x: x, y: size.height))
            }
            for y in stride(from: step, to: size.height, by: step) {
                p.move(to: CGPoint(x: 0, y: y)); p.addLine(to: CGPoint(x: size.width, y: y))
            }
            ctx.stroke(p, with: .color(lineCol), style: StrokeStyle(lineWidth: 0.8, dash: [3, 3]))
        case 2: // Dots
            for x in stride(from: step, to: size.width, by: step) {
                for y in stride(from: step, to: size.height, by: step) {
                    ctx.fill(Path(ellipseIn: CGRect(x: x - 1.2, y: y - 1.2, width: 2.4, height: 2.4)), with: .color(lineCol))
                }
            }
        case 3: // Ruled
            var p = Path()
            for y in stride(from: step, to: size.height, by: step) {
                p.move(to: CGPoint(x: 0, y: y)); p.addLine(to: CGPoint(x: size.width, y: y))
            }
            ctx.stroke(p, with: .color(lineCol), lineWidth: 0.9)
        default: // Plain
            break
        }

        // B keycap badge
        let badge = CGRect(x: size.width - 42, y: 12, width: 28, height: 24)
        let bp = Path(roundedRect: badge, cornerRadius: 6)
        ctx.fill(bp, with: .color(Color.accentColor.opacity(0.18)))
        ctx.stroke(bp, with: .color(Color.accentColor.opacity(0.7)), lineWidth: 1.2)
        ctx.draw(Text("B").font(.system(size: 12, weight: .bold, design: .monospaced)).foregroundColor(.accentColor), at: CGPoint(x: badge.midX, y: badge.midY))

        let names = ["Plain", "Grid", "Dots", "Ruled"]
        ctx.draw(
            Text(names[modeIdx]).font(.system(size: 11, weight: .semibold)).foregroundColor(.secondary),
            at: CGPoint(x: 34, y: 24)
        )
    }

    private func drawCanvasSketchFill(ctx: inout GraphicsContext, size: CGSize, t: Double) {
        let cycle = fmod(t * 0.42, 1.0)
        // Pen wave drawing in
        let waveProgress = min(1.0, cycle / 0.45)
        var wave = Path()
        let steps = 28
        for i in 0...Int(Double(steps) * waveProgress) {
            let f = CGFloat(i) / CGFloat(steps)
            let pt = CGPoint(x: 28 + f * 120, y: size.height * 0.52 + sin(f * .pi * 2) * 20)
            if i == 0 { wave.move(to: pt) } else { wave.addLine(to: pt) }
        }
        ctx.stroke(wave, with: .color(.blue), style: StrokeStyle(lineWidth: 2.8, lineCap: .round))

        // Sharpie glow bar
        var glow = Path()
        glow.move(to: CGPoint(x: 34, y: 24))
        glow.addLine(to: CGPoint(x: 34 + 98 * waveProgress, y: 24))
        ctx.stroke(glow, with: .color(.orange.opacity(0.32)), style: StrokeStyle(lineWidth: 11, lineCap: .round))
        ctx.stroke(glow, with: .color(.orange), style: StrokeStyle(lineWidth: 4, lineCap: .round))

        // Closed circle + animated Flood Fill
        let cRect = CGRect(x: size.width - 102, y: size.height * 0.5 - 32, width: 64, height: 64)
        let circlePath = Path(ellipseIn: cRect)
        let fillAlpha = cycle > 0.52 ? min(0.55, (cycle - 0.52) * 2.2) : 0.0
        if fillAlpha > 0 {
            ctx.fill(circlePath, with: .color(.teal.opacity(fillAlpha)))
        }
        ctx.stroke(circlePath, with: .color(.teal), lineWidth: 2.4)
    }

    private func drawCanvasSelectImage(ctx: inout GraphicsContext, size: CGSize, t: Double) {
        let pulse = 0.5 + 0.5 * sin(t * 2.4)
        let imgRect = CGRect(x: size.width * 0.5 - 52, y: 42, width: 104, height: 54)
        // Floating options pill right above image
        let pillRect = CGRect(x: size.width * 0.5 - 66, y: 10, width: 132, height: 22)
        let pill = Path(roundedRect: pillRect, cornerRadius: 11)
        ctx.fill(pill, with: .color(isDark ? Color(white: 0.22) : .white))
        ctx.stroke(pill, with: .color(Color.primary.opacity(0.14)), lineWidth: 1)
        for i in 0..<4 {
            let bx = pillRect.minX + 18 + CGFloat(i) * 32
            let active = i == 1 && pulse > 0.5
            ctx.fill(
                Path(ellipseIn: CGRect(x: bx - 5, y: pillRect.midY - 5, width: 10, height: 10)),
                with: .color(active ? Color.accentColor : Color.primary.opacity(0.32))
            )
        }

        // Image card with optional 1pt border & soft edge pulse
        let ip = Path(roundedRect: imgRect, cornerRadius: 6)
        ctx.fill(ip, with: .color(Color.indigo.opacity(isDark ? 0.35 : 0.18)))
        ctx.stroke(ip, with: .color(isDark ? .white : .black), lineWidth: 1.2)
        // Tiny monospace caption below
        ctx.draw(
            Text("diagram.png").font(.system(size: 9, design: .monospaced)).foregroundColor(.secondary),
            at: CGPoint(x: imgRect.midX, y: imgRect.maxY + 10)
        )
    }

    private func drawCanvasTextShapes(ctx: inout GraphicsContext, size: CGSize, t: Double) {
        let box = CGRect(x: 24, y: 42, width: 148, height: 56)
        // Floating formatting bar above textbox
        let bar = CGRect(x: 28, y: 12, width: 140, height: 22)
        let bp = Path(roundedRect: bar, cornerRadius: 8)
        ctx.fill(bp, with: .color(isDark ? Color(white: 0.22) : .white))
        ctx.stroke(bp, with: .color(Color.primary.opacity(0.14)), lineWidth: 1)
        let glyphs = ["B", "I", "U", "x²", "x₂"]
        for (idx, g) in glyphs.enumerated() {
            ctx.draw(
                Text(g).font(.system(size: 10, weight: idx == 0 ? .bold : .medium)).foregroundColor(idx == 0 ? .accentColor : .primary),
                at: CGPoint(x: bar.minX + 16 + CGFloat(idx) * 27, y: bar.midY)
            )
        }
        // Text box
        let tp = Path(roundedRect: box, cornerRadius: 6)
        ctx.stroke(tp, with: .color(.blue.opacity(0.7)), style: StrokeStyle(lineWidth: 1.2, dash: [4, 3]))
        ctx.draw(
            Text("# Title · **Bold**").font(.system(size: 11, design: .monospaced)).foregroundColor(.primary),
            at: CGPoint(x: box.midX, y: box.minY + 18)
        )
        ctx.draw(
            Text("E = mc² · H₂O").font(.system(size: 10.5, design: .monospaced)).foregroundColor(.secondary),
            at: CGPoint(x: box.midX, y: box.minY + 38)
        )

        // Crisp vector shape on right
        let scale = 0.92 + 0.08 * sin(t * 2.2)
        let sw = 68 * scale
        let sh = 46 * scale
        let sr = CGRect(x: size.width - 62 - sw / 2, y: 66 - sh / 2, width: sw, height: sh)
        let sp = Path(roundedRect: sr, cornerRadius: 4)
        ctx.fill(sp, with: .color(.green.opacity(0.22)))
        ctx.stroke(sp, with: .color(.green), lineWidth: 2)
    }

    private func drawCanvasScenesExport(ctx: inout GraphicsContext, size: CGSize, t: Double) {
        let cycle = fmod(t * 0.45, 1.0)
        // Two miniature scenes side-by-side
        let s1 = CGRect(x: 28, y: 24, width: 104, height: 68)
        let s2 = CGRect(x: size.width - 132, y: 24, width: 104, height: 68)
        for (idx, r) in [s1, s2].enumerated() {
            let p = Path(roundedRect: r, cornerRadius: 8)
            ctx.fill(p, with: .color(isDark ? Color(white: 0.16) : .white))
            ctx.stroke(p, with: .color(Color.primary.opacity(0.12)), lineWidth: 1)
            ctx.draw(
                Text("Scene \(idx + 1)").font(.system(size: 10, weight: .semibold)).foregroundColor(.secondary),
                at: CGPoint(x: r.midX, y: r.midY)
            )
        }
        // Gliding camera frame
        let eased = 0.5 - 0.5 * cos(cycle * .pi * 2)
        let camX = s1.minX + (s2.minX - s1.minX) * eased
        let camRect = CGRect(x: camX - 4, y: s1.minY - 4, width: s1.width + 8, height: s1.height + 8)
        ctx.stroke(
            Path(roundedRect: camRect, cornerRadius: 10),
            with: .color(.accentColor),
            lineWidth: 2.2
        )
    }

    private func drawCanvasHomeMore(ctx: inout GraphicsContext, size: CGSize, t: Double) {
        let activeTile = Int(fmod(t * 1.4, 6.0))
        let cols = 3
        let tileW: CGFloat = 86
        let tileH: CGFloat = 28
        let gap: CGFloat = 8
        let totalW = CGFloat(cols) * tileW + CGFloat(cols - 1) * gap
        let startX = (size.width - totalW) / 2
        let startY: CGFloat = 26
        let labels = ["Copy", "Shapes", "PDF", "Theme", "Grid", "Settings"]
        for i in 0..<6 {
            let r = i / cols
            let c = i % cols
            let rect = CGRect(
                x: startX + CGFloat(c) * (tileW + gap),
                y: startY + CGFloat(r) * (tileH + gap),
                width: tileW,
                height: tileH
            )
            let p = Path(roundedRect: rect, cornerRadius: 7)
            let isLit = i == activeTile
            ctx.fill(p, with: .color(isLit ? Color.accentColor : Color.primary.opacity(isDark ? 0.12 : 0.08)))
            ctx.draw(
                Text(labels[i])
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundColor(isLit ? .white : .primary),
                at: CGPoint(x: rect.midX, y: rect.midY)
            )
        }
    }
}

// MARK: - First-Launch Product Intro Video Overlay

struct IntroVideoOverlayView: View {
    var model: DrawingModel
    @State private var player: AVPlayer?
    @State private var isMuted: Bool = false
    @State private var endObserver: NSObjectProtocol?

    private var videoURL: URL? {
        Bundle.main.url(forResource: "tissue-box-product-video", withExtension: "mp4")
    }

    var body: some View {
        let isDark = model.appSettings.isDarkMode
        GeometryReader { geo in
            let maxW = min(880, max(320, geo.size.width - 48))
            let videoH = min(maxW * 9.0 / 16.0, max(190, geo.size.height - 210))
            let cardW = min(maxW, videoH * 16.0 / 9.0 + 32)

            ZStack {
                Color.black.opacity(isDark ? 0.68 : 0.52)
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture { }

                VStack(alignment: .leading, spacing: 14) {
                    // Header
                    HStack(spacing: 10) {
                        Label("Welcome to Tissue Box", systemImage: "play.circle.fill")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundColor(.accentColor)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 4)
                            .background(Color.accentColor.opacity(0.14))
                            .clipShape(Capsule())

                        Spacer()

                        Button {
                            isMuted.toggle()
                            player?.isMuted = isMuted
                        } label: {
                            Image(systemName: isMuted ? "speaker.slash.fill" : "speaker.wave.2.fill")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundColor(.secondary)
                                .frame(width: 30, height: 30)
                                .background(Color.primary.opacity(0.07))
                                .clipShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .pointingHand()
                        .help(isMuted ? "Unmute Music" : "Mute Music")
                    }

                    // 16:9 Product Video Player
                    Group {
                        if let player {
                            VideoPlayer(player: player)
                                .frame(width: cardW - 32, height: (cardW - 32) * 9.0 / 16.0)
                                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                                        .stroke(Color.primary.opacity(0.12), lineWidth: 1)
                                )
                        } else {
                            RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .fill(Color.primary.opacity(0.06))
                                .frame(width: cardW - 32, height: (cardW - 32) * 9.0 / 16.0)
                                .overlay(
                                    VStack(spacing: 8) {
                                        Image(systemName: "film")
                                            .font(.system(size: 28))
                                            .foregroundColor(.secondary)
                                        Text("Product Tour Video")
                                            .font(.headline)
                                    }
                                )
                        }
                    }

                    // Footer Controls
                    HStack(spacing: 12) {
                        Button("Skip All") {
                            cleanupPlayer()
                            withAnimation(.easeOut(duration: 0.2)) {
                                model.skipIntroVideoAndWalkthrough()
                            }
                        }
                        .font(.system(size: 13, weight: .medium))
                        .foregroundColor(.secondary)
                        .buttonStyle(.plain)
                        .pointingHand()

                        Spacer()

                        Text("Visual walkthrough follows automatically")
                            .font(.system(size: 11.5))
                            .foregroundColor(.secondary.opacity(0.8))
                            .lineLimit(1)

                        Spacer()

                        Button {
                            cleanupPlayer()
                            withAnimation(.easeOut(duration: 0.22)) {
                                model.finishIntroVideoToWalkthrough()
                            }
                        } label: {
                            HStack(spacing: 5) {
                                Text("Start Walkthrough")
                                Image(systemName: "arrow.right")
                                    .font(.system(size: 11, weight: .bold))
                            }
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundColor(.white)
                            .padding(.horizontal, 15)
                            .padding(.vertical, 8)
                            .background(Color.accentColor)
                            .clipShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .pointingHand()
                    }
                }
                .padding(16)
                .frame(width: cardW)
                .liquidGlassSurface(cornerRadius: 20)
                .shadow(color: Color.black.opacity(isDark ? 0.5 : 0.25), radius: 30, y: 12)

                Button("") {
                    cleanupPlayer()
                    model.skipIntroVideoAndWalkthrough()
                }
                .keyboardShortcut(.escape, modifiers: [])
                .hidden()
                .frame(width: 0, height: 0)
            }
        }
        .zIndex(90)
        .preferredColorScheme(isDark ? .dark : .light)
        .colorScheme(isDark ? .dark : .light)
        .onAppear { setupPlayer() }
        .onDisappear { cleanupPlayer() }
    }

    private func setupPlayer() {
        guard let url = videoURL else { return }
        let item = AVPlayerItem(url: url)
        let av = AVPlayer(playerItem: item)
        av.isMuted = isMuted
        player = av
        endObserver = NotificationCenter.default.addObserver(
            forName: AVPlayerItem.didPlayToEndTimeNotification,
            object: item,
            queue: .main
        ) { _ in
            Task { @MainActor in
                cleanupPlayer()
                withAnimation(.easeOut(duration: 0.25)) {
                    model.finishIntroVideoToWalkthrough()
                }
            }
        }
        av.play()
    }

    private func cleanupPlayer() {
        player?.pause()
        if let obs = endObserver {
            NotificationCenter.default.removeObserver(obs)
            endObserver = nil
        }
    }
}
