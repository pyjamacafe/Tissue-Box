import SwiftUI
#if os(macOS)
import AppKit
#endif

nonisolated enum TabbedSwipeSide: Equatable, Sendable {
    case leading
    case trailing
}

nonisolated enum TabbedSwipeAxisDecision: Equatable, Sendable {
    case undecided
    case horizontal(initialExcessX: CGFloat)
    case vertical
}

nonisolated enum TabbedSwipeReleaseOutcome: Equatable, Sendable {
    case closed
    case open(side: TabbedSwipeSide, targetOffset: CGFloat)
    case commitPrimary(side: TabbedSwipeSide)
}

/// Pure, unit-tested Apple Mail-style 3-stage swipe physics shared across macOS and iPadOS:
/// 1. Short nudge (< reveal threshold without brisk flick) smoothly springs closed to `0`.
/// 2. Deliberate partial swipe smoothly snaps OPEN to `±trayWidth`, revealing clickable action buttons.
/// 3. Deep full-swipe pull arms primary action expansion with hysteresis and commits on release.
nonisolated enum TabbedSwipeSpec {
    static let actionButtonWidth: CGFloat = 64
    static let horizontalActivationDeadzone: CGFloat = 8
    static let horizontalDominanceRatio: CGFloat = 1.75
    static let verticalRejectionThreshold: CGFloat = 6
    static let revealFractionThreshold: CGFloat = 0.42
    static let flickVelocityThreshold: CGFloat = 220
    static let flickMinOffsetThreshold: CGFloat = 16
    static let velocityProjectionSeconds: CGFloat = 0.08
    static let rubberBandCoefficient: CGFloat = 0.55
    static let fullSwipeExtraPull: CGFloat = 56
    static let fullSwipeRowFraction: CGFloat = 0.52
    static let fullSwipeHysteresis: CGFloat = 14
    static let defaultRowWidth: CGFloat = 240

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

    static func trayWidth(actionCount: Int) -> CGFloat {
        guard actionCount > 0 else { return 0 }
        return CGFloat(actionCount) * actionButtonWidth
    }

    static func fullSwipeThreshold(trayWidth: CGFloat, rowWidth: CGFloat) -> CGFloat {
        let effectiveRowWidth = max(rowWidth, defaultRowWidth)
        return max(trayWidth + fullSwipeExtraPull, effectiveRowWidth * fullSwipeRowFraction)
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

    /// Requires clear horizontal dominance and a light `8pt` deadzone before unlocking
    /// horizontal tracking, so vertical scrolling never nudges rows while deliberate
    /// horizontal swipes engage smoothly without a harsh breakaway jump.
    static func evaluateAxisIntent(
        accumX: CGFloat,
        accumY: CGFloat,
        leadingActionCount: Int,
        trailingActionCount: Int,
        baseOffset: CGFloat = 0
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

        if accumX > 0 && (leadingActionCount > 0 || baseOffset < -0.5) {
            return .horizontal(initialExcessX: accumX - horizontalActivationDeadzone)
        }
        if accumX < 0 && (trailingActionCount > 0 || baseOffset > 0.5) {
            return .horizontal(initialExcessX: accumX + horizontalActivationDeadzone)
        }
        return .vertical
    }

    /// Computes Apple Mail-style 1:1 finger tracking up to `trayWidth` followed by progressive
    /// rubber-band resistance beyond `trayWidth`. Swiping an open row back toward `0` clamps
    /// cleanly at `0` so it never overshoots into the opposite side's tray.
    static func appleMailOffset(
        baseOffset: CGFloat,
        rawDragX: CGFloat,
        initialSide: TabbedSwipeSide?,
        leadingActionCount: Int,
        trailingActionCount: Int,
        rowWidth: CGFloat = defaultRowWidth
    ) -> CGFloat {
        let effectiveSide: TabbedSwipeSide?
        if baseOffset > 0.5 {
            effectiveSide = .leading
        } else if baseOffset < -0.5 {
            effectiveSide = .trailing
        } else {
            effectiveSide = initialSide
        }

        guard let side = effectiveSide else { return 0 }
        let actionCount = side == .leading ? leadingActionCount : trailingActionCount
        guard actionCount > 0 else { return 0 }

        let s: CGFloat = side == .leading ? 1 : -1
        let trayW = trayWidth(actionCount: actionCount)
        let clamped = max(0, (baseOffset + rawDragX) * s)
        guard clamped > 0 else { return 0 }

        if clamped <= trayW {
            return s * clamped
        }

        let excess = clamped - trayW
        let overLimit = max(rowWidth * 0.65, 140)
        let rubber = trayW + (excess * rubberBandCoefficient * overLimit) / (excess * rubberBandCoefficient + overLimit)
        return s * rubber
    }

    /// Resolves whether deep full-swipe pull is armed on a side, applying hysteresis on
    /// pullback so the expanded primary tile does not chatter near the threshold.
    static func resolveFullSwipeArmed(
        visualOffset: CGFloat,
        currentlyArmed: TabbedSwipeSide?,
        leadingActionCount: Int,
        trailingActionCount: Int,
        rowWidth: CGFloat = defaultRowWidth
    ) -> TabbedSwipeSide? {
        if visualOffset > 0.5 && leadingActionCount > 0 {
            let trayW = trayWidth(actionCount: leadingActionCount)
            let threshold = fullSwipeThreshold(trayWidth: trayW, rowWidth: rowWidth)
            let disarmThreshold = max(trayW + 8, threshold - fullSwipeHysteresis)
            if currentlyArmed == .leading {
                return visualOffset >= disarmThreshold ? .leading : nil
            }
            return visualOffset >= threshold ? .leading : nil
        } else if visualOffset < -0.5 && trailingActionCount > 0 {
            let absOff = -visualOffset
            let trayW = trayWidth(actionCount: trailingActionCount)
            let threshold = fullSwipeThreshold(trayWidth: trayW, rowWidth: rowWidth)
            let disarmThreshold = max(trayW + 8, threshold - fullSwipeHysteresis)
            if currentlyArmed == .trailing {
                return absOff >= disarmThreshold ? .trailing : nil
            }
            return absOff >= threshold ? .trailing : nil
        }
        return nil
    }

    /// Computes final outcome on release using visual displacement, release velocity, and
    /// whether full-swipe commit was armed. Velocity alone never triggers `.commitPrimary`.
    static func resolveRelease(
        visualOffset: CGFloat,
        velocityX: CGFloat,
        fullSwipeArmedSide: TabbedSwipeSide?,
        leadingActionCount: Int,
        trailingActionCount: Int
    ) -> TabbedSwipeReleaseOutcome {
        if let armedSide = fullSwipeArmedSide {
            if armedSide == .leading && leadingActionCount > 0 && visualOffset > 0 {
                return .commitPrimary(side: .leading)
            }
            if armedSide == .trailing && trailingActionCount > 0 && visualOffset < 0 {
                return .commitPrimary(side: .trailing)
            }
        }

        if visualOffset > 0.5 && leadingActionCount > 0 {
            let trayW = trayWidth(actionCount: leadingActionCount)
            let projected = visualOffset + velocityX * velocityProjectionSeconds
            let isBriskOpenFlick = visualOffset >= flickMinOffsetThreshold && velocityX >= flickVelocityThreshold
            if visualOffset >= trayW * revealFractionThreshold || (isBriskOpenFlick && projected >= trayW * revealFractionThreshold) {
                return .open(side: .leading, targetOffset: trayW)
            }
            return .closed
        }

        if visualOffset < -0.5 && trailingActionCount > 0 {
            let absOff = -visualOffset
            let trayW = trayWidth(actionCount: trailingActionCount)
            let projectedAbs = absOff - velocityX * velocityProjectionSeconds
            let isBriskOpenFlick = absOff >= flickMinOffsetThreshold && -velocityX >= flickVelocityThreshold
            if absOff >= trayW * revealFractionThreshold || (isBriskOpenFlick && projectedAbs >= trayW * revealFractionThreshold) {
                return .open(side: .trailing, targetOffset: -trayW)
            }
            return .closed
        }

        return .closed
    }

    /// Resolves the primary action executed when a full-swipe pull is released while armed.
    static func primaryAction(
        for side: TabbedSwipeSide,
        leadingActions: [TabbedSwipeAction],
        trailingActions: [TabbedSwipeAction]
    ) -> TabbedSwipeAction? {
        switch side {
        case .leading:
            return leadingActions.first
        case .trailing:
            return trailingActions.last
        }
    }
}

/// Pure, unit-tested single-row swipe gesture state machine supporting Apple Mail-style
/// open-to-reveal resting state, velocity projection, full-swipe hysteresis, and strict
/// cross-tab isolation.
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
            visualOffset: CGFloat,
            fullSwipeArmedSide: TabbedSwipeSide?
        )
    }

    struct EndOutcome: Equatable, Sendable {
        let affectedRowKey: String?
        let releaseOutcome: TabbedSwipeReleaseOutcome
    }

    private(set) var activeRowKey: String? = nil
    private(set) var axisLock: AxisLock = .undecided
    private(set) var baseOffset: CGFloat = 0
    private(set) var initialSide: TabbedSwipeSide? = nil
    private(set) var rowWidth: CGFloat = TabbedSwipeSpec.defaultRowWidth
    private(set) var accumX: CGFloat = 0
    private(set) var accumY: CGFloat = 0
    private(set) var rawDragX: CGFloat = 0
    private(set) var visualOffset: CGFloat = 0
    private(set) var velocityX: CGFloat = 0
    private(set) var fullSwipeArmedSide: TabbedSwipeSide? = nil

    @discardableResult
    mutating func begin(
        rowKey: String?,
        baseOffset: CGFloat = 0,
        rowWidth: CGFloat = TabbedSwipeSpec.defaultRowWidth
    ) -> String? {
        let interruptedRow = axisLock == .horizontal ? activeRowKey : nil
        reset()
        activeRowKey = rowKey
        self.baseOffset = baseOffset
        self.visualOffset = baseOffset
        self.rowWidth = max(rowWidth, 120)
        if baseOffset > 0.5 {
            self.initialSide = .leading
        } else if baseOffset < -0.5 {
            self.initialSide = .trailing
        }
        return interruptedRow
    }

    mutating func processDelta(
        dx: CGFloat,
        dy: CGFloat,
        dt: TimeInterval = 1.0 / 120.0,
        leadingActionCount: Int,
        trailingActionCount: Int
    ) -> DeltaOutcome {
        guard let rowKey = activeRowKey else { return .ignored }
        if axisLock == .vertical { return .ignored }

        let safeDt = max(0.004, min(0.08, dt))
        let instVx = dx / CGFloat(safeDt)
        velocityX = velocityX * 0.45 + instVx * 0.55

        if axisLock == .undecided {
            accumX += dx
            accumY += dy
            switch TabbedSwipeSpec.evaluateAxisIntent(
                accumX: accumX,
                accumY: accumY,
                leadingActionCount: leadingActionCount,
                trailingActionCount: trailingActionCount,
                baseOffset: baseOffset
            ) {
            case .undecided:
                return .ignored
            case .vertical:
                axisLock = .vertical
                return .lockedVertical
            case .horizontal(let initialExcessX):
                axisLock = .horizontal
                if baseOffset > 0.5 {
                    initialSide = .leading
                } else if baseOffset < -0.5 {
                    initialSide = .trailing
                } else {
                    initialSide = initialExcessX >= 0 ? .leading : .trailing
                }
                rawDragX = initialExcessX
            }
        } else {
            rawDragX += dx
        }

        visualOffset = TabbedSwipeSpec.appleMailOffset(
            baseOffset: baseOffset,
            rawDragX: rawDragX,
            initialSide: initialSide,
            leadingActionCount: leadingActionCount,
            trailingActionCount: trailingActionCount,
            rowWidth: rowWidth
        )
        fullSwipeArmedSide = TabbedSwipeSpec.resolveFullSwipeArmed(
            visualOffset: visualOffset,
            currentlyArmed: fullSwipeArmedSide,
            leadingActionCount: leadingActionCount,
            trailingActionCount: trailingActionCount,
            rowWidth: rowWidth
        )
        return .moved(
            rowKey: rowKey,
            visualOffset: visualOffset,
            fullSwipeArmedSide: fullSwipeArmedSide
        )
    }

    mutating func endGesture(
        leadingActionCount: Int,
        trailingActionCount: Int
    ) -> EndOutcome {
        let rowKey = activeRowKey
        let wasHorizontal = axisLock == .horizontal
        let releaseOutcome: TabbedSwipeReleaseOutcome = wasHorizontal
            ? TabbedSwipeSpec.resolveRelease(
                visualOffset: visualOffset,
                velocityX: velocityX,
                fullSwipeArmedSide: fullSwipeArmedSide,
                leadingActionCount: leadingActionCount,
                trailingActionCount: trailingActionCount
            )
            : .closed
        reset()
        return EndOutcome(
            affectedRowKey: wasHorizontal ? rowKey : nil,
            releaseOutcome: releaseOutcome
        )
    }

    mutating func cancelGesture() -> EndOutcome {
        let rowKey = axisLock == .horizontal ? activeRowKey : nil
        reset()
        return EndOutcome(
            affectedRowKey: rowKey,
            releaseOutcome: .closed
        )
    }

    mutating func resetForSelectionChange() -> EndOutcome {
        cancelGesture()
    }

    private mutating func reset() {
        activeRowKey = nil
        axisLock = .undecided
        baseOffset = 0
        initialSide = nil
        rowWidth = TabbedSwipeSpec.defaultRowWidth
        accumX = 0
        accumY = 0
        rawDragX = 0
        visualOffset = 0
        velocityX = 0
        fullSwipeArmedSide = nil
    }
}

