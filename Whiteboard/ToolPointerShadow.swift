import CoreGraphics
import Foundation
import QuartzCore

// MARK: - Freeform-Style Tool Pointer Shadow Physics

enum ToolPointerShadowPhysics {
    /// Natural right-handed down-right angle (~39°) used when hardware azimuth is unavailable.
    static let defaultAzimuth: CGFloat = 0.68
    /// Default ~41° pencil tilt used for mouse / non-tilt input.
    static let defaultAltitude: CGFloat = 0.72
    /// Logical sprite dimensions (2x backing pixels cached for Retina displays).
    static let spriteSize = CGSize(width: 208, height: 96)
    /// Exact nib tip coordinates within `spriteSize` (extra left margin avoids blur clipping at high hover lift).
    static let tipAnchorInSprite = CGPoint(x: 28, y: 48)
    /// Normalized `CALayer.anchorPoint` matching `tipAnchorInSprite`.
    static let layerAnchorPoint = CGPoint(x: 28.0 / 208.0, y: 0.5)
    /// Number of discrete hover-elevation focus sprites (`0` = sharp touchdown, `3` = soft elevated hover).
    static let focusBucketCount = 4

    struct Layout: Equatable {
        let position: CGPoint
        let rotation: CGFloat
        let scaleX: CGFloat
        let scaleY: CGFloat
        let opacity: Float
        let focusBucket: Int
    }

    static func supportsShadow(for tool: Tool) -> Bool {
        switch tool {
        case .pen, .sharpie, .highlighter, .fill, .eraser:
            return true
        case .pointer, .select, .shape, .text:
            return false
        }
    }

    static func computeLayout(
        tipPoint: CGPoint,
        azimuthAngle: CGFloat,
        altitudeAngle: CGFloat,
        zOffset: CGFloat
    ) -> Layout {
        let z = min(max(zOffset, 0), 1)
        let alt = min(max(altitudeAngle, 0.12), .pi / 2)

        // Blend smoothly toward defaultAzimuth when nearly vertical to prevent angular jitter.
        let effAzimuth: CGFloat
        if alt > 1.48 {
            let t = min(max((alt - 1.48) / ((.pi / 2) - 1.48), 0), 1)
            effAzimuth = azimuthAngle + (defaultAzimuth - azimuthAngle) * t
        } else {
            effAzimuth = azimuthAngle
        }

        // Elongate realistically when tilted flat; foreshorten smoothly when upright.
        let scaleX = min(max(0.42 + 0.72 * cos(alt), 0.42), 1.14)
        // Widen slightly as the nib rises off the glass.
        let scaleY = 1.0 + z * 0.22
        // Glide smoothly into exact contact point as the nib approaches touchdown.
        let tipOffset = z * 11.0
        let position = CGPoint(
            x: tipPoint.x + cos(effAzimuth) * tipOffset,
            y: tipPoint.y + sin(effAzimuth) * tipOffset
        )

        let opacity = Float(max(0.48, 1.0 - z * 0.52))
        let maxBucket = max(focusBucketCount - 1, 1)
        let focusBucket = min(maxBucket, max(0, Int((z * CGFloat(maxBucket)).rounded())))

        return Layout(
            position: position,
            rotation: effAzimuth,
            scaleX: scaleX,
            scaleY: scaleY,
            opacity: opacity,
            focusBucket: focusBucket
        )
    }

    /// Converts macOS AppKit `NSEvent.tilt` (`-1...1` normalized X/Y) into `(azimuth, altitude)`.
    static func anglesFromMacTilt(_ tilt: CGPoint) -> (azimuth: CGFloat, altitude: CGFloat) {
        let mag = hypot(tilt.x, tilt.y)
        guard mag > 0.02 else {
            return (defaultAzimuth, defaultAltitude)
        }
        let clampedMag = min(mag, 1.0)
        let azimuth = atan2(tilt.y, tilt.x)
        let altitude = (.pi / 2) * (1.0 - clampedMag * 0.85)
        return (azimuth, max(0.18, altitude))
    }
}

// MARK: - Single-Silhouette Continuous Variable-Radius Gaussian Sprite Cache

@MainActor
final class ToolPointerShadowSpriteCache {
    static let shared = ToolPointerShadowSpriteCache()

