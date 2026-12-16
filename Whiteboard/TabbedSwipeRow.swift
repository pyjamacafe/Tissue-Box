import SwiftUI
#if os(macOS)
import AppKit
#endif

enum TabbedSwipeSide: Equatable, Sendable {
    case leading
    case trailing
}

enum TabbedSwipeAxisDecision: Equatable, Sendable {
    case undecided
    case horizontal(initialExcessX: CGFloat)
    case vertical
}

enum TabbedSwipeSpringStage: Equatable, Sendable {
    case primary
    case secondary
}

struct TabbedSwipeSpringTrigger: Equatable, Sendable {
    let side: TabbedSwipeSide
    let stage: TabbedSwipeSpringStage
}

/// Pure, unit-tested swipe-action layout, intent-lock, and spring physics helpers
/// shared across macOS and iPadOS.
nonisolated enum TabbedSwipeSpec {
    static let actionButtonWidth: CGFloat = 58
    static let horizontalActivationDeadzone: CGFloat = 14
    static let horizontalDominanceRatio: CGFloat = 2.0
    static let verticalRejectionThreshold: CGFloat = 6
    static let primaryTriggerThreshold: CGFloat = 42
    static let secondaryTriggerThreshold: CGFloat = 74
    static let maxVisualPullSingleAction: CGFloat = 84
    static let maxVisualPullDualAction: CGFloat = 128
    static let rubberBandSlope: CGFloat = 0.9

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

    /// Requires clear horizontal dominance and a non-trivial deadzone before unlocking
    /// horizontal spring tracking, so vertical scrolling or light trackpad drift never
    /// nudges rows sideways.
    static func evaluateAxisIntent(
        accumX: CGFloat,
        accumY: CGFloat,
        leadingActionCount: Int,
        trailingActionCount: Int
    ) -> TabbedSwipeAxisDecision {
        let absX = abs(accumX)
        let absY = abs(accumY)

        if absY >= verticalRejectionThreshold && absX < absY * horizontalDominanceRatio {
            return .vertical
        }

        guard absX >= horizontalActivationDeadzone else {
            return .undecided
        }

        guard absX >= absY * horizontalDominanceRatio else {
            return absY >= verticalRejectionThreshold ? .vertical : .undecided
        }

        if accumX > 0 && leadingActionCount > 0 {
            return .horizontal(initialExcessX: accumX - horizontalActivationDeadzone)
        }
        if accumX < 0 && trailingActionCount > 0 {
            return .horizontal(initialExcessX: accumX + horizontalActivationDeadzone)
        }
        return .vertical
    }

    /// Applies progressive rubber-band resistance while pulling past the activation deadzone.
    /// Sides with zero configured actions always resist completely at `0`.
    static func rubberBandOffset(
        rawTranslationX: CGFloat,
        leadingActionCount: Int,
        trailingActionCount: Int
    ) -> CGFloat {
        if rawTranslationX > 0 {
            guard leadingActionCount > 0 else { return 0 }
            let maxPull = leadingActionCount > 1 ? maxVisualPullDualAction : maxVisualPullSingleAction
            let scaled = rawTranslationX * rubberBandSlope
            return (maxPull * scaled) / (maxPull + scaled)
        } else if rawTranslationX < 0 {
            guard trailingActionCount > 0 else { return 0 }
            let maxPull = trailingActionCount > 1 ? maxVisualPullDualAction : maxVisualPullSingleAction
            let scaled = (-rawTranslationX) * rubberBandSlope
            return -((maxPull * scaled) / (maxPull + scaled))
        }
        return 0
    }

    /// Returns which spring action stage (if any) is currently armed at `visualOffset`.
    static func springTrigger(
        visualOffset: CGFloat,
        leadingActionCount: Int,
        trailingActionCount: Int
    ) -> TabbedSwipeSpringTrigger? {
        if visualOffset > 0 && leadingActionCount > 0 {
            if leadingActionCount > 1 && visualOffset >= secondaryTriggerThreshold {
                return TabbedSwipeSpringTrigger(side: .leading, stage: .secondary)
            }
            if visualOffset >= primaryTriggerThreshold {
                return TabbedSwipeSpringTrigger(side: .leading, stage: .primary)
            }
            return nil
        } else if visualOffset < 0 && trailingActionCount > 0 {
            let absOff = -visualOffset
            if trailingActionCount > 1 && absOff >= secondaryTriggerThreshold {
                return TabbedSwipeSpringTrigger(side: .trailing, stage: .secondary)
            }
            if absOff >= primaryTriggerThreshold {
                return TabbedSwipeSpringTrigger(side: .trailing, stage: .primary)
            }
            return nil
        }
        return nil
    }

    /// Resolves the specific `TabbedSwipeAction` corresponding to an armed trigger.
    static func triggeredAction(
        for trigger: TabbedSwipeSpringTrigger,
        leadingActions: [TabbedSwipeAction],
        trailingActions: [TabbedSwipeAction]
    ) -> TabbedSwipeAction? {
        switch trigger.side {
        case .leading:
            guard !leadingActions.isEmpty else { return nil }
            switch trigger.stage {
            case .primary:
                return leadingActions.first
            case .secondary:
                return leadingActions.count > 1 ? leadingActions[1] : leadingActions.first
            }
        case .trailing:
            guard !trailingActions.isEmpty else { return nil }
            switch trigger.stage {
            case .primary:
                return trailingActions.last
            case .secondary:
                return trailingActions.count > 1 ? trailingActions[0] : trailingActions.last
            }
        }
    }

    /// Spring swipe rows always snap cleanly back to `0` on gesture end or cancellation.
    static func restingOffsetAfterRelease() -> CGFloat {
        0
    }
}