#if os(macOS)
/// Single shared local `.scrollWheel` event monitor dispatching two-finger trackpad
/// horizontal Apple Mail swipes strictly to the single `TabbedSwipeHitNSView` under
/// the cursor at `.began`, preserving resting open offsets and draining post-swipe
/// inertia without bouncing the enclosing scroll view.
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
    private var lastEventTimestamp: TimeInterval = 0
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
            lastEventTimestamp = 0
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
        lastEventTimestamp = 0
        _ = session.cancelGesture()
    }

    private func prune() {
        entries.removeAll { $0.view == nil }
    }

    private struct UncheckedNSEventBox: @unchecked Sendable {
        let event: NSEvent?
    }

    private func installMonitorIfNeeded() {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
            nonisolated(unsafe) let unsafeEvent = event
            let box = MainActor.assumeIsolated {
                UncheckedNSEventBox(event: self?.handleScrollWheel(unsafeEvent) ?? unsafeEvent)
            }
            return box.event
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

    private func closeOtherOpenRows(except target: TabbedSwipeHitNSView?) {
        prune()
        for entry in entries {
            guard let view = entry.view, view !== target, abs(view.restingOffset) > 0.5 else { continue }
            view.onRequestClose?()
        }
    }

    private func handleScrollWheel(_ event: NSEvent) -> NSEvent? {
        guard event.hasPreciseScrollingDeltas else { return event }

        if !event.momentumPhase.isEmpty {
            if let view = activeView, session.axisLock == .horizontal {
                // Commit via endGesture if trackpad delivered momentum directly after lifted fingers
                let outcome = session.endGesture(
                    leadingActionCount: view.leadingActionCount,
                    trailingActionCount: view.trailingActionCount
                )
                activeView = nil
                lastEventTimestamp = 0
                lastHorizontalEndUptime = ProcessInfo.processInfo.systemUptime
                view.onHorizontalEnd?(outcome.releaseOutcome)
                return nil
            }
            if ProcessInfo.processInfo.systemUptime - lastHorizontalEndUptime < 0.28,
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
            closeOtherOpenRows(except: target)
            activeView = target
            lastEventTimestamp = event.timestamp
            _ = session.begin(
                rowKey: target?.rowKey,
                baseOffset: target?.restingOffset ?? 0,
                rowWidth: target?.bounds.width ?? TabbedSwipeSpec.defaultRowWidth
            )
            return event
        }

        if event.phase == .ended {
            let outcome = session.endGesture(
                leadingActionCount: activeView?.leadingActionCount ?? 0,
                trailingActionCount: activeView?.trailingActionCount ?? 0
            )
            let view = activeView
            activeView = nil
            lastEventTimestamp = 0
            if outcome.affectedRowKey != nil {
                lastHorizontalEndUptime = ProcessInfo.processInfo.systemUptime
                view?.onHorizontalEnd?(outcome.releaseOutcome)
                return nil
            }
            return event
        }

        if event.phase == .cancelled {
            let outcome = session.cancelGesture()
            let view = activeView
            activeView = nil
            lastEventTimestamp = 0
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
            lastEventTimestamp = 0
            _ = session.cancelGesture()
            return event
        }

        let dt = lastEventTimestamp > 0 ? (event.timestamp - lastEventTimestamp) : (1.0 / 120.0)
        lastEventTimestamp = event.timestamp

        let fingerDX = TabbedSwipeSpec.fingerDeltaX(
            scrollingDeltaX: event.scrollingDeltaX,
            isDirectionInvertedFromDevice: event.isDirectionInvertedFromDevice
        )
        let dy = event.scrollingDeltaY

        let deltaOutcome = session.processDelta(
            dx: fingerDX,
            dy: dy,
            dt: dt,
            leadingActionCount: view.leadingActionCount,
            trailingActionCount: view.trailingActionCount
        )
        switch deltaOutcome {
        case .ignored:
            return event
        case .lockedVertical:
            closeOtherOpenRows(except: nil)
            return event
        case .moved(let rowKey, let visualOffset, let armedSide):
            guard rowKey == view.rowKey else { return event }
            view.onHorizontalUpdate?(visualOffset, armedSide)
            return nil
        }
    }
}

