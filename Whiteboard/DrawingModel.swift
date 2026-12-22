import Observation
import SwiftUI
import UniformTypeIdentifiers
#if os(macOS)
import AppKit
typealias PlatformImage = NSImage
#else
import UIKit
typealias PlatformImage = UIImage
#endif

nonisolated struct Stroke: Identifiable, Codable, Sendable {
    var id = UUID()
    var points: [CGPoint]
    let color: CodableColor
    let lineWidth: CGFloat
    let isEraser: Bool
    let presetIndex: Int
    let isCatmullRom: Bool
    let isSharpie: Bool
    let isHighlighter: Bool
    var zOrder: Int? = nil
    var groupId: UUID? = nil

    init(
        id: UUID = UUID(),
        points: [CGPoint],
        color: Color,
        lineWidth: CGFloat,
        isEraser: Bool,
        presetIndex: Int = -1,
        isCatmullRom: Bool = false,
        isSharpie: Bool = false,
        isHighlighter: Bool = false,
        zOrder: Int? = nil,
        groupId: UUID? = nil
    ) {
        self.id = id
        self.points = points
        self.color = CodableColor(color)
        self.lineWidth = lineWidth
        self.isEraser = isEraser
        self.presetIndex = presetIndex
        self.isCatmullRom = isCatmullRom
        self.isSharpie = isSharpie
        self.isHighlighter = isHighlighter
        self.zOrder = zOrder
        self.groupId = groupId
    }

    init(
        id: UUID = UUID(),
        points: [CGPoint],
        codableColor: CodableColor,
        lineWidth: CGFloat,
        isEraser: Bool,
        presetIndex: Int = -1,
        isCatmullRom: Bool = false,
        isSharpie: Bool = false,
        isHighlighter: Bool = false,
        zOrder: Int? = nil,
        groupId: UUID? = nil
    ) {
        self.id = id
        self.points = points
        self.color = codableColor
        self.lineWidth = lineWidth
        self.isEraser = isEraser
        self.presetIndex = presetIndex
        self.isCatmullRom = isCatmullRom
        self.isSharpie = isSharpie
        self.isHighlighter = isHighlighter
        self.zOrder = zOrder
        self.groupId = groupId
    }

    enum CodingKeys: String, CodingKey {
        case id, points, color, lineWidth, isEraser, presetIndex, isCatmullRom, isSharpie, isHighlighter, zOrder, groupId
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(UUID.self, forKey: .id)) ?? UUID()
        points = try c.decode([CGPoint].self, forKey: .points)
        color = try c.decode(CodableColor.self, forKey: .color)
        lineWidth = try c.decode(CGFloat.self, forKey: .lineWidth)
        isEraser = try c.decodeIfPresent(Bool.self, forKey: .isEraser) ?? false
        presetIndex = try c.decodeIfPresent(Int.self, forKey: .presetIndex) ?? -1
        isCatmullRom = try c.decodeIfPresent(Bool.self, forKey: .isCatmullRom) ?? false
        isSharpie = try c.decodeIfPresent(Bool.self, forKey: .isSharpie) ?? false
        isHighlighter = try c.decodeIfPresent(Bool.self, forKey: .isHighlighter) ?? false
        zOrder = try c.decodeIfPresent(Int.self, forKey: .zOrder)
        groupId = try? c.decodeIfPresent(UUID.self, forKey: .groupId)
    }

    var uiColor: Color { color.color }

    /// Layer translucency for no-overlap highlighter strokes (stored in `color.a` when < 0.95, else default 0.38).
    var highlighterOpacity: Double {
        let a = color.a
        if a >= 0.1 && a < 0.95 { return a }
        return HighlighterSettings.defaultOpacity
    }

    @MainActor
    func displayColor(for model: DrawingModel) -> Color {
        StrokeRenderer.resolveDisplayColor(
            for: self,
            penPresets: model.penPresets,
            sharpiePresets: model.sharpiePresets,
            highlighterPresets: model.highlighterPresets
        )
    }
}

nonisolated struct CodableColor: Codable, Equatable, Sendable {
    let r: Double
    let g: Double
    let b: Double
    let a: Double

    init(r: Double, g: Double, b: Double, a: Double) {
        self.r = r
        self.g = g
        self.b = b
        self.a = a
    }

    init(_ color: Color) {
        #if os(iOS)
        let c = UIColor(color)
        #else
        let c = NSColor(color).usingColorSpace(.sRGB) ?? NSColor.black
        #endif
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        c.getRed(&r, green: &g, blue: &b, alpha: &a)
        self.r = Double(r); self.g = Double(g); self.b = Double(b); self.a = Double(a)
    }

    var color: Color { Color(.sRGB, red: r, green: g, blue: b, opacity: a) }
}

nonisolated struct PlacedImage: Identifiable, Codable, Sendable {
    var id = UUID()
    var position: CodablePoint
    var size: CodablePoint  // stored as (width, height)
    let imageData: Data
    var rotation: Double    // radians, clockwise in canvas (y-down) coordinates
    var hasBorder: Bool = false
    var blurEdges: Bool = false
    var caption: String? = nil
    var zOrder: Int? = nil

    enum CodingKeys: String, CodingKey {
        case id, position, size, imageData, rotation, hasBorder, blurEdges, caption, zOrder
    }

    init(
        id: UUID = UUID(),
        position: CGPoint,
        size: CGSize,
        imageData: Data,
        rotation: Double = 0,
        hasBorder: Bool = false,
        blurEdges: Bool = false,
        caption: String? = nil,
        zOrder: Int? = nil
    ) {
        self.id = id
        self.position = CodablePoint(position)
        self.size = CodablePoint(CGPoint(x: size.width, y: size.height))
        self.imageData = imageData
        self.rotation = rotation
        self.hasBorder = hasBorder
        self.blurEdges = blurEdges
        let trimmed = caption?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.caption = (trimmed?.isEmpty == false) ? trimmed : nil
        self.zOrder = zOrder
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(UUID.self, forKey: .id)) ?? UUID()
        position = try c.decode(CodablePoint.self, forKey: .position)
        size = try c.decode(CodablePoint.self, forKey: .size)
        if let rawData = try? c.decode(Data.self, forKey: .imageData) {
            imageData = rawData
        } else if let str = try? c.decode(String.self, forKey: .imageData) {
            let b64: String
            if str.hasPrefix("data:"), let comma = str.firstIndex(of: ",") {
                b64 = String(str[str.index(after: comma)...])
            } else {
                b64 = str
            }
            imageData = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) ?? Data()
        } else {
            imageData = Data()
        }
        rotation = try c.decodeIfPresent(Double.self, forKey: .rotation) ?? 0
        hasBorder = try c.decodeIfPresent(Bool.self, forKey: .hasBorder) ?? false
        blurEdges = try c.decodeIfPresent(Bool.self, forKey: .blurEdges) ?? false
        let rawCaption = try c.decodeIfPresent(String.self, forKey: .caption)?.trimmingCharacters(in: .whitespacesAndNewlines)
        caption = (rawCaption?.isEmpty == false) ? rawCaption : nil
        zOrder = try c.decodeIfPresent(Int.self, forKey: .zOrder)
    }

    var cgPosition: CGPoint { position.cgPoint }
    var cgSize: CGSize { CGSize(width: size.cgPoint.x, height: size.cgPoint.y) }
    var cgRotation: CGFloat { CGFloat(rotation) }

    func withGeometry(
        id: UUID? = nil,
        position: CGPoint? = nil,
        size: CGSize? = nil,
        rotation: Double? = nil,
        zOrder: Int?? = nil
    ) -> PlacedImage {
        PlacedImage(
            id: id ?? self.id,
            position: position ?? self.cgPosition,
            size: size ?? self.cgSize,
            imageData: self.imageData,
            rotation: rotation ?? self.rotation,
            hasBorder: self.hasBorder,
            blurEdges: self.blurEdges,
            caption: self.caption,
            zOrder: zOrder ?? self.zOrder
        )
    }
    var cgCenter: CGPoint {
        CGPoint(x: cgPosition.x + cgSize.width / 2, y: cgPosition.y + cgSize.height / 2)
    }

    /// Returns the four corners [topLeft, topRight, bottomRight, bottomLeft] in canvas coordinates.
    func rotatedCorners() -> [CGPoint] {
        let rect = CGRect(origin: cgPosition, size: cgSize)
        let raw = [
            CGPoint(x: rect.minX, y: rect.minY),
            CGPoint(x: rect.maxX, y: rect.minY),
            CGPoint(x: rect.maxX, y: rect.maxY),
            CGPoint(x: rect.minX, y: rect.maxY),
        ]
        guard rotation != 0 else { return raw }
        let center = cgCenter
        let cosA = cos(cgRotation)
        let sinA = sin(cgRotation)
        return raw.map { p in
            let dx = p.x - center.x
            let dy = p.y - center.y
            return CGPoint(
                x: center.x + dx * cosA - dy * sinA,
                y: center.y + dx * sinA + dy * cosA
            )
        }
    }

    /// Axis-aligned bounding box enclosing the (possibly rotated) image in canvas coordinates.
    func rotatedBoundingBox() -> CGRect {
        guard rotation != 0 else {
            return CGRect(origin: cgPosition, size: cgSize)
        }
        let corners = rotatedCorners()
        guard let first = corners.first else { return CGRect(origin: cgPosition, size: cgSize) }
        var minX = first.x, maxX = first.x, minY = first.y, maxY = first.y
        for c in corners.dropFirst() {
            minX = min(minX, c.x)
            maxX = max(maxX, c.x)
            minY = min(minY, c.y)
            maxY = max(maxY, c.y)
        }
        return CGRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
    }

    /// Hit-tests a canvas-space point against the (possibly rotated) image rectangle.
    func containsPoint(_ point: CGPoint) -> Bool {
        guard rotation != 0 else {
            return CGRect(origin: cgPosition, size: cgSize).contains(point)
        }
        let center = cgCenter
        let dx = point.x - center.x
        let dy = point.y - center.y
        let cosA = cos(-cgRotation)
        let sinA = sin(-cgRotation)
        let lx = dx * cosA - dy * sinA
        let ly = dx * sinA + dy * cosA
        return abs(lx) <= cgSize.width / 2 && abs(ly) <= cgSize.height / 2
    }
}

nonisolated struct CodablePoint: Codable, Equatable, Sendable {
    let x: Double
    let y: Double
    init(_ p: CGPoint) { x = Double(p.x); y = Double(p.y) }
    var cgPoint: CGPoint { CGPoint(x: x, y: y) }

    enum CodingKeys: String, CodingKey { case x, y }

    init(from decoder: Decoder) throws {
        if let c = try? decoder.container(keyedBy: CodingKeys.self),
           let vx = try? c.decode(Double.self, forKey: .x),
           let vy = try? c.decode(Double.self, forKey: .y) {
            x = vx; y = vy
        } else if var unkeyed = try? decoder.unkeyedContainer(),
                  let vx = try? unkeyed.decode(Double.self),
                  let vy = try? unkeyed.decode(Double.self) {
            x = vx; y = vy
        } else {
            x = 0; y = 0
        }
    }
}

nonisolated enum ShapeKind: String, CaseIterable, Codable, Identifiable, Sendable {
    case rectangle
    case ellipse
    case triangle
    case diamond
    case line
    case arrow

    var id: String { rawValue }

    var title: String {
        switch self {
        case .rectangle: return "Rectangle"
        case .ellipse: return "Ellipse"
        case .triangle: return "Triangle"
        case .diamond: return "Diamond"
        case .line: return "Line"
        case .arrow: return "Arrow"
        }
    }

    var systemImage: String {
        switch self {
        case .rectangle: return "rectangle"
        case .ellipse: return "circle"
        case .triangle: return "triangle"
        case .diamond: return "diamond"
        case .line: return "line.diagonal"
        case .arrow: return "arrow.up.right"
        }
    }

    var isLineLike: Bool { self == .line || self == .arrow }
}

nonisolated enum ConnectorAnchor: String, CaseIterable, Codable, Identifiable, Sendable {
    case top
    case right
    case bottom
    case left
    case center

    var id: String { rawValue }

    static let edgeAnchors: [ConnectorAnchor] = [.top, .right, .bottom, .left]

    var outwardNormal: CGPoint {
        switch self {
        case .top: return CGPoint(x: 0, y: -1)
        case .right: return CGPoint(x: 1, y: 0)
        case .bottom: return CGPoint(x: 0, y: 1)
        case .left: return CGPoint(x: -1, y: 0)
        case .center: return .zero
        }
    }
}

nonisolated struct ConnectorBinding: Codable, Equatable, Sendable {
    var shapeId: UUID
    var anchor: ConnectorAnchor
}

nonisolated enum ConnectorStyle: String, CaseIterable, Codable, Identifiable, Sendable {
    case straight
    case curved
    case elbow

    var id: String { rawValue }

    var title: String {
        switch self {
        case .straight: return "Straight"
        case .curved: return "Curved"
        case .elbow: return "Elbow"
        }
    }

    var systemImage: String {
        switch self {
        case .straight: return "line.diagonal"
        case .curved: return "point.topleft.down.to.point.bottomright.curvepath"
        case .elbow: return "arrow.turn.down.right"
        }
    }
}

nonisolated enum ConnectorArrowhead: String, CaseIterable, Codable, Identifiable, Sendable {
    case none
    case arrow
    case filledArrow
    case dot
    case diamond

    var id: String { rawValue }

    var code: UInt8 {
        switch self {
        case .none: return 0
        case .arrow: return 1
        case .filledArrow: return 2
        case .dot: return 3
        case .diamond: return 4
        }
    }

    static func fromCode(_ code: UInt8) -> ConnectorArrowhead {
        switch code {
        case 1: return .arrow
        case 2: return .filledArrow
        case 3: return .dot
        case 4: return .diamond
        default: return .none
        }
    }

    var title: String {
        switch self {
        case .none: return "None"
        case .arrow: return "Open Arrow"
        case .filledArrow: return "Filled Arrow"
        case .dot: return "Dot"
        case .diamond: return "Diamond"
        }
    }

    var systemImage: String {
        switch self {
        case .none: return "minus"
        case .arrow: return "chevron.right"
        case .filledArrow: return "arrowtriangle.right.fill"
        case .dot: return "circle.fill"
        case .diamond: return "diamond.fill"
        }
    }

    var startSystemImage: String {
        switch self {
        case .none: return "minus"
        case .arrow: return "chevron.left"
        case .filledArrow: return "arrowtriangle.left.fill"
        case .dot: return "circle.fill"
        case .diamond: return "diamond.fill"
        }
    }

    var next: ConnectorArrowhead {
        let all = Self.allCases
        guard let idx = all.firstIndex(of: self) else { return .none }
        return all[(idx + 1) % all.count]
    }
}

nonisolated enum StrokeDashStyle: String, CaseIterable, Codable, Identifiable, Sendable {
    case solid
    case dashed
    case dotted

    var id: String { rawValue }

    var code: UInt8 {
        switch self {
        case .solid: return 0
        case .dashed: return 1
        case .dotted: return 2
        }
    }

    static func fromCode(_ code: UInt8) -> StrokeDashStyle {
        switch code {
        case 1: return .dashed
        case 2: return .dotted
        default: return .solid
        }
    }

    var title: String {
        switch self {
        case .solid: return "Solid"
        case .dashed: return "Dashed"
        case .dotted: return "Dotted"
        }
    }

    var systemImage: String {
        switch self {
        case .solid: return "minus"
        case .dashed: return "rectangle.dashed"
        case .dotted: return "ellipsis"
        }
    }

    var next: StrokeDashStyle {
        let all = Self.allCases
        guard let idx = all.firstIndex(of: self) else { return .solid }
        return all[(idx + 1) % all.count]
    }

    func dashLengths(lineWidth: CGFloat) -> [CGFloat] {
        switch self {
        case .solid:
            return []
        case .dashed:
            return [max(8, lineWidth * 3.2), max(6, lineWidth * 2.4)]
        case .dotted:
            return [max(1.5, lineWidth * 0.5), max(6, lineWidth * 2.5)]
        }
    }
}

nonisolated struct ConnectorSnapTarget: Equatable, Sendable {
    var shapeId: UUID
    var anchor: ConnectorAnchor
    var point: CGPoint
}

nonisolated struct QuickConnectHandle: Equatable, Sendable {
    var shapeId: UUID
    var anchor: ConnectorAnchor
    var anchorPoint: CGPoint
    var handlePoint: CGPoint
}

nonisolated struct CanvasShape: Identifiable, Codable, Equatable, Sendable {
    var id = UUID()
    var kind: ShapeKind
    var start: CodablePoint
    var end: CodablePoint
    var color: CodableColor
    var presetIndex: Int
    var lineWidth: CGFloat
    var isFilled: Bool
    var rotation: Double // radians, clockwise in canvas (y-down) coordinates (for 2D shapes)
    var connectorStyle: ConnectorStyle
    var startBinding: ConnectorBinding?
    var endBinding: ConnectorBinding?
    var startArrowhead: ConnectorArrowhead
    var endArrowhead: ConnectorArrowhead
    var strokeDash: StrokeDashStyle
    var label: String?
    var zOrder: Int? = nil
    var groupId: UUID? = nil

    enum CodingKeys: String, CodingKey {
        case id, kind, start, end, color, presetIndex, lineWidth, isFilled, rotation
        case connectorStyle, startBinding, endBinding
        case startArrowhead, endArrowhead, strokeDash, label, zOrder, groupId
    }

    init(
        id: UUID = UUID(),
        kind: ShapeKind,
        start: CGPoint,
        end: CGPoint,
        color: Color,
        presetIndex: Int = -1,
        lineWidth: CGFloat = 2.5,
        isFilled: Bool = false,
        rotation: Double = 0,
        connectorStyle: ConnectorStyle = .straight,
        startBinding: ConnectorBinding? = nil,
        endBinding: ConnectorBinding? = nil,
        startArrowhead: ConnectorArrowhead = .none,
        endArrowhead: ConnectorArrowhead? = nil,
        strokeDash: StrokeDashStyle = .solid,
        label: String? = nil,
        zOrder: Int? = nil,
        groupId: UUID? = nil
    ) {
        self.id = id
        self.kind = kind
        self.start = CodablePoint(start)
        self.end = CodablePoint(end)
        self.color = CodableColor(color)
        self.presetIndex = presetIndex
        self.lineWidth = lineWidth
        self.isFilled = isFilled
        self.rotation = rotation
        self.connectorStyle = connectorStyle
        self.startBinding = startBinding
        self.endBinding = endBinding
        self.startArrowhead = startArrowhead
        self.endArrowhead = endArrowhead ?? (kind == .arrow ? .arrow : .none)
        self.strokeDash = strokeDash
        let trimmedLabel = label?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.label = (trimmedLabel?.isEmpty == false) ? trimmedLabel : nil
        self.zOrder = zOrder
        self.groupId = groupId
    }

    init(
        id: UUID = UUID(),
        kind: ShapeKind,
        start: CGPoint,
        end: CGPoint,
        codableColor: CodableColor,
        presetIndex: Int = -1,
        lineWidth: CGFloat = 2.5,
        isFilled: Bool = false,
        rotation: Double = 0,
        connectorStyle: ConnectorStyle = .straight,
        startBinding: ConnectorBinding? = nil,
        endBinding: ConnectorBinding? = nil,
        startArrowhead: ConnectorArrowhead = .none,
        endArrowhead: ConnectorArrowhead? = nil,
        strokeDash: StrokeDashStyle = .solid,
        label: String? = nil,
        zOrder: Int? = nil,
        groupId: UUID? = nil
    ) {
        self.id = id
        self.kind = kind
        self.start = CodablePoint(start)
        self.end = CodablePoint(end)
        self.color = codableColor
        self.presetIndex = presetIndex
        self.lineWidth = lineWidth
        self.isFilled = isFilled
        self.rotation = rotation
        self.connectorStyle = connectorStyle
        self.startBinding = startBinding
        self.endBinding = endBinding
        self.startArrowhead = startArrowhead
        self.endArrowhead = endArrowhead ?? (kind == .arrow ? .arrow : .none)
        self.strokeDash = strokeDash
        let trimmedLabel = label?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.label = (trimmedLabel?.isEmpty == false) ? trimmedLabel : nil
        self.zOrder = zOrder
        self.groupId = groupId
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(UUID.self, forKey: .id)) ?? UUID()
        kind = try c.decode(ShapeKind.self, forKey: .kind)
        start = try c.decode(CodablePoint.self, forKey: .start)
        end = try c.decode(CodablePoint.self, forKey: .end)
        color = try c.decode(CodableColor.self, forKey: .color)
        presetIndex = try c.decodeIfPresent(Int.self, forKey: .presetIndex) ?? -1
        lineWidth = try c.decodeIfPresent(CGFloat.self, forKey: .lineWidth) ?? 2.5
        isFilled = try c.decodeIfPresent(Bool.self, forKey: .isFilled) ?? false
        rotation = try c.decodeIfPresent(Double.self, forKey: .rotation) ?? 0
        connectorStyle = try c.decodeIfPresent(ConnectorStyle.self, forKey: .connectorStyle) ?? .straight
        startBinding = try c.decodeIfPresent(ConnectorBinding.self, forKey: .startBinding)
        endBinding = try c.decodeIfPresent(ConnectorBinding.self, forKey: .endBinding)
        startArrowhead = try c.decodeIfPresent(ConnectorArrowhead.self, forKey: .startArrowhead) ?? .none
        endArrowhead = try c.decodeIfPresent(ConnectorArrowhead.self, forKey: .endArrowhead) ?? (kind == .arrow ? .arrow : .none)
        strokeDash = try c.decodeIfPresent(StrokeDashStyle.self, forKey: .strokeDash) ?? .solid
        let rawLabel = try c.decodeIfPresent(String.self, forKey: .label)?.trimmingCharacters(in: .whitespacesAndNewlines)
        label = (rawLabel?.isEmpty == false) ? rawLabel : nil
        zOrder = try c.decodeIfPresent(Int.self, forKey: .zOrder)
        groupId = try? c.decodeIfPresent(UUID.self, forKey: .groupId)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(kind, forKey: .kind)
        try c.encode(start, forKey: .start)
        try c.encode(end, forKey: .end)
        try c.encode(color, forKey: .color)
        try c.encode(presetIndex, forKey: .presetIndex)
        try c.encode(lineWidth, forKey: .lineWidth)
        try c.encode(isFilled, forKey: .isFilled)
        try c.encode(rotation, forKey: .rotation)
        if connectorStyle != .straight {
            try c.encode(connectorStyle, forKey: .connectorStyle)
        }
        try c.encodeIfPresent(startBinding, forKey: .startBinding)
        try c.encodeIfPresent(endBinding, forKey: .endBinding)
        if startArrowhead != .none {
            try c.encode(startArrowhead, forKey: .startArrowhead)
        }
        let defaultEnd: ConnectorArrowhead = kind == .arrow ? .arrow : .none
        if endArrowhead != defaultEnd {
            try c.encode(endArrowhead, forKey: .endArrowhead)
        }
        if strokeDash != .solid {
            try c.encode(strokeDash, forKey: .strokeDash)
        }
        if let trimmedLabel = label?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmedLabel.isEmpty {
            try c.encode(trimmedLabel, forKey: .label)
        }
        try c.encodeIfPresent(zOrder, forKey: .zOrder)
        try c.encodeIfPresent(groupId, forKey: .groupId)
    }

    var uiColor: Color { color.color }
    var cgStart: CGPoint { start.cgPoint }
    var cgEnd: CGPoint { end.cgPoint }
    var cgRotation: CGFloat { CGFloat(rotation) }

    @MainActor
    func displayColor(for model: DrawingModel) -> Color {
        StrokeRenderer.resolveShapeColor(for: self, shapePresets: model.shapePresets)
    }

    var rect: CGRect {
        let minX = min(start.x, end.x)
        let minY = min(start.y, end.y)
        return CGRect(
            x: minX,
            y: minY,
            width: abs(end.x - start.x),
            height: abs(end.y - start.y)
        )
    }

    var cgCenter: CGPoint {
        CGPoint(x: (start.x + end.x) / 2, y: (start.y + end.y) / 2)
    }

    /// World-space anchor position on a 2D shape (respecting rotation and shape geometry).
    func anchorPoint(for anchor: ConnectorAnchor) -> CGPoint {
        let r = rect
        let local: CGPoint
        switch anchor {
        case .top:
            local = CGPoint(x: r.midX, y: r.minY)
        case .right:
            if kind == .triangle {
                local = CGPoint(x: r.midX + r.width * 0.25, y: r.midY)
            } else {
                local = CGPoint(x: r.maxX, y: r.midY)
            }
        case .bottom:
            local = CGPoint(x: r.midX, y: r.maxY)
        case .left:
            if kind == .triangle {
                local = CGPoint(x: r.midX - r.width * 0.25, y: r.midY)
            } else {
                local = CGPoint(x: r.minX, y: r.midY)
            }
        case .center:
            local = CGPoint(x: r.midX, y: r.midY)
        }
        guard rotation != 0 else { return local }
        return GeometryEngine.rotatePoint(local, around: cgCenter, by: cgRotation)
    }

    /// Outward unit normal vector for an edge anchor, rotated by the shape's rotation.
    func anchorOutwardNormal(for anchor: ConnectorAnchor) -> CGPoint {
        let base = anchor.outwardNormal
        guard rotation != 0, base != .zero else { return base }
        let c = cos(cgRotation)
        let s = sin(cgRotation)
        return CGPoint(x: base.x * c - base.y * s, y: base.x * s + base.y * c)
    }

    /// Four quick-connect handle positions offset slightly outside the 4 edge anchors.
    func quickConnectHandles(scale: CGFloat) -> [QuickConnectHandle] {
        guard !kind.isLineLike else { return [] }
        let offsetDist = 18 / max(scale, 0.25)
        return ConnectorAnchor.edgeAnchors.map { anchor in
            let ap = anchorPoint(for: anchor)
            let n = anchorOutwardNormal(for: anchor)
            let hp = CGPoint(x: ap.x + n.x * offsetDist, y: ap.y + n.y * offsetDist)
            return QuickConnectHandle(shapeId: id, anchor: anchor, anchorPoint: ap, handlePoint: hp)
        }
    }

    /// Resolves start and end outward cardinal normals for curved/elbow connector routing.
    private func resolvedConnectorNormals() -> (startNormal: CGPoint, endNormal: CGPoint) {
        let dx = cgEnd.x - cgStart.x
        let dy = cgEnd.y - cgStart.y
        let defaultStart: CGPoint = abs(dx) >= abs(dy)
            ? CGPoint(x: dx >= 0 ? 1 : -1, y: 0)
            : CGPoint(x: 0, y: dy >= 0 ? 1 : -1)
        let defaultEnd = CGPoint(x: -defaultStart.x, y: -defaultStart.y)

        let n1: CGPoint
        if let sb = startBinding, sb.anchor != .center {
            n1 = sb.anchor.outwardNormal
        } else {
            n1 = defaultStart
        }

        let n2: CGPoint
        if let eb = endBinding, eb.anchor != .center {
            n2 = eb.anchor.outwardNormal
        } else {
            n2 = defaultEnd
        }
        return (n1, n2)
    }

    /// Cubic Bézier control points (cp1, cp2) for `.curved` connector style.
    func connectorCubicControlPoints() -> (CGPoint, CGPoint) {
        let p0 = cgStart
        let p3 = cgEnd
        let dist = hypot(p3.x - p0.x, p3.y - p0.y)
        let handle = dist < 24 ? dist * 0.45 : min(max(dist * 0.42, 36), 220)
        let (n1, n2) = resolvedConnectorNormals()
        let cp1 = CGPoint(x: p0.x + n1.x * handle, y: p0.y + n1.y * handle)
        let cp2 = CGPoint(x: p3.x + n2.x * handle, y: p3.y + n2.y * handle)
        return (cp1, cp2)
    }

    /// Orthogonal polyline waypoints for `.elbow` connector style.
    func connectorElbowPoints() -> [CGPoint] {
        let s = cgStart
        let e = cgEnd
        let dx = e.x - s.x
        let dy = e.y - s.y
        let dist = hypot(dx, dy)
        guard dist > 2 else { return [s, e] }

        let (n1, n2) = resolvedConnectorNormals()
        let stub = min(28, max(12, dist * 0.22))
        let s1 = CGPoint(x: s.x + n1.x * stub, y: s.y + n1.y * stub)
        let e1 = CGPoint(x: e.x + n2.x * stub, y: e.y + n2.y * stub)

        let n1Horiz = abs(n1.x) > 0.5
        let n2Horiz = abs(n2.x) > 0.5

        var raw: [CGPoint] = [s]
        if n1Horiz && n2Horiz {
            // Both horizontal
            let sameDir = (n1.x * n2.x) > 0
            if !sameDir && (e1.x - s1.x) * n1.x >= 0 {
                // Clean 3-segment Z-bend
                let midX = (s1.x + e1.x) / 2
                raw.append(CGPoint(x: midX, y: s.y))
                raw.append(CGPoint(x: midX, y: e.y))
            } else {
                // U-bend or wrap-around
                let outerX = n1.x > 0 ? max(s1.x, e1.x) : min(s1.x, e1.x)
                if sameDir {
                    raw.append(CGPoint(x: outerX, y: s.y))
                    raw.append(CGPoint(x: outerX, y: e.y))
                } else {
                    let midY = abs(e.y - s.y) < 36 ? (s.y - 44) : (s.y + e.y) / 2
                    raw.append(s1)
                    raw.append(CGPoint(x: s1.x, y: midY))
                    raw.append(CGPoint(x: e1.x, y: midY))
                    raw.append(e1)
                }
            }
        } else if !n1Horiz && !n2Horiz {
            // Both vertical
            let sameDir = (n1.y * n2.y) > 0
            if !sameDir && (e1.y - s1.y) * n1.y >= 0 {
                let midY = (s1.y + e1.y) / 2
                raw.append(CGPoint(x: s.x, y: midY))
                raw.append(CGPoint(x: e.x, y: midY))
            } else {
                let outerY = n1.y > 0 ? max(s1.y, e1.y) : min(s1.y, e1.y)
                if sameDir {
                    raw.append(CGPoint(x: s.x, y: outerY))
                    raw.append(CGPoint(x: e.x, y: outerY))
                } else {
                    let midX = abs(e.x - s.x) < 36 ? (s.x + 44) : (s.x + e.x) / 2
                    raw.append(s1)
                    raw.append(CGPoint(x: midX, y: s1.y))
                    raw.append(CGPoint(x: midX, y: e1.y))
                    raw.append(e1)
                }
            }
        } else if n1Horiz {
            // n1 horizontal, n2 vertical
            let corner = CGPoint(x: e.x, y: s.y)
            let okStart = (corner.x - s.x) * n1.x >= stub * 0.5
            let okEnd = (corner.y - e.y) * n2.y >= stub * 0.5
            if okStart && okEnd {
                raw.append(corner)
            } else {
                raw.append(s1)
                raw.append(CGPoint(x: s1.x, y: e1.y))
                raw.append(e1)
            }
        } else {
            // n1 vertical, n2 horizontal
            let corner = CGPoint(x: s.x, y: e.y)
            let okStart = (corner.y - s.y) * n1.y >= stub * 0.5
            let okEnd = (corner.x - e.x) * n2.x >= stub * 0.5
            if okStart && okEnd {
                raw.append(corner)
            } else {
                raw.append(s1)
                raw.append(CGPoint(x: e1.x, y: s1.y))
                raw.append(e1)
            }
        }
        raw.append(e)

        // Collapse duplicate / zero-length consecutive points
        var cleaned: [CGPoint] = []
        for pt in raw {
            if let last = cleaned.last, hypot(pt.x - last.x, pt.y - last.y) < 0.5 { continue }
            cleaned.append(pt)
        }
        return cleaned.count >= 2 ? cleaned : [s, e]
    }

    /// Sampled polyline approximation of any line/arrow connector (used for hit-testing & bounds).
    func connectorSampledPoints() -> [CGPoint] {
        switch connectorStyle {
        case .straight:
            return [cgStart, cgEnd]
        case .elbow:
            return connectorElbowPoints()
        case .curved:
            let p0 = cgStart
            let p3 = cgEnd
            let (p1, p2) = connectorCubicControlPoints()
            let steps = 24
            var pts: [CGPoint] = []
            pts.reserveCapacity(steps + 1)
            for i in 0...steps {
                let t = CGFloat(i) / CGFloat(steps)
                let mt = 1 - t
                let x = mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x
                let y = mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y
                pts.append(CGPoint(x: x, y: y))
            }
            return pts
        }
    }

    /// Midpoint along a line/arrow connector path (straight midpoint, Bézier t=0.5, or exact elbow arc-length midpoint).
    func connectorMidpoint() -> CGPoint {
        switch connectorStyle {
        case .straight:
            return CGPoint(x: (cgStart.x + cgEnd.x) / 2, y: (cgStart.y + cgEnd.y) / 2)
        case .curved:
            let p0 = cgStart
            let p3 = cgEnd
            let (p1, p2) = connectorCubicControlPoints()
            return CGPoint(
                x: 0.125 * p0.x + 0.375 * p1.x + 0.375 * p2.x + 0.125 * p3.x,
                y: 0.125 * p0.y + 0.375 * p1.y + 0.375 * p2.y + 0.125 * p3.y
            )
        case .elbow:
            let pts = connectorElbowPoints()
            guard pts.count >= 2 else {
                return CGPoint(x: (cgStart.x + cgEnd.x) / 2, y: (cgStart.y + cgEnd.y) / 2)
            }
            var totalLen: CGFloat = 0
            var segLens: [CGFloat] = []
            segLens.reserveCapacity(pts.count - 1)
            for i in 0..<(pts.count - 1) {
                let d = hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y)
                segLens.append(d)
                totalLen += d
            }
            guard totalLen > 0.001 else { return pts[0] }
            let half = totalLen * 0.5
            var acc: CGFloat = 0
            for i in 0..<segLens.count {
                let d = segLens[i]
                if acc + d >= half {
                    let frac = d > 0.001 ? (half - acc) / d : 0
                    return CGPoint(
                        x: pts[i].x + (pts[i + 1].x - pts[i].x) * frac,
                        y: pts[i].y + (pts[i + 1].y - pts[i].y) * frac
                    )
                }
                acc += d
            }
            return pts[pts.count / 2]
        }
    }

    /// Anchor point where the shape's optional label is centered.
    func labelAnchorPoint() -> CGPoint {
        kind.isLineLike ? connectorMidpoint() : cgCenter
    }

    /// Four corners [TL, TR, BR, BL] for 2D shapes, or [start, end] for line/arrow.
    func rotatedCorners() -> [CGPoint] {
        if kind.isLineLike {
            return [cgStart, cgEnd]
        }
        let r = rect
        let raw = [
            CGPoint(x: r.minX, y: r.minY),
            CGPoint(x: r.maxX, y: r.minY),
            CGPoint(x: r.maxX, y: r.maxY),
            CGPoint(x: r.minX, y: r.maxY),
        ]
        guard rotation != 0 else { return raw }
        let center = cgCenter
        return raw.map { GeometryEngine.rotatePoint($0, around: center, by: cgRotation) }
    }

    func rotatedBoundingBox() -> CGRect {
        let hasAnyArrow = kind.isLineLike && (startArrowhead != .none || endArrowhead != .none)
        let pad = lineWidth / 2 + (hasAnyArrow ? max(10, lineWidth * 3.5) : 2)
        if kind.isLineLike {
            let pts = connectorSampledPoints()
            guard let first = pts.first else { return rect }
            var minX = first.x, maxX = first.x, minY = first.y, maxY = first.y
            for p in pts.dropFirst() {
                minX = min(minX, p.x); maxX = max(maxX, p.x)
                minY = min(minY, p.y); maxY = max(maxY, p.y)
            }
            var box = CGRect(x: minX - pad, y: minY - pad, width: max(1, (maxX - minX) + pad * 2), height: max(1, (maxY - minY) + pad * 2))
            if let lbl = label, !lbl.isEmpty {
                let mid = connectorMidpoint()
                let estW = min(240, max(48, CGFloat(lbl.count) * 8.5 + 16))
                let lblBox = CGRect(x: mid.x - estW / 2, y: mid.y - 18, width: estW, height: 36)
                box = box.union(lblBox)
            }
            return box
        }
        let corners = rotatedCorners()
        guard let first = corners.first else { return rect }
        var minX = first.x, maxX = first.x, minY = first.y, maxY = first.y
        for c in corners.dropFirst() {
            minX = min(minX, c.x); maxX = max(maxX, c.x)
            minY = min(minY, c.y); maxY = max(maxY, c.y)
        }
        return CGRect(x: minX - pad, y: minY - pad, width: (maxX - minX) + pad * 2, height: (maxY - minY) + pad * 2)
    }

    /// Returns tangent reference points `(startFrom, endFrom)` so start/end arrowheads align with the shaft.
    func connectorEndTangents() -> (startFrom: CGPoint, endFrom: CGPoint) {
        switch connectorStyle {
        case .straight:
            return (cgEnd, cgStart)
        case .curved:
            let (cp1, cp2) = connectorCubicControlPoints()
            let startFrom = hypot(cgStart.x - cp1.x, cgStart.y - cp1.y) > 0.5 ? cp1 : cgEnd
            let endFrom = hypot(cgEnd.x - cp2.x, cgEnd.y - cp2.y) > 0.5 ? cp2 : cgStart
            return (startFrom, endFrom)
        case .elbow:
            let pts = connectorElbowPoints()
            if pts.count >= 2 {
                return (pts[1], pts[pts.count - 2])
            }
            return (cgEnd, cgStart)
        }
    }

    /// Builds just the connector shaft (without arrowheads) or the rotated 2D shape outline.
    func makeShaftCGPath() -> CGPath {
        if kind.isLineLike {
            let path = CGMutablePath()
            switch connectorStyle {
            case .straight:
                path.move(to: cgStart)
                path.addLine(to: cgEnd)
            case .curved:
                let (cp1, cp2) = connectorCubicControlPoints()
                path.move(to: cgStart)
                path.addCurve(to: cgEnd, control1: cp1, control2: cp2)
            case .elbow:
                let pts = connectorElbowPoints()
                if pts.count >= 2 {
                    path.move(to: pts[0])
                    if pts.count == 2 {
                        path.addLine(to: pts[1])
                    } else {
                        for i in 1..<(pts.count - 1) {
                            let prev = pts[i - 1]
                            let curr = pts[i]
                            let next = pts[i + 1]
                            let d1 = hypot(curr.x - prev.x, curr.y - prev.y)
                            let d2 = hypot(next.x - curr.x, next.y - curr.y)
                            let radius = min(10, d1 * 0.45, d2 * 0.45)
                            if radius > 1 {
                                path.addArc(tangent1End: curr, tangent2End: next, radius: radius)
                            } else {
                                path.addLine(to: curr)
                            }
                        }
                        path.addLine(to: pts[pts.count - 1])
                    }
                }
            }
            return path
        }

        let r = rect
        let local = CGMutablePath()
        switch kind {
        case .rectangle:
            local.addRect(r)
        case .ellipse:
            local.addEllipse(in: r)
        case .triangle:
            local.move(to: CGPoint(x: r.midX, y: r.minY))
            local.addLine(to: CGPoint(x: r.maxX, y: r.maxY))
            local.addLine(to: CGPoint(x: r.minX, y: r.maxY))
            local.closeSubpath()
        case .diamond:
            local.move(to: CGPoint(x: r.midX, y: r.minY))
            local.addLine(to: CGPoint(x: r.maxX, y: r.midY))
            local.addLine(to: CGPoint(x: r.midX, y: r.maxY))
            local.addLine(to: CGPoint(x: r.minX, y: r.midY))
            local.closeSubpath()
        case .line, .arrow:
            break
        }

        if rotation != 0 {
            let c = cgCenter
            var t = CGAffineTransform(translationX: c.x, y: c.y)
                .rotated(by: cgRotation)
                .translatedBy(x: -c.x, y: -c.y)
            return local.copy(using: &t) ?? local
        }
        return local
    }

    /// Builds separate stroked (open `.arrow`) and filled (`.filledArrow`, `.dot`, `.diamond`) arrowhead paths for both endpoints.
    func makeArrowheadPaths() -> (stroked: CGPath, filled: CGPath) {
        let stroked = CGMutablePath()
        let filled = CGMutablePath()
        guard kind.isLineLike else { return (stroked, filled) }
        guard startArrowhead != .none || endArrowhead != .none else { return (stroked, filled) }

        let totalLen = hypot(cgEnd.x - cgStart.x, cgEnd.y - cgStart.y)
        guard totalLen > 1 else { return (stroked, filled) }
        let (startFrom, endFrom) = connectorEndTangents()

        func appendHead(_ head: ConnectorArrowhead, tip: CGPoint, from: CGPoint) {
            guard head != .none else { return }
            let dx = tip.x - from.x
            let dy = tip.y - from.y
            let segLen = hypot(dx, dy)
            guard segLen > 0.5 else { return }
            let headLen = min(max(12, lineWidth * 4.5), totalLen * 0.45)
            let angle = atan2(dy, dx)
            let spread: CGFloat = .pi / 6
            switch head {
            case .none:
                break
            case .arrow:
                let left = CGPoint(x: tip.x - headLen * cos(angle - spread), y: tip.y - headLen * sin(angle - spread))
                let right = CGPoint(x: tip.x - headLen * cos(angle + spread), y: tip.y - headLen * sin(angle + spread))
                stroked.move(to: left)
                stroked.addLine(to: tip)
                stroked.addLine(to: right)
            case .filledArrow:
                let left = CGPoint(x: tip.x - headLen * cos(angle - spread), y: tip.y - headLen * sin(angle - spread))
                let right = CGPoint(x: tip.x - headLen * cos(angle + spread), y: tip.y - headLen * sin(angle + spread))
                filled.move(to: tip)
                filled.addLine(to: left)
                filled.addLine(to: right)
                filled.closeSubpath()
            case .dot:
                let r = min(max(4.0, lineWidth * 1.6), totalLen * 0.25)
                filled.addEllipse(in: CGRect(x: tip.x - r, y: tip.y - r, width: r * 2, height: r * 2))
            case .diamond:
                let dLen = headLen * 1.05
                let dHalfW = headLen * 0.36
                let ux = cos(angle)
                let uy = sin(angle)
                let px = -uy
                let py = ux
                let v0 = tip
                let v1 = CGPoint(x: tip.x - ux * (dLen * 0.5) + px * dHalfW, y: tip.y - uy * (dLen * 0.5) + py * dHalfW)
                let v2 = CGPoint(x: tip.x - ux * dLen, y: tip.y - uy * dLen)
                let v3 = CGPoint(x: tip.x - ux * (dLen * 0.5) - px * dHalfW, y: tip.y - uy * (dLen * 0.5) - py * dHalfW)
                filled.move(to: v0)
                filled.addLine(to: v1)
                filled.addLine(to: v2)
                filled.addLine(to: v3)
                filled.closeSubpath()
            }
        }

        appendHead(startArrowhead, tip: cgStart, from: startFrom)
        appendHead(endArrowhead, tip: cgEnd, from: endFrom)
        return (stroked, filled)
    }

    /// Builds a combined `CGPath` in canvas coordinates (including rotation for 2D shapes and shaft + arrowheads for connectors).
    func makeCGPath() -> CGPath {
        let shaft = makeShaftCGPath()
        guard kind.isLineLike else { return shaft }
        let heads = makeArrowheadPaths()
        guard !heads.stroked.isEmpty || !heads.filled.isEmpty else { return shaft }
        let combined = shaft.mutableCopy() ?? CGMutablePath()
        if !heads.stroked.isEmpty {
            combined.addPath(heads.stroked)
        }
        if !heads.filled.isEmpty {
            combined.addPath(heads.filled)
        }
        return combined
    }

    func containsPoint(_ point: CGPoint, tolerance: CGFloat = 10) -> Bool {
        let tol = max(tolerance, lineWidth / 2 + 6)
        if kind.isLineLike {
            let tolSq = tol * tol
            let pts = connectorSampledPoints()
            guard pts.count >= 2 else { return false }
            for i in 0..<(pts.count - 1) {
                if GeometryEngine.pointSegmentDistanceSquared(point, pts[i], pts[i + 1]) <= tolSq {
                    return true
                }
            }
            return false
        }
        let localPt = rotation != 0 ? GeometryEngine.rotatePoint(point, around: cgCenter, by: -cgRotation) : point
        let r = rect
        guard r.width >= 1, r.height >= 1 else { return false }

        switch kind {
        case .rectangle:
            let outer = r.insetBy(dx: -tol, dy: -tol)
            guard outer.contains(localPt) else { return false }
            if isFilled { return true }
            let inner = r.insetBy(dx: tol, dy: tol)
            return inner.isEmpty || !inner.contains(localPt)
        case .ellipse:
            let rx = max(r.width / 2, 1)
            let ry = max(r.height / 2, 1)
            let nx = (localPt.x - r.midX) / (rx + tol)
            let ny = (localPt.y - r.midY) / (ry + tol)
            if nx * nx + ny * ny > 1 { return false }
            if isFilled { return true }
            let irx = max(rx - tol, 0)
            let iry = max(ry - tol, 0)
            if irx <= 1 || iry <= 1 { return true }
            let inx = (localPt.x - r.midX) / irx
            let iny = (localPt.y - r.midY) / iry
            return inx * inx + iny * iny >= 1
        case .triangle:
            let poly = [
                CGPoint(x: r.midX, y: r.minY),
                CGPoint(x: r.maxX, y: r.maxY),
                CGPoint(x: r.minX, y: r.maxY),
            ]
            if isFilled && GeometryEngine.pointInPolygon(localPt, poly) { return true }
            return Self.pointNearPolygonEdges(localPt, poly, tolSq: tol * tol)
        case .diamond:
            let poly = [
                CGPoint(x: r.midX, y: r.minY),
                CGPoint(x: r.maxX, y: r.midY),
                CGPoint(x: r.midX, y: r.maxY),
                CGPoint(x: r.minX, y: r.midY),
            ]
            if isFilled && GeometryEngine.pointInPolygon(localPt, poly) { return true }
            return Self.pointNearPolygonEdges(localPt, poly, tolSq: tol * tol)
        case .line, .arrow:
            return false
        }
    }

    /// Returns whether `point` lies near the perimeter/outline of this shape (ignoring `isFilled`).
    func outlineContainsPoint(_ point: CGPoint, tolerance: CGFloat = 10) -> Bool {
        var outlineCopy = self
        outlineCopy.isFilled = false
        return outlineCopy.containsPoint(point, tolerance: tolerance)
    }

    /// Returns whether `point` lies inside the 2D shape's interior (regardless of fill).
    func containsInteriorPoint(_ point: CGPoint, padding: CGFloat = 0) -> Bool {
        guard !kind.isLineLike else { return false }
        let localPt = rotation != 0 ? GeometryEngine.rotatePoint(point, around: cgCenter, by: -cgRotation) : point
        let r = rect.insetBy(dx: -padding, dy: -padding)
        guard r.width >= 1, r.height >= 1 else { return false }
        switch kind {
        case .rectangle:
            return r.contains(localPt)
        case .ellipse:
            let rx = max(r.width / 2, 1)
            let ry = max(r.height / 2, 1)
            let nx = (localPt.x - r.midX) / rx
            let ny = (localPt.y - r.midY) / ry
            return nx * nx + ny * ny <= 1
        case .triangle:
            let poly = [
                CGPoint(x: r.midX, y: r.minY),
                CGPoint(x: r.maxX, y: r.maxY),
                CGPoint(x: r.minX, y: r.maxY),
            ]
            return GeometryEngine.pointInPolygon(localPt, poly)
        case .diamond:
            let poly = [
                CGPoint(x: r.midX, y: r.minY),
                CGPoint(x: r.maxX, y: r.midY),
                CGPoint(x: r.midX, y: r.maxY),
                CGPoint(x: r.minX, y: r.midY),
            ]
            return GeometryEngine.pointInPolygon(localPt, poly)
        case .line, .arrow:
            return false
        }
    }

    private static func pointNearPolygonEdges(_ p: CGPoint, _ poly: [CGPoint], tolSq: CGFloat) -> Bool {
        for i in 0..<poly.count {
            let a = poly[i]
            let b = poly[(i + 1) % poly.count]
            if GeometryEngine.pointSegmentDistanceSquared(p, a, b) <= tolSq { return true }
        }
        return false
    }
}

nonisolated struct TextLabel: Identifiable, Codable, Equatable, Sendable {
    var id = UUID()
    var text: String
    var position: CodablePoint
    var fontSize: CGFloat
    var color: CodableColor
    var presetIndex: Int
    var isBold: Bool
    var rotation: Double // radians, clockwise in canvas (y-down) coordinates
    var zOrder: Int? = nil

    enum CodingKeys: String, CodingKey {
        case id, text, position, fontSize, color, presetIndex, isBold, rotation, zOrder
    }

    init(
        id: UUID = UUID(),
        text: String,
        position: CGPoint,
        fontSize: CGFloat = 22,
        color: Color,
        presetIndex: Int = -1,
        isBold: Bool = false,
        rotation: Double = 0,
        zOrder: Int? = nil
    ) {
        self.id = id
        self.text = text
        self.position = CodablePoint(position)
        self.fontSize = fontSize
        self.color = CodableColor(color)
        self.presetIndex = presetIndex
        self.isBold = isBold
        self.rotation = rotation
        self.zOrder = zOrder
    }

    init(
        id: UUID = UUID(),
        text: String,
        position: CGPoint,
        fontSize: CGFloat = 22,
        codableColor: CodableColor,
        presetIndex: Int = -1,
        isBold: Bool = false,
        rotation: Double = 0,
        zOrder: Int? = nil
    ) {
        self.id = id
        self.text = text
        self.position = CodablePoint(position)
        self.fontSize = fontSize
        self.color = codableColor
        self.presetIndex = presetIndex
        self.isBold = isBold
        self.rotation = rotation
        self.zOrder = zOrder
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(UUID.self, forKey: .id)) ?? UUID()
        text = try c.decode(String.self, forKey: .text)
        position = try c.decode(CodablePoint.self, forKey: .position)
        fontSize = try c.decodeIfPresent(CGFloat.self, forKey: .fontSize) ?? 22
        color = try c.decode(CodableColor.self, forKey: .color)
        presetIndex = try c.decodeIfPresent(Int.self, forKey: .presetIndex) ?? -1
        isBold = try c.decodeIfPresent(Bool.self, forKey: .isBold) ?? false
        rotation = try c.decodeIfPresent(Double.self, forKey: .rotation) ?? 0
        zOrder = try c.decodeIfPresent(Int.self, forKey: .zOrder)
    }

    var uiColor: Color { color.color }
    var cgPosition: CGPoint { position.cgPoint }
    var cgRotation: CGFloat { CGFloat(rotation) }

    @MainActor
    func displayColor(for model: DrawingModel) -> Color {
        StrokeRenderer.resolveTextColor(for: self, textPresets: model.textPresets)
    }

    /// Measures the unrotated multi-line bounding size in canvas points (monospace + Markdown).
    func measuredSize() -> CGSize {
        MarkdownTextEngine.measureLabelSize(text: text, fontSize: fontSize, baseBold: isBold)
    }

    var cgCenter: CGPoint {
        let s = measuredSize()
        return CGPoint(x: cgPosition.x + s.width / 2, y: cgPosition.y + s.height / 2)
    }

    func rotatedCorners() -> [CGPoint] {
        let s = measuredSize()
        let r = CGRect(origin: cgPosition, size: s)
        let raw = [
            CGPoint(x: r.minX, y: r.minY),
            CGPoint(x: r.maxX, y: r.minY),
            CGPoint(x: r.maxX, y: r.maxY),
            CGPoint(x: r.minX, y: r.maxY),
        ]
        guard rotation != 0 else { return raw }
        let c = CGPoint(x: cgPosition.x + s.width / 2, y: cgPosition.y + s.height / 2)
        return raw.map { GeometryEngine.rotatePoint($0, around: c, by: cgRotation) }
    }

    func rotatedBoundingBox() -> CGRect {
        let corners = rotatedCorners()
        guard let first = corners.first else { return CGRect(origin: cgPosition, size: measuredSize()) }
        var minX = first.x, maxX = first.x, minY = first.y, maxY = first.y
        for c in corners.dropFirst() {
            minX = min(minX, c.x); maxX = max(maxX, c.x)
            minY = min(minY, c.y); maxY = max(maxY, c.y)
        }
        return CGRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
    }

    func containsPoint(_ point: CGPoint, padding: CGFloat = 6) -> Bool {
        let s = measuredSize()
        let c = CGPoint(x: cgPosition.x + s.width / 2, y: cgPosition.y + s.height / 2)
        let localPt = rotation != 0 ? GeometryEngine.rotatePoint(point, around: c, by: -cgRotation) : point
        return abs(localPt.x - c.x) <= s.width / 2 + padding &&
               abs(localPt.y - c.y) <= s.height / 2 + padding
    }
}

enum Tool: String, CaseIterable {
    case pen, sharpie, highlighter, fill, shape, text, eraser, pointer, select

    var isSelectionTool: Bool {
        self == .select || self == .pointer
    }
}

struct PDFRedactionDraft: Equatable {
    var pageIndex: Int
    var startNorm: CGPoint
    var currentNorm: CGPoint

    var normalizedRect: PDFNormalizedRect {
        let minX = max(0, min(1, min(startNorm.x, currentNorm.x)))
        let minY = max(0, min(1, min(startNorm.y, currentNorm.y)))
        let maxX = max(0, min(1, max(startNorm.x, currentNorm.x)))
        let maxY = max(0, min(1, max(startNorm.y, currentNorm.y)))
        return PDFNormalizedRect(x: Double(minX), y: Double(minY), width: Double(maxX - minX), height: Double(maxY - minY))
    }
}

enum PDFZoomMode: String, Codable, Equatable, CaseIterable {
    case fitWidth
    case fitHeight
    case free

    var title: String {
        switch self {
        case .fitWidth: return "Fit Width"
        case .fitHeight: return "Fit Height"
        case .free: return "Free Zoom"
        }
    }

    var nextMode: PDFZoomMode {
        switch self {
        case .free: return .fitHeight
        case .fitHeight: return .fitWidth
        case .fitWidth: return .free
        }
    }

    var systemImage: String {
        switch self {
        case .fitWidth: return "arrow.left.and.right"
        case .fitHeight: return "arrow.up.and.down"
        case .free: return "viewfinder"
        }
    }
}

enum TextRichFormatCommand: Equatable {
    case toggleBold
    case toggleItalic
    case toggleUnderline
    case toggleStrikethrough
    case toggleCode
    case toggleSuperscript
    case toggleSubscript
    case setColorPreset(Int)
}

struct ActiveTextFormatState: Equatable {
    var isBold: Bool = false
    var isItalic: Bool = false
    var isUnderline: Bool = false
    var isStrikethrough: Bool = false
    var isCode: Bool = false
    var isSuperscript: Bool = false
    var isSubscript: Bool = false
}

enum ToolbarDockEdge: String, CaseIterable, Codable {
    case top = "Top"
    case bottom = "Bottom"
    case left = "Left"
    case right = "Right"

    var isVertical: Bool { self == .left || self == .right }
}

/// Every configurable item that can live on either the floating canvas toolbar
/// or inside the More menu.
nonisolated enum ToolbarItemID: String, CaseIterable, Identifiable, Codable, Hashable, Sendable {
    case pen
    case sharpie
    case highlighter
    case fill
    case shape
    case text
    case pointer
    case select
    case eraser
    case scenes
    case home
    case undo
    case redo
    case clear
    case cut
    case copy
    case paste
    case bringToFront
    case sendToBack
    case importPhoto
    case importImage
    case center
    case fitContent
    case darkMode
    case warmPaper
    case renameTissue
    case singleTapOptions
    case pencilOnly
    case exportWB
    case exportPNG
    case exportJPEG
    case exportPDF
    case openFile
    case help
    case about

    var id: String { rawValue }

    static let defaultPinned: [ToolbarItemID] = [
        .pen, .sharpie, .highlighter, .fill, .eraser, .pointer, .scenes
    ]

    static var platformCases: [ToolbarItemID] {
        #if os(iOS)
        return allCases.filter { $0 != .select }
        #else
        return allCases.filter { $0 != .importPhoto && $0 != .select }
        #endif
    }

    var title: String {
        switch self {
        case .pen: return "Pen"
        case .sharpie: return "Sharpie"
        case .highlighter: return "Highlighter"
        case .fill: return "Fill"
        case .shape: return "Shapes"
        case .text: return "Text"
        case .eraser: return "Eraser"
        case .pointer: return "Select"
        case .select: return "Lasso"
        case .scenes: return "Scenes"
        case .home: return "Close"
        case .undo: return "Undo"
        case .redo: return "Redo"
        case .clear: return "Clear / Delete"
        case .cut: return "Cut"
        case .copy: return "Copy"
        case .paste: return "Paste"
        case .bringToFront: return "Bring to Front"
        case .sendToBack: return "Send to Back"
        case .importPhoto: return "Photos"
        case .importImage: return "Import Image"
        case .center: return "Center Canvas"
        case .fitContent: return "Fit All"
        case .darkMode: return "Theme"
        case .warmPaper: return "Warm Paper"
        case .renameTissue: return "Rename"
        case .singleTapOptions: return "Single-Tap Options"
        case .pencilOnly: return "Pencil Only"
        case .exportWB: return "Save .wb"
        case .exportPNG: return "Export PNG"
        case .exportJPEG: return "Export JPEG"
        case .exportPDF: return "Export PDF"
        case .openFile: return "Open .wb"
        case .help: return "Help"
        case .about: return "About"
        }
    }

    var systemImage: String {
        switch self {
        case .pen: return "pencil.tip"
        case .sharpie: return "pencil.line"
        case .highlighter: return "highlighter"
        case .fill: return "paint.bucket.classic"
        case .shape: return "square.on.circle"
        case .text: return "character.textbox"
        case .eraser: return "eraser"
        case .pointer: return "cursorarrow"
        case .select: return "lasso"
        case .scenes: return "rectangle.stack"
        case .home: return "xmark"
        case .undo: return "arrow.uturn.backward"
        case .redo: return "arrow.uturn.forward"
        case .clear: return "trash"
        case .cut: return "scissors"
        case .copy: return "doc.on.doc"
        case .paste: return "doc.on.clipboard"
        case .bringToFront: return "square.2.layers.3d.top.filled"
        case .sendToBack: return "square.2.layers.3d.bottom.filled"
        case .importPhoto: return "photo.on.rectangle"
        case .importImage: return "photo"
        case .center: return "viewfinder"
        case .fitContent: return "arrow.up.left.and.arrow.down.right"
        case .darkMode: return "moon.fill"
        case .warmPaper: return "cup.and.saucer"
        case .renameTissue: return "character.cursor.ibeam"
        case .singleTapOptions: return "hand.tap"
        case .pencilOnly: return "applepencil"
        case .exportWB: return "square.and.arrow.down"
        case .exportPNG: return "photo.badge.arrow.down"
        case .exportJPEG: return "photo"
        case .exportPDF: return "doc.richtext"
        case .openFile: return "folder"
        case .help: return "questionmark.circle"
        case .about: return "info.circle"
        }
    }

    var associatedTool: Tool? {
        switch self {
        case .pen: return .pen
        case .sharpie: return .sharpie
        case .highlighter: return .highlighter
        case .fill: return .fill
        case .shape: return .shape
        case .text: return .text
        case .eraser: return .eraser
        case .pointer: return .pointer
        case .select: return .select
        default: return nil
        }
    }

    var shortcutLabel: String? {
        switch self {
        case .pen: return "P"
        case .sharpie: return "S"
        case .highlighter: return "M"
        case .fill: return "F"
        case .shape: return "R"
        case .text: return "T"
        case .eraser: return "E"
        case .pointer: return "V"
        case .select: return "⇧S"
        case .home: return "H"
        case .undo: return "⌘Z"
        case .redo: return "⌘⇧Z"
        case .cut: return "⌘X"
        case .copy: return "⌘C"
        case .paste: return "⌘V"
        case .bringToFront: return "⌘]"
        case .sendToBack: return "⌘["
        case .importImage: return "⌘I"
        case .exportWB: return "⌘S"
        case .openFile: return "⌘O"
        default: return nil
        }
    }

    var category: ToolbarItemCategory {
        switch self {
        case .pen, .sharpie, .highlighter, .fill, .shape, .text, .eraser, .pointer, .select:
            return .drawing
        case .undo, .redo, .clear, .cut, .copy, .paste, .bringToFront, .sendToBack:
            return .edit
        case .exportWB, .exportPNG, .exportJPEG, .exportPDF:
            return .export
        case .scenes, .home, .importPhoto, .importImage, .center, .fitContent,
             .darkMode, .warmPaper, .renameTissue, .singleTapOptions, .pencilOnly,
             .openFile, .help, .about:
            return .canvas
        }
    }
}

nonisolated enum ToolbarItemCategory: String, CaseIterable, Identifiable, Sendable {
    case drawing = "Drawing"
    case edit = "Edit & History"
    case canvas = "Canvas & View"
    case export = "Export"

    var id: String { rawValue }
}

nonisolated enum ToolbarPreset: String, CaseIterable, Identifiable, Sendable {
    case minimal = "Minimal"
    case sketching = "Sketching"
    case diagramming = "Diagramming"
    case presentation = "Presentation"

    var id: String { rawValue }

    var items: [ToolbarItemID] {
        switch self {
        case .minimal:
            return [.pen, .highlighter, .eraser, .pointer]
        case .sketching:
            return ToolbarItemID.defaultPinned
        case .diagramming:
            return [.pointer, .pen, .shape, .text, .fill, .eraser, .scenes]
        case .presentation:
            return [.pointer, .highlighter, .pen, .eraser, .scenes]
        }
    }
}

enum CanvasBackground: String, CaseIterable, Codable {
    case none, grid, dots, ruled
}

enum ThemeMode: String, CaseIterable, Codable {
    case light, dark, system

    var title: String {
        switch self {
        case .light: return "Light"
        case .dark: return "Dark"
        case .system: return "System"
        }
    }

    var systemImage: String {
        switch self {
        case .light: return "sun.max.fill"
        case .dark: return "moon.fill"
        case .system: return "circle.lefthalf.filled"
        }
    }

    var next: ThemeMode {
        switch self {
        case .light: return .dark
        case .dark: return .system
        case .system: return .light
        }
    }

    var toggleTooltip: String {
        "Theme: \(title) (Click for \(next.title))"
    }
}

enum ExportThemeMode: String, CaseIterable, Codable {
    case matchTheme = "matchTheme"
    case alwaysLight = "alwaysLight"

    var title: String {
        switch self {
        case .matchTheme: return "Match Theme"
        case .alwaysLight: return "Always Light"
        }
    }
}

enum TabbedSwipeAction: String, Codable, CaseIterable, Identifiable, Sendable {
    case none
    case trash
    case pin
    case rename
    case openWindow
    case moveToFolder
    case exportPDF

    var id: String { rawValue }

    var settingsTitle: String {
        switch self {
        case .none: return "None"
        case .trash: return "Delete (Move to Trash)"
        case .pin: return "Pin / Unpin"
        case .rename: return "Rename"
        case .openWindow: return "Open in New Window"
        case .moveToFolder: return "Move to Folder"
        case .exportPDF: return "Export PDF"
        }
    }

    var shortTitle: String {
        switch self {
        case .none: return "None"
        case .trash: return "Delete"
        case .pin: return "Pin"
        case .rename: return "Rename"
        case .openWindow: return "Window"
        case .moveToFolder: return "Move"
        case .exportPDF: return "PDF"
        }
    }

    func label(isPinned: Bool) -> String {
        if self == .pin {
            return isPinned ? "Unpin" : "Pin"
        }
        return shortTitle
    }

    func systemImage(isPinned: Bool) -> String {
        switch self {
        case .none: return "minus.circle"
        case .trash: return "trash"
        case .pin: return isPinned ? "pin.slash" : "pin"
        case .rename: return "pencil"
        case .openWindow: return "macwindow.badge.plus"
        case .moveToFolder: return "folder"
        case .exportPDF: return "doc.richtext"
        }
    }

    var tintColor: Color {
        switch self {
        case .none: return .secondary
        case .trash: return Color(red: 0.90, green: 0.24, blue: 0.21)
        case .pin: return Color(red: 0.90, green: 0.55, blue: 0.04)
        case .rename: return Color(red: 0.04, green: 0.46, blue: 0.90)
        case .openWindow: return Color(red: 0.35, green: 0.34, blue: 0.84)
        case .moveToFolder: return Color(red: 0.61, green: 0.30, blue: 0.86)
        case .exportPDF: return Color(red: 0.06, green: 0.52, blue: 0.49)
        }
    }
}

nonisolated enum CanvasTouchPanMode: String, CaseIterable, Identifiable, Codable, Hashable, Sendable {
    case singleFinger = "singleFinger"
    case twoFingers = "twoFingers"
    var id: String { rawValue }
    var title: String {
        switch self {
        case .singleFinger: return "1 Finger"
        case .twoFingers: return "2 Fingers"
        }
    }
}

struct AppSettings: Codable, Equatable {
    static let canvasBackgroundSizeRange: ClosedRange<Double> = 16...80
    static let defaultCanvasBackgroundSize: Double = 30

    static func clampedCanvasBackgroundSize(_ value: Double) -> Double {
        guard value.isFinite else { return defaultCanvasBackgroundSize }
        return min(max(value, canvasBackgroundSizeRange.lowerBound), canvasBackgroundSizeRange.upperBound)
    }

    static let defaultStrokeSmoothing: Double = 0.50
    static let strokeSmoothingRange: ClosedRange<Double> = 0.0...1.0

    static func clampedStrokeSmoothing(_ value: Double) -> Double {
        guard value.isFinite else { return defaultStrokeSmoothing }
        return min(max(value, strokeSmoothingRange.lowerBound), strokeSmoothingRange.upperBound)
    }

    static func strokeSmoothingDescriptor(for value: Double) -> String {
        let pct = Int((clampedStrokeSmoothing(value) * 100).rounded())
        if pct == 0 { return "Light" }
        if pct <= 35 { return "Natural" }
        if pct <= 65 { return "Smooth" }
        if pct <= 85 { return "Silky" }
        return "Ultra"
    }

    var canvasBackground: CanvasBackground = .grid
    var canvasBackgroundSize: Double = AppSettings.defaultCanvasBackgroundSize
    var strokeSmoothing: Double = AppSettings.defaultStrokeSmoothing
    var revealSettingsOnSingleTap: Bool = false
    var autoHideToolOptionsOnDraw: Bool = true
    #if os(macOS)
    var pencilOnly: Bool = false
    #else
    var pencilOnly: Bool = true
    #endif
    var isWarmPaper: Bool = false
    var toolbarDockEdge: ToolbarDockEdge = .top
    var touchPanMode: CanvasTouchPanMode = .singleFinger
    var showToolPointerShadow: Bool = false
    var showZoomIndicator: Bool = true
    var enableShapeDetection: Bool = true
    var exportThemeMode: ExportThemeMode = .matchTheme
    var showPDFPageShadow: Bool = true
    var defaultPDFScrollMode: PDFScrollMode = .continuous
    var defaultPDFZoomMode: PDFZoomMode = .fitWidth
    var defaultPDFAppearance: PDFPageAppearance = .original
    var defaultPDFZoomLocked: Bool = false
    var defaultShowPDFSidebar: Bool = false
    var defaultMarkdownViewMode: MarkdownViewMode = .read
    var markdownDoubleClickToEdit: Bool = true
    var tabbedSwipeLeftAction: TabbedSwipeAction = .trash
    var tabbedSwipeLeftSecondaryAction: TabbedSwipeAction = .none
    var tabbedSwipeRightAction: TabbedSwipeAction = .pin
    var tabbedSwipeRightSecondaryAction: TabbedSwipeAction = .none
    var enableDiagnosticLogs: Bool = false
    var systemIsDark: Bool = AppSettings.detectSystemIsDark()
    var themeMode: ThemeMode = .light {
        didSet {
            applyAppearance()
        }
    }

    enum CodingKeys: String, CodingKey {
        case canvasBackground, canvasBackgroundSize, strokeSmoothing, revealSettingsOnSingleTap, autoHideToolOptionsOnDraw, pencilOnly, isWarmPaper,
             toolbarDockEdge, touchPanMode, showToolPointerShadow, showZoomIndicator, enableShapeDetection, exportThemeMode, showPDFPageShadow,
             defaultPDFScrollMode, defaultPDFZoomMode, defaultPDFAppearance,
             defaultPDFZoomLocked, defaultShowPDFSidebar,
             defaultMarkdownViewMode, markdownDoubleClickToEdit,
             tabbedSwipeLeftAction, tabbedSwipeLeftSecondaryAction,
             tabbedSwipeRightAction, tabbedSwipeRightSecondaryAction,
             enableDiagnosticLogs, themeMode
    }

    init() {}

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        canvasBackground = try c.decodeIfPresent(CanvasBackground.self, forKey: .canvasBackground) ?? .grid
        if let decodedSize = try c.decodeIfPresent(Double.self, forKey: .canvasBackgroundSize) {
            canvasBackgroundSize = AppSettings.clampedCanvasBackgroundSize(decodedSize)
        } else {
            canvasBackgroundSize = AppSettings.defaultCanvasBackgroundSize
        }
        if let decodedSmoothing = try c.decodeIfPresent(Double.self, forKey: .strokeSmoothing) {
            strokeSmoothing = AppSettings.clampedStrokeSmoothing(decodedSmoothing)
        } else {
            strokeSmoothing = AppSettings.defaultStrokeSmoothing
        }
        revealSettingsOnSingleTap = try c.decodeIfPresent(Bool.self, forKey: .revealSettingsOnSingleTap) ?? false
        autoHideToolOptionsOnDraw = try c.decodeIfPresent(Bool.self, forKey: .autoHideToolOptionsOnDraw) ?? true
        #if os(macOS)
        let defaultPencilOnly = false
        #else
        let defaultPencilOnly = true
        #endif
        pencilOnly = try c.decodeIfPresent(Bool.self, forKey: .pencilOnly) ?? defaultPencilOnly
        isWarmPaper = try c.decodeIfPresent(Bool.self, forKey: .isWarmPaper) ?? false
        toolbarDockEdge = try c.decodeIfPresent(ToolbarDockEdge.self, forKey: .toolbarDockEdge) ?? .top
        touchPanMode = try c.decodeIfPresent(CanvasTouchPanMode.self, forKey: .touchPanMode) ?? .singleFinger
        showToolPointerShadow = try c.decodeIfPresent(Bool.self, forKey: .showToolPointerShadow) ?? false
        showZoomIndicator = try c.decodeIfPresent(Bool.self, forKey: .showZoomIndicator) ?? true
        enableShapeDetection = try c.decodeIfPresent(Bool.self, forKey: .enableShapeDetection) ?? true
        exportThemeMode = try c.decodeIfPresent(ExportThemeMode.self, forKey: .exportThemeMode) ?? .matchTheme
        showPDFPageShadow = try c.decodeIfPresent(Bool.self, forKey: .showPDFPageShadow) ?? true
        defaultPDFScrollMode = try c.decodeIfPresent(PDFScrollMode.self, forKey: .defaultPDFScrollMode) ?? .continuous
        defaultPDFZoomMode = try c.decodeIfPresent(PDFZoomMode.self, forKey: .defaultPDFZoomMode) ?? .fitWidth
        defaultPDFAppearance = try c.decodeIfPresent(PDFPageAppearance.self, forKey: .defaultPDFAppearance) ?? .original
        defaultPDFZoomLocked = try c.decodeIfPresent(Bool.self, forKey: .defaultPDFZoomLocked) ?? false
        defaultShowPDFSidebar = try c.decodeIfPresent(Bool.self, forKey: .defaultShowPDFSidebar) ?? false
        defaultMarkdownViewMode = try c.decodeIfPresent(MarkdownViewMode.self, forKey: .defaultMarkdownViewMode) ?? .read
        markdownDoubleClickToEdit = try c.decodeIfPresent(Bool.self, forKey: .markdownDoubleClickToEdit) ?? true
        tabbedSwipeLeftAction = try c.decodeIfPresent(TabbedSwipeAction.self, forKey: .tabbedSwipeLeftAction) ?? .trash
        tabbedSwipeLeftSecondaryAction = try c.decodeIfPresent(TabbedSwipeAction.self, forKey: .tabbedSwipeLeftSecondaryAction) ?? .none
        tabbedSwipeRightAction = try c.decodeIfPresent(TabbedSwipeAction.self, forKey: .tabbedSwipeRightAction) ?? .pin
        tabbedSwipeRightSecondaryAction = try c.decodeIfPresent(TabbedSwipeAction.self, forKey: .tabbedSwipeRightSecondaryAction) ?? .none
        enableDiagnosticLogs = try c.decodeIfPresent(Bool.self, forKey: .enableDiagnosticLogs) ?? false
        themeMode = try c.decodeIfPresent(ThemeMode.self, forKey: .themeMode) ?? .light
        systemIsDark = AppSettings.detectSystemIsDark()
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(canvasBackground, forKey: .canvasBackground)
        try c.encode(canvasBackgroundSize, forKey: .canvasBackgroundSize)
        try c.encode(strokeSmoothing, forKey: .strokeSmoothing)
        try c.encode(revealSettingsOnSingleTap, forKey: .revealSettingsOnSingleTap)
        try c.encode(autoHideToolOptionsOnDraw, forKey: .autoHideToolOptionsOnDraw)
        try c.encode(pencilOnly, forKey: .pencilOnly)
        try c.encode(isWarmPaper, forKey: .isWarmPaper)
        try c.encode(toolbarDockEdge, forKey: .toolbarDockEdge)
        try c.encode(touchPanMode, forKey: .touchPanMode)
        try c.encode(showToolPointerShadow, forKey: .showToolPointerShadow)
        try c.encode(showZoomIndicator, forKey: .showZoomIndicator)
        try c.encode(enableShapeDetection, forKey: .enableShapeDetection)
        try c.encode(exportThemeMode, forKey: .exportThemeMode)
        try c.encode(showPDFPageShadow, forKey: .showPDFPageShadow)
        try c.encode(defaultPDFScrollMode, forKey: .defaultPDFScrollMode)
        try c.encode(defaultPDFZoomMode, forKey: .defaultPDFZoomMode)
        try c.encode(defaultPDFAppearance, forKey: .defaultPDFAppearance)
        try c.encode(defaultPDFZoomLocked, forKey: .defaultPDFZoomLocked)
        try c.encode(defaultShowPDFSidebar, forKey: .defaultShowPDFSidebar)
        try c.encode(defaultMarkdownViewMode, forKey: .defaultMarkdownViewMode)
        try c.encode(markdownDoubleClickToEdit, forKey: .markdownDoubleClickToEdit)
        try c.encode(tabbedSwipeLeftAction, forKey: .tabbedSwipeLeftAction)
        try c.encode(tabbedSwipeLeftSecondaryAction, forKey: .tabbedSwipeLeftSecondaryAction)
        try c.encode(tabbedSwipeRightAction, forKey: .tabbedSwipeRightAction)
        try c.encode(tabbedSwipeRightSecondaryAction, forKey: .tabbedSwipeRightSecondaryAction)
        try c.encode(enableDiagnosticLogs, forKey: .enableDiagnosticLogs)
        try c.encode(themeMode, forKey: .themeMode)
    }

    static func == (lhs: AppSettings, rhs: AppSettings) -> Bool {
        lhs.canvasBackground == rhs.canvasBackground
            && lhs.canvasBackgroundSize == rhs.canvasBackgroundSize
            && lhs.strokeSmoothing == rhs.strokeSmoothing
            && lhs.revealSettingsOnSingleTap == rhs.revealSettingsOnSingleTap
            && lhs.autoHideToolOptionsOnDraw == rhs.autoHideToolOptionsOnDraw
            && lhs.pencilOnly == rhs.pencilOnly
            && lhs.isWarmPaper == rhs.isWarmPaper
            && lhs.toolbarDockEdge == rhs.toolbarDockEdge
            && lhs.touchPanMode == rhs.touchPanMode
            && lhs.showToolPointerShadow == rhs.showToolPointerShadow
            && lhs.showZoomIndicator == rhs.showZoomIndicator
            && lhs.enableShapeDetection == rhs.enableShapeDetection
            && lhs.exportThemeMode == rhs.exportThemeMode
            && lhs.showPDFPageShadow == rhs.showPDFPageShadow
            && lhs.defaultPDFScrollMode == rhs.defaultPDFScrollMode
            && lhs.defaultPDFZoomMode == rhs.defaultPDFZoomMode
            && lhs.defaultPDFAppearance == rhs.defaultPDFAppearance
            && lhs.defaultPDFZoomLocked == rhs.defaultPDFZoomLocked
            && lhs.defaultShowPDFSidebar == rhs.defaultShowPDFSidebar
            && lhs.defaultMarkdownViewMode == rhs.defaultMarkdownViewMode
            && lhs.markdownDoubleClickToEdit == rhs.markdownDoubleClickToEdit
            && lhs.tabbedSwipeLeftAction == rhs.tabbedSwipeLeftAction
            && lhs.tabbedSwipeLeftSecondaryAction == rhs.tabbedSwipeLeftSecondaryAction
            && lhs.tabbedSwipeRightAction == rhs.tabbedSwipeRightAction
            && lhs.tabbedSwipeRightSecondaryAction == rhs.tabbedSwipeRightSecondaryAction
            && lhs.enableDiagnosticLogs == rhs.enableDiagnosticLogs
            && lhs.themeMode == rhs.themeMode
    }

    var isDarkMode: Bool {
        get {
            switch themeMode {
            case .light: return false
            case .dark: return true
            case .system: return systemIsDark
            }
        }
        set {
            themeMode = newValue ? .dark : .light
        }
    }

    var preferredColorScheme: ColorScheme? {
        switch themeMode {
        case .light: return .light
        case .dark: return .dark
        case .system: return nil
        }
    }

    func applyAppearance() {
        #if os(macOS)
        switch themeMode {
        case .light:
            NSApp?.appearance = NSAppearance(named: .aqua)
        case .dark:
            NSApp?.appearance = NSAppearance(named: .darkAqua)
        case .system:
            NSApp?.appearance = nil
        }
        #endif
    }

    static func detectSystemIsDark() -> Bool {
        #if os(macOS)
        return UserDefaults.standard.string(forKey: "AppleInterfaceStyle") == "Dark"
        #else
        return UITraitCollection.current.userInterfaceStyle == .dark
        #endif
    }
}

struct PenSettings {
    var lightColor: Color = .black
    var darkColor: Color = .white
    var thickness: CGFloat = 2
    let widthOptions: [CGFloat] = [2, 2.5, 3, 3.5, 4]
    var lightPresets: [Color] = [
        Color(red: 0.05, green: 0.05, blue: 0.05),
        Color(red: 1.0, green: 0.1491, blue: 0.0),
        Color(red: 1.0, green: 0.4863, blue: 0.0),
        Color(red: 1.0, green: 0.8, blue: 0.0),
        Color(red: 0.1907, green: 0.9801, blue: 0.4746),
        Color(red: 0.2547, green: 0.5019, blue: 1.0),
        Color(red: 0.6716, green: 0.3365, blue: 1.0),
        Color(red: 0.8439, green: 0.4791, blue: 0.0),
        Color(red: 0.0, green: 0.65, blue: 0.72),
    ]
    var darkPresets: [Color] = [
        Color(red: 1.0, green: 1.0, blue: 1.0),
        Color(red: 1.0, green: 0.3, blue: 0.3),
        Color(red: 1.0, green: 0.6, blue: 0.15),
        Color(red: 1.0, green: 0.9, blue: 0.25),
        Color(red: 0.3, green: 1.0, blue: 0.45),
        Color(red: 0.3, green: 0.6, blue: 1.0),
        Color(red: 0.7, green: 0.4, blue: 1.0),
        Color(red: 1.0, green: 0.4, blue: 0.7),
        Color(red: 0.25, green: 0.85, blue: 0.92),
    ]
}

struct SharpieSettings {
    var lightColor: Color = .black
    var darkColor: Color = .white
    var thickness: CGFloat = 2
    let widthOptions: [CGFloat] = [2, 2.5, 3, 3.5, 4]
    var lightPresets: [Color] = [
        Color(red: 0.05, green: 0.05, blue: 0.05),
        Color(red: 1.0, green: 0.1491, blue: 0.0),
        Color(red: 1.0, green: 0.45, blue: 0.0),
        Color(red: 1.0, green: 0.8, blue: 0.0),
        Color(red: 0.1907, green: 0.9801, blue: 0.4746),
        Color(red: 0.2547, green: 0.5019, blue: 1.0),
        Color(red: 0.6716, green: 0.3365, blue: 1.0),
        Color(red: 0.8439, green: 0.4791, blue: 0.0),
        Color(red: 0.0, green: 0.65, blue: 0.72),
    ]
    var darkPresets: [Color] = [
        Color(red: 1.0, green: 1.0, blue: 1.0),
        Color(red: 1.0, green: 0.3, blue: 0.3),
        Color(red: 1.0, green: 0.6, blue: 0.15),
        Color(red: 1.0, green: 0.9, blue: 0.25),
        Color(red: 0.3, green: 1.0, blue: 0.45),
        Color(red: 0.3, green: 0.6, blue: 1.0),
        Color(red: 0.7, green: 0.4, blue: 1.0),
        Color(red: 1.0, green: 0.4, blue: 0.7),
        Color(red: 0.25, green: 0.85, blue: 0.92),
    ]
}

struct HighlighterSettings {
    nonisolated static let defaultOpacity: Double = 0.38
    var lightColor: Color = Color(red: 1.0, green: 0.92, blue: 0.18)
    var darkColor: Color = Color(red: 1.0, green: 0.92, blue: 0.25)
    var thickness: CGFloat = 18
    let widthOptions: [CGFloat] = [10, 14, 18, 26, 36]
    var opacity: Double = defaultOpacity
    let opacityOptions: [Double] = [0.25, 0.38, 0.52]
    var lightPresets: [Color] = [
        Color(red: 1.0, green: 0.92, blue: 0.18),   // Yellow
        Color(red: 0.46, green: 0.94, blue: 0.40),  // Lime Green
        Color(red: 0.36, green: 0.84, blue: 1.0),   // Sky Blue
        Color(red: 1.0, green: 0.52, blue: 0.78),   // Pink
        Color(red: 1.0, green: 0.68, blue: 0.26),   // Orange
        Color(red: 0.78, green: 0.56, blue: 1.0),   // Lavender
        Color(red: 1.0, green: 0.45, blue: 0.42),   // Coral Red
        Color(red: 0.35, green: 0.92, blue: 0.78),  // Mint
        Color(red: 0.95, green: 0.84, blue: 0.35),  // Custom slot 9
    ]
    var darkPresets: [Color] = [
        Color(red: 1.0, green: 0.92, blue: 0.25),
        Color(red: 0.42, green: 0.95, blue: 0.46),
        Color(red: 0.38, green: 0.85, blue: 1.0),
        Color(red: 1.0, green: 0.52, blue: 0.80),
        Color(red: 1.0, green: 0.70, blue: 0.30),
        Color(red: 0.80, green: 0.58, blue: 1.0),
        Color(red: 1.0, green: 0.48, blue: 0.46),
        Color(red: 0.38, green: 0.94, blue: 0.82),
        Color(red: 0.96, green: 0.86, blue: 0.40),
    ]
}

enum FillOverlapMode: String, CaseIterable {
    case replace = "Replace"
    case blend = "Blend"
}

struct FillSettings {
    var lightColor: Color = Color(red: 0.2547, green: 0.5019, blue: 1.0)
    var darkColor: Color = Color(red: 0.3, green: 0.6, blue: 1.0)
    var opacity: Double = 0.25
    let opacityOptions: [Double] = [0.25, 0.5, 0.75, 1.0]
    var gapTolerance: CGFloat = 2.5
    var overlapMode: FillOverlapMode = .replace
    /// When true, lifting after drawing with the Fill tool auto-closes the path back to the start point.
    /// When false, the shape only fills if the end point lands near the start point.
    var autoCloseDrawnShape: Bool = true
    /// When true, drawing a shape with the Fill tool also draws a closed outline in the Pen tool's color & width.
    var drawOutline: Bool = true
    var lightPresets: [Color] = [
        Color(red: 0.05, green: 0.05, blue: 0.05),
        Color(red: 1.0, green: 0.1491, blue: 0.0),
        Color(red: 1.0, green: 0.45, blue: 0.0),
        Color(red: 1.0, green: 0.8, blue: 0.0),
        Color(red: 0.1907, green: 0.9801, blue: 0.4746),
        Color(red: 0.2547, green: 0.5019, blue: 1.0),
        Color(red: 0.6716, green: 0.3365, blue: 1.0),
        Color(red: 0.8439, green: 0.4791, blue: 0.0),
        Color(red: 0.0, green: 0.65, blue: 0.72),
    ]
    var darkPresets: [Color] = [
        Color(red: 1.0, green: 1.0, blue: 1.0),
        Color(red: 1.0, green: 0.3, blue: 0.3),
        Color(red: 1.0, green: 0.6, blue: 0.15),
        Color(red: 1.0, green: 0.9, blue: 0.25),
        Color(red: 0.3, green: 1.0, blue: 0.45),
        Color(red: 0.3, green: 0.6, blue: 1.0),
        Color(red: 0.7, green: 0.4, blue: 1.0),
        Color(red: 1.0, green: 0.4, blue: 0.7),
        Color(red: 0.25, green: 0.85, blue: 0.92),
    ]
}

enum EraserMode: String, CaseIterable {
    case partial = "Partial"
    case full = "Full Stroke"
}

enum EraseTarget: String, CaseIterable {
    case all = "All"
    case pen = "Pen"
    case sharpie = "Sharpie"
    case highlighter = "Highlighter"
    case fill = "Fill"
}

struct EraserSettings {
    var mode: EraserMode = .full
    var size: CGFloat = 10
    var eraseTarget: EraseTarget = .all
}

struct ShapeSettings {
    var kind: ShapeKind = .rectangle
    var lightColor: Color = .black
    var darkColor: Color = .white
    var lineWidth: CGFloat = 2.5
    let widthOptions: [CGFloat] = [2, 2.5, 3, 3.5, 4]
    var isFilled: Bool = false
    var connectorStyle: ConnectorStyle = .straight
    var startArrowhead: ConnectorArrowhead = .none
    var endArrowhead: ConnectorArrowhead = .arrow
    var strokeDash: StrokeDashStyle = .solid
    var lightPresets: [Color] = [
        Color(red: 0.05, green: 0.05, blue: 0.05),
        Color(red: 1.0, green: 0.1491, blue: 0.0),
        Color(red: 1.0, green: 0.45, blue: 0.0),
        Color(red: 1.0, green: 0.8, blue: 0.0),
        Color(red: 0.1907, green: 0.9801, blue: 0.4746),
        Color(red: 0.2547, green: 0.5019, blue: 1.0),
        Color(red: 0.6716, green: 0.3365, blue: 1.0),
        Color(red: 0.8439, green: 0.4791, blue: 0.0),
        Color(red: 0.0, green: 0.65, blue: 0.72),
    ]
    var darkPresets: [Color] = [
        Color(red: 1.0, green: 1.0, blue: 1.0),
        Color(red: 1.0, green: 0.3, blue: 0.3),
        Color(red: 1.0, green: 0.6, blue: 0.15),
        Color(red: 1.0, green: 0.9, blue: 0.25),
        Color(red: 0.3, green: 1.0, blue: 0.45),
        Color(red: 0.3, green: 0.6, blue: 1.0),
        Color(red: 0.7, green: 0.4, blue: 1.0),
        Color(red: 1.0, green: 0.4, blue: 0.7),
        Color(red: 0.25, green: 0.85, blue: 0.92),
    ]
}

struct TextSettings {
    var lightColor: Color = .black
    var darkColor: Color = .white
    var fontSize: CGFloat = 16
    let sizeOptions: [CGFloat] = [16, 22, 30, 42]
    var isBold: Bool = false
    var lightPresets: [Color] = [
        Color(red: 0.05, green: 0.05, blue: 0.05),
        Color(red: 0.95, green: 0.0, blue: 0.1),
        Color(red: 1.0, green: 0.45, blue: 0.0),
        Color(red: 1.0, green: 0.8, blue: 0.0),
        Color(red: 0.0, green: 0.7, blue: 0.15),
        Color(red: 0.0, green: 0.35, blue: 1.0),
        Color(red: 0.55, green: 0.15, blue: 1.0),
        Color(red: 0.6, green: 0.35, blue: 0.1),
        Color(red: 0.0, green: 0.65, blue: 0.72),
    ]
    var darkPresets: [Color] = [
        Color(red: 1.0, green: 1.0, blue: 1.0),
        Color(red: 1.0, green: 0.3, blue: 0.3),
        Color(red: 1.0, green: 0.6, blue: 0.15),
        Color(red: 1.0, green: 0.9, blue: 0.25),
        Color(red: 0.3, green: 1.0, blue: 0.45),
        Color(red: 0.3, green: 0.6, blue: 1.0),
        Color(red: 0.7, green: 0.4, blue: 1.0),
        Color(red: 1.0, green: 0.4, blue: 0.7),
        Color(red: 0.25, green: 0.85, blue: 0.92),
    ]
}

@Observable
final class DrawingModel {
    var strokes: [Stroke] = [] {
        didSet { committedRevision &+= 1 }
    }
    var placedImages: [PlacedImage] = [] {
        didSet { committedRevision &+= 1 }
    }
    var fills: [FillShape] = [] {
        didSet { committedRevision &+= 1 }
    }
    var shapes: [CanvasShape] = [] {
        didSet { committedRevision &+= 1 }
    }
    var textLabels: [TextLabel] = [] {
        didSet { committedRevision &+= 1 }
    }
    var currentTool: Tool = .pen {
        didSet {
            if currentTool != .eraser {
                eraserHoverCanvasPoint = nil
            }
            scheduleSettingsSave()
        }
    }
    var canUndo: Bool = false
    var canRedo: Bool = false
    var hasClipboardContent: Bool = false

    static let clipboardPayloadPrefix = "__TISSUE_BOX_CLIPBOARD_V1__:"

    private struct InternalClipboardPayload {
        var strokes: [Stroke]
        var images: [PlacedImage]
        var fills: [FillShape]
        var shapes: [CanvasShape]
        var texts: [TextLabel]
        var boundary: [CGPoint]
        var pasteboardChangeCount: Int

        var isEmpty: Bool {
            strokes.isEmpty && images.isEmpty && fills.isEmpty && shapes.isEmpty && texts.isEmpty
        }
    }

    @ObservationIgnored
    private var internalClipboard: InternalClipboardPayload? = nil

    /// Whether Paste should be surfaced directly on right-click / radial menu.
    var canPasteFromRadialMenu: Bool {
        if hasClipboardContent { return true }
        #if os(macOS)
        if let str = NSPasteboard.general.string(forType: .string),
           str.hasPrefix(Self.clipboardPayloadPrefix) {
            return true
        }
        #endif
        return false
    }

    var penPresetIndex: Int = 0 {
        didSet { scheduleSettingsSave() }
    }
    var sharpiePresetIndex: Int = 0 {
        didSet { scheduleSettingsSave() }
    }
    var highlighterPresetIndex: Int = 0 {
        didSet { scheduleSettingsSave() }
    }
    var fillPresetIndex: Int = 5 {
        didSet { scheduleSettingsSave() }
    }
    var shapePresetIndex: Int = 0 {
        didSet { scheduleSettingsSave() }
    }
    var textPresetIndex: Int = 0 {
        didSet {
            scheduleSettingsSave()
        }
    }
    var penSettings = PenSettings() {
        didSet { scheduleSettingsSave() }
    }
    var sharpieSettings = SharpieSettings() {
        didSet { scheduleSettingsSave() }
    }
    var highlighterSettings = HighlighterSettings() {
        didSet { scheduleSettingsSave() }
    }
    var fillSettings = FillSettings() {
        didSet { scheduleSettingsSave() }
    }
    var shapeSettings = ShapeSettings() {
        didSet { scheduleSettingsSave() }
    }
    var textSettings = TextSettings() {
        didSet { scheduleSettingsSave() }
    }
    var eraserSettings = EraserSettings() {
        didSet { scheduleSettingsSave() }
    }
    var appSettings = AppSettings() {
        didSet {
            if userDefaults === UserDefaults.standard {
                DiagnosticLogger.shared.setEnabled(
                    appSettings.enableDiagnosticLogs,
                    reason: isInitializing ? "App launch (diagnostic logging was previously enabled)" : nil
                )
            }
            scheduleSettingsSave()
        }
    }

    var recentFiles: [URL] = []
    var boards: [BoardMeta] = []
    var folders: [BoardFolder] = []
    var trashedBoards: [TrashEntry] = []
    var currentBoardId: String?
    var scenes: [CanvasScene] = []
    var activeSceneId: UUID?
    var pendingSceneNavigation: CanvasScene?

    // Bounded PDF Document Canvas Mode
    struct PDFJumpLocation: Equatable {
        let pageIndex: Int
        let viewportOffset: CGSize
        let viewportScale: CGFloat
    }

    struct PDFPendingNavigation: Equatable {
        let id: UUID = UUID()
        let pageIndex: Int
        let restoreViewport: PDFJumpLocation?
    }

    struct PDFReturnPillState: Equatable {
        enum Direction: Equatable {
            case back
            case forward
        }
        let direction: Direction
        let targetPageIndex: Int
    }

    struct PDFPendingZoomStep: Equatable {
        let id: UUID = UUID()
        let factor: CGFloat
    }

    enum PDFOverlayTool: Equatable {
        case none
        case stickyNote
        case redaction
        case loupe
    }

    var pdfDocument: PDFCanvasDocument? = nil {
        didSet { committedRevision &+= 1 }
    }
    var currentPDFPageIndex: Int = 0
    var activeDrawingPDFPageIndex: Int? = nil
    var pendingPDFNavigation: PDFPendingNavigation? = nil
    var pendingPDFZoomStep: PDFPendingZoomStep? = nil
    var pdfZoomMode: PDFZoomMode = .fitWidth
    var pendingPDFZoomModeApply: PDFZoomMode? = nil
    var pdfZoomModeRevision: Int = 0
    var needsPDFFit: Bool = false
    var needsInitialPDFFitOverrideLock: Bool = false
    private(set) var pdfRenderRevision: Int = 0
    var pdfOutlineItems: [PDFOutlineItem] = []
    var pdfBackStack: [PDFJumpLocation] = []
    var pdfForwardStack: [PDFJumpLocation] = []
    var pdfReturnPill: PDFReturnPillState? = nil
    var showPDFJumpHistoryPill: Bool = false
    var showPDFSidebar: Bool = false
    var showPDFGoToPage: Bool = false
    var pdfPageInputFocusTrigger: Int = 0
    var isPDFZoomLocked: Bool = false
    var isCanvasZoomLocked: Bool {
        get { isPDFZoomLocked }
        set { isPDFZoomLocked = newValue }
    }
    var zoomHUDTriggerCount: Int = 0
    var isPDFAnnotationMode: Bool = false

    // Phase 1–5 PDF Feature State
    var showPDFSearchBar: Bool = false
    var pdfSearchQuery: String = ""
    var pdfSearchMatches: [PDFSearchMatch] = [] {
        didSet { committedRevision &+= 1 }
    }
    var pdfActiveSearchMatchIndex: Int = 0 {
        didSet { committedRevision &+= 1 }
    }
    var isPDFSearching: Bool = false
    var pdfSearchFocusTrigger: Int = 0
    var activePDFTextSelection: PDFTextSelectionResult? = nil {
        didSet { committedRevision &+= 1 }
    }
    var isDraggingPDFTextSelection: Bool = false
    var activePDFOverlayTool: PDFOverlayTool = .none
    var activePDFStickyNoteId: String? = nil
    var activePDFRedactionDrag: PDFRedactionDraft? = nil
    var selectionMarqueeRect: CGRect? = nil
    var selectedPDFRedactionId: String? = nil {
        didSet { committedRevision &+= 1 }
    }
    var selectedPDFLoupeId: String? = nil {
        didSet { committedRevision &+= 1 }
    }
    var pendingTextFormatCommandId: Int = 0
    var pendingTextFormatCommand: TextRichFormatCommand? = nil
    var activeTextFormatState: ActiveTextFormatState = ActiveTextFormatState()
    var showPDFSignatureDrawer: Bool = false
    var showPDFContactSheet: Bool = false
    var showPDFSlideshow: Bool = false
    var showPDFPageOrganizer: Bool = false
    var showPDFInspector: Bool = false
    var pdfInspectorInitialTab: PDFInspectorSheetView.Tab = .general
    var showPDFDigitalSignSheet: Bool = false
    var pdfSignatureReport: PDFSignatureVerificationReport = PDFSignatureVerificationReport(signatures: [], unsignedFields: [], verifiedAt: Date())
    var isPDFSignatureBannerDismissed: Bool = false
    var showPDFExportOptions: Bool = false
    var pendingLockedPDFData: Data? = nil
    var pendingLockedPDFName: String? = nil
    var pendingLockedPDFFolderId: String? = nil
    var pendingLockedPDFIsDoubleClick: Bool = false
    var pendingLockedPDFSourceURL: URL? = nil
    var pdfUnlockError: String? = nil
    var pdfFormWidgets: [PDFFormWidget] = []
    @ObservationIgnored private var pdfSearchToken: UUID = UUID()

    @ObservationIgnored var pdfCache: PDFCanvasCache? = nil
    var isPDFScrollingFast: Bool = false
    @ObservationIgnored private var pdfOutlineLoadToken: UUID = UUID()

    var isPDFMode: Bool { pdfDocument != nil }

    // First-Class Markdown Document Mode
    var markdownDocument: MarkdownDocument? = nil
    var isMarkdownMode: Bool { markdownDocument != nil }
    var showMarkdownSidebar: Bool = true
    var showMarkdownSearch: Bool = false
    var markdownSearchFocusTrigger: Int = 0
    var markdownHasUnsavedDiskEdits: Bool = false
    var markdownDiskConflictContent: String? = nil
    var markdownStatusToast: String? = nil
    var markdownActiveHeadingId: String? = nil
    var markdownHeadingBackStack: [String] = []
    var markdownHeadingForwardStack: [String] = []
    var markdownPendingPrintTrigger: Int = 0
    var markdownPendingSaveTrigger: Int = 0
    var markdownPendingExportPDFTrigger: Int = 0
    var markdownPendingExportHTMLTrigger: Int = 0
    var markdownPendingExportMDTrigger: Int = 0
    var markdownPendingExportWBTrigger: Int = 0
    var isExternalFileDragTargeted: Bool = false
    @ObservationIgnored private var markdownWatcher = MarkdownFileWatcher()
    @ObservationIgnored private var markdownToastWorkItem: DispatchWorkItem?
    var canGoBackPDFHistory: Bool { !pdfBackStack.isEmpty }
    var canGoForwardPDFHistory: Bool { !pdfForwardStack.isEmpty }
    var activePDFSearchMatchId: String? {
        guard pdfSearchMatches.indices.contains(pdfActiveSearchMatchIndex) else { return nil }
        return pdfSearchMatches[pdfActiveSearchMatchIndex].id
    }
    var isCurrentPDFPageBookmarked: Bool {
        pdfDocument?.bookmarks.contains(where: { $0.pageIndex == currentPDFPageIndex }) == true
    }

    var selectionLasso: [CGPoint] = []
    /// Live freehand points collected while dragging with the Fill tool.
    var fillDrawPoints: [CGPoint] = []
    var selectionBoundary: [CGPoint] = []
    var selectedStrokeIds: Set<UUID> = []
    var selectedImageIds: Set<UUID> = []
    var selectedFillIds: Set<UUID> = []
    var selectedShapeIds: Set<UUID> = []
    var selectedTextIds: Set<UUID> = []
    struct LiveSelectionTransform: Equatable {
        var translation: CGSize = .zero
        var rotationPivot: CGPoint = .zero
        var rotationDelta: CGFloat = 0

        var isIdentity: Bool {
            translation == .zero && abs(rotationDelta) < 1e-9
        }

        var cgAffineTransform: CGAffineTransform {
            if abs(rotationDelta) > 1e-9 {
                return CGAffineTransform(translationX: rotationPivot.x, y: rotationPivot.y)
                    .rotated(by: rotationDelta)
                    .translatedBy(x: -rotationPivot.x, y: -rotationPivot.y)
            }
            return CGAffineTransform(translationX: translation.width, y: translation.height)
        }

        func apply(to p: CGPoint) -> CGPoint {
            if abs(rotationDelta) > 1e-9 {
                let cosA = cos(rotationDelta)
                let sinA = sin(rotationDelta)
                let dx = p.x - rotationPivot.x
                let dy = p.y - rotationPivot.y
                return CGPoint(
                    x: rotationPivot.x + dx * cosA - dy * sinA,
                    y: rotationPivot.y + dx * sinA + dy * cosA
                )
            }
            return CGPoint(x: p.x + translation.width, y: p.y + translation.height)
        }
    }

    var isRotating: Bool = false
    var isActivelyTransformingSelection: Bool = false
    var selectionRotationAngle: CGFloat = 0
    var isRotationSnapped: Bool = false
    /// GPU transform preview state during active selection move/rotate drags (avoids 120Hz full-board cloning).
    var liveSelectionTransform = LiveSelectionTransform()
    var liveTransformActive: Bool = false

    // Inline text editing state
    var isEditingText: Bool = false
    var editingTextId: UUID?
    var editingTextPosition: CGPoint = .zero
    var editingTextDraft: String = ""
    var editingTextFontSize: CGFloat = 16
    var editingTextIsBold: Bool = false
    var editingTextPresetIndex: Int = 0
    var editingTextColor: CodableColor = CodableColor(.black)
    var editingTextRotation: Double = 0
    var editingTextSelection: NSRange = NSRange(location: 0, length: 0)
    var editingTextSelectionRevision: Int = 0
    var editingTextScreenRect: CGRect = .zero

    var currentShape: CanvasShape?
    var editingShapeLabelId: UUID? = nil
    var activeSnapTarget: ConnectorSnapTarget?
    var isQuickConnecting: Bool = false

    var pendingAction: PendingAction?
    var showDeleteMenu: Bool = false
    var deleteMenuLocation: CGPoint = .zero
    var showPencilSqueezePalette: Bool = false
    var pencilSqueezePaletteLocation: CGPoint = .zero
    var radialDragOffset: CGSize? = nil
    var radialDragCommitNonce: Int = 0
    @ObservationIgnored var lastPencilHoverScreenPoint: CGPoint?
    var eraserHoverCanvasPoint: CGPoint? = nil
    var showClearConfirmation: Bool = false
    var showHelp: Bool = false
    var showAbout: Bool = false
    var showSettingsSheet: Bool = false
    var requestedSettingsTab: String? = nil
    var showWelcomeWalkthrough: Bool = false
    var welcomeWalkthroughStep: Int = 0
    var showCanvasWalkthrough: Bool = false
    var canvasWalkthroughStep: Int = 0
    var isToolbarVisible: Bool = true
    var isToolbarTucked: Bool = false

    /// Evaluates whether dragging the floating toolbar should tuck it into an edge.
    /// Returns the target `ToolbarDockEdge` when armed to tuck, or `nil` to spring back.
    nonisolated static func evaluateToolbarEdgeTuck(
        dockEdge: ToolbarDockEdge,
        translation: CGSize,
        pointerLocation: CGPoint,
        containerSize: CGSize
    ) -> ToolbarDockEdge? {
        let pushThreshold: CGFloat = 26
        let nearCurrentEdge: CGFloat = 18
        let minCurrentDrag: CGFloat = 12
        let otherEdgeMargin: CGFloat = 24
        let minCrossDrag: CGFloat = 44

        let dx = translation.width
        let dy = translation.height
        let px = pointerLocation.x
        let py = pointerLocation.y
        let w = containerSize.width
        let h = containerSize.height

        switch dockEdge {
        case .top:
            if dy <= -pushThreshold || (dy <= -minCurrentDrag && py <= nearCurrentEdge) {
                return .top
            }
        case .bottom:
            if dy >= pushThreshold || (dy >= minCurrentDrag && h > 0 && py >= h - nearCurrentEdge) {
                return .bottom
            }
        case .left:
            if dx <= -pushThreshold || (dx <= -minCurrentDrag && px <= nearCurrentEdge) {
                return .left
            }
        case .right:
            if dx >= pushThreshold || (dx >= minCurrentDrag && w > 0 && px >= w - nearCurrentEdge) {
                return .right
            }
        }

        guard hypot(dx, dy) >= minCrossDrag, w > 0, h > 0 else { return nil }
        let distances: [(ToolbarDockEdge, CGFloat)] = [
            (.top, py),
            (.bottom, h - py),
            (.left, px),
            (.right, w - px),
        ]
        if let nearest = distances.min(by: { $0.1 < $1.1 }), nearest.1 <= otherEdgeMargin {
            return nearest.0
        }
        return nil
    }
    nonisolated enum ToolbarDragAction: Equatable, Sendable {
        case none
        case dock(ToolbarDockEdge)
        case tuck(ToolbarDockEdge)
    }

    /// Distinguishes between pushing past an edge to tuck vs. dragging into a snap zone to re-dock open.
    nonisolated static func evaluateToolbarDragAction(
        dockEdge: ToolbarDockEdge,
        translation: CGSize,
        pointerLocation: CGPoint,
        containerSize: CGSize
    ) -> ToolbarDragAction {
        if let tuckEdge = evaluateToolbarEdgeTuck(
            dockEdge: dockEdge,
            translation: translation,
            pointerLocation: pointerLocation,
            containerSize: containerSize
        ) {
            return .tuck(tuckEdge)
        }

        let minDockDrag: CGFloat = 36
        let snapBand: CGFloat = 96
        let w = containerSize.width
        let h = containerSize.height
        guard hypot(translation.width, translation.height) >= minDockDrag, w > 0, h > 0 else {
            return .none
        }
        let distances: [(ToolbarDockEdge, CGFloat)] = [
            (.top, pointerLocation.y),
            (.bottom, h - pointerLocation.y),
            (.left, pointerLocation.x),
            (.right, w - pointerLocation.x),
        ]
        if let nearest = distances.min(by: { $0.1 < $1.1 }), nearest.1 <= snapBand {
            return .dock(nearest.0)
        }
        return .none
    }

    var showWelcome: Bool = true
    enum PendingExternalFileKind: Equatable {
        case wb
        case pdf
        case markdown
    }

    struct PendingExternalFileInfo: Equatable {
        let kind: PendingExternalFileKind
        let displayName: String
        let locationKey: String
        let sourceURL: URL?
        let sourceContentHash: String
    }

    /// True when this window was explicitly opened for a single document (e.g. double-click in Tabbed view).
    var isDedicatedWindow: Bool = false
    /// True when this window was opened by double-clicking / OS-launching an external file (.wb, .pdf, .md).
    /// Closing this window never returns to the Welcome/Organizer screen; it closes the window (or quits the app if it was the last window).
    var isExternalFileSession: Bool = false
    /// Non-nil while a double-clicked external file is open transiently (not yet added to the Tissue Box library).
    /// On the first content modification, it is promoted into the library and added to Recents.
    var pendingExternalFile: PendingExternalFileInfo? = nil
    /// Stable view identity key for the active workspace so promoting a transient external file into a library board never remounts CanvasView or MarkdownWorkspaceView mid-edit.
    var workspaceViewKey: String = "workspace"
    /// Mirrors whether this window is actively hosting the 2-pane Tabbed view shell.
    var isTabbedModeActive: Bool = false
    /// Controls visibility of the left library sidebar in Tabbed view (persisted across launches).
    var isTabbedSidebarVisible: Bool = true
    /// Currently selected TrashEntry id when previewing a deleted item inside Tabbed view.
    var selectedTabbedTrashId: String? = nil
    /// True while a text input inside the Tabbed library sidebar (search / inline rename) has focus.
    var isSidebarTextInputFocused: Bool = false
    /// Hook set by macOS WindowSessionView to close a dedicated board window when other windows remain.
    @ObservationIgnored var onRequestCloseDedicatedWindow: (() -> Bool)? = nil
    /// Hook set by macOS WindowSessionView to close an external-file window (or terminate the app if it is the last window).
    @ObservationIgnored var onRequestCloseExternalSession: (() -> Bool)? = nil

    /// Location persistence key for the active document (library board ID or deterministic key for an unmodified double-clicked file).
    var activeLocationBoardId: String? {
        currentBoardId ?? pendingExternalFile?.locationKey
    }

    /// Human-readable title for the currently open document (library board or transient external file).
    var activeDisplayTitle: String {
        if let id = currentBoardId, let board = boards.first(where: { $0.id == id }) {
            return board.name
        }
        if let pending = pendingExternalFile, !pending.displayName.isEmpty {
            return pending.displayName
        }
        return "Board"
    }

    /// True when either a library board or a transient double-clicked external file is open.
    var hasOpenDocument: Bool {
        currentBoardId != nil || pendingExternalFile != nil
    }
    var needsRecenter: Bool = false
    var needsFitToContent: Bool = false
    var needsResetZoom: Bool = false
    var zoomDisplayScale: CGFloat = 1.0
    var welcomeFolderName: String?
    var lastErrorMessage: String? {
        didSet {
            if let msg = lastErrorMessage, !msg.isEmpty {
                DiagnosticLogger.shared.log(.error, scope: "app:error", msg)
            }
        }
    }
    var pinnedToolbarItems: [ToolbarItemID] = ToolbarItemID.defaultPinned

    /// Bumped whenever committed strokes or placed images change so the canvas
    /// backing store knows when to re-bake (or incrementally append).
    private(set) var committedRevision: Int = 0
    /// Bumped when background thumbnail generation finishes so WelcomeView refreshes.
    private(set) var thumbnailRevision: Int = 0
    /// Bumped when background Scene thumbnail generation finishes.
    private(set) var sceneThumbnailRevision: Int = 0
    /// Bumped on viewport pan/zoom while any selection or PDF text selection is active so floating selection/image bars track smoothly.
    var imageOverlayRevision: Int = 0

    @ObservationIgnored var currentStroke: Stroke?
    @ObservationIgnored private var isCurrentStrokeSnapped: Bool = false
    @ObservationIgnored var previousTool: Tool = .pen
    var lastSelectionTool: Tool = .pointer
    @ObservationIgnored var lastCanvasTapLocation: CGPoint = .zero
    @ObservationIgnored var currentViewportCenter: CGPoint = .zero
    @ObservationIgnored var currentViewportOffset: CGSize = .zero
    @ObservationIgnored var currentViewportScale: CGFloat = 1.0
    @ObservationIgnored var pendingInitialPDFLocation: FileLastLocation? = nil
    @ObservationIgnored var pendingInitialCanvasLocation: FileLastLocation? = nil
    @ObservationIgnored var canRecordLastLocation: Bool = false

    var isImageOnlySelection: Bool {
        !selectedImageIds.isEmpty
            && selectedStrokeIds.isEmpty
            && selectedFillIds.isEmpty
            && selectedShapeIds.isEmpty
            && selectedTextIds.isEmpty
    }
    final class BoundedImageCache {
        private let cache: NSCache<NSUUID, PlatformImage>
        private var trackedKeys: Set<UUID> = []

        init(totalCostLimit: Int, countLimit: Int) {
            let c = NSCache<NSUUID, PlatformImage>()
            c.totalCostLimit = totalCostLimit
            c.countLimit = countLimit
            self.cache = c
        }

        var totalCostLimit: Int { cache.totalCostLimit }
        var countLimit: Int { cache.countLimit }

        func updateLimits(totalCostLimit: Int, countLimit: Int) {
            cache.totalCostLimit = totalCostLimit
            cache.countLimit = countLimit
        }

        subscript(_ id: UUID) -> PlatformImage? {
            get {
                cache.object(forKey: id as NSUUID)
            }
            set {
                let key = id as NSUUID
                if let image = newValue {
                    cache.setObject(image, forKey: key, cost: Self.estimatedByteCost(of: image))
                    trackedKeys.insert(id)
                } else {
                    cache.removeObject(forKey: key)
                    trackedKeys.remove(id)
                }
            }
        }

        func removeValue(forKey id: UUID) {
            cache.removeObject(forKey: id as NSUUID)
            trackedKeys.remove(id)
        }

        func removeAll() {
            cache.removeAllObjects()
            trackedKeys.removeAll()
        }

        func prune(keeping activeIds: Set<UUID>) {
            for id in trackedKeys where !activeIds.contains(id) {
                cache.removeObject(forKey: id as NSUUID)
            }
            trackedKeys.formIntersection(activeIds)
        }

        static func estimatedByteCost(of image: PlatformImage) -> Int {
            #if os(iOS)
            if let cg = image.cgImage {
                return max(1, cg.bytesPerRow * cg.height)
            }
            let w = max(1, Int((image.size.width * image.scale).rounded()))
            let h = max(1, Int((image.size.height * image.scale).rounded()))
            return max(1, w * h * 4)
            #else
            if let rep = image.representations.first, rep.pixelsWide > 0, rep.pixelsHigh > 0 {
                return max(1, rep.pixelsWide * rep.pixelsHigh * 4)
            }
            let w = max(1, Int(image.size.width.rounded()))
            let h = max(1, Int(image.size.height.rounded()))
            return max(1, w * h * 4)
            #endif
        }
    }

    @ObservationIgnored var needsDefaultSceneCapture: Bool = false
    @ObservationIgnored let imageCache = BoundedImageCache(
        totalCostLimit: MemoryBudget.imageCacheLimitBytes(),
        countLimit: 64
    )
    @ObservationIgnored let spatialGrid = SpatialHashGrid(cellSize: 256)

    @ObservationIgnored var openFileURL: URL? {
        didSet {
            if let url = openFileURL { addRecent(url) }
        }
    }

    @ObservationIgnored let store: BoardStore
    @ObservationIgnored let fileLocationStore: FileLocationStore
    @ObservationIgnored private let userDefaults: UserDefaults
    #if os(iOS)
    @ObservationIgnored private var history = CanvasHistory(
        maxSnapshots: 60,
        maxRetainedBytes: 48 * 1024 * 1024
    )
    #else
    @ObservationIgnored private var history = CanvasHistory(
        maxSnapshots: 100,
        maxRetainedBytes: 128 * 1024 * 1024
    )
    #endif
    @ObservationIgnored private var isInitializing = true

    @ObservationIgnored private let recentKey = "recentFiles"
    @ObservationIgnored private let recentBoardIdsKey = "recentBoardIds"
    @ObservationIgnored private let maxRecent = 12
    @ObservationIgnored private let defaultsKey = "savedDefaults"
    @ObservationIgnored private let toolbarLayoutKey = "pinnedToolbarItems"
    @ObservationIgnored private let welcomeWalkthroughKey = "hasCompletedWelcomeWalkthrough_v1"
    @ObservationIgnored private let canvasWalkthroughKey = "hasCompletedCanvasWalkthrough_v1"
    @ObservationIgnored private let starterTissueSeededKey = "hasSeededStarterTissue_v1"
    @ObservationIgnored private let starterTissueIdKey = "starterTissueBoardId_v1"
    @ObservationIgnored private var continueWalkthroughOnCanvas = false

    @ObservationIgnored private var settingsSaveWorkItem: DispatchWorkItem?
    @ObservationIgnored private var saveWorkItem: DispatchWorkItem?
    @ObservationIgnored private var pendingAutoSaveBoardId: String?
    @ObservationIgnored private var markdownMetadataSyncWorkItem: DispatchWorkItem?
    @ObservationIgnored private var pendingMarkdownMetadataBoardId: String?
    @ObservationIgnored private var pendingMarkdownMetadataUpdateModified: Bool = false
    @ObservationIgnored private var crossWindowObservers: [NSObjectProtocol] = []

    /// Exposed for unit testing to verify whether an autosave is currently scheduled.
    var hasPendingAutoSave: Bool {
        saveWorkItem != nil || pendingAutoSaveBoardId != nil
    }
    #if os(macOS)
    @ObservationIgnored private var systemThemeObserver: NSObjectProtocol?
    #endif

    static let libraryDidChangeNotification = Notification.Name("com.tissuebox.libraryDidChange")
    static let boardContentDidSaveNotification = Notification.Name("com.tissuebox.boardContentDidSave")
    static let recentsDidChangeNotification = Notification.Name("com.tissuebox.recentsDidChange")
    static let appSettingsDidChangeNotification = Notification.Name("com.tissuebox.appSettingsDidChange")
    static let trimCanvasCachesNotification = Notification.Name("com.tissuebox.trimCanvasCaches")

    // Async thumbnail cache + in-flight deduplication
    @ObservationIgnored private let thumbnailCache = NSCache<NSString, PlatformImage>()
    @ObservationIgnored private let sceneThumbnailCache = NSCache<NSString, PlatformImage>()
    @ObservationIgnored private var inFlightSceneThumbnails: Set<String> = []
    @ObservationIgnored private var thumbnailKeys: Set<String> = []
    @ObservationIgnored private var inFlightThumbnails: Set<String> = []
    @ObservationIgnored private var thumbnailGenerations: [String: UInt64] = [:]
    @ObservationIgnored private let thumbnailQueue = DispatchQueue(label: "com.whiteboard.thumbnails", qos: .userInitiated)

    // Move / Resize / Rotate state
    @ObservationIgnored var isMoving: Bool = false
    @ObservationIgnored var isResizing: Bool = false
    @ObservationIgnored var resizeCorner: Int = 0  // 0=topLeft, 1=topRight, 2=bottomRight, 3=bottomLeft (or 0=start, 1=end for lines)
    @ObservationIgnored var resizeImageId: UUID?
    @ObservationIgnored var resizeShapeId: UUID?
    @ObservationIgnored var resizeStartRect: CGRect = .zero
    @ObservationIgnored var lastMovePoint: CGPoint = .zero
    @ObservationIgnored var pendingDeselectPoint: CGPoint?
    @ObservationIgnored private var moveSnapshotTaken: Bool = false
    @ObservationIgnored private var selectionRotationPivot: CGPoint?
    @ObservationIgnored private var rotatePivot: CGPoint = .zero
    @ObservationIgnored private var rotateStartPointerAngle: CGFloat = 0
    @ObservationIgnored private var rotateInitialSelectionAngle: CGFloat = 0
    @ObservationIgnored private var rotateSnapshotStrokes: [UUID: [CGPoint]] = [:]
    @ObservationIgnored private var rotateSnapshotFills: [UUID: [[CGPoint]]] = [:]
    @ObservationIgnored private var rotateSnapshotImages: [UUID: (center: CGPoint, size: CGSize, rotation: Double)] = [:]
    @ObservationIgnored private var rotateSnapshotShapes: [UUID: CanvasShape] = [:]
    @ObservationIgnored private var rotateSnapshotTexts: [UUID: (center: CGPoint, size: CGSize, rotation: Double)] = [:]
    @ObservationIgnored private var rotateSnapshotBoundary: [CGPoint] = []
    @ObservationIgnored private var rotateSnapshotTaken: Bool = false
    @ObservationIgnored private var cachedBoundConnectorIds: Set<UUID> = []

    private struct RotationHandleCacheKey: Equatable {
        let committedRevision: Int
        let selectedStrokeIds: Set<UUID>
        let selectedImageIds: Set<UUID>
        let selectedFillIds: Set<UUID>
        let selectedShapeIds: Set<UUID>
        let selectedTextIds: Set<UUID>
        let selectionBoundaryCount: Int
        let selectionBoundaryFirst: CGPoint?
        let selectionRotationAngleBits: UInt64
        let selectionRotationPivot: CGPoint?
        let isRotating: Bool
    }
    private struct CachedRotationHandleBase {
        let key: RotationHandleCacheKey
        let pivot: CGPoint
        let maxExtent: CGFloat
        let baseAngle: CGFloat
    }
    @ObservationIgnored private var cachedRotationHandleBase: CachedRotationHandleBase?
    @ObservationIgnored private var pdfSearchDebounceWorkItem: DispatchWorkItem?
    @ObservationIgnored private let pdfSearchQueue = DispatchQueue(label: "com.tissuebox.pdfSearch", qos: .userInitiated)

    /// Minimum canvas-space squared distance between consecutive raw stroke points.
    @ObservationIgnored private let minStrokePointDistanceSq: CGFloat = 1.25 * 1.25
    @ObservationIgnored private var lastRawStrokePoint: CGPoint? = nil

    enum PendingAction: Equatable {
        case open
        case export(ExportFormat)
        case importImage
    }

    enum ExportFormat: String { case png, jpeg, pdf }

    init(store: BoardStore = .shared, userDefaults: UserDefaults = .standard) {
        self.store = store
        self.userDefaults = userDefaults
        self.fileLocationStore = (userDefaults === UserDefaults.standard)
            ? .shared
            : FileLocationStore(userDefaults: userDefaults)
        let activeWindows = max(1, ActiveWindowRegistry.shared.windowCount)
        thumbnailCache.countLimit = 128
        thumbnailCache.totalCostLimit = MemoryBudget.thumbnailCacheLimitBytes(windowCount: activeWindows)
        sceneThumbnailCache.countLimit = 48
        sceneThumbnailCache.totalCostLimit = MemoryBudget.sceneThumbnailCacheLimitBytes(windowCount: activeWindows)
        #if os(iOS)
        imageCache.updateLimits(totalCostLimit: MemoryBudget.imageCacheLimitBytes(windowCount: activeWindows), countLimit: 64)
        #else
        imageCache.updateLimits(totalCostLimit: MemoryBudget.imageCacheLimitBytes(windowCount: activeWindows), countLimit: 128)
        #endif
        MemoryPressureCoordinator.shared.register(self)

        loadDefaults()
        loadToolbarLayout()
        loadBoards()
        loadRecents()
        if userDefaults.object(forKey: "tabbedSidebarVisible") != nil {
            isTabbedSidebarVisible = userDefaults.bool(forKey: "tabbedSidebarVisible")
        }
        appSettings.applyAppearance()
        isInitializing = false

        #if os(macOS)
        systemThemeObserver = DistributedNotificationCenter.default().addObserver(
            forName: NSNotification.Name("AppleInterfaceThemeChangedNotification"),
            object: nil,
            queue: .main
        ) { [weak self] _ in
            guard let self else { return }
            self.updateSystemDarkMode(AppSettings.detectSystemIsDark())
        }
        #endif

        let baseDirPath = store.baseDirectory.path
        let defaultsId = ObjectIdentifier(userDefaults)
        let nc = NotificationCenter.default

        crossWindowObservers.append(
            nc.addObserver(forName: Self.libraryDidChangeNotification, object: nil, queue: .main) { [weak self] note in
                guard let self else { return }
                if let sender = note.object as AnyObject?, sender === self { return }
                guard (note.userInfo?["baseDir"] as? String) == baseDirPath else { return }
                self.loadBoards()
                self.loadRecents()
                self.trashedBoards = self.store.loadTrash()
                if let trashId = self.selectedTabbedTrashId,
                   !self.trashedBoards.contains(where: { $0.id == trashId }) {
                    self.selectedTabbedTrashId = nil
                }
            }
        )
        crossWindowObservers.append(
            nc.addObserver(forName: Self.boardContentDidSaveNotification, object: nil, queue: .main) { [weak self] note in
                guard let self else { return }
                if let sender = note.object as AnyObject?, sender === self { return }
                guard (note.userInfo?["baseDir"] as? String) == baseDirPath,
                      let savedBoardId = note.userInfo?["boardId"] as? String,
                      savedBoardId == self.currentBoardId,
                      !self.showWelcome else { return }
                self.reloadBoardContentFromExternalWindow(id: savedBoardId)
            }
        )
        crossWindowObservers.append(
            nc.addObserver(forName: Self.recentsDidChangeNotification, object: nil, queue: .main) { [weak self] note in
                guard let self else { return }
                if let sender = note.object as AnyObject?, sender === self { return }
                guard (note.userInfo?["defaultsId"] as? ObjectIdentifier) == defaultsId else { return }
                self.loadRecents()
            }
        )
        crossWindowObservers.append(
            nc.addObserver(forName: Self.appSettingsDidChangeNotification, object: nil, queue: .main) { [weak self] note in
                guard let self else { return }
                if let sender = note.object as AnyObject?, sender === self { return }
                guard (note.userInfo?["defaultsId"] as? ObjectIdentifier) == defaultsId else { return }
                let prevInit = self.isInitializing
                self.isInitializing = true
                defer { self.isInitializing = prevInit }
                self.loadDefaults()
                self.loadToolbarLayout()
                self.appSettings.applyAppearance()
            }
        )
    }

    deinit {
        for observer in crossWindowObservers {
            NotificationCenter.default.removeObserver(observer)
        }
        #if os(macOS)
        if let observer = systemThemeObserver {
            DistributedNotificationCenter.default().removeObserver(observer)
        }
        #endif
    }

    /// Updates background watcher polling and active-state behavior when the app scene changes.
    func setAppSceneActive(_ active: Bool) {
        markdownWatcher.setAppActive(active)
    }

    /// Releases non-essential caches and backing stores in response to OS memory pressure or backgrounding.
    func handleMemoryPressure(level: MemoryPressureLevel) {
        thumbnailCache.removeAllObjects()
        thumbnailKeys.removeAll()
        sceneThumbnailCache.removeAllObjects()
        PDFCanvasCache.clearMetadataDocumentCache()
        PDFTextEngine.clearSearchLaneCache()
        pdfCache?.trimForMemoryPressure(keepVisiblePages: false)

        if level == .warning || level == .critical {
            imageCache.removeAll()
            PDFTextEngine.clearCache()
            pdfCache?.clearCaches()
            StrokeRenderer.clearFeatheredImageCache()
        }
        if level == .critical {
            history.trimForMemoryPressure(keepCount: 10)
            updateUndoRedo()
        }
        NotificationCenter.default.post(name: Self.trimCanvasCachesNotification, object: self)
    }

    func setThemeMode(_ mode: ThemeMode) {
        appSettings.themeMode = mode
        if appSettings.isDarkMode {
            appSettings.isWarmPaper = false
        }
        committedRevision &+= 1
    }

    func cycleCanvasBackground() {
        let order: [CanvasBackground] = [.none, .grid, .dots, .ruled]
        let idx = order.firstIndex(of: appSettings.canvasBackground) ?? 0
        appSettings.canvasBackground = order[(idx + 1) % order.count]
    }

    func cycleThemeMode() {
        setThemeMode(appSettings.themeMode.next)
    }

    func updateSystemDarkMode(_ isDark: Bool) {
        guard appSettings.systemIsDark != isDark else { return }
        let prevInitializing = isInitializing
        isInitializing = true
        appSettings.systemIsDark = isDark
        isInitializing = prevInitializing
        if appSettings.themeMode == .system {
            committedRevision &+= 1
        }
    }

    // MARK: - Configurable Toolbar Layout

    var unpinnedToolbarItems: [ToolbarItemID] {
        let pinnedSet = Set(pinnedToolbarItems)
        return ToolbarItemID.platformCases.filter { !pinnedSet.contains($0) }
    }

    private func loadToolbarLayout() {
        guard let data = userDefaults.data(forKey: toolbarLayoutKey),
              let decoded = try? JSONDecoder().decode([ToolbarItemID].self, from: data) else {
            pinnedToolbarItems = ToolbarItemID.defaultPinned
            return
        }
        let valid = Set(ToolbarItemID.platformCases)
        var seen = Set<ToolbarItemID>()
        let filtered = decoded
            .map { $0 == .select ? .pointer : $0 }
            .filter { valid.contains($0) && seen.insert($0).inserted }
        pinnedToolbarItems = filtered
    }

    private func saveToolbarLayout() {
        if let data = try? JSONEncoder().encode(pinnedToolbarItems) {
            userDefaults.set(data, forKey: toolbarLayoutKey)
        }
    }

    func pinToolbarItem(_ item: ToolbarItemID, before target: ToolbarItemID? = nil) {
        guard ToolbarItemID.platformCases.contains(item) else { return }
        if item == target { return }
        pinnedToolbarItems.removeAll { $0 == item }
        if let target, let idx = pinnedToolbarItems.firstIndex(of: target) {
            pinnedToolbarItems.insert(item, at: idx)
        } else {
            pinnedToolbarItems.append(item)
        }
        saveToolbarLayout()
    }

    func unpinToolbarItem(_ item: ToolbarItemID) {
        pinnedToolbarItems.removeAll { $0 == item }
        saveToolbarLayout()
    }

    var activeToolbarPreset: ToolbarPreset? {
        ToolbarPreset.allCases.first { preset in
            let valid = Set(ToolbarItemID.platformCases)
            let expected = preset.items.filter { valid.contains($0) }
            return pinnedToolbarItems == expected
        }
    }

    func applyToolbarPreset(_ preset: ToolbarPreset) {
        let valid = Set(ToolbarItemID.platformCases)
        pinnedToolbarItems = preset.items.filter { valid.contains($0) }
        saveToolbarLayout()
    }

    func resetToolbarLayout() {
        pinnedToolbarItems = ToolbarItemID.defaultPinned
        saveToolbarLayout()
    }

    private func scheduleSettingsSave() {
        guard !isInitializing else { return }
        settingsSaveWorkItem?.cancel()
        let item = DispatchWorkItem { [weak self] in
            self?.saveDefaults()
        }
        settingsSaveWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: item)
    }

    private func reportError(_ message: String) {
        if Thread.isMainThread {
            lastErrorMessage = message
        } else {
            DispatchQueue.main.async { [weak self] in
                self?.lastErrorMessage = message
            }
        }
    }

    // MARK: - Recents

    private func isManagedLibraryURL(_ url: URL) -> Bool {
        let isManagedDir = url.deletingLastPathComponent().resolvingSymlinksInPath().standardizedFileURL.path
            == store.baseDirectory.resolvingSymlinksInPath().standardizedFileURL.path
        guard isManagedDir else { return false }
        let boardId = url.deletingPathExtension().lastPathComponent
        return !boardId.isEmpty && boards.contains(where: { $0.id == boardId })
    }

    private func reboundManagedBoardURL(from url: URL, boardIds: Set<String>) -> URL? {
        let boardId = url.deletingPathExtension().lastPathComponent
        guard !boardId.isEmpty, boardIds.contains(boardId) else { return nil }
        if isManagedLibraryURL(url) {
            return store.boardURL(for: boardId)
        }
        // Recover entries from prior iOS sandbox container UUID rotations as long as they came
        // from Tissue Box's library directory rather than an external document location.
        let path = url.path
        let parentName = url.deletingLastPathComponent().lastPathComponent
        let isKnownLibraryContainer =
            url.pathExtension.lowercased() == "wb"
            && parentName == store.baseDirectory.lastPathComponent
            && (path.contains("/Containers/Data/Application/")
                || path.contains("/Documents/com.whiteboard.boards")
                || path.contains("/Library/Application Support/Tissue Box"))
        guard isKnownLibraryContainer else { return nil }
        return store.boardURL(for: boardId)
    }

    private func loadRecents() {
        let validBoardIds = Set(boards.map(\.id))
        if let idData = userDefaults.data(forKey: recentBoardIdsKey),
           let decodedIds = try? JSONDecoder().decode([String].self, from: idData) {
            var seen = Set<String>()
            var resolved: [URL] = []
            for id in decodedIds where !id.isEmpty && validBoardIds.contains(id) && seen.insert(id).inserted {
                resolved.append(store.boardURL(for: id))
                if resolved.count >= maxRecent { break }
            }
            recentFiles = resolved
            return
        }

        guard let data = userDefaults.data(forKey: recentKey) else {
            recentFiles = []
            return
        }
        let decoded: [URL]
        if let paths = try? JSONDecoder().decode([String].self, from: data) {
            decoded = paths.map { URL(fileURLWithPath: $0) }
        } else if let urls = (try? NSKeyedUnarchiver.unarchivedObject(ofClasses: [NSURL.self], from: data)) as? [URL] {
            decoded = urls
        } else {
            decoded = []
        }
        var seen = Set<String>()
        var migrated: [URL] = []
        for url in decoded {
            guard let rebound = reboundManagedBoardURL(from: url, boardIds: validBoardIds) else { continue }
            let boardId = rebound.deletingPathExtension().lastPathComponent
            guard seen.insert(boardId).inserted else { continue }
            migrated.append(rebound)
            if migrated.count >= maxRecent { break }
        }
        recentFiles = migrated
        if !migrated.isEmpty {
            let ids = migrated.map { $0.deletingPathExtension().lastPathComponent }
            if let encodedIds = try? JSONEncoder().encode(ids) {
                userDefaults.set(encodedIds, forKey: recentBoardIdsKey)
            }
        }
    }

    private func saveRecents() {
        let ids = recentFiles.map { $0.deletingPathExtension().lastPathComponent }
        if let idData = try? JSONEncoder().encode(ids) {
            userDefaults.set(idData, forKey: recentBoardIdsKey)
        }
        let paths = recentFiles.map(\.path)
        if let data = try? JSONEncoder().encode(paths) {
            userDefaults.set(data, forKey: recentKey)
        }
        NotificationCenter.default.post(
            name: Self.recentsDidChangeNotification,
            object: self,
            userInfo: ["defaultsId": ObjectIdentifier(userDefaults)]
        )
    }

    func addRecent(_ url: URL) {
        // Strictly allow only files that have been added to the Tissue Box library
        guard isManagedLibraryURL(url) else { return }
        let normalizedPath = url.standardizedFileURL.path
        let targetId = url.deletingPathExtension().lastPathComponent
        var files = recentFiles.filter { isManagedLibraryURL($0) }
        files.removeAll { existing in
            if existing.standardizedFileURL.path == normalizedPath || existing.path == url.path {
                return true
            }
            if existing.deletingPathExtension().lastPathComponent == targetId {
                return true
            }
            return false
        }
        files.insert(url, at: 0)
        if files.count > maxRecent { files = Array(files.prefix(maxRecent)) }
        recentFiles = files
        saveRecents()
    }

    // MARK: - Portable Settings Export / Import & Defaults

    static let portableSettingsFormat = "tissue-box-settings"
    static let portableSettingsVersion = 1

    enum SettingsImportError: LocalizedError {
        case invalidJSON
        case unsupportedFormat(String)
        case unsupportedVersion(Int)
        case emptyPayload

        var errorDescription: String? {
            switch self {
            case .invalidJSON:
                return "The selected file is not a valid Whiteboard settings JSON file."
            case .unsupportedFormat(let fmt):
                return "Unsupported settings file format (\(fmt))."
            case .unsupportedVersion(let ver):
                return "This settings file was created by a newer version (schema v\(ver))."
            case .emptyPayload:
                return "This file does not contain any recognizable Whiteboard settings."
            }
        }
    }

    struct PortableAppSettings: Codable, Equatable {
        var canvasBackground: String?
        var canvasBackgroundSize: Double?
        var strokeSmoothing: Double?
        var isDarkMode: Bool?
        var themeMode: String?
        var isWarmPaper: Bool?
        var toolbarDockEdge: String?
        var touchPanMode: String?
        var showToolPointerShadow: Bool?
        var showZoomIndicator: Bool?
        var enableShapeDetection: Bool?
        var revealSettingsOnSingleTap: Bool?
        var autoHideToolOptionsOnDraw: Bool?
        var pencilOnly: Bool?
        var exportThemeMode: String?
        var showPDFPageShadow: Bool?
        var defaultPDFScrollMode: String?
        var defaultPDFZoomMode: String?
        var defaultPDFAppearance: String?
        var defaultPDFZoomLocked: Bool?
        var defaultShowPDFSidebar: Bool?
        var defaultMarkdownViewMode: String?
        var markdownDoubleClickToEdit: Bool?
        var tabbedSwipeLeftAction: String?
        var tabbedSwipeLeftSecondaryAction: String?
        var tabbedSwipeRightAction: String?
        var tabbedSwipeRightSecondaryAction: String?
        var enableDiagnosticLogs: Bool?
    }

    struct PortablePenSettings: Codable, Equatable {
        var lightColor: CodableColor?
        var darkColor: CodableColor?
        var thickness: CGFloat?
        var presetIndex: Int?
        var lightPresets: [CodableColor]?
        var darkPresets: [CodableColor]?
    }

    struct PortableFillSettings: Codable, Equatable {
        var lightColor: CodableColor?
        var darkColor: CodableColor?
        var opacity: Double?
        var gapTolerance: CGFloat?
        var overlapMode: String?
        var autoCloseDrawnShape: Bool?
        var drawOutline: Bool?
        var presetIndex: Int?
        var lightPresets: [CodableColor]?
        var darkPresets: [CodableColor]?
    }

    struct PortableShapeSettings: Codable, Equatable {
        var kind: String?
        var lightColor: CodableColor?
        var darkColor: CodableColor?
        var lineWidth: CGFloat?
        var isFilled: Bool?
        var connectorStyle: String?
        var startArrowhead: String?
        var endArrowhead: String?
        var strokeDash: String?
        var presetIndex: Int?
        var lightPresets: [CodableColor]?
        var darkPresets: [CodableColor]?
    }

    struct PortableTextSettings: Codable, Equatable {
        var lightColor: CodableColor?
        var darkColor: CodableColor?
        var fontSize: CGFloat?
        var isBold: Bool?
        var presetIndex: Int?
        var lightPresets: [CodableColor]?
        var darkPresets: [CodableColor]?
    }

    struct PortableEraserSettings: Codable, Equatable {
        var mode: String?
        var size: CGFloat?
        var eraseTarget: String?
    }

    struct PortableHighlighterSettings: Codable, Equatable {
        var lightColor: CodableColor?
        var darkColor: CodableColor?
        var thickness: CGFloat?
        var opacity: Double?
        var presetIndex: Int?
        var lightPresets: [CodableColor]?
        var darkPresets: [CodableColor]?
    }

    struct PortableSettingsFile: Codable, Equatable {
        var format: String?
        var version: Int?
        var exportedAt: String?
        var appSettings: PortableAppSettings?
        var currentTool: String?
        var pen: PortablePenSettings?
        var sharpie: PortablePenSettings?
        var highlighter: PortableHighlighterSettings?
        var fill: PortableFillSettings?
        var shape: PortableShapeSettings?
        var text: PortableTextSettings?
        var eraser: PortableEraserSettings?
        var pinnedToolbarItems: [String]?

        var hasAnySettingsSection: Bool {
            appSettings != nil || currentTool != nil || pen != nil || sharpie != nil ||
            highlighter != nil || fill != nil || shape != nil || text != nil || eraser != nil || pinnedToolbarItems != nil
        }
    }

    private func clampColor(_ c: CodableColor) -> CodableColor {
        let clamped = Color(
            .sRGB,
            red: min(max(c.r, 0), 1),
            green: min(max(c.g, 0), 1),
            blue: min(max(c.b, 0), 1),
            opacity: min(max(c.a, 0), 1)
        )
        return CodableColor(clamped)
    }

    private static func parseDockEdge(_ raw: String) -> ToolbarDockEdge? {
        switch raw.lowercased() {
        case "top": return .top
        case "bottom": return .bottom
        case "left": return .left
        case "right": return .right
        default: return nil
        }
    }

    private static func parseFillOverlapMode(_ raw: String) -> FillOverlapMode? {
        switch raw.lowercased() {
        case "replace": return .replace
        case "blend": return .blend
        default: return nil
        }
    }

    private static func parseEraserMode(_ raw: String) -> EraserMode? {
        switch raw.lowercased() {
        case "partial": return .partial
        case "full", "full stroke": return .full
        default: return nil
        }
    }

    private static func parseEraseTarget(_ raw: String) -> EraseTarget? {
        switch raw.lowercased() {
        case "all": return .all
        case "pen": return .pen
        case "sharpie": return .sharpie
        case "highlighter": return .highlighter
        case "fill": return .fill
        default: return nil
        }
    }

    func makePortableSettingsFile(includeTimestamp: Bool = true) -> PortableSettingsFile {
        let formatter = ISO8601DateFormatter()
        let dockStr: String = {
            switch appSettings.toolbarDockEdge {
            case .top: return "top"
            case .bottom: return "bottom"
            case .left: return "left"
            case .right: return "right"
            }
        }()
        let overlapStr = fillSettings.overlapMode == .blend ? "blend" : "replace"
        let eraserModeStr = eraserSettings.mode == .partial ? "partial" : "full"
        let eraseTargetStr: String = {
            switch eraserSettings.eraseTarget {
            case .all: return "all"
            case .pen: return "pen"
            case .sharpie: return "sharpie"
            case .highlighter: return "highlighter"
            case .fill: return "fill"
            }
        }()

        return PortableSettingsFile(
            format: Self.portableSettingsFormat,
            version: Self.portableSettingsVersion,
            exportedAt: includeTimestamp ? formatter.string(from: Date()) : nil,
            appSettings: PortableAppSettings(
                canvasBackground: appSettings.canvasBackground.rawValue,
                canvasBackgroundSize: appSettings.canvasBackgroundSize,
                strokeSmoothing: appSettings.strokeSmoothing,
                isDarkMode: appSettings.isDarkMode,
                themeMode: appSettings.themeMode.rawValue,
                isWarmPaper: appSettings.isWarmPaper,
                toolbarDockEdge: dockStr,
                touchPanMode: appSettings.touchPanMode.rawValue,
                showToolPointerShadow: appSettings.showToolPointerShadow,
                showZoomIndicator: appSettings.showZoomIndicator,
                enableShapeDetection: appSettings.enableShapeDetection,
                revealSettingsOnSingleTap: appSettings.revealSettingsOnSingleTap,
                autoHideToolOptionsOnDraw: appSettings.autoHideToolOptionsOnDraw,
                pencilOnly: appSettings.pencilOnly,
                exportThemeMode: appSettings.exportThemeMode.rawValue,
                showPDFPageShadow: appSettings.showPDFPageShadow,
                defaultPDFScrollMode: appSettings.defaultPDFScrollMode.rawValue,
                defaultPDFZoomMode: appSettings.defaultPDFZoomMode.rawValue,
                defaultPDFAppearance: appSettings.defaultPDFAppearance.rawValue,
                defaultPDFZoomLocked: appSettings.defaultPDFZoomLocked,
                defaultShowPDFSidebar: appSettings.defaultShowPDFSidebar,
                defaultMarkdownViewMode: appSettings.defaultMarkdownViewMode.rawValue,
                markdownDoubleClickToEdit: appSettings.markdownDoubleClickToEdit,
                tabbedSwipeLeftAction: appSettings.tabbedSwipeLeftAction.rawValue,
                tabbedSwipeLeftSecondaryAction: appSettings.tabbedSwipeLeftSecondaryAction.rawValue,
                tabbedSwipeRightAction: appSettings.tabbedSwipeRightAction.rawValue,
                tabbedSwipeRightSecondaryAction: appSettings.tabbedSwipeRightSecondaryAction.rawValue,
                enableDiagnosticLogs: appSettings.enableDiagnosticLogs
            ),
            currentTool: currentTool.rawValue,
            pen: PortablePenSettings(
                lightColor: CodableColor(penSettings.lightColor),
                darkColor: CodableColor(penSettings.darkColor),
                thickness: penSettings.thickness,
                presetIndex: penPresetIndex,
                lightPresets: penSettings.lightPresets.map { CodableColor($0) },
                darkPresets: penSettings.darkPresets.map { CodableColor($0) }
            ),
            sharpie: PortablePenSettings(
                lightColor: CodableColor(sharpieSettings.lightColor),
                darkColor: CodableColor(sharpieSettings.darkColor),
                thickness: sharpieSettings.thickness,
                presetIndex: sharpiePresetIndex,
                lightPresets: sharpieSettings.lightPresets.map { CodableColor($0) },
                darkPresets: sharpieSettings.darkPresets.map { CodableColor($0) }
            ),
            highlighter: PortableHighlighterSettings(
                lightColor: CodableColor(highlighterSettings.lightColor),
                darkColor: CodableColor(highlighterSettings.darkColor),
                thickness: highlighterSettings.thickness,
                opacity: highlighterSettings.opacity,
                presetIndex: highlighterPresetIndex,
                lightPresets: highlighterSettings.lightPresets.map { CodableColor($0) },
                darkPresets: highlighterSettings.darkPresets.map { CodableColor($0) }
            ),
            fill: PortableFillSettings(
                lightColor: CodableColor(fillSettings.lightColor),
                darkColor: CodableColor(fillSettings.darkColor),
                opacity: fillSettings.opacity,
                gapTolerance: fillSettings.gapTolerance,
                overlapMode: overlapStr,
                autoCloseDrawnShape: fillSettings.autoCloseDrawnShape,
                drawOutline: fillSettings.drawOutline,
                presetIndex: fillPresetIndex,
                lightPresets: fillSettings.lightPresets.map { CodableColor($0) },
                darkPresets: fillSettings.darkPresets.map { CodableColor($0) }
            ),
            shape: PortableShapeSettings(
                kind: shapeSettings.kind.rawValue,
                lightColor: CodableColor(shapeSettings.lightColor),
                darkColor: CodableColor(shapeSettings.darkColor),
                lineWidth: shapeSettings.lineWidth,
                isFilled: shapeSettings.isFilled,
                connectorStyle: shapeSettings.connectorStyle.rawValue,
                startArrowhead: shapeSettings.startArrowhead.rawValue,
                endArrowhead: shapeSettings.endArrowhead.rawValue,
                strokeDash: shapeSettings.strokeDash.rawValue,
                presetIndex: shapePresetIndex,
                lightPresets: shapeSettings.lightPresets.map { CodableColor($0) },
                darkPresets: shapeSettings.darkPresets.map { CodableColor($0) }
            ),
            text: PortableTextSettings(
                lightColor: CodableColor(textSettings.lightColor),
                darkColor: CodableColor(textSettings.darkColor),
                fontSize: textSettings.fontSize,
                isBold: textSettings.isBold,
                presetIndex: textPresetIndex,
                lightPresets: textSettings.lightPresets.map { CodableColor($0) },
                darkPresets: textSettings.darkPresets.map { CodableColor($0) }
            ),
            eraser: PortableEraserSettings(
                mode: eraserModeStr,
                size: eraserSettings.size,
                eraseTarget: eraseTargetStr
            ),
            pinnedToolbarItems: pinnedToolbarItems.map(\.rawValue)
        )
    }

    /// Exports all global app settings, tool configurations, color presets, and toolbar layout
    /// as a portable JSON document compatible with macOS, iOS, and Web.
    func exportSettingsData() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return try encoder.encode(makePortableSettingsFile(includeTimestamp: true))
    }

    /// Imports a portable settings JSON document, validates it, applies all settings immediately,
    /// and persists them to UserDefaults.
    func importSettingsData(_ data: Data) throws {
        let decoded: PortableSettingsFile
        do {
            decoded = try JSONDecoder().decode(PortableSettingsFile.self, from: data)
        } catch {
            throw SettingsImportError.invalidJSON
        }

        if let fmt = decoded.format, fmt != Self.portableSettingsFormat {
            throw SettingsImportError.unsupportedFormat(fmt)
        }
        if let ver = decoded.version, ver > Self.portableSettingsVersion {
            throw SettingsImportError.unsupportedVersion(ver)
        }
        guard decoded.hasAnySettingsSection else {
            throw SettingsImportError.emptyPayload
        }

        applyPortableSettings(decoded, persistImmediately: true)
    }

    private func applyPortableSettings(_ file: PortableSettingsFile, persistImmediately: Bool) {
        let prevInitializing = isInitializing
        isInitializing = true
        defer {
            isInitializing = prevInitializing
            if persistImmediately {
                saveDefaults()
                saveToolbarLayout()
            }
        }

        if let app = file.appSettings {
            if let bgRaw = app.canvasBackground?.lowercased(), let bg = CanvasBackground(rawValue: bgRaw) {
                appSettings.canvasBackground = bg
            }
            if let bgSize = app.canvasBackgroundSize {
                appSettings.canvasBackgroundSize = AppSettings.clampedCanvasBackgroundSize(bgSize)
            }
            if let modeRaw = app.themeMode?.lowercased(), let mode = ThemeMode(rawValue: modeRaw) {
                appSettings.themeMode = mode
            } else if let dark = app.isDarkMode {
                appSettings.themeMode = dark ? .dark : .light
            }
            if let warm = app.isWarmPaper {
                appSettings.isWarmPaper = warm
            }
            if let edgeRaw = app.toolbarDockEdge, let edge = Self.parseDockEdge(edgeRaw) {
                appSettings.toolbarDockEdge = edge
            }
            if let panRaw = app.touchPanMode, let panMode = CanvasTouchPanMode(rawValue: panRaw) {
                appSettings.touchPanMode = panMode
            }
            if let showShadow = app.showToolPointerShadow {
                appSettings.showToolPointerShadow = showShadow
            }
            if let showZoom = app.showZoomIndicator {
                appSettings.showZoomIndicator = showZoom
            }
            if let shapeDetect = app.enableShapeDetection {
                appSettings.enableShapeDetection = shapeDetect
            }
            if let smoothing = app.strokeSmoothing {
                appSettings.strokeSmoothing = AppSettings.clampedStrokeSmoothing(smoothing)
            }
            if let tap = app.revealSettingsOnSingleTap {
                appSettings.revealSettingsOnSingleTap = tap
            }
            if let autoHide = app.autoHideToolOptionsOnDraw {
                appSettings.autoHideToolOptionsOnDraw = autoHide
            }
            if let expRaw = app.exportThemeMode, let expMode = ExportThemeMode(rawValue: expRaw) {
                appSettings.exportThemeMode = expMode
            }
            if let po = app.pencilOnly {
                appSettings.pencilOnly = po
            }
            if let shadow = app.showPDFPageShadow {
                appSettings.showPDFPageShadow = shadow
            }
            if let scrollRaw = app.defaultPDFScrollMode, let scrollMode = PDFScrollMode(rawValue: scrollRaw) {
                appSettings.defaultPDFScrollMode = scrollMode
            }
            if let zoomRaw = app.defaultPDFZoomMode, let zoomMode = PDFZoomMode(rawValue: zoomRaw) {
                appSettings.defaultPDFZoomMode = zoomMode
            }
            if let appearanceRaw = app.defaultPDFAppearance, let appearance = PDFPageAppearance(rawValue: appearanceRaw) {
                appSettings.defaultPDFAppearance = appearance
            }
            if let zoomLocked = app.defaultPDFZoomLocked {
                appSettings.defaultPDFZoomLocked = zoomLocked
            }
            if let showSidebar = app.defaultShowPDFSidebar {
                appSettings.defaultShowPDFSidebar = showSidebar
            }
            if let mdModeRaw = app.defaultMarkdownViewMode, let mdMode = MarkdownViewMode(rawValue: mdModeRaw) {
                appSettings.defaultMarkdownViewMode = mdMode
            }
            if let dblEdit = app.markdownDoubleClickToEdit {
                appSettings.markdownDoubleClickToEdit = dblEdit
            }
            if let raw = app.tabbedSwipeLeftAction, let val = TabbedSwipeAction(rawValue: raw) {
                appSettings.tabbedSwipeLeftAction = val
            }
            if let raw = app.tabbedSwipeLeftSecondaryAction, let val = TabbedSwipeAction(rawValue: raw) {
                appSettings.tabbedSwipeLeftSecondaryAction = val
            }
            if let raw = app.tabbedSwipeRightAction, let val = TabbedSwipeAction(rawValue: raw) {
                appSettings.tabbedSwipeRightAction = val
            }
            if let raw = app.tabbedSwipeRightSecondaryAction, let val = TabbedSwipeAction(rawValue: raw) {
                appSettings.tabbedSwipeRightSecondaryAction = val
            }
            if let diagEnabled = app.enableDiagnosticLogs {
                appSettings.enableDiagnosticLogs = diagEnabled
            }
        }

        func paddedPresets(_ loaded: [CodableColor], defaults: [Color]) -> [Color] {
            var colors = loaded.map { clampColor($0).color }
            while colors.count < defaults.count {
                colors.append(defaults[colors.count])
            }
            return colors
        }

        if let pen = file.pen {
            if let lp = pen.lightPresets, !lp.isEmpty {
                penSettings.lightPresets = paddedPresets(lp, defaults: PenSettings().lightPresets)
            }
            if let dp = pen.darkPresets, !dp.isEmpty {
                penSettings.darkPresets = paddedPresets(dp, defaults: PenSettings().darkPresets)
            }
            if let lc = pen.lightColor { penSettings.lightColor = clampColor(lc).color }
            if let dc = pen.darkColor { penSettings.darkColor = clampColor(dc).color }
            if let t = pen.thickness, t > 0 { penSettings.thickness = min(max(t, 1), 24) }
            if let idx = pen.presetIndex, penSettings.lightPresets.indices.contains(idx) {
                penPresetIndex = idx
            }
        }

        if let sharpie = file.sharpie {
            if let lp = sharpie.lightPresets, !lp.isEmpty {
                sharpieSettings.lightPresets = paddedPresets(lp, defaults: SharpieSettings().lightPresets)
            }
            if let dp = sharpie.darkPresets, !dp.isEmpty {
                sharpieSettings.darkPresets = paddedPresets(dp, defaults: SharpieSettings().darkPresets)
            }
            if let lc = sharpie.lightColor { sharpieSettings.lightColor = clampColor(lc).color }
            if let dc = sharpie.darkColor { sharpieSettings.darkColor = clampColor(dc).color }
            if let t = sharpie.thickness, t > 0 { sharpieSettings.thickness = min(max(t, 1), 24) }
            if let idx = sharpie.presetIndex, sharpieSettings.lightPresets.indices.contains(idx) {
                sharpiePresetIndex = idx
            }
        }

        if let hl = file.highlighter {
            if let lp = hl.lightPresets, !lp.isEmpty {
                highlighterSettings.lightPresets = paddedPresets(lp, defaults: HighlighterSettings().lightPresets)
            }
            if let dp = hl.darkPresets, !dp.isEmpty {
                highlighterSettings.darkPresets = paddedPresets(dp, defaults: HighlighterSettings().darkPresets)
            }
            if let lc = hl.lightColor { highlighterSettings.lightColor = clampColor(lc).color }
            if let dc = hl.darkColor { highlighterSettings.darkColor = clampColor(dc).color }
            if let t = hl.thickness, t > 0 { highlighterSettings.thickness = min(max(t, 4), 60) }
            if let op = hl.opacity { highlighterSettings.opacity = min(max(op, 0.15), 0.75) }
            if let idx = hl.presetIndex, highlighterSettings.lightPresets.indices.contains(idx) {
                highlighterPresetIndex = idx
            }
        }

        if let fill = file.fill {
            if let lp = fill.lightPresets, !lp.isEmpty {
                fillSettings.lightPresets = paddedPresets(lp, defaults: FillSettings().lightPresets)
            }
            if let dp = fill.darkPresets, !dp.isEmpty {
                fillSettings.darkPresets = paddedPresets(dp, defaults: FillSettings().darkPresets)
            }
            if let lc = fill.lightColor { fillSettings.lightColor = clampColor(lc).color }
            if let dc = fill.darkColor { fillSettings.darkColor = clampColor(dc).color }
            if let op = fill.opacity { fillSettings.opacity = min(max(op, 0.1), 1.0) }
            if let gap = fill.gapTolerance { fillSettings.gapTolerance = min(max(gap, 0), 20) }
            if let omRaw = fill.overlapMode, let om = Self.parseFillOverlapMode(omRaw) {
                fillSettings.overlapMode = om
            }
            if let ac = fill.autoCloseDrawnShape { fillSettings.autoCloseDrawnShape = ac }
            if let doOutline = fill.drawOutline { fillSettings.drawOutline = doOutline }
            if let idx = fill.presetIndex, fillSettings.lightPresets.indices.contains(idx) {
                fillPresetIndex = idx
            }
        }

        if let shape = file.shape {
            if let lp = shape.lightPresets, !lp.isEmpty {
                shapeSettings.lightPresets = paddedPresets(lp, defaults: ShapeSettings().lightPresets)
            }
            if let dp = shape.darkPresets, !dp.isEmpty {
                shapeSettings.darkPresets = paddedPresets(dp, defaults: ShapeSettings().darkPresets)
            }
            if let kindRaw = shape.kind?.lowercased(), let kind = ShapeKind(rawValue: kindRaw) {
                shapeSettings.kind = kind
            }
            if let lc = shape.lightColor { shapeSettings.lightColor = clampColor(lc).color }
            if let dc = shape.darkColor { shapeSettings.darkColor = clampColor(dc).color }
            if let lw = shape.lineWidth, lw > 0 { shapeSettings.lineWidth = min(max(lw, 1), 24) }
            if let filled = shape.isFilled { shapeSettings.isFilled = filled }
            if let styleRaw = shape.connectorStyle?.lowercased(), let style = ConnectorStyle(rawValue: styleRaw) {
                shapeSettings.connectorStyle = style
            }
            if let startRaw = shape.startArrowhead,
               let head = ConnectorArrowhead(rawValue: startRaw) ?? ConnectorArrowhead.allCases.first(where: { $0.rawValue.lowercased() == startRaw.lowercased() }) {
                shapeSettings.startArrowhead = head
            }
            if let endRaw = shape.endArrowhead,
               let head = ConnectorArrowhead(rawValue: endRaw) ?? ConnectorArrowhead.allCases.first(where: { $0.rawValue.lowercased() == endRaw.lowercased() }) {
                shapeSettings.endArrowhead = head
            }
            if let dashRaw = shape.strokeDash?.lowercased(), let dash = StrokeDashStyle(rawValue: dashRaw) {
                shapeSettings.strokeDash = dash
            }
            if let idx = shape.presetIndex, shapeSettings.lightPresets.indices.contains(idx) {
                shapePresetIndex = idx
            }
        }

        if let text = file.text {
            if let lp = text.lightPresets, !lp.isEmpty {
                textSettings.lightPresets = paddedPresets(lp, defaults: TextSettings().lightPresets)
            }
            if let dp = text.darkPresets, !dp.isEmpty {
                textSettings.darkPresets = paddedPresets(dp, defaults: TextSettings().darkPresets)
            }
            if let lc = text.lightColor { textSettings.lightColor = clampColor(lc).color }
            if let dc = text.darkColor { textSettings.darkColor = clampColor(dc).color }
            if let fs = text.fontSize, fs > 0 { textSettings.fontSize = min(max(fs, 10), 96) }
            if let bold = text.isBold { textSettings.isBold = bold }
            if let idx = text.presetIndex, textSettings.lightPresets.indices.contains(idx) {
                textPresetIndex = idx
            }
        }

        if let eraser = file.eraser {
            if let modeRaw = eraser.mode, let mode = Self.parseEraserMode(modeRaw) {
                eraserSettings.mode = mode
            }
            if let size = eraser.size, size > 0 { eraserSettings.size = min(max(size, 2), 64) }
            if let targetRaw = eraser.eraseTarget, let target = Self.parseEraseTarget(targetRaw) {
                eraserSettings.eraseTarget = target
            }
        }

        if let toolRaw = file.currentTool?.lowercased(), let tool = Tool(rawValue: toolRaw) {
            currentTool = tool
            if tool.isSelectionTool {
                lastSelectionTool = tool
            }
        }

        if let rawItems = file.pinnedToolbarItems {
            let valid = Set(ToolbarItemID.platformCases)
            var seen = Set<ToolbarItemID>()
            let filtered = rawItems.compactMap { ToolbarItemID(rawValue: $0) }
                .map { $0 == .select ? .pointer : $0 }
                .filter { valid.contains($0) && seen.insert($0).inserted }
            if !filtered.isEmpty {
                pinnedToolbarItems = filtered
            }
        }
    }

    struct SettingsSnapshot: Codable {
        let penLightColor: CodableColor
        let penDarkColor: CodableColor
        let penThickness: CGFloat
        let sharpieLightColor: CodableColor?
        let sharpieDarkColor: CodableColor?
        let sharpieThickness: CGFloat?
        let eraserSize: CGFloat
        let eraserMode: String
        let eraseTarget: String?
        let canvasBg: String
        let isDarkMode: Bool
        let revealSettingsOnSingleTap: Bool
        let pencilOnly: Bool?
        let penPresetIndex: Int?
        let sharpiePresetIndex: Int?
        let currentTool: String

        enum CodingKeys: String, CodingKey {
            case penLightColor, penDarkColor, penThickness,
                 sharpieLightColor, sharpieDarkColor, sharpieThickness,
                 eraserSize, eraserMode, eraseTarget, canvasBg, isDarkMode, revealSettingsOnSingleTap, pencilOnly,
                 penPresetIndex, sharpiePresetIndex, currentTool
        }

        init(
            penLightColor: CodableColor, penDarkColor: CodableColor, penThickness: CGFloat,
            sharpieLightColor: CodableColor?, sharpieDarkColor: CodableColor?, sharpieThickness: CGFloat?,
            eraserSize: CGFloat, eraserMode: String, eraseTarget: String?, canvasBg: String,
            isDarkMode: Bool, revealSettingsOnSingleTap: Bool, pencilOnly: Bool?,
            penPresetIndex: Int?, sharpiePresetIndex: Int?, currentTool: String
        ) {
            self.penLightColor = penLightColor
            self.penDarkColor = penDarkColor
            self.penThickness = penThickness
            self.sharpieLightColor = sharpieLightColor
            self.sharpieDarkColor = sharpieDarkColor
            self.sharpieThickness = sharpieThickness
            self.eraserSize = eraserSize
            self.eraserMode = eraserMode
            self.eraseTarget = eraseTarget
            self.canvasBg = canvasBg
            self.isDarkMode = isDarkMode
            self.revealSettingsOnSingleTap = revealSettingsOnSingleTap
            self.pencilOnly = pencilOnly
            self.penPresetIndex = penPresetIndex
            self.sharpiePresetIndex = sharpiePresetIndex
            self.currentTool = currentTool
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            penLightColor = try c.decode(CodableColor.self, forKey: .penLightColor)
            penDarkColor = try c.decode(CodableColor.self, forKey: .penDarkColor)
            penThickness = try c.decode(CGFloat.self, forKey: .penThickness)
            sharpieLightColor = try c.decodeIfPresent(CodableColor.self, forKey: .sharpieLightColor)
            sharpieDarkColor = try c.decodeIfPresent(CodableColor.self, forKey: .sharpieDarkColor)
            sharpieThickness = try c.decodeIfPresent(CGFloat.self, forKey: .sharpieThickness)
            eraserSize = try c.decode(CGFloat.self, forKey: .eraserSize)
            eraserMode = try c.decode(String.self, forKey: .eraserMode)
            eraseTarget = try c.decodeIfPresent(String.self, forKey: .eraseTarget)
            canvasBg = try c.decode(String.self, forKey: .canvasBg)
            isDarkMode = try c.decode(Bool.self, forKey: .isDarkMode)
            revealSettingsOnSingleTap = try c.decodeIfPresent(Bool.self, forKey: .revealSettingsOnSingleTap) ?? false
            pencilOnly = try c.decodeIfPresent(Bool.self, forKey: .pencilOnly)
            penPresetIndex = try c.decodeIfPresent(Int.self, forKey: .penPresetIndex)
            sharpiePresetIndex = try c.decodeIfPresent(Int.self, forKey: .sharpiePresetIndex)
            currentTool = try c.decodeIfPresent(String.self, forKey: .currentTool) ?? Tool.pen.rawValue
        }
    }

    func saveDefaults() {
        let portable = makePortableSettingsFile(includeTimestamp: false)
        if let data = try? JSONEncoder().encode(portable) {
            userDefaults.set(data, forKey: defaultsKey)
        }
        userDefaults.set(appSettings.showPDFPageShadow, forKey: "pdfShowPageShadow")
        NotificationCenter.default.post(
            name: Self.appSettingsDidChangeNotification,
            object: self,
            userInfo: ["defaultsId": ObjectIdentifier(userDefaults)]
        )
    }

    func loadDefaults() {
        if let legacyShadow = userDefaults.object(forKey: "pdfShowPageShadow") as? Bool {
            appSettings.showPDFPageShadow = legacyShadow
        }
        guard let data = userDefaults.data(forKey: defaultsKey) else { return }
        // Modern full portable format
        if let portable = try? JSONDecoder().decode(PortableSettingsFile.self, from: data),
           portable.format == Self.portableSettingsFormat || portable.hasAnySettingsSection {
            applyPortableSettings(portable, persistImmediately: false)
            return
        }
        // Legacy SettingsSnapshot fallback
        guard let s = try? JSONDecoder().decode(SettingsSnapshot.self, from: data) else { return }
        penSettings.lightColor = s.penLightColor.color
        penSettings.darkColor = s.penDarkColor.color
        penSettings.thickness = s.penThickness
        if let sl = s.sharpieLightColor { sharpieSettings.lightColor = sl.color }
        if let sd = s.sharpieDarkColor { sharpieSettings.darkColor = sd.color }
        if let st = s.sharpieThickness { sharpieSettings.thickness = st }
        eraserSettings.size = s.eraserSize
        eraserSettings.mode = EraserMode(rawValue: s.eraserMode) ?? .full
        if let et = s.eraseTarget { eraserSettings.eraseTarget = EraseTarget(rawValue: et) ?? .all }
        appSettings.canvasBackground = CanvasBackground(rawValue: s.canvasBg) ?? .grid
        appSettings.isDarkMode = s.isDarkMode
        appSettings.revealSettingsOnSingleTap = s.revealSettingsOnSingleTap
        if let po = s.pencilOnly { appSettings.pencilOnly = po }
        if let pIdx = s.penPresetIndex, penSettings.lightPresets.indices.contains(pIdx) {
            penPresetIndex = pIdx
        } else {
            let target = appSettings.isDarkMode ? s.penDarkColor : s.penLightColor
            penPresetIndex = closestPresetIndex(to: target, in: penPresets)
        }
        if let sIdx = s.sharpiePresetIndex, sharpieSettings.lightPresets.indices.contains(sIdx) {
            sharpiePresetIndex = sIdx
        } else if let sc = appSettings.isDarkMode ? s.sharpieDarkColor : s.sharpieLightColor {
            sharpiePresetIndex = closestPresetIndex(to: sc, in: sharpiePresets)
        }
        currentTool = Tool(rawValue: s.currentTool) ?? .pen
        if currentTool.isSelectionTool {
            lastSelectionTool = currentTool
        }
    }

    private func closestPresetIndex(to target: CodableColor, in candidates: [Color]) -> Int {
        var bestIdx = 0
        var bestDist = Double.infinity
        for (j, c) in candidates.enumerated() {
            let pc = CodableColor(c)
            let d = (target.r - pc.r) * (target.r - pc.r) + (target.g - pc.g) * (target.g - pc.g) + (target.b - pc.b) * (target.b - pc.b)
            if d < bestDist { bestDist = d; bestIdx = j }
        }
        return bestIdx
    }

    func resetToFactory() {
        let prevInitializing = isInitializing
        isInitializing = true
        userDefaults.removeObject(forKey: defaultsKey)
        userDefaults.removeObject(forKey: "pdfShowPageShadow")
        penSettings = PenSettings()
        sharpieSettings = SharpieSettings()
        highlighterSettings = HighlighterSettings()
        fillSettings = FillSettings()
        shapeSettings = ShapeSettings()
        textSettings = TextSettings()
        eraserSettings = EraserSettings()
        appSettings = AppSettings()
        if userDefaults === UserDefaults.standard {
            DiagnosticLogger.shared.setEnabled(false)
        }
        currentTool = .pen
        previousTool = .pen
        penPresetIndex = 0
        sharpiePresetIndex = 0
        highlighterPresetIndex = 0
        fillPresetIndex = 5
        shapePresetIndex = 0
        textPresetIndex = 0
        pinnedToolbarItems = ToolbarItemID.defaultPinned
        saveToolbarLayout()
        isToolbarTucked = false
        eraserHoverCanvasPoint = nil
        isInitializing = prevInitializing
        NotificationCenter.default.post(
            name: Self.appSettingsDidChangeNotification,
            object: self,
            userInfo: ["defaultsId": ObjectIdentifier(userDefaults)]
        )
    }

    var hasDefaults: Bool {
        userDefaults.data(forKey: defaultsKey) != nil
    }

    // MARK: - Board Storage

    func loadBoards() {
        do {
            let index = try store.loadIndex()
            boards = index.boards
            folders = index.folders
        } catch {
            boards = []
            folders = []
            reportError(error.localizedDescription)
        }
    }

    private func notifyLibraryDidChange() {
        NotificationCenter.default.post(
            name: Self.libraryDidChangeNotification,
            object: self,
            userInfo: ["baseDir": store.baseDirectory.path]
        )
    }

    private func notifyBoardContentDidSave(boardId: String) {
        NotificationCenter.default.post(
            name: Self.boardContentDidSaveNotification,
            object: self,
            userInfo: [
                "baseDir": store.baseDirectory.path,
                "boardId": boardId
            ]
        )
    }

    func setTabbedSidebarVisible(_ visible: Bool) {
        guard isTabbedSidebarVisible != visible else { return }
        isTabbedSidebarVisible = visible
        userDefaults.set(visible, forKey: "tabbedSidebarVisible")
    }

    func toggleTabbedSidebar() {
        setTabbedSidebarVisible(!isTabbedSidebarVisible)
    }

    private func reloadBoardContentFromExternalWindow(id: String) {
        guard currentBoardId == id,
              !isEditingText,
              currentStroke == nil,
              !isMoving,
              !isResizing,
              pendingAutoSaveBoardId != id,
              saveWorkItem == nil else { return }
        guard let save = try? store.loadBoard(id: id) else { return }
        let previousMarkdownViewMode = markdownDocument?.viewMode
        strokes = save.strokes
        placedImages = save.placedImages
        fills = save.fills
        shapes = save.shapes
        textLabels = save.textLabels
        scenes = save.scenes
        pdfDocument = save.pdfDocument
        if var reloadedMD = save.markdownDocument, let previousMarkdownViewMode {
            reloadedMD.viewMode = previousMarkdownViewMode
            markdownDocument = reloadedMD
        } else {
            markdownDocument = save.markdownDocument
        }
        rebuildPDFCache()
        migratePresetIndices()
        spatialGrid.rebuild(with: strokes)
        committedRevision &+= 1
    }

    private func saveBoards() {
        do {
            try store.saveIndex(BoardIndex(boards: boards, folders: folders))
            notifyLibraryDidChange()
        } catch {
            reportError(error.localizedDescription)
        }
    }

    func createBoard(name: String, folderId: String? = nil) {
        flushAutoSave()
        let id = String(UUID().uuidString.prefix(8).lowercased())
        let meta = BoardMeta(id: id, name: name, created: Date(), modified: Date())
        boards.insert(meta, at: 0)
        if let fid = folderId, let idx = folders.firstIndex(where: { $0.id == fid }) {
            folders[idx].boardIds.insert(id, at: 0)
        }
        saveBoards()
        pendingExternalFile = nil
        workspaceViewKey = meta.id
        currentBoardId = meta.id
        openFileURL = store.boardURL(for: meta.id)
        resetCanvasState()
        let defaultScene = CanvasScene(name: "Scene 1", center: currentViewportCenter, scale: 1.0)
        scenes = [defaultScene]
        activeSceneId = defaultScene.id
        needsDefaultSceneCapture = true
        do {
            try store.saveBoardSync(id: meta.id, saveData: SaveData(strokes: [], placedImages: [], fills: [], scenes: scenes))
        } catch {
            reportError(error.localizedDescription)
        }
    }

    /// Creates a new board immediately with a unique default name (no modal prompt).
    @discardableResult
    func createQuickBoard(folderId: String? = nil) -> String {
        let base = "Untitled Board"
        let existingNames = Set(boards.map(\.name))
        var candidate = base
        var n = 2
        while existingNames.contains(candidate) {
            candidate = "\(base) \(n)"
            n += 1
        }
        createBoard(name: candidate, folderId: folderId)
        return currentBoardId ?? ""
    }

    func folderName(forBoardId boardId: String) -> String? {
        folders.first(where: { $0.boardIds.contains(boardId) })?.name
    }

    func renameBoard(id: String, to newName: String) {
        guard let idx = boards.firstIndex(where: { $0.id == id }) else { return }
        boards[idx].name = newName
        boards[idx].modified = Date()
        saveBoards()
    }

    func togglePinBoard(id: String) {
        guard let idx = boards.firstIndex(where: { $0.id == id }) else { return }
        boards[idx].isPinned.toggle()
        saveBoards()
    }

    // MARK: - Folders

    func createFolder(name: String) {
        let id = String(UUID().uuidString.prefix(8).lowercased())
        folders.append(BoardFolder(id: id, name: name, boardIds: []))
        saveBoards()
    }

    func renameFolder(id: String, to newName: String) {
        guard let idx = folders.firstIndex(where: { $0.id == id }) else { return }
        folders[idx].name = newName
        saveBoards()
    }

    func deleteFolder(id: String) {
        folders.removeAll { $0.id == id }
        saveBoards()
    }

    func moveBoard(boardId: String, toFolder folderId: String?) {
        for fi in folders.indices { folders[fi].boardIds.removeAll { $0 == boardId } }
        if let fid = folderId, let idx = folders.firstIndex(where: { $0.id == fid }) {
            folders[idx].boardIds.append(boardId)
        }
        saveBoards()
    }

    func boardIdsInFolder(_ folderId: String) -> [String] {
        folders.first(where: { $0.id == folderId })?.boardIds ?? []
    }

    // MARK: - Trash & Restore

    func loadTrash() {
        trashedBoards = store.cleanTrash()
    }

    func trashBoard(id: String, name: String) {
        if currentBoardId == id {
            cancelPendingAutoSave()
            currentBoardId = nil
        }
        do {
            trashedBoards = try store.trashBoard(id: id, name: name)
        } catch {
            reportError(error.localizedDescription)
            return
        }
        boards.removeAll { $0.id == id }
        for fi in folders.indices { folders[fi].boardIds.removeAll { $0 == id } }
        let beforeRecentCount = recentFiles.count
        recentFiles.removeAll { $0.deletingPathExtension().lastPathComponent == id }
        if recentFiles.count != beforeRecentCount {
            saveRecents()
        }
        fileLocationStore.remove(for: id)
        invalidateThumbnail(for: id)
        saveBoards()
    }

    @discardableResult
    func restoreBoard(id: String) -> Bool {
        let newId = String(UUID().uuidString.prefix(8).lowercased())
        do {
            let restored = try store.restoreBoard(id: id, newBoardId: newId)
            let now = Date()
            var saveData = restored.saveData
            if var pdf = saveData.pdfDocument, pdf.isUnimported, !pdf.pdfData.isEmpty {
                pdf.linkedFilePath = nil
                pdf.linkedBookmarkData = nil
                saveData.pdfDocument = pdf
                try? store.saveBoardSync(id: newId, saveData: saveData)
            }
            let pdf = saveData.pdfDocument
            let md = saveData.markdownDocument
            let restoredPDFHash: String? = {
                guard let pdf, !pdf.pdfData.isEmpty else { return nil }
                return BoardStore.sha256Hex(pdf.pdfData)
            }()
            let restoredMDHash: String? = md.map { MarkdownFileWatcher.contentHash($0.source) }
            let meta = BoardMeta(
                id: newId,
                name: restored.name,
                created: now,
                modified: now,
                pdfPageCount: pdf?.pageCount,
                isUnimported: false,
                linkedPDFPath: nil,
                sourcePDFHash: restoredPDFHash,
                isMarkdown: md != nil,
                markdownWordCount: md.map { MarkdownDocumentEngine.quickWordCount($0.source) },
                sourceMarkdownHash: restoredMDHash,
                linkedMarkdownPath: md?.linkedFilePath
            )
            boards.insert(meta, at: 0)
            trashedBoards = restored.remainingTrash
            saveBoards()
            invalidateThumbnail(for: newId)
            return true
        } catch {
            reportError(error.localizedDescription)
            return false
        }
    }

    func permanentlyDeleteTrashedBoard(id: String) {
        trashedBoards = store.permanentlyDeleteTrash(id: id)
        notifyLibraryDidChange()
    }

    func emptyTrash() {
        trashedBoards = store.emptyTrash()
        notifyLibraryDidChange()
    }

    private func applyUniversalPDFDefaultsOnOpen() {
        pdfZoomMode = appSettings.defaultPDFZoomMode
        isPDFZoomLocked = appSettings.defaultPDFZoomLocked
        showPDFSidebar = appSettings.defaultShowPDFSidebar
        needsPDFFit = true
        needsInitialPDFFitOverrideLock = true
    }

    /// Records the active board's current PDF or Canvas viewport position so it resumes from the same spot next time.
    func recordCurrentViewportLocation(immediate: Bool = false) {
        guard canRecordLastLocation,
              let boardId = activeLocationBoardId,
              !boardId.isEmpty,
              !isMarkdownMode,
              currentViewportScale > 0.05 else { return }
        let loc: FileLastLocation
        if let pdf = pdfDocument {
            loc = .pdf(
                pageIndex: pdf.clampedPageIndex(currentPDFPageIndex),
                center: currentViewportCenter,
                scale: currentViewportScale,
                scrollMode: pdf.scrollMode,
                zoomMode: pdfZoomMode
            )
        } else {
            loc = .canvas(center: currentViewportCenter, scale: currentViewportScale)
        }
        if immediate {
            fileLocationStore.save(loc, for: boardId)
        } else {
            fileLocationStore.scheduleSave(loc, for: boardId)
        }
    }

    /// Synchronously captures and flushes any pending last-location updates.
    func flushLastLocations() {
        recordCurrentViewportLocation(immediate: true)
        fileLocationStore.flush()
    }

    func loadBoard(id: String) {
        if isEditingText { commitTextEditing() }
        flushLastLocations()
        flushAutoSave()
        do {
            var save = try store.loadBoard(id: id)
            var migratedLegacyPDF = false
            if var pdf = save.pdfDocument {
                if pdf.isUnimported && pdf.pdfData.isEmpty {
                    let pathHint = pdf.linkedFilePath ?? "its original location"
                    reportError("Original PDF could not be found at \(pathHint). Your annotations are still preserved.")
                    return
                }
                if pdf.isUnimported && !pdf.pdfData.isEmpty {
                    // Seamlessly migrate legacy linked PDF board into a normal self-contained local Tissue.
                    pdf.linkedFilePath = nil
                    pdf.linkedBookmarkData = nil
                    save.pdfDocument = pdf
                    migratedLegacyPDF = true
                }
            }
            resetCanvasState()
            strokes = save.strokes
            placedImages = save.placedImages
            fills = save.fills
            shapes = save.shapes
            textLabels = save.textLabels
            scenes = save.scenes
            pdfDocument = save.pdfDocument
            if var md = save.markdownDocument {
                md.viewMode = appSettings.defaultMarkdownViewMode
                markdownDocument = md
            } else {
                markdownDocument = nil
            }
            rebuildPDFCache()
            if let md = save.markdownDocument {
                if let idx = boards.firstIndex(where: { $0.id == id }) {
                    var changed = false
                    if !boards[idx].isMarkdown {
                        boards[idx].isMarkdown = true
                        changed = true
                    }
                    let wc = MarkdownDocumentEngine.quickWordCount(md.source)
                    if boards[idx].markdownWordCount != wc {
                        boards[idx].markdownWordCount = wc
                        changed = true
                    }
                    let hash = MarkdownFileWatcher.contentHash(md.source)
                    if boards[idx].sourceMarkdownHash != hash {
                        boards[idx].sourceMarkdownHash = hash
                        changed = true
                    }
                    if boards[idx].linkedMarkdownPath != md.linkedFilePath {
                        boards[idx].linkedMarkdownPath = md.linkedFilePath
                        changed = true
                    }
                    if changed { saveBoards() }
                }
                startMarkdownFileWatcherIfLinked()
            }
            if let pdf = save.pdfDocument {
                applyUniversalPDFDefaultsOnOpen()
                if let saved = fileLocationStore.location(for: id), saved.kind == .pdf {
                    currentPDFPageIndex = pdf.clampedPageIndex(saved.pageIndex ?? 0)
                    if let savedZoom = saved.zoomMode {
                        pdfZoomMode = savedZoom
                    }
                    pendingInitialPDFLocation = saved
                } else {
                    currentPDFPageIndex = 0
                    pendingInitialPDFLocation = nil
                }
                if let idx = boards.firstIndex(where: { $0.id == id }) {
                    var changed = false
                    if boards[idx].pdfPageCount != pdf.pageCount {
                        boards[idx].pdfPageCount = pdf.pageCount
                        changed = true
                    }
                    if boards[idx].isUnimported || boards[idx].linkedPDFPath != nil {
                        boards[idx].isUnimported = false
                        boards[idx].linkedPDFPath = nil
                        changed = true
                    }
                    if boards[idx].sourcePDFHash == nil && !pdf.pdfData.isEmpty {
                        boards[idx].sourcePDFHash = BoardStore.sha256Hex(pdf.pdfData)
                        changed = true
                    }
                    if changed { saveBoards() }
                }
                if migratedLegacyPDF {
                    try? store.saveBoardSync(id: id, saveData: save)
                }
            } else if save.markdownDocument == nil {
                if let saved = fileLocationStore.location(for: id), saved.kind == .canvas {
                    pendingInitialCanvasLocation = saved
                    needsRecenter = false
                } else {
                    pendingInitialCanvasLocation = nil
                }
            }
            pendingExternalFile = nil
            workspaceViewKey = id
            currentBoardId = id
            openFileURL = store.boardURL(for: id)
            migratePresetIndices()
            spatialGrid.rebuild(with: strokes)
            updateUndoRedo()
        } catch {
            reportError(error.localizedDescription)
        }
    }

    func openBoardByID(_ id: String) {
        loadBoard(id: id)
    }

    // MARK: - Auto-save

    private func cancelPendingAutoSave() {
        saveWorkItem?.cancel()
        saveWorkItem = nil
        pendingAutoSaveBoardId = nil
        cancelPendingMarkdownMetadataSync()
    }

    private func scheduleAutoSave(isContentModification: Bool = true) {
        if isContentModification && currentBoardId == nil && pendingExternalFile != nil {
            promotePendingExternalFileToLibrary()
        }
        guard let boardId = currentBoardId else { return }
        saveWorkItem?.cancel()
        pendingAutoSaveBoardId = boardId
        let item = DispatchWorkItem { [weak self] in
            self?.performAutoSave(for: boardId)
        }
        saveWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: item)
    }

    /// Promotes an unmodified double-clicked external file into the Tissue Box library on first real modification,
    /// persisting its current edits, migrating its last-location entry, and adding it to Tissue Box Recents.
    @discardableResult
    func promotePendingExternalFileToLibrary() -> String? {
        guard currentBoardId == nil, let pending = pendingExternalFile else { return currentBoardId }
        if isEditingText { commitTextEditing() }

        let rawBase = pending.displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        let fallbackName: String
        switch pending.kind {
        case .pdf: fallbackName = "Imported PDF"
        case .markdown: fallbackName = "Markdown Document"
        case .wb: fallbackName = "Imported Board"
        }
        let base = rawBase.isEmpty ? fallbackName : rawBase
        let existingNames = Set(boards.map(\.name))
        var candidate = base
        var n = 2
        while existingNames.contains(candidate) {
            candidate = "\(base) \(n)"
            n += 1
        }

        let id = String(UUID().uuidString.prefix(8).lowercased())
        let now = Date()
        let normalizedSourcePath = pending.sourceURL?.standardizedFileURL.path
        let embeddedPDFHash: String? = {
            if pending.kind == .pdf { return pending.sourceContentHash }
            guard let pdf = pdfDocument, !pdf.pdfData.isEmpty else { return nil }
            return BoardStore.sha256Hex(pdf.pdfData)
        }()
        let md = markdownDocument
        let meta = BoardMeta(
            id: id,
            name: candidate,
            created: now,
            modified: now,
            pdfPageCount: pdfDocument?.pageCount,
            isUnimported: false,
            linkedPDFPath: nil,
            sourcePDFHash: embeddedPDFHash,
            isMarkdown: md != nil,
            markdownWordCount: md.map { MarkdownDocumentEngine.quickWordCount($0.source) },
            sourceMarkdownHash: md.map { MarkdownFileWatcher.contentHash($0.source) },
            linkedMarkdownPath: md?.linkedFilePath ?? (pending.kind == .markdown ? normalizedSourcePath : nil),
            sourceWBHash: pending.kind == .wb ? pending.sourceContentHash : nil,
            linkedWBPath: pending.kind == .wb ? normalizedSourcePath : nil
        )

        boards.insert(meta, at: 0)
        saveBoards()

        let snapshot = SaveData(
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            scenes: scenes,
            shapes: shapes,
            textLabels: textLabels,
            pdfDocument: pdfDocument,
            markdownDocument: markdownDocument
        )
        do {
            try store.saveBoardSync(id: id, saveData: snapshot)
        } catch {
            reportError(error.localizedDescription)
        }
        invalidateThumbnail(for: id)

        // Migrate any saved viewport/scroll location from the transient locationKey to the new library board ID
        if let existingLoc = fileLocationStore.location(for: pending.locationKey) {
            fileLocationStore.save(existingLoc, for: id)
            fileLocationStore.remove(for: pending.locationKey)
        }

        // Preserve `workspaceViewKey` and `isExternalFileSession` so active views do not remount mid-edit
        pendingExternalFile = nil
        currentBoardId = id
        openFileURL = store.boardURL(for: id)
        notifyBoardContentDidSave(boardId: id)
        return id
    }

    private func performAutoSave(for boardId: String) {
        guard currentBoardId == boardId else { return }
        saveWorkItem = nil
        pendingAutoSaveBoardId = nil
        cancelPendingMarkdownMetadataSync()

        let snapshot = SaveData(
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            scenes: scenes,
            shapes: shapes,
            textLabels: textLabels,
            pdfDocument: pdfDocument,
            markdownDocument: markdownDocument
        )
        invalidateThumbnail(for: boardId)
        if let idx = boards.firstIndex(where: { $0.id == boardId }) {
            boards[idx].modified = Date()
            boards[idx].pdfPageCount = pdfDocument?.pageCount
            if let md = markdownDocument {
                boards[idx].isMarkdown = true
                boards[idx].markdownWordCount = MarkdownDocumentEngine.quickWordCount(md.source)
                boards[idx].sourceMarkdownHash = MarkdownFileWatcher.contentHash(md.source)
                boards[idx].linkedMarkdownPath = md.linkedFilePath
            }
            saveBoards()
        }

        store.saveBoardAsync(id: boardId, saveData: snapshot) { [weak self] result in
            switch result {
            case .success:
                self?.notifyBoardContentDidSave(boardId: boardId)
            case .failure(let error):
                self?.reportError(error.localizedDescription)
            }
        }
    }

    func flushAutoSave(drainBackgroundQueue: Bool = false) {
        if isEditingText { commitTextEditing() }
        flushLastLocations()
        let boardId = pendingAutoSaveBoardId ?? (saveWorkItem != nil ? currentBoardId : nil)
        saveWorkItem?.cancel()
        saveWorkItem = nil
        pendingAutoSaveBoardId = nil

        if let boardId, currentBoardId == boardId {
            cancelPendingMarkdownMetadataSync()
            let snapshot = SaveData(
                strokes: strokes,
                placedImages: placedImages,
                fills: fills,
                scenes: scenes,
                shapes: shapes,
                textLabels: textLabels,
                pdfDocument: pdfDocument,
                markdownDocument: markdownDocument
            )
            invalidateThumbnail(for: boardId)
            if let idx = boards.firstIndex(where: { $0.id == boardId }) {
                boards[idx].modified = Date()
                boards[idx].pdfPageCount = pdfDocument?.pageCount
                if let md = markdownDocument {
                    boards[idx].isMarkdown = true
                    boards[idx].markdownWordCount = MarkdownDocumentEngine.quickWordCount(md.source)
                    boards[idx].sourceMarkdownHash = MarkdownFileWatcher.contentHash(md.source)
                    boards[idx].linkedMarkdownPath = md.linkedFilePath
                }
                saveBoards()
            }
            do {
                try store.saveBoardSync(id: boardId, saveData: snapshot)
                notifyBoardContentDidSave(boardId: boardId)
            } catch {
                reportError(error.localizedDescription)
            }
        } else {
            flushPendingMarkdownMetadataSync()
        }
        if drainBackgroundQueue {
            store.drainPendingWrites()
        }
    }

    // MARK: - Theme-aware colors (always synchronized with preset indices)

    var penPresets: [Color] { appSettings.isDarkMode ? penSettings.darkPresets : penSettings.lightPresets }
    var sharpiePresets: [Color] { appSettings.isDarkMode ? sharpieSettings.darkPresets : sharpieSettings.lightPresets }
    var highlighterPresets: [Color] { appSettings.isDarkMode ? highlighterSettings.darkPresets : highlighterSettings.lightPresets }
    var fillPresets: [Color] { appSettings.isDarkMode ? fillSettings.darkPresets : fillSettings.lightPresets }
    var shapePresets: [Color] { appSettings.isDarkMode ? shapeSettings.darkPresets : shapeSettings.lightPresets }
    var textPresets: [Color] { appSettings.isDarkMode ? textSettings.darkPresets : textSettings.lightPresets }

    var penColor: Color {
        if penPresets.indices.contains(penPresetIndex) {
            return penPresets[penPresetIndex]
        }
        return appSettings.isDarkMode ? penSettings.darkColor : penSettings.lightColor
    }

    var sharpieColor: Color {
        if sharpiePresets.indices.contains(sharpiePresetIndex) {
            return sharpiePresets[sharpiePresetIndex]
        }
        return appSettings.isDarkMode ? sharpieSettings.darkColor : sharpieSettings.lightColor
    }

    var highlighterColor: Color {
        if highlighterPresets.indices.contains(highlighterPresetIndex) {
            return highlighterPresets[highlighterPresetIndex]
        }
        return appSettings.isDarkMode ? highlighterSettings.darkColor : highlighterSettings.lightColor
    }

    var fillColor: Color {
        if fillPresets.indices.contains(fillPresetIndex) {
            return fillPresets[fillPresetIndex]
        }
        return appSettings.isDarkMode ? fillSettings.darkColor : fillSettings.lightColor
    }

    var shapeColor: Color {
        if shapePresets.indices.contains(shapePresetIndex) {
            return shapePresets[shapePresetIndex]
        }
        return appSettings.isDarkMode ? shapeSettings.darkColor : shapeSettings.lightColor
    }

    var textColor: Color {
        if textPresets.indices.contains(textPresetIndex) {
            return textPresets[textPresetIndex]
        }
        return appSettings.isDarkMode ? textSettings.darkColor : textSettings.lightColor
    }

    var editingTextDisplayColor: Color {
        if editingTextPresetIndex >= 0, textPresets.indices.contains(editingTextPresetIndex) {
            return textPresets[editingTextPresetIndex]
        }
        return editingTextColor.color
    }

    func selectPenPreset(_ index: Int) {
        guard penSettings.lightPresets.indices.contains(index),
              penSettings.darkPresets.indices.contains(index) else { return }
        penPresetIndex = index
        penSettings.lightColor = penSettings.lightPresets[index]
        penSettings.darkColor = penSettings.darkPresets[index]
    }

    func selectSharpiePreset(_ index: Int) {
        guard sharpieSettings.lightPresets.indices.contains(index),
              sharpieSettings.darkPresets.indices.contains(index) else { return }
        sharpiePresetIndex = index
        sharpieSettings.lightColor = sharpieSettings.lightPresets[index]
        sharpieSettings.darkColor = sharpieSettings.darkPresets[index]
    }

    func selectHighlighterPreset(_ index: Int) {
        guard highlighterSettings.lightPresets.indices.contains(index),
              highlighterSettings.darkPresets.indices.contains(index) else { return }
        highlighterPresetIndex = index
        highlighterSettings.lightColor = highlighterSettings.lightPresets[index]
        highlighterSettings.darkColor = highlighterSettings.darkPresets[index]
    }

    func selectFillPreset(_ index: Int) {
        guard fillSettings.lightPresets.indices.contains(index),
              fillSettings.darkPresets.indices.contains(index) else { return }
        fillPresetIndex = index
        fillSettings.lightColor = fillSettings.lightPresets[index]
        fillSettings.darkColor = fillSettings.darkPresets[index]
    }

    func selectShapePreset(_ index: Int) {
        guard shapeSettings.lightPresets.indices.contains(index),
              shapeSettings.darkPresets.indices.contains(index) else { return }
        shapePresetIndex = index
        shapeSettings.lightColor = shapeSettings.lightPresets[index]
        shapeSettings.darkColor = shapeSettings.darkPresets[index]
    }

    func selectTextPreset(_ index: Int) {
        guard textSettings.lightPresets.indices.contains(index),
              textSettings.darkPresets.indices.contains(index) else { return }
        textPresetIndex = index
        textSettings.lightColor = textSettings.lightPresets[index]
        textSettings.darkColor = textSettings.darkPresets[index]
        if isEditingText {
            if editingTextSelection.length > 0 {
                let res = MarkdownTextEngine.applyColorTag(
                    in: editingTextDraft,
                    selection: editingTextSelection,
                    presetIndex: index
                )
                editingTextDraft = res.text
                editingTextSelection = NSRange(location: res.selectionLocation, length: res.selectionLength)
                editingTextSelectionRevision &+= 1
            } else {
                editingTextPresetIndex = index
                editingTextColor = CodableColor(textColor)
            }
        } else if !selectedTextIds.isEmpty {
            let newColor = CodableColor(textColor)
            var changed = false
            saveState()
            for i in textLabels.indices where selectedTextIds.contains(textLabels[i].id) {
                textLabels[i].color = newColor
                textLabels[i].presetIndex = index
                changed = true
            }
            if changed {
                updateUndoRedo()
                scheduleAutoSave()
            }
        }
    }

    var activeTextFontSize: CGFloat {
        if isEditingText { return editingTextFontSize }
        if let firstId = selectedTextIds.first,
           let lbl = textLabels.first(where: { $0.id == firstId }) {
            return lbl.fontSize
        }
        return textSettings.fontSize
    }

    var activeTextIsBold: Bool {
        if isEditingText { return editingTextIsBold }
        if let firstId = selectedTextIds.first,
           let lbl = textLabels.first(where: { $0.id == firstId }) {
            return lbl.isBold
        }
        return textSettings.isBold
    }

    func presetColors(for tool: Tool, dark: Bool) -> [Color] {
        switch tool {
        case .pen: return dark ? penSettings.darkPresets : penSettings.lightPresets
        case .sharpie: return dark ? sharpieSettings.darkPresets : sharpieSettings.lightPresets
        case .highlighter: return dark ? highlighterSettings.darkPresets : highlighterSettings.lightPresets
        case .fill: return dark ? fillSettings.darkPresets : fillSettings.lightPresets
        case .shape: return dark ? shapeSettings.darkPresets : shapeSettings.lightPresets
        case .text: return dark ? textSettings.darkPresets : textSettings.lightPresets
        default: return []
        }
    }

    func updatePresetColor(for tool: Tool, index: Int, dark: Bool, to color: Color) {
        switch tool {
        case .pen:
            if dark {
                guard penSettings.darkPresets.indices.contains(index) else { return }
                penSettings.darkPresets[index] = color
                if penPresetIndex == index { penSettings.darkColor = color }
            } else {
                guard penSettings.lightPresets.indices.contains(index) else { return }
                penSettings.lightPresets[index] = color
                if penPresetIndex == index { penSettings.lightColor = color }
            }
        case .sharpie:
            if dark {
                guard sharpieSettings.darkPresets.indices.contains(index) else { return }
                sharpieSettings.darkPresets[index] = color
                if sharpiePresetIndex == index { sharpieSettings.darkColor = color }
            } else {
                guard sharpieSettings.lightPresets.indices.contains(index) else { return }
                sharpieSettings.lightPresets[index] = color
                if sharpiePresetIndex == index { sharpieSettings.lightColor = color }
            }
        case .highlighter:
            if dark {
                guard highlighterSettings.darkPresets.indices.contains(index) else { return }
                highlighterSettings.darkPresets[index] = color
                if highlighterPresetIndex == index { highlighterSettings.darkColor = color }
            } else {
                guard highlighterSettings.lightPresets.indices.contains(index) else { return }
                highlighterSettings.lightPresets[index] = color
                if highlighterPresetIndex == index { highlighterSettings.lightColor = color }
            }
        case .fill:
            if dark {
                guard fillSettings.darkPresets.indices.contains(index) else { return }
                fillSettings.darkPresets[index] = color
                if fillPresetIndex == index { fillSettings.darkColor = color }
            } else {
                guard fillSettings.lightPresets.indices.contains(index) else { return }
                fillSettings.lightPresets[index] = color
                if fillPresetIndex == index { fillSettings.lightColor = color }
            }
        case .shape:
            if dark {
                guard shapeSettings.darkPresets.indices.contains(index) else { return }
                shapeSettings.darkPresets[index] = color
                if shapePresetIndex == index { shapeSettings.darkColor = color }
            } else {
                guard shapeSettings.lightPresets.indices.contains(index) else { return }
                shapeSettings.lightPresets[index] = color
                if shapePresetIndex == index { shapeSettings.lightColor = color }
            }
        case .text:
            if dark {
                guard textSettings.darkPresets.indices.contains(index) else { return }
                textSettings.darkPresets[index] = color
                if textPresetIndex == index { textSettings.darkColor = color }
            } else {
                guard textSettings.lightPresets.indices.contains(index) else { return }
                textSettings.lightPresets[index] = color
                if textPresetIndex == index { textSettings.lightColor = color }
            }
            if isEditingText && editingTextPresetIndex == index && appSettings.isDarkMode == dark {
                editingTextColor = CodableColor(color)
            }
        default:
            return
        }
        committedRevision &+= 1
    }

    func resetPresets(for tool: Tool, dark: Bool) {
        switch tool {
        case .pen:
            let defaults = PenSettings()
            if dark {
                penSettings.darkPresets = defaults.darkPresets
                if penSettings.darkPresets.indices.contains(penPresetIndex) {
                    penSettings.darkColor = penSettings.darkPresets[penPresetIndex]
                }
            } else {
                penSettings.lightPresets = defaults.lightPresets
                if penSettings.lightPresets.indices.contains(penPresetIndex) {
                    penSettings.lightColor = penSettings.lightPresets[penPresetIndex]
                }
            }
        case .sharpie:
            let defaults = SharpieSettings()
            if dark {
                sharpieSettings.darkPresets = defaults.darkPresets
                if sharpieSettings.darkPresets.indices.contains(sharpiePresetIndex) {
                    sharpieSettings.darkColor = sharpieSettings.darkPresets[sharpiePresetIndex]
                }
            } else {
                sharpieSettings.lightPresets = defaults.lightPresets
                if sharpieSettings.lightPresets.indices.contains(sharpiePresetIndex) {
                    sharpieSettings.lightColor = sharpieSettings.lightPresets[sharpiePresetIndex]
                }
            }
        case .fill:
            let defaults = FillSettings()
            if dark {
                fillSettings.darkPresets = defaults.darkPresets
                if fillSettings.darkPresets.indices.contains(fillPresetIndex) {
                    fillSettings.darkColor = fillSettings.darkPresets[fillPresetIndex]
                }
            } else {
                fillSettings.lightPresets = defaults.lightPresets
                if fillSettings.lightPresets.indices.contains(fillPresetIndex) {
                    fillSettings.lightColor = fillSettings.lightPresets[fillPresetIndex]
                }
            }
        case .shape:
            let defaults = ShapeSettings()
            if dark {
                shapeSettings.darkPresets = defaults.darkPresets
                if shapeSettings.darkPresets.indices.contains(shapePresetIndex) {
                    shapeSettings.darkColor = shapeSettings.darkPresets[shapePresetIndex]
                }
            } else {
                shapeSettings.lightPresets = defaults.lightPresets
                if shapeSettings.lightPresets.indices.contains(shapePresetIndex) {
                    shapeSettings.lightColor = shapeSettings.lightPresets[shapePresetIndex]
                }
            }
        case .text:
            let defaults = TextSettings()
            if dark {
                textSettings.darkPresets = defaults.darkPresets
                if textSettings.darkPresets.indices.contains(textPresetIndex) {
                    textSettings.darkColor = textSettings.darkPresets[textPresetIndex]
                }
            } else {
                textSettings.lightPresets = defaults.lightPresets
                if textSettings.lightPresets.indices.contains(textPresetIndex) {
                    textSettings.lightColor = textSettings.lightPresets[textPresetIndex]
                }
            }
        default:
            return
        }
        committedRevision &+= 1
    }

    func setTextFontSize(_ size: CGFloat) {
        textSettings.fontSize = size
        if isEditingText {
            editingTextFontSize = size
        } else if !selectedTextIds.isEmpty {
            saveState()
            for i in textLabels.indices where selectedTextIds.contains(textLabels[i].id) {
                textLabels[i].fontSize = size
            }
            updateUndoRedo()
            scheduleAutoSave()
        }
    }

    var selectedImagesHaveBorder: Bool {
        !selectedImageIds.isEmpty && placedImages
            .filter { selectedImageIds.contains($0.id) }
            .allSatisfy { $0.hasBorder }
    }

    var selectedImagesHaveBlurEdges: Bool {
        !selectedImageIds.isEmpty && placedImages
            .filter { selectedImageIds.contains($0.id) }
            .allSatisfy { $0.blurEdges }
    }

    var selectedImageCaption: String {
        guard let firstId = selectedImageIds.first,
              let img = placedImages.first(where: { $0.id == firstId }) else { return "" }
        return img.caption ?? ""
    }

    func toggleSelectedImagesBorder() {
        guard !selectedImageIds.isEmpty else { return }
        let target = !selectedImagesHaveBorder
        saveState()
        for i in placedImages.indices where selectedImageIds.contains(placedImages[i].id) {
            placedImages[i].hasBorder = target
        }
        committedRevision &+= 1
        updateUndoRedo()
        scheduleAutoSave()
    }

    func toggleSelectedImagesBlurEdges() {
        guard !selectedImageIds.isEmpty else { return }
        let target = !selectedImagesHaveBlurEdges
        saveState()
        for i in placedImages.indices where selectedImageIds.contains(placedImages[i].id) {
            placedImages[i].blurEdges = target
        }
        committedRevision &+= 1
        updateUndoRedo()
        scheduleAutoSave()
    }

    func setSelectedImagesCaption(_ caption: String) {
        guard !selectedImageIds.isEmpty else { return }
        let trimmed = caption.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalized: String? = trimmed.isEmpty ? nil : trimmed
        saveState()
        for i in placedImages.indices where selectedImageIds.contains(placedImages[i].id) {
            placedImages[i].caption = normalized
        }
        committedRevision &+= 1
        updateUndoRedo()
        scheduleAutoSave()
    }

    func toggleTextBold() {
        if isEditingText && editingTextSelection.length > 0 {
            applyTextFormat(open: "**", close: "**")
            return
        }
        let nextBold = !activeTextIsBold
        textSettings.isBold = nextBold
        if isEditingText {
            editingTextIsBold = nextBold
        } else if !selectedTextIds.isEmpty {
            saveState()
            for i in textLabels.indices where selectedTextIds.contains(textLabels[i].id) {
                textLabels[i].isBold = nextBold
            }
            updateUndoRedo()
            scheduleAutoSave()
        }
    }

    /// Wraps or unwraps the active inline text editor selection with Markdown markers
    /// (e.g. `**`, `*`, `<u>`/`</u>`, `~~`, `` ` ``, `<sup>`/`</sup>`, `<sub>`/`</sub>`).
    func applyTextFormat(open: String, close: String) {
        guard isEditingText else { return }
        let res = MarkdownTextEngine.toggleWrap(
            in: editingTextDraft,
            selection: editingTextSelection,
            open: open,
            close: close
        )
        editingTextDraft = res.text
        editingTextSelection = NSRange(location: res.selectionLocation, length: res.selectionLength)
        editingTextSelectionRevision &+= 1
    }

    // MARK: - Flood Fill

    /// Flood-fills the nearest enclosed region bounded by pen/sharpie strokes or shapes around `point`.
    /// Returns `true` if a closed region was found and filled, `false` if open/unbounded.
    @discardableResult
    func floodFill(at point: CGPoint) -> Bool {
        var clipBounds: CGRect? = nil
        if let pdf = pdfDocument {
            guard let pageIdx = pdf.pageIndex(at: point, activeSinglePage: currentPDFPageIndex) else {
                return false
            }
            clipBounds = pdf.pageRect(at: pageIdx)
        }
        spatialGrid.sync(with: strokes)
        guard let contours = FloodFillEngine.computeContours(
            at: point,
            strokes: strokes,
            shapes: shapes,
            gapTolerance: fillSettings.gapTolerance,
            clipBounds: clipBounds,
            spatialGrid: spatialGrid
        ) else {
            return false
        }
        saveState()
        var shape = FillShape(
            contours: contours,
            color: fillColor,
            opacity: fillSettings.opacity,
            presetIndex: fillPresetIndex
        )
        let boundary = findEnclosingBoundaryForFill(shape, shapes: shapes, strokes: strokes)
        if boundary.shapeId != nil || !boundary.strokeIds.isEmpty {
            let existingGroup = boundary.shapeId.flatMap { sid in shapes.first(where: { $0.id == sid })?.groupId }
                ?? strokes.first(where: { boundary.strokeIds.contains($0.id) && $0.groupId != nil })?.groupId
            let gid = existingGroup ?? UUID()
            shape.groupId = gid
            if let sid = boundary.shapeId, let idx = shapes.firstIndex(where: { $0.id == sid }) {
                shapes[idx].groupId = gid
            }
            if !boundary.strokeIds.isEmpty {
                for i in strokes.indices where boundary.strokeIds.contains(strokes[i].id) {
                    strokes[i].groupId = gid
                }
            }
        }
        if fillSettings.overlapMode == .replace {
            applyReplaceFillSubtraction(for: shape)
        }
        fills.append(shape)
        updateUndoRedo()
        scheduleAutoSave()
        return true
    }

    // MARK: - Shape & Fill Grouping

    private static func sampleContourPoints(_ contour: [CGPoint], maxSamples: Int = 24) -> [CGPoint] {
        guard contour.count > maxSamples else { return contour }
        var out: [CGPoint] = []
        out.reserveCapacity(maxSamples)
        let step = Double(contour.count) / Double(maxSamples)
        for i in 0..<maxSamples {
            let idx = min(contour.count - 1, Int((Double(i) * step).rounded(.down)))
            out.append(contour[idx])
        }
        return out
    }

    private static func strokeMinDistSq(from point: CGPoint, to stroke: Stroke) -> CGFloat {
        guard stroke.points.count >= 2 else {
            return stroke.points.first.map { GeometryEngine.distanceSquared(point, $0) } ?? .greatestFiniteMagnitude
        }
        var best = CGFloat.greatestFiniteMagnitude
        for i in 0..<(stroke.points.count - 1) {
            let d2 = GeometryEngine.pointSegmentDistanceSquared(point, stroke.points[i], stroke.points[i + 1])
            if d2 < best { best = d2 }
        }
        return best
    }

    private func findEnclosingBoundaryForFill(
        _ fill: FillShape,
        shapes: [CanvasShape],
        strokes: [Stroke]
    ) -> (shapeId: UUID?, strokeIds: Set<UUID>) {
        let fillBox = fill.boundingBox()
        guard !fillBox.isNull, fillBox.width > 1, fillBox.height > 1 else { return (nil, []) }
        guard let outer = fill.contours.max(by: { $0.count < $1.count }), outer.count >= 3 else {
            return (nil, [])
        }
        let samples = Self.sampleContourPoints(outer, maxSamples: 24)
        guard !samples.isEmpty else { return (nil, []) }

        // 1. Prefer the smallest enclosing non-line CanvasShape whose outline hugs the fill contour.
        var bestShapeId: UUID?
        var bestShapeArea = CGFloat.greatestFiniteMagnitude
        for sh in shapes where !sh.kind.isLineLike {
            let pad = max(14, sh.lineWidth + 8)
            let shBox = sh.rotatedBoundingBox()
            guard !shBox.isNull, shBox.insetBy(dx: -pad, dy: -pad).contains(fillBox) else { continue }
            guard fillBox.width >= shBox.width * 0.55, fillBox.height >= shBox.height * 0.55 else { continue }
            var nearCount = 0
            for pt in samples {
                if sh.outlineContainsPoint(pt, tolerance: pad) { nearCount += 1 }
            }
            if Double(nearCount) / Double(samples.count) >= 0.65 {
                let area = shBox.width * shBox.height
                if area < bestShapeArea {
                    bestShapeArea = area
                    bestShapeId = sh.id
                }
            }
        }
        if let sid = bestShapeId {
            return (sid, [])
        }

        // 2. Otherwise check non-eraser, non-highlighter strokes (single closed stroke or multi-stroke enclosure).
        var singleStrokeMatch: (id: UUID, area: CGFloat)?
        var multiCandidates: [(id: UUID, hitIndices: Set<Int>)] = []
        let queryPad: CGFloat = 24
        let paddedFill = fillBox.insetBy(dx: -queryPad, dy: -queryPad)

        for s in strokes where !s.isEraser && !s.isHighlighter && s.points.count >= 2 {
            let sBox = GeometryEngine.strokeBounds(s)
            guard !sBox.isNull, sBox.intersects(paddedFill) else { continue }
            let pad = max(14, s.lineWidth + 8)
            let padSq = pad * pad

            var hitIndices = Set<Int>()
            for (i, pt) in samples.enumerated() {
                if Self.strokeMinDistSq(from: pt, to: s) <= padSq {
                    hitIndices.insert(i)
                }
            }
            let coverage = Double(hitIndices.count) / Double(samples.count)
            if sBox.insetBy(dx: -pad, dy: -pad).contains(fillBox),
               fillBox.width >= sBox.width * 0.55,
               fillBox.height >= sBox.height * 0.55,
               coverage >= 0.65 {
                let area = sBox.width * sBox.height
                if singleStrokeMatch == nil || area < singleStrokeMatch!.area {
                    singleStrokeMatch = (s.id, area)
                }
            }

            // For multi-stroke boundaries, check how well the stroke itself hugs the fill contour.
            let strokeSamples = Self.sampleContourPoints(s.points, maxSamples: 16)
            var onFill = 0
            for sp in strokeSamples {
                for i in 0..<outer.count {
                    let a = outer[i]
                    let b = outer[(i + 1) % outer.count]
                    if GeometryEngine.pointSegmentDistanceSquared(sp, a, b) <= padSq {
                        onFill += 1
                        break
                    }
                }
            }
            if !strokeSamples.isEmpty && Double(onFill) / Double(strokeSamples.count) >= 0.40 && !hitIndices.isEmpty {
                multiCandidates.append((s.id, hitIndices))
            }
        }

        if let match = singleStrokeMatch {
            return (nil, [match.id])
        }

        if multiCandidates.count >= 2 && multiCandidates.count <= 6 {
            var unionCovered = Set<Int>()
            var ids = Set<UUID>()
            for c in multiCandidates {
                unionCovered.formUnion(c.hitIndices)
                ids.insert(c.id)
            }
            if Double(unionCovered.count) / Double(samples.count) >= 0.70 {
                return (nil, ids)
            }
        }

        return (nil, [])
    }

    private func expandSelectionWithGroupedShapeFills(
        strokeIds: inout Set<UUID>,
        fillIds: inout Set<UUID>,
        shapeIds: inout Set<UUID>
    ) {
        // Pass 1: explicit groupId closure across strokes, fills, and shapes.
        var activeGroups = Set<UUID>()
        for s in strokes where strokeIds.contains(s.id) {
            if let g = s.groupId { activeGroups.insert(g) }
        }
        for f in fills where fillIds.contains(f.id) {
            if let g = f.groupId { activeGroups.insert(g) }
        }
        for sh in shapes where shapeIds.contains(sh.id) {
            if let g = sh.groupId { activeGroups.insert(g) }
        }
        if !activeGroups.isEmpty {
            for s in strokes where s.groupId.map({ activeGroups.contains($0) }) == true {
                strokeIds.insert(s.id)
            }
            for f in fills where f.groupId.map({ activeGroups.contains($0) }) == true {
                fillIds.insert(f.id)
            }
            for sh in shapes where sh.groupId.map({ activeGroups.contains($0) }) == true {
                shapeIds.insert(sh.id)
            }
        }

        // Pass 2: geometric fallback for fills loaded from binary .wb (groupId == nil).
        let ungroupedFills = fills.filter { $0.groupId == nil }
        guard !ungroupedFills.isEmpty else { return }

        var boundaryCache: [UUID: (shapeId: UUID?, strokeIds: Set<UUID>)] = [:]
        func boundary(for fill: FillShape) -> (shapeId: UUID?, strokeIds: Set<UUID>) {
            if let hit = boundaryCache[fill.id] { return hit }
            let computed = findEnclosingBoundaryForFill(fill, shapes: shapes, strokes: strokes)
            boundaryCache[fill.id] = computed
            return computed
        }

        for fill in ungroupedFills where fillIds.contains(fill.id) {
            let b = boundary(for: fill)
            if let sid = b.shapeId { shapeIds.insert(sid) }
            strokeIds.formUnion(b.strokeIds)
        }

        for sh in shapes where !sh.kind.isLineLike && shapeIds.contains(sh.id) {
            let pad = max(14, sh.lineWidth + 8)
            let shPadded = sh.rotatedBoundingBox().insetBy(dx: -pad, dy: -pad)
            for fill in ungroupedFills where !fillIds.contains(fill.id) {
                let fb = fill.boundingBox()
                guard !fb.isNull, shPadded.contains(fb) else { continue }
                if boundary(for: fill).shapeId == sh.id {
                    fillIds.insert(fill.id)
                }
            }
        }

        let candidateStrokes = strokes.filter { strokeIds.contains($0.id) && !$0.isEraser && !$0.isHighlighter }
        if !candidateStrokes.isEmpty {
            for s in candidateStrokes {
                let pad = max(14, s.lineWidth + 8)
                let sPadded = GeometryEngine.strokeBounds(s).insetBy(dx: -pad, dy: -pad)
                for fill in ungroupedFills where !fillIds.contains(fill.id) {
                    let fb = fill.boundingBox()
                    guard !fb.isNull, sPadded.intersects(fb) else { continue }
                    let b = boundary(for: fill)
                    if b.strokeIds.contains(s.id) {
                        fillIds.insert(fill.id)
                        strokeIds.formUnion(b.strokeIds)
                    }
                }
            }
        }
    }

    private func onlyGroupedFillsForSingleShape(_ shapeId: UUID) -> Bool {
        if selectedFillIds.isEmpty { return true }
        guard let sh = shapes.first(where: { $0.id == shapeId }) else { return false }
        for f in fills where selectedFillIds.contains(f.id) {
            if let g = f.groupId, let sg = sh.groupId, g == sg { continue }
            if f.groupId == nil && findEnclosingBoundaryForFill(f, shapes: [sh], strokes: []).shapeId == shapeId {
                continue
            }
            return false
        }
        return true
    }

    /// In Replace mode, subtracts `incoming` from any intersecting existing fills so the overlapping
    /// region takes the new color cleanly (zero double-blending) while preserving all non-overlapping
    /// parts of existing fills. Completely covered fills are removed.
    private func applyReplaceFillSubtraction(for incoming: FillShape) {
        let newBox = incoming.boundingBox()
        guard !newBox.isNull else { return }
        var updated: [FillShape] = []
        updated.reserveCapacity(fills.count)
        for var existing in fills {
            let oldBox = existing.boundingBox()
            guard !oldBox.isNull, oldBox.intersects(newBox) else {
                updated.append(existing)
                continue
            }
            if let remaining = FloodFillEngine.subtractFill(existing, removing: incoming) {
                existing.contours = remaining
                updated.append(existing)
            }
        }
        fills = updated
    }

    // MARK: - Freehand Fill Draw (Tap to Flood-Fill, Drag to Draw & Fill)

    func beginFillDraw(at point: CGPoint) {
        if let pdf = pdfDocument {
            guard let pageIdx = pdf.pageIndex(at: point, activeSinglePage: currentPDFPageIndex) else {
                activeDrawingPDFPageIndex = nil
                fillDrawPoints = []
                return
            }
            activeDrawingPDFPageIndex = pageIdx
        }
        fillDrawPoints = [point]
    }

    func addFillDrawPoint(_ point: CGPoint) {
        guard let last = fillDrawPoints.last else { return }
        let dx = point.x - last.x
        let dy = point.y - last.y
        if dx * dx + dy * dy < 4 { return }
        fillDrawPoints.append(point)
    }

    func cancelFillDraw() {
        fillDrawPoints = []
        activeDrawingPDFPageIndex = nil
    }

    /// Distance threshold (in canvas units) for considering a drawn Fill loop "closed" when Auto-Close is off.
    func fillLoopCloseThreshold(scale: CGFloat = 1.0) -> CGFloat {
        max(24.0 / max(scale, 0.25), 18.0)
    }

    /// Finishes a Fill gesture: a short tap runs `floodFill(at:)`; a drag fills the drawn shape
    /// (respecting `fillSettings.autoCloseDrawnShape` and `fillSettings.drawOutline`).
    @discardableResult
    func endFillDraw(scale: CGFloat = 1.0) -> Bool {
        let pts = fillDrawPoints
        fillDrawPoints = []
        activeDrawingPDFPageIndex = nil
        guard let first = pts.first else { return false }

        let tapThreshold = 10.0 / max(scale, 0.25)
        var maxDistSq: CGFloat = 0
        for p in pts {
            let dx = p.x - first.x
            let dy = p.y - first.y
            let d2 = dx * dx + dy * dy
            if d2 > maxDistSq { maxDistSq = d2 }
        }

        if pts.count < 3 || maxDistSq <= tapThreshold * tapThreshold {
            return floodFill(at: first)
        }

        guard let last = pts.last else { return false }
        let endDist = hypot(last.x - first.x, last.y - first.y)

        // If the user swiped a nearly linear open stroke across/inside an existing enclosed shape
        // (rather than drawing a 2D closed polygon/loop), prefer flood-filling that shape instead
        // of auto-closing the swipe diagonally into a thin wedge.
        var pathLen: CGFloat = 0
        var signedArea2: CGFloat = 0
        for i in 0..<pts.count {
            let a = pts[i]
            let b = pts[(i + 1) % pts.count]
            if i + 1 < pts.count {
                pathLen += hypot(b.x - a.x, b.y - a.y)
            }
            signedArea2 += a.x * b.y - b.x * a.y
        }
        let polyArea = abs(signedArea2) * 0.5
        let isLinearOpenSwipe = endDist >= max(tapThreshold, pathLen * 0.55)
            && polyArea < max(24.0, pathLen * (4.0 / max(scale, 0.25)))
        if isLinearOpenSwipe {
            let mid = pts[pts.count / 2]
            if floodFill(at: mid) || floodFill(at: first) {
                return true
            }
        }

        if !fillSettings.autoCloseDrawnShape {
            let closeThreshold = fillLoopCloseThreshold(scale: scale)
            if endDist > closeThreshold {
                return false
            }
        }

        var contour = pts
        if endDist > 1.5 {
            contour.append(first)
        }

        saveState()
        let groupId: UUID? = fillSettings.drawOutline ? UUID() : nil
        let fillShape = FillShape(
            contours: [contour],
            color: fillColor,
            opacity: fillSettings.opacity,
            presetIndex: fillPresetIndex,
            groupId: groupId
        )
        if fillSettings.overlapMode == .replace {
            applyReplaceFillSubtraction(for: fillShape)
        }
        fills.append(fillShape)

        if fillSettings.drawOutline {
            let outlineStroke = Stroke(
                points: contour,
                color: penColor,
                lineWidth: penSettings.thickness,
                isEraser: false,
                presetIndex: penPresetIndex,
                isCatmullRom: true,
                isSharpie: false,
                groupId: groupId
            )
            strokes.append(outlineStroke)
        }

        updateUndoRedo()
        scheduleAutoSave()
        return true
    }

    // MARK: - History Helpers

    private func makeSnapshot() -> CanvasSnapshot {
        CanvasSnapshot(
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            shapes: shapes,
            textLabels: textLabels,
            selectedStrokeIds: selectedStrokeIds,
            selectedImageIds: selectedImageIds,
            selectedFillIds: selectedFillIds,
            selectedShapeIds: selectedShapeIds,
            selectedTextIds: selectedTextIds,
            selectionBoundary: selectionBoundary,
            pdfTextMarkups: pdfDocument?.textMarkups ?? [],
            pdfStickyNotes: pdfDocument?.stickyNotes ?? [],
            pdfRedactions: pdfDocument?.redactions ?? [],
            pdfLoupes: pdfDocument?.loupes ?? [],
            pdfFormFields: pdfDocument?.formFields ?? []
        )
    }

    func recordUndoSnapshotForOverlayDrag() {
        saveState()
    }

    private func saveState() {
        history.push(makeSnapshot())
        updateUndoRedo()
    }

    private func updateUndoRedo() {
        canUndo = history.canUndo
        canRedo = history.canRedo
    }

    private func resetCanvasState() {
        strokes.removeAll()
        placedImages.removeAll()
        fills.removeAll()
        shapes.removeAll()
        textLabels.removeAll()
        scenes.removeAll()
        activeSceneId = nil
        pendingSceneNavigation = nil
        pdfDocument = nil
        markdownDocument = nil
        stopMarkdownFileWatcher()
        showMarkdownSearch = false
        markdownHasUnsavedDiskEdits = false
        markdownDiskConflictContent = nil
        markdownActiveHeadingId = nil
        markdownHeadingBackStack.removeAll()
        markdownHeadingForwardStack.removeAll()
        pdfCache?.clearCaches()
        pdfCache = nil
        currentPDFPageIndex = 0
        activeDrawingPDFPageIndex = nil
        pendingPDFNavigation = nil
        pendingPDFZoomStep = nil
        needsPDFFit = false
        needsInitialPDFFitOverrideLock = false
        pendingInitialPDFLocation = nil
        pendingInitialCanvasLocation = nil
        canRecordLastLocation = false
        isPDFScrollingFast = false
        pdfOutlineItems = []
        pdfBackStack.removeAll()
        pdfForwardStack.removeAll()
        pdfReturnPill = nil
        showPDFJumpHistoryPill = false
        showPDFSidebar = false
        showPDFGoToPage = false
        isPDFZoomLocked = false
        eraserHoverCanvasPoint = nil
        isPDFAnnotationMode = false
        showPDFSearchBar = false
        pdfSearchQuery = ""
        pdfSearchMatches = []
        pdfActiveSearchMatchIndex = 0
        isPDFSearching = false
        activePDFTextSelection = nil
        activePDFOverlayTool = .none
        activePDFStickyNoteId = nil
        activePDFRedactionDrag = nil
        selectionMarqueeRect = nil
        selectedPDFRedactionId = nil
        selectedPDFLoupeId = nil
        showPDFSignatureDrawer = false
        showPDFContactSheet = false
        showPDFSlideshow = false
        showPDFPageOrganizer = false
        showPDFInspector = false
        pdfInspectorInitialTab = .general
        showPDFDigitalSignSheet = false
        pdfSignatureReport = PDFSignatureVerificationReport(signatures: [], unsignedFields: [], verifiedAt: Date())
        isPDFSignatureBannerDismissed = false
        showPDFExportOptions = false
        pdfFormWidgets = []
        pdfSearchToken = UUID()
        pdfSearchDebounceWorkItem?.cancel()
        pdfSearchDebounceWorkItem = nil
        pdfOutlineLoadToken = UUID()
        currentViewportCenter = .zero
        currentViewportScale = 1.0
        needsDefaultSceneCapture = false
        cancelPendingMarkdownMetadataSync()
        imageCache.removeAll()
        sceneThumbnailCache.removeAllObjects()
        inFlightSceneThumbnails.removeAll()
        spatialGrid.invalidate()
        currentStroke = nil
        currentShape = nil
        editingShapeLabelId = nil
        activeSnapTarget = nil
        isQuickConnecting = false
        cancelTextEditing()
        selectedStrokeIds.removeAll()
        selectedImageIds.removeAll()
        selectedFillIds.removeAll()
        selectedShapeIds.removeAll()
        selectedTextIds.removeAll()
        selectionLasso.removeAll()
        selectionBoundary.removeAll()
        isMoving = false
        isResizing = false
        resizeImageId = nil
        resizeShapeId = nil
        moveSnapshotTaken = false
        liveTransformActive = false
        liveSelectionTransform = LiveSelectionTransform()
        cachedBoundConnectorIds.removeAll()
        cachedRotationHandleBase = nil
        history.clear()
        updateUndoRedo()
    }

    // MARK: - Shapes & Smart Connectors

    /// Finds the nearest magnetic anchor point on any 2D shape for line/arrow snapping.
    func findConnectorSnapTarget(
        near point: CGPoint,
        scale: CGFloat = 1.0,
        excludingShapeId: UUID? = nil,
        otherEndpoint: CGPoint? = nil
    ) -> ConnectorSnapTarget? {
        let snapRadius = 18 / max(scale, 0.25)
        let snapRadiusSq = snapRadius * snapRadius
        var bestTarget: ConnectorSnapTarget?
        var bestDistSq = snapRadiusSq

        for sh in shapes where !sh.kind.isLineLike {
            if let excludingShapeId, sh.id == excludingShapeId { continue }
            let expandedBox = sh.rotatedBoundingBox().insetBy(dx: -snapRadius, dy: -snapRadius)
            guard expandedBox.contains(point) else { continue }

            for anchor in ConnectorAnchor.edgeAnchors {
                let ap = sh.anchorPoint(for: anchor)
                let dSq = GeometryEngine.distanceSquared(point, ap)
                if dSq <= bestDistSq {
                    bestDistSq = dSq
                    bestTarget = ConnectorSnapTarget(shapeId: sh.id, anchor: anchor, point: ap)
                }
            }
        }
        if let bestTarget { return bestTarget }

        // If cursor is directly inside a 2D shape, snap to the nearest edge anchor facing the other endpoint (or cursor)
        let reference = otherEndpoint ?? point
        for sh in shapes.reversed() where !sh.kind.isLineLike {
            if let excludingShapeId, sh.id == excludingShapeId { continue }
            guard sh.containsInteriorPoint(point, padding: 4) else { continue }
            var closestAnchor: ConnectorAnchor = .top
            var closestPoint = sh.anchorPoint(for: .top)
            var minDistSq = CGFloat.infinity
            for anchor in ConnectorAnchor.edgeAnchors {
                let ap = sh.anchorPoint(for: anchor)
                let dSq = GeometryEngine.distanceSquared(reference, ap)
                if dSq < minDistSq {
                    minDistSq = dSq
                    closestAnchor = anchor
                    closestPoint = ap
                }
            }
            return ConnectorSnapTarget(shapeId: sh.id, anchor: closestAnchor, point: closestPoint)
        }
        return nil
    }

    /// Returns the 4 quick-connect handles for the currently selected single 2D shape (if any).
    func activeQuickConnectHandles(scale: CGFloat = 1.0) -> [QuickConnectHandle] {
        guard currentTool.isSelectionTool,
              !isMoving,
              !isResizing,
              !isRotating,
              !isQuickConnecting,
              selectedShapeIds.count == 1,
              selectedStrokeIds.isEmpty,
              selectedImageIds.isEmpty,
              selectedTextIds.isEmpty,
              let id = selectedShapeIds.first,
              onlyGroupedFillsForSingleShape(id),
              let sh = shapes.first(where: { $0.id == id && !$0.kind.isLineLike })
        else { return [] }
        return sh.quickConnectHandles(scale: scale)
    }

    /// Hit-tests the 4 quick-connect handles around a selected 2D shape.
    func hitTestQuickConnectHandle(_ point: CGPoint, scale: CGFloat = 1.0) -> QuickConnectHandle? {
        let handles = activeQuickConnectHandles(scale: scale)
        guard !handles.isEmpty else { return nil }
        let hitRadius = max(11, 13 / max(scale, 0.25))
        let hitRadiusSq = hitRadius * hitRadius
        for handle in handles {
            if GeometryEngine.distanceSquared(point, handle.handlePoint) <= hitRadiusSq {
                return handle
            }
        }
        return nil
    }

    /// Starts dragging a new bound connector directly from a 2D shape's quick-connect handle.
    func beginQuickConnect(from handle: QuickConnectHandle, at point: CGPoint, scale: CGFloat = 1.0) {
        isQuickConnecting = true
        let connectorKind: ShapeKind = shapeSettings.kind == .line ? .line : .arrow
        let snapEnd = findConnectorSnapTarget(
            near: point,
            scale: scale,
            excludingShapeId: handle.shapeId,
            otherEndpoint: handle.anchorPoint
        )
        activeSnapTarget = snapEnd
        let endCap: ConnectorArrowhead = connectorKind == .arrow
            ? (shapeSettings.startArrowhead == .none && shapeSettings.endArrowhead == .none ? .arrow : shapeSettings.endArrowhead)
            : shapeSettings.endArrowhead
        currentShape = CanvasShape(
            kind: connectorKind,
            start: handle.anchorPoint,
            end: snapEnd?.point ?? point,
            color: shapeColor,
            presetIndex: shapePresetIndex,
            lineWidth: shapeSettings.lineWidth,
            isFilled: false,
            rotation: 0,
            connectorStyle: shapeSettings.connectorStyle,
            startBinding: ConnectorBinding(shapeId: handle.shapeId, anchor: handle.anchor),
            endBinding: snapEnd.map { ConnectorBinding(shapeId: $0.shapeId, anchor: $0.anchor) },
            startArrowhead: shapeSettings.startArrowhead,
            endArrowhead: endCap,
            strokeDash: shapeSettings.strokeDash
        )
    }

    /// Recomputes bound endpoints for all attached connectors after 2D shapes move, resize, rotate, or get deleted.
    func refreshBoundConnectors() {
        var hasAnyBinding = false
        for sh in shapes where sh.kind.isLineLike {
            if sh.startBinding != nil || sh.endBinding != nil {
                hasAnyBinding = true
                break
            }
        }
        guard hasAnyBinding else { return }

        var targetsById: [UUID: CanvasShape] = [:]
        for sh in shapes where !sh.kind.isLineLike {
            targetsById[sh.id] = sh
        }

        var changed = false
        let updated = shapes.map { sh -> CanvasShape in
            guard sh.kind.isLineLike, (sh.startBinding != nil || sh.endBinding != nil) else { return sh }
            var copy = sh
            if let sb = sh.startBinding {
                if let target = targetsById[sb.shapeId] {
                    let newStart = target.anchorPoint(for: sb.anchor)
                    if abs(newStart.x - copy.start.x) > 0.01 || abs(newStart.y - copy.start.y) > 0.01 {
                        copy.start = CodablePoint(newStart)
                        changed = true
                    }
                } else {
                    copy.startBinding = nil
                    changed = true
                }
            }
            if let eb = sh.endBinding {
                if let target = targetsById[eb.shapeId] {
                    let newEnd = target.anchorPoint(for: eb.anchor)
                    if abs(newEnd.x - copy.end.x) > 0.01 || abs(newEnd.y - copy.end.y) > 0.01 {
                        copy.end = CodablePoint(newEnd)
                        changed = true
                    }
                } else {
                    copy.endBinding = nil
                    changed = true
                }
            }
            return copy
        }
        if changed {
            shapes = updated
        }
    }

    var hasSelectedConnectors: Bool {
        shapes.contains { selectedShapeIds.contains($0.id) && $0.kind.isLineLike }
    }

    var activeSelectedConnectorStyle: ConnectorStyle? {
        let styles = Set(shapes.filter { selectedShapeIds.contains($0.id) && $0.kind.isLineLike }.map(\.connectorStyle))
        return styles.count == 1 ? styles.first : nil
    }

    var activeSelectedStartArrowhead: ConnectorArrowhead? {
        let caps = Set(shapes.filter { selectedShapeIds.contains($0.id) && $0.kind.isLineLike }.map(\.startArrowhead))
        return caps.count == 1 ? caps.first : nil
    }

    var activeSelectedEndArrowhead: ConnectorArrowhead? {
        let caps = Set(shapes.filter { selectedShapeIds.contains($0.id) && $0.kind.isLineLike }.map(\.endArrowhead))
        return caps.count == 1 ? caps.first : nil
    }

    var activeSelectedStrokeDash: StrokeDashStyle? {
        let dashes = Set(shapes.filter { selectedShapeIds.contains($0.id) && $0.kind.isLineLike }.map(\.strokeDash))
        return dashes.count == 1 ? dashes.first : nil
    }

    func setSelectedConnectorsStyle(_ style: ConnectorStyle) {
        guard hasSelectedConnectors else { return }
        saveState()
        shapeSettings.connectorStyle = style
        shapes = shapes.map { sh in
            guard selectedShapeIds.contains(sh.id), sh.kind.isLineLike else { return sh }
            var copy = sh
            copy.connectorStyle = style
            return copy
        }
        updateUndoRedo()
        scheduleAutoSave()
    }

    func setSelectedConnectorArrowheads(start: ConnectorArrowhead?, end: ConnectorArrowhead?) {
        guard hasSelectedConnectors, (start != nil || end != nil) else { return }
        saveState()
        if let start { shapeSettings.startArrowhead = start }
        if let end { shapeSettings.endArrowhead = end }
        shapes = shapes.map { sh in
            guard selectedShapeIds.contains(sh.id), sh.kind.isLineLike else { return sh }
            var copy = sh
            if let start { copy.startArrowhead = start }
            if let end { copy.endArrowhead = end }
            return copy
        }
        updateUndoRedo()
        scheduleAutoSave()
    }

    func cycleSelectedStartArrowhead() {
        guard hasSelectedConnectors else { return }
        let next = (activeSelectedStartArrowhead ?? .none).next
        setSelectedConnectorArrowheads(start: next, end: nil)
    }

    func cycleSelectedEndArrowhead() {
        guard hasSelectedConnectors else { return }
        let next = (activeSelectedEndArrowhead ?? .none).next
        setSelectedConnectorArrowheads(start: nil, end: next)
    }

    func swapSelectedConnectorDirection() {
        guard hasSelectedConnectors else { return }
        saveState()
        var firstSwapped: (ConnectorArrowhead, ConnectorArrowhead)?
        shapes = shapes.map { sh in
            guard selectedShapeIds.contains(sh.id), sh.kind.isLineLike else { return sh }
            var copy = sh
            let oldStart = copy.startArrowhead
            copy.startArrowhead = copy.endArrowhead
            copy.endArrowhead = oldStart
            if firstSwapped == nil {
                firstSwapped = (copy.startArrowhead, copy.endArrowhead)
            }
            return copy
        }
        if let (newStart, newEnd) = firstSwapped {
            shapeSettings.startArrowhead = newStart
            shapeSettings.endArrowhead = newEnd
        }
        updateUndoRedo()
        scheduleAutoSave()
    }

    func setSelectedStrokeDash(_ dash: StrokeDashStyle) {
        guard hasSelectedConnectors else { return }
        saveState()
        shapeSettings.strokeDash = dash
        shapes = shapes.map { sh in
            guard selectedShapeIds.contains(sh.id), sh.kind.isLineLike else { return sh }
            var copy = sh
            copy.strokeDash = dash
            return copy
        }
        updateUndoRedo()
        scheduleAutoSave()
    }

    func cycleSelectedStrokeDash() {
        guard hasSelectedConnectors else { return }
        let next = (activeSelectedStrokeDash ?? .solid).next
        setSelectedStrokeDash(next)
    }

    var selectedSingleShape: CanvasShape? {
        guard selectedShapeIds.count == 1,
              selectedStrokeIds.isEmpty,
              selectedImageIds.isEmpty,
              selectedTextIds.isEmpty,
              let id = selectedShapeIds.first,
              onlyGroupedFillsForSingleShape(id) else { return nil }
        return shapes.first(where: { $0.id == id })
    }

    var selectedShapeLabel: String {
        selectedSingleShape?.label ?? ""
    }

    func setShapeLabel(_ text: String, for shapeId: UUID) {
        guard let idx = shapes.firstIndex(where: { $0.id == shapeId }) else { return }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let newLabel: String? = trimmed.isEmpty ? nil : trimmed
        guard shapes[idx].label != newLabel else { return }
        saveState()
        shapes[idx].label = newLabel
        updateUndoRedo()
        scheduleAutoSave()
    }

    func setSelectedShapeLabel(_ text: String) {
        guard let shape = selectedSingleShape else { return }
        setShapeLabel(text, for: shape.id)
    }

    func beginShape(at point: CGPoint, scale: CGFloat = 1.0) {
        if let pdf = pdfDocument {
            guard let pageIdx = pdf.pageIndex(at: point, activeSinglePage: currentPDFPageIndex) else {
                activeDrawingPDFPageIndex = nil
                return
            }
            activeDrawingPDFPageIndex = pageIdx
        }
        let isLine = shapeSettings.kind.isLineLike
        let startSnap = isLine ? findConnectorSnapTarget(near: point, scale: scale) : nil
        activeSnapTarget = startSnap
        let startPt = startSnap?.point ?? point
        currentShape = CanvasShape(
            kind: shapeSettings.kind,
            start: startPt,
            end: startPt,
            color: shapeColor,
            presetIndex: shapePresetIndex,
            lineWidth: shapeSettings.lineWidth,
            isFilled: isLine ? false : shapeSettings.isFilled,
            rotation: 0,
            connectorStyle: isLine ? shapeSettings.connectorStyle : .straight,
            startBinding: startSnap.map { ConnectorBinding(shapeId: $0.shapeId, anchor: $0.anchor) },
            endBinding: nil,
            startArrowhead: isLine ? shapeSettings.startArrowhead : .none,
            endArrowhead: isLine ? shapeSettings.endArrowhead : ConnectorArrowhead.none,
            strokeDash: isLine ? shapeSettings.strokeDash : .solid
        )
    }

    func updateShape(to point: CGPoint, constrain: Bool = false, scale: CGFloat = 1.0) {
        guard var shape = currentShape else { return }
        if shape.kind.isLineLike {
            let excludeId = shape.startBinding?.shapeId
            let endSnap = findConnectorSnapTarget(
                near: point,
                scale: scale,
                excludingShapeId: excludeId,
                otherEndpoint: shape.cgStart
            )
            activeSnapTarget = endSnap
            if let endSnap {
                shape.end = CodablePoint(endSnap.point)
                shape.endBinding = ConnectorBinding(shapeId: endSnap.shapeId, anchor: endSnap.anchor)
            } else {
                let targetEnd = constrain ? GeometryEngine.constrainShapeEnd(start: shape.cgStart, end: point, kind: shape.kind) : point
                shape.end = CodablePoint(targetEnd)
                shape.endBinding = nil
            }
        } else {
            activeSnapTarget = nil
            let targetEnd = constrain ? GeometryEngine.constrainShapeEnd(start: shape.cgStart, end: point, kind: shape.kind) : point
            shape.end = CodablePoint(targetEnd)
        }
        currentShape = shape
    }

    func endShape() {
        let wasQuickConnecting = isQuickConnecting
        isQuickConnecting = false
        activeSnapTarget = nil
        activeDrawingPDFPageIndex = nil
        guard let shape = currentShape else { return }
        currentShape = nil
        let dx = shape.cgEnd.x - shape.cgStart.x
        let dy = shape.cgEnd.y - shape.cgStart.y
        guard hypot(dx, dy) >= 4 else { return }
        let finalShape: CanvasShape
        let z = nextZOrder()
        if shape.kind.isLineLike {
            var s = shape
            s.zOrder = z
            finalShape = s
        } else {
            let r = shape.rect
            guard r.width >= 4 || r.height >= 4 else { return }
            finalShape = CanvasShape(
                id: shape.id,
                kind: shape.kind,
                start: CGPoint(x: r.minX, y: r.minY),
                end: CGPoint(x: r.maxX, y: r.maxY),
                codableColor: shape.color,
                presetIndex: shape.presetIndex,
                lineWidth: shape.lineWidth,
                isFilled: shape.isFilled,
                rotation: 0,
                startArrowhead: shape.startArrowhead,
                endArrowhead: shape.endArrowhead,
                strokeDash: shape.strokeDash,
                label: shape.label,
                zOrder: z
            )
        }
        saveState()
        shapes.append(finalShape)
        if wasQuickConnecting {
            clearSelection()
            selectedShapeIds = [finalShape.id]
        }
        updateUndoRedo()
        scheduleAutoSave()
    }

    // MARK: - Text Labels (Inline Editing)

    func beginTextEditing(at point: CGPoint, existingId: UUID? = nil) {
        if isEditingText {
            if let existingId, editingTextId == existingId { return }
            commitTextEditing()
        }
        if let existingId, let existing = textLabels.first(where: { $0.id == existingId }) {
            editingTextId = existing.id
            editingTextPosition = existing.cgPosition
            editingTextDraft = existing.text
            editingTextFontSize = existing.fontSize
            editingTextIsBold = existing.isBold
            editingTextPresetIndex = existing.presetIndex
            editingTextColor = existing.color
            editingTextRotation = existing.rotation
            // Sync toolbar settings to match the label being edited
            textSettings.fontSize = existing.fontSize
            textSettings.isBold = existing.isBold
            if existing.presetIndex >= 0, textSettings.lightPresets.indices.contains(existing.presetIndex) {
                textPresetIndex = existing.presetIndex
            }
            editingTextSelection = NSRange(location: (existing.text as NSString).length, length: 0)
            editingTextSelectionRevision &+= 1
            isEditingText = true
        } else {
            if let pdf = pdfDocument,
               pdf.pageIndex(at: point, activeSinglePage: currentPDFPageIndex) == nil {
                return
            }
            editingTextId = nil
            editingTextPosition = point
            editingTextDraft = ""
            editingTextFontSize = textSettings.fontSize
            editingTextIsBold = textSettings.isBold
            editingTextPresetIndex = textPresetIndex
            editingTextColor = CodableColor(textColor)
            editingTextRotation = 0
            editingTextSelection = NSRange(location: 0, length: 0)
            editingTextSelectionRevision &+= 1
            isEditingText = true
        }
    }

    func commitTextEditing() {
        guard isEditingText else { return }
        let draft = editingTextDraft
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let targetId = editingTextId
        let pos = editingTextPosition
        let fontSize = editingTextFontSize
        let isBold = editingTextIsBold
        let presetIdx = editingTextPresetIndex
        let color = editingTextColor
        let rotation = editingTextRotation

        isEditingText = false
        editingTextId = nil
        editingTextDraft = ""

        if let targetId {
            if trimmed.isEmpty {
                if textLabels.contains(where: { $0.id == targetId }) {
                    saveState()
                    textLabels.removeAll { $0.id == targetId }
                    selectedTextIds.remove(targetId)
                    updateUndoRedo()
                    scheduleAutoSave()
                }
            } else if let idx = textLabels.firstIndex(where: { $0.id == targetId }) {
                let existing = textLabels[idx]
                let updated = TextLabel(
                    id: existing.id,
                    text: draft,
                    position: pos,
                    fontSize: fontSize,
                    codableColor: color,
                    presetIndex: presetIdx,
                    isBold: isBold,
                    rotation: rotation
                )
                if updated != existing {
                    saveState()
                    textLabels[idx] = updated
                    updateUndoRedo()
                    scheduleAutoSave()
                }
            }
        } else if !trimmed.isEmpty {
            saveState()
            let newLabel = TextLabel(
                text: draft,
                position: pos,
                fontSize: fontSize,
                codableColor: color,
                presetIndex: presetIdx,
                isBold: isBold,
                rotation: rotation,
                zOrder: nextZOrder()
            )
            textLabels.append(newLabel)
            updateUndoRedo()
            scheduleAutoSave()
        }
    }

    func cancelTextEditing() {
        isEditingText = false
        editingTextId = nil
        editingTextDraft = ""
    }

    // MARK: - Strokes

    func beginStroke(at point: CGPoint, isEraser: Bool) {
        if let pdf = pdfDocument {
            if !isEraser {
                guard let pageIdx = pdf.pageIndex(at: point, activeSinglePage: currentPDFPageIndex) else {
                    activeDrawingPDFPageIndex = nil
                    return
                }
                activeDrawingPDFPageIndex = pageIdx
            } else {
                activeDrawingPDFPageIndex = nil
            }
        }
        let isSharpie = !isEraser && currentTool == .sharpie
        let isHighlighter = !isEraser && currentTool == .highlighter
        let pIdx: Int
        if isEraser { pIdx = -1 }
        else if isSharpie { pIdx = sharpiePresetIndex }
        else if isHighlighter { pIdx = highlighterPresetIndex }
        else { pIdx = penPresetIndex }

        let strokeColor: CodableColor
        if isEraser {
            strokeColor = CodableColor(.white)
        } else if isSharpie {
            strokeColor = CodableColor(sharpieColor)
        } else if isHighlighter {
            let rgb = CodableColor(highlighterColor)
            strokeColor = CodableColor(r: rgb.r, g: rgb.g, b: rgb.b, a: highlighterSettings.opacity)
        } else {
            strokeColor = CodableColor(penColor)
        }

        let width: CGFloat
        if isEraser { width = eraserSettings.size }
        else if isSharpie { width = sharpieSettings.thickness }
        else if isHighlighter { width = highlighterSettings.thickness }
        else { width = penSettings.thickness }

        isCurrentStrokeSnapped = false
        lastRawStrokePoint = point
        currentStroke = Stroke(
            points: [point],
            codableColor: strokeColor,
            lineWidth: width,
            isEraser: isEraser,
            presetIndex: pIdx,
            isCatmullRom: !isEraser,
            isSharpie: isSharpie,
            isHighlighter: isHighlighter
        )
    }

    func addPoint(_ point: CGPoint) {
        guard !isCurrentStrokeSnapped else { return }
        guard let stroke = currentStroke, let last = stroke.points.last else {
            lastRawStrokePoint = point
            currentStroke?.points.append(point)
            return
        }
        // Filter duplicate / sub-pixel jitter points in canvas space.
        if GeometryEngine.distanceSquared(last, point) < minStrokePointDistanceSq {
            return
        }
        lastRawStrokePoint = point
        let s = AppSettings.clampedStrokeSmoothing(appSettings.strokeSmoothing)
        if !stroke.isEraser {
            let d = hypot(point.x - last.x, point.y - last.y)
            let alphaMin: Double
            let dMax: Double
            if s <= 0.5 {
                let eff = 0.5 + s
                alphaMin = 1.0 - 0.50 * eff
                dMax = 24.0
            } else {
                let extra = (s - 0.5) * 2.0
                alphaMin = 0.50 - 0.28 * extra
                dMax = 24.0 + 16.0 * extra
            }
            if d < dMax {
                let t = min(max((d - 3.0) / (dMax - 3.0), 0.0), 1.0)
                let alpha = alphaMin * (1.0 - t) + t
                let stabilized = CGPoint(
                    x: last.x + (point.x - last.x) * alpha,
                    y: last.y + (point.y - last.y) * alpha
                )
                if GeometryEngine.distanceSquared(last, stabilized) >= 0.25 * 0.25 {
                    currentStroke?.points.append(stabilized)
                } else {
                    currentStroke?.points.append(point)
                }
                return
            }
        }
        currentStroke?.points.append(point)
    }

    /// Snaps the active pen/sharpie/highlighter stroke into a crisp geometric line, circle/ellipse, or rectangle
    /// when the user pauses briefly ("Draw & Hold"). Returns `true` if snapped.
    @discardableResult
    func snapCurrentStrokeToShape() -> Bool {
        guard appSettings.enableShapeDetection else { return false }
        guard !isCurrentStrokeSnapped else { return false }
        guard var stroke = currentStroke, !stroke.isEraser, stroke.points.count >= 3 else { return false }
        guard let snapped = GeometryEngine.recognizeShape(from: stroke.points) else { return false }
        stroke = Stroke(
            id: stroke.id,
            points: snapped,
            codableColor: stroke.color,
            lineWidth: stroke.lineWidth,
            isEraser: false,
            presetIndex: stroke.presetIndex,
            isCatmullRom: false,
            isSharpie: stroke.isSharpie,
            isHighlighter: stroke.isHighlighter,
            zOrder: stroke.zOrder
        )
        isCurrentStrokeSnapped = true
        lastRawStrokePoint = nil
        currentStroke = stroke
        return true
    }

    func endStroke() {
        activeDrawingPDFPageIndex = nil
        let wasSnapped = isCurrentStrokeSnapped
        let finalRawPoint = lastRawStrokePoint
        isCurrentStrokeSnapped = false
        lastRawStrokePoint = nil
        guard let stroke = currentStroke else { return }
        currentStroke = nil

        if stroke.isEraser {
            let updatedStrokes: [Stroke]
            if eraserSettings.eraseTarget == .fill {
                updatedStrokes = strokes
            } else {
                updatedStrokes = GeometryEngine.erase(
                    strokes: strokes,
                    with: stroke,
                    mode: eraserSettings.mode,
                    target: eraserSettings.eraseTarget,
                    spatialGrid: spatialGrid
                )
            }
            let eraserRadius = max(stroke.lineWidth / 2, 6)
            let eraserRawBounds = GeometryEngine.strokeBounds(stroke)
            let updatedFills: [FillShape]
            if (eraserSettings.eraseTarget == .all || eraserSettings.eraseTarget == .fill) && !fills.isEmpty {
                updatedFills = GeometryEngine.eraseFills(
                    fills,
                    with: stroke,
                    target: eraserSettings.eraseTarget
                )
            } else {
                updatedFills = fills
            }
            let updatedShapes: [CanvasShape]
            let updatedTexts: [TextLabel]
            if eraserSettings.eraseTarget == .all {
                if !shapes.isEmpty {
                    updatedShapes = shapes.filter { shape in
                        let expandedBox = shape.rotatedBoundingBox().insetBy(dx: -eraserRadius, dy: -eraserRadius)
                        guard !expandedBox.isNull, expandedBox.intersects(eraserRawBounds) else { return true }
                        for p in stroke.points {
                            if expandedBox.contains(p) && shape.containsPoint(p, tolerance: eraserRadius) {
                                return false
                            }
                        }
                        return true
                    }
                } else {
                    updatedShapes = shapes
                }
                if !textLabels.isEmpty {
                    updatedTexts = textLabels.filter { label in
                        let expandedBox = label.rotatedBoundingBox().insetBy(dx: -eraserRadius, dy: -eraserRadius)
                        guard !expandedBox.isNull, expandedBox.intersects(eraserRawBounds) else { return true }
                        let s = label.measuredSize()
                        let c = CGPoint(x: label.cgPosition.x + s.width / 2, y: label.cgPosition.y + s.height / 2)
                        let halfW = s.width / 2 + eraserRadius
                        let halfH = s.height / 2 + eraserRadius
                        let rot = label.rotation != 0 ? -label.cgRotation : 0
                        for p in stroke.points {
                            guard expandedBox.contains(p) else { continue }
                            let localPt = rot != 0 ? GeometryEngine.rotatePoint(p, around: c, by: rot) : p
                            if abs(localPt.x - c.x) <= halfW && abs(localPt.y - c.y) <= halfH {
                                return false
                            }
                        }
                        return true
                    }
                } else {
                    updatedTexts = textLabels
                }
            } else {
                updatedShapes = shapes
                updatedTexts = textLabels
            }

            let strokesChanged = updatedStrokes.count != strokes.count
                || !zip(updatedStrokes, strokes).allSatisfy({ $0.id == $1.id && $0.points.count == $1.points.count })
            let fillsChanged = updatedFills.count != fills.count
            let shapesChanged = updatedShapes.count != shapes.count
            let textsChanged = updatedTexts.count != textLabels.count
            if strokesChanged || fillsChanged || shapesChanged || textsChanged {
                saveState()
                if strokesChanged {
                    strokes = updatedStrokes
                    spatialGrid.rebuild(with: strokes)
                }
                if fillsChanged {
                    fills = updatedFills
                }
                if shapesChanged {
                    shapes = updatedShapes
                }
                if textsChanged {
                    textLabels = updatedTexts
                }
                updateUndoRedo()
                scheduleAutoSave()
            }
            return
        }

        guard !stroke.points.isEmpty else { return }
        saveState()
        var committed = stroke
        if !wasSnapped {
            if let rawEnd = finalRawPoint, let lastPt = committed.points.last {
                let dSq = GeometryEngine.distanceSquared(lastPt, rawEnd)
                if dSq > minStrokePointDistanceSq {
                    committed.points.append(rawEnd)
                } else if dSq > 1e-4 && committed.points.count >= 2 {
                    committed.points[committed.points.count - 1] = rawEnd
                }
            }
            let s = AppSettings.clampedStrokeSmoothing(appSettings.strokeSmoothing)
            if committed.points.count >= 4 {
                committed.points = GeometryEngine.smoothStrokePoints(committed.points, amount: CGFloat(s))
            }
        }
        committed.zOrder = nextZOrder()
        strokes.append(committed)
        spatialGrid.sync(with: strokes)
        updateUndoRedo()
        scheduleAutoSave()
    }

    // MARK: - Lasso Selection

    func beginLasso(at point: CGPoint) {
        selectionLasso = [point]
    }

    func addLassoPoint(_ point: CGPoint) {
        if let last = selectionLasso.last, GeometryEngine.distanceSquared(last, point) < 25 { return }
        selectionLasso.append(point)
    }

    func endLasso(scale: CGFloat = 1.0) {
        guard selectionLasso.count >= 3 else {
            let tapPoint = selectionLasso.first
            selectionLasso = []
            if let tapPoint {
                _ = selectElement(at: tapPoint, scale: scale)
            }
            return
        }

        let path = CGMutablePath()
        path.move(to: selectionLasso[0])
        for i in 1..<selectionLasso.count {
            path.addLine(to: selectionLasso[i])
        }
        path.closeSubpath()

        var hitStrokes = Set<UUID>()
        var hitFills = Set<UUID>()
        var hitImages = Set<UUID>()
        var hitShapes = Set<UUID>()
        var hitTexts = Set<UUID>()

        spatialGrid.sync(with: strokes)
        let candidateIndices = spatialGrid.queryIndices(in: path.boundingBoxOfPath)
        for idx in candidateIndices {
            let stroke = strokes[idx]
            guard !stroke.isEraser else { continue }
            for p in stroke.points where path.contains(p) {
                hitStrokes.insert(stroke.id)
                break
            }
        }

        for fill in fills {
            let box = fill.boundingBox()
            guard !box.isNull else { continue }
            let center = CGPoint(x: box.midX, y: box.midY)
            if path.contains(center) || fill.contours.first?.contains(where: { path.contains($0) }) == true {
                hitFills.insert(fill.id)
            }
        }

        for img in placedImages {
            let center = img.cgCenter
            if path.contains(center) || img.rotatedCorners().contains(where: { path.contains($0) }) {
                hitImages.insert(img.id)
            }
        }

        for sh in shapes {
            let center = sh.cgCenter
            if path.contains(center) || sh.rotatedCorners().contains(where: { path.contains($0) }) {
                hitShapes.insert(sh.id)
            }
        }

        for lbl in textLabels {
            let center = lbl.cgCenter
            if path.contains(center) || lbl.rotatedCorners().contains(where: { path.contains($0) }) {
                hitTexts.insert(lbl.id)
            }
        }

        // Lassoing empty space shouldn't leave a stale marching-ants loop behind.
        guard !hitStrokes.isEmpty || !hitFills.isEmpty || !hitImages.isEmpty || !hitShapes.isEmpty || !hitTexts.isEmpty else {
            selectionLasso = []
            clearSelection()
            return
        }

        saveState()
        expandSelectionWithGroupedShapeFills(
            strokeIds: &hitStrokes,
            fillIds: &hitFills,
            shapeIds: &hitShapes
        )
        selectedStrokeIds = hitStrokes
        selectedFillIds = hitFills
        selectedImageIds = hitImages
        selectedShapeIds = hitShapes
        selectedTextIds = hitTexts
        if hitImages.isEmpty && hitTexts.isEmpty && hitStrokes.isEmpty && hitShapes.count == 1,
           let sid = hitShapes.first,
           shapes.first(where: { $0.id == sid })?.kind.isLineLike == false,
           onlyGroupedFillsForSingleShape(sid) {
            selectionBoundary = []
        } else if let box = selectionBoundsRect(
            strokeIds: hitStrokes,
            fillIds: hitFills,
            imageIds: hitImages,
            shapeIds: hitShapes,
            textIds: hitTexts,
            padding: 8
        ) {
            selectionBoundary = paddedBoundingPolygon(for: box)
        } else {
            selectionBoundary = selectionLasso
        }
        selectionLasso = []
        resetSelectionRotationTracking()
        updateUndoRedo()
    }

    private func selectionBoundsRect(
        strokeIds: Set<UUID>,
        fillIds: Set<UUID>,
        imageIds: Set<UUID>,
        shapeIds: Set<UUID>,
        textIds: Set<UUID>,
        padding: CGFloat = 8
    ) -> CGRect? {
        var box = CGRect.null
        for s in strokes where strokeIds.contains(s.id) {
            let b = GeometryEngine.boundingBox(of: [s], images: [], fills: [], padding: 0) ?? .null
            if !b.isNull { box = box.isNull ? b : box.union(b) }
        }
        for f in fills where fillIds.contains(f.id) {
            let b = f.boundingBox()
            if !b.isNull { box = box.isNull ? b : box.union(b) }
        }
        for img in placedImages where imageIds.contains(img.id) {
            let b = img.rotatedBoundingBox()
            if !b.isNull { box = box.isNull ? b : box.union(b) }
        }
        for sh in shapes where shapeIds.contains(sh.id) {
            let b = sh.rotatedBoundingBox()
            if !b.isNull { box = box.isNull ? b : box.union(b) }
        }
        for lbl in textLabels where textIds.contains(lbl.id) {
            let b = lbl.rotatedBoundingBox()
            if !b.isNull { box = box.isNull ? b : box.union(b) }
        }
        guard !box.isNull else { return nil }
        return box.insetBy(dx: -padding, dy: -padding)
    }

    /// Hit-tests top-to-bottom (text labels → strokes → shapes → fills → placed images) to check whether any
    /// selectable canvas element lies under `point`.
    func hasElement(at point: CGPoint, scale: CGFloat = 1.0) -> Bool {
        if hitTestTextLabel(at: point) != nil { return true }
        if hitTestStroke(at: point, scale: scale) != nil { return true }
        if hitTestShape(at: point, scale: scale) != nil { return true }
        if hitTestFill(at: point) != nil { return true }
        if hitTestImage(point) != nil { return true }
        return false
    }

    enum TextHitZone: Equatable {
        case edge
        case interior
    }

    func hitTestTextLabel(at point: CGPoint) -> TextLabel? {
        for lbl in textLabels.reversed() {
            if lbl.containsPoint(point, padding: 6) {
                return lbl
            }
        }
        return nil
    }

    /// Hit-tests currently selected text labels and distinguishes between hovering near the border
    /// (`.edge` -> move) versus over the text content (`.interior` -> I-beam / edit).
    func hitTestSelectedTextZone(at point: CGPoint, scale: CGFloat = 1.0) -> (label: TextLabel, zone: TextHitZone)? {
        guard !selectedTextIds.isEmpty else { return nil }
        let safeScale = max(scale, 0.2)
        let outerPad = max(10, 12 / safeScale)
        let innerBandX = max(5, 6 / safeScale)
        let innerBandY = max(4, 5 / safeScale)
        for lbl in textLabels.reversed() where selectedTextIds.contains(lbl.id) {
            let s = lbl.measuredSize()
            let c = lbl.cgCenter
            let localPt = lbl.rotation != 0
                ? GeometryEngine.rotatePoint(point, around: c, by: -lbl.cgRotation)
                : point
            let dx = abs(localPt.x - c.x)
            let dy = abs(localPt.y - c.y)
            if dx <= s.width / 2 + outerPad && dy <= s.height / 2 + outerPad {
                let insetX = min(innerBandX, s.width * 0.22)
                let insetY = min(innerBandY, s.height * 0.24)
                if dx <= max(0, s.width / 2 - insetX) && dy <= max(0, s.height / 2 - insetY) {
                    return (lbl, .interior)
                }
                return (lbl, .edge)
            }
        }
        return nil
    }

    func hitTestShape(at point: CGPoint, scale: CGFloat = 1.0) -> CanvasShape? {
        let tol = max(10, 12 / max(scale, 0.1))
        for sh in shapes.reversed() {
            if sh.containsPoint(point, tolerance: tol) {
                return sh
            }
        }
        return nil
    }

    func hitTestSelectedShape(at point: CGPoint, scale: CGFloat = 1.0) -> CanvasShape? {
        let tol = max(14, 14 / max(scale, 0.1))
        for sh in shapes.reversed() where selectedShapeIds.contains(sh.id) {
            if sh.containsPoint(point, tolerance: tol) {
                return sh
            }
            if !sh.kind.isLineLike && sh.containsInteriorPoint(point, padding: 6) {
                return sh
            }
            if sh.kind.isLineLike, let lbl = sh.label, !lbl.isEmpty {
                let mid = sh.connectorMidpoint()
                if abs(point.x - mid.x) <= 60 && abs(point.y - mid.y) <= 20 {
                    return sh
                }
            }
        }
        return nil
    }

    private func hitTestStroke(at point: CGPoint, scale: CGFloat) -> Stroke? {
        hitTestStrokeWithIndex(at: point, scale: scale)?.stroke
    }

    private func hitTestStrokeWithIndex(at point: CGPoint, scale: CGFloat) -> (stroke: Stroke, index: Int)? {
        let baseRadius = max(10, 12 / max(scale, 0.1))
        let queryRadius = baseRadius + 24
        let queryRect = CGRect(
            x: point.x - queryRadius,
            y: point.y - queryRadius,
            width: queryRadius * 2,
            height: queryRadius * 2
        )
        spatialGrid.sync(with: strokes)
        let candidates = spatialGrid.queryIndices(in: queryRect).sorted { a, b in
            effectiveZOrderRank(explicit: strokes[a].zOrder, legacyBucket: 3, arrayIndex: a)
                > effectiveZOrderRank(explicit: strokes[b].zOrder, legacyBucket: 3, arrayIndex: b)
        }
        for idx in candidates {
            let stroke = strokes[idx]
            guard !stroke.isEraser, !stroke.points.isEmpty else { continue }
            let halfWidth = (stroke.isSharpie ? stroke.lineWidth + 3 : stroke.lineWidth) / 2
            let hitR = baseRadius + halfWidth
            let hitRSq = hitR * hitR
            if stroke.points.count == 1 {
                if GeometryEngine.distanceSquared(point, stroke.points[0]) <= hitRSq {
                    return (stroke, idx)
                }
            } else {
                for i in 0..<(stroke.points.count - 1) {
                    if GeometryEngine.pointSegmentDistanceSquared(point, stroke.points[i], stroke.points[i + 1]) <= hitRSq {
                        return (stroke, idx)
                    }
                }
            }
        }
        return nil
    }

    private func hitTestFill(at point: CGPoint) -> FillShape? {
        for fill in fills.reversed() {
            let box = fill.boundingBox()
            guard !box.isNull, box.contains(point) else { continue }
            if fill.makeCGPath().contains(point, using: .evenOdd) {
                return fill
            }
        }
        return nil
    }

    private func paddedBoundingPolygon(for rect: CGRect) -> [CGPoint] {
        guard !rect.isNull, rect.width > 0, rect.height > 0 else { return [] }
        let r = min(8, rect.width * 0.25, rect.height * 0.25)
        return [
            CGPoint(x: rect.minX + r, y: rect.minY),
            CGPoint(x: rect.maxX - r, y: rect.minY),
            CGPoint(x: rect.maxX, y: rect.minY + r),
            CGPoint(x: rect.maxX, y: rect.maxY - r),
            CGPoint(x: rect.maxX - r, y: rect.maxY),
            CGPoint(x: rect.minX + r, y: rect.maxY),
            CGPoint(x: rect.minX, y: rect.maxY - r),
            CGPoint(x: rect.minX, y: rect.minY + r),
            CGPoint(x: rect.minX + r, y: rect.minY),
        ]
    }

    /// Selects the single topmost element (ordered by unified Z-Order) under `point`.
    /// Returns `true` if an element was found and selected.
    @discardableResult
    func selectElement(at point: CGPoint, scale: CGFloat = 1.0) -> Bool {
        enum HitCandidate {
            case text(TextLabel)
            case stroke(Stroke)
            case shape(CanvasShape)
            case fill(FillShape)
            case image(UUID)
        }
        var best: (rank: (Int, Int, Int), candidate: HitCandidate)? = nil

        func consider(_ rank: (Int, Int, Int), _ candidate: HitCandidate) {
            if let current = best {
                if rank > current.rank { best = (rank, candidate) }
            } else {
                best = (rank, candidate)
            }
        }

        for (i, lbl) in textLabels.enumerated() where !lbl.text.isEmpty && lbl.containsPoint(point) {
            consider(effectiveZOrderRank(explicit: lbl.zOrder, legacyBucket: 4, arrayIndex: i), .text(lbl))
        }
        if let hit = hitTestStrokeWithIndex(at: point, scale: scale) {
            consider(effectiveZOrderRank(explicit: hit.stroke.zOrder, legacyBucket: 3, arrayIndex: hit.index), .stroke(hit.stroke))
        }
        let shapeTol = max(10, 12 / max(scale, 0.1))
        for (i, sh) in shapes.enumerated() where sh.containsPoint(point, tolerance: shapeTol) {
            consider(effectiveZOrderRank(explicit: sh.zOrder, legacyBucket: 2, arrayIndex: i), .shape(sh))
        }
        for (i, fill) in fills.enumerated() {
            let box = fill.boundingBox()
            guard !box.isNull, box.contains(point) else { continue }
            if fill.makeCGPath().contains(point, using: .evenOdd) {
                consider(effectiveZOrderRank(explicit: fill.zOrder, legacyBucket: 1, arrayIndex: i), .fill(fill))
            }
        }
        for (i, img) in placedImages.enumerated() where img.containsPoint(point) {
            consider(effectiveZOrderRank(explicit: img.zOrder, legacyBucket: 0, arrayIndex: i), .image(img.id))
        }

        guard let winner = best?.candidate else { return false }
        saveState()
        clearSelection()
        switch winner {
        case .text(let lbl):
            selectedTextIds = [lbl.id]
        case .stroke(let stroke):
            var sIds: Set<UUID> = [stroke.id]
            var fIds = Set<UUID>()
            var shIds = Set<UUID>()
            expandSelectionWithGroupedShapeFills(strokeIds: &sIds, fillIds: &fIds, shapeIds: &shIds)
            selectedStrokeIds = sIds
            selectedFillIds = fIds
            selectedShapeIds = shIds
            if let box = selectionBoundsRect(
                strokeIds: sIds,
                fillIds: fIds,
                imageIds: [],
                shapeIds: shIds,
                textIds: [],
                padding: 8
            ) {
                selectionBoundary = paddedBoundingPolygon(for: box)
            }
        case .shape(let shape):
            var sIds = Set<UUID>()
            var fIds = Set<UUID>()
            var shIds: Set<UUID> = [shape.id]
            expandSelectionWithGroupedShapeFills(strokeIds: &sIds, fillIds: &fIds, shapeIds: &shIds)
            selectedStrokeIds = sIds
            selectedFillIds = fIds
            selectedShapeIds = shIds
            if !sIds.isEmpty,
               let box = selectionBoundsRect(strokeIds: sIds, fillIds: fIds, imageIds: [], shapeIds: shIds, textIds: [], padding: 8) {
                selectionBoundary = paddedBoundingPolygon(for: box)
            }
        case .fill(let fill):
            var sIds = Set<UUID>()
            var fIds: Set<UUID> = [fill.id]
            var shIds = Set<UUID>()
            expandSelectionWithGroupedShapeFills(strokeIds: &sIds, fillIds: &fIds, shapeIds: &shIds)
            selectedStrokeIds = sIds
            selectedFillIds = fIds
            selectedShapeIds = shIds
            if sIds.isEmpty && shIds.count == 1,
               let sid = shIds.first,
               shapes.first(where: { $0.id == sid })?.kind.isLineLike == false,
               onlyGroupedFillsForSingleShape(sid) {
                selectionBoundary = []
            } else if let box = selectionBoundsRect(
                strokeIds: sIds,
                fillIds: fIds,
                imageIds: [],
                shapeIds: shIds,
                textIds: [],
                padding: 8
            ) {
                selectionBoundary = paddedBoundingPolygon(for: box)
            }
        case .image(let imgId):
            selectedImageIds = [imgId]
        }
        updateUndoRedo()
        return true
    }

    var hasAnySelectionOrLasso: Bool {
        !selectedStrokeIds.isEmpty
            || !selectedImageIds.isEmpty
            || !selectedFillIds.isEmpty
            || !selectedShapeIds.isEmpty
            || !selectedTextIds.isEmpty
            || !selectionBoundary.isEmpty
            || !selectionLasso.isEmpty
    }

    /// Rectangular marquee selection for the Pointer (Arrow) tool.
    func beginMarqueeSelection(at point: CGPoint) {
        selectionMarqueeRect = CGRect(origin: point, size: .zero)
    }

    func updateMarqueeSelection(from start: CGPoint, to current: CGPoint) {
        selectionMarqueeRect = CGRect(
            x: min(start.x, current.x),
            y: min(start.y, current.y),
            width: abs(current.x - start.x),
            height: abs(current.y - start.y)
        )
    }

    func endMarqueeSelection(scale: CGFloat = 1.0) {
        guard let rect = selectionMarqueeRect else { return }
        selectionMarqueeRect = nil
        let minDrag = 6 / max(scale, 0.1)
        if rect.width < minDrag && rect.height < minDrag {
            _ = selectElement(at: rect.origin, scale: scale)
            return
        }

        var hitStrokes = Set<UUID>()
        var hitFills = Set<UUID>()
        var hitImages = Set<UUID>()
        var hitShapes = Set<UUID>()
        var hitTexts = Set<UUID>()

        spatialGrid.sync(with: strokes)
        for idx in spatialGrid.queryIndices(in: rect) {
            let stroke = strokes[idx]
            guard !stroke.isEraser else { continue }
            if stroke.points.contains(where: { rect.contains($0) }) {
                hitStrokes.insert(stroke.id)
            }
        }

        for fill in fills {
            let box = fill.boundingBox()
            if !box.isNull && box.intersects(rect) {
                hitFills.insert(fill.id)
            }
        }

        for img in placedImages {
            if img.rotatedBoundingBox().intersects(rect) {
                hitImages.insert(img.id)
            }
        }

        for sh in shapes {
            if sh.rotatedBoundingBox().intersects(rect) {
                hitShapes.insert(sh.id)
            }
        }

        for lbl in textLabels {
            if lbl.rotatedBoundingBox().intersects(rect) {
                hitTexts.insert(lbl.id)
            }
        }

        guard !hitStrokes.isEmpty || !hitFills.isEmpty || !hitImages.isEmpty || !hitShapes.isEmpty || !hitTexts.isEmpty else {
            clearSelection()
            return
        }

        saveState()
        expandSelectionWithGroupedShapeFills(
            strokeIds: &hitStrokes,
            fillIds: &hitFills,
            shapeIds: &hitShapes
        )
        selectedStrokeIds = hitStrokes
        selectedFillIds = hitFills
        selectedImageIds = hitImages
        selectedShapeIds = hitShapes
        selectedTextIds = hitTexts
        selectedPDFRedactionId = nil
        selectedPDFLoupeId = nil
        if hitImages.isEmpty && hitTexts.isEmpty && hitStrokes.isEmpty && hitShapes.count == 1,
           let sid = hitShapes.first,
           shapes.first(where: { $0.id == sid })?.kind.isLineLike == false,
           onlyGroupedFillsForSingleShape(sid) {
            selectionBoundary = []
        } else if let box = selectionBoundsRect(
            strokeIds: hitStrokes,
            fillIds: hitFills,
            imageIds: hitImages,
            shapeIds: hitShapes,
            textIds: hitTexts,
            padding: 8
        ) {
            selectionBoundary = paddedBoundingPolygon(for: box)
        } else {
            selectionBoundary = paddedBoundingPolygon(for: rect)
        }
        resetSelectionRotationTracking()
        updateUndoRedo()
    }

    var hasSelectedItems: Bool {
        !selectedStrokeIds.isEmpty
            || !selectedImageIds.isEmpty
            || !selectedFillIds.isEmpty
            || !selectedShapeIds.isEmpty
            || !selectedTextIds.isEmpty
            || selectedPDFRedactionId != nil
            || selectedPDFLoupeId != nil
    }

    /// Tight canvas-space bounding box enclosing all currently selected canvas objects (with 6pt padding), or `nil` when empty.
    var currentSelectionBoundsRect: CGRect? {
        guard !selectedStrokeIds.isEmpty
                || !selectedImageIds.isEmpty
                || !selectedFillIds.isEmpty
                || !selectedShapeIds.isEmpty
                || !selectedTextIds.isEmpty else {
            return nil
        }
        return selectionBoundsRect(
            strokeIds: selectedStrokeIds,
            fillIds: selectedFillIds,
            imageIds: selectedImageIds,
            shapeIds: selectedShapeIds,
            textIds: selectedTextIds,
            padding: 6
        )
    }

    /// Clears the active lasso/pointer selection and any in-progress marquee/transform while
    /// keeping the active selection tool active.
    func clearLassoSelection() {
        if isRotating { commitRotate() }
        if isMoving || isResizing { commitMove() }
        selectionLasso.removeAll()
        selectionMarqueeRect = nil
        pendingDeselectPoint = nil
        clearSelection()
        showDeleteMenu = false
    }

    // MARK: - Move, Resize & Rotate Selection

    struct RotationHandleGeometry {
        let pivot: CGPoint
        let stemStart: CGPoint
        let handleCenter: CGPoint
        let displayAngleRadians: CGFloat
    }

    func resetSelectionRotationTracking() {
        isRotating = false
        isActivelyTransformingSelection = false
        selectionRotationAngle = 0
        isRotationSnapped = false
        selectionRotationPivot = nil
        if liveTransformActive {
            liveTransformActive = false
            liveSelectionTransform = LiveSelectionTransform()
            cachedBoundConnectorIds.removeAll()
            committedRevision &+= 1
        }
        cachedRotationHandleBase = nil
    }

    /// IDs of unselected line-like connectors attached to any currently selected 2D shape.
    var liveTransformBoundConnectorIds: Set<UUID> {
        cachedBoundConnectorIds
    }

    private func computeBoundConnectorIdsForSelectedShapes() -> Set<UUID> {
        guard !selectedShapeIds.isEmpty else { return [] }
        var ids = Set<UUID>()
        for sh in shapes where sh.kind.isLineLike && !selectedShapeIds.contains(sh.id) {
            if let sb = sh.startBinding, selectedShapeIds.contains(sb.shapeId) {
                ids.insert(sh.id)
            } else if let eb = sh.endBinding, selectedShapeIds.contains(eb.shapeId) {
                ids.insert(sh.id)
            }
        }
        return ids
    }

    /// Returns unselected connectors bound to moving/rotating 2D shapes with live rubber-banded endpoints.
    func liveTransformedBoundConnectors() -> [CanvasShape] {
        guard liveTransformActive, !cachedBoundConnectorIds.isEmpty else { return [] }
        var targetsById: [UUID: CanvasShape] = [:]
        for sh in shapes where !sh.kind.isLineLike && selectedShapeIds.contains(sh.id) {
            targetsById[sh.id] = sh
        }
        let tf = liveSelectionTransform
        var result: [CanvasShape] = []
        result.reserveCapacity(cachedBoundConnectorIds.count)
        for sh in shapes where cachedBoundConnectorIds.contains(sh.id) {
            var copy = sh
            if let sb = sh.startBinding, let target = targetsById[sb.shapeId] {
                copy.start = CodablePoint(tf.apply(to: target.anchorPoint(for: sb.anchor)))
            }
            if let eb = sh.endBinding, let target = targetsById[eb.shapeId] {
                copy.end = CodablePoint(tf.apply(to: target.anchorPoint(for: eb.anchor)))
            }
            result.append(copy)
        }
        return result
    }

    func clearSelection() {
        selectedStrokeIds.removeAll()
        selectedImageIds.removeAll()
        selectedFillIds.removeAll()
        selectedShapeIds.removeAll()
        selectedTextIds.removeAll()
        selectedPDFRedactionId = nil
        selectedPDFLoupeId = nil
        selectionBoundary.removeAll()
        resetSelectionRotationTracking()
    }

    /// Effective rotation angle (in radians) for the current selection.
    /// For a single selected image, 2D shape, or text label, reflects its persistent `rotation`;
    /// otherwise the cumulative rotation applied during the active selection session.
    var effectiveSelectionRotation: CGFloat {
        let liveRotDelta: CGFloat = liveTransformActive ? liveSelectionTransform.rotationDelta : 0
        if selectedStrokeIds.isEmpty && selectedFillIds.isEmpty && selectedShapeIds.isEmpty && selectedTextIds.isEmpty,
           selectedImageIds.count == 1,
           let id = selectedImageIds.first,
           let img = placedImages.first(where: { $0.id == id }) {
            return GeometryEngine.normalizeAngle(img.cgRotation + liveRotDelta)
        }
        if selectedStrokeIds.isEmpty && selectedImageIds.isEmpty && selectedTextIds.isEmpty,
           selectedShapeIds.count == 1,
           let id = selectedShapeIds.first,
           onlyGroupedFillsForSingleShape(id),
           let sh = shapes.first(where: { $0.id == id }),
           !sh.kind.isLineLike {
            return GeometryEngine.normalizeAngle(sh.cgRotation + liveRotDelta)
        }
        if selectedStrokeIds.isEmpty && selectedFillIds.isEmpty && selectedImageIds.isEmpty && selectedShapeIds.isEmpty,
           selectedTextIds.count == 1,
           let id = selectedTextIds.first,
           let lbl = textLabels.first(where: { $0.id == id }) {
            return GeometryEngine.normalizeAngle(lbl.cgRotation + liveRotDelta)
        }
        return GeometryEngine.normalizeAngle(selectionRotationAngle)
    }

    /// Whether the current selection has a non-zero rotation that can be reset.
    var canResetSelectionRotation: Bool {
        if abs(effectiveSelectionRotation) > 0.001 { return true }
        for img in placedImages where selectedImageIds.contains(img.id) {
            if abs(GeometryEngine.normalizeAngle(img.cgRotation)) > 0.001 { return true }
        }
        for sh in shapes where selectedShapeIds.contains(sh.id) && !sh.kind.isLineLike {
            if abs(GeometryEngine.normalizeAngle(sh.cgRotation)) > 0.001 { return true }
        }
        for lbl in textLabels where selectedTextIds.contains(lbl.id) {
            if abs(GeometryEngine.normalizeAngle(lbl.cgRotation)) > 0.001 { return true }
        }
        return false
    }

    /// Formatted integer degree readout (e.g. `"45°"`, `"-15°"`, `"0°"`) for the live rotation badge.
    var activeRotationLabel: String {
        var deg = Int((effectiveSelectionRotation * 180 / .pi).rounded())
        if deg == -180 { deg = 180 }
        if deg == 0 { deg = 0 }
        return "\(deg)°"
    }

    func rotationHandleGeometry(scale: CGFloat) -> RotationHandleGeometry? {
        guard hasSelectedItems else { return nil }
        let stemLength: CGFloat = 28 / max(scale, 0.1)

        // When live GPU transform preview is active, derive handle geometry in O(1) from cached base.
        if liveTransformActive, let base = cachedRotationHandleBase {
            let pivot = liveSelectionTransform.apply(to: base.pivot)
            let angle = GeometryEngine.normalizeAngle(base.baseAngle + liveSelectionTransform.rotationDelta)
            let up = CGPoint(x: sin(angle), y: -cos(angle))
            let stemStart = CGPoint(x: pivot.x + up.x * base.maxExtent, y: pivot.y + up.y * base.maxExtent)
            let handleCenter = CGPoint(x: pivot.x + up.x * (base.maxExtent + stemLength), y: pivot.y + up.y * (base.maxExtent + stemLength))
            return RotationHandleGeometry(pivot: pivot, stemStart: stemStart, handleCenter: handleCenter, displayAngleRadians: angle)
        }

        let cacheKey = RotationHandleCacheKey(
            committedRevision: committedRevision,
            selectedStrokeIds: selectedStrokeIds,
            selectedImageIds: selectedImageIds,
            selectedFillIds: selectedFillIds,
            selectedShapeIds: selectedShapeIds,
            selectedTextIds: selectedTextIds,
            selectionBoundaryCount: selectionBoundary.count,
            selectionBoundaryFirst: selectionBoundary.first,
            selectionRotationAngleBits: Double(selectionRotationAngle).bitPattern,
            selectionRotationPivot: selectionRotationPivot,
            isRotating: isRotating
        )

        if let cached = cachedRotationHandleBase, cached.key == cacheKey {
            let pivot = liveTransformActive ? liveSelectionTransform.apply(to: cached.pivot) : cached.pivot
            let angle = liveTransformActive
                ? GeometryEngine.normalizeAngle(cached.baseAngle + liveSelectionTransform.rotationDelta)
                : cached.baseAngle
            let up = CGPoint(x: sin(angle), y: -cos(angle))
            let stemStart = CGPoint(x: pivot.x + up.x * cached.maxExtent, y: pivot.y + up.y * cached.maxExtent)
            let handleCenter = CGPoint(x: pivot.x + up.x * (cached.maxExtent + stemLength), y: pivot.y + up.y * (cached.maxExtent + stemLength))
            return RotationHandleGeometry(pivot: pivot, stemStart: stemStart, handleCenter: handleCenter, displayAngleRadians: angle)
        }

        var computedPivot: CGPoint
        var computedExtent: CGFloat
        var computedAngle: CGFloat

        // Single PlacedImage selected: attach handle to the rotated image's top edge.
        if selectedStrokeIds.isEmpty && selectedFillIds.isEmpty && selectedShapeIds.isEmpty && selectedTextIds.isEmpty,
           selectedImageIds.count == 1,
           let imgId = selectedImageIds.first,
           let img = placedImages.first(where: { $0.id == imgId }) {
            computedPivot = img.cgCenter
            computedAngle = GeometryEngine.normalizeAngle(img.cgRotation)
            computedExtent = img.cgSize.height / 2
        } else if selectedStrokeIds.isEmpty && selectedFillIds.isEmpty && selectedImageIds.isEmpty && selectedTextIds.isEmpty,
                  selectedShapeIds.count == 1,
                  let shId = selectedShapeIds.first,
                  let sh = shapes.first(where: { $0.id == shId }),
                  !sh.kind.isLineLike {
            // Single 2D CanvasShape selected: attach handle to the rotated shape's top edge.
            computedPivot = sh.cgCenter
            computedAngle = GeometryEngine.normalizeAngle(sh.cgRotation)
            computedExtent = sh.rect.height / 2
        } else if selectedStrokeIds.isEmpty && selectedFillIds.isEmpty && selectedImageIds.isEmpty && selectedShapeIds.isEmpty,
                  selectedTextIds.count == 1,
                  let lblId = selectedTextIds.first,
                  let lbl = textLabels.first(where: { $0.id == lblId }) {
            // Single TextLabel selected: attach handle to the rotated label's top edge.
            let sz = lbl.measuredSize()
            computedPivot = CGPoint(x: lbl.cgPosition.x + sz.width / 2, y: lbl.cgPosition.y + sz.height / 2)
            computedAngle = GeometryEngine.normalizeAngle(lbl.cgRotation)
            computedExtent = sz.height / 2
        } else {
            let selStrokes = strokes.filter { selectedStrokeIds.contains($0.id) }
            let selImages = placedImages.filter { selectedImageIds.contains($0.id) }
            let selFills = fills.filter { selectedFillIds.contains($0.id) }
            let selShapes = shapes.filter { selectedShapeIds.contains($0.id) }
            let selTexts = textLabels.filter { selectedTextIds.contains($0.id) }
            guard let box = GeometryEngine.boundingBox(of: selStrokes, images: selImages, fills: selFills, shapes: selShapes, textLabels: selTexts, padding: 0) else {
                return nil
            }

            if isRotating {
                computedPivot = rotatePivot
            } else if let tracked = selectionRotationPivot {
                computedPivot = tracked
            } else {
                computedPivot = CGPoint(x: box.midX, y: box.midY)
            }

            computedAngle = GeometryEngine.normalizeAngle(selectionRotationAngle)
            let up = CGPoint(x: sin(computedAngle), y: -cos(computedAngle))

            var maxExtent: CGFloat = 0
            func consider(_ p: CGPoint) {
                let proj = (p.x - computedPivot.x) * up.x + (p.y - computedPivot.y) * up.y
                if proj > maxExtent { maxExtent = proj }
            }
            for s in selStrokes { for p in s.points { consider(p) } }
            for f in selFills { for loop in f.contours { for p in loop { consider(p) } } }
            for img in selImages { for c in img.rotatedCorners() { consider(c) } }
            for sh in selShapes { for c in sh.rotatedCorners() { consider(c) } }
            for lbl in selTexts { for c in lbl.rotatedCorners() { consider(c) } }
            for p in selectionBoundary { consider(p) }
            computedExtent = maxExtent
        }

        cachedRotationHandleBase = CachedRotationHandleBase(
            key: cacheKey,
            pivot: computedPivot,
            maxExtent: computedExtent,
            baseAngle: computedAngle
        )

        let up = CGPoint(x: sin(computedAngle), y: -cos(computedAngle))
        let stemStart = CGPoint(x: computedPivot.x + up.x * computedExtent, y: computedPivot.y + up.y * computedExtent)
        let handleCenter = CGPoint(x: computedPivot.x + up.x * (computedExtent + stemLength), y: computedPivot.y + up.y * (computedExtent + stemLength))
        return RotationHandleGeometry(
            pivot: computedPivot,
            stemStart: stemStart,
            handleCenter: handleCenter,
            displayAngleRadians: computedAngle
        )
    }

    func hitTestRotateHandle(_ point: CGPoint, scale: CGFloat = 1.0) -> Bool {
        guard let geom = rotationHandleGeometry(scale: scale) else { return false }
        let hitRadius: CGFloat = 16 / max(scale, 0.1)
        return GeometryEngine.distanceSquared(point, geom.handleCenter) <= hitRadius * hitRadius
    }

    func beginRotate(at point: CGPoint, scale: CGFloat = 1.0) {
        guard let geom = rotationHandleGeometry(scale: scale) else { return }
        isRotating = true
        isActivelyTransformingSelection = true
        isMoving = false
        isResizing = false
        rotatePivot = geom.pivot
        selectionRotationPivot = geom.pivot
        rotateStartPointerAngle = atan2(point.y - geom.pivot.y, point.x - geom.pivot.x)
        rotateInitialSelectionAngle = effectiveSelectionRotation
        rotateSnapshotTaken = false
        isRotationSnapped = false
        liveSelectionTransform = LiveSelectionTransform(translation: .zero, rotationPivot: geom.pivot, rotationDelta: 0)
        liveTransformActive = false
        cachedBoundConnectorIds.removeAll()

        if isPDFMode {
            rotateSnapshotStrokes = [:]
            for s in strokes where selectedStrokeIds.contains(s.id) {
                rotateSnapshotStrokes[s.id] = s.points
            }
            rotateSnapshotFills = [:]
            for f in fills where selectedFillIds.contains(f.id) {
                rotateSnapshotFills[f.id] = f.contours
            }
            rotateSnapshotImages = [:]
            for img in placedImages where selectedImageIds.contains(img.id) {
                rotateSnapshotImages[img.id] = (center: img.cgCenter, size: img.cgSize, rotation: img.rotation)
            }
            rotateSnapshotShapes = [:]
            for sh in shapes where selectedShapeIds.contains(sh.id) {
                rotateSnapshotShapes[sh.id] = sh
            }
            rotateSnapshotTexts = [:]
            for lbl in textLabels where selectedTextIds.contains(lbl.id) {
                rotateSnapshotTexts[lbl.id] = (center: lbl.cgCenter, size: lbl.measuredSize(), rotation: lbl.rotation)
            }
            rotateSnapshotBoundary = selectionBoundary
        }
    }

    func updateRotate(to point: CGPoint, snapTo15Degrees: Bool = false) {
        guard isRotating else { return }
        let currentPointerAngle = atan2(point.y - rotatePivot.y, point.x - rotatePivot.x)
        let rawDelta = currentPointerAngle - rotateStartPointerAngle
        let (snappedTotal, snapped) = GeometryEngine.snapRotationAngle(
            rotateInitialSelectionAngle + rawDelta,
            snapToStep: snapTo15Degrees
        )
        let appliedDelta = snappedTotal - rotateInitialSelectionAngle

        if abs(appliedDelta) > 1e-6, !rotateSnapshotTaken {
            saveState()
            rotateSnapshotTaken = true
        }

        // GPU transform fast-path on whiteboard canvases: keep arrays immutable at 120Hz and bake on commitRotate().
        if !isPDFMode {
            if abs(appliedDelta) > 1e-6 && !liveTransformActive {
                cachedBoundConnectorIds = computeBoundConnectorIdsForSelectedShapes()
                liveTransformActive = true
                committedRevision &+= 1
            }
            liveSelectionTransform = LiveSelectionTransform(
                translation: .zero,
                rotationPivot: rotatePivot,
                rotationDelta: appliedDelta
            )
            selectionRotationAngle = snappedTotal
            isRotationSnapped = snapped
            return
        }

        let pivot = rotatePivot
        let cosA = cos(appliedDelta)
        let sinA = sin(appliedDelta)
        func rotatePt(_ p: CGPoint) -> CGPoint {
            let dx = p.x - pivot.x
            let dy = p.y - pivot.y
            return CGPoint(x: pivot.x + dx * cosA - dy * sinA, y: pivot.y + dx * sinA + dy * cosA)
        }

        if !rotateSnapshotStrokes.isEmpty {
            strokes = strokes.map { s in
                guard let origPoints = rotateSnapshotStrokes[s.id] else { return s }
                return Stroke(
                    id: s.id,
                    points: origPoints.map(rotatePt),
                    codableColor: s.color,
                    lineWidth: s.lineWidth,
                    isEraser: s.isEraser,
                    presetIndex: s.presetIndex,
                    isCatmullRom: s.isCatmullRom,
                    isSharpie: s.isSharpie,
                    isHighlighter: s.isHighlighter,
                    zOrder: s.zOrder,
                    groupId: s.groupId
                )
            }
        }
        if !rotateSnapshotFills.isEmpty {
            fills = fills.map { f in
                guard let origContours = rotateSnapshotFills[f.id] else { return f }
                return FillShape(
                    id: f.id,
                    contours: origContours.map { $0.map(rotatePt) },
                    codableColor: f.color,
                    opacity: f.opacity,
                    presetIndex: f.presetIndex,
                    zOrder: f.zOrder,
                    groupId: f.groupId
                )
            }
        }
        if !rotateSnapshotImages.isEmpty {
            placedImages = placedImages.map { img in
                guard let orig = rotateSnapshotImages[img.id] else { return img }
                let newCenter = rotatePt(orig.center)
                let newOrigin = CGPoint(x: newCenter.x - orig.size.width / 2, y: newCenter.y - orig.size.height / 2)
                let newRot = Double(GeometryEngine.normalizeAngle(CGFloat(orig.rotation) + appliedDelta))
                return img.withGeometry(position: newOrigin, size: orig.size, rotation: newRot)
            }
        }
        if !rotateSnapshotShapes.isEmpty {
            shapes = shapes.map { sh in
                guard let orig = rotateSnapshotShapes[sh.id] else { return sh }
                if orig.kind.isLineLike {
                    let keepStart = orig.startBinding.flatMap { rotateSnapshotShapes[$0.shapeId] != nil ? $0 : nil }
                    let keepEnd = orig.endBinding.flatMap { rotateSnapshotShapes[$0.shapeId] != nil ? $0 : nil }
                    return CanvasShape(
                        id: sh.id,
                        kind: orig.kind,
                        start: rotatePt(orig.cgStart),
                        end: rotatePt(orig.cgEnd),
                        codableColor: orig.color,
                        presetIndex: orig.presetIndex,
                        lineWidth: orig.lineWidth,
                        isFilled: orig.isFilled,
                        rotation: 0,
                        connectorStyle: orig.connectorStyle,
                        startBinding: keepStart,
                        endBinding: keepEnd,
                        startArrowhead: orig.startArrowhead,
                        endArrowhead: orig.endArrowhead,
                        strokeDash: orig.strokeDash,
                        label: orig.label,
                        zOrder: sh.zOrder,
                        groupId: orig.groupId
                    )
                } else {
                    let origCenter = orig.cgCenter
                    let newCenter = rotatePt(origCenter)
                    let dx = newCenter.x - origCenter.x
                    let dy = newCenter.y - origCenter.y
                    let newRot = Double(GeometryEngine.normalizeAngle(orig.cgRotation + appliedDelta))
                    return CanvasShape(
                        id: sh.id,
                        kind: orig.kind,
                        start: CGPoint(x: orig.cgStart.x + dx, y: orig.cgStart.y + dy),
                        end: CGPoint(x: orig.cgEnd.x + dx, y: orig.cgEnd.y + dy),
                        codableColor: orig.color,
                        presetIndex: orig.presetIndex,
                        lineWidth: orig.lineWidth,
                        isFilled: orig.isFilled,
                        rotation: newRot,
                        startArrowhead: orig.startArrowhead,
                        endArrowhead: orig.endArrowhead,
                        strokeDash: orig.strokeDash,
                        label: orig.label,
                        zOrder: sh.zOrder,
                        groupId: orig.groupId
                    )
                }
            }
            refreshBoundConnectors()
        }
        if !rotateSnapshotTexts.isEmpty {
            textLabels = textLabels.map { lbl in
                guard let orig = rotateSnapshotTexts[lbl.id] else { return lbl }
                let newCenter = rotatePt(orig.center)
                let newOrigin = CGPoint(x: newCenter.x - orig.size.width / 2, y: newCenter.y - orig.size.height / 2)
                let newRot = Double(GeometryEngine.normalizeAngle(CGFloat(orig.rotation) + appliedDelta))
                return TextLabel(
                    id: lbl.id,
                    text: lbl.text,
                    position: newOrigin,
                    fontSize: lbl.fontSize,
                    codableColor: lbl.color,
                    presetIndex: lbl.presetIndex,
                    isBold: lbl.isBold,
                    rotation: newRot,
                    zOrder: lbl.zOrder
                )
            }
        }
        if !rotateSnapshotBoundary.isEmpty {
            selectionBoundary = rotateSnapshotBoundary.map(rotatePt)
        }

        selectionRotationAngle = snappedTotal
        isRotationSnapped = snapped
    }

    func commitRotate() {
        let didMutate = rotateSnapshotTaken
        let wasLiveTransform = liveTransformActive
        let appliedDelta = liveSelectionTransform.rotationDelta
        let pivot = rotatePivot

        isRotating = false
        isActivelyTransformingSelection = false
        isRotationSnapped = false
        liveTransformActive = false
        liveSelectionTransform = LiveSelectionTransform()
        cachedBoundConnectorIds.removeAll()
        cachedRotationHandleBase = nil
        rotateSnapshotStrokes.removeAll()
        rotateSnapshotFills.removeAll()
        rotateSnapshotImages.removeAll()
        rotateSnapshotShapes.removeAll()
        rotateSnapshotTexts.removeAll()
        rotateSnapshotBoundary.removeAll()
        rotateSnapshotTaken = false

        if wasLiveTransform && abs(appliedDelta) > 1e-9 {
            let cosA = cos(appliedDelta)
            let sinA = sin(appliedDelta)
            func rotatePt(_ p: CGPoint) -> CGPoint {
                let dx = p.x - pivot.x
                let dy = p.y - pivot.y
                return CGPoint(x: pivot.x + dx * cosA - dy * sinA, y: pivot.y + dx * sinA + dy * cosA)
            }
            if !selectedStrokeIds.isEmpty {
                strokes = strokes.map { s in
                    guard selectedStrokeIds.contains(s.id) else { return s }
                    return Stroke(
                        id: s.id,
                        points: s.points.map(rotatePt),
                        codableColor: s.color,
                        lineWidth: s.lineWidth,
                        isEraser: s.isEraser,
                        presetIndex: s.presetIndex,
                        isCatmullRom: s.isCatmullRom,
                        isSharpie: s.isSharpie,
                        isHighlighter: s.isHighlighter,
                        zOrder: s.zOrder,
                        groupId: s.groupId
                    )
                }
            }
            if !selectedFillIds.isEmpty {
                fills = fills.map { f in
                    guard selectedFillIds.contains(f.id) else { return f }
                    return FillShape(
                        id: f.id,
                        contours: f.contours.map { $0.map(rotatePt) },
                        codableColor: f.color,
                        opacity: f.opacity,
                        presetIndex: f.presetIndex,
                        zOrder: f.zOrder,
                        groupId: f.groupId
                    )
                }
            }
            if !selectedImageIds.isEmpty {
                placedImages = placedImages.map { img in
                    guard selectedImageIds.contains(img.id) else { return img }
                    let newCenter = rotatePt(img.cgCenter)
                    let sz = img.cgSize
                    let newOrigin = CGPoint(x: newCenter.x - sz.width / 2, y: newCenter.y - sz.height / 2)
                    let newRot = Double(GeometryEngine.normalizeAngle(img.cgRotation + appliedDelta))
                    return img.withGeometry(position: newOrigin, size: sz, rotation: newRot)
                }
            }
            if !selectedShapeIds.isEmpty {
                shapes = shapes.map { sh in
                    guard selectedShapeIds.contains(sh.id) else { return sh }
                    if sh.kind.isLineLike {
                        let keepStart = sh.startBinding.flatMap { selectedShapeIds.contains($0.shapeId) ? $0 : nil }
                        let keepEnd = sh.endBinding.flatMap { selectedShapeIds.contains($0.shapeId) ? $0 : nil }
                        return CanvasShape(
                            id: sh.id,
                            kind: sh.kind,
                            start: rotatePt(sh.cgStart),
                            end: rotatePt(sh.cgEnd),
                            codableColor: sh.color,
                            presetIndex: sh.presetIndex,
                            lineWidth: sh.lineWidth,
                            isFilled: sh.isFilled,
                            rotation: 0,
                            connectorStyle: sh.connectorStyle,
                            startBinding: keepStart,
                            endBinding: keepEnd,
                            startArrowhead: sh.startArrowhead,
                            endArrowhead: sh.endArrowhead,
                            strokeDash: sh.strokeDash,
                            label: sh.label,
                            zOrder: sh.zOrder,
                            groupId: sh.groupId
                        )
                    } else {
                        let origCenter = sh.cgCenter
                        let newCenter = rotatePt(origCenter)
                        let dx = newCenter.x - origCenter.x
                        let dy = newCenter.y - origCenter.y
                        let newRot = Double(GeometryEngine.normalizeAngle(sh.cgRotation + appliedDelta))
                        return CanvasShape(
                            id: sh.id,
                            kind: sh.kind,
                            start: CGPoint(x: sh.cgStart.x + dx, y: sh.cgStart.y + dy),
                            end: CGPoint(x: sh.cgEnd.x + dx, y: sh.cgEnd.y + dy),
                            codableColor: sh.color,
                            presetIndex: sh.presetIndex,
                            lineWidth: sh.lineWidth,
                            isFilled: sh.isFilled,
                            rotation: newRot,
                            startArrowhead: sh.startArrowhead,
                            endArrowhead: sh.endArrowhead,
                            strokeDash: sh.strokeDash,
                            label: sh.label,
                            zOrder: sh.zOrder,
                            groupId: sh.groupId
                        )
                    }
                }
                refreshBoundConnectors()
            }
            if !selectedTextIds.isEmpty {
                textLabels = textLabels.map { lbl in
                    guard selectedTextIds.contains(lbl.id) else { return lbl }
                    let sz = lbl.measuredSize()
                    let origCenter = CGPoint(x: lbl.cgPosition.x + sz.width / 2, y: lbl.cgPosition.y + sz.height / 2)
                    let newCenter = rotatePt(origCenter)
                    let newOrigin = CGPoint(x: newCenter.x - sz.width / 2, y: newCenter.y - sz.height / 2)
                    let newRot = Double(GeometryEngine.normalizeAngle(lbl.cgRotation + appliedDelta))
                    return TextLabel(
                        id: lbl.id,
                        text: lbl.text,
                        position: newOrigin,
                        fontSize: lbl.fontSize,
                        codableColor: lbl.color,
                        presetIndex: lbl.presetIndex,
                        isBold: lbl.isBold,
                        rotation: newRot,
                        zOrder: lbl.zOrder
                    )
                }
            }
            if !selectionBoundary.isEmpty {
                selectionBoundary = selectionBoundary.map(rotatePt)
            }
        } else if wasLiveTransform {
            committedRevision &+= 1
        }

        if didMutate {
            if !selectedStrokeIds.isEmpty {
                spatialGrid.rebuild(with: strokes)
            }
            updateUndoRedo()
            scheduleAutoSave()
        }
    }

    /// Resets the rotation of the active selection back to 0° in a single undoable step.
    func resetSelectionRotation() {
        guard canResetSelectionRotation else { return }
        saveState()

        let hasLineShapes = shapes.contains { selectedShapeIds.contains($0.id) && $0.kind.isLineLike }
        if selectedStrokeIds.isEmpty && selectedFillIds.isEmpty && !hasLineShapes {
            if !selectedImageIds.isEmpty {
                placedImages = placedImages.map { img in
                    guard selectedImageIds.contains(img.id) else { return img }
                    return img.withGeometry(rotation: 0)
                }
            }
            if !selectedShapeIds.isEmpty {
                shapes = shapes.map { sh in
                    guard selectedShapeIds.contains(sh.id) else { return sh }
                    var copy = sh
                    copy.rotation = 0
                    return copy
                }
            }
            if !selectedTextIds.isEmpty {
                textLabels = textLabels.map { lbl in
                    guard selectedTextIds.contains(lbl.id) else { return lbl }
                    return TextLabel(id: lbl.id, text: lbl.text, position: lbl.cgPosition, fontSize: lbl.fontSize, codableColor: lbl.color, presetIndex: lbl.presetIndex, isBold: lbl.isBold, rotation: 0)
                }
            }
            resetSelectionRotationTracking()
            updateUndoRedo()
            scheduleAutoSave()
            return
        }

        let sessionAngle = GeometryEngine.normalizeAngle(selectionRotationAngle)
        if abs(sessionAngle) > 0.001 {
            let delta = -sessionAngle
            let selStrokes = strokes.filter { selectedStrokeIds.contains($0.id) }
            let selImages = placedImages.filter { selectedImageIds.contains($0.id) }
            let selFills = fills.filter { selectedFillIds.contains($0.id) }
            let selShapes = shapes.filter { selectedShapeIds.contains($0.id) }
            let selTexts = textLabels.filter { selectedTextIds.contains($0.id) }
            let fallbackCenter: CGPoint = {
                if let box = GeometryEngine.boundingBox(of: selStrokes, images: selImages, fills: selFills, shapes: selShapes, textLabels: selTexts, padding: 0) {
                    return CGPoint(x: box.midX, y: box.midY)
                }
                return .zero
            }()
            let pivot = selectionRotationPivot ?? fallbackCenter
            let cosA = cos(delta)
            let sinA = sin(delta)
            func rotatePt(_ p: CGPoint) -> CGPoint {
                let dx = p.x - pivot.x
                let dy = p.y - pivot.y
                return CGPoint(x: pivot.x + dx * cosA - dy * sinA, y: pivot.y + dx * sinA + dy * cosA)
            }

            if !selectedStrokeIds.isEmpty {
                strokes = strokes.map { s in
                    guard selectedStrokeIds.contains(s.id) else { return s }
                    return Stroke(
                        id: s.id,
                        points: s.points.map(rotatePt),
                        codableColor: s.color,
                        lineWidth: s.lineWidth,
                        isEraser: s.isEraser,
                        presetIndex: s.presetIndex,
                        isCatmullRom: s.isCatmullRom,
                        isSharpie: s.isSharpie,
                        isHighlighter: s.isHighlighter,
                        zOrder: s.zOrder,
                        groupId: s.groupId
                    )
                }
            }
            if !selectedFillIds.isEmpty {
                fills = fills.map { f in
                    guard selectedFillIds.contains(f.id) else { return f }
                    return FillShape(
                        id: f.id,
                        contours: f.contours.map { $0.map(rotatePt) },
                        codableColor: f.color,
                        opacity: f.opacity,
                        presetIndex: f.presetIndex,
                        zOrder: f.zOrder,
                        groupId: f.groupId
                    )
                }
            }
            if !selectedImageIds.isEmpty {
                placedImages = placedImages.map { img in
                    guard selectedImageIds.contains(img.id) else { return img }
                    let newCenter = rotatePt(img.cgCenter)
                    let newOrigin = CGPoint(x: newCenter.x - img.cgSize.width / 2, y: newCenter.y - img.cgSize.height / 2)
                    let newRot = Double(GeometryEngine.normalizeAngle(img.cgRotation + delta))
                    return img.withGeometry(position: newOrigin, rotation: newRot)
                }
            }
            if !selectedShapeIds.isEmpty {
                shapes = shapes.map { sh in
                    guard selectedShapeIds.contains(sh.id) else { return sh }
                    if sh.kind.isLineLike {
                        let keepStart = sh.startBinding.flatMap { selectedShapeIds.contains($0.shapeId) ? $0 : nil }
                        let keepEnd = sh.endBinding.flatMap { selectedShapeIds.contains($0.shapeId) ? $0 : nil }
                        return CanvasShape(
                            id: sh.id,
                            kind: sh.kind,
                            start: rotatePt(sh.cgStart),
                            end: rotatePt(sh.cgEnd),
                            codableColor: sh.color,
                            presetIndex: sh.presetIndex,
                            lineWidth: sh.lineWidth,
                            isFilled: sh.isFilled,
                            rotation: 0,
                            connectorStyle: sh.connectorStyle,
                            startBinding: keepStart,
                            endBinding: keepEnd,
                            startArrowhead: sh.startArrowhead,
                            endArrowhead: sh.endArrowhead,
                            strokeDash: sh.strokeDash,
                            label: sh.label,
                            zOrder: sh.zOrder
                        )
                    } else {
                        let c = sh.cgCenter
                        let nc = rotatePt(c)
                        let dx = nc.x - c.x, dy = nc.y - c.y
                        let newRot = Double(GeometryEngine.normalizeAngle(sh.cgRotation + delta))
                        return CanvasShape(
                            id: sh.id,
                            kind: sh.kind,
                            start: CGPoint(x: sh.cgStart.x + dx, y: sh.cgStart.y + dy),
                            end: CGPoint(x: sh.cgEnd.x + dx, y: sh.cgEnd.y + dy),
                            codableColor: sh.color,
                            presetIndex: sh.presetIndex,
                            lineWidth: sh.lineWidth,
                            isFilled: sh.isFilled,
                            rotation: newRot,
                            startArrowhead: sh.startArrowhead,
                            endArrowhead: sh.endArrowhead,
                            strokeDash: sh.strokeDash,
                            label: sh.label,
                            zOrder: sh.zOrder,
                            groupId: sh.groupId
                        )
                    }
                }
                refreshBoundConnectors()
            }
            if !selectedTextIds.isEmpty {
                textLabels = textLabels.map { lbl in
                    guard selectedTextIds.contains(lbl.id) else { return lbl }
                    let s = lbl.measuredSize()
                    let nc = rotatePt(lbl.cgCenter)
                    let newOrigin = CGPoint(x: nc.x - s.width / 2, y: nc.y - s.height / 2)
                    let newRot = Double(GeometryEngine.normalizeAngle(lbl.cgRotation + delta))
                    return TextLabel(id: lbl.id, text: lbl.text, position: newOrigin, fontSize: lbl.fontSize, codableColor: lbl.color, presetIndex: lbl.presetIndex, isBold: lbl.isBold, rotation: newRot, zOrder: lbl.zOrder)
                }
            }
            if !selectionBoundary.isEmpty {
                selectionBoundary = selectionBoundary.map(rotatePt)
            }
        } else {
            if !selectedImageIds.isEmpty {
                placedImages = placedImages.map { img in
                    guard selectedImageIds.contains(img.id) else { return img }
                    return img.withGeometry(rotation: 0)
                }
            }
            if !selectedShapeIds.isEmpty {
                shapes = shapes.map { sh in
                    guard selectedShapeIds.contains(sh.id), !sh.kind.isLineLike else { return sh }
                    var copy = sh
                    copy.rotation = 0
                    return copy
                }
                refreshBoundConnectors()
            }
            if !selectedTextIds.isEmpty {
                textLabels = textLabels.map { lbl in
                    guard selectedTextIds.contains(lbl.id) else { return lbl }
                    return TextLabel(id: lbl.id, text: lbl.text, position: lbl.cgPosition, fontSize: lbl.fontSize, codableColor: lbl.color, presetIndex: lbl.presetIndex, isBold: lbl.isBold, rotation: 0, zOrder: lbl.zOrder)
                }
            }
        }

        resetSelectionRotationTracking()
        spatialGrid.rebuild(with: strokes)
        updateUndoRedo()
        scheduleAutoSave()
    }

    func isPointOnSelectedItem(_ point: CGPoint) -> Bool {
        let thresholdSq: CGFloat = 15 * 15
        for s in strokes where selectedStrokeIds.contains(s.id) {
            guard !s.points.isEmpty else { continue }
            if s.points.count == 1 {
                if GeometryEngine.distanceSquared(point, s.points[0]) < thresholdSq {
                    return true
                }
                continue
            }
            guard GeometryEngine.strokeBounds(s).insetBy(dx: -15, dy: -15).contains(point) else { continue }
            for i in 0..<(s.points.count - 1) {
                if GeometryEngine.pointSegmentDistanceSquared(point, s.points[i], s.points[i + 1]) < thresholdSq {
                    return true
                }
            }
        }
        for img in placedImages where selectedImageIds.contains(img.id) {
            if img.containsPoint(point) { return true }
        }
        for sh in shapes where selectedShapeIds.contains(sh.id) {
            if sh.containsPoint(point, tolerance: 14) { return true }
            // Also allow dragging from inside a selected 2D shape's rotated rect so moving unfilled shapes is effortless!
            if !sh.kind.isLineLike {
                let local = sh.rotation != 0 ? GeometryEngine.rotatePoint(point, around: sh.cgCenter, by: -sh.cgRotation) : point
                if sh.rect.contains(local) { return true }
            }
        }
        for lbl in textLabels where selectedTextIds.contains(lbl.id) {
            if lbl.containsPoint(point, padding: 8) { return true }
        }
        for fill in fills where selectedFillIds.contains(fill.id) {
            let box = fill.boundingBox()
            if !box.isNull && box.contains(point) && fill.makeCGPath().contains(point, using: .evenOdd) {
                return true
            }
        }
        return false
    }

    func hitTestImage(_ point: CGPoint) -> UUID? {
        for img in placedImages.reversed() {
            if img.containsPoint(point) {
                return img.id
            }
        }
        return nil
    }

    func isPointInSelectionBoundary(_ point: CGPoint) -> Bool {
        GeometryEngine.pointInPolygon(point, selectionBoundary)
    }

    func hitTestResizeHandle(_ point: CGPoint, scale: CGFloat = 1.0) -> (imgId: UUID, corner: Int)? {
        let hitRadius = max(10, 12 / max(scale, 0.1))
        let hitRadiusSq = hitRadius * hitRadius
        for img in placedImages where selectedImageIds.contains(img.id) {
            let corners = img.rotatedCorners()
            for (corner, pos) in corners.enumerated() {
                if GeometryEngine.distanceSquared(point, pos) <= hitRadiusSq {
                    return (img.id, corner)
                }
            }
        }
        return nil
    }

    func hitTestShapeHandle(_ point: CGPoint, scale: CGFloat = 1.0) -> (shapeId: UUID, handleIndex: Int)? {
        let hitRadius = max(10, 12 / max(scale, 0.1))
        let hitRadiusSq = hitRadius * hitRadius
        for sh in shapes where selectedShapeIds.contains(sh.id) {
            let handles = sh.rotatedCorners()
            for (idx, pos) in handles.enumerated() {
                if GeometryEngine.distanceSquared(point, pos) <= hitRadiusSq {
                    return (sh.id, idx)
                }
            }
        }
        return nil
    }

    func beginMove(at point: CGPoint, scale: CGFloat = 1.0) {
        if let qh = hitTestQuickConnectHandle(point, scale: scale) {
            beginQuickConnect(from: qh, at: point, scale: scale)
            return
        }
        if let hit = hitTestResizeHandle(point, scale: scale) {
            isResizing = true
            isActivelyTransformingSelection = true
            resizeCorner = hit.corner
            resizeImageId = hit.imgId
            resizeShapeId = nil
            lastMovePoint = point
            moveSnapshotTaken = false
            if let img = placedImages.first(where: { $0.id == hit.imgId }) {
                resizeStartRect = CGRect(origin: img.cgPosition, size: img.cgSize)
            }
            return
        }
        if let hit = hitTestShapeHandle(point, scale: scale) {
            isResizing = true
            isActivelyTransformingSelection = true
            resizeCorner = hit.handleIndex
            resizeShapeId = hit.shapeId
            resizeImageId = nil
            lastMovePoint = point
            moveSnapshotTaken = false
            if let sh = shapes.first(where: { $0.id == hit.shapeId }) {
                resizeStartRect = sh.rect
            }
            return
        }
        if !selectionBoundary.isEmpty && GeometryEngine.pointInPolygon(point, selectionBoundary) {
            isMoving = true
            isActivelyTransformingSelection = true
            lastMovePoint = point
            moveSnapshotTaken = false
            liveSelectionTransform = LiveSelectionTransform()
            liveTransformActive = false
            cachedBoundConnectorIds.removeAll()
            return
        }
        guard isPointOnSelectedItem(point) else {
            clearSelection()
            beginLasso(at: point)
            return
        }
        isMoving = true
        isActivelyTransformingSelection = true
        lastMovePoint = point
        moveSnapshotTaken = false
        liveSelectionTransform = LiveSelectionTransform()
        liveTransformActive = false
        cachedBoundConnectorIds.removeAll()
    }

    func commitMove() {
        if isQuickConnecting {
            endShape()
            return
        }
        activeSnapTarget = nil
        let didMutate = moveSnapshotTaken
        let wasLiveTransform = liveTransformActive
        let totalOffset = liveSelectionTransform.translation
        isResizing = false
        isMoving = false
        isActivelyTransformingSelection = false
        resizeImageId = nil
        resizeShapeId = nil
        moveSnapshotTaken = false
        liveTransformActive = false
        liveSelectionTransform = LiveSelectionTransform()
        cachedBoundConnectorIds.removeAll()
        cachedRotationHandleBase = nil

        if wasLiveTransform && totalOffset != .zero {
            applyTranslationToSelection(totalOffset)
        } else if wasLiveTransform {
            committedRevision &+= 1
        }
        if didMutate {
            if !selectedStrokeIds.isEmpty {
                spatialGrid.rebuild(with: strokes)
            }
            updateUndoRedo()
            scheduleAutoSave()
        }
    }

    private func applyTranslationToSelection(_ offset: CGSize) {
        if !selectedStrokeIds.isEmpty {
            strokes = strokes.map { s in
                guard selectedStrokeIds.contains(s.id) else { return s }
                return Stroke(
                    id: s.id,
                    points: s.points.map { CGPoint(x: $0.x + offset.width, y: $0.y + offset.height) },
                    codableColor: s.color,
                    lineWidth: s.lineWidth,
                    isEraser: s.isEraser,
                    presetIndex: s.presetIndex,
                    isCatmullRom: s.isCatmullRom,
                    isSharpie: s.isSharpie,
                    isHighlighter: s.isHighlighter,
                    zOrder: s.zOrder,
                    groupId: s.groupId
                )
            }
        }
        if !selectedImageIds.isEmpty {
            placedImages = placedImages.map { img in
                guard selectedImageIds.contains(img.id) else { return img }
                return img.withGeometry(position: CGPoint(x: img.cgPosition.x + offset.width, y: img.cgPosition.y + offset.height))
            }
        }
        if !selectedFillIds.isEmpty {
            fills = fills.map { fill in
                guard selectedFillIds.contains(fill.id) else { return fill }
                let shifted = fill.contours.map { loop in
                    loop.map { CGPoint(x: $0.x + offset.width, y: $0.y + offset.height) }
                }
                return FillShape(id: fill.id, contours: shifted, codableColor: fill.color, opacity: fill.opacity, presetIndex: fill.presetIndex, zOrder: fill.zOrder, groupId: fill.groupId)
            }
        }
        if !selectedShapeIds.isEmpty {
            shapes = shapes.map { sh in
                guard selectedShapeIds.contains(sh.id) else { return sh }
                let keepStart = sh.startBinding.flatMap { selectedShapeIds.contains($0.shapeId) ? $0 : nil }
                let keepEnd = sh.endBinding.flatMap { selectedShapeIds.contains($0.shapeId) ? $0 : nil }
                return CanvasShape(
                    id: sh.id,
                    kind: sh.kind,
                    start: CGPoint(x: sh.cgStart.x + offset.width, y: sh.cgStart.y + offset.height),
                    end: CGPoint(x: sh.cgEnd.x + offset.width, y: sh.cgEnd.y + offset.height),
                    codableColor: sh.color,
                    presetIndex: sh.presetIndex,
                    lineWidth: sh.lineWidth,
                    isFilled: sh.isFilled,
                    rotation: sh.rotation,
                    connectorStyle: sh.connectorStyle,
                    startBinding: keepStart,
                    endBinding: keepEnd,
                    startArrowhead: sh.startArrowhead,
                    endArrowhead: sh.endArrowhead,
                    strokeDash: sh.strokeDash,
                    label: sh.label,
                    zOrder: sh.zOrder,
                    groupId: sh.groupId
                )
            }
            refreshBoundConnectors()
        }
        if !selectedTextIds.isEmpty {
            textLabels = textLabels.map { lbl in
                guard selectedTextIds.contains(lbl.id) else { return lbl }
                return TextLabel(
                    id: lbl.id,
                    text: lbl.text,
                    position: CGPoint(x: lbl.cgPosition.x + offset.width, y: lbl.cgPosition.y + offset.height),
                    fontSize: lbl.fontSize,
                    codableColor: lbl.color,
                    presetIndex: lbl.presetIndex,
                    isBold: lbl.isBold,
                    rotation: lbl.rotation,
                    zOrder: lbl.zOrder
                )
            }
        }
        if !selectionBoundary.isEmpty {
            selectionBoundary = selectionBoundary.map { CGPoint(x: $0.x + offset.width, y: $0.y + offset.height) }
        }
        if let pivot = selectionRotationPivot {
            selectionRotationPivot = CGPoint(x: pivot.x + offset.width, y: pivot.y + offset.height)
        }
    }

    func moveSelected(by offset: CGSize, lockAspect: Bool = false, scale: CGFloat = 1.0) {
        guard offset != .zero else { return }

        if isResizing {
            if let shapeId = resizeShapeId,
               let existing = shapes.first(where: { $0.id == shapeId }) {
                if existing.kind.isLineLike {
                    var newStart = existing.cgStart
                    var newEnd = existing.cgEnd
                    var newStartBinding = existing.startBinding
                    var newEndBinding = existing.endBinding
                    if resizeCorner == 0 {
                        let raw = CGPoint(x: newStart.x + offset.width, y: newStart.y + offset.height)
                        let snap = findConnectorSnapTarget(
                            near: raw,
                            scale: scale,
                            excludingShapeId: existing.endBinding?.shapeId,
                            otherEndpoint: newEnd
                        )
                        activeSnapTarget = snap
                        if let snap {
                            newStart = snap.point
                            newStartBinding = ConnectorBinding(shapeId: snap.shapeId, anchor: snap.anchor)
                        } else {
                            newStart = lockAspect ? GeometryEngine.constrainShapeEnd(start: newEnd, end: raw, kind: existing.kind) : raw
                            newStartBinding = nil
                        }
                    } else {
                        let raw = CGPoint(x: newEnd.x + offset.width, y: newEnd.y + offset.height)
                        let snap = findConnectorSnapTarget(
                            near: raw,
                            scale: scale,
                            excludingShapeId: existing.startBinding?.shapeId,
                            otherEndpoint: newStart
                        )
                        activeSnapTarget = snap
                        if let snap {
                            newEnd = snap.point
                            newEndBinding = ConnectorBinding(shapeId: snap.shapeId, anchor: snap.anchor)
                        } else {
                            newEnd = lockAspect ? GeometryEngine.constrainShapeEnd(start: newStart, end: raw, kind: existing.kind) : raw
                            newEndBinding = nil
                        }
                    }
                    if !moveSnapshotTaken {
                        saveState()
                        moveSnapshotTaken = true
                    }
                    shapes = shapes.map { sh in
                        guard sh.id == shapeId else { return sh }
                        return CanvasShape(
                            id: sh.id,
                            kind: sh.kind,
                            start: newStart,
                            end: newEnd,
                            codableColor: sh.color,
                            presetIndex: sh.presetIndex,
                            lineWidth: sh.lineWidth,
                            isFilled: sh.isFilled,
                            rotation: 0,
                            connectorStyle: sh.connectorStyle,
                            startBinding: newStartBinding,
                            endBinding: newEndBinding,
                            startArrowhead: sh.startArrowhead,
                            endArrowhead: sh.endArrowhead,
                            strokeDash: sh.strokeDash,
                            label: sh.label,
                            zOrder: sh.zOrder
                        )
                    }
                    return
                }

                let rot = existing.cgRotation
                let localOffset: CGSize
                if rot != 0 {
                    let cosA = cos(-rot)
                    let sinA = sin(-rot)
                    localOffset = CGSize(
                        width: offset.width * cosA - offset.height * sinA,
                        height: offset.width * sinA + offset.height * cosA
                    )
                } else {
                    localOffset = offset
                }
                guard let newLocalRect = GeometryEngine.resizedFreeRect(start: resizeStartRect, corner: resizeCorner, offset: localOffset, minSize: 12, lockAspect: lockAspect) else {
                    return
                }
                let finalRect: CGRect
                if rot != 0 {
                    let localCenterDx = newLocalRect.midX - resizeStartRect.midX
                    let localCenterDy = newLocalRect.midY - resizeStartRect.midY
                    let cosA = cos(rot)
                    let sinA = sin(rot)
                    let worldCenterDx = localCenterDx * cosA - localCenterDy * sinA
                    let worldCenterDy = localCenterDx * sinA + localCenterDy * cosA
                    let newCenter = CGPoint(x: resizeStartRect.midX + worldCenterDx, y: resizeStartRect.midY + worldCenterDy)
                    finalRect = CGRect(
                        x: newCenter.x - newLocalRect.width / 2,
                        y: newCenter.y - newLocalRect.height / 2,
                        width: newLocalRect.width,
                        height: newLocalRect.height
                    )
                } else {
                    finalRect = newLocalRect
                }
                if !moveSnapshotTaken {
                    saveState()
                    moveSnapshotTaken = true
                }
                shapes = shapes.map { sh in
                    guard sh.id == shapeId else { return sh }
                    return CanvasShape(
                        id: sh.id,
                        kind: sh.kind,
                        start: CGPoint(x: finalRect.minX, y: finalRect.minY),
                        end: CGPoint(x: finalRect.maxX, y: finalRect.maxY),
                        codableColor: sh.color,
                        presetIndex: sh.presetIndex,
                        lineWidth: sh.lineWidth,
                        isFilled: sh.isFilled,
                        rotation: sh.rotation,
                        startArrowhead: sh.startArrowhead,
                        endArrowhead: sh.endArrowhead,
                        strokeDash: sh.strokeDash,
                        label: sh.label,
                        zOrder: sh.zOrder,
                        groupId: sh.groupId
                    )
                }
                // Scale grouped fills in lockstep with the resized 2D shape in its unrotated local frame.
                let oldW = resizeStartRect.width
                let oldH = resizeStartRect.height
                if oldW > 0.5 && oldH > 0.5 {
                    let sx = finalRect.width / oldW
                    let sy = finalRect.height / oldH
                    let oldCenter = CGPoint(x: resizeStartRect.midX, y: resizeStartRect.midY)
                    let newCenter = CGPoint(x: finalRect.midX, y: finalRect.midY)
                    let cosNeg = cos(-rot), sinNeg = sin(-rot)
                    let cosPos = cos(rot), sinPos = sin(rot)
                    let targetGroup = existing.groupId
                    let hasGroupedFill = fills.contains { f in
                        selectedFillIds.contains(f.id) || (targetGroup != nil && f.groupId == targetGroup)
                    }
                    if hasGroupedFill {
                        fills = fills.map { f in
                            guard selectedFillIds.contains(f.id) || (targetGroup != nil && f.groupId == targetGroup) else {
                                return f
                            }
                            let mapped = f.contours.map { loop in
                                loop.map { pt -> CGPoint in
                                    let lx: CGFloat
                                    let ly: CGFloat
                                    if rot != 0 {
                                        let dx = pt.x - oldCenter.x
                                        let dy = pt.y - oldCenter.y
                                        lx = oldCenter.x + dx * cosNeg - dy * sinNeg
                                        ly = oldCenter.y + dx * sinNeg + dy * cosNeg
                                    } else {
                                        lx = pt.x
                                        ly = pt.y
                                    }
                                    let nx = finalRect.minX + (lx - resizeStartRect.minX) * sx
                                    let ny = finalRect.minY + (ly - resizeStartRect.minY) * sy
                                    if rot != 0 {
                                        let dx = nx - newCenter.x
                                        let dy = ny - newCenter.y
                                        return CGPoint(
                                            x: newCenter.x + dx * cosPos - dy * sinPos,
                                            y: newCenter.y + dx * sinPos + dy * cosPos
                                        )
                                    }
                                    return CGPoint(x: nx, y: ny)
                                }
                            }
                            return FillShape(
                                id: f.id,
                                contours: mapped,
                                codableColor: f.color,
                                opacity: f.opacity,
                                presetIndex: f.presetIndex,
                                zOrder: f.zOrder,
                                groupId: f.groupId
                            )
                        }
                    }
                }
                resizeStartRect = finalRect
                refreshBoundConnectors()
                return
            }

            guard let imgId = resizeImageId,
                  let existing = placedImages.first(where: { $0.id == imgId }) else {
                return
            }
            let rot = existing.cgRotation
            let localOffset: CGSize
            if rot != 0 {
                let cosA = cos(-rot)
                let sinA = sin(-rot)
                localOffset = CGSize(
                    width: offset.width * cosA - offset.height * sinA,
                    height: offset.width * sinA + offset.height * cosA
                )
            } else {
                localOffset = offset
            }
            guard let newLocalRect = GeometryEngine.resizedRect(start: resizeStartRect, corner: resizeCorner, offset: localOffset) else {
                return
            }
            let finalRect: CGRect
            if rot != 0 {
                let localCenterDx = newLocalRect.midX - resizeStartRect.midX
                let localCenterDy = newLocalRect.midY - resizeStartRect.midY
                let cosA = cos(rot)
                let sinA = sin(rot)
                let worldCenterDx = localCenterDx * cosA - localCenterDy * sinA
                let worldCenterDy = localCenterDx * sinA + localCenterDy * cosA
                let newCenter = CGPoint(x: resizeStartRect.midX + worldCenterDx, y: resizeStartRect.midY + worldCenterDy)
                finalRect = CGRect(
                    x: newCenter.x - newLocalRect.width / 2,
                    y: newCenter.y - newLocalRect.height / 2,
                    width: newLocalRect.width,
                    height: newLocalRect.height
                )
            } else {
                finalRect = newLocalRect
            }
            if !moveSnapshotTaken {
                saveState()
                moveSnapshotTaken = true
            }
            placedImages = placedImages.map { img in
                guard img.id == imgId else { return img }
                return img.withGeometry(position: finalRect.origin, size: finalRect.size)
            }
            resizeStartRect = finalRect
            return
        }

        guard isMoving else { return }
        if !moveSnapshotTaken {
            saveState()
            moveSnapshotTaken = true
        }
        // GPU transform fast-path on whiteboard canvases: keep arrays immutable at 120Hz and bake on commitMove().
        if !isPDFMode {
            if !liveTransformActive {
                // Prime rotation handle base cache before activating live transform preview
                _ = rotationHandleGeometry(scale: scale)
                cachedBoundConnectorIds = computeBoundConnectorIdsForSelectedShapes()
                liveTransformActive = true
                committedRevision &+= 1
            }
            liveSelectionTransform.translation.width += offset.width
            liveSelectionTransform.translation.height += offset.height
            return
        }
        applyTranslationToSelection(offset)
    }

    func smoothCatmullRom(_ points: [CGPoint]) -> [CGPoint] {
        GeometryEngine.smoothCatmullRom(points)
    }

    func deleteSelected() {
        guard hasSelectedItems || !selectionBoundary.isEmpty else { return }
        saveState()
        if let redId = selectedPDFRedactionId, var pdf = pdfDocument {
            pdf.redactions.removeAll { $0.id == redId }
            pdfDocument = pdf
            selectedPDFRedactionId = nil
        }
        if let loupeId = selectedPDFLoupeId, var pdf = pdfDocument {
            pdf.loupes.removeAll { $0.id == loupeId }
            pdfDocument = pdf
            selectedPDFLoupeId = nil
        }
        if hasSelectedItems {
            strokes = strokes.filter { !selectedStrokeIds.contains($0.id) }
            for id in selectedImageIds { imageCache.removeValue(forKey: id) }
            placedImages = placedImages.filter { !selectedImageIds.contains($0.id) }
            fills = fills.filter { !selectedFillIds.contains($0.id) }
            shapes = shapes.filter { !selectedShapeIds.contains($0.id) }
            refreshBoundConnectors()
            textLabels = textLabels.filter { !selectedTextIds.contains($0.id) }
            selectedStrokeIds.removeAll()
            selectedImageIds.removeAll()
            selectedFillIds.removeAll()
            selectedShapeIds.removeAll()
            selectedTextIds.removeAll()
        }
        selectionBoundary.removeAll()
        resetSelectionRotationTracking()
        spatialGrid.rebuild(with: strokes)
        updateUndoRedo()
        scheduleAutoSave()
    }

    // MARK: - Unified Z-Order Layer Management

    /// Deterministic sort key matching legacy type buckets when `zOrder` is nil:
    /// images (0) < fills (1) < shapes (2) < strokes (3) < text labels (4).
    func effectiveZOrderRank(explicit: Int?, legacyBucket: Int, arrayIndex: Int) -> (Int, Int, Int) {
        if let z = explicit {
            return (1, z, arrayIndex)
        }
        return (0, legacyBucket, arrayIndex)
    }

    /// Returns the next Z-Order value above all currently placed elements.
    func nextZOrder() -> Int {
        var maxZ = -1
        for s in strokes { if let z = s.zOrder, z > maxZ { maxZ = z } }
        for img in placedImages { if let z = img.zOrder, z > maxZ { maxZ = z } }
        for f in fills { if let z = f.zOrder, z > maxZ { maxZ = z } }
        for sh in shapes { if let z = sh.zOrder, z > maxZ { maxZ = z } }
        for lbl in textLabels { if let z = lbl.zOrder, z > maxZ { maxZ = z } }
        let total = strokes.count + placedImages.count + fills.count + shapes.count + textLabels.count
        return max(maxZ + 1, total)
    }

    private enum ZOrderElementRef {
        case image(Int)
        case fill(Int)
        case shape(Int)
        case stroke(Int)
        case text(Int)
    }

    private func sortedElementRefsByZOrder() -> [(ref: ZOrderElementRef, isSelected: Bool, rank: (Int, Int, Int))] {
        var entries: [(ref: ZOrderElementRef, isSelected: Bool, rank: (Int, Int, Int))] = []
        entries.reserveCapacity(placedImages.count + fills.count + shapes.count + strokes.count + textLabels.count)
        for (i, img) in placedImages.enumerated() {
            entries.append((.image(i), selectedImageIds.contains(img.id), effectiveZOrderRank(explicit: img.zOrder, legacyBucket: 0, arrayIndex: i)))
        }
        for (i, f) in fills.enumerated() {
            entries.append((.fill(i), selectedFillIds.contains(f.id), effectiveZOrderRank(explicit: f.zOrder, legacyBucket: 1, arrayIndex: i)))
        }
        for (i, sh) in shapes.enumerated() {
            entries.append((.shape(i), selectedShapeIds.contains(sh.id), effectiveZOrderRank(explicit: sh.zOrder, legacyBucket: 2, arrayIndex: i)))
        }
        for (i, s) in strokes.enumerated() where !s.isEraser {
            entries.append((.stroke(i), selectedStrokeIds.contains(s.id), effectiveZOrderRank(explicit: s.zOrder, legacyBucket: 3, arrayIndex: i)))
        }
        for (i, lbl) in textLabels.enumerated() {
            entries.append((.text(i), selectedTextIds.contains(lbl.id), effectiveZOrderRank(explicit: lbl.zOrder, legacyBucket: 4, arrayIndex: i)))
        }
        entries.sort { $0.rank < $1.rank }
        return entries
    }

    private func applyCompactZOrders(_ orderedRefs: [ZOrderElementRef]) {
        var nextImages = placedImages
        var nextFills = fills
        var nextShapes = shapes
        var nextStrokes = strokes
        var nextTexts = textLabels
        for (z, ref) in orderedRefs.enumerated() {
            switch ref {
            case .image(let i): nextImages[i].zOrder = z
            case .fill(let i): nextFills[i].zOrder = z
            case .shape(let i): nextShapes[i].zOrder = z
            case .stroke(let i): nextStrokes[i].zOrder = z
            case .text(let i): nextTexts[i].zOrder = z
            }
        }
        placedImages = nextImages
        fills = nextFills
        shapes = nextShapes
        strokes = nextStrokes
        textLabels = nextTexts
    }

    /// Moves all currently selected items to the very top of the unified Z-Order stack (`⌘]`).
    func bringSelectedToFront() {
        guard hasSelectedItems else { return }
        let entries = sortedElementRefsByZOrder()
        let unselected = entries.filter { !$0.isSelected }.map(\.ref)
        let selected = entries.filter { $0.isSelected }.map(\.ref)
        guard !selected.isEmpty, !unselected.isEmpty else { return }
        let newOrder = unselected + selected
        saveState()
        applyCompactZOrders(newOrder)
        updateUndoRedo()
        scheduleAutoSave()
    }

    /// Moves all currently selected items to the very bottom of the unified Z-Order stack (`⌘[`).
    func sendSelectedToBack() {
        guard hasSelectedItems else { return }
        let entries = sortedElementRefsByZOrder()
        let unselected = entries.filter { !$0.isSelected }.map(\.ref)
        let selected = entries.filter { $0.isSelected }.map(\.ref)
        guard !selected.isEmpty, !unselected.isEmpty else { return }
        let newOrder = selected + unselected
        saveState()
        applyCompactZOrders(newOrder)
        updateUndoRedo()
        scheduleAutoSave()
    }

    /// Moves selected items one step forward in the unified Z-Order stack (`⌥⌘]`).
    func bringSelectedForward() {
        guard hasSelectedItems else { return }
        var entries = sortedElementRefsByZOrder()
        var moved = false
        if entries.count >= 2 {
            for i in stride(from: entries.count - 2, through: 0, by: -1) {
                if entries[i].isSelected && !entries[i + 1].isSelected {
                    entries.swapAt(i, i + 1)
                    moved = true
                }
            }
        }
        guard moved else { return }
        saveState()
        applyCompactZOrders(entries.map(\.ref))
        updateUndoRedo()
        scheduleAutoSave()
    }

    /// Moves selected items one step backward in the unified Z-Order stack (`⌥⌘[`).
    func sendSelectedBackward() {
        guard hasSelectedItems else { return }
        var entries = sortedElementRefsByZOrder()
        var moved = false
        if entries.count >= 2 {
            for i in 1..<entries.count {
                if entries[i].isSelected && !entries[i - 1].isSelected {
                    entries.swapAt(i, i - 1)
                    moved = true
                }
            }
        }
        guard moved else { return }
        saveState()
        applyCompactZOrders(entries.map(\.ref))
        updateUndoRedo()
        scheduleAutoSave()
    }

    /// Copies the current selection to the clipboard and deletes it in a single undoable step (`⌘X`).
    func cutSelected() {
        guard hasSelectedItems else { return }
        copySelected()
        deleteSelected()
    }

    // MARK: - Copy / Paste / Duplicate / Recolor / Transform

    /// Duplicates the current lasso selection in-place with a (+24, +24) offset without touching the system clipboard.
    func duplicateSelected() {
        guard hasSelectedItems else { return }
        saveState()
        let dx: CGFloat = 24, dy: CGFloat = 24
        var newStrokeIds = Set<UUID>()
        var newImageIds = Set<UUID>()
        var newFillIds = Set<UUID>()
        var newShapeIds = Set<UUID>()
        var newTextIds = Set<UUID>()
        var nextZ = nextZOrder()
        let prevStrokeCount = strokes.count
        var dupGroupMap: [UUID: UUID] = [:]
        func remapDupGroup(_ g: UUID?) -> UUID? {
            guard let g else { return nil }
            if let existing = dupGroupMap[g] { return existing }
            let fresh = UUID()
            dupGroupMap[g] = fresh
            return fresh
        }

        for s in strokes where selectedStrokeIds.contains(s.id) {
            let copy = Stroke(
                points: s.points.map { CGPoint(x: $0.x + dx, y: $0.y + dy) },
                codableColor: s.color,
                lineWidth: s.lineWidth,
                isEraser: false,
                presetIndex: s.presetIndex,
                isCatmullRom: s.isCatmullRom,
                isSharpie: s.isSharpie,
                isHighlighter: s.isHighlighter,
                zOrder: nextZ,
                groupId: remapDupGroup(s.groupId)
            )
            nextZ += 1
            newStrokeIds.insert(copy.id)
            strokes.append(copy)
        }
        for img in placedImages where selectedImageIds.contains(img.id) {
            let copy = img.withGeometry(id: UUID(), position: CGPoint(x: img.cgPosition.x + dx, y: img.cgPosition.y + dy), zOrder: nextZ)
            nextZ += 1
            newImageIds.insert(copy.id)
            placedImages.append(copy)
        }
        for fill in fills where selectedFillIds.contains(fill.id) {
            let shifted = fill.contours.map { loop in loop.map { CGPoint(x: $0.x + dx, y: $0.y + dy) } }
            let copy = FillShape(contours: shifted, codableColor: fill.color, opacity: fill.opacity, presetIndex: fill.presetIndex, zOrder: nextZ, groupId: remapDupGroup(fill.groupId))
            nextZ += 1
            newFillIds.insert(copy.id)
            fills.append(copy)
        }
        let selectedShapes = shapes.filter { selectedShapeIds.contains($0.id) }
        var shapeIdMap: [UUID: UUID] = [:]
        for sh in selectedShapes {
            shapeIdMap[sh.id] = UUID()
        }
        for sh in selectedShapes {
            let newId = shapeIdMap[sh.id] ?? UUID()
            let remappedStart = sh.startBinding.flatMap { b in
                shapeIdMap[b.shapeId].map { ConnectorBinding(shapeId: $0, anchor: b.anchor) }
            }
            let remappedEnd = sh.endBinding.flatMap { b in
                shapeIdMap[b.shapeId].map { ConnectorBinding(shapeId: $0, anchor: b.anchor) }
            }
            let copy = CanvasShape(
                id: newId,
                kind: sh.kind,
                start: CGPoint(x: sh.cgStart.x + dx, y: sh.cgStart.y + dy),
                end: CGPoint(x: sh.cgEnd.x + dx, y: sh.cgEnd.y + dy),
                codableColor: sh.color,
                presetIndex: sh.presetIndex,
                lineWidth: sh.lineWidth,
                isFilled: sh.isFilled,
                rotation: sh.rotation,
                connectorStyle: sh.connectorStyle,
                startBinding: remappedStart,
                endBinding: remappedEnd,
                startArrowhead: sh.startArrowhead,
                endArrowhead: sh.endArrowhead,
                strokeDash: sh.strokeDash,
                label: sh.label,
                zOrder: nextZ,
                groupId: remapDupGroup(sh.groupId)
            )
            nextZ += 1
            newShapeIds.insert(copy.id)
            shapes.append(copy)
        }
        for lbl in textLabels where selectedTextIds.contains(lbl.id) {
            let copy = TextLabel(
                text: lbl.text,
                position: CGPoint(x: lbl.cgPosition.x + dx, y: lbl.cgPosition.y + dy),
                fontSize: lbl.fontSize,
                codableColor: lbl.color,
                presetIndex: lbl.presetIndex,
                isBold: lbl.isBold,
                rotation: lbl.rotation,
                zOrder: nextZ
            )
            nextZ += 1
            newTextIds.insert(copy.id)
            textLabels.append(copy)
        }

        selectedStrokeIds = newStrokeIds
        selectedImageIds = newImageIds
        selectedFillIds = newFillIds
        selectedShapeIds = newShapeIds
        selectedTextIds = newTextIds
        if !selectionBoundary.isEmpty {
            selectionBoundary = selectionBoundary.map { CGPoint(x: $0.x + dx, y: $0.y + dy) }
        }
        if let pivot = selectionRotationPivot {
            selectionRotationPivot = CGPoint(x: pivot.x + dx, y: pivot.y + dy)
        }
        spatialGrid.appendRange(of: strokes, from: prevStrokeCount)
        updateUndoRedo()
        scheduleAutoSave()
    }

    private func colorsApproximatelyEqual(_ a: CodableColor, _ b: CodableColor) -> Bool {
        abs(a.r - b.r) < 0.015 && abs(a.g - b.g) < 0.015 && abs(a.b - b.b) < 0.015
    }

    private func resolvedPresetIndex(for targetColor: CodableColor, candidateIndex: Int, in palette: [Color]) -> Int {
        guard candidateIndex >= 0, palette.indices.contains(candidateIndex) else { return -1 }
        return colorsApproximatelyEqual(targetColor, CodableColor(palette[candidateIndex])) ? candidateIndex : -1
    }

    /// Recolors all currently selected strokes, fills, shapes, and text labels in one undoable step.
    /// Automatically keeps `presetIndex` only when the target color actually matches that element's palette
    /// at `presetIndex`; otherwise stores `-1` so custom / eyedropper / cross-palette colors always render accurately.
    func recolorSelected(to color: Color, presetIndex: Int = -1) {
        guard !selectedStrokeIds.isEmpty || !selectedFillIds.isEmpty || !selectedShapeIds.isEmpty || !selectedTextIds.isEmpty else { return }
        let targetRGB = CodableColor(color)
        saveState()
        if !selectedStrokeIds.isEmpty {
            strokes = strokes.map { s in
                guard selectedStrokeIds.contains(s.id) else { return s }
                let palette = s.isHighlighter ? highlighterPresets : (s.isSharpie ? sharpiePresets : penPresets)
                let pIdx = resolvedPresetIndex(for: targetRGB, candidateIndex: presetIndex, in: palette)
                let finalColor: CodableColor = s.isHighlighter
                    ? CodableColor(r: targetRGB.r, g: targetRGB.g, b: targetRGB.b, a: s.highlighterOpacity)
                    : targetRGB
                return Stroke(
                    id: s.id,
                    points: s.points,
                    codableColor: finalColor,
                    lineWidth: s.lineWidth,
                    isEraser: s.isEraser,
                    presetIndex: pIdx,
                    isCatmullRom: s.isCatmullRom,
                    isSharpie: s.isSharpie,
                    isHighlighter: s.isHighlighter,
                    zOrder: s.zOrder,
                    groupId: s.groupId
                )
            }
        }
        if !selectedFillIds.isEmpty {
            let pIdx = resolvedPresetIndex(for: targetRGB, candidateIndex: presetIndex, in: fillPresets)
            fills = fills.map { f in
                guard selectedFillIds.contains(f.id) else { return f }
                return FillShape(id: f.id, contours: f.contours, codableColor: targetRGB, opacity: f.opacity, presetIndex: pIdx, zOrder: f.zOrder, groupId: f.groupId)
            }
        }
        if !selectedShapeIds.isEmpty {
            let pIdx = resolvedPresetIndex(for: targetRGB, candidateIndex: presetIndex, in: shapePresets)
            shapes = shapes.map { sh in
                guard selectedShapeIds.contains(sh.id) else { return sh }
                return CanvasShape(
                    id: sh.id,
                    kind: sh.kind,
                    start: sh.cgStart,
                    end: sh.cgEnd,
                    codableColor: targetRGB,
                    presetIndex: pIdx,
                    lineWidth: sh.lineWidth,
                    isFilled: sh.isFilled,
                    rotation: sh.rotation,
                    connectorStyle: sh.connectorStyle,
                    startBinding: sh.startBinding,
                    endBinding: sh.endBinding,
                    startArrowhead: sh.startArrowhead,
                    endArrowhead: sh.endArrowhead,
                    strokeDash: sh.strokeDash,
                    label: sh.label,
                    zOrder: sh.zOrder,
                    groupId: sh.groupId
                )
            }
        }
        if !selectedTextIds.isEmpty {
            let pIdx = resolvedPresetIndex(for: targetRGB, candidateIndex: presetIndex, in: textPresets)
            textLabels = textLabels.map { lbl in
                guard selectedTextIds.contains(lbl.id) else { return lbl }
                return TextLabel(
                    id: lbl.id,
                    text: lbl.text,
                    position: lbl.cgPosition,
                    fontSize: lbl.fontSize,
                    codableColor: targetRGB,
                    presetIndex: pIdx,
                    isBold: lbl.isBold,
                    rotation: lbl.rotation,
                    zOrder: lbl.zOrder
                )
            }
        }
        updateUndoRedo()
        scheduleAutoSave()
    }

    /// Scales and/or rotates all selected strokes, fills, shapes, text labels, and images around their shared centroid.
    func transformSelected(scale: CGFloat = 1.0, rotation: CGFloat = 0.0) {
        guard hasSelectedItems else { return }
        let selStrokes = strokes.filter { selectedStrokeIds.contains($0.id) }
        let selImages = placedImages.filter { selectedImageIds.contains($0.id) }
        let selFills = fills.filter { selectedFillIds.contains($0.id) }
        let selShapes = shapes.filter { selectedShapeIds.contains($0.id) }
        let selTexts = textLabels.filter { selectedTextIds.contains($0.id) }
        guard let box = GeometryEngine.boundingBox(of: selStrokes, images: selImages, fills: selFills, shapes: selShapes, textLabels: selTexts, padding: 0) else { return }
        let cx = box.midX
        let cy = box.midY
        let cosA = cos(rotation)
        let sinA = sin(rotation)

        func xform(_ p: CGPoint) -> CGPoint {
            let dx = (p.x - cx) * scale
            let dy = (p.y - cy) * scale
            return CGPoint(x: cx + dx * cosA - dy * sinA, y: cy + dx * sinA + dy * cosA)
        }

        saveState()
        if !selectedStrokeIds.isEmpty {
            strokes = strokes.map { s in
                guard selectedStrokeIds.contains(s.id) else { return s }
                return Stroke(
                    id: s.id,
                    points: s.points.map(xform),
                    codableColor: s.color,
                    lineWidth: max(0.5, s.lineWidth * scale),
                    isEraser: s.isEraser,
                    presetIndex: s.presetIndex,
                    isCatmullRom: s.isCatmullRom,
                    isSharpie: s.isSharpie,
                    isHighlighter: s.isHighlighter,
                    zOrder: s.zOrder,
                    groupId: s.groupId
                )
            }
        }
        if !selectedFillIds.isEmpty {
            fills = fills.map { f in
                guard selectedFillIds.contains(f.id) else { return f }
                return FillShape(
                    id: f.id,
                    contours: f.contours.map { $0.map(xform) },
                    codableColor: f.color,
                    opacity: f.opacity,
                    presetIndex: f.presetIndex,
                    zOrder: f.zOrder,
                    groupId: f.groupId
                )
            }
        }
        if !selectedImageIds.isEmpty && (scale != 1.0 || rotation != 0.0) {
            placedImages = placedImages.map { img in
                guard selectedImageIds.contains(img.id) else { return img }
                let newCenter = xform(img.cgCenter)
                let newW = max(10, img.cgSize.width * scale)
                let newH = max(10, img.cgSize.height * scale)
                let newRot = Double(GeometryEngine.normalizeAngle(img.cgRotation + rotation))
                return img.withGeometry(
                    position: CGPoint(x: newCenter.x - newW / 2, y: newCenter.y - newH / 2),
                    size: CGSize(width: newW, height: newH),
                    rotation: newRot
                )
            }
        }
        if !selectedShapeIds.isEmpty && (scale != 1.0 || rotation != 0.0) {
            shapes = shapes.map { sh in
                guard selectedShapeIds.contains(sh.id) else { return sh }
                let newLW = max(0.5, sh.lineWidth * scale)
                if sh.kind.isLineLike {
                    let keepStart = sh.startBinding.flatMap { selectedShapeIds.contains($0.shapeId) ? $0 : nil }
                    let keepEnd = sh.endBinding.flatMap { selectedShapeIds.contains($0.shapeId) ? $0 : nil }
                    return CanvasShape(
                        id: sh.id,
                        kind: sh.kind,
                        start: xform(sh.cgStart),
                        end: xform(sh.cgEnd),
                        codableColor: sh.color,
                        presetIndex: sh.presetIndex,
                        lineWidth: newLW,
                        isFilled: sh.isFilled,
                        rotation: 0,
                        connectorStyle: sh.connectorStyle,
                        startBinding: keepStart,
                        endBinding: keepEnd,
                        startArrowhead: sh.startArrowhead,
                        endArrowhead: sh.endArrowhead,
                        strokeDash: sh.strokeDash,
                        label: sh.label,
                        zOrder: sh.zOrder,
                        groupId: sh.groupId
                    )
                } else {
                    let newCenter = xform(sh.cgCenter)
                    let newW = max(12, sh.rect.width * scale)
                    let newH = max(12, sh.rect.height * scale)
                    let newRot = Double(GeometryEngine.normalizeAngle(sh.cgRotation + rotation))
                    return CanvasShape(
                        id: sh.id,
                        kind: sh.kind,
                        start: CGPoint(x: newCenter.x - newW / 2, y: newCenter.y - newH / 2),
                        end: CGPoint(x: newCenter.x + newW / 2, y: newCenter.y + newH / 2),
                        codableColor: sh.color,
                        presetIndex: sh.presetIndex,
                        lineWidth: newLW,
                        isFilled: sh.isFilled,
                        rotation: newRot,
                        startArrowhead: sh.startArrowhead,
                        endArrowhead: sh.endArrowhead,
                        strokeDash: sh.strokeDash,
                        label: sh.label,
                        zOrder: sh.zOrder,
                        groupId: sh.groupId
                    )
                }
            }
            refreshBoundConnectors()
        }
        if !selectedTextIds.isEmpty && (scale != 1.0 || rotation != 0.0) {
            textLabels = textLabels.map { lbl in
                guard selectedTextIds.contains(lbl.id) else { return lbl }
                let newCenter = xform(lbl.cgCenter)
                let newFontSize = min(max(lbl.fontSize * scale, 10), 160)
                let newRot = Double(GeometryEngine.normalizeAngle(lbl.cgRotation + rotation))
                let probe = TextLabel(id: lbl.id, text: lbl.text, position: .zero, fontSize: newFontSize, codableColor: lbl.color, presetIndex: lbl.presetIndex, isBold: lbl.isBold, rotation: newRot)
                let newSize = probe.measuredSize()
                return TextLabel(
                    id: lbl.id,
                    text: lbl.text,
                    position: CGPoint(x: newCenter.x - newSize.width / 2, y: newCenter.y - newSize.height / 2),
                    fontSize: newFontSize,
                    codableColor: lbl.color,
                    presetIndex: lbl.presetIndex,
                    isBold: lbl.isBold,
                    rotation: newRot,
                    zOrder: lbl.zOrder
                )
            }
        }
        if !selectionBoundary.isEmpty {
            selectionBoundary = selectionBoundary.map(xform)
        }
        if rotation != 0 {
            selectionRotationAngle = GeometryEngine.normalizeAngle(selectionRotationAngle + rotation)
            if selectionRotationPivot == nil {
                selectionRotationPivot = CGPoint(x: cx, y: cy)
            }
        }
        spatialGrid.rebuild(with: strokes)
        updateUndoRedo()
        scheduleAutoSave()
    }

    private func currentPasteboardChangeCount() -> Int {
        #if os(iOS)
        return UIPasteboard.general.changeCount
        #else
        return NSPasteboard.general.changeCount
        #endif
    }

    private func isPointWithinCurrentSelection(_ point: CGPoint) -> Bool {
        guard hasSelectedItems || !selectionBoundary.isEmpty else { return false }
        if selectionBoundary.count >= 3 && GeometryEngine.pointInPolygon(point, selectionBoundary) {
            return true
        }
        if isPointOnSelectedItem(point) {
            return true
        }
        if let box = selectionBoundsRect(
            strokeIds: selectedStrokeIds,
            fillIds: selectedFillIds,
            imageIds: selectedImageIds,
            shapeIds: selectedShapeIds,
            textIds: selectedTextIds,
            padding: 8
        ), box.contains(point) {
            return true
        }
        return false
    }

    private static func decodeClipboardJSONDictionary(from rawString: String) -> (
        strokes: [Stroke],
        images: [PlacedImage],
        fills: [FillShape],
        shapes: [CanvasShape],
        texts: [TextLabel],
        boundary: [CGPoint]
    )? {
        let jsonBody = rawString.hasPrefix(clipboardPayloadPrefix)
            ? String(rawString.dropFirst(clipboardPayloadPrefix.count))
            : rawString
        guard let jsonData = jsonBody.data(using: .utf8),
              let item = try? JSONSerialization.jsonObject(with: jsonData) as? [String: String] else {
            return nil
        }
        let strokesData = Data(base64Encoded: item["strokes"] ?? "") ?? Data()
        let imagesData = Data(base64Encoded: item["images"] ?? "") ?? Data()
        let fillsData = Data(base64Encoded: item["fills"] ?? "") ?? Data()
        let shapesData = Data(base64Encoded: item["shapes"] ?? "") ?? Data()
        let textsData = Data(base64Encoded: item["texts"] ?? "") ?? Data()
        let boundaryData = Data(base64Encoded: item["boundary"] ?? "") ?? Data()

        let decodedStrokes = (try? JSONDecoder().decode([Stroke].self, from: strokesData)) ?? []
        let decodedImages = (try? JSONDecoder().decode([PlacedImage].self, from: imagesData)) ?? []
        let decodedFills = (try? JSONDecoder().decode([FillShape].self, from: fillsData)) ?? []
        let decodedShapes = (try? JSONDecoder().decode([CanvasShape].self, from: shapesData)) ?? []
        let decodedTexts = (try? JSONDecoder().decode([TextLabel].self, from: textsData)) ?? []
        let decodedBoundary = (try? JSONDecoder().decode([CGPoint].self, from: boundaryData)) ?? []
        guard !decodedStrokes.isEmpty || !decodedImages.isEmpty || !decodedFills.isEmpty || !decodedShapes.isEmpty || !decodedTexts.isEmpty else {
            return nil
        }
        return (decodedStrokes, decodedImages, decodedFills, decodedShapes, decodedTexts, decodedBoundary)
    }

    func copySelected() {
        guard hasSelectedItems else { return }
        let selStrokes = strokes.filter { selectedStrokeIds.contains($0.id) }
        let selImages = placedImages.filter { selectedImageIds.contains($0.id) }
        let selFills = fills.filter { selectedFillIds.contains($0.id) }
        let selShapes = shapes.filter { selectedShapeIds.contains($0.id) }
        let selTexts = textLabels.filter { selectedTextIds.contains($0.id) }
        guard !selStrokes.isEmpty || !selImages.isEmpty || !selFills.isEmpty || !selShapes.isEmpty || !selTexts.isEmpty else {
            return
        }
        let selBoundary = selectionBoundary

        let copiedStrokes = try? JSONEncoder().encode(selStrokes)
        let copiedImages = try? JSONEncoder().encode(selImages)
        let copiedFills = try? JSONEncoder().encode(selFills)
        let copiedShapes = try? JSONEncoder().encode(selShapes)
        let copiedTexts = try? JSONEncoder().encode(selTexts)
        let copiedBoundary = try? JSONEncoder().encode(selBoundary)

        let stringData: [String: String] = [
            "strokes": (copiedStrokes ?? Data()).base64EncodedString(),
            "images": (copiedImages ?? Data()).base64EncodedString(),
            "fills": (copiedFills ?? Data()).base64EncodedString(),
            "shapes": (copiedShapes ?? Data()).base64EncodedString(),
            "texts": (copiedTexts ?? Data()).base64EncodedString(),
            "boundary": (copiedBoundary ?? Data()).base64EncodedString(),
        ]
        let serializedString: String? = {
            guard let json = try? JSONSerialization.data(withJSONObject: stringData, options: .fragmentsAllowed),
                  let str = String(data: json, encoding: .utf8) else {
                return nil
            }
            return Self.clipboardPayloadPrefix + str
        }()

        #if os(iOS)
        if let serializedString {
            UIPasteboard.general.string = serializedString
        }
        #else
        let pb = NSPasteboard.general
        pb.clearContents()
        if let serializedString {
            pb.setString(serializedString, forType: .string)
        }
        #endif

        internalClipboard = InternalClipboardPayload(
            strokes: selStrokes,
            images: selImages,
            fills: selFills,
            shapes: selShapes,
            texts: selTexts,
            boundary: selBoundary,
            pasteboardChangeCount: currentPasteboardChangeCount()
        )
        hasClipboardContent = true
    }

    func paste() {
        let changeCount = currentPasteboardChangeCount()
        let decodedStrokes: [Stroke]
        let decodedImages: [PlacedImage]
        let decodedFills: [FillShape]
        let decodedShapes: [CanvasShape]
        let decodedTexts: [TextLabel]
        let decodedBoundary: [CGPoint]

        if let clip = internalClipboard, !clip.isEmpty, clip.pasteboardChangeCount == changeCount {
            decodedStrokes = clip.strokes
            decodedImages = clip.images
            decodedFills = clip.fills
            decodedShapes = clip.shapes
            decodedTexts = clip.texts
            decodedBoundary = clip.boundary
        } else {
            var parsed: (
                strokes: [Stroke],
                images: [PlacedImage],
                fills: [FillShape],
                shapes: [CanvasShape],
                texts: [TextLabel],
                boundary: [CGPoint]
            )? = nil

            #if os(iOS)
            if let str = UIPasteboard.general.string {
                parsed = Self.decodeClipboardJSONDictionary(from: str)
            }
            if parsed == nil, let item = UIPasteboard.general.items.first {
                let s = (try? JSONDecoder().decode([Stroke].self, from: item["strokes"] as? Data ?? Data())) ?? []
                let im = (try? JSONDecoder().decode([PlacedImage].self, from: item["images"] as? Data ?? Data())) ?? []
                let f = (try? JSONDecoder().decode([FillShape].self, from: item["fills"] as? Data ?? Data())) ?? []
                let sh = (try? JSONDecoder().decode([CanvasShape].self, from: item["shapes"] as? Data ?? Data())) ?? []
                let t = (try? JSONDecoder().decode([TextLabel].self, from: item["texts"] as? Data ?? Data())) ?? []
                let b = (try? JSONDecoder().decode([CGPoint].self, from: item["boundary"] as? Data ?? Data())) ?? []
                if !s.isEmpty || !im.isEmpty || !f.isEmpty || !sh.isEmpty || !t.isEmpty {
                    parsed = (s, im, f, sh, t, b)
                }
            }
            #else
            let rawString: String? = NSPasteboard.general.string(forType: .string)
                ?? NSPasteboard.general.data(forType: .string).flatMap { String(data: $0, encoding: .utf8) }
            if let rawString {
                parsed = Self.decodeClipboardJSONDictionary(from: rawString)
            }
            #endif

            guard let resolved = parsed else {
                // Fall back to pasting a standard system clipboard image (screenshots, Safari, Photos, Preview)
                pasteSystemClipboardImage()
                return
            }
            decodedStrokes = resolved.strokes
            decodedImages = resolved.images
            decodedFills = resolved.fills
            decodedShapes = resolved.shapes
            decodedTexts = resolved.texts
            decodedBoundary = resolved.boundary
            internalClipboard = InternalClipboardPayload(
                strokes: decodedStrokes,
                images: decodedImages,
                fills: decodedFills,
                shapes: decodedShapes,
                texts: decodedTexts,
                boundary: decodedBoundary,
                pasteboardChangeCount: changeCount
            )
            hasClipboardContent = true
        }

        saveState()

        var minX = CGFloat.infinity, minY = CGFloat.infinity
        for s in decodedStrokes {
            for p in s.points {
                minX = min(minX, p.x)
                minY = min(minY, p.y)
            }
        }
        for img in decodedImages {
            minX = min(minX, img.cgPosition.x)
            minY = min(minY, img.cgPosition.y)
        }
        for fill in decodedFills {
            let box = fill.boundingBox()
            if !box.isNull {
                minX = min(minX, box.minX)
                minY = min(minY, box.minY)
            }
        }
        for sh in decodedShapes {
            let box = sh.rotatedBoundingBox()
            minX = min(minX, box.minX)
            minY = min(minY, box.minY)
        }
        for lbl in decodedTexts {
            let box = lbl.rotatedBoundingBox()
            minX = min(minX, box.minX)
            minY = min(minY, box.minY)
        }

        // If the user hasn't tapped/right-clicked elsewhere since copying, offset slightly (+24, +24)
        // so the pasted copy is clearly separated from the original selection.
        // In PDF mode, ensure the paste lands inside a visible page rather than dead desk/gutter space.
        var dx: CGFloat
        var dy: CGFloat
        if lastCanvasTapLocation == .zero || isPointWithinCurrentSelection(lastCanvasTapLocation) {
            dx = 24
            dy = 24
        } else {
            dx = minX.isFinite ? lastCanvasTapLocation.x - minX : 0
            dy = minY.isFinite ? lastCanvasTapLocation.y - minY : 0
        }
        if let pdf = pdfDocument, pdf.pageCount > 0, minX.isFinite, minY.isFinite {
            let targetOrigin = CGPoint(x: minX + dx, y: minY + dy)
            if pdf.pageIndex(at: targetOrigin, activeSinglePage: currentPDFPageIndex) == nil {
                let pr = pdf.pageRect(at: pdf.clampedPageIndex(currentPDFPageIndex))
                dx = pr.minX + min(40, pr.width * 0.15) - minX
                dy = pr.minY + min(40, pr.height * 0.15) - minY
            }
        }

        var pastedStrokeIds = Set<UUID>()
        var pastedImageIds = Set<UUID>()
        var pastedFillIds = Set<UUID>()
        var pastedShapeIds = Set<UUID>()
        var pastedTextIds = Set<UUID>()
        var nextZ = nextZOrder()
        let prevStrokeCount = strokes.count
        var pasteGroupMap: [UUID: UUID] = [:]
        func remapPasteGroup(_ g: UUID?) -> UUID? {
            guard let g else { return nil }
            if let existing = pasteGroupMap[g] { return existing }
            let fresh = UUID()
            pasteGroupMap[g] = fresh
            return fresh
        }

        for s in decodedStrokes {
            let newPoints = s.points.map { CGPoint(x: $0.x + dx, y: $0.y + dy) }
            let newStroke = Stroke(
                points: newPoints,
                codableColor: s.color,
                lineWidth: s.lineWidth,
                isEraser: false,
                presetIndex: s.presetIndex,
                isCatmullRom: s.isCatmullRom,
                isSharpie: s.isSharpie,
                isHighlighter: s.isHighlighter,
                zOrder: nextZ,
                groupId: remapPasteGroup(s.groupId)
            )
            nextZ += 1
            pastedStrokeIds.insert(newStroke.id)
            strokes.append(newStroke)
        }
        for img in decodedImages {
            let newPos = CGPoint(x: img.cgPosition.x + dx, y: img.cgPosition.y + dy)
            let newImg = img.withGeometry(id: UUID(), position: newPos, zOrder: nextZ)
            nextZ += 1
            pastedImageIds.insert(newImg.id)
            placedImages.append(newImg)
        }
        for fill in decodedFills {
            let shiftedContours = fill.contours.map { loop in
                loop.map { CGPoint(x: $0.x + dx, y: $0.y + dy) }
            }
            let newFill = FillShape(
                contours: shiftedContours,
                codableColor: fill.color,
                opacity: fill.opacity,
                presetIndex: fill.presetIndex,
                zOrder: nextZ,
                groupId: remapPasteGroup(fill.groupId)
            )
            nextZ += 1
            pastedFillIds.insert(newFill.id)
            fills.append(newFill)
        }
        var pasteShapeIdMap: [UUID: UUID] = [:]
        for sh in decodedShapes {
            pasteShapeIdMap[sh.id] = UUID()
        }
        for sh in decodedShapes {
            let newId = pasteShapeIdMap[sh.id] ?? UUID()
            let remappedStart = sh.startBinding.flatMap { b in
                pasteShapeIdMap[b.shapeId].map { ConnectorBinding(shapeId: $0, anchor: b.anchor) }
            }
            let remappedEnd = sh.endBinding.flatMap { b in
                pasteShapeIdMap[b.shapeId].map { ConnectorBinding(shapeId: $0, anchor: b.anchor) }
            }
            let newShape = CanvasShape(
                id: newId,
                kind: sh.kind,
                start: CGPoint(x: sh.cgStart.x + dx, y: sh.cgStart.y + dy),
                end: CGPoint(x: sh.cgEnd.x + dx, y: sh.cgEnd.y + dy),
                codableColor: sh.color,
                presetIndex: sh.presetIndex,
                lineWidth: sh.lineWidth,
                isFilled: sh.isFilled,
                rotation: sh.rotation,
                connectorStyle: sh.connectorStyle,
                startBinding: remappedStart,
                endBinding: remappedEnd,
                startArrowhead: sh.startArrowhead,
                endArrowhead: sh.endArrowhead,
                strokeDash: sh.strokeDash,
                label: sh.label,
                zOrder: nextZ,
                groupId: remapPasteGroup(sh.groupId)
            )
            nextZ += 1
            pastedShapeIds.insert(newShape.id)
            shapes.append(newShape)
        }
        for lbl in decodedTexts {
            let newLbl = TextLabel(
                text: lbl.text,
                position: CGPoint(x: lbl.cgPosition.x + dx, y: lbl.cgPosition.y + dy),
                fontSize: lbl.fontSize,
                codableColor: lbl.color,
                presetIndex: lbl.presetIndex,
                isBold: lbl.isBold,
                rotation: lbl.rotation,
                zOrder: nextZ
            )
            nextZ += 1
            pastedTextIds.insert(newLbl.id)
            textLabels.append(newLbl)
        }

        // Replace selection exclusively with the newly pasted items so dragging moves ONLY the paste.
        selectedStrokeIds = pastedStrokeIds
        selectedImageIds = pastedImageIds
        selectedFillIds = pastedFillIds
        selectedShapeIds = pastedShapeIds
        selectedTextIds = pastedTextIds
        if !decodedBoundary.isEmpty {
            selectionBoundary = decodedBoundary.map { CGPoint(x: $0.x + dx, y: $0.y + dy) }
        } else {
            selectionBoundary.removeAll()
        }
        selectionLasso.removeAll()
        selectionMarqueeRect = nil
        showDeleteMenu = false
        resetSelectionRotationTracking()
        if !currentTool.isSelectionTool {
            currentTool = .select
        }
        spatialGrid.appendRange(of: strokes, from: prevStrokeCount)
        updateUndoRedo()
        scheduleAutoSave()
    }

    // MARK: - Images

    @discardableResult
    private func pasteSystemClipboardImage() -> Bool {
        #if os(iOS)
        if let img = UIPasteboard.general.image,
           let data = img.pngData() ?? img.jpegData(compressionQuality: 0.85) {
            return addImage(data: data)
        }
        return false
        #else
        let pb = NSPasteboard.general
        if let pngData = pb.data(forType: .png) {
            return addImage(data: pngData)
        }
        if let tiffData = pb.data(forType: .tiff) {
            return addImage(data: tiffData)
        }
        if let nsImg = NSImage(pasteboard: pb), let tiff = nsImg.tiffRepresentation {
            return addImage(data: tiff)
        }
        return false
        #endif
    }

    @discardableResult
    func addImage(url: URL, at centerPoint: CGPoint? = nil, staggerIndex: Int = 0) -> Bool {
        guard let data = try? Data(contentsOf: url, options: .mappedIfSafe) else {
            reportError("Could not read image file \(url.lastPathComponent).")
            return false
        }
        return addImage(data: data, at: centerPoint, staggerIndex: staggerIndex)
    }

    /// Imports an image from raw `Data` (PNG, JPEG, HEIC, WebP, TIFF, GIF, BMP, etc.),
    /// preserving Retina sharpness (up to 1200 px long edge), using JPEG for opaque photos
    /// and PNG for transparent images, and centering it in the current viewport.
    @discardableResult
    func addImage(data: Data, at centerPoint: CGPoint? = nil, staggerIndex: Int = 0) -> Bool {
        let maxVisualDimension: CGFloat = 400
        let maxPixelDimension: CGFloat = 1200

        #if os(iOS)
        guard let uiImg = UIImage(data: data), uiImg.size.width > 0, uiImg.size.height > 0 else {
            reportError("Unsupported or empty image file.")
            return false
        }
        let rawPixelW = uiImg.size.width * uiImg.scale
        let rawPixelH = uiImg.size.height * uiImg.scale
        let visualScale = min(1.0, maxVisualDimension / max(uiImg.size.width, uiImg.size.height))
        let finalSize = CGSize(
            width: max(1, (uiImg.size.width * visualScale).rounded()),
            height: max(1, (uiImg.size.height * visualScale).rounded())
        )
        let pixelScale = min(1.0, maxPixelDimension / max(rawPixelW, rawPixelH))
        let pixelSize = CGSize(
            width: max(1, (rawPixelW * pixelScale).rounded()),
            height: max(1, (rawPixelH * pixelScale).rounded())
        )
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1.0
        let hasAlpha: Bool = {
            guard let info = uiImg.cgImage?.alphaInfo else { return true }
            return info == .first || info == .last || info == .premultipliedFirst || info == .premultipliedLast
        }()
        format.opaque = !hasAlpha
        let renderer = UIGraphicsImageRenderer(size: pixelSize, format: format)
        let normalized = renderer.image { _ in
            uiImg.draw(in: CGRect(origin: .zero, size: pixelSize))
        }
        let encodedData: Data = hasAlpha
            ? (normalized.pngData() ?? data)
            : (normalized.jpegData(compressionQuality: 0.85) ?? normalized.pngData() ?? data)
        #else
        guard let nsImg = NSImage(data: data) else {
            reportError("Unsupported or empty image file.")
            return false
        }
        var proposed = NSRect(origin: .zero, size: nsImg.size)
        guard let cgImg = nsImg.cgImage(forProposedRect: &proposed, context: nil, hints: nil),
              cgImg.width > 0, cgImg.height > 0 else {
            reportError("Unsupported or empty image file.")
            return false
        }
        let rawPixelW = CGFloat(cgImg.width)
        let rawPixelH = CGFloat(cgImg.height)
        let visualScale = min(1.0, maxVisualDimension / max(rawPixelW, rawPixelH))
        let finalSize = CGSize(
            width: max(1, (rawPixelW * visualScale).rounded()),
            height: max(1, (rawPixelH * visualScale).rounded())
        )
        let pixelScale = min(1.0, maxPixelDimension / max(rawPixelW, rawPixelH))
        let pxW = max(1, Int((rawPixelW * pixelScale).rounded()))
        let pxH = max(1, Int((rawPixelH * pixelScale).rounded()))
        let alphaInfo = cgImg.alphaInfo
        let hasAlpha = alphaInfo == .first || alphaInfo == .last || alphaInfo == .premultipliedFirst || alphaInfo == .premultipliedLast

        let encodedData: Data = {
            guard let rep = NSBitmapImageRep(
                bitmapDataPlanes: nil,
                pixelsWide: pxW,
                pixelsHigh: pxH,
                bitsPerSample: 8,
                samplesPerPixel: 4,
                hasAlpha: true,
                isPlanar: false,
                colorSpaceName: .deviceRGB,
                bytesPerRow: 0,
                bitsPerPixel: 0
            ) else { return data }
            NSGraphicsContext.saveGraphicsState()
            if let ctx = NSGraphicsContext(bitmapImageRep: rep) {
                NSGraphicsContext.current = ctx
                ctx.imageInterpolation = .high
                nsImg.draw(
                    in: NSRect(x: 0, y: 0, width: CGFloat(pxW), height: CGFloat(pxH)),
                    from: NSRect(origin: .zero, size: nsImg.size),
                    operation: .copy,
                    fraction: 1
                )
            }
            NSGraphicsContext.restoreGraphicsState()
            if hasAlpha {
                return rep.representation(using: .png, properties: [:]) ?? data
            }
            return rep.representation(using: .jpeg, properties: [.compressionFactor: 0.85])
                ?? rep.representation(using: .png, properties: [:])
                ?? data
        }()
        #endif

        let stagger = CGFloat(staggerIndex) * 24
        var anchor = centerPoint ?? currentViewportCenter
        var targetPageRect: CGRect? = nil
        if let pdf = pdfDocument, pdf.pageCount > 0 {
            if let hitIdx = pdf.pageIndex(at: anchor, activeSinglePage: currentPDFPageIndex) {
                targetPageRect = pdf.pageRect(at: hitIdx)
            } else {
                let pr = pdf.pageRect(at: pdf.clampedPageIndex(currentPDFPageIndex))
                anchor = CGPoint(x: pr.midX, y: pr.midY)
                targetPageRect = pr
            }
        }
        var pos = CGPoint(
            x: anchor.x - finalSize.width / 2 + stagger,
            y: anchor.y - finalSize.height / 2 + stagger
        )
        if let pr = targetPageRect {
            let maxX = max(pr.minX, pr.maxX - finalSize.width)
            let maxY = max(pr.minY, pr.maxY - finalSize.height)
            pos.x = min(max(pos.x, pr.minX), maxX)
            pos.y = min(max(pos.y, pr.minY), maxY)
        }
        saveState()
        let img = PlacedImage(position: pos, size: finalSize, imageData: encodedData, zOrder: nextZOrder())
        placedImages.append(img)
        selectTool(.select)
        selectedImageIds = [img.id]
        selectedStrokeIds.removeAll()
        selectedFillIds.removeAll()
        selectedShapeIds.removeAll()
        selectedTextIds.removeAll()
        selectionBoundary.removeAll()
        resetSelectionRotationTracking()
        updateUndoRedo()
        scheduleAutoSave()
        return true
    }

    func resizeSelectedImages(by factor: CGFloat) {
        guard !selectedImageIds.isEmpty, factor > 0, factor.isFinite else { return }
        saveState()
        placedImages = placedImages.map { img in
            guard selectedImageIds.contains(img.id) else { return img }
            let newW = max(10, img.cgSize.width * factor)
            let newH = max(10, img.cgSize.height * factor)
            return img.withGeometry(size: CGSize(width: newW, height: newH))
        }
        updateUndoRedo()
        scheduleAutoSave()
    }

    // MARK: - Tool, Undo, Redo, Clear

    func selectTool(_ tool: Tool) {
        if isEditingText { commitTextEditing() }
        if tool != currentTool {
            previousTool = currentTool
        }
        currentTool = tool
        if tool.isSelectionTool {
            lastSelectionTool = tool
        }
        if tool != .eraser {
            eraserHoverCanvasPoint = nil
        }
        activePDFOverlayTool = .none
        activePDFRedactionDrag = nil
        if isPDFMode && !isPDFAnnotationMode {
            isPDFAnnotationMode = true
        }
        if !tool.isSelectionTool {
            clearSelection()
        }
        showDeleteMenu = false
        showClearConfirmation = false
    }

    /// Toggles between the Eraser and the previously active tool (used by Apple Pencil
    /// double-tap on iPadOS and over macOS Sidecar).
    func toggleEraserFromPencil() {
        if currentTool == .eraser {
            let target = previousTool == .eraser ? .pen : previousTool
            selectTool(target)
        } else {
            selectTool(.eraser)
        }
    }

    /// Cycles through drawing/selection tools (Pen → Sharpie → Highlighter → Fill → Select → Pen),
    /// used by Apple Pencil Pro squeeze when configured for cycling.
    func cycleToolFromPencil() {
        let order: [Tool] = [.pen, .sharpie, .highlighter, .fill, .select]
        if let idx = order.firstIndex(of: currentTool) {
            selectTool(order[(idx + 1) % order.count])
        } else {
            selectTool(.pen)
        }
    }

    /// Switches between the current tool and the previously active tool (Apple Pencil `switchPrevious`).
    func switchToPreviousToolFromPencil() {
        let target = previousTool == currentTool ? (currentTool == .pen ? .eraser : .pen) : previousTool
        selectTool(target)
    }

    /// Toggles the Freeform-style floating Pencil Squeeze Ribbon Palette at the Pencil tip
    /// (falling back to the last tracked macOS/Sidecar or iPadOS hover point, then viewport center).
    /// Blocked in PDF Reading Mode — only opens in Canvas Mode or PDF Annotation Mode.
    func togglePencilSqueezePalette(at location: CGPoint?, fallbackSize: CGSize) {
        if isPDFMode && !isPDFAnnotationMode {
            showPencilSqueezePalette = false
            return
        }
        if showPencilSqueezePalette {
            radialDragOffset = nil
            showPencilSqueezePalette = false
            return
        }
        let resolved: CGPoint
        if let loc = location, loc.x.isFinite, loc.y.isFinite, loc != .zero {
            resolved = loc
        } else if let hover = lastPencilHoverScreenPoint, hover.x.isFinite, hover.y.isFinite {
            resolved = hover
        } else {
            resolved = CGPoint(x: max(1, fallbackSize.width) / 2, y: max(1, fallbackSize.height) / 2)
        }
        showDeleteMenu = false
        showClearConfirmation = false
        radialDragOffset = nil
        pencilSqueezePaletteLocation = resolved
        showPencilSqueezePalette = true
    }

    func dismissPencilSqueezePalette() {
        radialDragOffset = nil
        if showPencilSqueezePalette {
            showPencilSqueezePalette = false
        }
    }

    func undo() {
        if isEditingText { cancelTextEditing() }
        guard let prev = history.undo(current: makeSnapshot()) else { return }
        strokes = prev.strokes
        placedImages = prev.placedImages
        fills = prev.fills
        shapes = prev.shapes
        textLabels = prev.textLabels
        selectedStrokeIds = prev.selectedStrokeIds
        selectedImageIds = prev.selectedImageIds
        selectedFillIds = prev.selectedFillIds
        selectedShapeIds = prev.selectedShapeIds
        selectedTextIds = prev.selectedTextIds
        selectedPDFRedactionId = nil
        selectedPDFLoupeId = nil
        selectionBoundary = prev.selectionBoundary
        if var pdf = pdfDocument {
            pdf.textMarkups = prev.pdfTextMarkups
            pdf.stickyNotes = prev.pdfStickyNotes
            pdf.redactions = prev.pdfRedactions
            pdf.loupes = prev.pdfLoupes
            pdf.formFields = prev.pdfFormFields
            pdfDocument = pdf
            if let noteId = activePDFStickyNoteId, !pdf.stickyNotes.contains(where: { $0.id == noteId }) {
                activePDFStickyNoteId = nil
            }
        }
        resetSelectionRotationTracking()
        spatialGrid.rebuild(with: strokes)
        pruneImageCache()
        updateUndoRedo()
        scheduleAutoSave()
    }

    func redo() {
        if isEditingText { cancelTextEditing() }
        guard let next = history.redo(current: makeSnapshot()) else { return }
        strokes = next.strokes
        placedImages = next.placedImages
        fills = next.fills
        shapes = next.shapes
        textLabels = next.textLabels
        selectedStrokeIds = next.selectedStrokeIds
        selectedImageIds = next.selectedImageIds
        selectedFillIds = next.selectedFillIds
        selectedShapeIds = next.selectedShapeIds
        selectedTextIds = next.selectedTextIds
        selectedPDFRedactionId = nil
        selectedPDFLoupeId = nil
        selectionBoundary = next.selectionBoundary
        if var pdf = pdfDocument {
            pdf.textMarkups = next.pdfTextMarkups
            pdf.stickyNotes = next.pdfStickyNotes
            pdf.redactions = next.pdfRedactions
            pdf.loupes = next.pdfLoupes
            pdf.formFields = next.pdfFormFields
            pdfDocument = pdf
            if let noteId = activePDFStickyNoteId, !pdf.stickyNotes.contains(where: { $0.id == noteId }) {
                activePDFStickyNoteId = nil
            }
        }
        resetSelectionRotationTracking()
        spatialGrid.rebuild(with: strokes)
        pruneImageCache()
        updateUndoRedo()
        scheduleAutoSave()
    }

    private func pruneImageCache() {
        let activeIds = Set(placedImages.map(\.id))
        imageCache.prune(keeping: activeIds)
    }

    func clear() {
        if isEditingText { cancelTextEditing() }
        saveState()
        strokes.removeAll()
        placedImages.removeAll()
        fills.removeAll()
        shapes.removeAll()
        textLabels.removeAll()
        imageCache.removeAll()
        spatialGrid.invalidate()
        currentStroke = nil
        currentShape = nil
        clearSelection()
        selectionLasso.removeAll()
        updateUndoRedo()
        scheduleAutoSave()
    }

    // MARK: - Scenes (Viewport Bookmarks)

    /// Called by `CanvasView` once the initial layout size is known for a newly created tissue,
    /// locking the default "Scene 1" to the exact initial viewport center and scale.
    func captureDefaultSceneIfNeeded() {
        guard needsDefaultSceneCapture, !scenes.isEmpty else { return }
        needsDefaultSceneCapture = false
        scenes[0].centerX = Double(currentViewportCenter.x)
        scenes[0].centerY = Double(currentViewportCenter.y)
        scenes[0].scale = Double(max(currentViewportScale, 0.1))
        scheduleAutoSave()
    }

    @discardableResult
    func addScene(name: String? = nil) -> CanvasScene {
        let trimmed = name?.trimmingCharacters(in: .whitespacesAndNewlines)
        let title = (trimmed?.isEmpty == false) ? trimmed! : "Scene \(scenes.count + 1)"
        let scene = CanvasScene(
            name: title,
            center: currentViewportCenter,
            scale: max(currentViewportScale, 0.1)
        )
        scenes.append(scene)
        activeSceneId = scene.id
        scheduleAutoSave()
        return scene
    }

    func goToScene(_ scene: CanvasScene) {
        activeSceneId = scene.id
        pendingSceneNavigation = scene
    }

    func goToNextScene() {
        guard !scenes.isEmpty else { return }
        if let activeId = activeSceneId,
           let idx = scenes.firstIndex(where: { $0.id == activeId }) {
            let next = scenes[(idx + 1) % scenes.count]
            goToScene(next)
        } else {
            goToScene(scenes[0])
        }
    }

    func goToPreviousScene() {
        guard !scenes.isEmpty else { return }
        if let activeId = activeSceneId,
           let idx = scenes.firstIndex(where: { $0.id == activeId }) {
            let prev = scenes[(idx - 1 + scenes.count) % scenes.count]
            goToScene(prev)
        } else {
            goToScene(scenes[scenes.count - 1])
        }
    }

    func updateSceneToCurrentView(id: UUID) {
        guard let idx = scenes.firstIndex(where: { $0.id == id }) else { return }
        scenes[idx].centerX = Double(currentViewportCenter.x)
        scenes[idx].centerY = Double(currentViewportCenter.y)
        scenes[idx].scale = Double(max(currentViewportScale, 0.1))
        activeSceneId = id
        scheduleAutoSave()
    }

    func renameScene(id: UUID, to newName: String) {
        let trimmed = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let idx = scenes.firstIndex(where: { $0.id == id }) else { return }
        scenes[idx].name = trimmed
        scheduleAutoSave()
    }

    func deleteScene(id: UUID) {
        scenes.removeAll { $0.id == id }
        if activeSceneId == id {
            activeSceneId = nil
        }
        scheduleAutoSave()
    }

    func moveScene(id: UUID, direction: Int) {
        guard let idx = scenes.firstIndex(where: { $0.id == id }) else { return }
        let target = idx + direction
        guard target >= 0 && target < scenes.count else { return }
        let item = scenes.remove(at: idx)
        scenes.insert(item, at: target)
        scheduleAutoSave()
    }

    func moveScenes(fromOffsets source: IndexSet, toOffset destination: Int) {
        scenes.move(fromOffsets: source, toOffset: destination)
        scheduleAutoSave()
    }

    // MARK: - Bounded PDF Document Canvas Mode

    func rebuildPDFCache() {
        pdfCache?.clearCaches()
        pdfOutlineItems = []
        pdfBackStack.removeAll()
        pdfForwardStack.removeAll()
        pdfReturnPill = nil
        showPDFJumpHistoryPill = false
        let token = UUID()
        pdfOutlineLoadToken = token
        if let pdf = pdfDocument {
            pdfCache = PDFCanvasCache(pdfData: pdf.pdfData, pageSizes: pdf.pageSizes)
            isPDFSignatureBannerDismissed = false
            let data = pdf.pdfData
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                let outline = PDFCanvasCache.extractOutline(from: data)
                let widgets = PDFFormAndSecurityEngine.extractFormWidgets(from: data)
                let sigReport = PDFDigitalSignatureEngine.verifyDocument(pdfData: data)
                Task { @MainActor [weak self] in
                    guard let self, self.pdfOutlineLoadToken == token else { return }
                    self.pdfOutlineItems = outline
                    self.pdfFormWidgets = widgets
                    self.pdfSignatureReport = sigReport
                }
            }
        } else {
            pdfCache = nil
            pdfFormWidgets = []
            pdfSignatureReport = PDFSignatureVerificationReport(signatures: [], unsignedFields: [], verifiedAt: Date())
            isPDFSignatureBannerDismissed = false
        }
    }

    func notifyPDFTileRendered() {
        pdfRenderRevision &+= 1
    }

    func activePDFPageRect() -> CGRect? {
        guard let pdf = pdfDocument,
              let idx = activeDrawingPDFPageIndex,
              pdf.pageSizes.indices.contains(idx) else {
            return nil
        }
        return pdf.pageRect(at: idx)
    }

    func pdfPageIndex(at point: CGPoint) -> Int? {
        pdfDocument?.pageIndex(at: point, activeSinglePage: currentPDFPageIndex)
    }

    struct PDFPageAnnotationSummary: Identifiable, Equatable {
        var id: Int { pageIndex }
        let pageIndex: Int
        let drawingCount: Int
        let markupCount: Int
        let noteCount: Int
        let redactionCount: Int

        var totalCount: Int { drawingCount + markupCount + noteCount + redactionCount }

        var summaryText: String {
            var parts: [String] = []
            if drawingCount > 0 { parts.append("\(drawingCount) \(drawingCount == 1 ? "drawing" : "drawings")") }
            if markupCount > 0 { parts.append("\(markupCount) \(markupCount == 1 ? "markup" : "markups")") }
            if noteCount > 0 { parts.append("\(noteCount) \(noteCount == 1 ? "note" : "notes")") }
            if redactionCount > 0 { parts.append("\(redactionCount) \(redactionCount == 1 ? "redaction" : "redactions")") }
            return parts.joined(separator: " · ")
        }
    }

    /// Computes per-page annotation summaries across all PDF pages (freehand strokes, fills, shapes,
    /// text labels, placed images/signatures, text markups, sticky notes, and redactions).
    func pdfAnnotatedPages() -> [PDFPageAnnotationSummary] {
        guard let pdf = pdfDocument, pdf.pageCount > 0 else { return [] }
        let count = pdf.pageCount
        var drawings = Array(repeating: 0, count: count)
        var markups = Array(repeating: 0, count: count)
        var notes = Array(repeating: 0, count: count)
        var redactions = Array(repeating: 0, count: count)

        for stroke in strokes where !stroke.isEraser && !stroke.points.isEmpty {
            let bounds = GeometryEngine.strokeBounds(stroke)
            if let owner = pdf.owningPageIndex(for: bounds), (0..<count).contains(owner) {
                drawings[owner] += 1
            }
        }
        for fill in fills {
            let bounds = fill.boundingBox()
            if !bounds.isNull, let owner = pdf.owningPageIndex(for: bounds), (0..<count).contains(owner) {
                drawings[owner] += 1
            }
        }
        for shape in shapes {
            let bounds = shape.rotatedBoundingBox()
            if !bounds.isNull, let owner = pdf.owningPageIndex(for: bounds), (0..<count).contains(owner) {
                drawings[owner] += 1
            }
        }
        for label in textLabels {
            let bounds = label.rotatedBoundingBox()
            if !bounds.isNull, let owner = pdf.owningPageIndex(for: bounds), (0..<count).contains(owner) {
                drawings[owner] += 1
            }
        }
        for img in placedImages {
            let bounds = img.rotatedBoundingBox()
            if !bounds.isNull, let owner = pdf.owningPageIndex(for: bounds), (0..<count).contains(owner) {
                drawings[owner] += 1
            }
        }
        for m in pdf.textMarkups where (0..<count).contains(m.pageIndex) {
            markups[m.pageIndex] += 1
        }
        for n in pdf.stickyNotes where (0..<count).contains(n.pageIndex) {
            notes[n.pageIndex] += 1
        }
        for r in pdf.redactions where (0..<count).contains(r.pageIndex) {
            redactions[r.pageIndex] += 1
        }

        var result: [PDFPageAnnotationSummary] = []
        for idx in 0..<count {
            let total = drawings[idx] + markups[idx] + notes[idx] + redactions[idx]
            if total > 0 {
                result.append(PDFPageAnnotationSummary(
                    pageIndex: idx,
                    drawingCount: drawings[idx],
                    markupCount: markups[idx],
                    noteCount: notes[idx],
                    redactionCount: redactions[idx]
                ))
            }
        }
        return result
    }

    func goToPDFPage(_ index: Int, recordHistory: Bool = true) {
        guard let pdf = pdfDocument, pdf.pageCount > 0 else { return }
        let clamped = pdf.clampedPageIndex(index)
        let originPage = currentPDFPageIndex
        if recordHistory && clamped != originPage {
            let origin = PDFJumpLocation(
                pageIndex: originPage,
                viewportOffset: currentViewportOffset,
                viewportScale: currentViewportScale
            )
            if pdfBackStack.last != origin {
                pdfBackStack.append(origin)
                if pdfBackStack.count > 50 {
                    pdfBackStack.removeFirst(pdfBackStack.count - 50)
                }
            }
            pdfForwardStack.removeAll()
            showPDFJumpHistoryPill = true
            pdfReturnPill = PDFReturnPillState(direction: .back, targetPageIndex: originPage)
        }
        currentPDFPageIndex = clamped
        pendingPDFNavigation = PDFPendingNavigation(pageIndex: clamped, restoreViewport: nil)
    }

    func goBackPDFHistory() {
        guard !pdfBackStack.isEmpty else { return }
        jumpBackPDFHistory(toStackIndex: pdfBackStack.count - 1)
    }

    func jumpBackPDFHistory(toStackIndex index: Int) {
        guard let pdf = pdfDocument, pdf.pageCount > 0, pdfBackStack.indices.contains(index) else { return }
        let target = pdfBackStack[index]
        let skipped = Array(pdfBackStack[(index + 1)...].reversed())
        pdfBackStack = Array(pdfBackStack[..<index])
        let originPage = currentPDFPageIndex
        let origin = PDFJumpLocation(
            pageIndex: originPage,
            viewportOffset: currentViewportOffset,
            viewportScale: currentViewportScale
        )
        pdfForwardStack.append(origin)
        pdfForwardStack.append(contentsOf: skipped)
        if pdfForwardStack.count > 50 {
            pdfForwardStack.removeFirst(pdfForwardStack.count - 50)
        }
        let clampedTarget = pdf.clampedPageIndex(target.pageIndex)
        currentPDFPageIndex = clampedTarget
        pendingPDFNavigation = PDFPendingNavigation(
            pageIndex: clampedTarget,
            restoreViewport: PDFJumpLocation(
                pageIndex: clampedTarget,
                viewportOffset: target.viewportOffset,
                viewportScale: target.viewportScale
            )
        )
        showPDFJumpHistoryPill = true
        pdfReturnPill = PDFReturnPillState(direction: .forward, targetPageIndex: originPage)
    }

    func goForwardPDFHistory() {
        guard !pdfForwardStack.isEmpty else { return }
        jumpForwardPDFHistory(toStackIndex: pdfForwardStack.count - 1)
    }

    func jumpForwardPDFHistory(toStackIndex index: Int) {
        guard let pdf = pdfDocument, pdf.pageCount > 0, pdfForwardStack.indices.contains(index) else { return }
        let target = pdfForwardStack[index]
        let skipped = Array(pdfForwardStack[(index + 1)...].reversed())
        pdfForwardStack = Array(pdfForwardStack[..<index])
        let originPage = currentPDFPageIndex
        let origin = PDFJumpLocation(
            pageIndex: originPage,
            viewportOffset: currentViewportOffset,
            viewportScale: currentViewportScale
        )
        pdfBackStack.append(origin)
        pdfBackStack.append(contentsOf: skipped)
        if pdfBackStack.count > 50 {
            pdfBackStack.removeFirst(pdfBackStack.count - 50)
        }
        let clampedTarget = pdf.clampedPageIndex(target.pageIndex)
        currentPDFPageIndex = clampedTarget
        pendingPDFNavigation = PDFPendingNavigation(
            pageIndex: clampedTarget,
            restoreViewport: PDFJumpLocation(
                pageIndex: clampedTarget,
                viewportOffset: target.viewportOffset,
                viewportScale: target.viewportScale
            )
        )
        showPDFJumpHistoryPill = true
        pdfReturnPill = PDFReturnPillState(direction: .back, targetPageIndex: originPage)
    }

    func dismissPDFReturnPill() {
        pdfReturnPill = nil
        showPDFJumpHistoryPill = false
    }

    func toggleZoomLock() {
        togglePDFZoomLock()
    }

    static let pinchZoomIntentThreshold: CGFloat = 0.06

    static func isIntentionalPinchZoom(cumulativeScale: CGFloat) -> Bool {
        abs(cumulativeScale - 1.0) >= pinchZoomIntentThreshold
    }

    func notifyZoomInteraction() {
        zoomHUDTriggerCount += 1
    }

    func togglePDFZoomLock() {
        isPDFZoomLocked.toggle()
        zoomHUDTriggerCount += 1
        if isPDFZoomLocked {
            pendingPDFZoomStep = nil
            pendingPDFZoomModeApply = nil
            needsResetZoom = false
            needsFitToContent = false
        }
    }

    func togglePDFAnnotationMode() {
        isPDFAnnotationMode.toggle()
        if !isPDFAnnotationMode {
            cancelTextEditing()
            clearLassoSelection()
            dismissPencilSqueezePalette()
        }
    }

    func setPDFAnnotationMode(_ active: Bool) {
        guard isPDFAnnotationMode != active else { return }
        isPDFAnnotationMode = active
        if !active {
            cancelTextEditing()
            clearLassoSelection()
            dismissPencilSqueezePalette()
        }
    }

    func cyclePDFAppearance() {
        guard let pdf = pdfDocument else { return }
        let all = PDFPageAppearance.allCases
        if let idx = all.firstIndex(of: pdf.appearance) {
            setPDFAppearance(all[(idx + 1) % all.count])
        }
    }

    func setPDFPageShadow(_ enabled: Bool) {
        guard appSettings.showPDFPageShadow != enabled else { return }
        appSettings.showPDFPageShadow = enabled
        committedRevision &+= 1
        pdfRenderRevision &+= 1
    }

    func zoomInPDF() {
        guard isPDFMode, !isPDFZoomLocked else { return }
        pdfZoomMode = .free
        pendingPDFZoomStep = PDFPendingZoomStep(factor: 1.25)
    }

    func zoomOutPDF() {
        guard isPDFMode, !isPDFZoomLocked else { return }
        pdfZoomMode = .free
        pendingPDFZoomStep = PDFPendingZoomStep(factor: 0.8)
    }

    func setPDFZoomMode(_ mode: PDFZoomMode) {
        guard isPDFMode, !isPDFZoomLocked else { return }
        pdfZoomMode = mode
        pendingPDFZoomModeApply = mode
        pdfZoomModeRevision &+= 1
    }

    func cyclePDFZoomMode() {
        guard isPDFMode, !isPDFZoomLocked else { return }
        setPDFZoomMode(pdfZoomMode.nextMode)
    }

    func nextPDFPage() {
        guard let pdf = pdfDocument, pdf.pageCount > 0 else { return }
        let next: Int
        if pdf.scrollMode == .twoPage {
            let spreadLeft = (pdf.clampedPageIndex(currentPDFPageIndex) / 2) * 2
            guard spreadLeft + 2 < pdf.pageCount else { return }
            next = spreadLeft + 2
        } else {
            next = min(currentPDFPageIndex + 1, pdf.pageCount - 1)
            guard next != currentPDFPageIndex else { return }
        }
        goToPDFPage(next, recordHistory: false)
    }

    func previousPDFPage() {
        guard let pdf = pdfDocument, pdf.pageCount > 0 else { return }
        let prev: Int
        if pdf.scrollMode == .twoPage {
            let spreadLeft = (pdf.clampedPageIndex(currentPDFPageIndex) / 2) * 2
            guard spreadLeft - 2 >= 0 else { return }
            prev = spreadLeft - 2
        } else {
            prev = max(currentPDFPageIndex - 1, 0)
            guard prev != currentPDFPageIndex else { return }
        }
        goToPDFPage(prev, recordHistory: false)
    }

    func setPDFScrollMode(_ mode: PDFScrollMode) {
        guard let oldPDF = pdfDocument, oldPDF.scrollMode != mode else { return }
        if isEditingText { commitTextEditing() }
        var nextPDF = oldPDF
        nextPDF.scrollMode = mode
        translatePDFAnnotations(from: oldPDF, to: nextPDF)
        pdfDocument = nextPDF
        needsPDFFit = true
        scheduleAutoSave(isContentModification: false)
    }

    /// Translates all canvas annotations, selection geometry, and undo/redo history snapshots
    /// from `oldPDF`'s page layout coordinates to `newPDF`'s page layout coordinates (e.g.
    /// single-column ↔ two-page spread), keeping every annotation anchored to its owning page.
    private func translatePDFAnnotations(from oldPDF: PDFCanvasDocument, to newPDF: PDFCanvasDocument) {
        let deltas = oldPDF.pageTranslationDeltas(to: newPDF)
        guard deltas.contains(where: { abs($0.width) > 0.001 || abs($0.height) > 0.001 }) else { return }

        func delta(for bounds: CGRect) -> CGSize {
            guard let idx = oldPDF.owningPageIndex(for: bounds), deltas.indices.contains(idx) else { return .zero }
            return deltas[idx]
        }

        func translateStrokes(_ list: [Stroke]) -> [Stroke] {
            list.map { s in
                let d = delta(for: GeometryEngine.strokeBounds(s))
                guard abs(d.width) > 0.001 || abs(d.height) > 0.001 else { return s }
                var copy = s
                copy.points = s.points.map { CGPoint(x: $0.x + d.width, y: $0.y + d.height) }
                return copy
            }
        }

        func translateImages(_ list: [PlacedImage]) -> [PlacedImage] {
            list.map { img in
                let d = delta(for: img.rotatedBoundingBox())
                guard abs(d.width) > 0.001 || abs(d.height) > 0.001 else { return img }
                return img.withGeometry(position: CGPoint(x: img.cgPosition.x + d.width, y: img.cgPosition.y + d.height))
            }
        }

        func translateFills(_ list: [FillShape]) -> [FillShape] {
            list.map { fill in
                let b = fill.boundingBox()
                let d = b.isNull ? .zero : delta(for: b)
                guard abs(d.width) > 0.001 || abs(d.height) > 0.001 else { return fill }
                var copy = fill
                copy.contours = fill.contours.map { loop in
                    loop.map { CGPoint(x: $0.x + d.width, y: $0.y + d.height) }
                }
                return copy
            }
        }

        func translateShapes(_ list: [CanvasShape]) -> [CanvasShape] {
            list.map { sh in
                let d = delta(for: sh.rotatedBoundingBox())
                guard abs(d.width) > 0.001 || abs(d.height) > 0.001 else { return sh }
                var copy = sh
                copy.start = CodablePoint(CGPoint(x: sh.cgStart.x + d.width, y: sh.cgStart.y + d.height))
                copy.end = CodablePoint(CGPoint(x: sh.cgEnd.x + d.width, y: sh.cgEnd.y + d.height))
                return copy
            }
        }

        func translateTexts(_ list: [TextLabel]) -> [TextLabel] {
            list.map { lbl in
                let d = delta(for: lbl.rotatedBoundingBox())
                guard abs(d.width) > 0.001 || abs(d.height) > 0.001 else { return lbl }
                var copy = lbl
                copy.position = CodablePoint(CGPoint(x: lbl.cgPosition.x + d.width, y: lbl.cgPosition.y + d.height))
                return copy
            }
        }

        func translateBoundary(_ pts: [CGPoint]) -> [CGPoint] {
            guard let first = pts.first else { return pts }
            var minX = first.x, maxX = first.x, minY = first.y, maxY = first.y
            for p in pts.dropFirst() {
                if p.x < minX { minX = p.x }
                if p.x > maxX { maxX = p.x }
                if p.y < minY { minY = p.y }
                if p.y > maxY { maxY = p.y }
            }
            let d = delta(for: CGRect(x: minX, y: minY, width: max(1, maxX - minX), height: max(1, maxY - minY)))
            guard abs(d.width) > 0.001 || abs(d.height) > 0.001 else { return pts }
            return pts.map { CGPoint(x: $0.x + d.width, y: $0.y + d.height) }
        }

        strokes = translateStrokes(strokes)
        placedImages = translateImages(placedImages)
        fills = translateFills(fills)
        shapes = translateShapes(shapes)
        textLabels = translateTexts(textLabels)
        selectionBoundary = translateBoundary(selectionBoundary)
        spatialGrid.rebuild(with: strokes)
        resetSelectionRotationTracking()

        history.mapSnapshots { snap in
            CanvasSnapshot(
                strokes: translateStrokes(snap.strokes),
                placedImages: translateImages(snap.placedImages),
                fills: translateFills(snap.fills),
                shapes: translateShapes(snap.shapes),
                textLabels: translateTexts(snap.textLabels),
                selectedStrokeIds: snap.selectedStrokeIds,
                selectedImageIds: snap.selectedImageIds,
                selectedFillIds: snap.selectedFillIds,
                selectedShapeIds: snap.selectedShapeIds,
                selectedTextIds: snap.selectedTextIds,
                selectionBoundary: translateBoundary(snap.selectionBoundary),
                pdfTextMarkups: snap.pdfTextMarkups,
                pdfStickyNotes: snap.pdfStickyNotes,
                pdfRedactions: snap.pdfRedactions,
                pdfLoupes: snap.pdfLoupes,
                pdfFormFields: snap.pdfFormFields
            )
        }

        // Invalidate saved pixel offsets in jump history so Back/Forward cleanly re-frames target pages in the new layout
        pdfBackStack = pdfBackStack.map { PDFJumpLocation(pageIndex: $0.pageIndex, viewportOffset: .zero, viewportScale: 0) }
        pdfForwardStack = pdfForwardStack.map { PDFJumpLocation(pageIndex: $0.pageIndex, viewportOffset: .zero, viewportScale: 0) }
    }

    func togglePDFScrollMode() {
        guard let pdf = pdfDocument else { return }
        switch pdf.scrollMode {
        case .continuous: setPDFScrollMode(.continuousHorizontal)
        case .continuousHorizontal: setPDFScrollMode(.twoPage)
        case .twoPage: setPDFScrollMode(.singlePage)
        case .singlePage: setPDFScrollMode(.continuous)
        }
    }

    func setPDFAppearance(_ appearance: PDFPageAppearance) {
        guard var pdf = pdfDocument, pdf.appearance != appearance else { return }
        pdf.appearance = appearance
        pdfDocument = pdf
        pdfRenderRevision &+= 1
        scheduleAutoSave(isContentModification: false)
    }

    func pdfPageThumbnail(for pageIndex: Int) -> PlatformImage? {
        guard let pdf = pdfDocument, let cache = pdfCache else { return nil }
        return cache.thumbnail(for: pageIndex, appearance: pdf.appearance) { [weak self] in
            self?.notifyPDFTileRendered()
        }
    }

    // MARK: - PDF Viewer Features (Phases 1–5)

    // Phase 1: Search, Text Selection, Text Markup & Bookmarks

    func focusPDFPageInput() {
        guard isPDFMode else { return }
        if !isToolbarVisible {
            isToolbarVisible = true
        }
        pdfPageInputFocusTrigger &+= 1
    }

    func openPDFSearch() {
        guard isPDFMode else { return }
        if !isToolbarVisible {
            isToolbarVisible = true
        }
        showPDFSearchBar = true
        pdfSearchFocusTrigger &+= 1
    }

    func closePDFSearch() {
        pdfSearchDebounceWorkItem?.cancel()
        pdfSearchDebounceWorkItem = nil
        showPDFSearchBar = false
        pdfSearchQuery = ""
        pdfSearchMatches = []
        pdfActiveSearchMatchIndex = 0
        isPDFSearching = false
        pdfSearchToken = UUID()
        PDFTextEngine.clearSearchLaneCache()
    }

    func runPDFSearch(_ query: String) {
        pdfSearchDebounceWorkItem?.cancel()
        pdfSearchDebounceWorkItem = nil
        pdfSearchQuery = query
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let token = UUID()
        pdfSearchToken = token
        guard !trimmed.isEmpty, let data = pdfDocument?.pdfData, !data.isEmpty else {
            pdfSearchMatches = []
            pdfActiveSearchMatchIndex = 0
            isPDFSearching = false
            return
        }
        isPDFSearching = true
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.pdfSearchToken == token else { return }
            self.pdfSearchQueue.async { [weak self] in
                let hits = PDFTextEngine.search(query: trimmed, in: data)
                Task { @MainActor [weak self] in
                    guard let self, self.pdfSearchToken == token else { return }
                    self.pdfSearchMatches = hits
                    self.pdfActiveSearchMatchIndex = 0
                    self.isPDFSearching = false
                    if let first = hits.first {
                        self.goToPDFPage(first.pageIndex, recordHistory: first.pageIndex != self.currentPDFPageIndex)
                    }
                }
            }
        }
        pdfSearchDebounceWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.16, execute: work)
    }

    func nextPDFSearchMatch() {
        guard !pdfSearchMatches.isEmpty else { return }
        pdfActiveSearchMatchIndex = (pdfActiveSearchMatchIndex + 1) % pdfSearchMatches.count
        let targetPage = pdfSearchMatches[pdfActiveSearchMatchIndex].pageIndex
        goToPDFPage(targetPage, recordHistory: targetPage != currentPDFPageIndex)
    }

    func prevPDFSearchMatch() {
        guard !pdfSearchMatches.isEmpty else { return }
        pdfActiveSearchMatchIndex = (pdfActiveSearchMatchIndex - 1 + pdfSearchMatches.count) % pdfSearchMatches.count
        let targetPage = pdfSearchMatches[pdfActiveSearchMatchIndex].pageIndex
        goToPDFPage(targetPage, recordHistory: targetPage != currentPDFPageIndex)
    }

    func jumpToPDFSearchMatch(_ match: PDFSearchMatch) {
        if let idx = pdfSearchMatches.firstIndex(where: { $0.id == match.id }) {
            pdfActiveSearchMatchIndex = idx
        }
        goToPDFPage(match.pageIndex, recordHistory: true)
    }

    func addPDFTextMarkup(
        pageIndex: Int,
        kind: PDFTextMarkupKind,
        rects: [PDFNormalizedRect],
        color: CodableColor,
        quotedText: String? = nil
    ) {
        guard var pdf = pdfDocument, !rects.isEmpty else { return }
        saveState()
        let markup = PDFTextMarkup(
            pageIndex: pdf.clampedPageIndex(pageIndex),
            kind: kind,
            rects: rects,
            color: color,
            quotedText: quotedText
        )
        pdf.textMarkups.append(markup)
        pdfDocument = pdf
        activePDFTextSelection = nil
        updateUndoRedo()
        scheduleAutoSave()
    }

    func deletePDFTextMarkup(id: String) {
        guard var pdf = pdfDocument else { return }
        saveState()
        pdf.textMarkups.removeAll { $0.id == id }
        pdfDocument = pdf
        updateUndoRedo()
        scheduleAutoSave()
    }

    func toggleBookmarkCurrentPDFPage() {
        guard var pdf = pdfDocument, pdf.pageCount > 0 else { return }
        let idx = pdf.clampedPageIndex(currentPDFPageIndex)
        if let existing = pdf.bookmarks.firstIndex(where: { $0.pageIndex == idx }) {
            pdf.bookmarks.remove(at: existing)
        } else {
            pdf.bookmarks.append(PDFBookmark(pageIndex: idx, title: "Page \(idx + 1)"))
        }
        pdfDocument = pdf
        scheduleAutoSave()
    }

    func addPDFBookmark(pageIndex: Int, title: String? = nil) {
        guard var pdf = pdfDocument, pdf.pageCount > 0 else { return }
        let idx = pdf.clampedPageIndex(pageIndex)
        if pdf.bookmarks.contains(where: { $0.pageIndex == idx }) { return }
        let label = (title?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 } ?? "Page \(idx + 1)"
        pdf.bookmarks.append(PDFBookmark(pageIndex: idx, title: label))
        pdfDocument = pdf
        scheduleAutoSave()
    }

    func renamePDFBookmark(id: String, title: String) {
        guard var pdf = pdfDocument, let idx = pdf.bookmarks.firstIndex(where: { $0.id == id }) else { return }
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        pdf.bookmarks[idx].title = trimmed
        pdfDocument = pdf
        scheduleAutoSave()
    }

    func deletePDFBookmark(id: String) {
        guard var pdf = pdfDocument else { return }
        pdf.bookmarks.removeAll { $0.id == id }
        pdfDocument = pdf
        scheduleAutoSave()
    }

    // Phase 2: Sticky Notes, Signatures, Redactions & Loupes

    func addPDFStickyNote(
        pageIndex: Int,
        normalizedX: Double,
        normalizedY: Double,
        style: PDFNoteStyle = .sticky
    ) {
        guard var pdf = pdfDocument, pdf.pageCount > 0 else { return }
        saveState()
        let note = PDFStickyNote(
            pageIndex: pdf.clampedPageIndex(pageIndex),
            x: min(max(normalizedX, 0.02), 0.98),
            y: min(max(normalizedY, 0.02), 0.98),
            text: "",
            style: style
        )
        pdf.stickyNotes.append(note)
        pdfDocument = pdf
        activePDFStickyNoteId = note.id
        updateUndoRedo()
        scheduleAutoSave()
    }

    func updatePDFStickyNote(_ note: PDFStickyNote, recordUndo: Bool = false) {
        guard var pdf = pdfDocument, let idx = pdf.stickyNotes.firstIndex(where: { $0.id == note.id }) else { return }
        if recordUndo { saveState() }
        pdf.stickyNotes[idx] = note
        pdfDocument = pdf
        if recordUndo { updateUndoRedo() }
        scheduleAutoSave()
    }

    func deletePDFStickyNote(id: String) {
        guard var pdf = pdfDocument else { return }
        saveState()
        pdf.stickyNotes.removeAll { $0.id == id }
        if activePDFStickyNoteId == id { activePDFStickyNoteId = nil }
        pdfDocument = pdf
        updateUndoRedo()
        scheduleAutoSave()
    }

    func insertSavedSignature(_ signature: SavedSignature) {
        guard let pdf = pdfDocument, pdf.pageCount > 0 else { return }
        let idx = pdf.clampedPageIndex(currentPDFPageIndex)
        let pr = pdf.pageRect(at: idx)
        let center: CGPoint
        if pr.contains(currentViewportCenter) {
            center = currentViewportCenter
        } else {
            center = CGPoint(x: pr.midX, y: pr.midY)
        }
        let targetWidth = min(max(pr.width * 0.28, 110), 220)
        let sigStrokes = SavedSignatureStore.toCanvasStrokes(
            signature: signature,
            centeredAt: center,
            width: targetWidth,
            color: penColor
        )
        guard !sigStrokes.isEmpty else { return }
        saveState()
        let prevStrokeCount = strokes.count
        strokes.append(contentsOf: sigStrokes)
        spatialGrid.appendRange(of: strokes, from: prevStrokeCount)
        setPDFAnnotationMode(true)
        selectTool(.pointer)
        selectedStrokeIds = Set(sigStrokes.map(\.id))
        updateUndoRedo()
        scheduleAutoSave()
    }

    func beginPDFRedactionDrag(pageIndex: Int, startNorm: CGPoint) {
        let clamped = CGPoint(x: min(max(startNorm.x, 0), 1), y: min(max(startNorm.y, 0), 1))
        activePDFRedactionDrag = PDFRedactionDraft(pageIndex: pageIndex, startNorm: clamped, currentNorm: clamped)
    }

    func updatePDFRedactionDrag(to currentNorm: CGPoint) {
        guard var drag = activePDFRedactionDrag else { return }
        drag.currentNorm = CGPoint(x: min(max(currentNorm.x, 0), 1), y: min(max(currentNorm.y, 0), 1))
        activePDFRedactionDrag = drag
    }

    func commitPDFRedactionDrag() {
        guard let drag = activePDFRedactionDrag else { return }
        activePDFRedactionDrag = nil
        let rect = drag.normalizedRect
        guard rect.width >= 0.008 && rect.height >= 0.006 else { return }
        addPDFRedaction(pageIndex: drag.pageIndex, rect: rect, label: nil)
    }

    func addPDFRedaction(pageIndex: Int, rect: PDFNormalizedRect, label: String? = nil) {
        guard var pdf = pdfDocument, pdf.pageCount > 0 else { return }
        saveState()
        let r = PDFRedaction(pageIndex: pdf.clampedPageIndex(pageIndex), rect: rect, label: label)
        pdf.redactions.append(r)
        pdfDocument = pdf
        updateUndoRedo()
        scheduleAutoSave()
    }

    func updatePDFRedaction(_ redaction: PDFRedaction, recordUndo: Bool = false) {
        guard var pdf = pdfDocument, let idx = pdf.redactions.firstIndex(where: { $0.id == redaction.id }) else { return }
        if recordUndo { saveState() }
        pdf.redactions[idx] = redaction
        pdfDocument = pdf
        if recordUndo { updateUndoRedo() }
        scheduleAutoSave()
    }

    func deletePDFRedaction(id: String) {
        guard var pdf = pdfDocument else { return }
        saveState()
        pdf.redactions.removeAll { $0.id == id }
        if selectedPDFRedactionId == id { selectedPDFRedactionId = nil }
        pdfDocument = pdf
        updateUndoRedo()
        scheduleAutoSave()
    }

    func addPDFLoupe(pageIndex: Int, centerX: Double, centerY: Double) {
        guard var pdf = pdfDocument, pdf.pageCount > 0 else { return }
        saveState()
        let loupe = PDFLoupe(
            pageIndex: pdf.clampedPageIndex(pageIndex),
            centerX: min(max(centerX, 0.06), 0.94),
            centerY: min(max(centerY, 0.06), 0.94),
            radius: 0.13,
            magnification: 2.0
        )
        pdf.loupes.append(loupe)
        pdfDocument = pdf
        updateUndoRedo()
        scheduleAutoSave()
    }

    func updatePDFLoupe(_ loupe: PDFLoupe, recordUndo: Bool = false) {
        guard var pdf = pdfDocument, let idx = pdf.loupes.firstIndex(where: { $0.id == loupe.id }) else { return }
        if recordUndo { saveState() }
        pdf.loupes[idx] = loupe
        pdfDocument = pdf
        if recordUndo { updateUndoRedo() }
        scheduleAutoSave()
    }

    func deletePDFLoupe(id: String) {
        guard var pdf = pdfDocument else { return }
        saveState()
        pdf.loupes.removeAll { $0.id == id }
        if selectedPDFLoupeId == id { selectedPDFLoupeId = nil }
        pdfDocument = pdf
        updateUndoRedo()
        scheduleAutoSave()
    }

    func dispatchTextFormatCommand(_ command: TextRichFormatCommand) {
        pendingTextFormatCommandId &+= 1
        pendingTextFormatCommand = command
    }

    // Phase 3: Page Organizer (Rotate, Delete, Reorder, Insert Blank, Merge, Crop)

    private func currentPDFEditableState() -> PDFEditableState? {
        guard let pdf = pdfDocument else { return nil }
        return PDFEditableState(
            pdfDocument: pdf,
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            shapes: shapes,
            textLabels: textLabels
        )
    }

    func applyPDFPageEdit(_ result: PDFPageEditResult) {
        if isEditingText { commitTextEditing() }
        clearSelection()
        pdfDocument = result.pdfDocument
        strokes = result.strokes
        placedImages = result.placedImages
        fills = result.fills
        shapes = result.shapes
        textLabels = result.textLabels
        currentPDFPageIndex = result.pdfDocument.clampedPageIndex(result.suggestedPageIndex)
        spatialGrid.rebuild(with: strokes)
        history.clear()
        updateUndoRedo()
        rebuildPDFCache()
        needsPDFFit = true
        pdfRenderRevision &+= 1
        if let bid = currentBoardId, let idx = boards.firstIndex(where: { $0.id == bid }) {
            boards[idx].pdfPageCount = result.pdfDocument.pageCount
            boards[idx].isUnimported = false
            boards[idx].linkedPDFPath = nil
            boards[idx].modified = Date()
            saveBoards()
            invalidateThumbnail(for: bid)
        }
        scheduleAutoSave()
    }

    func rotatePDFPages(_ indices: Set<Int>, clockwise: Bool) {
        guard let state = currentPDFEditableState(),
              let res = PDFPageEditor.rotatePages(indices, clockwise: clockwise, state: state) else { return }
        applyPDFPageEdit(res)
    }

    func deletePDFPages(_ indices: Set<Int>) {
        guard let state = currentPDFEditableState(),
              let res = PDFPageEditor.deletePages(indices, state: state) else { return }
        applyPDFPageEdit(res)
    }

    func reorderPDFPages(_ newOrder: [Int]) {
        guard let state = currentPDFEditableState(),
              let res = PDFPageEditor.reorderPages(newOrder: newOrder, state: state) else { return }
        applyPDFPageEdit(res)
    }

    func insertBlankPDFPage(at insertIndex: Int) {
        guard let state = currentPDFEditableState(),
              let res = PDFPageEditor.insertBlankPage(at: insertIndex, state: state) else { return }
        applyPDFPageEdit(res)
    }

    func mergePDFPages(otherPDFData: Data, insertAt insertIndex: Int) {
        guard let state = currentPDFEditableState(),
              let res = PDFPageEditor.mergePDF(otherPDFData: otherPDFData, insertAt: insertIndex, state: state) else {
            reportError("Could not merge PDF. Make sure the selected file is a valid, unencrypted PDF.")
            return
        }
        applyPDFPageEdit(res)
    }

    func cropPDFPages(_ indices: Set<Int>, cropRect: PDFNormalizedRect) {
        guard let state = currentPDFEditableState(),
              let res = PDFPageEditor.cropPages(indices, normalizedCropRect: cropRect, state: state) else { return }
        applyPDFPageEdit(res)
    }

    // Phase 4: AcroForms, Metadata & Password Unlock

    func updatePDFFormField(_ field: PDFStoredFormField) {
        guard var pdf = pdfDocument else { return }
        if let idx = pdf.formFields.firstIndex(where: { $0.fieldName == field.fieldName }) {
            pdf.formFields[idx] = field
        } else {
            pdf.formFields.append(field)
        }
        pdfDocument = pdf
        scheduleAutoSave()
    }

    func updatePDFMetadata(_ metadata: PDFDocumentMetadata) {
        guard var pdf = pdfDocument else { return }
        pdf.metadata = metadata
        pdfDocument = pdf
        scheduleAutoSave()
    }

    // MARK: - Digital Signatures (Verify & Sign with DSC / Keychain / PFX)

    func openPDFInspector(tab: PDFInspectorSheetView.Tab = .general) {
        pdfInspectorInitialTab = tab
        showPDFInspector = true
    }

    func reverifyPDFSignatures() {
        guard let data = pdfDocument?.pdfData, !data.isEmpty else {
            pdfSignatureReport = PDFSignatureVerificationReport(signatures: [], unsignedFields: [], verifiedAt: Date())
            return
        }
        let token = pdfOutlineLoadToken
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let report = PDFDigitalSignatureEngine.verifyDocument(pdfData: data)
            Task { @MainActor [weak self] in
                guard let self, self.pdfOutlineLoadToken == token else { return }
                self.pdfSignatureReport = report
            }
        }
    }

    func trustPDFSignatureCertificate(_ derData: Data, label: String) {
        _ = PDFSignatureTrustStore.addTrustedCertificate(derData, customLabel: label)
        reverifyPDFSignatures()
    }

    func removeTrustedPDFRoot(fingerprint: String) {
        _ = PDFSignatureTrustStore.removeTrustedRoot(fingerprint: fingerprint)
        reverifyPDFSignatures()
    }

    func hasUnsavedPDFAnnotationsForSigning() -> Bool {
        guard let pdf = pdfDocument else { return false }
        return !strokes.isEmpty
            || !placedImages.isEmpty
            || !fills.isEmpty
            || !shapes.isEmpty
            || !textLabels.isEmpty
            || !pdf.textMarkups.isEmpty
            || !pdf.stickyNotes.isEmpty
            || !pdf.redactions.isEmpty
            || !pdf.formFields.isEmpty
    }

    /// Digitally signs the active PDF (incrementally preserving prior signatures unless `flattenAnnotationsFirst` is requested).
    func digitallySignCurrentPDF(
        request: PDFDigitalSignRequest,
        flattenAnnotationsFirst: Bool
    ) async throws -> Data {
        guard let pdf = pdfDocument, !pdf.pdfData.isEmpty else {
            throw PDFDigitalSignatureError.emptyPDF
        }
        let sourceData: Data
        if flattenAnnotationsFirst,
           let flattened = exportAdvancedPDFData(filter: .none, bakeRedactions: true, security: PDFSecurityOptions()) {
            sourceData = flattened
        } else {
            sourceData = pdf.pdfData
        }
        return try await PDFDSCKeyProviders.signPDF(pdfData: sourceData, request: request)
    }

    /// Replaces the open PDF's bytes with the newly signed PDF bytes, refreshes rendering, and immediately re-verifies.
    func applySignedPDFData(_ signedData: Data, flattenedAnnotations: Bool) {
        guard var pdf = pdfDocument else { return }
        pdf.pdfData = signedData
        if flattenedAnnotations {
            strokes = []
            placedImages = []
            fills = []
            shapes = []
            textLabels = []
            pdf.textMarkups = []
            pdf.stickyNotes = []
            pdf.redactions = []
            pdf.formFields = []
            spatialGrid.rebuild(with: [])
            history.clear()
            updateUndoRedo()
        }
        pdfDocument = pdf
        isPDFSignatureBannerDismissed = false
        rebuildPDFCache()
        pdfRenderRevision &+= 1
        if let bid = currentBoardId, let idx = boards.firstIndex(where: { $0.id == bid }) {
            boards[idx].isUnimported = false
            boards[idx].linkedPDFPath = nil
            boards[idx].modified = Date()
            saveBoards()
            invalidateThumbnail(for: bid)
        }
        scheduleAutoSave()
    }

    func unlockPendingPDF(with password: String) {
        guard let locked = pendingLockedPDFData else { return }
        guard let unlocked = PDFFormAndSecurityEngine.unlockPDF(locked, password: password) else {
            pdfUnlockError = "Incorrect password. Please try again."
            return
        }
        let name = pendingLockedPDFName
        let folderId = pendingLockedPDFFolderId
        let wasDoubleClick = pendingLockedPDFIsDoubleClick
        let sourceURL = pendingLockedPDFSourceURL
        pendingLockedPDFData = nil
        pendingLockedPDFName = nil
        pendingLockedPDFFolderId = nil
        pendingLockedPDFIsDoubleClick = false
        pendingLockedPDFSourceURL = nil
        pdfUnlockError = nil
        let lockedHash = BoardStore.sha256Hex(locked)
        if wasDoubleClick {
            _ = openDoubleClickedPDFData(
                unlocked,
                suggestedName: name,
                sourceURL: sourceURL,
                sourceContentHash: lockedHash
            )
            return
        }
        // Open unlocked copy directly as a normal local PDF Tissue (deduplicating against original locked hash)
        _ = importPDFFile(data: unlocked, suggestedName: name, folderId: folderId, sourceContentHash: lockedHash)
    }

    func cancelPendingPDFUnlock() {
        let wasDoubleClick = pendingLockedPDFIsDoubleClick
        pendingLockedPDFData = nil
        pendingLockedPDFName = nil
        pendingLockedPDFFolderId = nil
        pendingLockedPDFIsDoubleClick = false
        pendingLockedPDFSourceURL = nil
        pdfUnlockError = nil
        if wasDoubleClick && isExternalFileSession && !hasOpenDocument {
            _ = onRequestCloseExternalSession?()
        }
    }

    // Phase 5: Advanced Export (Filters + Redaction Baking + Security) & Print

    func exportAdvancedPDFData(
        filter: PDFExportFilter = .none,
        bakeRedactions: Bool = true,
        security: PDFSecurityOptions = PDFSecurityOptions()
    ) -> Data? {
        guard let pdf = pdfDocument else { return nil }
        let base = StrokeRenderer.annotatedPDFData(
            pdfDocument: pdf,
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            shapes: shapes,
            textLabels: textLabels,
            penPresets: penSettings.lightPresets,
            sharpiePresets: sharpieSettings.lightPresets,
            highlighterPresets: highlighterSettings.lightPresets,
            fillPresets: fillSettings.lightPresets,
            shapePresets: shapeSettings.lightPresets,
            textPresets: textSettings.lightPresets
        )
        guard var data = base else { return nil }
        if !pdf.formFields.isEmpty || pdf.metadata != nil {
            if let withForms = PDFFormAndSecurityEngine.applyFormFieldsAndMetadata(
                to: data,
                formFields: pdf.formFields,
                metadata: pdf.metadata,
                security: nil
            ) {
                data = withForms
            }
        }
        if filter != .none || (bakeRedactions && !pdf.redactions.isEmpty) {
            if let filtered = PDFExportFilterEngine.processPDFData(
                data,
                filter: filter,
                redactions: pdf.redactions,
                bakeRedactions: bakeRedactions
            ) {
                data = filtered
            }
        }
        if security.isEnabled {
            if let encrypted = PDFExportFilterEngine.applySecurity(security, to: data) {
                data = encrypted
            }
        }
        return data
    }

    func printCurrentPDF() {
        guard let data = exportAdvancedPDFData(filter: .none, bakeRedactions: true) else {
            reportError("Nothing to print.")
            return
        }
        let jobName = hasOpenDocument ? activeDisplayTitle : "Whiteboard PDF"
        _ = PDFPrintManager.printPDF(data: data, jobName: jobName)
    }

    private func findExistingPDFBoardIndex(matchingHash primaryHash: String, fallbackDataHash: String) -> Int? {
        if let direct = boards.firstIndex(where: { meta in
            guard let existing = meta.sourcePDFHash else { return false }
            return existing == primaryHash || existing == fallbackDataHash
        }) {
            return direct
        }

        // Lazily backfill legacy PDF boards created before `sourcePDFHash` was stored in boards.json
        var backfilledAny = false
        var matchedIdx: Int? = nil
        for i in boards.indices where boards[i].sourcePDFHash == nil && (boards[i].pdfPageCount ?? 0) > 0 {
            if let storedHash = store.storedPDFHash(forBoardId: boards[i].id) {
                boards[i].sourcePDFHash = storedHash
                backfilledAny = true
                if storedHash == primaryHash || storedHash == fallbackDataHash {
                    matchedIdx = i
                    break
                }
            }
        }
        if backfilledAny {
            saveBoards()
        }
        return matchedIdx
    }

    /// Opens a PDF file (fast metadata-only page size extraction) and saves it directly into the
    /// local board store as a normal Tissue in **All Tissues** and **Recents**.
    /// Deduplicates by SHA-256 content hash so opening the same PDF repeatedly reuses its existing Tissue
    /// (preserving all annotations, bookmarks, and notes) instead of creating duplicates.
    @discardableResult
    func importPDFFile(
        data: Data,
        suggestedName: String? = nil,
        folderId: String? = nil,
        sourceContentHash: String? = nil
    ) -> Bool {
        if isEditingText { commitTextEditing() }
        if PDFFormAndSecurityEngine.isPasswordProtected(data) {
            pendingLockedPDFData = data
            pendingLockedPDFName = suggestedName
            pendingLockedPDFFolderId = folderId
            pdfUnlockError = nil
            return false
        }
        guard let pageSizes = PDFCanvasCache.extractPageSizes(from: data), !pageSizes.isEmpty else {
            reportError("Could not read PDF document. The file may be encrypted, empty, or corrupted.")
            return false
        }

        flushAutoSave()

        let dataHash = BoardStore.sha256Hex(data)
        let contentHash = sourceContentHash ?? dataHash

        if let existingIdx = findExistingPDFBoardIndex(matchingHash: contentHash, fallbackDataHash: dataHash) {
            let existingId = boards[existingIdx].id
            boards[existingIdx].modified = Date()
            if boards[existingIdx].sourcePDFHash == nil {
                boards[existingIdx].sourcePDFHash = contentHash
            }
            if let fid = folderId,
               let fIdx = folders.firstIndex(where: { $0.id == fid }),
               !folders[fIdx].boardIds.contains(existingId) {
                folders[fIdx].boardIds.insert(existingId, at: 0)
            }
            saveBoards()
            if currentBoardId != existingId || pdfDocument == nil {
                loadBoard(id: existingId)
            } else {
                addRecent(store.boardURL(for: existingId))
            }
            showWelcome = false
            return true
        }

        let rawBase = (suggestedName ?? "Imported PDF")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let base = rawBase.isEmpty ? "Imported PDF" : rawBase
        let existingNames = Set(boards.map(\.name))
        var candidate = base
        var n = 2
        while existingNames.contains(candidate) {
            candidate = "\(base) \(n)"
            n += 1
        }

        let pdfDoc = PDFCanvasDocument(
            pdfData: data,
            pageSizes: pageSizes,
            pageGap: 24.0,
            scrollMode: appSettings.defaultPDFScrollMode,
            appearance: appSettings.defaultPDFAppearance
        )

        let id = String(UUID().uuidString.prefix(8).lowercased())
        let meta = BoardMeta(
            id: id,
            name: candidate,
            created: Date(),
            modified: Date(),
            pdfPageCount: pdfDoc.pageCount,
            isUnimported: false,
            linkedPDFPath: nil,
            sourcePDFHash: contentHash
        )
        boards.insert(meta, at: 0)
        if let fid = folderId, let idx = folders.firstIndex(where: { $0.id == fid }) {
            folders[idx].boardIds.insert(id, at: 0)
        }
        saveBoards()

        pendingExternalFile = nil
        workspaceViewKey = meta.id
        currentBoardId = meta.id
        openFileURL = store.boardURL(for: meta.id)
        resetCanvasState()
        pdfDocument = pdfDoc
        rebuildPDFCache()
        currentPDFPageIndex = 0
        applyUniversalPDFDefaultsOnOpen()

        let persisted = SaveData(
            strokes: [],
            placedImages: [],
            fills: [],
            scenes: [],
            shapes: [],
            textLabels: [],
            pdfDocument: pdfDoc
        )
        do {
            try store.saveBoardSync(id: meta.id, saveData: persisted)
        } catch {
            reportError(error.localizedDescription)
        }
        invalidateThumbnail(for: meta.id)

        selectedTabbedTrashId = nil
        showWelcome = false
        updateUndoRedo()
        return true
    }

    /// Opens an external PDF file and saves a full local copy into the library as a normal Tissue
    /// so it immediately appears in **All Tissues** and **Recents**.
    @discardableResult
    func importPDFFile(url: URL, folderId: String? = nil) -> Bool {
        let shouldStop = url.startAccessingSecurityScopedResource()
        defer { if shouldStop { url.stopAccessingSecurityScopedResource() } }

        do {
            let data = try Data(contentsOf: url, options: .mappedIfSafe)
            let name = url.deletingPathExtension().lastPathComponent
            return importPDFFile(
                data: data,
                suggestedName: name,
                folderId: folderId
            )
        } catch {
            reportError("Could not open PDF: \(error.localizedDescription)")
            return false
        }
    }

    // MARK: - First-Class Markdown Document Lifecycle

    /// Creates a brand-new Markdown document board in-app and opens it in Split view.
    @discardableResult
    func createNewMarkdownBoard(folderId: String? = nil) -> String {
        if isEditingText { commitTextEditing() }
        flushAutoSave()

        let base = "Untitled Markdown"
        let existingNames = Set(boards.map(\.name))
        var candidate = base
        var n = 2
        while existingNames.contains(candidate) {
            candidate = "\(base) \(n)"
            n += 1
        }

        let starter = MarkdownDocumentEngine.defaultStarterTemplate
            .replacingOccurrences(of: "# Untitled Document", with: "# \(candidate)")
        let mdDoc = MarkdownDocument(
            source: starter,
            fileName: "\(candidate).md",
            viewMode: appSettings.defaultMarkdownViewMode,
            fontSize: 16.0,
            fontFamily: .sans,
            pageWidth: .comfortable,
            warmPaper: appSettings.isWarmPaper,
            bookmarks: []
        )

        let id = String(UUID().uuidString.prefix(8).lowercased())
        let now = Date()
        let meta = BoardMeta(
            id: id,
            name: candidate,
            created: now,
            modified: now,
            isMarkdown: true,
            markdownWordCount: MarkdownDocumentEngine.quickWordCount(starter),
            sourceMarkdownHash: MarkdownFileWatcher.contentHash(starter),
            linkedMarkdownPath: nil
        )
        boards.insert(meta, at: 0)
        if let fid = folderId, let idx = folders.firstIndex(where: { $0.id == fid }) {
            folders[idx].boardIds.insert(id, at: 0)
        }
        saveBoards()

        selectedTabbedTrashId = nil
        pendingExternalFile = nil
        workspaceViewKey = id
        currentBoardId = id
        openFileURL = store.boardURL(for: id)
        resetCanvasState()
        markdownDocument = mdDoc
        showMarkdownSidebar = true

        let persisted = SaveData(
            strokes: [],
            placedImages: [],
            fills: [],
            scenes: [],
            shapes: [],
            textLabels: [],
            pdfDocument: nil,
            markdownDocument: mdDoc
        )
        do {
            try store.saveBoardSync(id: id, saveData: persisted)
        } catch {
            reportError(error.localizedDescription)
        }
        invalidateThumbnail(for: id)
        addRecent(store.boardURL(for: id))
        showWelcome = false
        return id
    }

    /// Imports an external `.md` / `.markdown` file URL, links it for live disk reload & save-back,
    /// and opens it inside the Markdown Workspace.
    @discardableResult
    func importMarkdownFile(url: URL, folderId: String? = nil) -> Bool {
        let shouldStop = url.startAccessingSecurityScopedResource()
        defer { if shouldStop { url.stopAccessingSecurityScopedResource() } }

        guard let source = MarkdownFileWatcher.readText(at: url) else {
            reportError("Could not read Markdown file: \(url.lastPathComponent)")
            return false
        }
        let bookmark = MarkdownFileWatcher.createBookmark(for: url)
        let normalizedPath = url.standardizedFileURL.path

        // Deduplicate by linked file path if already in library
        if let existingIdx = boards.firstIndex(where: { $0.isMarkdown && $0.linkedMarkdownPath == normalizedPath }) {
            let existingId = boards[existingIdx].id
            boards[existingIdx].modified = Date()
            if let fid = folderId,
               let fIdx = folders.firstIndex(where: { $0.id == fid }),
               !folders[fIdx].boardIds.contains(existingId) {
                folders[fIdx].boardIds.insert(existingId, at: 0)
            }
            saveBoards()
            loadBoard(id: existingId)
            if var md = markdownDocument {
                md.linkedFilePath = normalizedPath
                if let bookmark { md.linkedBookmarkData = bookmark }
                if md.source != source {
                    md.source = source
                }
                markdownDocument = md
                markdownHasUnsavedDiskEdits = false
                markdownDiskConflictContent = nil
                scheduleAutoSave()
                startMarkdownFileWatcherIfLinked()
            }
            selectedTabbedTrashId = nil
            showWelcome = false
            return true
        }

        let suggestedName = url.deletingPathExtension().lastPathComponent
        return importMarkdownContent(
            source,
            suggestedName: suggestedName,
            linkedURL: url,
            bookmarkData: bookmark,
            folderId: folderId
        )
    }

    /// Imports raw Markdown content (optionally linked to an external file URL) into a new library board.
    @discardableResult
    func importMarkdownContent(
        _ source: String,
        suggestedName: String,
        linkedURL: URL? = nil,
        bookmarkData: Data? = nil,
        folderId: String? = nil
    ) -> Bool {
        if isEditingText { commitTextEditing() }
        flushAutoSave()

        let rawBase = suggestedName.trimmingCharacters(in: .whitespacesAndNewlines)
        let base = rawBase.isEmpty ? "Markdown Document" : rawBase
        let existingNames = Set(boards.map(\.name))
        var candidate = base
        var n = 2
        while existingNames.contains(candidate) {
            candidate = "\(base) \(n)"
            n += 1
        }

        let linkedPath = linkedURL?.standardizedFileURL.path
        let fileName = linkedURL?.lastPathComponent ?? "\(candidate).md"
        let mdDoc = MarkdownDocument(
            source: source,
            fileName: fileName,
            viewMode: appSettings.defaultMarkdownViewMode,
            fontSize: 16.0,
            fontFamily: .sans,
            pageWidth: .comfortable,
            warmPaper: appSettings.isWarmPaper,
            bookmarks: [],
            embeddedAssets: nil,
            linkedFilePath: linkedPath,
            linkedBookmarkData: bookmarkData
        )

        let id = String(UUID().uuidString.prefix(8).lowercased())
        let now = Date()
        let meta = BoardMeta(
            id: id,
            name: candidate,
            created: now,
            modified: now,
            isMarkdown: true,
            markdownWordCount: MarkdownDocumentEngine.quickWordCount(source),
            sourceMarkdownHash: MarkdownFileWatcher.contentHash(source),
            linkedMarkdownPath: linkedPath
        )
        boards.insert(meta, at: 0)
        if let fid = folderId, let idx = folders.firstIndex(where: { $0.id == fid }) {
            folders[idx].boardIds.insert(id, at: 0)
        }
        saveBoards()

        selectedTabbedTrashId = nil
        pendingExternalFile = nil
        workspaceViewKey = id
        currentBoardId = id
        openFileURL = store.boardURL(for: id)
        resetCanvasState()
        markdownDocument = mdDoc
        showMarkdownSidebar = true

        let persisted = SaveData(
            strokes: [],
            placedImages: [],
            fills: [],
            scenes: [],
            shapes: [],
            textLabels: [],
            pdfDocument: nil,
            markdownDocument: mdDoc
        )
        do {
            try store.saveBoardSync(id: id, saveData: persisted)
        } catch {
            reportError(error.localizedDescription)
        }
        invalidateThumbnail(for: id)
        addRecent(store.boardURL(for: id))
        startMarkdownFileWatcherIfLinked()
        showWelcome = false
        return true
    }

    private func cancelPendingMarkdownMetadataSync() {
        markdownMetadataSyncWorkItem?.cancel()
        markdownMetadataSyncWorkItem = nil
        pendingMarkdownMetadataBoardId = nil
        pendingMarkdownMetadataUpdateModified = false
    }

    private func syncMarkdownBoardMetadataNow(for boardId: String, updateModified: Bool) {
        guard currentBoardId == boardId,
              let doc = markdownDocument,
              let idx = boards.firstIndex(where: { $0.id == boardId }) else { return }
        boards[idx].isMarkdown = true
        boards[idx].markdownWordCount = MarkdownDocumentEngine.quickWordCount(doc.source)
        boards[idx].sourceMarkdownHash = MarkdownFileWatcher.contentHash(doc.source)
        boards[idx].linkedMarkdownPath = doc.linkedFilePath
        if updateModified {
            boards[idx].modified = Date()
        }
    }

    private func scheduleMarkdownMetadataSync(for boardId: String, updateModified: Bool) {
        markdownMetadataSyncWorkItem?.cancel()
        pendingMarkdownMetadataBoardId = boardId
        pendingMarkdownMetadataUpdateModified = pendingMarkdownMetadataUpdateModified || updateModified
        let shouldUpdateModified = pendingMarkdownMetadataUpdateModified
        let item = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.markdownMetadataSyncWorkItem = nil
            self.pendingMarkdownMetadataBoardId = nil
            self.pendingMarkdownMetadataUpdateModified = false
            self.syncMarkdownBoardMetadataNow(for: boardId, updateModified: shouldUpdateModified)
        }
        markdownMetadataSyncWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.30, execute: item)
    }

    func flushPendingMarkdownMetadataSync() {
        guard let boardId = pendingMarkdownMetadataBoardId else { return }
        let updateModified = pendingMarkdownMetadataUpdateModified
        cancelPendingMarkdownMetadataSync()
        syncMarkdownBoardMetadataNow(for: boardId, updateModified: updateModified)
    }

    func updateMarkdownDocument(
        _ transform: (inout MarkdownDocument) -> Void,
        markDiskDirty: Bool = false,
        isContentModification: Bool = true
    ) {
        guard var doc = markdownDocument else { return }
        let previousViewMode = doc.viewMode
        let previousSource = doc.source
        let previousLinkedPath = doc.linkedFilePath
        let previousBoardId = currentBoardId

        transform(&doc)
        markdownDocument = doc

        if markDiskDirty && doc.isLinkedToDisk && !markdownHasUnsavedDiskEdits {
            markdownHasUnsavedDiskEdits = true
        }

        scheduleAutoSave(isContentModification: isContentModification)

        let justPromoted = previousBoardId == nil && currentBoardId != nil
        let metadataChanged = isContentModification || doc.linkedFilePath != previousLinkedPath || doc.source != previousSource
        if doc.viewMode != previousViewMode {
            if !justPromoted, let id = currentBoardId, metadataChanged {
                cancelPendingMarkdownMetadataSync()
                syncMarkdownBoardMetadataNow(for: id, updateModified: isContentModification)
            } else {
                flushPendingMarkdownMetadataSync()
            }
        } else if !justPromoted, let id = currentBoardId, metadataChanged {
            scheduleMarkdownMetadataSync(for: id, updateModified: isContentModification)
        }
    }

    func startMarkdownFileWatcherIfLinked() {
        markdownWatcher.stop()
        guard let doc = markdownDocument, doc.isLinkedToDisk else { return }

        // If the external file changed while Tissue Box was closed and we have no local unsaved edits, sync immediately
        if !markdownHasUnsavedDiskEdits,
           let diskText = MarkdownFileWatcher.readLinkedText(
               bookmarkData: doc.linkedBookmarkData,
               filePath: doc.linkedFilePath
           ),
           diskText != doc.source {
            var updated = doc
            updated.source = diskText
            markdownDocument = updated
            scheduleAutoSave(isContentModification: false)
        }

        let baseline = markdownDocument?.source ?? doc.source
        markdownWatcher.startWatching(
            bookmarkData: doc.linkedBookmarkData,
            filePath: doc.linkedFilePath,
            initialContent: baseline
        ) { [weak self] newDiskText in
            guard let self, var current = self.markdownDocument else { return }
            guard newDiskText != current.source else { return }
            if self.markdownHasUnsavedDiskEdits {
                self.markdownDiskConflictContent = newDiskText
            } else {
                current.source = newDiskText
                self.markdownDocument = current
                self.markdownDiskConflictContent = nil
                self.scheduleAutoSave(isContentModification: false)
                self.showMarkdownToast("Reloaded from disk")
            }
        }
    }

    func stopMarkdownFileWatcher() {
        markdownWatcher.stop()
    }

    @discardableResult
    func saveMarkdownToDisk() -> Bool {
        guard let doc = markdownDocument, doc.isLinkedToDisk else { return false }
        if markdownHasUnsavedDiskEdits && currentBoardId == nil && pendingExternalFile != nil {
            promotePendingExternalFileToLibrary()
        }
        do {
            _ = try MarkdownFileWatcher.writeLinkedText(
                doc.source,
                bookmarkData: doc.linkedBookmarkData,
                filePath: doc.linkedFilePath
            )
            markdownWatcher.recordSelfWrite(content: doc.source)
            markdownHasUnsavedDiskEdits = false
            markdownDiskConflictContent = nil
            flushPendingMarkdownMetadataSync()
            flushAutoSave()
            showMarkdownToast("Saved to disk")
            return true
        } catch {
            reportError(error.localizedDescription)
            return false
        }
    }

    func linkMarkdownToURL(_ url: URL) {
        let shouldStop = url.startAccessingSecurityScopedResource()
        let bookmark = MarkdownFileWatcher.createBookmark(for: url)
        if shouldStop { url.stopAccessingSecurityScopedResource() }
        let path = url.standardizedFileURL.path
        updateMarkdownDocument({ doc in
            doc.linkedFilePath = path
            doc.linkedBookmarkData = bookmark
            doc.fileName = url.lastPathComponent
        }, markDiskDirty: false, isContentModification: true)
        markdownHasUnsavedDiskEdits = false
        markdownDiskConflictContent = nil
        flushAutoSave()
        startMarkdownFileWatcherIfLinked()
        showMarkdownToast("Saved & linked to \(url.lastPathComponent)")
    }

    func resolveMarkdownConflictReload() {
        guard let incoming = markdownDiskConflictContent else { return }
        markdownDiskConflictContent = nil
        markdownHasUnsavedDiskEdits = false
        updateMarkdownDocument({ $0.source = incoming }, markDiskDirty: false, isContentModification: false)
        markdownWatcher.acknowledgeDiskState(content: incoming)
        showMarkdownToast("Reloaded from disk")
    }

    func resolveMarkdownConflictKeepMine() {
        if let incoming = markdownDiskConflictContent {
            markdownWatcher.acknowledgeDiskState(content: incoming)
        }
        markdownDiskConflictContent = nil
    }

    func showMarkdownToast(_ message: String) {
        markdownToastWorkItem?.cancel()
        markdownStatusToast = message
        let work = DispatchWorkItem { [weak self] in
            self?.markdownStatusToast = nil
        }
        markdownToastWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.4, execute: work)
    }

    func openMarkdownSearch() {
        guard isMarkdownMode else { return }
        showMarkdownSearch = true
        markdownSearchFocusTrigger &+= 1
    }

    func markdownSourceData(forBoardId id: String) -> Data? {
        guard let save = saveData(forBoardId: id), let md = save.markdownDocument else { return nil }
        return Data(md.source.utf8)
    }

    func markdownExportHTMLAndBaseURL(forBoardId id: String, forPrint: Bool = false) -> (html: String, baseURL: URL?)? {
        guard let save = saveData(forBoardId: id), let md = save.markdownDocument else { return nil }
        let title = boards.first(where: { $0.id == id })?.name ?? "Markdown Document"
        let baseURL = md.linkedFilePath.flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0).deletingLastPathComponent() }
        let options = MarkdownRenderOptions(
            isDarkMode: forPrint ? false : appSettings.isDarkMode,
            warmPaper: forPrint ? false : md.warmPaper,
            fontSize: md.fontSize,
            fontFamily: md.fontFamily,
            pageWidth: forPrint ? .comfortable : md.pageWidth,
            baseDirectoryURL: baseURL,
            embeddedAssets: md.embeddedAssets,
            interactive: false,
            title: title
        )
        let built = MarkdownDocumentEngine.buildHTMLDocument(source: md.source, options: options)
        return (built.html, baseURL)
    }

    func markdownHTMLData(forBoardId id: String) -> Data? {
        guard let (html, _) = markdownExportHTMLAndBaseURL(forBoardId: id, forPrint: false) else { return nil }
        return html.data(using: .utf8)
    }

    // MARK: - Save / Load / Export

    /// Normalizes a `PDFCanvasDocument` for portable `.wb` export so the complete PDF bytes are
    /// always embedded inside the archive with no local-path links.
    private static func portablePDFDocument(_ pdf: PDFCanvasDocument?) -> PDFCanvasDocument? {
        guard var pdf else { return nil }
        if pdf.pdfData.isEmpty, (pdf.linkedBookmarkData != nil || pdf.linkedFilePath != nil) {
            if let loaded = BoardStore.readLinkedPDFData(
                bookmarkData: pdf.linkedBookmarkData,
                filePath: pdf.linkedFilePath
            ) {
                pdf.pdfData = loaded
            }
        }
        pdf.linkedFilePath = nil
        pdf.linkedBookmarkData = nil
        return pdf
    }

    /// Lossless, image-optimized binary `.wb` v2 export payload (`TBWB`, single-file portable).
    func saveData() -> Data? {
        if isEditingText { commitTextEditing() }
        let data = SaveData(
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            scenes: scenes,
            shapes: shapes,
            textLabels: textLabels,
            pdfDocument: Self.portablePDFDocument(pdfDocument),
            markdownDocument: markdownDocument
        )
        return try? WBBinaryCodec.encode(data)
    }

    /// Decodes a `.wb` file payload (TBWB v2 binary, legacy portable JSON, or internal binary plist).
    static func decodeWBData(_ data: Data) throws -> SaveData {
        if WBBinaryCodec.isBinaryWB(data) {
            return try WBBinaryCodec.decode(data)
        }
        do {
            return try JSONDecoder().decode(SaveData.self, from: data)
        } catch let jsonError {
            if let plistSave = try? PropertyListDecoder().decode(SaveData.self, from: data) {
                return plistSave
            }
            throw jsonError
        }
    }

    func loadData(_ data: Data) {
        if isEditingText { cancelTextEditing() }
        do {
            let save = try Self.decodeWBData(data)
            saveState()
            strokes = save.strokes
            placedImages = save.placedImages
            fills = save.fills
            shapes = save.shapes
            textLabels = save.textLabels
            scenes = save.scenes
            pdfDocument = save.pdfDocument
            if var md = save.markdownDocument {
                md.viewMode = appSettings.defaultMarkdownViewMode
                markdownDocument = md
            } else {
                markdownDocument = nil
            }
            rebuildPDFCache()
            if markdownDocument != nil {
                startMarkdownFileWatcherIfLinked()
            } else {
                stopMarkdownFileWatcher()
            }
            currentPDFPageIndex = 0
            activeSceneId = nil
            imageCache.removeAll()
            migratePresetIndices()
            spatialGrid.rebuild(with: strokes)
            if pdfDocument != nil {
                applyUniversalPDFDefaultsOnOpen()
            } else {
                needsRecenter = true
            }
            updateUndoRedo()
            if currentBoardId != nil {
                scheduleAutoSave()
            }
        } catch {
            reportError("Failed to open file: \(error.localizedDescription)")
        }
    }

    /// Imports an external `.wb` file into a new Tissue in the library and opens it on the canvas.
    @discardableResult
    func importWBFile(
        data: Data,
        suggestedName: String? = nil,
        folderId: String? = nil,
        sourceURL: URL? = nil
    ) -> Bool {
        if isEditingText { commitTextEditing() }
        do {
            let save = try Self.decodeWBData(data)
            flushAutoSave()

            let rawBase = (suggestedName ?? "Imported Board")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let base = rawBase.isEmpty ? "Imported Board" : rawBase
            let existingNames = Set(boards.map(\.name))
            var candidate = base
            var n = 2
            while existingNames.contains(candidate) {
                candidate = "\(base) \(n)"
                n += 1
            }

            let id = String(UUID().uuidString.prefix(8).lowercased())
            let importedPDFHash: String? = {
                guard let pdf = save.pdfDocument, !pdf.pdfData.isEmpty else { return nil }
                return BoardStore.sha256Hex(pdf.pdfData)
            }()
            let importedMD = save.markdownDocument
            let wbHash = BoardStore.sha256Hex(data)
            let meta = BoardMeta(
                id: id,
                name: candidate,
                created: Date(),
                modified: Date(),
                pdfPageCount: save.pdfDocument?.pageCount,
                sourcePDFHash: importedPDFHash,
                isMarkdown: importedMD != nil,
                markdownWordCount: importedMD.map { MarkdownDocumentEngine.quickWordCount($0.source) },
                sourceMarkdownHash: importedMD.map { MarkdownFileWatcher.contentHash($0.source) },
                linkedMarkdownPath: importedMD?.linkedFilePath,
                sourceWBHash: wbHash,
                linkedWBPath: sourceURL?.standardizedFileURL.path
            )
            boards.insert(meta, at: 0)
            if let fid = folderId, let idx = folders.firstIndex(where: { $0.id == fid }) {
                folders[idx].boardIds.insert(id, at: 0)
            }
            saveBoards()

            pendingExternalFile = nil
            workspaceViewKey = meta.id
            currentBoardId = meta.id
            openFileURL = store.boardURL(for: meta.id)
            resetCanvasState()
            strokes = save.strokes
            placedImages = save.placedImages
            fills = save.fills
            shapes = save.shapes
            textLabels = save.textLabels
            scenes = save.scenes
            pdfDocument = save.pdfDocument
            if var md = save.markdownDocument {
                md.viewMode = appSettings.defaultMarkdownViewMode
                markdownDocument = md
            } else {
                markdownDocument = nil
            }
            rebuildPDFCache()
            if markdownDocument != nil {
                showMarkdownSidebar = true
                startMarkdownFileWatcherIfLinked()
            } else {
                stopMarkdownFileWatcher()
            }
            currentPDFPageIndex = 0
            activeSceneId = save.scenes.first?.id
            migratePresetIndices()
            spatialGrid.rebuild(with: strokes)

            let persisted = SaveData(
                strokes: strokes,
                placedImages: placedImages,
                fills: fills,
                scenes: scenes,
                shapes: shapes,
                textLabels: textLabels,
                pdfDocument: pdfDocument,
                markdownDocument: markdownDocument
            )
            try store.saveBoardSync(id: meta.id, saveData: persisted)
            invalidateThumbnail(for: meta.id)

            selectedTabbedTrashId = nil
            showWelcome = false
            if pdfDocument != nil {
                applyUniversalPDFDefaultsOnOpen()
            } else {
                needsRecenter = true
            }
            updateUndoRedo()
            return true
        } catch {
            reportError("Failed to open .wb file: \(error.localizedDescription)")
            return false
        }
    }

    /// Opens a `.wb` file, `.pdf` file, `.md`/`.markdown` file, or image from an external file URL (Finder, Open dialog, drag & drop).
    func openExternalFile(url: URL, folderId: String? = nil) {
        selectedTabbedTrashId = nil
        let ext = url.pathExtension.lowercased()
        if ext == "pdf" || UTType(filenameExtension: ext)?.conforms(to: .pdf) == true {
            _ = importPDFFile(url: url, folderId: folderId)
            return
        }
        if ext == "md" || ext == "markdown" {
            _ = importMarkdownFile(url: url, folderId: folderId)
            return
        }

        let shouldStop = url.startAccessingSecurityScopedResource()
        defer { if shouldStop { url.stopAccessingSecurityScopedResource() } }

        if ext != "wb",
           let utType = UTType(filenameExtension: ext),
           utType.conforms(to: .image) {
            if !showWelcome && !isMarkdownMode {
                addImage(url: url)
            }
            return
        }

        do {
            let data = try Data(contentsOf: url, options: .mappedIfSafe)
            let name = url.deletingPathExtension().lastPathComponent
            _ = importWBFile(data: data, suggestedName: name, folderId: folderId, sourceURL: url)
        } catch {
            reportError("Could not open file: \(error.localizedDescription)")
        }
    }

    private func findExistingWBBoardIndex(linkedPath: String?, contentHash: String) -> Int? {
        if let linkedPath, !linkedPath.isEmpty,
           let byPath = boards.firstIndex(where: { $0.linkedWBPath == linkedPath }) {
            return byPath
        }
        if let byHash = boards.firstIndex(where: { $0.sourceWBHash == contentHash }) {
            return byHash
        }
        return nil
    }

    /// Opens a file launched via Finder / OS double-click (`.wb`, `.pdf`, `.md`/`.markdown`) in a standalone
    /// external-file session without automatically adding it to the Tissue Box library or Recents.
    /// If the file is already present in Tissue Box, opens the existing library board in standalone mode and updates Recents.
    /// Otherwise opens it transiently and promotes it into the library + Recents only when modified.
    @discardableResult
    func openDoubleClickedExternalFile(url: URL) -> Bool {
        selectedTabbedTrashId = nil
        isExternalFileSession = true
        isTabbedModeActive = false

        // If the user double-clicked a managed `.wb` stored inside Tissue Box's library directory, open it directly
        if isManagedLibraryURL(url) {
            let boardId = url.deletingPathExtension().lastPathComponent
            loadBoard(id: boardId)
            showWelcome = false
            return true
        }

        let ext = url.pathExtension.lowercased()
        if ext == "pdf" || UTType(filenameExtension: ext)?.conforms(to: .pdf) == true {
            let shouldStop = url.startAccessingSecurityScopedResource()
            defer { if shouldStop { url.stopAccessingSecurityScopedResource() } }
            do {
                let data = try Data(contentsOf: url, options: .mappedIfSafe)
                let name = url.deletingPathExtension().lastPathComponent
                return openDoubleClickedPDFData(data, suggestedName: name, sourceURL: url)
            } catch {
                reportError("Could not open PDF: \(error.localizedDescription)")
                return false
            }
        }

        if ext == "md" || ext == "markdown" {
            return openDoubleClickedMarkdownURL(url)
        }

        let shouldStop = url.startAccessingSecurityScopedResource()
        defer { if shouldStop { url.stopAccessingSecurityScopedResource() } }

        if ext != "wb",
           let utType = UTType(filenameExtension: ext),
           utType.conforms(to: .image) {
            if !showWelcome && !isMarkdownMode {
                addImage(url: url)
                return true
            }
            return false
        }

        return openDoubleClickedWBURL(url)
    }

    @discardableResult
    func openDoubleClickedPDFData(
        _ data: Data,
        suggestedName: String? = nil,
        sourceURL: URL? = nil,
        sourceContentHash: String? = nil
    ) -> Bool {
        if isEditingText { commitTextEditing() }
        if PDFFormAndSecurityEngine.isPasswordProtected(data) {
            isExternalFileSession = true
            isTabbedModeActive = false
            pendingLockedPDFData = data
            pendingLockedPDFName = suggestedName
            pendingLockedPDFFolderId = nil
            pendingLockedPDFIsDoubleClick = true
            pendingLockedPDFSourceURL = sourceURL
            pdfUnlockError = nil
            showWelcome = false
            return false
        }
        guard let pageSizes = PDFCanvasCache.extractPageSizes(from: data), !pageSizes.isEmpty else {
            reportError("Could not read PDF document. The file may be encrypted, empty, or corrupted.")
            return false
        }

        flushLastLocations()
        flushAutoSave()

        isExternalFileSession = true
        isTabbedModeActive = false

        let dataHash = BoardStore.sha256Hex(data)
        let contentHash = sourceContentHash ?? dataHash

        // If already in Tissue Box, reuse the existing board in this standalone window and update Recents
        if let existingIdx = findExistingPDFBoardIndex(matchingHash: contentHash, fallbackDataHash: dataHash) {
            let existingId = boards[existingIdx].id
            boards[existingIdx].modified = Date()
            if boards[existingIdx].sourcePDFHash == nil {
                boards[existingIdx].sourcePDFHash = contentHash
            }
            saveBoards()
            if currentBoardId != existingId || pdfDocument == nil {
                loadBoard(id: existingId)
            } else {
                addRecent(store.boardURL(for: existingId))
            }
            selectedTabbedTrashId = nil
            showWelcome = false
            return true
        }

        let rawBase = (suggestedName ?? "PDF Document").trimmingCharacters(in: .whitespacesAndNewlines)
        let displayName = rawBase.isEmpty ? "PDF Document" : rawBase
        let locationKey = "ext:pdf:\(contentHash)"

        let pdfDoc = PDFCanvasDocument(
            pdfData: data,
            pageSizes: pageSizes,
            pageGap: 24.0,
            scrollMode: appSettings.defaultPDFScrollMode,
            appearance: appSettings.defaultPDFAppearance
        )

        currentBoardId = nil
        openFileURL = nil
        resetCanvasState()
        pdfDocument = pdfDoc
        rebuildPDFCache()
        applyUniversalPDFDefaultsOnOpen()
        if let saved = fileLocationStore.location(for: locationKey), saved.kind == .pdf {
            currentPDFPageIndex = pdfDoc.clampedPageIndex(saved.pageIndex ?? 0)
            if let savedZoom = saved.zoomMode {
                pdfZoomMode = savedZoom
            }
            pendingInitialPDFLocation = saved
        } else {
            currentPDFPageIndex = 0
            pendingInitialPDFLocation = nil
        }
        pendingExternalFile = PendingExternalFileInfo(
            kind: .pdf,
            displayName: displayName,
            locationKey: locationKey,
            sourceURL: sourceURL,
            sourceContentHash: contentHash
        )
        workspaceViewKey = locationKey
        selectedTabbedTrashId = nil
        showWelcome = false
        updateUndoRedo()
        return true
    }

    @discardableResult
    private func openDoubleClickedMarkdownURL(_ url: URL) -> Bool {
        let shouldStop = url.startAccessingSecurityScopedResource()
        defer { if shouldStop { url.stopAccessingSecurityScopedResource() } }

        guard let source = MarkdownFileWatcher.readText(at: url) else {
            reportError("Could not read Markdown file: \(url.lastPathComponent)")
            return false
        }
        let bookmark = MarkdownFileWatcher.createBookmark(for: url)
        let normalizedPath = url.standardizedFileURL.path
        let contentHash = MarkdownFileWatcher.contentHash(source)

        flushLastLocations()
        flushAutoSave()

        isExternalFileSession = true
        isTabbedModeActive = false

        // If already in Tissue Box, open the existing board in standalone mode and update Recents
        if let existingIdx = boards.firstIndex(where: { $0.isMarkdown && $0.linkedMarkdownPath == normalizedPath }) {
            let existingId = boards[existingIdx].id
            boards[existingIdx].modified = Date()
            saveBoards()
            loadBoard(id: existingId)
            if var md = markdownDocument {
                md.linkedFilePath = normalizedPath
                if let bookmark { md.linkedBookmarkData = bookmark }
                if md.source != source {
                    md.source = source
                }
                markdownDocument = md
                markdownHasUnsavedDiskEdits = false
                markdownDiskConflictContent = nil
                scheduleAutoSave(isContentModification: false)
                startMarkdownFileWatcherIfLinked()
            }
            selectedTabbedTrashId = nil
            showWelcome = false
            return true
        }

        let rawBase = url.deletingPathExtension().lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        let displayName = rawBase.isEmpty ? "Markdown Document" : rawBase
        let locationKey = "ext:md:\(BoardStore.sha256Hex(Data(normalizedPath.utf8)))"
        let mdDoc = MarkdownDocument(
            source: source,
            fileName: url.lastPathComponent,
            viewMode: appSettings.defaultMarkdownViewMode,
            fontSize: 16.0,
            fontFamily: .sans,
            pageWidth: .comfortable,
            warmPaper: appSettings.isWarmPaper,
            bookmarks: [],
            embeddedAssets: nil,
            linkedFilePath: normalizedPath,
            linkedBookmarkData: bookmark
        )

        currentBoardId = nil
        openFileURL = nil
        resetCanvasState()
        markdownDocument = mdDoc
        showMarkdownSidebar = true
        pendingExternalFile = PendingExternalFileInfo(
            kind: .markdown,
            displayName: displayName,
            locationKey: locationKey,
            sourceURL: url,
            sourceContentHash: contentHash
        )
        workspaceViewKey = locationKey
        startMarkdownFileWatcherIfLinked()
        selectedTabbedTrashId = nil
        showWelcome = false
        updateUndoRedo()
        return true
    }

    @discardableResult
    private func openDoubleClickedWBURL(_ url: URL) -> Bool {
        do {
            let data = try Data(contentsOf: url, options: .mappedIfSafe)
            let save = try Self.decodeWBData(data)
            let wbHash = BoardStore.sha256Hex(data)
            let normalizedPath = url.standardizedFileURL.path

            flushLastLocations()
            flushAutoSave()

            isExternalFileSession = true
            isTabbedModeActive = false

            // If already in Tissue Box, reuse the existing library board in standalone mode and update Recents
            if let existingIdx = findExistingWBBoardIndex(linkedPath: normalizedPath, contentHash: wbHash) {
                let existingId = boards[existingIdx].id
                loadBoard(id: existingId)
                selectedTabbedTrashId = nil
                showWelcome = false
                return true
            }

            let rawBase = url.deletingPathExtension().lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
            let displayName = rawBase.isEmpty ? "Board" : rawBase
            let locationKey = "ext:wb:\(wbHash)"

            currentBoardId = nil
            openFileURL = nil
            resetCanvasState()
            strokes = save.strokes
            placedImages = save.placedImages
            fills = save.fills
            shapes = save.shapes
            textLabels = save.textLabels
            scenes = save.scenes
            pdfDocument = save.pdfDocument
            if var md = save.markdownDocument {
                md.viewMode = appSettings.defaultMarkdownViewMode
                markdownDocument = md
            } else {
                markdownDocument = nil
            }
            rebuildPDFCache()
            if markdownDocument != nil {
                showMarkdownSidebar = true
                startMarkdownFileWatcherIfLinked()
            } else {
                stopMarkdownFileWatcher()
            }
            activeSceneId = save.scenes.first?.id
            migratePresetIndices()
            spatialGrid.rebuild(with: strokes)

            if let pdf = save.pdfDocument {
                applyUniversalPDFDefaultsOnOpen()
                if let saved = fileLocationStore.location(for: locationKey), saved.kind == .pdf {
                    currentPDFPageIndex = pdf.clampedPageIndex(saved.pageIndex ?? 0)
                    if let savedZoom = saved.zoomMode {
                        pdfZoomMode = savedZoom
                    }
                    pendingInitialPDFLocation = saved
                } else {
                    currentPDFPageIndex = 0
                    pendingInitialPDFLocation = nil
                }
            } else if save.markdownDocument == nil {
                if let saved = fileLocationStore.location(for: locationKey), saved.kind == .canvas {
                    pendingInitialCanvasLocation = saved
                    needsRecenter = false
                } else {
                    pendingInitialCanvasLocation = nil
                    needsRecenter = true
                }
            }

            pendingExternalFile = PendingExternalFileInfo(
                kind: .wb,
                displayName: displayName,
                locationKey: locationKey,
                sourceURL: url,
                sourceContentHash: wbHash
            )
            workspaceViewKey = locationKey
            selectedTabbedTrashId = nil
            showWelcome = false
            updateUndoRedo()
            return true
        } catch {
            reportError("Could not open file: \(error.localizedDescription)")
            return false
        }
    }

    /// Imports or places one or more dropped external files (from Finder, Files.app, or drag & drop).
    func handleDroppedFiles(
        _ payloads: [DroppedFilePayload],
        unsupportedCount: Int = 0,
        folderId: String? = nil,
        allowImages: Bool = false
    ) {
        isExternalFileDragTargeted = false
        defer {
            for payload in payloads {
                ExternalFileDrop.cleanupTemporaryCopyIfNeeded(payload)
            }
        }

        let docPayloads = payloads.filter { $0.kind == .wb || $0.kind == .pdf || $0.kind == .markdown }
        let imagePayloads = payloads.filter { $0.kind == .image }

        var handledDocs = 0
        for payload in docPayloads {
            guard let url = payload.url else { continue }
            selectedTabbedTrashId = nil
            switch payload.kind {
            case .pdf:
                if importPDFFile(url: url, folderId: folderId) {
                    handledDocs += 1
                }
            case .markdown:
                if payload.isTemporaryCopy {
                    if let source = MarkdownFileWatcher.readText(at: url) {
                        let suggested = url.deletingPathExtension().lastPathComponent
                        if importMarkdownContent(
                            source,
                            suggestedName: suggested,
                            linkedURL: nil,
                            bookmarkData: nil,
                            folderId: folderId
                        ) {
                            handledDocs += 1
                        }
                    } else {
                        reportError("Could not read Markdown file: \(url.lastPathComponent)")
                    }
                } else if importMarkdownFile(url: url, folderId: folderId) {
                    handledDocs += 1
                }
            case .wb:
                let shouldStop = url.startAccessingSecurityScopedResource()
                defer { if shouldStop { url.stopAccessingSecurityScopedResource() } }
                do {
                    let data = try Data(contentsOf: url, options: .mappedIfSafe)
                    let name = url.deletingPathExtension().lastPathComponent
                    if importWBFile(data: data, suggestedName: name, folderId: folderId, sourceURL: url) {
                        handledDocs += 1
                    }
                } catch {
                    reportError("Could not open file: \(error.localizedDescription)")
                }
            case .image:
                break
            }
        }

        var placedImages = 0
        if docPayloads.isEmpty && !imagePayloads.isEmpty {
            if allowImages && !showWelcome && !isMarkdownMode && selectedTabbedTrashId == nil {
                for (idx, payload) in imagePayloads.enumerated() {
                    if let data = payload.imageData {
                        addImage(data: data, staggerIndex: idx)
                        placedImages += 1
                    } else if let url = payload.url {
                        let shouldStop = url.startAccessingSecurityScopedResource()
                        defer { if shouldStop { url.stopAccessingSecurityScopedResource() } }
                        addImage(url: url, staggerIndex: idx)
                        placedImages += 1
                    }
                }
            } else {
                reportError("Open a Board or PDF canvas to drop images, or drop .wb, .pdf, or .md files to open.")
                return
            }
        }

        if unsupportedCount > 0 && handledDocs == 0 && placedImages == 0 && docPayloads.isEmpty {
            reportError("Unsupported file type. Drop .wb, .pdf, .md, or image files.")
        }
    }

    func migratePresetIndices() {
        let penCandidates = appSettings.isDarkMode ? penSettings.darkPresets : penSettings.lightPresets
        let sharpieCandidates = appSettings.isDarkMode ? sharpieSettings.darkPresets : sharpieSettings.lightPresets
        let highlighterCandidates = appSettings.isDarkMode ? highlighterSettings.darkPresets : highlighterSettings.lightPresets

        for i in strokes.indices where strokes[i].presetIndex == -1 && !strokes[i].isEraser {
            let s = strokes[i]
            let candidates = s.isHighlighter ? highlighterCandidates : (s.isSharpie ? sharpieCandidates : penCandidates)
            let tr = s.color.r, tg = s.color.g, tb = s.color.b
            var bestIdx = -1
            var bestDist = Double.infinity

            for (j, c) in candidates.enumerated() {
                let pc = CodableColor(c)
                let d = (tr - pc.r) * (tr - pc.r) + (tg - pc.g) * (tg - pc.g) + (tb - pc.b) * (tb - pc.b)
                if d < bestDist { bestDist = d; bestIdx = j }
            }
            if bestIdx >= 0 {
                strokes[i] = Stroke(
                    id: s.id,
                    points: s.points,
                    codableColor: s.color,
                    lineWidth: s.lineWidth,
                    isEraser: s.isEraser,
                    presetIndex: bestIdx,
                    isCatmullRom: s.isCatmullRom,
                    isSharpie: s.isSharpie,
                    isHighlighter: s.isHighlighter,
                    zOrder: s.zOrder
                )
            }
        }
    }

    func save() {
        // For managed library boards, persist via BoardStore so PDF blob deduplication is preserved.
        if let boardId = currentBoardId {
            pendingAutoSaveBoardId = boardId
            flushAutoSave(drainBackgroundQueue: true)
            return
        }
        guard let url = openFileURL else { return }
        let shouldStop = url.startAccessingSecurityScopedResource()
        defer { if shouldStop { url.stopAccessingSecurityScopedResource() } }
        guard let data = saveData() else {
            reportError("Failed to encode board data.")
            return
        }
        do {
            try data.write(to: url, options: .atomic)
        } catch {
            reportError("Failed to save file: \(error.localizedDescription)")
        }
    }

    // MARK: - Menu command helpers

    func openCmd() { pendingAction = .open }
    func closeBoard() {
        flushLastLocations()
        flushAutoSave()
        if isExternalFileSession {
            stopMarkdownFileWatcher()
            showPencilSqueezePalette = false
            if let closeExternal = onRequestCloseExternalSession, closeExternal() {
                return
            }
            #if os(iOS)
            isExternalFileSession = false
            pendingExternalFile = nil
            currentBoardId = nil
            showWelcome = true
            #endif
            return
        }
        if isDedicatedWindow {
            stopMarkdownFileWatcher()
            showPencilSqueezePalette = false
            if let closeDedicated = onRequestCloseDedicatedWindow, closeDedicated() {
                return
            }
            isDedicatedWindow = false
            showWelcome = true
            return
        }
        if isTabbedModeActive && !isTabbedSidebarVisible {
            setTabbedSidebarVisible(true)
            return
        }
        stopMarkdownFileWatcher()
        showPencilSqueezePalette = false
        if isTabbedModeActive {
            currentBoardId = nil
        }
        showWelcome = true
    }
    func exportPNG() { pendingAction = .export(.png) }
    func exportJPEG() { pendingAction = .export(.jpeg) }
    func exportPDF() { pendingAction = .export(.pdf) }

    func canvasBoundingRect(padding: CGFloat = 40) -> (size: CGSize, offset: CGPoint) {
        guard let box = GeometryEngine.boundingBox(of: strokes, images: placedImages, fills: fills, shapes: shapes, textLabels: textLabels, padding: padding) else {
            return (CGSize(width: 1000, height: 1000), .zero)
        }
        return (box.size, box.origin)
    }

    var exportIsDarkMode: Bool {
        appSettings.exportThemeMode == .alwaysLight ? false : appSettings.isDarkMode
    }

    var exportIsWarmPaper: Bool {
        appSettings.exportThemeMode == .alwaysLight ? false : (exportIsDarkMode ? false : appSettings.isWarmPaper)
    }

    var exportPenPresets: [Color] { exportIsDarkMode ? penSettings.darkPresets : penSettings.lightPresets }
    var exportSharpiePresets: [Color] { exportIsDarkMode ? sharpieSettings.darkPresets : sharpieSettings.lightPresets }
    var exportHighlighterPresets: [Color] { exportIsDarkMode ? highlighterSettings.darkPresets : highlighterSettings.lightPresets }
    var exportFillPresets: [Color] { exportIsDarkMode ? fillSettings.darkPresets : fillSettings.lightPresets }
    var exportShapePresets: [Color] { exportIsDarkMode ? shapeSettings.darkPresets : shapeSettings.lightPresets }
    var exportTextPresets: [Color] { exportIsDarkMode ? textSettings.darkPresets : textSettings.lightPresets }

    var activeScene: CanvasScene? {
        if let activeSceneId, let match = scenes.first(where: { $0.id == activeSceneId }) {
            return match
        }
        return scenes.first
    }

    func pngData(size: CGSize, offset: CGPoint = .zero, scale: CGFloat = 3) -> Data? {
        if let pdf = pdfDocument {
            return StrokeRenderer.renderPDFPageImageData(
                pdfDocument: pdf,
                pageIndex: currentPDFPageIndex,
                strokes: strokes,
                placedImages: placedImages,
                fills: fills,
                shapes: shapes,
                textLabels: textLabels,
                penPresets: penSettings.lightPresets,
                sharpiePresets: sharpieSettings.lightPresets,
                highlighterPresets: highlighterSettings.lightPresets,
                fillPresets: fillSettings.lightPresets,
                shapePresets: shapeSettings.lightPresets,
                textPresets: textSettings.lightPresets,
                scale: min(scale, 3),
                asJPEG: false
            )
        }
        return StrokeRenderer.pngData(
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            shapes: shapes,
            textLabels: textLabels,
            penPresets: exportPenPresets,
            sharpiePresets: exportSharpiePresets,
            highlighterPresets: exportHighlighterPresets,
            fillPresets: exportFillPresets,
            shapePresets: exportShapePresets,
            textPresets: exportTextPresets,
            isDarkMode: exportIsDarkMode,
            size: size,
            offset: offset,
            scale: scale
        )
    }

    func jpegData(size: CGSize, offset: CGPoint = .zero, scale: CGFloat = 3, quality: CGFloat = 0.92) -> Data? {
        if let pdf = pdfDocument {
            return StrokeRenderer.renderPDFPageImageData(
                pdfDocument: pdf,
                pageIndex: currentPDFPageIndex,
                strokes: strokes,
                placedImages: placedImages,
                fills: fills,
                shapes: shapes,
                textLabels: textLabels,
                penPresets: penSettings.lightPresets,
                sharpiePresets: sharpieSettings.lightPresets,
                highlighterPresets: highlighterSettings.lightPresets,
                fillPresets: fillSettings.lightPresets,
                shapePresets: shapeSettings.lightPresets,
                textPresets: textSettings.lightPresets,
                scale: min(scale, 3),
                asJPEG: true,
                quality: quality
            )
        }
        return StrokeRenderer.jpegData(
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            shapes: shapes,
            textLabels: textLabels,
            penPresets: exportPenPresets,
            sharpiePresets: exportSharpiePresets,
            highlighterPresets: exportHighlighterPresets,
            fillPresets: exportFillPresets,
            shapePresets: exportShapePresets,
            textPresets: exportTextPresets,
            isDarkMode: exportIsDarkMode,
            isWarmPaper: exportIsWarmPaper,
            size: size,
            offset: offset,
            scale: scale,
            quality: quality
        )
    }

    private func saveData(forBoardId id: String) -> SaveData? {
        if id == currentBoardId {
            if isEditingText { commitTextEditing() }
            return SaveData(
                strokes: strokes,
                placedImages: placedImages,
                fills: fills,
                scenes: scenes,
                shapes: shapes,
                textLabels: textLabels,
                pdfDocument: pdfDocument,
                markdownDocument: markdownDocument
            )
        }
        return store.loadBoardData(id: id)
    }

    func wbData(forBoardId id: String) -> Data? {
        guard var save = saveData(forBoardId: id) else { return nil }
        save.pdfDocument = Self.portablePDFDocument(save.pdfDocument)
        return try? WBBinaryCodec.encode(save)
    }

    func pngData(forBoardId id: String) -> Data? {
        guard let save = saveData(forBoardId: id) else { return nil }
        if let pdf = save.pdfDocument {
            return StrokeRenderer.renderPDFPageImageData(
                pdfDocument: pdf,
                pageIndex: 0,
                strokes: save.strokes,
                placedImages: save.placedImages,
                fills: save.fills,
                shapes: save.shapes,
                textLabels: save.textLabels,
                penPresets: penSettings.lightPresets,
                sharpiePresets: sharpieSettings.lightPresets,
                highlighterPresets: highlighterSettings.lightPresets,
                fillPresets: fillSettings.lightPresets,
                shapePresets: shapeSettings.lightPresets,
                textPresets: textSettings.lightPresets,
                scale: 2.0,
                asJPEG: false
            )
        }
        guard let box = GeometryEngine.boundingBox(of: save.strokes, images: save.placedImages, fills: save.fills, shapes: save.shapes, textLabels: save.textLabels, padding: 40) else {
            return nil
        }
        return StrokeRenderer.pngData(
            strokes: save.strokes,
            placedImages: save.placedImages,
            fills: save.fills,
            shapes: save.shapes,
            textLabels: save.textLabels,
            penPresets: exportPenPresets,
            sharpiePresets: exportSharpiePresets,
            highlighterPresets: exportHighlighterPresets,
            fillPresets: exportFillPresets,
            shapePresets: exportShapePresets,
            textPresets: exportTextPresets,
            isDarkMode: exportIsDarkMode,
            size: box.size,
            offset: box.origin,
            scale: 3
        )
    }

    func jpegData(forBoardId id: String, quality: CGFloat = 0.92) -> Data? {
        guard let save = saveData(forBoardId: id) else { return nil }
        if let pdf = save.pdfDocument {
            return StrokeRenderer.renderPDFPageImageData(
                pdfDocument: pdf,
                pageIndex: 0,
                strokes: save.strokes,
                placedImages: save.placedImages,
                fills: save.fills,
                shapes: save.shapes,
                textLabels: save.textLabels,
                penPresets: penSettings.lightPresets,
                sharpiePresets: sharpieSettings.lightPresets,
                highlighterPresets: highlighterSettings.lightPresets,
                fillPresets: fillSettings.lightPresets,
                shapePresets: shapeSettings.lightPresets,
                textPresets: textSettings.lightPresets,
                scale: 2.0,
                asJPEG: true,
                quality: quality
            )
        }
        guard let box = GeometryEngine.boundingBox(of: save.strokes, images: save.placedImages, fills: save.fills, shapes: save.shapes, textLabels: save.textLabels, padding: 40) else {
            return nil
        }
        return StrokeRenderer.jpegData(
            strokes: save.strokes,
            placedImages: save.placedImages,
            fills: save.fills,
            shapes: save.shapes,
            textLabels: save.textLabels,
            penPresets: exportPenPresets,
            sharpiePresets: exportSharpiePresets,
            highlighterPresets: exportHighlighterPresets,
            fillPresets: exportFillPresets,
            shapePresets: exportShapePresets,
            textPresets: exportTextPresets,
            isDarkMode: exportIsDarkMode,
            isWarmPaper: exportIsWarmPaper,
            size: box.size,
            offset: box.origin,
            scale: 3,
            quality: quality
        )
    }

    func pdfData(forBoardId id: String) -> Data? {
        guard let save = saveData(forBoardId: id) else { return nil }
        if let pdf = save.pdfDocument {
            return StrokeRenderer.annotatedPDFData(
                pdfDocument: pdf,
                strokes: save.strokes,
                placedImages: save.placedImages,
                fills: save.fills,
                shapes: save.shapes,
                textLabels: save.textLabels,
                penPresets: penSettings.lightPresets,
                sharpiePresets: sharpieSettings.lightPresets,
                highlighterPresets: highlighterSettings.lightPresets,
                fillPresets: fillSettings.lightPresets,
                shapePresets: shapeSettings.lightPresets,
                textPresets: textSettings.lightPresets
            )
        }
        guard let box = GeometryEngine.boundingBox(of: save.strokes, images: save.placedImages, fills: save.fills, shapes: save.shapes, textLabels: save.textLabels, padding: 40) else {
            return nil
        }
        return StrokeRenderer.pdfData(
            strokes: save.strokes,
            placedImages: save.placedImages,
            fills: save.fills,
            shapes: save.shapes,
            textLabels: save.textLabels,
            penPresets: exportPenPresets,
            sharpiePresets: exportSharpiePresets,
            highlighterPresets: exportHighlighterPresets,
            fillPresets: exportFillPresets,
            shapePresets: exportShapePresets,
            textPresets: exportTextPresets,
            isDarkMode: exportIsDarkMode,
            isWarmPaper: exportIsWarmPaper,
            size: box.size,
            offset: box.origin
        )
    }

    func scenesPDFData(forBoardId id: String) -> Data? {
        guard let save = saveData(forBoardId: id), !save.scenes.isEmpty else { return nil }
        return StrokeRenderer.renderScenesPDFData(
            scenes: save.scenes,
            strokes: save.strokes,
            placedImages: save.placedImages,
            fills: save.fills,
            shapes: save.shapes,
            textLabels: save.textLabels,
            penPresets: exportPenPresets,
            sharpiePresets: exportSharpiePresets,
            highlighterPresets: exportHighlighterPresets,
            fillPresets: exportFillPresets,
            shapePresets: exportShapePresets,
            textPresets: exportTextPresets,
            isDarkMode: exportIsDarkMode,
            isWarmPaper: exportIsWarmPaper
        )
    }

    func pdfData(size: CGSize, offset: CGPoint = .zero) -> Data? {
        if pdfDocument != nil {
            return exportAdvancedPDFData(filter: .none, bakeRedactions: true)
        }
        return StrokeRenderer.pdfData(
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            shapes: shapes,
            textLabels: textLabels,
            penPresets: exportPenPresets,
            sharpiePresets: exportSharpiePresets,
            highlighterPresets: exportHighlighterPresets,
            fillPresets: exportFillPresets,
            shapePresets: exportShapePresets,
            textPresets: exportTextPresets,
            isDarkMode: exportIsDarkMode,
            isWarmPaper: exportIsWarmPaper,
            size: size,
            offset: offset
        )
    }

    func scenesPDFData() -> Data? {
        StrokeRenderer.renderScenesPDFData(
            scenes: scenes,
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            shapes: shapes,
            textLabels: textLabels,
            penPresets: exportPenPresets,
            sharpiePresets: exportSharpiePresets,
            highlighterPresets: exportHighlighterPresets,
            fillPresets: exportFillPresets,
            shapePresets: exportShapePresets,
            textPresets: exportTextPresets,
            isDarkMode: exportIsDarkMode,
            isWarmPaper: exportIsWarmPaper
        )
    }

    func scenePDFData(for scene: CanvasScene) -> Data? {
        StrokeRenderer.renderScenesPDFData(
            scenes: [scene],
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            shapes: shapes,
            textLabels: textLabels,
            penPresets: exportPenPresets,
            sharpiePresets: exportSharpiePresets,
            highlighterPresets: exportHighlighterPresets,
            fillPresets: exportFillPresets,
            shapePresets: exportShapePresets,
            textPresets: exportTextPresets,
            isDarkMode: exportIsDarkMode,
            isWarmPaper: exportIsWarmPaper
        )
    }

    /// Returns a cached mini thumbnail for `scene`, lazily generating it on a background queue
    /// only when requested (never during active drawing).
    func sceneThumbnail(for scene: CanvasScene) -> PlatformImage? {
        let isDark = appSettings.isDarkMode
        let isWarm = appSettings.isWarmPaper
        let key = "\(scene.id.uuidString)_\(committedRevision)_\(isDark ? "d" : isWarm ? "w" : "l")_\(Int(scene.centerX))_\(Int(scene.centerY))_\(Int(scene.scale * 100))"
        if let cached = sceneThumbnailCache.object(forKey: key as NSString) {
            return cached
        }
        guard !inFlightSceneThumbnails.contains(key) else { return nil }
        inFlightSceneThumbnails.insert(key)

        let strokesCopy = strokes
        let imagesCopy = placedImages
        let fillsCopy = fills
        let shapesCopy = shapes
        let textsCopy = textLabels
        let pen = penPresets
        let sharpie = sharpiePresets
        let highlighter = highlighterPresets
        let fillP = fillPresets
        let shapeP = shapePresets
        let textP = textPresets

        thumbnailQueue.async { [weak self] in
            let rendered = StrokeRenderer.renderSceneThumbnail(
                scene: scene,
                strokes: strokesCopy,
                placedImages: imagesCopy,
                fills: fillsCopy,
                shapes: shapesCopy,
                textLabels: textsCopy,
                penPresets: pen,
                sharpiePresets: sharpie,
                highlighterPresets: highlighter,
                fillPresets: fillP,
                shapePresets: shapeP,
                textPresets: textP,
                isDarkMode: isDark,
                isWarmPaper: isWarm
            )
            DispatchQueue.main.async {
                guard let self else { return }
                self.inFlightSceneThumbnails.remove(key)
                if let rendered {
                    self.sceneThumbnailCache.setObject(
                        rendered,
                        forKey: key as NSString,
                        cost: BoundedImageCache.estimatedByteCost(of: rendered)
                    )
                    self.sceneThumbnailRevision &+= 1
                }
            }
        }
        return nil
    }

    // MARK: - Persistent Disk + Memory Async Thumbnails

    func thumbnail(for boardId: String, size: CGSize = CGSize(width: 240, height: 320)) -> PlatformImage? {
        let isDark = appSettings.isDarkMode
        let key = "\(boardId)|\(isDark ? 1 : 0)|\(Int(size.width))x\(Int(size.height))"
        if let cached = thumbnailCache.object(forKey: key as NSString) {
            return cached
        }
        guard !inFlightThumbnails.contains(key) else { return nil }
        inFlightThumbnails.insert(key)
        let expectedGen = thumbnailGenerations[boardId, default: 0]

        let penP = penPresets
        let sharpieP = sharpiePresets
        let highlighterP = highlighterPresets
        let fillP = fillPresets
        let shapeP = shapePresets
        let textP = textPresets
        let lightPenP = penSettings.lightPresets
        let lightSharpieP = sharpieSettings.lightPresets
        let lightHighlighterP = highlighterSettings.lightPresets
        let lightFillP = fillSettings.lightPresets
        let lightShapeP = shapeSettings.lightPresets
        let lightTextP = textSettings.lightPresets
        let inMemorySave: SaveData? = (boardId == currentBoardId)
            ? SaveData(strokes: strokes, placedImages: placedImages, fills: fills, shapes: shapes, textLabels: textLabels, pdfDocument: pdfDocument, markdownDocument: markdownDocument)
            : nil
        let boardStore = self.store
        let boardMeta = boards.first(where: { $0.id == boardId })
        let isPortraitDoc = (boardMeta?.pdfPageCount != nil) || (boardMeta?.isMarkdown == true)
        let boardTitle = boardMeta?.name ?? "Markdown"
        let renderSize = isPortraitDoc
            ? CGSize(width: 276, height: 372)
            : CGSize(width: 372, height: 372)
        let expectedAspect = renderSize.width / renderSize.height

        thumbnailQueue.async { [weak self] in
            var rendered: PlatformImage?

            // 1. Fast path: load pre-rendered PNG thumbnail directly from disk when its aspect matches
            if inMemorySave == nil,
               let diskData = boardStore.loadDiskThumbnail(for: boardId, isDark: isDark),
               let img = PlatformImage(data: diskData),
               img.size.width > 0, img.size.height > 0,
               abs((img.size.width / img.size.height) - expectedAspect) < 0.08 {
                rendered = img
            } else {
                // 2. Render from board data and persist PNG thumbnail to disk
                let save = inMemorySave ?? boardStore.loadBoardData(id: boardId)
                if let save, let md = save.markdownDocument {
                    let mdRenderSize = CGSize(width: 276, height: 372)
                    rendered = MarkdownDocumentEngine.renderThumbnail(
                        source: md.source,
                        title: boardTitle,
                        isDarkMode: isDark,
                        warmPaper: md.warmPaper,
                        size: mdRenderSize
                    )
                    if let rendered, let png = StrokeRenderer.encodeThumbnailPNG(rendered) {
                        boardStore.saveDiskThumbnail(for: boardId, isDark: isDark, pngData: png)
                    }
                } else if let save, let pdf = save.pdfDocument {
                    let pdfRenderSize = CGSize(width: 276, height: 372)
                    rendered = StrokeRenderer.renderPDFThumbnail(
                        pdfDocument: pdf,
                        strokes: save.strokes,
                        placedImages: save.placedImages,
                        fills: save.fills,
                        shapes: save.shapes,
                        textLabels: save.textLabels,
                        penPresets: lightPenP,
                        sharpiePresets: lightSharpieP,
                        highlighterPresets: lightHighlighterP,
                        fillPresets: lightFillP,
                        shapePresets: lightShapeP,
                        textPresets: lightTextP,
                        isDarkMode: isDark,
                        size: pdfRenderSize
                    )
                    if let rendered, let png = StrokeRenderer.encodeThumbnailPNG(rendered) {
                        boardStore.saveDiskThumbnail(for: boardId, isDark: isDark, pngData: png)
                    }
                } else if let save, (!save.strokes.isEmpty || !save.placedImages.isEmpty || !save.fills.isEmpty || !save.shapes.isEmpty || !save.textLabels.isEmpty) {
                    let canvasRenderSize = CGSize(width: 372, height: 372)
                    rendered = StrokeRenderer.renderThumbnail(
                        strokes: save.strokes,
                        placedImages: save.placedImages,
                        fills: save.fills,
                        shapes: save.shapes,
                        textLabels: save.textLabels,
                        penPresets: penP,
                        sharpiePresets: sharpieP,
                        highlighterPresets: highlighterP,
                        fillPresets: fillP,
                        shapePresets: shapeP,
                        textPresets: textP,
                        isDarkMode: isDark,
                        size: canvasRenderSize
                    )
                    if let rendered, let png = StrokeRenderer.encodeThumbnailPNG(rendered) {
                        boardStore.saveDiskThumbnail(for: boardId, isDark: isDark, pngData: png)
                    }
                }
            }

            DispatchQueue.main.async {
                guard let self else { return }
                self.inFlightThumbnails.remove(key)
                guard self.thumbnailGenerations[boardId, default: 0] == expectedGen else {
                    self.store.invalidateDiskThumbnailsAsync(for: boardId)
                    return
                }
                if let rendered {
                    let cost = BoundedImageCache.estimatedByteCost(of: rendered)
                    self.thumbnailCache.setObject(rendered, forKey: key as NSString, cost: cost)
                    self.thumbnailKeys.insert(key)
                    self.thumbnailRevision &+= 1
                }
            }
        }
        return nil
    }

    func invalidateThumbnail(for boardId: String) {
        thumbnailGenerations[boardId, default: 0] &+= 1
        let prefix = "\(boardId)|"
        for key in thumbnailKeys where key.hasPrefix(prefix) {
            thumbnailCache.removeObject(forKey: key as NSString)
        }
        thumbnailKeys = thumbnailKeys.filter { !$0.hasPrefix(prefix) }
        inFlightThumbnails = inFlightThumbnails.filter { !$0.hasPrefix(prefix) }
        store.invalidateDiskThumbnailsAsync(for: boardId)
    }

    // MARK: - First-Time Walkthrough & Starter Tissue

    var hasCompletedWelcomeWalkthrough: Bool {
        userDefaults.bool(forKey: welcomeWalkthroughKey)
    }

    var hasCompletedCanvasWalkthrough: Bool {
        userDefaults.bool(forKey: canvasWalkthroughKey)
    }

    var hasSeededStarterTissue: Bool {
        userDefaults.bool(forKey: starterTissueSeededKey)
    }

    /// Runs once on Welcome screen appearance to seed the deletable "Getting Started"
    /// sample tissue and launch the Welcome walkthrough for brand-new users (0 boards),
    /// while skipping existing users who already have saved tissues.
    func prepareFirstLaunchOnboardingIfNeeded() {
        if !hasSeededStarterTissue {
            if !boards.isEmpty {
                // Existing user upgrading to this version — do not interrupt.
                userDefaults.set(true, forKey: starterTissueSeededKey)
                userDefaults.set(true, forKey: welcomeWalkthroughKey)
                userDefaults.set(true, forKey: canvasWalkthroughKey)
                return
            }
            let seededId = seedStarterTissue()
            userDefaults.set(true, forKey: starterTissueSeededKey)
            userDefaults.set(seededId, forKey: starterTissueIdKey)
            continueWalkthroughOnCanvas = true
            welcomeWalkthroughStep = 0
            showWelcomeWalkthrough = true
            return
        }

        if showWelcome && !hasCompletedWelcomeWalkthrough && !showWelcomeWalkthrough {
            welcomeWalkthroughStep = 0
            showWelcomeWalkthrough = true
        }
    }

    /// Replays the visual walkthrough from Help & Shortcuts on either Welcome or Canvas.
    func startWalkthroughFromHelp() {
        showHelp = false
        if showWelcome {
            continueWalkthroughOnCanvas = true
            welcomeWalkthroughStep = 0
            showWelcomeWalkthrough = true
        } else {
            canvasWalkthroughStep = 0
            showCanvasWalkthrough = true
        }
    }

    /// Skips both Welcome and Canvas walkthroughs so the user is not prompted again.
    func skipWelcomeWalkthrough() {
        userDefaults.set(true, forKey: welcomeWalkthroughKey)
        userDefaults.set(true, forKey: canvasWalkthroughKey)
        continueWalkthroughOnCanvas = false
        showWelcomeWalkthrough = false
    }

    /// Completes the Welcome intro step, opens the starter (or first/new) tissue,
    /// and seamlessly launches the 6-step Canvas Spotlight Walkthrough.
    func finishWelcomeWalkthroughAndOpenCanvas() {
        userDefaults.set(true, forKey: welcomeWalkthroughKey)
        showWelcomeWalkthrough = false
        continueWalkthroughOnCanvas = true

        let preferredId = userDefaults.string(forKey: starterTissueIdKey)
        if let preferredId, boards.contains(where: { $0.id == preferredId }) {
            loadBoard(id: preferredId)
        } else if let first = boards.first {
            loadBoard(id: first.id)
        } else {
            let newId = seedStarterTissue()
            userDefaults.set(newId, forKey: starterTissueIdKey)
            loadBoard(id: newId)
        }

        showWelcome = false
        if let firstScene = scenes.first {
            activeSceneId = firstScene.id
            pendingSceneNavigation = firstScene
        }
        canvasWalkthroughStep = 0
        showCanvasWalkthrough = true
    }

    /// Called when the Canvas view appears so a first-time user who opened a tissue
    /// directly still sees the Canvas Spotlight Walkthrough once.
    func notifyEnteredCanvasForWalkthrough() {
        if continueWalkthroughOnCanvas || !hasCompletedCanvasWalkthrough {
            continueWalkthroughOnCanvas = false
            if !showCanvasWalkthrough {
                canvasWalkthroughStep = 0
                showCanvasWalkthrough = true
            }
        }
    }

    func completeCanvasWalkthrough() {
        userDefaults.set(true, forKey: canvasWalkthroughKey)
        continueWalkthroughOnCanvas = false
        showCanvasWalkthrough = false
    }

    /// Creates a deletable "Getting Started" sample tissue with 3 pre-built Scenes
    /// demonstrating Pen/Sharpie/Fill, Markdown Text & Shapes, and Styled Images & Export.
    @discardableResult
    func seedStarterTissue() -> String {
        let id = String(UUID().uuidString.prefix(8).lowercased())
        let now = Date()
        let meta = BoardMeta(id: id, name: "Getting Started", created: now, modified: now)

        // Scene 1 (center 0, 0): Sketch, Sharpie Glow, Shapes & Fill
        let scene1 = CanvasScene(name: "1. Sketch & Fill", center: CGPoint(x: 0, y: 0), scale: 1.0)
        // Scene 2 (center 1150, 0): Markdown Notes & Shapes
        let scene2 = CanvasScene(name: "2. Markdown Notes", center: CGPoint(x: 1150, y: 0), scale: 1.0)
        // Scene 3 (center 2300, 0): Styled Image & Export
        let scene3 = CanvasScene(name: "3. Images & Export", center: CGPoint(x: 2300, y: 0), scale: 1.0)

        let inkColor = CodableColor(r: 0.12, g: 0.12, b: 0.14, a: 1.0)
        let blueColor = CodableColor(r: 0.0, g: 0.48, b: 1.0, a: 1.0)
        let orangeColor = CodableColor(r: 1.0, g: 0.58, b: 0.0, a: 1.0)
        let tealColor = CodableColor(r: 0.0, g: 0.71, b: 0.85, a: 1.0)
        let greenColor = CodableColor(r: 0.20, g: 0.78, b: 0.35, a: 1.0)

        // Scene 1: Smooth wave stroke + Sharpie highlight + filled diamond badge
        let wavePts: [CGPoint] = (0...18).map { i in
            let t = CGFloat(i) / 18.0
            return CGPoint(x: -240 + t * 220, y: 55 + sin(t * .pi * 2) * 28)
        }
        let penStroke = Stroke(
            points: wavePts,
            codableColor: blueColor,
            lineWidth: 3.0,
            isEraser: false,
            presetIndex: 1,
            isCatmullRom: true,
            isSharpie: false
        )

        let highlightPts: [CGPoint] = [
            CGPoint(x: -245, y: -102),
            CGPoint(x: -140, y: -105),
            CGPoint(x: -20, y: -101),
            CGPoint(x: 85, y: -104),
        ]
        let sharpieStroke = Stroke(
            points: highlightPts,
            codableColor: orangeColor,
            lineWidth: 10.0,
            isEraser: false,
            presetIndex: 2,
            isCatmullRom: true,
            isSharpie: true
        )

        // Filled polygon inside a circle-like loop on the right of Scene 1
        let circleCenter = CGPoint(x: 155, y: 38)
        let circleRadius: CGFloat = 58
        let circleLoop: [CGPoint] = (0..<24).map { i in
            let a = (CGFloat(i) / 24.0) * .pi * 2
            return CGPoint(x: circleCenter.x + cos(a) * circleRadius, y: circleCenter.y + sin(a) * circleRadius)
        }
        let sampleFill = FillShape(
            contours: [circleLoop],
            codableColor: tealColor,
            opacity: 0.45,
            presetIndex: 3
        )

        let s1Title = TextLabel(
            text: "# 1. Sketch & Fill\nTry **Pen** (`P`), **Sharpie** (`S`), and **Fill** (`F`) inside any closed loop.\nPress `B` anytime to cycle *Plain / Grid / Dots / Ruled*.",
            position: CGPoint(x: -250, y: -140),
            fontSize: 18,
            codableColor: inkColor,
            presetIndex: 0,
            isBold: false
        )

        let s1CircleOutline = CanvasShape(
            kind: .ellipse,
            start: CGPoint(x: circleCenter.x - circleRadius, y: circleCenter.y - circleRadius),
            end: CGPoint(x: circleCenter.x + circleRadius, y: circleCenter.y + circleRadius),
            codableColor: tealColor,
            presetIndex: 3,
            lineWidth: 2.5,
            isFilled: false
        )

        let s1Arrow = CanvasShape(
            kind: .arrow,
            start: CGPoint(x: -5, y: 50),
            end: CGPoint(x: 84, y: 42),
            codableColor: inkColor,
            presetIndex: 0,
            lineWidth: 2.5,
            isFilled: false
        )

        // Scene 2: Markdown Notes & Shapes
        let s2Text = TextLabel(
            text: "# 2. Markdown Notes\nClick text to edit with the floating bar:\n- **Bold**, *italic*, ~~strike~~, `code`\n- Formulas: E = mc<sup>2</sup> and H<sub>2</sub>O\n- [x] Hover text edge to move\n- [ ] Press `R` for crisp vector shapes",
            position: CGPoint(x: 910, y: -115),
            fontSize: 18,
            codableColor: inkColor,
            presetIndex: 0,
            isBold: false
        )

        let s2Box = CanvasShape(
            kind: .rectangle,
            start: CGPoint(x: 1290, y: -60),
            end: CGPoint(x: 1410, y: 30),
            codableColor: greenColor,
            presetIndex: 4,
            lineWidth: 2.5,
            isFilled: true
        )

        let s2Diamond = CanvasShape(
            kind: .diamond,
            start: CGPoint(x: 1300, y: 65),
            end: CGPoint(x: 1400, y: 145),
            codableColor: blueColor,
            presetIndex: 1,
            lineWidth: 2.5,
            isFilled: true
        )

        let s2Arrow = CanvasShape(
            kind: .arrow,
            start: CGPoint(x: 1350, y: 34),
            end: CGPoint(x: 1350, y: 60),
            codableColor: inkColor,
            presetIndex: 0,
            lineWidth: 2.0,
            isFilled: false
        )

        // Scene 3: Styled Image & Scenes Export
        let s3Text = TextLabel(
            text: "# 3. Images & Scenes\nSelect the card below for **Border**, **Soft Edges** & **Caption**.\nUse **‹ / ›** (or `,` / `.`) to glide across Scenes and export PDF!",
            position: CGPoint(x: 2050, y: -155),
            fontSize: 18,
            codableColor: inkColor,
            presetIndex: 0,
            isBold: false
        )

        var placedImages: [PlacedImage] = []
        if let samplePNG = Self.makeStarterSampleImagePNG() {
            placedImages.append(
                PlacedImage(
                    position: CGPoint(x: 2140, y: -45),
                    size: CGSize(width: 320, height: 190),
                    imageData: samplePNG,
                    hasBorder: true,
                    blurEdges: false,
                    caption: "napkin-diagram.png · try Soft Edges!"
                )
            )
        }

        let saveData = SaveData(
            strokes: [sharpieStroke, penStroke],
            placedImages: placedImages,
            fills: [sampleFill],
            scenes: [scene1, scene2, scene3],
            shapes: [s1CircleOutline, s1Arrow, s2Box, s2Diamond, s2Arrow],
            textLabels: [s1Title, s2Text, s3Text]
        )

        boards.insert(meta, at: 0)
        saveBoards()
        do {
            try store.saveBoardSync(id: id, saveData: saveData)
        } catch {
            reportError(error.localizedDescription)
        }
        invalidateThumbnail(for: id)
        return id
    }

    /// Programmatically renders a crisp, lightweight 320×190 sample diagram PNG for Scene 3 of the starter tissue.
    private static func makeStarterSampleImagePNG() -> Data? {
        let width = 320
        let height = 190
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }

        // Flip to top-left origin for intuitive drawing
        ctx.translateBy(x: 0, y: CGFloat(height))
        ctx.scaleBy(x: 1, y: -1)

        // Soft café paper backdrop gradient
        let gradColors = [
            CGColor(red: 0.96, green: 0.97, blue: 1.0, alpha: 1.0),
            CGColor(red: 0.99, green: 0.96, blue: 0.92, alpha: 1.0),
        ] as CFArray
        if let grad = CGGradient(colorsSpace: colorSpace, colors: gradColors, locations: [0, 1]) {
            ctx.drawLinearGradient(
                grad,
                start: CGPoint(x: 0, y: 0),
                end: CGPoint(x: CGFloat(width), y: CGFloat(height)),
                options: []
            )
        }

        // Subtle grid dots
        ctx.setFillColor(CGColor(red: 0.45, green: 0.52, blue: 0.65, alpha: 0.18))
        for gx in stride(from: 20, to: width, by: 20) {
            for gy in stride(from: 20, to: height, by: 20) {
                ctx.fillEllipse(in: CGRect(x: gx - 1, y: gy - 1, width: 2, height: 2))
            }
        }

        // Three mini workflow blocks connected by arrows
        let boxes: [(CGRect, CGColor)] = [
            (CGRect(x: 26, y: 66, width: 72, height: 56), CGColor(red: 0.0, green: 0.48, blue: 1.0, alpha: 0.85)),
            (CGRect(x: 124, y: 66, width: 72, height: 56), CGColor(red: 0.0, green: 0.71, blue: 0.85, alpha: 0.85)),
            (CGRect(x: 222, y: 66, width: 72, height: 56), CGColor(red: 0.20, green: 0.78, blue: 0.35, alpha: 0.85)),
        ]
        for (rect, strokeCol) in boxes {
            let path = CGPath(roundedRect: rect, cornerWidth: 10, cornerHeight: 10, transform: nil)
            ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 0.88))
            ctx.addPath(path)
            ctx.fillPath()
            ctx.setStrokeColor(strokeCol)
            ctx.setLineWidth(2.5)
            ctx.addPath(path)
            ctx.strokePath()
            // Inner decorative lines
            ctx.setFillColor(strokeCol.copy(alpha: 0.35) ?? strokeCol)
            ctx.fill(CGRect(x: rect.minX + 12, y: rect.minY + 18, width: rect.width - 24, height: 6))
            ctx.fill(CGRect(x: rect.minX + 12, y: rect.minY + 32, width: rect.width - 34, height: 5))
        }

        // Connecting arrows
        ctx.setStrokeColor(CGColor(red: 0.22, green: 0.25, blue: 0.32, alpha: 0.75))
        ctx.setLineWidth(2.2)
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)
        for startX in [CGFloat(100), CGFloat(198)] {
            let endX = startX + 21
            ctx.move(to: CGPoint(x: startX, y: 94))
            ctx.addLine(to: CGPoint(x: endX, y: 94))
            ctx.move(to: CGPoint(x: endX - 6, y: 89))
            ctx.addLine(to: CGPoint(x: endX, y: 94))
            ctx.addLine(to: CGPoint(x: endX - 6, y: 99))
            ctx.strokePath()
        }

        guard let cgImg = ctx.makeImage() else { return nil }
        #if os(iOS)
        return UIImage(cgImage: cgImg).pngData()
        #else
        let rep = NSBitmapImageRep(cgImage: cgImg)
        return rep.representation(using: .png, properties: [:])
        #endif
    }
}