    private struct SpriteKey: Hashable {
        let tool: Tool
        let isDarkSurface: Bool
        let focusBucket: Int
    }

    private var cache: [SpriteKey: CGImage] = [:]

    func sprite(for tool: Tool, isDarkSurface: Bool, focusBucket: Int = 0) -> CGImage? {
        guard ToolPointerShadowPhysics.supportsShadow(for: tool) else { return nil }
        let clampedBucket = min(max(focusBucket, 0), ToolPointerShadowPhysics.focusBucketCount - 1)
        let key = SpriteKey(tool: tool, isDarkSurface: isDarkSurface, focusBucket: clampedBucket)
        if let cached = cache[key] {
            return cached
        }
        guard let image = Self.renderSprite(
            for: tool,
            isDarkSurface: isDarkSurface,
            focusBucket: clampedBucket
        ) else {
            return nil
        }
        cache[key] = image
        return image
    }

    func clearCache() {
        cache.removeAll()
    }

    /// Single smooth closed silhouette per tool (no separate overlapping shapes or strokes).
    private static func makeSilhouettePath(for tool: Tool) -> CGPath {
        let path = CGMutablePath()
        let tx = ToolPointerShadowPhysics.tipAnchorInSprite.x // 28
        let cy = ToolPointerShadowPhysics.tipAnchorInSprite.y // 48

        switch tool {
        case .pen:
            // Smooth rounded needle nib -> 30pt conical taper -> 18pt barrel flaring gently to 21pt.
            path.move(to: CGPoint(x: tx, y: cy - 1.2))
            path.addQuadCurve(to: CGPoint(x: tx + 1.2, y: cy - 1.5), control: CGPoint(x: tx, y: cy - 1.5))
            path.addLine(to: CGPoint(x: tx + 30, y: cy - 9.0))
            path.addLine(to: CGPoint(x: tx + 158, y: cy - 10.5))
            path.addArc(
                center: CGPoint(x: tx + 158, y: cy),
                radius: 10.5,
                startAngle: -.pi / 2,
                endAngle: .pi / 2,
                clockwise: false
            )
            path.addLine(to: CGPoint(x: tx + 30, y: cy + 9.0))
            path.addLine(to: CGPoint(x: tx + 1.2, y: cy + 1.5))
            path.addQuadCurve(to: CGPoint(x: tx, y: cy + 1.2), control: CGPoint(x: tx, y: cy + 1.5))
            path.closeSubpath()

        case .sharpie:
            // Smooth bullet nib curving cleanly via Bezier shoulder into a thick 23pt barrel (flare to 25pt).
            path.move(to: CGPoint(x: tx, y: cy - 1.8))
            path.addQuadCurve(to: CGPoint(x: tx + 6, y: cy - 3.2), control: CGPoint(x: tx + 1.5, y: cy - 3.2))
            path.addCurve(
                to: CGPoint(x: tx + 22, y: cy - 11.5),
                control1: CGPoint(x: tx + 13, y: cy - 3.2),
                control2: CGPoint(x: tx + 16, y: cy - 11.5)
            )
            path.addLine(to: CGPoint(x: tx + 154, y: cy - 12.5))
            path.addArc(
                center: CGPoint(x: tx + 154, y: cy),
                radius: 12.5,
                startAngle: -.pi / 2,
                endAngle: .pi / 2,
                clockwise: false
            )
            path.addLine(to: CGPoint(x: tx + 22, y: cy + 11.5))
            path.addCurve(
                to: CGPoint(x: tx + 6, y: cy + 3.2),
                control1: CGPoint(x: tx + 16, y: cy + 11.5),
                control2: CGPoint(x: tx + 13, y: cy + 3.2)
            )
            path.addQuadCurve(to: CGPoint(x: tx, y: cy + 1.8), control: CGPoint(x: tx + 1.5, y: cy + 3.2))
            path.closeSubpath()

        case .highlighter:
            // Broad 27pt flat-sided body (flaring to 30pt) with a crisp angled chisel tip.
            path.move(to: CGPoint(x: tx, y: cy - 7.5))
            path.addLine(to: CGPoint(x: tx + 7, y: cy + 7.5))
            path.addLine(to: CGPoint(x: tx + 18, y: cy + 13.5))
            path.addLine(to: CGPoint(x: tx + 156, y: cy + 15.0))
            path.addArc(
                center: CGPoint(x: tx + 156, y: cy),
                radius: 15.0,
                startAngle: .pi / 2,
                endAngle: -.pi / 2,
                clockwise: true
            )
            path.addLine(to: CGPoint(x: tx + 18, y: cy - 13.5))
            path.closeSubpath()

        case .fill:
            // Smooth teardrop / tapered paint-nozzle expanding into a rounded 22pt bulb.
            path.move(to: CGPoint(x: tx, y: cy))
            path.addCurve(
                to: CGPoint(x: tx + 38, y: cy - 11.0),
                control1: CGPoint(x: tx + 14, y: cy - 2.5),
                control2: CGPoint(x: tx + 22, y: cy - 11.0)
            )
            path.addLine(to: CGPoint(x: tx + 118, y: cy - 12.0))
            path.addArc(
                center: CGPoint(x: tx + 118, y: cy),
                radius: 12.0,
                startAngle: -.pi / 2,
                endAngle: .pi / 2,
                clockwise: false
            )
            path.addLine(to: CGPoint(x: tx + 38, y: cy + 11.0))
            path.addCurve(
                to: CGPoint(x: tx, y: cy),
                control1: CGPoint(x: tx + 22, y: cy + 11.0),
                control2: CGPoint(x: tx + 14, y: cy + 2.5)
            )
            path.closeSubpath()

        case .eraser:
            // Chunky 25pt rounded rectangular block eraser (flaring subtly to 27pt).
            let r: CGFloat = 6.0
            let x0 = tx - 2
            let x1 = tx + 108
            path.move(to: CGPoint(x: x0 + r, y: cy - 12.5))
            path.addLine(to: CGPoint(x: x1 - r, y: cy - 13.5))
            path.addQuadCurve(to: CGPoint(x: x1, y: cy - 13.5 + r), control: CGPoint(x: x1, y: cy - 13.5))
            path.addLine(to: CGPoint(x: x1, y: cy + 13.5 - r))
            path.addQuadCurve(to: CGPoint(x: x1 - r, y: cy + 13.5), control: CGPoint(x: x1, y: cy + 13.5))
            path.addLine(to: CGPoint(x: x0 + r, y: cy + 12.5))
            path.addQuadCurve(to: CGPoint(x: x0, y: cy + 12.5 - r), control: CGPoint(x: x0, y: cy + 12.5))
            path.addLine(to: CGPoint(x: x0, y: cy - 12.5 + r))
            path.addQuadCurve(to: CGPoint(x: x0 + r, y: cy - 12.5), control: CGPoint(x: x0, y: cy - 12.5))
            path.closeSubpath()

        case .pointer, .select, .shape, .text:
            break
        }
        return path
    }

