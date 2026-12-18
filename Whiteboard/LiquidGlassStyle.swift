import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - macOS 27 / iOS 27 Liquid Glass Design System Helpers

/// Groups adjacent Liquid Glass elements so they sample, blend, and morph cohesively
/// without glass-on-glass stacking artifacts.
struct LiquidGlassContainer<Content: View>: View {
    let spacing: CGFloat?
    @ViewBuilder let content: () -> Content

    init(spacing: CGFloat? = nil, @ViewBuilder content: @escaping () -> Content) {
        self.spacing = spacing
        self.content = content
    }

    var body: some View {
        #if compiler(>=6.2)
        GlassEffectContainer(spacing: spacing, content: content)
        #else
        content()
        #endif
    }
}

private struct LiquidGlassSurfaceModifier: ViewModifier {
    let cornerRadius: CGFloat
    let tint: Color?
    let interactive: Bool

    func body(content: Content) -> some View {
        #if compiler(>=6.2)
        let base = Glass.regular
        let tinted = tint.map { base.tint($0) } ?? base
        let configured = interactive ? tinted.interactive() : tinted
        content.glassEffect(configured, in: .rect(cornerRadius: cornerRadius, style: .continuous))
        #else
        content
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .stroke(Color.primary.opacity(0.12), lineWidth: 0.5)
            )
            .shadow(color: .black.opacity(0.15), radius: 10, y: 3)
        #endif
    }
}

private struct LiquidGlassShapeModifier<S: Shape>: ViewModifier {
    let shape: S
    let tint: Color?
    let interactive: Bool

    func body(content: Content) -> some View {
        #if compiler(>=6.2)
        let base = Glass.regular
        let tinted = tint.map { base.tint($0) } ?? base
        let configured = interactive ? tinted.interactive() : tinted
        content.glassEffect(configured, in: shape)
        #else
        content
            .background(.ultraThinMaterial, in: shape)
            .overlay(shape.stroke(Color.primary.opacity(0.12), lineWidth: 0.5))
            .shadow(color: .black.opacity(0.14), radius: 8, y: 3)
        #endif
    }
}

private struct LiquidGlassCapsuleModifier: ViewModifier {
    let tint: Color?
    let interactive: Bool

    func body(content: Content) -> some View {
        #if compiler(>=6.2)
        let base = Glass.regular
        let tinted = tint.map { base.tint($0) } ?? base
        let configured = interactive ? tinted.interactive() : tinted
        content.glassEffect(configured, in: .capsule)
        #else
        content
            .background(.ultraThinMaterial, in: Capsule())
            .overlay(Capsule().stroke(Color.primary.opacity(0.12), lineWidth: 0.5))
            .shadow(color: .black.opacity(0.18), radius: 12, y: 4)
        #endif
    }
}

private struct LiquidGlassCircleModifier: ViewModifier {
    let tint: Color?
    let interactive: Bool

    func body(content: Content) -> some View {
        #if compiler(>=6.2)
        let base = Glass.regular
        let tinted = tint.map { base.tint($0) } ?? base
        let configured = interactive ? tinted.interactive() : tinted
        content.glassEffect(configured, in: .circle)
        #else
        content
            .background(.ultraThinMaterial, in: Circle())
            .overlay(Circle().stroke(Color.primary.opacity(0.12), lineWidth: 0.5))
            .shadow(color: .black.opacity(0.15), radius: 8, y: 3)
        #endif
    }
}

private struct LiquidGlassProminentButtonModifier: ViewModifier {
    func body(content: Content) -> some View {
        #if compiler(>=6.2)
        content.buttonStyle(.glassProminent)
        #else
        content.buttonStyle(.borderedProminent)
        #endif
    }
}

private struct LiquidGlassButtonModifier: ViewModifier {
    func body(content: Content) -> some View {
        #if compiler(>=6.2)
        content.buttonStyle(.glass)
        #else
        content.buttonStyle(.bordered)
        #endif
    }
}

