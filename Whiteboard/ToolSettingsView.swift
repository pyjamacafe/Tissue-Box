import SwiftUI
#if os(macOS)
import AppKit

/// Shared AppKit `NSColorPanel` coordinator so macOS color pickers open the native
/// Colors window directly instead of attaching popovers to clipped/transparent `NSColorWell`s
/// or presenting blank SwiftUI sheets.
@MainActor
final class MacColorPanelCoordinator: NSObject, NSWindowDelegate {
    static let shared = MacColorPanelCoordinator()

    private var activeOwnerID: UUID?
    private var onColorChange: ((Color) -> Void)?
    private var supportsOpacity: Bool = false
    private var isApplyingInitialColor: Bool = false

    func present(
        initialColor: Color,
        supportsOpacity: Bool = false,
        owner: UUID,
        onChange: @escaping (Color) -> Void
    ) {
        let panel = NSColorPanel.shared
        // Detach previous callback before updating panel.color so the prior owner is never overwritten.
        isApplyingInitialColor = true
        activeOwnerID = owner
        self.supportsOpacity = supportsOpacity
        onColorChange = onChange

        panel.showsAlpha = supportsOpacity
        panel.isContinuous = true
        panel.worksWhenModal = true
        panel.setTarget(self)
        panel.setAction(#selector(handleColorPanelChange(_:)))
        panel.delegate = self

        let nsColor = NSColor(initialColor)
        panel.color = nsColor.usingColorSpace(.sRGB) ?? nsColor
        isApplyingInitialColor = false

        panel.orderFront(nil)
        panel.makeKeyAndOrderFront(nil)
    }

    func detach(owner: UUID) {
        guard activeOwnerID == owner else { return }
        activeOwnerID = nil
        onColorChange = nil
    }

    /// Testable helper invoked by `NSColorPanel` target-action.
    func deliverColor(_ nsColor: NSColor) {
        guard !isApplyingInitialColor, let callback = onColorChange else { return }
        let resolved = nsColor.usingColorSpace(.sRGB) ?? nsColor
        let finalColor = supportsOpacity
            ? Color(nsColor: resolved)
            : Color(nsColor: resolved.withAlphaComponent(1.0))
        callback(finalColor)
    }

    @objc private func handleColorPanelChange(_ sender: NSColorPanel) {
        deliverColor(sender.color)
    }

    func windowWillClose(_ notification: Notification) {
        activeOwnerID = nil
        onColorChange = nil
    }
}
#else
import UIKit

/// Shared UIKit `UIColorPickerViewController` presenter so iOS/iPadOS presents the native
/// system color picker popover directly without an intermediate blank white sheet.
@MainActor
final class IOSColorPickerPresenter: NSObject, UIColorPickerViewControllerDelegate, UIPopoverPresentationControllerDelegate {
    static let shared = IOSColorPickerPresenter()

    private weak var activePicker: UIColorPickerViewController?
    private var onColorChange: ((Color) -> Void)?

    private func topPresenterViewController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let activeScene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first
        guard let window = activeScene?.windows.first(where: { $0.isKeyWindow }) ?? activeScene?.windows.first,
              var top = window.rootViewController else {
            return nil
        }
        while let presented = top.presentedViewController {
            if presented is UIColorPickerViewController {
                break
            }
            top = presented
        }
        return top
    }

    func present(
        initialColor: Color,
        supportsOpacity: Bool = false,
        sourceRect: CGRect? = nil,
        onColorChange: @escaping (Color) -> Void
    ) {
        guard let presenter = topPresenterViewController() else { return }

        let showPicker = { [weak self, weak presenter] in
            guard let self, let presenter else { return }
            self.onColorChange = onColorChange
            let picker = UIColorPickerViewController()
            picker.selectedColor = UIColor(initialColor)
            picker.supportsAlpha = supportsOpacity
            picker.delegate = self

            if UIDevice.current.userInterfaceIdiom == .pad {
                picker.modalPresentationStyle = .popover
                if let popover = picker.popoverPresentationController {
                    popover.sourceView = presenter.view
                    let bounds = presenter.view.bounds
                    if let sourceRect, !sourceRect.isEmpty {
                        let clampedX = min(max(sourceRect.minX, bounds.minX + 4), max(bounds.minX + 4, bounds.maxX - 4))
                        let clampedY = min(max(sourceRect.minY, bounds.minY + 4), max(bounds.minY + 4, bounds.maxY - 4))
                        let clampedW = min(max(sourceRect.width, 1), max(1, bounds.maxX - clampedX))
                        let clampedH = min(max(sourceRect.height, 1), max(1, bounds.maxY - clampedY))
                        popover.sourceRect = CGRect(x: clampedX, y: clampedY, width: clampedW, height: clampedH)
                    } else {
                        popover.sourceRect = CGRect(x: bounds.midX - 1, y: min(bounds.maxY - 1, 96), width: 2, height: 2)
                    }
                    popover.permittedArrowDirections = [.up, .down, .left, .right]
                    popover.delegate = self
                }
            }

            self.activePicker = picker
            presenter.present(picker, animated: true)
        }

        if let existing = activePicker, existing.presentingViewController != nil {
            activePicker = nil
            self.onColorChange = nil
            existing.dismiss(animated: false) {
                showPicker()
            }
        } else {
            showPicker()
        }
    }

    func colorPickerViewController(_ viewController: UIColorPickerViewController, didSelect color: UIColor, continuously: Bool) {
        onColorChange?(Color(uiColor: color))
    }

    func colorPickerViewControllerDidFinish(_ viewController: UIColorPickerViewController) {
        if activePicker === viewController {
            activePicker = nil
            onColorChange = nil
        }
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        if let picker = presentationController.presentedViewController as? UIColorPickerViewController,
           activePicker === picker {
            activePicker = nil
            onColorChange = nil
        }
    }
}
#endif

struct ToolSettingsView: View {
    @Bindable var model: DrawingModel
    let tool: Tool
    var maxWidth: CGFloat? = nil
    var isVertical: Bool = false
    var maxHeight: CGFloat? = nil

    private var sectionDivider: some View {
        Divider()
            .frame(width: isVertical ? 24 : nil, height: isVertical ? nil : 24)
    }

