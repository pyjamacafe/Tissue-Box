import SwiftUI

struct HelpView: View {
    @Environment(\.dismiss) private var dismiss
    var onStartWalkthrough: (() -> Void)? = nil

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    // Header
                    HStack(spacing: 14) {
                        Image("logo")
                            .resizable()
                            .aspectRatio(contentMode: .fit)
                            .frame(width: 44, height: 44)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Whiteboard Guide")
                                .font(.system(size: 20, weight: .bold, design: .rounded))
                            Text("Quick sketching like on a café napkin — everything you need at a glance.")
                                .font(.caption)
                                .foregroundColor(.secondary)
                        }
                        Spacer()
                        LiquidGlassContainer(spacing: 8) {
                            HStack(spacing: 8) {
                                Link(destination: AboutView.reportIssueURL()) {
                                    Label("Report Issue", systemImage: "ladybug")
                                        .font(.system(size: 12, weight: .semibold))
                                        .padding(.horizontal, 11)
                                        .padding(.vertical, 7)
                                        .liquidGlassInteractiveCapsule()
                                }
                                .pointingHand()
                                if let onStartWalkthrough {
                                    Button {
                                        dismiss()
                                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                                            onStartWalkthrough()
                                        }
                                    } label: {
                                        Label("Visual Tour", systemImage: "sparkles")
                                            .font(.system(size: 12, weight: .semibold))
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 2)
                                    }
                                    .liquidGlassProminentButton()
                                    .pointingHand()
                                }
                            }
                        }
                    }
                    .padding(.bottom, 2)

                    // Drawing Tools
                    helpCard("Drawing Tools", icon: "paintbrush.pointed") {
                        ToolGuideRow(icon: "pencil.tip", color: .blue, title: "Pen", key: "P",
                                     detail: "Smooth vector strokes with 8 theme-adaptive colors and adjustable width.")
                        Divider().opacity(0.4)
                        ToolGuideRow(icon: "pencil.line", color: .orange, title: "Sharpie", key: "S",
                                     detail: "Bold two-pass glow/core stroke with its own independent color presets.")
                        Divider().opacity(0.4)
                        ToolGuideRow(icon: "highlighter", color: .yellow, title: "Highlighter", key: "M",
                                     detail: "No-overlap translucent highlighter layer that never darkens when strokes overlap, with adjustable width and opacity.")
                        Divider().opacity(0.4)
                        ToolGuideRow(icon: "paint.bucket.classic", color: .teal, title: "Fill", key: "F",
                                     detail: "Tap inside any closed stroke or shape to fill it cleanly without bleeding. Tap the swatch to cycle opacity (25%–100%), or use the icons to cycle gap-closing (Strict / Auto / Wide) and Replace vs. Blend mode.")
                        Divider().opacity(0.4)
                        ToolGuideRow(icon: "square.on.circle", color: .green, title: "Shapes", key: "R",
                                     detail: "Drag to create crisp rectangles, ellipses, triangles, diamonds, lines, and arrows. Hold ⇧ while dragging for perfect squares, circles, or 15° angles; toggle translucent fill in options.")
                        Divider().opacity(0.4)
                        ToolGuideRow(icon: "character.textbox", color: .cyan, title: "Text", key: "T",
                                     detail: "Click or tap anywhere to add a monospace text label with Markdown support (# headings, **bold**, *italic*, ~~strike~~, `code`, lists, and checklists). While typing, use ⌘B / ⌘I / ⌘U / ⌘⇧X / ⌘E to format text; press Enter for a new line, Tab to indent, and Esc (or ⌘Enter) to save and exit.")
                        Divider().opacity(0.4)
                        ToolGuideRow(icon: "eraser", color: .pink, title: "Eraser", key: "E",
                                     detail: "Switch between Full Stroke and Partial erase, tap the layer icon (or press 0–4) to target All, Pen, Sharpie, Fill, or Highlighter.")
                        Divider().opacity(0.4)
                        ToolGuideRow(icon: "lasso", color: .purple, title: "Select", key: "V / ⇧S",
                                     detail: "Switch between Pointer / Marquee (V) and freehand Lasso (⇧S) in Select options. Tap any pen, sharpie, fill, shape, or image to select it, or drag around multiple items. Tap free space or press Esc to unselect; drag to move, drag the top handle to rotate (hold ⇧ for 15° steps), or double-tap for Copy/Paste/Delete.")
                        Divider().opacity(0.4)
                        ToolGuideRow(icon: "rectangle.stack", color: .indigo, title: "Scenes", key: "⇧X",
                                     detail: "Bookmark regions of your board to jump between views like slides. Use ‹ / › (or , / .) to navigate; swipe left to delete, swipe right to rename, or hold and drag to reorder.")
                    }

                    // Keyboard Shortcuts
                    helpCard("Keyboard Shortcuts", icon: "keyboard") {
                        VStack(alignment: .leading, spacing: 10) {
                            shortcutSubgroup("Canvas & Colors", rows: [
                                ("Color preset 1–9 (9 = Custom)", "1 – 9"),
                                ("Eraser target (All / Pen / Sharpie / Fill / Highlighter)", "E, 0–4"),
                                ("Add scene", "⇧X"),
                                ("Previous / Next scene", ", / ."),
                                ("Toggle toolbar", "Tab"),
                                ("Undo / Redo", "⌘Z / ⌘⇧Z"),
                                ("Cut / Copy / Paste", "⌘X / ⌘C / ⌘V"),
                                ("Bring to Front / Send to Back", "⌘] / ⌘["),
                                ("Bring Forward / Send Backward", "⌥⌘] / ⌥⌘["),
                                ("Delete selected", "⌫"),
                                ("Clear selection", "Esc"),
                                ("Import image", "⌘I"),
                                ("Resize selected image", "⌘+ / ⌘-"),
                            ])
                            Divider().opacity(0.4)
                            shortcutSubgroup("Text Formatting (while editing)", rows: [
                                ("Bold / Italic / Underline", "⌘B / ⌘I / ⌘U"),
                                ("Strikethrough / Inline code", "⌘⇧X / ⌘E"),
                                ("New line / Indent", "↩ / Tab"),
                                ("Save & exit", "Esc / ⌘↩"),
                            ])
                            Divider().opacity(0.4)
                            shortcutSubgroup("Files & Library", rows: [
                                ("Back to Home", "H / ⌘W"),
                                ("New board", "⌘N"),
                                ("Search boards", "⌘F"),
                                ("Save / Open .wb", "⌘S / ⌘O"),
                            ])
                        }
                    }

                    // Tips & Gestures
                    helpCard("Gestures & Tips", icon: "hand.draw") {
                        TipRow(icon: "hand.point.up.left", text: "Tap a tool to open its color, width, opacity, or eraser options.")
                        Divider().opacity(0.4)
                        TipRow(icon: "applepencil", text: "Apple Pencil double-tap toggles Eraser (iPad & macOS Sidecar); Apple Pencil Pro squeeze cycles tools on iPad.")
                        Divider().opacity(0.4)
                        TipRow(icon: "arrow.up.left.and.arrow.down.right", text: "Pan the infinite canvas by scrolling (Mac), two-finger dragging (iPad), or single-finger dragging when using Apple Pencil; pinch to zoom.")
                        Divider().opacity(0.4)
                        TipRow(icon: "square.and.arrow.up", text: "Export any board as portable .wb, transparent high-DPI PNG, or vector PDF from the More menu.")
                    }

                    // Feedback & Issue Reporting
                    helpCard("Feedback & Issue Reporting", icon: "ladybug") {
                        HStack(alignment: .center, spacing: 12) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text("Found a bug or something feels off?")
                                    .font(.system(size: 13, weight: .semibold))
                                Text("Open a GitHub issue with your version and OS pre-filled. If the app is misbehaving, enable Diagnostic Logs in Settings and attach \(DiagnosticLogger.shared.displayPath).")
                                    .font(.caption)
                                    .foregroundColor(.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            Spacer()
                            Link(destination: AboutView.reportIssueURL()) {
                                Label("Report on GitHub", systemImage: "arrow.up.right.square")
                                    .font(.caption.weight(.semibold))
                                    .foregroundColor(.white)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 7)
                                    .liquidGlassInteractiveCapsule(tint: .accentColor)
                            }
                            .pointingHand()
                        }
                    }

                    // About & License
                    helpCard("About & License", icon: "info.circle") {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Open-source under the MIT License")
                                    .font(.system(size: 13, weight: .medium))
                                Text("Copyright © 2025-2026 Piyush Itankar")
                                    .font(.caption)
                                    .foregroundColor(.secondary)
                            }
                            Spacer()
                            Link(destination: AboutView.repoURL) {
                                Label("GitHub", systemImage: "arrow.up.right.square")
                                    .font(.caption.weight(.medium))
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 5)
                                    .liquidGlassInteractiveCapsule()
                            }
                            .pointingHand()
                        }
                    }
                }
                .padding(22)
            }
            .liquidGlassSoftScrollEdges(.vertical)
            .navigationTitle("Help")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .pointingHand()
                }
            }
        }
        .frame(minWidth: 520, minHeight: 580)
    }

    private func helpCard<Content: View>(
        _ title: String,
        icon: String,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(title, systemImage: icon)
                .font(.system(size: 13, weight: .semibold))
                .foregroundColor(.secondary)
                .textCase(.uppercase)

            VStack(alignment: .leading, spacing: 8) {
                content()
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.primary.opacity(0.04))
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.primary.opacity(0.08), lineWidth: 0.5))
        }
    }

    private func shortcutSubgroup(_ heading: String, rows: [(String, String)]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(heading)
                .font(.caption.weight(.semibold))
                .foregroundColor(.secondary)
            ForEach(rows, id: \.0) { title, key in
                HStack {
                    Text(title)
                        .font(.system(size: 13))
                    Spacer()
                    Keycap(key)
                }
            }
        }
    }
}

private struct ToolGuideRow: View {
    let icon: String
    let color: Color
    let title: String
    let key: String
    let detail: String

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 14, weight: .semibold))
                .foregroundColor(color)
                .frame(width: 28, height: 28)
                .background(color.opacity(0.14))
                .clipShape(RoundedRectangle(cornerRadius: 7))

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(title)
                        .font(.system(size: 13, weight: .semibold))
                    Keycap(key)
                }
                Text(detail)
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
    }
}

private struct TipRow: View {
    let icon: String
    let text: String

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: icon)
                .font(.system(size: 12))
                .foregroundColor(.accentColor)
                .frame(width: 20, height: 20)
            Text(text)
                .font(.system(size: 12.5))
                .foregroundColor(.primary.opacity(0.9))
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
    }
}

private struct Keycap: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text)
            .font(.system(size: 11, weight: .medium, design: .monospaced))
            .foregroundColor(.secondary)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(Color.primary.opacity(0.08))
            .clipShape(RoundedRectangle(cornerRadius: 5))
    }
}
