import SwiftUI
#if os(macOS)
import AppKit
#endif

enum TabbedSwipeSide: Equatable, Sendable {
    case leading
    case trailing
}

/// Pure, unit-tested swipe-action layout & gesture physics helpers shared across macOS and iPadOS.
nonisolated enum TabbedSwipeSpec {
    static let actionButtonWidth: CGFloat = 58

    /// Resolves primary + optional secondary swipe actions for a side, dropping `.none`
    /// and deduplicating identical selections.
    /// - `.trailing` (revealed by swiping left): `[secondary, primary]` so primary sits on the outer right edge.
    /// - `.leading` (revealed by swiping right): `[primary, secondary]` so primary sits on the outer left edge.
    static func resolveActions(
        side: TabbedSwipeSide,
        primary: TabbedSwipeAction,
        secondary: TabbedSwipeAction
    ) -> [TabbedSwipeAction] {
        var ordered: [TabbedSwipeAction] = []
        if primary != .none {
            ordered.append(primary)
        }
        if secondary != .none && secondary != primary {
            ordered.append(secondary)
        }
        return side == .trailing ? ordered.reversed() : ordered
    }

    /// Converts an AppKit `scrollingDeltaX` into physical horizontal finger movement:
    /// negative = fingers moving left (reveal trailing/right-edge actions),
    /// positive = fingers moving right (reveal leading/left-edge actions).
    static func fingerDeltaX(
        scrollingDeltaX: CGFloat,
        isDirectionInvertedFromDevice: Bool
    ) -> CGFloat {
        isDirectionInvertedFromDevice ? scrollingDeltaX : -scrollingDeltaX
    }

    /// Clamps drag offset strictly to the active leading/trailing tray widths so revealed tiles stay flush.
    static func clampedDragOffset(
        proposed: CGFloat,
        leadingWidth: CGFloat,
        trailingWidth: CGFloat
    ) -> CGFloat {
        if proposed > 0 {
            guard leadingWidth > 0 else { return 0 }
            return min(proposed, leadingWidth)
        } else if proposed < 0 {
            guard trailingWidth > 0 else { return 0 }
            return max(proposed, -trailingWidth)
        }
        return 0
    }

    /// Computes final resting offset & revealed side once a swipe gesture ends.
    static func snapOffset(
        currentOffset: CGFloat,
        lastDeltaX: CGFloat,
        leadingWidth: CGFloat,
        trailingWidth: CGFloat
    ) -> (offset: CGFloat, revealed: TabbedSwipeSide?) {
        if currentOffset > 0 && leadingWidth > 0 {
            let pastThreshold = currentOffset >= leadingWidth * 0.4
            let quickOpenFlick = lastDeltaX > 4.0 && currentOffset >= leadingWidth * 0.18
            let quickCloseFlick = lastDeltaX < -4.5
            if (pastThreshold || quickOpenFlick) && !quickCloseFlick {
                return (leadingWidth, .leading)
            }
        } else if currentOffset < 0 && trailingWidth > 0 {
            let absOff = -currentOffset
            let pastThreshold = absOff >= trailingWidth * 0.4
            let quickOpenFlick = lastDeltaX < -4.0 && absOff >= trailingWidth * 0.18
            let quickCloseFlick = lastDeltaX > 4.5
            if (pastThreshold || quickOpenFlick) && !quickCloseFlick {
                return (-trailingWidth, .trailing)
            }
        }
        return (0, nil)
    }
}

#if os(macOS)
/// Single shared local `.scrollWheel` event monitor dispatching two-finger trackpad
/// horizontal swipes to the mounted `TabbedSwipeHitNSView` under the cursor.
@MainActor
private final class TabbedSwipeScrollDispatcher {
    static let shared = TabbedSwipeScrollDispatcher()

    private struct WeakEntry {
        weak var view: TabbedSwipeHitNSView?
    }

    private enum AxisLock {
        case undecided
        case horizontal
        case vertical
    }

    private var entries: [WeakEntry] = []
    private var monitor: Any?
    private weak var activeView: TabbedSwipeHitNSView?
    private var axisLock: AxisLock = .undecided
    private var accumX: CGFloat = 0
    private var accumY: CGFloat = 0