    var body: some View {
        Group {
            if tool == .text {
                textSettings
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .liquidGlassSurface(cornerRadius: 16)
                    .fixedSize()
            } else {
                let outerLayout = isVertical
                    ? AnyLayout(VStackLayout(spacing: 8))
                    : AnyLayout(HStackLayout(spacing: 8))
                let rowContent = outerLayout {
                    switch tool {
                    case .pen: penSettings
                    case .sharpie: sharpieSettings
                    case .highlighter: highlighterSettings
                    case .fill: fillSettings
                    case .shape: shapeSettings
                    case .text: EmptyView()
                    case .eraser: eraserSettings
                    case .pointer, .select: selectionSettings
                    }
                }
                .padding(.horizontal, isVertical ? 8 : 14)
                .padding(.vertical, isVertical ? 12 : 8)

                if isVertical, let maxHeight {
                    ViewThatFits(in: .vertical) {
                        rowContent
                            .fixedSize()
                            .liquidGlassCapsule()
                        ScrollView(.vertical, showsIndicators: false) {
                            rowContent
                        }
                        .frame(maxHeight: max(200, maxHeight))
                        .liquidGlassCapsule()
                    }
                } else if !isVertical, let maxWidth {
                    ViewThatFits(in: .horizontal) {
                        rowContent
                            .fixedSize()
                            .liquidGlassCapsule()
                        ScrollView(.horizontal, showsIndicators: false) {
                            rowContent
                        }
                        .frame(maxWidth: max(220, maxWidth))
                        .liquidGlassCapsule()
                    }
                } else {
                    rowContent
                        .fixedSize()
                        .liquidGlassCapsule()
                }
            }
        }
        .colorScheme(model.appSettings.isDarkMode ? .dark : .light)
        #if os(macOS)
        .onDisappear {
            MacColorPanelCoordinator.shared.detach(owner: colorPanelOwnerID)
        }
        #endif
    }

    private func presentSwatchColorEditor(
        index i: Int,
        presets: Binding<[Color]>,
        selected: Binding<Color>,
        selectedIndex: Binding<Int>,
        sourceRect: CGRect? = nil
    ) {
        guard presets.wrappedValue.indices.contains(i) else { return }
        let initialColor = presets.wrappedValue[i]
        #if os(macOS)
        MacColorPanelCoordinator.shared.present(
            initialColor: initialColor,
            supportsOpacity: false,
            owner: colorPanelOwnerID
        ) { newColor in
            if presets.wrappedValue.indices.contains(i) {
                presets.wrappedValue[i] = newColor
                if selectedIndex.wrappedValue == i {
                    selected.wrappedValue = newColor
                }
            }
        }
        #else
        IOSColorPickerPresenter.shared.present(
            initialColor: initialColor,
            supportsOpacity: false,
            sourceRect: sourceRect
        ) { newColor in
            if presets.wrappedValue.indices.contains(i) {
                presets.wrappedValue[i] = newColor
                if selectedIndex.wrappedValue == i {
                    selected.wrappedValue = newColor
                }
            }
        }
        #endif
    }