private struct LiquidGlassIDModifier<ID: Hashable & Sendable>: ViewModifier {
    let id: ID?
    let namespace: Namespace.ID

    func body(content: Content) -> some View {
        #if compiler(>=6.2)
        content.glassEffectID(id, in: namespace)
        #else
        content
        #endif
    }
}

private struct LiquidGlassSoftScrollEdgesModifier: ViewModifier {
    let edges: Edge.Set

    func body(content: Content) -> some View {
        #if compiler(>=6.2)
        content.scrollEdgeEffectStyle(.soft, for: edges)
        #else
        content
        #endif
    }
}

private struct LiquidGlassConcentricClipModifier: ViewModifier {
    let minimumRadius: CGFloat

    func body(content: Content) -> some View {
        #if compiler(>=6.2)
        content.clipShape(ConcentricRectangle(corners: .concentric(minimum: .fixed(minimumRadius)), isUniform: true))
        #else
        content.clipShape(RoundedRectangle(cornerRadius: minimumRadius, style: .continuous))
        #endif
    }
}

private struct LiquidGlassSidebarSurfaceModifier: ViewModifier {
    let isDark: Bool

    func body(content: Content) -> some View {
        content.background {
            ZStack {
                Rectangle().fill(.regularMaterial)
                #if os(macOS)
                Color(nsColor: .windowBackgroundColor)
                    .opacity(isDark ? 0.34 : 0.42)
                #else
                Color(uiColor: .secondarySystemBackground)
                    .opacity(isDark ? 0.44 : 0.50)
                #endif
            }
            .ignoresSafeArea()
        }
    }
}

private struct FreeformActiveRimOverlay: View {
    let isActive: Bool
    let isDark: Bool

    var body: some View {
        Capsule()
            .strokeBorder(
                LinearGradient(
                    colors: [
                        Color.white.opacity(isDark ? 0.28 : 0.48),
                        Color.white.opacity(0.05)
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                ),
                lineWidth: 0.75
            )
            .opacity(isActive ? 1 : 0)
            .allowsHitTesting(false)
    }
}

private struct FreeformToolbarToolDepthModifier: ViewModifier {
    let isActive: Bool
    let isHovered: Bool
    let activeColor: Color?
    let isDark: Bool
    let isDisabled: Bool

    func body(content: Content) -> some View {
        let liftScale: CGFloat = isDisabled ? 1.0 : (isHovered ? 1.07 : (isActive ? 1.04 : 1.0))
        let contactOpacity: Double = isDisabled ? 0.0 : (isActive
            ? (isDark ? 0.44 : 0.20)
            : (isDark ? 0.28 : 0.08))
        let ambientColor: Color = {
            if isDisabled { return .clear }
            if isActive {
                return (activeColor ?? .accentColor).opacity(isDark ? 0.28 : 0.28)
            }
            return Color.black.opacity(isDark ? 0.22 : 0.08)
        }()

        content
            .overlay(FreeformActiveRimOverlay(isActive: isActive && !isDisabled, isDark: isDark))
            .shadow(
                color: Color.black.opacity(contactOpacity),
                radius: isActive ? 2.5 : 1.4,
                x: 0,
                y: isActive ? 1.5 : 0.8
            )
            .shadow(
                color: ambientColor,
                radius: isActive ? 7 : 3,
                x: 0,
                y: isActive ? 3.5 : 1.5
            )
            .offset(y: (isActive && !isDisabled) ? -0.5 : 0)
            .scaleEffect(liftScale)
            .animation(.spring(response: 0.22, dampingFraction: 0.78), value: isActive)
            .animation(.easeOut(duration: 0.12), value: isHovered)
    }
}

private struct PencilShapeHoverEffectModifier<S: Shape>: ViewModifier {
    let shape: S