private final class TabbedSwipeHitNSView: NSView {
    var rowKey: String = ""
    var leadingActionCount: Int = 0
    var trailingActionCount: Int = 0
    var restingOffset: CGFloat = 0
    var onHorizontalUpdate: ((CGFloat, TabbedSwipeSide?) -> Void)?
    var onHorizontalEnd: ((TabbedSwipeReleaseOutcome) -> Void)?
    var onHorizontalCancel: (() -> Void)?
    var onRequestClose: (() -> Void)?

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
    let restingOffset: CGFloat
    let onHorizontalUpdate: (CGFloat, TabbedSwipeSide?) -> Void
    let onHorizontalEnd: (TabbedSwipeReleaseOutcome) -> Void
    let onHorizontalCancel: () -> Void
    let onRequestClose: () -> Void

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
        view.restingOffset = restingOffset
        view.onHorizontalUpdate = onHorizontalUpdate
        view.onHorizontalEnd = onHorizontalEnd
        view.onHorizontalCancel = onHorizontalCancel
        view.onRequestClose = onRequestClose
    }
}
#endif

/// Reusable Apple Mail-style 3-stage swipe container for `TabbedLibrarySidebarView`.
/// - Short nudges smoothly spring shut to `0`.
/// - Deliberate partial swipes smoothly spring OPEN to `±trayWidth`, revealing clickable action tiles.
/// - Deep full-swipe pulls smoothly expand the primary tile with hysteresis and commit on release.
/// - Cross-tab selection changes immediately/smoothly close any open row so actions never bleed.
struct TabbedSwipeRow<Content: View, LeadingTray: View, TrailingTray: View>: View {
    let rowKey: String
    let leadingActionCount: Int
    let trailingActionCount: Int
    let cornerRadius: CGFloat
    @Binding var activeRowKey: String?
    let resetToken: Int
    let onCommitFullSwipeLeading: () -> Void
    let onCommitFullSwipeTrailing: () -> Void
    @ViewBuilder let leadingTray: (
        _ revealedWidth: CGFloat,
        _ isFullSwipeArmed: Bool,
        _ closeAndRun: @escaping (@escaping () -> Void) -> Void
    ) -> LeadingTray
    @ViewBuilder let trailingTray: (
        _ revealedWidth: CGFloat,
        _ isFullSwipeArmed: Bool,
        _ closeAndRun: @escaping (@escaping () -> Void) -> Void
    ) -> TrailingTray
    @ViewBuilder let content: () -> Content