    private func squarePresetRow(
        presets: Binding<[Color]>,
        selected: Binding<Color>,
        selectedIndex: Binding<Int>,
        lastTapIndex: Binding<Int?>,
        onSingleSelect: ((Int) -> Void)? = nil
    ) -> some View {
        let targetIdx = presets.wrappedValue.indices.contains(selectedIndex.wrappedValue)
            ? selectedIndex.wrappedValue
            : 0
        let rainbowVisual = ZStack {
            Circle()
                .fill(
                    AngularGradient(
                        gradient: Gradient(colors: [.red, .orange, .yellow, .green, .blue, .purple, .pink, .red]),
                        center: .center
                    )
                )
                .frame(width: 20, height: 20)
            Circle()
                .fill(model.appSettings.isDarkMode ? Color(white: 0.16) : Color.white)
                .frame(width: 10, height: 10)
            Image(systemName: "plus")
                .font(.system(size: 7, weight: .bold))
                .foregroundColor(.primary)
        }
        .overlay(Circle().stroke(Color.primary.opacity(0.22), lineWidth: 0.75))
        .frame(width: 22, height: 22)

        let swatchLayout = (isVertical && tool != .text)
            ? AnyLayout(VStackLayout(spacing: 4))
            : AnyLayout(HStackLayout(spacing: 4))

        return swatchLayout {
            ForEach(presets.wrappedValue.indices, id: \.self) { i in
                let color = presets.wrappedValue[i]
                ZStack {
                    RoundedRectangle(cornerRadius: 4)
                        .fill(color)
                        .frame(width: 20, height: 20)
                        .overlay(
                            i == selectedIndex.wrappedValue ?
                            RoundedRectangle(cornerRadius: 4).stroke(Color.primary, lineWidth: 1.5) : nil
                        )
                        .shadow(color: .black.opacity(0.1), radius: 0.5)
                        #if !os(macOS)
                        .background(
                            GeometryReader { geo in
                                Color.clear
                                    .onAppear {
                                        swatchGlobalFrames[i] = geo.frame(in: .global)
                                    }
                                    .onChange(of: geo.frame(in: .global)) { _, newFrame in
                                        swatchGlobalFrames[i] = newFrame
                                    }
                            }
                        )
                        #endif
                        .onTapGesture {
                            if lastTapIndex.wrappedValue == i {
                                lastTapIndex.wrappedValue = nil
                                #if os(macOS)
                                let anchor: CGRect? = nil
                                #else
                                let anchor = swatchGlobalFrames[i]
                                #endif
                                presentSwatchColorEditor(
                                    index: i,
                                    presets: presets,
                                    selected: selected,
                                    selectedIndex: selectedIndex,
                                    sourceRect: anchor
                                )
                            } else {
                                lastTapIndex.wrappedValue = i
                                if let onSingleSelect {
                                    onSingleSelect(i)
                                } else {
                                    selected.wrappedValue = color
                                    selectedIndex.wrappedValue = i
                                }
                                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                                    if lastTapIndex.wrappedValue == i {
                                        lastTapIndex.wrappedValue = nil
                                    }
                                }
                            }
                        }
                        .help("Click to select · Double-click to customize")
                        .pointingHand()
                }
            }

            // Explicit rainbow color wheel button for discoverable custom swatch editing
            #if os(macOS)
            Button(action: {
                presentSwatchColorEditor(
                    index: targetIdx,
                    presets: presets,
                    selected: selected,
                    selectedIndex: selectedIndex
                )
            }) {
                rainbowVisual
                    .contentShape(Circle())
                    .pencilHoverEffectCircle()
            }
            .buttonStyle(.plain)
            .help("Customize Active Color Swatch")
            .pointingHand()
            #else
            ZStack {
                rainbowVisual
                    .allowsHitTesting(false)
                ColorPicker(
                    "",
                    selection: Binding(
                        get: {
                            presets.wrappedValue.indices.contains(targetIdx) ? presets.wrappedValue[targetIdx] : selected.wrappedValue
                        },
                        set: { newColor in
                            if presets.wrappedValue.indices.contains(targetIdx) {
                                presets.wrappedValue[targetIdx] = newColor
                                if selectedIndex.wrappedValue == targetIdx {
                                    selected.wrappedValue = newColor
                                }
                            }
                        }
                    ),
                    supportsOpacity: false
                )
                .labelsHidden()
                .frame(width: 22, height: 22)
                .clipped()
                .opacity(0.02)
                .contentShape(Circle())
            }
            .frame(width: 22, height: 22)
            .pencilHoverEffectCircle()
            #endif
        }
    }

    #if os(macOS)
    @State private var colorPanelOwnerID = UUID()
    #else
    @State private var swatchGlobalFrames: [Int: CGRect] = [:]
    #endif

    @State private var lastPenTapIndex: Int?
    @State private var lastSharpieTapIndex: Int?
    @State private var lastHighlighterTapIndex: Int?
    @State private var lastFillTapIndex: Int?
    @State private var lastShapeTapIndex: Int?
    @State private var lastTextTapIndex: Int?

    // MARK: - Pen

    private var penSettings: some View {
        let groupLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 10))
            : AnyLayout(HStackLayout(spacing: 12))
        let innerLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 4))
            : AnyLayout(HStackLayout(spacing: 4))
        return groupLayout {
            squarePresetRow(presets: model.appSettings.isDarkMode ? $model.penSettings.darkPresets : $model.penSettings.lightPresets,
                           selected: model.appSettings.isDarkMode ? $model.penSettings.darkColor : $model.penSettings.lightColor,
                           selectedIndex: $model.penPresetIndex,
                           lastTapIndex: $lastPenTapIndex)

            if isVertical { sectionDivider }

            // Width picker: dots of varying size (2–5pt) + readout
            innerLayout {
                ForEach(model.penSettings.widthOptions, id: \.self) { w in
                    Button(action: { model.penSettings.thickness = w }) {
                        Circle()
                            .fill(model.penSettings.thickness == w ? Color.accentColor : Color.primary.opacity(0.4))
                            .frame(width: 4 + w * 2, height: 4 + w * 2)
                            .overlay(
                                model.penSettings.thickness == w ?
                                Circle().stroke(Color.primary, lineWidth: 1) : nil
                            )
                            .frame(width: 24, height: 24)
                            .contentShape(Circle())
                            .pencilHoverEffectCircle()
                    }
                    .buttonStyle(.plain)
                    .help("Width \(Int(w.rounded())) pt")
                    .pointingHand()
                }
                Text("\(Int(model.penSettings.thickness.rounded()))pt")
                    .font(.system(size: isVertical ? 10 : 11, weight: .semibold).monospacedDigit())
                    .foregroundColor(.secondary)
                    .padding(.leading, isVertical ? 0 : 2)
            }
        }
    }

    // MARK: - Sharpie

    private var sharpieSettings: some View {
        let groupLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 10))
            : AnyLayout(HStackLayout(spacing: 12))
        let innerLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 4))
            : AnyLayout(HStackLayout(spacing: 4))
        return groupLayout {
            squarePresetRow(presets: model.appSettings.isDarkMode ? $model.sharpieSettings.darkPresets : $model.sharpieSettings.lightPresets,
                           selected: model.appSettings.isDarkMode ? $model.sharpieSettings.darkColor : $model.sharpieSettings.lightColor,
                           selectedIndex: $model.sharpiePresetIndex,
                           lastTapIndex: $lastSharpieTapIndex)

            if isVertical { sectionDivider }

            // Width picker: dots of varying size (4–10pt) + readout
            innerLayout {
                ForEach(model.sharpieSettings.widthOptions, id: \.self) { w in
                    Button(action: { model.sharpieSettings.thickness = w }) {
                        Circle()
                            .fill(model.sharpieSettings.thickness == w ? Color.accentColor : Color.primary.opacity(0.4))
                            .frame(width: 4 + w * 2, height: 4 + w * 2)
                            .overlay(
                                model.sharpieSettings.thickness == w ?
                                Circle().stroke(Color.primary, lineWidth: 1) : nil
                            )
                            .frame(width: 24, height: 24)
                            .contentShape(Circle())
                            .pencilHoverEffectCircle()
                    }
                    .buttonStyle(.plain)
                    .help("Width \(Int(w.rounded())) pt")
                    .pointingHand()
                }
                Text("\(Int(model.sharpieSettings.thickness.rounded()))pt")
                    .font(.system(size: isVertical ? 10 : 11, weight: .semibold).monospacedDigit())
                    .foregroundColor(.secondary)
                    .padding(.leading, isVertical ? 0 : 2)
            }
        }
    }

    // MARK: - Highlighter

    private var highlighterSettings: some View {
        let groupLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 10))
            : AnyLayout(HStackLayout(spacing: 12))
        let innerLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 4))
            : AnyLayout(HStackLayout(spacing: 4))
        return groupLayout {
            squarePresetRow(
                presets: model.appSettings.isDarkMode ? $model.highlighterSettings.darkPresets : $model.highlighterSettings.lightPresets,
                selected: model.appSettings.isDarkMode ? $model.highlighterSettings.darkColor : $model.highlighterSettings.lightColor,
                selectedIndex: $model.highlighterPresetIndex,
                lastTapIndex: $lastHighlighterTapIndex
            )

            sectionDivider

            // Width picker (10–36pt)
            innerLayout {
                ForEach(model.highlighterSettings.widthOptions, id: \.self) { w in
                    let dotSize = min(22, 6 + w * 0.42)
                    Button(action: { model.highlighterSettings.thickness = w }) {
                        Circle()
                            .fill(abs(model.highlighterSettings.thickness - w) < 0.5 ? Color.accentColor : Color.primary.opacity(0.4))
                            .frame(width: dotSize, height: dotSize)
                            .overlay(
                                abs(model.highlighterSettings.thickness - w) < 0.5 ?
                                Circle().stroke(Color.primary, lineWidth: 1) : nil
                            )
                            .frame(width: 24, height: 24)
                            .contentShape(Circle())
                            .pencilHoverEffectCircle()
                    }
                    .buttonStyle(.plain)
                    .help("Width \(Int(w)) pt")
                    .pointingHand()
                }
                Text("\(Int(model.highlighterSettings.thickness.rounded()))pt")
                    .font(.system(size: isVertical ? 10 : 11, weight: .semibold).monospacedDigit())
                    .foregroundColor(.secondary)
                    .padding(.leading, isVertical ? 0 : 2)
            }

            sectionDivider

            // Direct opacity menu (25% / 38% / 52%)
            Menu {
                ForEach(model.highlighterSettings.opacityOptions, id: \.self) { opt in
                    Button {
                        model.highlighterSettings.opacity = opt
                    } label: {
                        if abs(model.highlighterSettings.opacity - opt) < 0.02 {
                            Label("\(Int((opt * 100).rounded()))% Opacity", systemImage: "checkmark")
                        } else {
                            Text("\(Int((opt * 100).rounded()))% Opacity")
                        }
                    }
                }
            } label: {
                Group {
                    if isVertical {
                        VStack(spacing: 2) {
                            ZStack {
                                CheckerboardSwatch()
                                RoundedRectangle(cornerRadius: 4)
                                    .fill(model.highlighterColor.opacity(model.highlighterSettings.opacity))
                            }
                            .frame(width: 16, height: 16)
                            .clipShape(RoundedRectangle(cornerRadius: 4))
                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(Color.primary.opacity(0.22), lineWidth: 0.75))
                            Text("\(Int((model.highlighterSettings.opacity * 100).rounded()))%")
                                .font(.system(size: 9.5, weight: .semibold).monospacedDigit())
                        }
                        .frame(width: 36)
                        .padding(.vertical, 5)
                    } else {
                        HStack(spacing: 5) {
                            ZStack {
                                CheckerboardSwatch()
                                RoundedRectangle(cornerRadius: 4)
                                    .fill(model.highlighterColor.opacity(model.highlighterSettings.opacity))
                            }
                            .frame(width: 16, height: 16)
                            .clipShape(RoundedRectangle(cornerRadius: 4))
                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(Color.primary.opacity(0.22), lineWidth: 0.75))
                            Text("\(Int((model.highlighterSettings.opacity * 100).rounded()))%")
                                .font(.system(size: 11.5, weight: .semibold).monospacedDigit())
                            Image(systemName: "chevron.down")
                                .font(.system(size: 8.5, weight: .bold))
                                .opacity(0.65)
                        }
                        .padding(.horizontal, 8)
                        .frame(height: 26)
                    }
                }
                .background(Color.primary.opacity(0.08))
                .foregroundColor(.primary)
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .contentShape(RoundedRectangle(cornerRadius: 6))
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .help("Highlighter Opacity")
            .pointingHand()
        }
    }

    private func cycleHighlighterOpacity() {
        let options = model.highlighterSettings.opacityOptions
        guard !options.isEmpty else { return }
        if let idx = options.firstIndex(where: { abs($0 - model.highlighterSettings.opacity) < 0.02 }) {
            model.highlighterSettings.opacity = options[(idx + 1) % options.count]
        } else {
            model.highlighterSettings.opacity = options[0]
        }
    }

    // MARK: - Fill

    private var fillSettings: some View {
        let groupLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 10))
            : AnyLayout(HStackLayout(spacing: 12))
        return groupLayout {
            squarePresetRow(
                presets: model.appSettings.isDarkMode ? $model.fillSettings.darkPresets : $model.fillSettings.lightPresets,
                selected: model.appSettings.isDarkMode ? $model.fillSettings.darkColor : $model.fillSettings.lightColor,
                selectedIndex: $model.fillPresetIndex,
                lastTapIndex: $lastFillTapIndex
            )

            sectionDivider

            // Direct opacity menu (25% / 50% / 75% / 100%)
            Menu {
                ForEach(model.fillSettings.opacityOptions, id: \.self) { opt in
                    Button {
                        model.fillSettings.opacity = opt
                    } label: {
                        if abs(model.fillSettings.opacity - opt) < 0.01 {
                            Label("\(Int((opt * 100).rounded()))% Opacity", systemImage: "checkmark")
                        } else {
                            Text("\(Int((opt * 100).rounded()))% Opacity")
                        }
                    }
                }
            } label: {
                Group {
                    if isVertical {
                        VStack(spacing: 2) {
                            ZStack {
                                CheckerboardSwatch()
                                RoundedRectangle(cornerRadius: 4)
                                    .fill(model.fillColor.opacity(model.fillSettings.opacity))
                            }
                            .frame(width: 16, height: 16)
                            .clipShape(RoundedRectangle(cornerRadius: 4))
                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(Color.primary.opacity(0.22), lineWidth: 0.75))
                            Text("\(Int((model.fillSettings.opacity * 100).rounded()))%")
                                .font(.system(size: 9.5, weight: .semibold).monospacedDigit())
                        }
                        .frame(width: 36)
                        .padding(.vertical, 5)
                    } else {
                        HStack(spacing: 5) {
                            ZStack {
                                CheckerboardSwatch()
                                RoundedRectangle(cornerRadius: 4)
                                    .fill(model.fillColor.opacity(model.fillSettings.opacity))
                            }
                            .frame(width: 16, height: 16)
                            .clipShape(RoundedRectangle(cornerRadius: 4))
                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(Color.primary.opacity(0.22), lineWidth: 0.75))
                            Text("\(Int((model.fillSettings.opacity * 100).rounded()))%")
                                .font(.system(size: 11.5, weight: .semibold).monospacedDigit())
                            Image(systemName: "chevron.down")
                                .font(.system(size: 8.5, weight: .bold))
                                .opacity(0.65)
                        }
                        .padding(.horizontal, 8)
                        .frame(height: 26)
                    }
                }
                .background(Color.primary.opacity(0.08))
                .foregroundColor(.primary)
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .contentShape(RoundedRectangle(cornerRadius: 6))
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .help("Fill Opacity")
            .pointingHand()

            // Direct Gap Closing menu: Strict (0) / Auto (2.5) / Wide (5)
            Menu {
                ForEach([(0.0, "Strict"), (2.5, "Auto"), (5.0, "Wide")], id: \.0) { pair in
                    let isSel = (pair.0 == 0.0 && model.fillSettings.gapTolerance < 1.0)
                        || (pair.0 == 2.5 && model.fillSettings.gapTolerance >= 1.0 && model.fillSettings.gapTolerance < 4.0)
                        || (pair.0 == 5.0 && model.fillSettings.gapTolerance >= 4.0)
                    Button {
                        model.fillSettings.gapTolerance = pair.0
                    } label: {
                        if isSel {
                            Label("Gap: \(pair.1)", systemImage: "checkmark")
                        } else {
                            Text("Gap: \(pair.1)")
                        }
                    }
                }
            } label: {
                Group {
                    if isVertical {
                        VStack(spacing: 2) {
                            Image(systemName: fillGapIcon)
                                .font(.system(size: 11.5, weight: .medium))
                            Text(fillGapLabel)
                                .font(.system(size: 9.5, weight: .semibold))
                        }
                        .frame(width: 36)
                        .padding(.vertical, 5)
                    } else {
                        HStack(spacing: 4) {
                            Image(systemName: fillGapIcon)
                                .font(.system(size: 11.5, weight: .medium))
                            Text(fillGapLabel)
                                .font(.system(size: 11.5, weight: .semibold))
                            Image(systemName: "chevron.down")
                                .font(.system(size: 8.5, weight: .bold))
                                .opacity(0.65)
                        }
                        .padding(.horizontal, 8)
                        .frame(height: 26)
                    }
                }
                .background(Color.primary.opacity(0.08))
                .foregroundColor(.primary)
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .contentShape(RoundedRectangle(cornerRadius: 6))
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .help("Gap Closing: \(fillGapLabel)")
            .pointingHand()

            // Icon-only toggle between Replace (default, no blending) and Blend
            Button(action: {
                model.fillSettings.overlapMode = model.fillSettings.overlapMode == .replace ? .blend : .replace
            }) {
                Image(systemName: model.fillSettings.overlapMode == .replace ? "square.filled.on.square" : "square.on.square")
                    .font(.system(size: 12, weight: .medium))
                    .frame(width: 26, height: 26)
                    .background(model.fillSettings.overlapMode == .blend ? Color.accentColor : Color.primary.opacity(0.08))
                    .foregroundColor(model.fillSettings.overlapMode == .blend ? .white : .primary)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                    .contentShape(RoundedRectangle(cornerRadius: 6))
                    .pencilHoverEffect(cornerRadius: 6)
            }
            .buttonStyle(.plain)
            .help(model.fillSettings.overlapMode == .replace
                  ? "Replace Mode: refilling replaces the existing color (tap to switch to Blend)"
                  : "Blend Mode: refilling layers colors together (tap to switch to Replace)")
            .pointingHand()

            sectionDivider

            // Toggle: Auto-Close drawn fill shape vs. Require Closed Loop
            Button(action: {
                model.fillSettings.autoCloseDrawnShape.toggle()
            }) {
                Image(systemName: model.fillSettings.autoCloseDrawnShape ? "circle.inset.filled" : "circle.dashed")
                    .font(.system(size: 12, weight: .medium))
                    .frame(width: 26, height: 26)
                    .background(model.fillSettings.autoCloseDrawnShape ? Color.accentColor : Color.primary.opacity(0.08))
                    .foregroundColor(model.fillSettings.autoCloseDrawnShape ? .white : .primary)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                    .contentShape(RoundedRectangle(cornerRadius: 6))
                    .pencilHoverEffect(cornerRadius: 6)
            }
            .buttonStyle(.plain)
            .help(model.fillSettings.autoCloseDrawnShape
                  ? "Drawn Fill: Auto-Close on release (tap to require closed loop)"
                  : "Drawn Fill: Require Closed Loop (tap to auto-close on release)")
            .pointingHand()

            // Toggle: Outline border (in Pen color & width) on drawn fill shape
            Button(action: {
                model.fillSettings.drawOutline.toggle()
            }) {
                Image(systemName: model.fillSettings.drawOutline ? "square" : "square.dashed")
                    .font(.system(size: 12, weight: .semibold))
                    .frame(width: 26, height: 26)
                    .background(model.fillSettings.drawOutline ? Color.accentColor : Color.primary.opacity(0.08))
                    .foregroundColor(model.fillSettings.drawOutline ? .white : .primary)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                    .contentShape(RoundedRectangle(cornerRadius: 6))
                    .pencilHoverEffect(cornerRadius: 6)
            }
            .buttonStyle(.plain)
            .help(model.fillSettings.drawOutline
                  ? "Outline: On (uses Pen color & width — tap for fill only)"
                  : "Outline: Off (fill only — tap to draw Pen-colored border)")
            .pointingHand()
        }
    }

    private var fillGapLabel: String {
        if model.fillSettings.gapTolerance < 1.0 { return "Strict" }
        if model.fillSettings.gapTolerance < 4.0 { return "Auto" }
        return "Wide"
    }

    private var fillGapIcon: String {
        if model.fillSettings.gapTolerance < 1.0 { return "lock.fill" }
        if model.fillSettings.gapTolerance < 4.0 { return "wand.and.stars" }
        return "arrow.left.and.right"
    }

    private func eraseTargetIcon(for target: EraseTarget) -> String {
        switch target {
        case .all: return "square.stack.3d.up"
        case .pen: return "pencil.tip"
        case .sharpie: return "pencil.line"
        case .highlighter: return "highlighter"
        case .fill: return "paint.bucket.classic"
        }
    }

    private var eraseTargetIcon: String {
        eraseTargetIcon(for: model.eraserSettings.eraseTarget)
    }

    private func cycleEraseTarget() {
        let all = EraseTarget.allCases
        if let idx = all.firstIndex(of: model.eraserSettings.eraseTarget) {
            model.eraserSettings.eraseTarget = all[(idx + 1) % all.count]
        } else {
            model.eraserSettings.eraseTarget = .all
        }
    }

    private func cycleFillOpacity() {
        let options = model.fillSettings.opacityOptions
        guard !options.isEmpty else { return }
        if let idx = options.firstIndex(where: { abs($0 - model.fillSettings.opacity) < 0.01 }) {
            model.fillSettings.opacity = options[(idx + 1) % options.count]
        } else {
            model.fillSettings.opacity = options[0]
        }
    }

    private func cycleFillGapTolerance() {
        if model.fillSettings.gapTolerance < 1.0 {
            model.fillSettings.gapTolerance = 2.5
        } else if model.fillSettings.gapTolerance < 4.0 {
            model.fillSettings.gapTolerance = 5.0
        } else {
            model.fillSettings.gapTolerance = 0
        }
    }

    // MARK: - Shape

    private var shapeSettings: some View {
        let groupLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 10))
            : AnyLayout(HStackLayout(spacing: 12))
        let tightLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 3))
            : AnyLayout(HStackLayout(spacing: 3))
        let widthLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 4))
            : AnyLayout(HStackLayout(spacing: 4))
        return groupLayout {
            tightLayout {
                ForEach(ShapeKind.allCases) { kind in
                    Button(action: {
                        model.shapeSettings.kind = kind
                        if kind == .line {
                            model.shapeSettings.startArrowhead = .none
                            model.shapeSettings.endArrowhead = .none
                        } else if kind == .arrow {
                            if model.shapeSettings.startArrowhead == .none && model.shapeSettings.endArrowhead == .none {
                                model.shapeSettings.endArrowhead = .arrow
                            }
                        }
                    }) {
                        Image(systemName: kind.systemImage)
                            .font(.system(size: 13, weight: .medium))
                            .frame(width: 26, height: 26)
                            .background(model.shapeSettings.kind == kind ? Color.accentColor : Color.clear)
                            .foregroundColor(model.shapeSettings.kind == kind ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .help(kind.title)
                    .pointingHand()
                }
            }

            sectionDivider

            squarePresetRow(
                presets: model.appSettings.isDarkMode ? $model.shapeSettings.darkPresets : $model.shapeSettings.lightPresets,
                selected: model.appSettings.isDarkMode ? $model.shapeSettings.darkColor : $model.shapeSettings.lightColor,
                selectedIndex: $model.shapePresetIndex,
                lastTapIndex: $lastShapeTapIndex
            )

            sectionDivider

            widthLayout {
                ForEach(model.shapeSettings.widthOptions, id: \.self) { w in
                    Button(action: { model.shapeSettings.lineWidth = w }) {
                        Circle()
                            .fill(model.shapeSettings.lineWidth == w ? Color.accentColor : Color.primary.opacity(0.4))
                            .frame(width: 4 + w * 2, height: 4 + w * 2)
                            .overlay(
                                model.shapeSettings.lineWidth == w ?
                                Circle().stroke(Color.primary, lineWidth: 1) : nil
                            )
                            .frame(width: 22, height: 22)
                            .contentShape(Circle())
                            .pencilHoverEffectCircle()
                    }
                    .buttonStyle(.plain)
                    .help("Width \(Int(w.rounded())) pt")
                    .pointingHand()
                }
                Text("\(Int(model.shapeSettings.lineWidth.rounded()))pt")
                    .font(.system(size: isVertical ? 10 : 11, weight: .semibold).monospacedDigit())
                    .foregroundColor(.secondary)
                    .padding(.leading, isVertical ? 0 : 2)
            }

            if model.shapeSettings.kind.isLineLike {
                sectionDivider

                tightLayout {
                    ForEach(ConnectorStyle.allCases) { style in
                        Button(action: { model.shapeSettings.connectorStyle = style }) {
                            Image(systemName: style.systemImage)
                                .font(.system(size: 12, weight: .medium))
                                .frame(width: 26, height: 26)
                                .background(model.shapeSettings.connectorStyle == style ? Color.accentColor : Color.primary.opacity(0.08))
                                .foregroundColor(model.shapeSettings.connectorStyle == style ? .white : .primary)
                                .clipShape(RoundedRectangle(cornerRadius: 6))
                                .contentShape(RoundedRectangle(cornerRadius: 6))
                                .pencilHoverEffect(cornerRadius: 6)
                        }
                        .buttonStyle(.plain)
                        .help("\(style.title) Connector")
                        .pointingHand()
                    }
                }

                sectionDivider

                tightLayout {
                    Menu {
                        ForEach(ConnectorArrowhead.allCases) { cap in
                            Button {
                                model.shapeSettings.startArrowhead = cap
                            } label: {
                                if model.shapeSettings.startArrowhead == cap {
                                    Label(cap.title, systemImage: "checkmark")
                                } else {
                                    Label(cap.title, systemImage: cap.startSystemImage)
                                }
                            }
                        }
                    } label: {
                        Image(systemName: model.shapeSettings.startArrowhead.startSystemImage)
                            .font(.system(size: 11, weight: .semibold))
                            .frame(width: 26, height: 26)
                            .background(model.shapeSettings.startArrowhead != .none ? Color.accentColor : Color.primary.opacity(0.08))
                            .foregroundColor(model.shapeSettings.startArrowhead != .none ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                    }
                    .menuStyle(.borderlessButton)
                    .menuIndicator(.hidden)
                    .fixedSize()
                    .help("Start Cap: \(model.shapeSettings.startArrowhead.title)")
                    .pointingHand()

                    Button(action: {
                        let tmp = model.shapeSettings.startArrowhead
                        model.shapeSettings.startArrowhead = model.shapeSettings.endArrowhead
                        model.shapeSettings.endArrowhead = tmp
                    }) {
                        Image(systemName: "arrow.left.arrow.right")
                            .font(.system(size: 11, weight: .medium))
                            .frame(width: 26, height: 26)
                            .background(Color.primary.opacity(0.08))
                            .foregroundColor(.primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .help("Swap Start & End Arrowheads")
                    .pointingHand()

                    Menu {
                        ForEach(ConnectorArrowhead.allCases) { cap in
                            Button {
                                model.shapeSettings.endArrowhead = cap
                            } label: {
                                if model.shapeSettings.endArrowhead == cap {
                                    Label(cap.title, systemImage: "checkmark")
                                } else {
                                    Label(cap.title, systemImage: cap.systemImage)
                                }
                            }
                        }
                    } label: {
                        Image(systemName: model.shapeSettings.endArrowhead.systemImage)
                            .font(.system(size: 11, weight: .semibold))
                            .frame(width: 26, height: 26)
                            .background(model.shapeSettings.endArrowhead != .none ? Color.accentColor : Color.primary.opacity(0.08))
                            .foregroundColor(model.shapeSettings.endArrowhead != .none ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                    }
                    .menuStyle(.borderlessButton)
                    .menuIndicator(.hidden)
                    .fixedSize()
                    .help("End Cap: \(model.shapeSettings.endArrowhead.title)")
                    .pointingHand()

                    Menu {
                        ForEach(StrokeDashStyle.allCases) { dash in
                            Button {
                                model.shapeSettings.strokeDash = dash
                            } label: {
                                if model.shapeSettings.strokeDash == dash {
                                    Label(dash.title, systemImage: "checkmark")
                                } else {
                                    Label(dash.title, systemImage: dash.systemImage)
                                }
                            }
                        }
                    } label: {
                        Image(systemName: model.shapeSettings.strokeDash.systemImage)
                            .font(.system(size: 11, weight: .semibold))
                            .frame(width: 26, height: 26)
                            .background(model.shapeSettings.strokeDash != .solid ? Color.accentColor : Color.primary.opacity(0.08))
                            .foregroundColor(model.shapeSettings.strokeDash != .solid ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                    }
                    .menuStyle(.borderlessButton)
                    .menuIndicator(.hidden)
                    .fixedSize()
                    .help("Line Style: \(model.shapeSettings.strokeDash.title)")
                    .pointingHand()
                }
            } else {
                sectionDivider

                Button(action: { model.shapeSettings.isFilled.toggle() }) {
                    Image(systemName: model.shapeSettings.isFilled ? "square.fill" : "square")
                        .font(.system(size: 13, weight: .medium))
                        .frame(width: 26, height: 26)
                        .background(model.shapeSettings.isFilled ? Color.accentColor : Color.primary.opacity(0.08))
                        .foregroundColor(model.shapeSettings.isFilled ? .white : .primary)
                        .clipShape(RoundedRectangle(cornerRadius: 6))
                        .contentShape(RoundedRectangle(cornerRadius: 6))
                        .pencilHoverEffect(cornerRadius: 6)
                }
                .buttonStyle(.plain)
                .help(model.shapeSettings.isFilled ? "Filled Shape (tap for Outline Only)" : "Outline Only (tap for Translucent Fill)")
                .pointingHand()
            }
        }
    }

    // MARK: - Text

    private var textSettings: some View {
        let currentSize = Int(round(model.activeTextFontSize))
        let fmt = model.activeTextFormatState
        return VStack(spacing: 7) {
            // Row 1: Color presets + Font Size Stepper (- [size] +)
            HStack(spacing: 10) {
                squarePresetRow(
                    presets: model.appSettings.isDarkMode ? $model.textSettings.darkPresets : $model.textSettings.lightPresets,
                    selected: model.appSettings.isDarkMode ? $model.textSettings.darkColor : $model.textSettings.lightColor,
                    selectedIndex: $model.textPresetIndex,
                    lastTapIndex: $lastTextTapIndex,
                    onSingleSelect: { idx in
                        if model.isEditingText && model.editingTextSelection.length > 0 {
                            model.dispatchTextFormatCommand(.setColorPreset(idx))
                        } else {
                            model.selectTextPreset(idx)
                        }
                    }
                )

                Divider().frame(height: 20)

                // Font Size Stepper: - [size] +
                HStack(spacing: 2) {
                    Button(action: {
                        let next = max(8, model.activeTextFontSize - 2)
                        model.setTextFontSize(next)
                    }) {
                        Image(systemName: "minus")
                            .font(.system(size: 11, weight: .bold))
                            .frame(width: 24, height: 24)
                            .background(Color.primary.opacity(0.08))
                            .foregroundColor(currentSize <= 8 ? .secondary.opacity(0.45) : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .disabled(currentSize <= 8)
                    .fastTooltip("Decrease Font Size")
                    .pointingHand()

                    Text("\(currentSize)")
                        .font(.system(size: 12, weight: .semibold).monospacedDigit())
                        .frame(minWidth: 28, minHeight: 24)
                        .foregroundColor(.primary)

                    Button(action: {
                        let next = min(144, model.activeTextFontSize + 2)
                        model.setTextFontSize(next)
                    }) {
                        Image(systemName: "plus")
                            .font(.system(size: 11, weight: .bold))
                            .frame(width: 24, height: 24)
                            .background(Color.primary.opacity(0.08))
                            .foregroundColor(currentSize >= 144 ? .secondary.opacity(0.45) : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .disabled(currentSize >= 144)
                    .fastTooltip("Increase Font Size")
                    .pointingHand()
                }
            }

            Divider()

            // Row 2: Live WYSIWYG rich-text formatting buttons
            HStack(spacing: 5) {
                textFormatButton(
                    systemImage: "bold",
                    tooltip: "Bold",
                    shortcut: "⌘B",
                    isActive: model.isEditingText ? fmt.isBold : model.activeTextIsBold
                ) {
                    if model.isEditingText {
                        model.dispatchTextFormatCommand(.toggleBold)
                    } else {
                        model.toggleTextBold()
                    }
                }
                textFormatButton(
                    systemImage: "italic",
                    tooltip: "Italic",
                    shortcut: "⌘I",
                    isActive: model.isEditingText && fmt.isItalic
                ) {
                    if model.isEditingText {
                        model.dispatchTextFormatCommand(.toggleItalic)
                    } else {
                        model.applyTextFormat(open: "*", close: "*")
                    }
                }
                textFormatButton(
                    systemImage: "underline",
                    tooltip: "Underline",
                    shortcut: "⌘U",
                    isActive: model.isEditingText && fmt.isUnderline
                ) {
                    if model.isEditingText {
                        model.dispatchTextFormatCommand(.toggleUnderline)
                    } else {
                        model.applyTextFormat(open: "<u>", close: "</u>")
                    }
                }
                textFormatButton(
                    systemImage: "strikethrough",
                    tooltip: "Strikethrough",
                    shortcut: "⌘⇧X",
                    isActive: model.isEditingText && fmt.isStrikethrough
                ) {
                    if model.isEditingText {
                        model.dispatchTextFormatCommand(.toggleStrikethrough)
                    } else {
                        model.applyTextFormat(open: "~~", close: "~~")
                    }
                }
                textFormatButton(
                    systemImage: "chevron.left.forwardslash.chevron.right",
                    tooltip: "Inline Code",
                    shortcut: "⌘E",
                    isActive: model.isEditingText && fmt.isCode
                ) {
                    if model.isEditingText {
                        model.dispatchTextFormatCommand(.toggleCode)
                    } else {
                        model.applyTextFormat(open: "`", close: "`")
                    }
                }

                Divider().frame(height: 18).padding(.horizontal, 2)

                textFormatButton(
                    systemImage: "textformat.superscript",
                    tooltip: "Superscript",
                    shortcut: "⌘⇧.",
                    isActive: model.isEditingText && fmt.isSuperscript
                ) {
                    if model.isEditingText {
                        model.dispatchTextFormatCommand(.toggleSuperscript)
                    } else {
                        model.applyTextFormat(open: "<sup>", close: "</sup>")
                    }
                }
                textFormatButton(
                    systemImage: "textformat.subscript",
                    tooltip: "Subscript",
                    shortcut: "⌘⇧,",
                    isActive: model.isEditingText && fmt.isSubscript
                ) {
                    if model.isEditingText {
                        model.dispatchTextFormatCommand(.toggleSubscript)
                    } else {
                        model.applyTextFormat(open: "<sub>", close: "</sub>")
                    }
                }
            }
        }
    }

    private func textFormatButton(
        systemImage: String,
        tooltip: String,
        shortcut: String,
        isActive: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 12.5, weight: .semibold))
                .frame(width: 28, height: 24)
                .background(isActive ? Color.accentColor : Color.primary.opacity(0.08))
                .foregroundColor(isActive ? .white : .primary)
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .contentShape(RoundedRectangle(cornerRadius: 6))
                .pencilHoverEffect(cornerRadius: 6)
        }
        .buttonStyle(.plain)
        .fastTooltip(tooltip, shortcut: shortcut)
        .pointingHand()
    }

    // MARK: - Selection Mode (Pointer / Lasso)

    private var selectionSettings: some View {
        let modeLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 4))
            : AnyLayout(HStackLayout(spacing: 6))
        let options: [(tool: Tool, icon: String, label: String, tooltip: String, shortcut: String)] = [
            (.pointer, "cursorarrow", "Pointer", "Pointer / Marquee Select", "V"),
            (.select, "lasso", "Lasso", "Freehand Lasso Select", "⇧S"),
        ]
        return modeLayout {
            ForEach(options, id: \.tool) { opt in
                let isActive = model.currentTool == opt.tool
                Button(action: { model.selectTool(opt.tool) }) {
                    Group {
                        if isVertical {
                            Image(systemName: opt.icon)
                                .font(.system(size: 14, weight: .semibold))
                                .frame(width: 32, height: 32)
                        } else {
                            HStack(spacing: 5) {
                                Image(systemName: opt.icon)
                                    .font(.system(size: 13, weight: .semibold))
                                Text(opt.label)
                                    .font(.system(size: 12.5, weight: .semibold))
                            }
                            .padding(.horizontal, 10)
                            .frame(height: 30)
                        }
                    }
                    .background(isActive ? Color.accentColor : Color.clear)
                    .foregroundColor(isActive ? .white : .primary)
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .pencilHoverEffect(cornerRadius: 8)
                }
                .buttonStyle(.plain)
                .fastTooltip(opt.tooltip, shortcut: opt.shortcut)
                .pointingHand()
            }
        }
    }

    // MARK: - Eraser

    private var eraserSettings: some View {
        let groupLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 10))
            : AnyLayout(HStackLayout(spacing: 12))
        let modeLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 4))
            : AnyLayout(HStackLayout(spacing: 4))
        let sizeLayout = isVertical
            ? AnyLayout(VStackLayout(spacing: 6))
            : AnyLayout(HStackLayout(spacing: 6))
        return groupLayout {
            // Mode icons
            modeLayout {
                ForEach(EraserMode.allCases, id: \.self) { mode in
                    Button(action: { model.eraserSettings.mode = mode }) {
                        Image(systemName: mode == .partial ? "circle.dotted" : "circle.fill")
                            .font(.title3)
                            .frame(width: 32, height: 32)
                            .background(model.eraserSettings.mode == mode ? Color.accentColor : Color.clear)
                            .foregroundColor(model.eraserSettings.mode == mode ? .white : .primary)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            .contentShape(RoundedRectangle(cornerRadius: 6))
                            .pencilHoverEffect(cornerRadius: 6)
                    }
                    .buttonStyle(.plain)
                    .help(mode == .partial ? "Partial Erase" : "Full Stroke Erase")
                    .pointingHand()
                }
            }

            sectionDivider

            // Direct menu for Erase Target: All / Pen / Sharpie / Highlighter / Fill
            Menu {
                ForEach(EraseTarget.allCases, id: \.self) { target in
                    Button {
                        model.eraserSettings.eraseTarget = target
                    } label: {
                        if model.eraserSettings.eraseTarget == target {
                            Label(target == .all ? "All Layers" : "\(target.rawValue) Only", systemImage: "checkmark")
                        } else {
                            Label(target == .all ? "All Layers" : "\(target.rawValue) Only", systemImage: eraseTargetIcon(for: target))
                        }
                    }
                }
            } label: {
                Group {
                    if isVertical {
                        VStack(spacing: 2) {
                            Image(systemName: eraseTargetIcon)
                                .font(.system(size: 13.5, weight: .semibold))
                            Text(model.eraserSettings.eraseTarget.rawValue)
                                .font(.system(size: 9, weight: .semibold))
                                .lineLimit(1)
                                .minimumScaleFactor(0.75)
                        }
                        .frame(width: 36)
                        .padding(.vertical, 5)
                    } else {
                        HStack(spacing: 5) {
                            Image(systemName: eraseTargetIcon)
                                .font(.system(size: 13.5, weight: .semibold))
                            Text(model.eraserSettings.eraseTarget.rawValue)
                                .font(.system(size: 12, weight: .semibold))
                                .lineLimit(1)
                            Image(systemName: "chevron.down")
                                .font(.system(size: 8.5, weight: .bold))
                                .opacity(0.7)
                        }
                        .padding(.horizontal, 9)
                        .frame(height: 32)
                    }
                }
                .background(model.eraserSettings.eraseTarget == .all ? Color.primary.opacity(0.08) : Color.orange)
                .foregroundColor(model.eraserSettings.eraseTarget == .all ? .primary : .white)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .help("Erase Target: \(model.eraserSettings.eraseTarget.rawValue)")
            .pointingHand()

            sectionDivider

            // Size dots + tooltips
            sizeLayout {
                ForEach([10, 20, 30, 40, 50, 60], id: \.self) { s in
                    Button(action: { model.eraserSettings.size = CGFloat(s) }) {
                        Circle()
                            .fill(Int(model.eraserSettings.size) == s ? Color.accentColor : Color.primary.opacity(0.4))
                            .frame(width: CGFloat(s) * 0.4 + 4, height: CGFloat(s) * 0.4 + 4)
                            .overlay(
                                Int(model.eraserSettings.size) == s ?
                                Circle().stroke(Color.primary, lineWidth: 1) : nil
                            )
                            .contentShape(Circle())
                            .pencilHoverEffectCircle()
                    }
                    .buttonStyle(.plain)
                    .help("Eraser Size \(s) pt")
                    .pointingHand()
                }
            }
        }
    }
}

private struct CheckerboardSwatch: View {
    var body: some View {
        Canvas { context, size in
            let cell: CGFloat = 5
            let light = Color.white
            let dark = Color.gray.opacity(0.32)
            var y: CGFloat = 0
            var row = 0
            while y < size.height {
                var x: CGFloat = 0
                var col = 0
                while x < size.width {
                    let color = (row + col).isMultiple(of: 2) ? light : dark
                    context.fill(Path(CGRect(x: x, y: y, width: cell, height: cell)), with: .color(color))
                    x += cell
                    col += 1
                }
                y += cell
                row += 1
            }
        }
    }
}