    func body(content: Content) -> some View {
        #if os(iOS)
        content
            .contentShape(.hoverEffect, shape)
            .hoverEffect(.highlight)
        #else
        content
        #endif
    }
}

extension View {
    /// Applies native Apple Liquid Glass on macOS 27+ and iOS 27+ without `_ConditionalContent` type blowup.
    func liquidGlassSurface(
        cornerRadius: CGFloat = 14,
        tint: Color? = nil,
        interactive: Bool = false
    ) -> some View {
        modifier(LiquidGlassSurfaceModifier(cornerRadius: cornerRadius, tint: tint, interactive: interactive))
    }

    /// Applies interactive Liquid Glass over a continuous rounded-rectangle surface.
    func liquidGlassInteractiveSurface(cornerRadius: CGFloat = 14, tint: Color? = nil) -> some View {
        modifier(LiquidGlassSurfaceModifier(cornerRadius: cornerRadius, tint: tint, interactive: true))
    }

    /// Applies native Liquid Glass using an arbitrary `Shape` (e.g., uneven edge tabs).
    func liquidGlassShape<S: Shape>(
        _ shape: S,
        tint: Color? = nil,
        interactive: Bool = false
    ) -> some View {
        modifier(LiquidGlassShapeModifier(shape: shape, tint: tint, interactive: interactive))
    }

    func liquidGlassCapsule(tint: Color? = nil, interactive: Bool = false) -> some View {
        modifier(LiquidGlassCapsuleModifier(tint: tint, interactive: interactive))
    }

    func liquidGlassInteractiveCapsule(tint: Color? = nil) -> some View {
        modifier(LiquidGlassCapsuleModifier(tint: tint, interactive: true))
    }

    func liquidGlassCircle(tint: Color? = nil, interactive: Bool = false) -> some View {
        modifier(LiquidGlassCircleModifier(tint: tint, interactive: interactive))
    }

    func liquidGlassProminentButton() -> some View {
        modifier(LiquidGlassProminentButtonModifier())
    }

    func liquidGlassButton() -> some View {
        modifier(LiquidGlassButtonModifier())
    }

    /// Associates a morphing transition identity with a glass element inside `LiquidGlassContainer`.
    func liquidGlassID<ID: Hashable & Sendable>(_ id: ID?, in namespace: Namespace.ID) -> some View {
        modifier(LiquidGlassIDModifier(id: id, namespace: namespace))
    }

    /// Applies soft macOS 27 scroll-edge feathering so scrolled content recedes cleanly behind
    /// docked headers and floating Liquid Glass chrome.
    func liquidGlassSoftScrollEdges(_ edges: Edge.Set = .vertical) -> some View {
        modifier(LiquidGlassSoftScrollEdgesModifier(edges: edges))
    }

    /// Concentric clipping shape for nested elements inside rounded glass cards/containers.
    func concentricClip(minimumRadius: CGFloat = 8) -> some View {
        modifier(LiquidGlassConcentricClipModifier(minimumRadius: minimumRadius))
    }

    /// Unified translucent sidebar surface for docked inspector/outline/library sidebars.
    /// Uses system vibrancy/material rather than heavy opaque fills or stacked glass-on-glass slabs,
    /// keeping floating/toolbar controls cleanly separated above the sidebar list.
    func liquidGlassSidebarSurface(isDark: Bool) -> some View {
        modifier(LiquidGlassSidebarSurfaceModifier(isDark: isDark))
    }

    /// Freeform-inspired layered drop shadows, subtle active lift, and top specular rim for toolbar tool icons.
    func freeformToolbarToolDepth(
        isActive: Bool,
        isHovered: Bool,
        activeColor: Color? = nil,
        isDark: Bool,
        isDisabled: Bool = false
    ) -> some View {
        modifier(FreeformToolbarToolDepthModifier(
            isActive: isActive,
            isHovered: isHovered,
            activeColor: activeColor,
            isDark: isDark,
            isDisabled: isDisabled
        ))
    }

    /// Applies native iPadOS hover highlight matched cleanly to an arbitrary `Shape` (e.g. edge-docked untuck tab).
    func pencilHoverEffect<S: Shape>(shape: S) -> some View {
        modifier(PencilShapeHoverEffectModifier(shape: shape))
    }
}