    func register(_ view: TabbedSwipeHitNSView) {
        prune()
        if !entries.contains(where: { $0.view === view }) {
            entries.append(WeakEntry(view: view))
        }
        installMonitorIfNeeded()
    }

    func unregister(_ view: TabbedSwipeHitNSView) {
        entries.removeAll { $0.view == nil || $0.view === view }
        if activeView === view {
            resetGesture()
        }
        if entries.isEmpty, let monitor {
            NSEvent.removeMonitor(monitor)
            self.monitor = nil
        }
    }

    private func prune() {
        entries.removeAll { $0.view == nil }
    }

    private func resetGesture() {
        activeView = nil
        axisLock = .undecided
        accumX = 0
        accumY = 0
    }

    private func installMonitorIfNeeded() {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
            MainActor.assumeIsolated {
                self?.handleScrollWheel(event) ?? event
            }
        }
    }

    private func hitView(for event: NSEvent) -> TabbedSwipeHitNSView? {
        guard let window = event.window else { return nil }
        let ptInWindow = event.locationInWindow
        prune()
        for entry in entries.reversed() {
            guard let view = entry.view,
                  view.window === window,
                  !view.isHiddenOrHasHiddenAncestor,
                  view.hasAnyActions else { continue }
            let localPt = view.convert(ptInWindow, from: nil)
            guard view.bounds.contains(localPt) else { continue }
            // Ensure scrolled-off rows inside an NSScrollView clip view never intercept
            if let scrollView = view.enclosingScrollView {
                let ptInClip = scrollView.contentView.convert(ptInWindow, from: nil)
                guard scrollView.contentView.bounds.contains(ptInClip) else { continue }
            }
            return view
        }
        return nil
    }

    private func handleScrollWheel(_ event: NSEvent) -> NSEvent? {
        // Ignore non-precise mouse wheel notches and post-lift momentum phases
        guard event.hasPreciseScrollingDeltas else { return event }
        if !event.momentumPhase.isEmpty {
            return axisLock == .horizontal ? nil : event
        }
        if event.phase == .mayBegin {
            return event
        }

        if event.phase == .began {
            resetGesture()
            activeView = hitView(for: event)
            return event
        }

        if event.phase == .ended || event.phase == .cancelled {
            let wasHorizontal = axisLock == .horizontal
            let view = activeView
            resetGesture()
            if wasHorizontal {
                view?.onHorizontalEnd?()
                return nil
            }
            return event
        }

        // `.changed` (or legacy zero-phase precise scroll events)
        if axisLock == .vertical {
            return event
        }

        if activeView == nil {
            activeView = hitView(for: event)
        }
        guard let view = activeView else {
            return event
        }

        let fingerDX = TabbedSwipeSpec.fingerDeltaX(
            scrollingDeltaX: event.scrollingDeltaX,
            isDirectionInvertedFromDevice: event.isDirectionInvertedFromDevice
        )
        let dy = event.scrollingDeltaY

        if axisLock == .undecided {
            accumX += fingerDX
            accumY += dy
            let mag = abs(accumX) + abs(accumY)
            guard mag >= 3.0 else { return event }

            if abs(accumX) > abs(accumY) * 1.15 {
                let canMove = view.isCurrentlyOpen
                    || (accumX < 0 && view.trailingWidth > 0)
                    || (accumX > 0 && view.leadingWidth > 0)
                if canMove {
                    axisLock = .horizontal
                    view.onHorizontalBegin?()
                    view.onHorizontalDelta?(accumX)
                    return nil
                } else {
                    axisLock = .vertical
                    return event
                }
            } else {
                axisLock = .vertical
                view.onVerticalScroll?()
                return event
            }
        }

        // Locked `.horizontal`
        view.onHorizontalDelta?(fingerDX)
        return nil
    }
}

private final class TabbedSwipeHitNSView: NSView {
    var leadingWidth: CGFloat = 0
    var trailingWidth: CGFloat = 0
    var isCurrentlyOpen: Bool = false
    var onHorizontalBegin: (() -> Void)?
    var onHorizontalDelta: ((CGFloat) -> Void)?
    var onHorizontalEnd: (() -> Void)?
    var onVerticalScroll: (() -> Void)?

    var hasAnyActions: Bool { leadingWidth > 0 || trailingWidth > 0 }