    private static func smoothstep(_ edge0: Float, _ edge1: Float, _ x: Float) -> Float {
        let t = min(max((x - edge0) / max(edge1 - edge0, 1e-6), 0), 1)
        return t * t * (3 - 2 * t)
    }

    /// 3-pass separable 1D prefix-sum variable-radius box blur producing a seamless Gaussian shadow
    /// whose blur radius grows smoothly from tip (`x = tipX`) to tail (`x = width`).
    private static func renderSprite(
        for tool: Tool,
        isDarkSurface: Bool,
        focusBucket: Int
    ) -> CGImage? {
        let scale: CGFloat = 2.0
        let logicalSize = ToolPointerShadowPhysics.spriteSize
        let width = Int(logicalSize.width * scale)   // 416
        let height = Int(logicalSize.height * scale) // 192
        let pixelCount = width * height

        // 1. Rasterize ONE single clean silhouette into an 8-bit grayscale mask.
        var grayBytes = [UInt8](repeating: 0, count: pixelCount)
        let graySpace = CGColorSpaceCreateDeviceGray()
        let maskRendered: Bool = grayBytes.withUnsafeMutableBytes { rawBuf in
            guard let baseAddress = rawBuf.baseAddress,
                  let maskCtx = CGContext(
                      data: baseAddress,
                      width: width,
                      height: height,
                      bitsPerComponent: 8,
                      bytesPerRow: width,
                      space: graySpace,
                      bitmapInfo: CGImageAlphaInfo.none.rawValue
                  ) else {
                return false
            }

            // Flip to top-left coordinate system matching iOS UIView & macOS isFlipped NSView.
            maskCtx.translateBy(x: 0, y: CGFloat(height))
            maskCtx.scaleBy(x: scale, y: -scale)
            maskCtx.setAllowsAntialiasing(true)
            maskCtx.addPath(makeSilhouettePath(for: tool))
            maskCtx.setFillColor(gray: 1.0, alpha: 1.0)
            maskCtx.fillPath()
            return true
        }
        guard maskRendered else { return nil }

        // 2. Convert mask to Float [0, 1] and precompute continuous per-column blur radius.
        var src = [Float](repeating: 0, count: pixelCount)
        var dst = [Float](repeating: 0, count: pixelCount)
        for i in 0..<pixelCount {
            src[i] = Float(grayBytes[i]) * (1.0 / 255.0)
        }

        let maxBucket = Float(max(ToolPointerShadowPhysics.focusBucketCount - 1, 1))
        let zNorm = Float(focusBucket) / maxBucket
        let tipRadius: Float = 2.0 + zNorm * 7.5
        let tailRadius: Float = 22.0 + zNorm * 10.0
        let tipXPx = Float(ToolPointerShadowPhysics.tipAnchorInSprite.x * scale)
        let spanPx = max(Float(width) - tipXPx, 1.0)

        var colRadii = [Int](repeating: 1, count: width)
        var colT = [Float](repeating: 0, count: width)
        for x in 0..<width {
            let t = min(max((Float(x) - tipXPx) / spanPx, 0), 1)
            colT[x] = t
            let r = tipRadius + (tailRadius - tipRadius) * powf(t, 1.35)
            colRadii[x] = max(1, Int(r.rounded()))
        }

        // 3. Apply 3 separable 1D prefix-sum box blur passes (converges smoothly to exact Gaussian).
        var hPrefix = [Float](repeating: 0, count: width + 1)
        var vPrefix = [Float](repeating: 0, count: height + 1)

        src.withUnsafeMutableBufferPointer { srcBuf in
            dst.withUnsafeMutableBufferPointer { dstBuf in
                hPrefix.withUnsafeMutableBufferPointer { hPref in
                    vPrefix.withUnsafeMutableBufferPointer { vPref in
                        for _ in 0..<3 {
                            // Horizontal pass
                            for y in 0..<height {
                                let rowOff = y * width
                                hPref[0] = 0
                                for x in 0..<width {
                                    hPref[x + 1] = hPref[x] + srcBuf[rowOff + x]
                                }
                                for x in 0..<width {
                                    let r = colRadii[x]
                                    let x0 = max(0, x - r)
                                    let x1 = min(width - 1, x + r)
                                    let invCount = 1.0 / Float(x1 - x0 + 1)
                                    dstBuf[rowOff + x] = (hPref[x1 + 1] - hPref[x0]) * invCount
                                }
                            }
                            // Vertical pass (using each column's continuous radius)
                            for x in 0..<width {
                                let r = colRadii[x]
                                vPref[0] = 0
                                for y in 0..<height {
                                    vPref[y + 1] = vPref[y] + dstBuf[y * width + x]
                                }
                                for y in 0..<height {
                                    let y0 = max(0, y - r)
                                    let y1 = min(height - 1, y + r)
                                    let invCount = 1.0 / Float(y1 - y0 + 1)
                                    srcBuf[y * width + x] = (vPref[y1 + 1] - vPref[y0]) * invCount
                                }
                            }
                        }
                    }
                }
            }
        }

        // 4. Apply single smooth monotonic tail fade + peak shadow alpha into pure black premultiplied RGBA.
        let baseAlpha: Float = isDarkSurface ? 0.56 : 0.34
        let peakAlpha = baseAlpha * (1.0 - zNorm * 0.22)
        var rgba = [UInt8](repeating: 0, count: pixelCount * 4)
        for y in 0..<height {
            let rowOff = y * width
            for x in 0..<width {
                let fade = 1.0 - smoothstep(0.45, 1.0, colT[x])
                let a = min(max(src[rowOff + x] * fade * peakAlpha, 0), 1)
                let byteA = UInt8((a * 255.0).rounded())
                rgba[(rowOff + x) * 4 + 3] = byteA
            }
        }

        let rgbSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        return rgba.withUnsafeMutableBytes { rawBuf -> CGImage? in
            guard let baseAddress = rawBuf.baseAddress,
                  let rgbaCtx = CGContext(
                      data: baseAddress,
                      width: width,
                      height: height,
                      bitsPerComponent: 8,
                      bytesPerRow: width * 4,
                      space: rgbSpace,
                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
                  ) else {
                return nil
            }
            return rgbaCtx.makeImage()
        }
    }
}

