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
        if #available(macOS 26.0, iOS 26.0, *) {
            GlassEffectContainer(spacing: spacing, content: content)
        } else {
            content()
        }
        #else
        content()
        #endif
    }
}

extension View {
    /// Applies native Apple Liquid Glass on macOS 26+/27+ and iOS 26+/27+, with a
    /// refined translucent material fallback on earlier OS versions and toolchains.
    @ViewBuilder
    func liquidGlassSurface(
        cornerRadius: CGFloat = 14,
        tint: Color? = nil,
        interactive: Bool = false
    ) -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            let base = Glass.regular
            let tinted = tint.map { base.tint($0) } ?? base
            let configured = interactive ? tinted.interactive() : tinted
            self.glassEffect(configured, in: .rect(cornerRadius: cornerRadius, style: .continuous))
        } else {
            self
                .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                        .stroke(Color.primary.opacity(0.12), lineWidth: 0.5)
                )
                .shadow(color: .black.opacity(0.15), radius: 10, y: 3)
        }
        #else
        self
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .stroke(Color.primary.opacity(0.12), lineWidth: 0.5)
            )
            .shadow(color: .black.opacity(0.15), radius: 10, y: 3)
        #endif
    }

    /// Applies interactive Liquid Glass over a continuous rounded-rectangle surface.
    @ViewBuilder
    func liquidGlassInteractiveSurface(cornerRadius: CGFloat = 14, tint: Color? = nil) -> some View {
        self.liquidGlassSurface(cornerRadius: cornerRadius, tint: tint, interactive: true)
    }

    /// Applies native Liquid Glass using an arbitrary `Shape` (e.g., uneven edge tabs).
    @ViewBuilder
    func liquidGlassShape<S: Shape>(
        _ shape: S,
        tint: Color? = nil,
        interactive: Bool = false
    ) -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            let base = Glass.regular
            let tinted = tint.map { base.tint($0) } ?? base
            let configured = interactive ? tinted.interactive() : tinted
            self.glassEffect(configured, in: shape)
        } else {
            self
                .background(.ultraThinMaterial, in: shape)
                .overlay(shape.stroke(Color.primary.opacity(0.12), lineWidth: 0.5))
                .shadow(color: .black.opacity(0.14), radius: 8, y: 3)
        }
        #else
        self
            .background(.ultraThinMaterial, in: shape)
            .overlay(shape.stroke(Color.primary.opacity(0.12), lineWidth: 0.5))
            .shadow(color: .black.opacity(0.14), radius: 8, y: 3)
        #endif
    }

    @ViewBuilder
    func liquidGlassCapsule(tint: Color? = nil, interactive: Bool = false) -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            let base = Glass.regular
            let tinted = tint.map { base.tint($0) } ?? base
            let configured = interactive ? tinted.interactive() : tinted
            self.glassEffect(configured, in: .capsule)
        } else {
            self
                .background(.ultraThinMaterial, in: Capsule())
                .overlay(Capsule().stroke(Color.primary.opacity(0.12), lineWidth: 0.5))
                .shadow(color: .black.opacity(0.18), radius: 12, y: 4)
        }
        #else
        self
            .background(.ultraThinMaterial, in: Capsule())
            .overlay(Capsule().stroke(Color.primary.opacity(0.12), lineWidth: 0.5))
            .shadow(color: .black.opacity(0.18), radius: 12, y: 4)
        #endif
    }

    @ViewBuilder
    func liquidGlassInteractiveCapsule(tint: Color? = nil) -> some View {
        self.liquidGlassCapsule(tint: tint, interactive: true)
    }

    @ViewBuilder
    func liquidGlassCircle(tint: Color? = nil, interactive: Bool = false) -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            let base = Glass.regular
            let tinted = tint.map { base.tint($0) } ?? base
            let configured = interactive ? tinted.interactive() : tinted
            self.glassEffect(configured, in: .circle)
        } else {
            self
                .background(.ultraThinMaterial, in: Circle())
                .overlay(Circle().stroke(Color.primary.opacity(0.12), lineWidth: 0.5))
                .shadow(color: .black.opacity(0.15), radius: 8, y: 3)
        }
        #else
        self
            .background(.ultraThinMaterial, in: Circle())
            .overlay(Circle().stroke(Color.primary.opacity(0.12), lineWidth: 0.5))
            .shadow(color: .black.opacity(0.15), radius: 8, y: 3)
        #endif
    }

    @ViewBuilder
    func liquidGlassProminentButton() -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            self.buttonStyle(.glassProminent)
        } else {
            self.buttonStyle(.borderedProminent)
        }
        #else
        self.buttonStyle(.borderedProminent)
        #endif
    }

    @ViewBuilder
    func liquidGlassButton() -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            self.buttonStyle(.glass)
        } else {
            self.buttonStyle(.bordered)
        }
        #else
        self.buttonStyle(.bordered)
        #endif
    }

    /// Associates a morphing transition identity with a glass element inside `LiquidGlassContainer`.
    @ViewBuilder
    func liquidGlassID<ID: Hashable & Sendable>(_ id: ID?, in namespace: Namespace.ID) -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            self.glassEffectID(id, in: namespace)
        } else {
            self
        }
        #else
        self
        #endif
    }

    /// Applies soft macOS 27 scroll-edge feathering so scrolled content recedes cleanly behind
    /// docked headers and floating Liquid Glass chrome.
    @ViewBuilder
    func liquidGlassSoftScrollEdges(_ edges: Edge.Set = .vertical) -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            self.scrollEdgeEffectStyle(.soft, for: edges)
        } else {
            self
        }
        #else
        self
        #endif
    }

    /// Concentric clipping shape for nested elements inside rounded glass cards/containers.
    @ViewBuilder
    func concentricClip(minimumRadius: CGFloat = 8) -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            self.clipShape(ConcentricRectangle(corners: .concentric(minimum: .fixed(minimumRadius)), isUniform: true))
        } else {
            self.clipShape(RoundedRectangle(cornerRadius: minimumRadius, style: .continuous))
        }
        #else
        self.clipShape(RoundedRectangle(cornerRadius: minimumRadius, style: .continuous))
        #endif
    }

    /// Unified translucent sidebar surface for docked inspector/outline/library sidebars.
    /// Uses system vibrancy/material rather than heavy opaque fills or stacked glass-on-glass slabs,
    /// keeping floating/toolbar controls cleanly separated above the sidebar list.
    @ViewBuilder
    func liquidGlassSidebarSurface(isDark: Bool) -> some View {
        self.background {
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