/// Pure, unit-tested single-row swipe gesture state machine guaranteeing single-row
/// isolation, vertical scroll rejection, spring snap-back to `0`, and clean resets on
/// cancellation or tab-selection changes.
nonisolated struct TabbedSwipeSessionState: Equatable, Sendable {
    enum AxisLock: Equatable, Sendable {
        case undecided
        case horizontal
        case vertical
    }

    enum DeltaOutcome: Equatable, Sendable {
        case ignored
        case lockedVertical
        case moved(
            rowKey: String,
            rawDragX: CGFloat,
            visualOffset: CGFloat,
            armed: TabbedSwipeSpringTrigger?
        )
    }

    struct EndOutcome: Equatable, Sendable {
        let affectedRowKey: String?
        let triggered: TabbedSwipeSpringTrigger?
        let restingOffset: CGFloat
    }

    private(set) var activeRowKey: String? = nil
    private(set) var axisLock: AxisLock = .undecided
    private(set) var accumX: CGFloat = 0
    private(set) var accumY: CGFloat = 0
    private(set) var rawDragX: CGFloat = 0
    private(set) var visualOffset: CGFloat = 0
    private(set) var armedTrigger: TabbedSwipeSpringTrigger? = nil

    @discardableResult
    mutating func begin(rowKey: String?) -> String? {
        let interruptedRow = axisLock == .horizontal ? activeRowKey : nil
        reset()
        activeRowKey = rowKey
        return interruptedRow
    }

    mutating func processDelta(
        dx: CGFloat,
        dy: CGFloat,
        leadingActionCount: Int,
        trailingActionCount: Int
    ) -> DeltaOutcome {
        guard let rowKey = activeRowKey else { return .ignored }
        if axisLock == .vertical { return .ignored }

        if axisLock == .undecided {
            accumX += dx
            accumY += dy
            switch TabbedSwipeSpec.evaluateAxisIntent(
                accumX: accumX,
                accumY: accumY,
                leadingActionCount: leadingActionCount,
                trailingActionCount: trailingActionCount
            ) {
            case .undecided:
                return .ignored
            case .vertical:
                axisLock = .vertical
                return .lockedVertical
            case .horizontal(let initialExcessX):
                axisLock = .horizontal
                rawDragX = initialExcessX
            }
        } else {
            rawDragX += dx
        }

        visualOffset = TabbedSwipeSpec.rubberBandOffset(
            rawTranslationX: rawDragX,
            leadingActionCount: leadingActionCount,
            trailingActionCount: trailingActionCount
        )
        armedTrigger = TabbedSwipeSpec.springTrigger(
            visualOffset: visualOffset,
            leadingActionCount: leadingActionCount,
            trailingActionCount: trailingActionCount
        )
        return .moved(
            rowKey: rowKey,
            rawDragX: rawDragX,
            visualOffset: visualOffset,
            armed: armedTrigger
        )
    }

    mutating func endGesture(
        leadingActionCount: Int,
        trailingActionCount: Int
    ) -> EndOutcome {
        let rowKey = activeRowKey
        let wasHorizontal = axisLock == .horizontal
        let trigger: TabbedSwipeSpringTrigger? = wasHorizontal
            ? TabbedSwipeSpec.springTrigger(
                visualOffset: visualOffset,
                leadingActionCount: leadingActionCount,
                trailingActionCount: trailingActionCount
            )
            : nil
        reset()
        return EndOutcome(
            affectedRowKey: wasHorizontal ? rowKey : nil,
            triggered: trigger,
            restingOffset: TabbedSwipeSpec.restingOffsetAfterRelease()
        )
    }

    mutating func cancelGesture() -> EndOutcome {
        let rowKey = axisLock == .horizontal ? activeRowKey : nil
        reset()
        return EndOutcome(
            affectedRowKey: rowKey,
            triggered: nil,
            restingOffset: TabbedSwipeSpec.restingOffsetAfterRelease()
        )
    }

    mutating func resetForSelectionChange() -> EndOutcome {
        cancelGesture()
    }

    private mutating func reset() {
        activeRowKey = nil
        axisLock = .undecided
        accumX = 0
        accumY = 0
        rawDragX = 0
        visualOffset = 0
        armedTrigger = nil
    }
}