    @State private var offset: CGFloat = 0
    @State private var visibleSide: TabbedSwipeSide? = nil
    @State private var fullSwipeArmedSide: TabbedSwipeSide? = nil
    @State private var rowWidth: CGFloat = TabbedSwipeSpec.defaultRowWidth
    @State private var isActivelyDragging: Bool = false
    #if !os(macOS)
    @GestureState private var isTouchDragging: Bool = false
    @State private var touchAxisDecision: TabbedSwipeAxisDecision? = nil
    @State private var touchBaseOffset: CGFloat = 0
    @State private var touchInitialSide: TabbedSwipeSide? = nil
    #endif

    private var hasAnyActions: Bool { leadingActionCount > 0 || trailingActionCount > 0 }
    private var isRestingOpen: Bool { abs(offset) > 0.5 && !isActivelyDragging }

    private var settleSpring: Animation {
        .spring(response: 0.38, dampingFraction: 0.86, blendDuration: 0.08)
    }

    private var fullSwipeMorphSpring: Animation {
        .spring(response: 0.26, dampingFraction: 0.82)
    }

    private func resetImmediately() {
        var tx = Transaction()
        tx.disablesAnimations = true
        withTransaction(tx) {
            offset = 0
            visibleSide = nil
            fullSwipeArmedSide = nil
            isActivelyDragging = false
        }
        #if !os(macOS)
        touchAxisDecision = nil
        touchBaseOffset = 0
        touchInitialSide = nil
        #endif
        if activeRowKey == rowKey {
            activeRowKey = nil
        }
    }

