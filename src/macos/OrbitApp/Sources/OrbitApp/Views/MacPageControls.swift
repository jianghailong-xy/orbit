#if os(macOS)
import SwiftUI
import OrbitKit

// The web's controls on the Mac's Projects, project and Tasks pages (project "macOS client matches the web"):
// the Orbit button, the segmented filter, the search field and the card, drawn with the web's sizes and colours.

/// `.orbit-button`: 32 high on 10pt corners (24 on 6 when small). `primary` is filled with the brand, `bordered` is
/// the framed default, `text` has no frame, `danger` is red words with no frame.
struct MacWebButtonStyle: ButtonStyle {
    enum Kind { case primary, bordered, text, danger, link }
    var kind: Kind = .bordered
    var small = false

    func makeBody(configuration: Configuration) -> some View {
        MacWebButtonBody(configuration: configuration, kind: kind, small: small)
    }
}

private struct MacWebButtonBody: View {
    let configuration: ButtonStyle.Configuration
    let kind: MacWebButtonStyle.Kind
    let small: Bool
    @Environment(\.isEnabled) private var enabled
    @State private var hovering = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: small ? OrbitTokens.Radius.row : OrbitTokens.Radius.card, style: .continuous)
        configuration.label
            .font(small ? .orbitLabel : .orbitListTitle)
            .lineLimit(1)
            .fixedSize()
            .foregroundStyle(ink)
            .padding(.horizontal, kind == .link ? 0 : (small ? 8 : 14))
            .frame(height: small ? 24 : 32)
            .background(fill, in: shape)
            .overlay(shape.strokeBorder(kind == .bordered ? OrbitTokens.Palette.border : Color.clear, lineWidth: 1))
            .opacity(enabled ? (configuration.isPressed ? 0.75 : 1) : 0.45)
            .contentShape(shape)
            .onHover { hovering = $0 }
    }

    private var ink: Color {
        switch kind {
        case .primary: return .white
        case .bordered, .text: return OrbitTokens.Palette.text1
        case .danger: return OrbitTokens.Palette.errorSolid
        case .link: return OrbitTokens.Palette.brand
        }
    }

    private var fill: Color {
        switch kind {
        case .primary: return OrbitTokens.Palette.brand.opacity(hovering ? 0.9 : 1)
        case .link: return .clear
        default: return hovering && enabled ? OrbitTokens.Palette.bgHover : .clear
        }
    }
}

/// `.orbit-segmented`: a muted track, the picked segment a raised white one in the brand's ink.
struct MacSegmented<Value: Hashable>: View {
    struct Option: Identifiable {
        let value: Value
        let label: String
        var count: Int? = nil
        var alarm = false
        var id: Value { value }
    }

    let options: [Option]
    let selection: Value
    /// Each segment the same width (the projects filter), else each as wide as its words (the task tabs).
    var equalWidths = false
    let select: (Value) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(options) { option in
                segment(option)
            }
        }
        .padding(2)
        .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
    }

    private func segment(_ option: Option) -> some View {
        let on = option.value == selection
        return Button { select(option.value) } label: {
            HStack(spacing: 6) {
                Text(option.label)
                    .font(.orbitListTitle)
                    .foregroundStyle(on ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
                if let count = option.count {
                    Text(count.formatted())
                        .font(.orbitBadge)
                        .monospacedDigit()
                        .foregroundStyle(option.alarm ? OrbitTokens.Palette.errorSolid : (on ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text3))
                        .padding(.horizontal, 5)
                        .frame(minWidth: 16, minHeight: 16)
                        .background(on ? OrbitTokens.Palette.brandTint : OrbitTokens.Palette.borderSubtle, in: Capsule())
                }
            }
            .lineLimit(1)
            .padding(.horizontal, 11)
            .frame(maxWidth: equalWidths ? .infinity : nil, minHeight: 28)
            .background {
                if on {
                    RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous)
                        .fill(OrbitTokens.Palette.bgBase)
                        .shadow(color: .black.opacity(0.08), radius: 2, y: 1)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// The web's search field: a framed box with a magnifier, a clear button once it has words.
struct MacSearchField: View {
    let prompt: String
    @Binding var text: String
    var height: CGFloat = 32

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text4)
            TextField(prompt, text: $text)
                .textFieldStyle(.plain)
                .font(height < 30 ? .orbitSubtext : .orbitListTitle)
            if !text.isEmpty {
                Button { text = "" } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.plain)
                    .foregroundStyle(OrbitTokens.Palette.text4)
                    .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, 10)
        .frame(height: height)
        .overlay(RoundedRectangle(cornerRadius: height < 30 ? OrbitTokens.Radius.row : OrbitTokens.Radius.field, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
        .accessibilityElement(children: .contain)
    }
}

/// The web's `Select`: a framed 32pt box with the picked option's words and a chevron, opening a menu of the options.
struct MacWebSelect<Value: Hashable>: View {
    struct Option: Identifiable {
        let value: Value
        let label: String
        var id: Value { value }
    }

    let label: String
    let options: [Option]
    @Binding var selection: Value
    /// The box's width, as the web's `style={{ width }}`; nil fits the words.
    var width: CGFloat? = nil
    /// The box spans the width it is given (the web's full-width Select).
    var fills = false

    var body: some View {
        Menu {
            ForEach(options) { option in
                Button(option.label) { selection = option.value }
            }
        } label: {
            HStack(spacing: 6) {
                Text(options.first { $0.value == selection }?.label ?? "")
                    .font(.orbitListTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                Spacer(minLength: 6)
                Image(systemName: "chevron.down")
                    .font(.orbitChevronFine)
                    .foregroundStyle(OrbitTokens.Palette.text3)
            }
            .padding(.horizontal, 11)
            .frame(width: width, height: 32)
            .frame(maxWidth: fills ? .infinity : nil)
            .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize(horizontal: !fills, vertical: true)
        .accessibilityLabel(label)
    }
}

/// A page's card (`.orbit-card`): white on a subtle 1pt edge, 10pt corners.
struct MacCard<Content: View>: View {
    var padding: CGFloat = 18
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            content
        }
        .padding(padding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
    }
}

/// A label and its value across a card, where the project page's list drew `LabeledContent` that way.
struct MacTrailingValueStyle: LabeledContentStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            configuration.label
            Spacer(minLength: 8)
            configuration.content.foregroundStyle(OrbitTokens.Palette.text2)
        }
    }
}
#endif