#if os(macOS)
/// Single shared local `.scrollWheel` event monitor dispatching two-finger trackpad
/// horizontal spring swipes strictly to the single `TabbedSwipeHitNSView` under the cursor
/// at `.began`, ensuring gestures never leak across rows or stick after release/cancel.
@MainActor
private final class TabbedSwipeScrollDispatcher {
    static let shared = TabbedSwipeScrollDispatcher()

    private struct WeakEntry {
        weak var view: TabbedSwipeHitNSView?
    }

    private var entries: [WeakEntry] = []
    private var monitor: Any?
    private var resignObserver: NSObjectProtocol?
    private weak var activeView: TabbedSwipeHitNSView?
    private var session = TabbedSwipeSessionState()
    private var lastHorizontalEndUptime: TimeInterval = 0

    private init() {
        resignObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.willResignActiveNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.cancelActiveGesture()
            }
        }
    }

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
            if session.axisLock == .horizontal {
                view.onHorizontalCancel?()
            }
            activeView = nil
            _ = session.cancelGesture()
        }
        if entries.isEmpty, let monitor {
            NSEvent.removeMonitor(monitor)
            self.monitor = nil
        }
    }

    func cancelActiveGesture(forRowKey rowKey: String? = nil) {
        if let rowKey, activeView?.rowKey != rowKey {
            return
        }
        if let view = activeView, session.axisLock == .horizontal {
            view.onHorizontalCancel?()
        }
        activeView = nil
        _ = session.cancelGesture()
    }

    private func prune() {
        entries.removeAll { $0.view == nil }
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
            guard view.bounds.contains(localPt),
                  !view.visibleRect.isEmpty,
                  view.visibleRect.contains(localPt) else { continue }
            if let scrollView = view.enclosingScrollView {
                let ptInClip = scrollView.contentView.convert(ptInWindow, from: nil)
                guard scrollView.contentView.bounds.contains(ptInClip) else { continue }
            }
            return view
        }
        return nil
    }

    private func handleScrollWheel(_ event: NSEvent) -> NSEvent? {
        // Ignore non-precise mouse wheel notches and phase-less scroll events that never send `.ended`.
        guard event.hasPreciseScrollingDeltas else { return event }

        if !event.momentumPhase.isEmpty {
            if session.axisLock == .horizontal {
                if let view = activeView {
                    view.onHorizontalCancel?()
                }
                activeView = nil
                _ = session.cancelGesture()
                lastHorizontalEndUptime = ProcessInfo.processInfo.systemUptime
                return nil
            }
            // Swallow brief post-swipe horizontal momentum so the row's scroll view doesn't bounce.
            if ProcessInfo.processInfo.systemUptime - lastHorizontalEndUptime < 0.25,
               abs(event.scrollingDeltaX) > abs(event.scrollingDeltaY) {
                return nil
            }
            return event
        }

        if event.phase == .mayBegin {
            return event
        }

        if event.phase == .began {
            if let prev = activeView, session.axisLock == .horizontal {
                prev.onHorizontalCancel?()
            }
            let target = hitView(for: event)
            activeView = target
            _ = session.begin(rowKey: target?.rowKey)
            return event
        }

        if event.phase == .ended {
            let outcome = session.endGesture(
                leadingActionCount: activeView?.leadingActionCount ?? 0,
                trailingActionCount: activeView?.trailingActionCount ?? 0
            )
            let view = activeView
            activeView = nil
            if outcome.affectedRowKey != nil {
                lastHorizontalEndUptime = ProcessInfo.processInfo.systemUptime
                view?.onHorizontalEnd?(outcome.triggered)
                return nil
            }
            return event
        }

        if event.phase == .cancelled {
            let outcome = session.cancelGesture()
            let view = activeView
            activeView = nil
            if outcome.affectedRowKey != nil {
                lastHorizontalEndUptime = ProcessInfo.processInfo.systemUptime
                view?.onHorizontalCancel?()
                return nil
            }
            return event
        }

        guard event.phase == .changed else {
            return event
        }

        guard let view = activeView else {
            return event
        }
        if view.window !== event.window || view.isHiddenOrHasHiddenAncestor {
            if session.axisLock == .horizontal {
                view.onHorizontalCancel?()
            }
            activeView = nil
            _ = session.cancelGesture()
            return event
        }

        let fingerDX = TabbedSwipeSpec.fingerDeltaX(
            scrollingDeltaX: event.scrollingDeltaX,
            isDirectionInvertedFromDevice: event.isDirectionInvertedFromDevice
        )
        let dy = event.scrollingDeltaY

        let deltaOutcome = session.processDelta(
            dx: fingerDX,
            dy: dy,
            leadingActionCount: view.leadingActionCount,
            trailingActionCount: view.trailingActionCount
        )
        switch deltaOutcome {
        case .ignored:
            return event
        case .lockedVertical:
            view.onVerticalScroll?()
            return event
        case .moved(let rowKey, _, let visualOffset, let armed):
            guard rowKey == view.rowKey else { return event }
            view.onHorizontalUpdate?(visualOffset, armed)
            return nil
        }
    }
}