    private func springBackToRest() {
        isActivelyDragging = false
        if activeRowKey == rowKey {
            activeRowKey = nil
        }
        withAnimation(fullSwipeMorphSpring) {
            fullSwipeArmedSide = nil
        }
        withAnimation(settleSpring) {
            offset = 0
        } completion: {
            if abs(offset) <= 0.5 && !isActivelyDragging {
                visibleSide = nil
            }
        }
    }

    private func springToOpen(side: TabbedSwipeSide, targetOffset: CGFloat) {
        isActivelyDragging = false
        activeRowKey = rowKey
        visibleSide = side
        withAnimation(fullSwipeMorphSpring) {
            fullSwipeArmedSide = nil
        }
        withAnimation(settleSpring) {
            offset = targetOffset
        }
    }

    private func applyReleaseOutcome(_ outcome: TabbedSwipeReleaseOutcome) {
        switch outcome {
        case .closed:
            springBackToRest()
        case .open(let side, let targetOffset):
            springToOpen(side: side, targetOffset: targetOffset)
        case .commitPrimary(let side):
            springBackToRest()
            switch side {
            case .leading:
                onCommitFullSwipeLeading()
            case .trailing:
                onCommitFullSwipeTrailing()
            }
        }
    }

    private func closeAndRun(_ action: @escaping () -> Void) {
        springBackToRest()
        action()
    }