    // Never swallow clicks, hovers, right-click context menus, or `.draggable()` drags
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window != nil {
            TabbedSwipeScrollDispatcher.shared.register(self)
        } else {
            TabbedSwipeScrollDispatcher.shared.unregister(self)
        }
    }

    deinit {
        // Weak table automatically clears; unregister synchronously if on main actor
    }
}

private struct TabbedSwipeHitBridge: NSViewRepresentable {
    let leadingWidth: CGFloat
    let trailingWidth: CGFloat
    let isCurrentlyOpen: Bool
    let onHorizontalBegin: () -> Void
    let onHorizontalDelta: (CGFloat) -> Void
    let onHorizontalEnd: () -> Void
    let onVerticalScroll: () -> Void

    func makeNSView(context: Context) -> TabbedSwipeHitNSView {
        let view = TabbedSwipeHitNSView(frame: .zero)
        sync(view)
        return view
    }

    func updateNSView(_ nsView: TabbedSwipeHitNSView, context: Context) {
        sync(nsView)
    }

    static func dismantleNSView(_ nsView: TabbedSwipeHitNSView, coordinator: ()) {
        TabbedSwipeScrollDispatcher.shared.unregister(nsView)
    }

    private func sync(_ view: TabbedSwipeHitNSView) {
        view.leadingWidth = leadingWidth
        view.trailingWidth = trailingWidth
        view.isCurrentlyOpen = isCurrentlyOpen
        view.onHorizontalBegin = onHorizontalBegin
        view.onHorizontalDelta = onHorizontalDelta
        view.onHorizontalEnd = onHorizontalEnd
        view.onVerticalScroll = onVerticalScroll
    }
}
#endif

/// Reusable swipe-to-reveal row container for `TabbedLibrarySidebarView`.
/// - macOS: two-finger trackpad / Magic Mouse horizontal swipe via shared AppKit `.scrollWheel` monitor
///   (never interferes with mouse click-drag `.draggable(board.id)` or vertical scrolling).
/// - iPadOS: horizontal touch swipe via `DragGesture`.
struct TabbedSwipeRow<Content: View, LeadingTray: View, TrailingTray: View>: View {
    let rowKey: String
    let leadingWidth: CGFloat
    let trailingWidth: CGFloat
    let cornerRadius: CGFloat
    let maskBackground: Color
    @Binding var openRowKey: String?
    @ViewBuilder let leadingTray: (_ close: @escaping () -> Void) -> LeadingTray
    @ViewBuilder let trailingTray: (_ close: @escaping () -> Void) -> TrailingTray
    @ViewBuilder let content: () -> Content

    @State private var offset: CGFloat = 0
    @State private var revealedSide: TabbedSwipeSide? = nil
    @State private var lastDeltaX: CGFloat = 0
    #if !os(macOS)
    @State private var touchStartOffset: CGFloat? = nil
    @State private var touchAxisHorizontal: Bool? = nil
    #endif

    private var hasAnyActions: Bool { leadingWidth > 0 || trailingWidth > 0 }
    private var isShifted: Bool { abs(offset) > 0.5 }

    private func closeAnimated() {
        withAnimation(.spring(response: 0.24, dampingFraction: 0.86)) {
            offset = 0
        }
        revealedSide = nil
        lastDeltaX = 0
        if openRowKey == rowKey {
            openRowKey = nil
        }
    }

    private func applySnap() {
        let result = TabbedSwipeSpec.snapOffset(
            currentOffset: offset,
            lastDeltaX: lastDeltaX,
            leadingWidth: leadingWidth,
            trailingWidth: trailingWidth
        )
        withAnimation(.spring(response: 0.24, dampingFraction: 0.86)) {
            offset = result.offset
        }
        revealedSide = result.revealed
        lastDeltaX = 0
        if result.revealed != nil {
            openRowKey = rowKey
        } else if openRowKey == rowKey {
            openRowKey = nil
        }
    }