private final class TabbedSwipeHitNSView: NSView {
    var rowKey: String = ""
    var leadingActionCount: Int = 0
    var trailingActionCount: Int = 0
    var onHorizontalUpdate: ((CGFloat, TabbedSwipeSpringTrigger?) -> Void)?
    var onHorizontalEnd: ((TabbedSwipeSpringTrigger?) -> Void)?
    var onHorizontalCancel: (() -> Void)?
    var onVerticalScroll: (() -> Void)?

    var hasAnyActions: Bool { leadingActionCount > 0 || trailingActionCount > 0 }

    // Never swallow clicks, hovers, right-click context menus, or `.draggable()` drags.
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window != nil {
            TabbedSwipeScrollDispatcher.shared.register(self)
        } else {
            TabbedSwipeScrollDispatcher.shared.unregister(self)
        }
    }
}

private struct TabbedSwipeHitBridge: NSViewRepresentable {
    let rowKey: String
    let leadingActionCount: Int
    let trailingActionCount: Int
    let onHorizontalUpdate: (CGFloat, TabbedSwipeSpringTrigger?) -> Void
    let onHorizontalEnd: (TabbedSwipeSpringTrigger?) -> Void
    let onHorizontalCancel: () -> Void
    let onVerticalScroll: () -> Void

    func makeNSView(context: Context) -> TabbedSwipeHitNSView {
        let view = TabbedSwipeHitNSView(frame: .zero)
        sync(view)
        return view
    }

    func updateNSView(_ nsView: TabbedSwipeHitNSView, context: Context) {
        if nsView.rowKey != rowKey && !nsView.rowKey.isEmpty {
            TabbedSwipeScrollDispatcher.shared.cancelActiveGesture(forRowKey: nsView.rowKey)
        }
        sync(nsView)
    }

    static func dismantleNSView(_ nsView: TabbedSwipeHitNSView, coordinator: ()) {
        TabbedSwipeScrollDispatcher.shared.unregister(nsView)
    }

    private func sync(_ view: TabbedSwipeHitNSView) {
        view.rowKey = rowKey
        view.leadingActionCount = leadingActionCount
        view.trailingActionCount = trailingActionCount
        view.onHorizontalUpdate = onHorizontalUpdate
        view.onHorizontalEnd = onHorizontalEnd
        view.onHorizontalCancel = onHorizontalCancel
        view.onVerticalScroll = onVerticalScroll
    }
}
#endif