    private func applyLivePull(visualOffset: CGFloat, armedSide: TabbedSwipeSide?) {
        isActivelyDragging = true
        if activeRowKey != rowKey {
            activeRowKey = rowKey
        }
        if visualOffset > 0.5 {
            visibleSide = .leading
        } else if visualOffset < -0.5 {
            visibleSide = .trailing
        }
        offset = visualOffset
        if fullSwipeArmedSide != armedSide {
            #if os(macOS)
            NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
            #endif
            withAnimation(fullSwipeMorphSpring) {
                fullSwipeArmedSide = armedSide
            }
        }
    }

    var body: some View {
        if !hasAnyActions {
            content()
        } else {
            let showLeadingTray = leadingActionCount > 0 && (offset > 0.5 || visibleSide == .leading)
            let showTrailingTray = trailingActionCount > 0 && (offset < -0.5 || visibleSide == .trailing)
            let leadingWidth = max(0, offset)
            let trailingWidth = max(0, -offset)

            ZStack {
                // Revealed action tray occupies strictly the exposed strip flush with the row edge.
                HStack(spacing: 0) {
                    if showLeadingTray {
                        leadingTray(
                            leadingWidth,
                            fullSwipeArmedSide == .leading,
                            closeAndRun
                        )
                        .frame(width: leadingWidth, alignment: .leading)
                        .clipped()
                    }
                    Spacer(minLength: 0)
                    if showTrailingTray {
                        trailingTray(
                            trailingWidth,
                            fullSwipeArmedSide == .trailing,
                            closeAndRun
                        )
                        .frame(width: trailingWidth, alignment: .trailing)
                        .clipped()
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                // Sliding foreground row
                content()
                    .overlay {
                        if isRestingOpen {
                            Color.clear
                                .contentShape(Rectangle())
                                .onTapGesture {
                                    springBackToRest()
                                }
                        }
                    }
                    .offset(x: offset)
            }
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.size.width
            } action: { newWidth in
                if newWidth > 0 {
                    rowWidth = newWidth
                }
            }
            #if os(macOS)
            .background(
                TabbedSwipeHitBridge(
                    rowKey: rowKey,
                    leadingActionCount: leadingActionCount,
                    trailingActionCount: trailingActionCount,
                    restingOffset: isActivelyDragging ? 0 : offset,
                    onHorizontalUpdate: { visualOffset, armedSide in
                        applyLivePull(visualOffset: visualOffset, armedSide: armedSide)
                    },
                    onHorizontalEnd: { releaseOutcome in
                        applyReleaseOutcome(releaseOutcome)
                    },
                    onHorizontalCancel: {
                        springBackToRest()
                    },
                    onRequestClose: {
                        if abs(offset) > 0.5 || fullSwipeArmedSide != nil {
                            springBackToRest()
                        }
                    }
                )
            )
            #else
            .simultaneousGesture(
                DragGesture(minimumDistance: TabbedSwipeSpec.horizontalActivationDeadzone, coordinateSpace: .local)
                    .updating($isTouchDragging) { _, state, _ in
                        state = true
                    }
                    .onChanged { value in
                        let tx = value.translation.width
                        let ty = value.translation.height

                        if touchAxisDecision == nil || touchAxisDecision == .undecided {
                            touchBaseOffset = isActivelyDragging ? touchBaseOffset : offset
                            let decision = TabbedSwipeSpec.evaluateAxisIntent(
                                accumX: tx,
                                accumY: ty,
                                leadingActionCount: leadingActionCount,
                                trailingActionCount: trailingActionCount,
                                baseOffset: touchBaseOffset
                            )
                            switch decision {
                            case .undecided:
                                return
                            case .vertical:
                                touchAxisDecision = .vertical
                                return
                            case .horizontal(let initialExcessX):
                                touchAxisDecision = decision
                                if touchBaseOffset > 0.5 {
                                    touchInitialSide = .leading
                                } else if touchBaseOffset < -0.5 {
                                    touchInitialSide = .trailing
                                } else {
                                    touchInitialSide = initialExcessX >= 0 ? .leading : .trailing
                                }
                            }
                        }

                        guard case .horizontal = touchAxisDecision else { return }
                        let deadzone = TabbedSwipeSpec.horizontalActivationDeadzone
                        let rawExcessX = tx > 0 ? max(0, tx - deadzone) : min(0, tx + deadzone)
                        let visualOffset = TabbedSwipeSpec.appleMailOffset(
                            baseOffset: touchBaseOffset,
                            rawDragX: rawExcessX,
                            initialSide: touchInitialSide,
                            leadingActionCount: leadingActionCount,
                            trailingActionCount: trailingActionCount,
                            rowWidth: rowWidth
                        )
                        let armedSide = TabbedSwipeSpec.resolveFullSwipeArmed(
                            visualOffset: visualOffset,
                            currentlyArmed: fullSwipeArmedSide,
                            leadingActionCount: leadingActionCount,
                            trailingActionCount: trailingActionCount,
                            rowWidth: rowWidth
                        )
                        applyLivePull(visualOffset: visualOffset, armedSide: armedSide)
                    }
                    .onEnded { value in
                        let wasHoriz: Bool
                        if case .horizontal = touchAxisDecision {
                            wasHoriz = true
                        } else {
                            wasHoriz = false
                        }
                        touchAxisDecision = nil
                        touchBaseOffset = 0
                        touchInitialSide = nil
                        guard wasHoriz else { return }

                        let velocityEstimate = (value.predictedEndTranslation.width - value.translation.width) / 0.25
                        let releaseOutcome = TabbedSwipeSpec.resolveRelease(
                            visualOffset: offset,
                            velocityX: velocityEstimate,
                            fullSwipeArmedSide: fullSwipeArmedSide,
                            leadingActionCount: leadingActionCount,
                            trailingActionCount: trailingActionCount
                        )
                        applyReleaseOutcome(releaseOutcome)
                    }
            )
            .onChange(of: isTouchDragging) { wasDragging, nowDragging in
                guard wasDragging, !nowDragging else { return }
                Task { @MainActor in
                    if !isTouchDragging && (touchAxisDecision != nil || isActivelyDragging) {
                        touchAxisDecision = nil
                        touchBaseOffset = 0
                        touchInitialSide = nil
                        springBackToRest()
                    }
                }
            }
            #endif
            .onChange(of: activeRowKey) { _, newKey in
                if newKey != rowKey && (abs(offset) > 0.5 || fullSwipeArmedSide != nil) {
                    springBackToRest()
                }
            }
            .onChange(of: resetToken) { _, _ in
                #if os(macOS)
                TabbedSwipeScrollDispatcher.shared.cancelActiveGesture(forRowKey: rowKey)
                #endif
                if abs(offset) > 0.5 || fullSwipeArmedSide != nil || isActivelyDragging {
                    springBackToRest()
                }
            }
            .onChange(of: rowKey) { _, _ in
                resetImmediately()
            }
            .onChange(of: leadingActionCount) { _, _ in
                if offset > 0 || fullSwipeArmedSide == .leading {
                    resetImmediately()
                }
            }
            .onChange(of: trailingActionCount) { _, _ in
                if offset < 0 || fullSwipeArmedSide == .trailing {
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

/// Compact vertical icon + label tile rendered inside an Apple Mail-style `TabbedSwipeRow` tray.
struct TabbedSwipeActionTileLabel: View {
    let title: String
    let systemImage: String
    let tint: Color
    var revealProgress: CGFloat = 1
    var isFullSwipeArmed: Bool = false
    var isCollapsed: Bool = false
    var onTap: (() -> Void)? = nil

    var body: some View {
        let clampedProgress = min(1, max(0, revealProgress))
        let tileContent = VStack(spacing: 2.5) {
            Image(systemName: systemImage)
                .font(.system(size: 13, weight: .semibold))
                .scaleEffect(isFullSwipeArmed ? 1.12 : (0.86 + 0.14 * clampedProgress))
            Text(title)
                .font(.system(size: 9.5, weight: .semibold))
                .lineLimit(1)
        }
        .opacity(isCollapsed ? 0 : Double(clampedProgress))
        .foregroundColor(.white)
        .frame(
            minWidth: 0,
            maxWidth: isCollapsed ? 0 : .infinity,
            maxHeight: .infinity
        )
        .background(tint)
        .clipped()
        .contentShape(Rectangle())

        if let onTap, !isCollapsed {
            Button(action: onTap) {
                tileContent
            }
            .buttonStyle(.plain)
            .accessibilityLabel(title)
            .pointingHand()
        } else {
            tileContent
        }
    }
}