    var body: some View {
        if !hasAnyActions {
            content()
        } else {
            ZStack {
                // Revealed action trays sitting flush behind the sliding foreground row
                HStack(spacing: 0) {
                    if leadingWidth > 0 && offset > 0.5 {
                        leadingTray(closeAnimated)
                            .frame(width: min(offset, leadingWidth), alignment: .leading)
                            .clipped()
                    }
                    Spacer(minLength: 0)
                    if trailingWidth > 0 && offset < -0.5 {
                        trailingTray(closeAnimated)
                            .frame(width: min(-offset, trailingWidth), alignment: .trailing)
                            .clipped()
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                // Sliding foreground row
                ZStack {
                    if isShifted {
                        maskBackground
                    }
                    content()
                    if revealedSide != nil {
                        Color.black.opacity(0.001)
                            .contentShape(Rectangle())
                            .onTapGesture {
                                closeAnimated()
                            }
                    }
                }
                .offset(x: offset)
            }
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius))
            #if os(macOS)
            .background(
                TabbedSwipeHitBridge(
                    leadingWidth: leadingWidth,
                    trailingWidth: trailingWidth,
                    isCurrentlyOpen: revealedSide != nil || isShifted,
                    onHorizontalBegin: {
                        if openRowKey != nil && openRowKey != rowKey {
                            openRowKey = nil
                        }
                        lastDeltaX = 0
                    },
                    onHorizontalDelta: { dx in
                        lastDeltaX = dx
                        offset = TabbedSwipeSpec.clampedDragOffset(
                            proposed: offset + dx,
                            leadingWidth: leadingWidth,
                            trailingWidth: trailingWidth
                        )
                    },
                    onHorizontalEnd: {
                        applySnap()
                    },
                    onVerticalScroll: {
                        if openRowKey != nil {
                            openRowKey = nil
                        }
                    }
                )
            )
            #else
            .simultaneousGesture(
                DragGesture(minimumDistance: 14, coordinateSpace: .local)
                    .onChanged { value in
                        let tx = value.translation.width
                        let ty = value.translation.height
                        if touchAxisHorizontal == nil {
                            if abs(tx) > abs(ty) * 1.35 {
                                let canMove = revealedSide != nil
                                    || (tx < 0 && trailingWidth > 0)
                                    || (tx > 0 && leadingWidth > 0)
                                touchAxisHorizontal = canMove
                                if canMove {
                                    touchStartOffset = offset
                                    if openRowKey != nil && openRowKey != rowKey {
                                        openRowKey = nil
                                    }
                                }
                            } else if abs(ty) > abs(tx) {
                                touchAxisHorizontal = false
                            }
                        }
                        guard touchAxisHorizontal == true else { return }
                        let base = touchStartOffset ?? 0
                        let next = TabbedSwipeSpec.clampedDragOffset(
                            proposed: base + tx,
                            leadingWidth: leadingWidth,
                            trailingWidth: trailingWidth
                        )
                        lastDeltaX = next - offset
                        offset = next
                    }
                    .onEnded { _ in
                        let wasHoriz = touchAxisHorizontal == true
                        touchAxisHorizontal = nil
                        touchStartOffset = nil
                        if wasHoriz {
                            applySnap()
                        }
                    }
            )
            #endif
            .onChange(of: openRowKey) { _, newKey in
                if newKey != rowKey && (revealedSide != nil || isShifted) {
                    closeAnimated()
                }
            }
            .onChange(of: leadingWidth) { _, _ in
                if revealedSide == .leading || offset > 0 {
                    offset = 0
                    revealedSide = nil
                    if openRowKey == rowKey { openRowKey = nil }
                }
            }
            .onChange(of: trailingWidth) { _, _ in
                if revealedSide == .trailing || offset < 0 {
                    offset = 0
                    revealedSide = nil
                    if openRowKey == rowKey { openRowKey = nil }
                }
            }
        }
    }
}

/// Compact vertical icon + label tile rendered inside a `TabbedSwipeRow` tray.
struct TabbedSwipeActionTileLabel: View {
    let title: String
    let systemImage: String
    let tint: Color

    var body: some View {
        VStack(spacing: 2.5) {
            Image(systemName: systemImage)
                .font(.system(size: 12.5, weight: .semibold))
            Text(title)
                .font(.system(size: 9.5, weight: .semibold))
                .lineLimit(1)
        }
        .foregroundColor(.white)
        .frame(width: TabbedSwipeSpec.actionButtonWidth)
        .frame(maxHeight: .infinity)
        .background(tint)
        .contentShape(Rectangle())
    }
}