/// Reusable spring-action swipe container for `TabbedLibrarySidebarView`.
/// - macOS: two-finger trackpad / Magic Mouse horizontal spring swipe via shared AppKit
///   `.scrollWheel` monitor (never interferes with click-drag `.draggable(board.id)` or vertical scrolling).
/// - iPadOS: horizontal touch spring swipe via `DragGesture` + `@GestureState` cancellation safety.
/// - Rows always spring cleanly back to resting `0` on release, cancellation, or tab-selection change.
struct TabbedSwipeRow<Content: View, LeadingTray: View, TrailingTray: View>: View {
    let rowKey: String
    let leadingActionCount: Int
    let trailingActionCount: Int
    let cornerRadius: CGFloat
    let maskBackground: Color
    @Binding var activeRowKey: String?
    let resetToken: Int
    let onTriggerLeading: (_ stage: TabbedSwipeSpringStage) -> Void
    let onTriggerTrailing: (_ stage: TabbedSwipeSpringStage) -> Void
    @ViewBuilder let leadingTray: (_ armedStage: TabbedSwipeSpringStage?) -> LeadingTray
    @ViewBuilder let trailingTray: (_ armedStage: TabbedSwipeSpringStage?) -> TrailingTray
    @ViewBuilder let content: () -> Content

    @State private var offset: CGFloat = 0
    @State private var armedTrigger: TabbedSwipeSpringTrigger? = nil
    #if !os(macOS)
    @GestureState private var isTouchDragging: Bool = false
    @State private var touchAxisDecision: TabbedSwipeAxisDecision? = nil
    #endif

    private var hasAnyActions: Bool { leadingActionCount > 0 || trailingActionCount > 0 }
    private var isShifted: Bool { abs(offset) > 0.5 }

    private var springAnimation: Animation {
        .spring(response: 0.30, dampingFraction: 0.78)
    }

    private func resetImmediately() {
        var tx = Transaction()
        tx.disablesAnimations = true
        withTransaction(tx) {
            offset = TabbedSwipeSpec.restingOffsetAfterRelease()
            armedTrigger = nil
        }
        #if !os(macOS)
        touchAxisDecision = nil
        #endif
        if activeRowKey == rowKey {
            activeRowKey = nil
        }
    }

    private func springBackToRest() {
        armedTrigger = nil
        if activeRowKey == rowKey {
            activeRowKey = nil
        }
        withAnimation(springAnimation) {
            offset = TabbedSwipeSpec.restingOffsetAfterRelease()
        }
    }

    private func completeSpringSwipe(trigger: TabbedSwipeSpringTrigger?) {
        springBackToRest()
        guard let trigger else { return }
        switch trigger.side {
        case .leading:
            onTriggerLeading(trigger.stage)
        case .trailing:
            onTriggerTrailing(trigger.stage)
        }
    }

    private func applyLivePull(visualOffset: CGFloat, armed: TabbedSwipeSpringTrigger?) {
        if activeRowKey != rowKey {
            activeRowKey = rowKey
        }
        offset = visualOffset
        if armedTrigger != armed {
            #if os(macOS)
            if armed != nil {
                NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
            }
            #endif
            withAnimation(.spring(response: 0.18, dampingFraction: 0.76)) {
                armedTrigger = armed
            }
        }
    }