// MARK: - Single-Layer GPU-Composited CALayer Controller

@MainActor
final class ToolPointerShadowLayerController {
    let shadowLayer: CALayer = {
        let layer = CALayer()
        layer.bounds = CGRect(origin: .zero, size: ToolPointerShadowPhysics.spriteSize)
        layer.anchorPoint = ToolPointerShadowPhysics.layerAnchorPoint
        layer.contentsScale = 2.0
        layer.contentsGravity = .resize
        layer.isHidden = true
        return layer
    }()

    let tipDotLayer: CAShapeLayer = {
        let layer = CAShapeLayer()
        layer.isHidden = true
        return layer
    }()

    private var cachedTool: Tool?
    private var cachedDarkSurface: Bool?
    private var cachedFocusBucket: Int?

    func attach(to parentLayer: CALayer) {
        if shadowLayer.superlayer !== parentLayer {
            parentLayer.addSublayer(shadowLayer)
        }
        if tipDotLayer.superlayer !== parentLayer {
            parentLayer.addSublayer(tipDotLayer)
        }
    }

    func update(
        tipPoint: CGPoint,
        tool: Tool,
        isDarkSurface: Bool,
        azimuth: CGFloat,
        altitude: CGFloat,
        zOffset: CGFloat,
        nibPreviewColor: CGColor? = nil,
        nibPreviewDiameter: CGFloat? = nil,
        showNibDot: Bool = false
    ) {
        guard ToolPointerShadowPhysics.supportsShadow(for: tool) else {
            hide()
            return
        }

        let layout = ToolPointerShadowPhysics.computeLayout(
            tipPoint: tipPoint,
            azimuthAngle: azimuth,
            altitudeAngle: altitude,
            zOffset: zOffset
        )

        CATransaction.begin()
        CATransaction.setDisableActions(true)

        if cachedTool != tool || cachedDarkSurface != isDarkSurface || cachedFocusBucket != layout.focusBucket {
            shadowLayer.contents = ToolPointerShadowSpriteCache.shared.sprite(
                for: tool,
                isDarkSurface: isDarkSurface,
                focusBucket: layout.focusBucket
            )
            cachedTool = tool
            cachedDarkSurface = isDarkSurface
            cachedFocusBucket = layout.focusBucket
        }

        var tf = CATransform3DMakeRotation(layout.rotation, 0, 0, 1)
        tf = CATransform3DScale(tf, layout.scaleX, layout.scaleY, 1)
        shadowLayer.position = layout.position
        shadowLayer.transform = tf
        shadowLayer.opacity = layout.opacity
        shadowLayer.isHidden = false

        if showNibDot, tool != .eraser, let dotColor = nibPreviewColor {
            let diam = min(max(nibPreviewDiameter ?? 6, 4), 22)
            let box = CGRect(x: 0, y: 0, width: diam + 2, height: diam + 2)
            tipDotLayer.bounds = box
            tipDotLayer.position = tipPoint
            tipDotLayer.path = CGPath(ellipseIn: CGRect(x: 1, y: 1, width: diam, height: diam), transform: nil)
            tipDotLayer.fillColor = dotColor
            tipDotLayer.strokeColor = isDarkSurface
                ? CGColor(red: 1, green: 1, blue: 1, alpha: 0.45)
                : CGColor(red: 0, green: 0, blue: 0, alpha: 0.25)
            tipDotLayer.lineWidth = 0.75
            tipDotLayer.opacity = Float(max(0.45, 0.92 - min(max(zOffset, 0), 1) * 0.4))
            tipDotLayer.isHidden = false
        } else {
            tipDotLayer.isHidden = true
        }

        CATransaction.commit()
    }

    func hide() {
        guard !shadowLayer.isHidden || !tipDotLayer.isHidden else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        shadowLayer.isHidden = true
        tipDotLayer.isHidden = true
        CATransaction.commit()
    }
}