    var body: some View {
        if !hasAnyActions {
            content()
        } else {
            ZStack {
                // Revealed spring-action tray sitting flush behind the sliding foreground row
                HStack(spacing: 0) {
                    if leadingActionCount > 0 && offset > 0.5 {
                        leadingTray(armedTrigger?.side == .leading ? armedTrigger?.stage : nil)
                            .frame(width: offset, alignment: .leading)
                            .clipped()
                    }
                    Spacer(minLength: 0)
                    if trailingActionCount > 0 && offset < -0.5 {
                        trailingTray(armedTrigger?.side == .trailing ? armedTrigger?.stage : nil)
                            .frame(width: -offset, alignment: .trailing)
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
                }
                .offset(x: offset)
            }
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius))
            #if os(macOS)
            .background(
                TabbedSwipeHitBridge(
                    rowKey: rowKey,
                    leadingActionCount: leadingActionCount,
                    trailingActionCount: trailingActionCount,
                    onHorizontalUpdate: { visualOffset, armed in
                        applyLivePull(visualOffset: visualOffset, armed: armed)
                    },
                    onHorizontalEnd: { trigger in
                        completeSpringSwipe(trigger: trigger)
                    },
                    onHorizontalCancel: {
                        springBackToRest()
                    },
                    onVerticalScroll: {
                        if activeRowKey != nil || isShifted {
                            springBackToRest()
                        }
                    }
                )
            )
            #else
            .simultaneousGesture(
                DragGesture(minimumDistance: 14, coordinateSpace: .local)
                    .updating($isTouchDragging) { _, state, _ in
                        state = true
                    }
                    .onChanged { value in
                        let tx = value.translation.width
                        let ty = value.translation.height

                        if touchAxisDecision == nil || touchAxisDecision == .undecided {
                            let decision = TabbedSwipeSpec.evaluateAxisIntent(
                                accumX: tx,
                                accumY: ty,
                                leadingActionCount: leadingActionCount,
                                trailingActionCount: trailingActionCount
                            )
                            switch decision {
                            case .undecided:
                                return
                            case .vertical:
                                touchAxisDecision = .vertical
                                return
                            case .horizontal:
                                touchAxisDecision = decision
                            }
                        }

                        guard case .horizontal = touchAxisDecision else { return }
                        let deadzone = TabbedSwipeSpec.horizontalActivationDeadzone
                        let rawExcessX = tx > 0 ? max(0, tx - deadzone) : min(0, tx + deadzone)
                        let visualOffset = TabbedSwipeSpec.rubberBandOffset(
                            rawTranslationX: rawExcessX,
                            leadingActionCount: leadingActionCount,
                            trailingActionCount: trailingActionCount
                        )
                        let armed = TabbedSwipeSpec.springTrigger(
                            visualOffset: visualOffset,
                            leadingActionCount: leadingActionCount,
                            trailingActionCount: trailingActionCount
                        )
                        applyLivePull(visualOffset: visualOffset, armed: armed)
                    }
                    .onEnded { _ in
                        let wasHoriz: Bool
                        if case .horizontal = touchAxisDecision {
                            wasHoriz = true
                        } else {
                            wasHoriz = false
                        }
                        touchAxisDecision = nil
                        guard wasHoriz else { return }
                        let trigger = TabbedSwipeSpec.springTrigger(
                            visualOffset: offset,
                            leadingActionCount: leadingActionCount,
                            trailingActionCount: trailingActionCount
                        )
                        completeSpringSwipe(trigger: trigger)
                    }
            )
            .onChange(of: isTouchDragging) { wasDragging, nowDragging in
                guard wasDragging, !nowDragging else { return }
                // If DragGesture was cancelled by the enclosing ScrollView or a tap, `.onEnded` does
                // not fire; clear any partial pull on the next main-actor turn.
                Task { @MainActor in
                    if !isTouchDragging && (touchAxisDecision != nil || isShifted || armedTrigger != nil) {
                        touchAxisDecision = nil
                        springBackToRest()
                    }
                }
            }
            #endif
            .onChange(of: activeRowKey) { _, newKey in
                if newKey != rowKey && (isShifted || armedTrigger != nil) {
                    resetImmediately()
                }
            }
            .onChange(of: resetToken) { _, _ in
                #if os(macOS)
                TabbedSwipeScrollDispatcher.shared.cancelActiveGesture(forRowKey: rowKey)
                #endif
                resetImmediately()
            }
            .onChange(of: rowKey) { _, _ in
                resetImmediately()
            }
            .onChange(of: leadingActionCount) { _, _ in
                if offset > 0 || armedTrigger?.side == .leading {
                    resetImmediately()
                }
            }
            .onChange(of: trailingActionCount) { _, _ in
                if offset < 0 || armedTrigger?.side == .trailing {
                    resetImmediately()
                }
            }
            .onDisappear {
                #if os(macOS)
                TabbedSwipeScrollDispatcher.shared.cancelActiveGesture(forRowKey: rowKey)
                #endif
                resetImmediately()
            }
        }
    }
}

/// Compact vertical icon + label tile rendered inside a `TabbedSwipeRow` spring tray.
struct TabbedSwipeActionTileLabel: View {
    let title: String
    let systemImage: String
    let tint: Color
    var isArmed: Bool = false
    var isDimmed: Bool = false
    var expandsToFill: Bool = false

    var body: some View {
        VStack(spacing: 2.5) {
            Image(systemName: systemImage)
                .font(.system(size: isArmed ? 13.5 : 12.5, weight: .semibold))
                .scaleEffect(isArmed ? 1.08 : 0.96)
            Text(title)
                .font(.system(size: 9.5, weight: .semibold))
                .lineLimit(1)
        }
        .foregroundColor(.white.opacity(isDimmed ? 0.65 : 1.0))
        .frame(
            minWidth: TabbedSwipeSpec.actionButtonWidth,
            maxWidth: expandsToFill ? .infinity : TabbedSwipeSpec.actionButtonWidth,
            maxHeight: .infinity
        )
        .background(tint.opacity(isDimmed ? 0.62 : (isArmed ? 1.0 : 0.88)))
        .contentShape(Rectangle())
    }
}
