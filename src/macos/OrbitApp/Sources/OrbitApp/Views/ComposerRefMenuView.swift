import SwiftUI
import OrbitKit

/// Floating `@` (and `#`) reference picker drawn above the composer card without taking focus away
/// from the text input (web parity: `ComposerRefMenu.tsx`, board `ios-at-interaction-mockup`).
///
/// The card measures its own rendered height through `onHeightChange` so `ComposerView` can lift it
/// cleanly above the composer card by an explicit `.offset(y: -(height + 8))` without shifting the
/// transcript or composer band in layout.
struct ComposerRefMenuView: View {
    let heading: String
    let query: String
    let rows: [ComposerRefMenuRow]
    let sessionsLoading: Bool
    let maxListHeight: CGFloat
    let onPick: (ComposerRefMenuRow) -> Void
    let onDismiss: () -> Void
    let onHeightChange: (CGFloat) -> Void
    /// The row the keyboard (↑/↓, Return, Tab) acts on; the Mac passes it, iOS has none.
    var highlightedID: String? = nil
    /// The pointer moved onto a row, so ↑/↓ continue from there (Mac).
    var onHover: ((ComposerRefMenuRow) -> Void)? = nil

    @State private var measuredListHeight: CGFloat = 0

    private static let headerHeight: CGFloat = 36
    private static let cardCornerRadius: CGFloat = 18

    private var showsInlineSessionSkeletons: Bool {
        sessionsLoading && !rows.isEmpty && !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !rows.contains(where: { $0.kind == .session })
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Self.cardCornerRadius, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            header
            Divider()
                .opacity(0.45)
                .padding(.horizontal, 10)
            contentArea
        }
        .background {
            GeometryReader { geo in
                Color.clear.onChange(of: geo.size.height, initial: true) { _, h in
                    if h > 0 { onHeightChange(h) }
                }
            }
        }
        .refMenuSurface(shape: shape)
        // The card shows only while the composer holds the keyboard. Without this, a tap on a row
        // lowered the keyboard first (`KeyboardDismissInstaller`), the card went with it, and the
        // row's pick never fired.
        .keepsKeyboardOpen()
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(heading)
    }

    private var header: some View {
        HStack(spacing: 8) {
            Text(heading)
                .font(.orbitLabel)
                .fontWeight(.semibold)
                .foregroundStyle(.secondary)
                .lineLimit(1)
            Spacer(minLength: 4)
            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 22, height: 22)
                    .background(Circle().fill(Color.primary.opacity(0.08)))
                    .frame(width: 34, height: 30, alignment: .trailing)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss reference menu")
        }
        .padding(.leading, 14)
        .padding(.trailing, 10)
        .frame(height: Self.headerHeight)
    }

    @ViewBuilder
    private var contentArea: some View {
        if rows.isEmpty && sessionsLoading {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(0..<3, id: \.self) { index in
                    skeletonRow(index: index)
                }
            }
            .padding(.vertical, 4)
        } else if rows.isEmpty {
            Text(Self.emptyHint)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
        } else {
            ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                        if let group = row.group, index == 0 || rows[index - 1].group != group {
                            groupHeader(group)
                        }
                        rowButton(row)
                    }
                    if showsInlineSessionSkeletons {
                        groupHeader("Sessions")
                        ForEach(0..<2, id: \.self) { index in
                            skeletonRow(index: index)
                        }
                    }
                }
                .padding(.vertical, 4)
                .background {
                    GeometryReader { geo in
                        Color.clear.onChange(of: geo.size.height, initial: true) { _, h in
                            measuredListHeight = h
                        }
                    }
                }
            }
            .frame(height: min(max(measuredListHeight, 52), maxListHeight))
            .scrollBounceBehavior(.basedOnSize)
            .onChange(of: highlightedID) { _, id in
                if let id { proxy.scrollTo(id) }
            }
            }
        }
    }

    #if os(macOS)
    private static let emptyHint = "Nothing matches. Keep typing, or press Esc to dismiss."
    #else
    private static let emptyHint = "Nothing matches. Keep typing, or tap \u{00D7} to dismiss."
    #endif

    private func groupHeader(_ title: String) -> some View {
        Text(title.uppercased())
            .font(.orbitSectionLabel)
            .fontWeight(.semibold)
            .tracking(0.4)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 14)
            .padding(.top, 8)
            .padding(.bottom, 2)
    }

    private func rowButton(_ row: ComposerRefMenuRow) -> some View {
        Button {
            onPick(row)
        } label: {
            HStack(spacing: 10) {
                leadingMark(for: row)
                    .frame(width: 16, alignment: .center)

                VStack(alignment: .leading, spacing: 2) {
                    Text(highlightedTitle(row.title, query: query))
                        .font(.orbitSubtext)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    if !row.subtitle.isEmpty {
                        Text(row.subtitle)
                            .font(.orbitMeta)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if row.state != nil || row.time != nil {
                    VStack(alignment: .trailing, spacing: 2) {
                        if let state = row.state {
                            Text(state)
                                .font(.orbitMeta)
                                .fontWeight(.semibold)
                                .foregroundStyle(toneColor(row.resolvedStateTone))
                                .lineLimit(1)
                                .fixedSize()
                        }
                        if let time = row.time {
                            Text(time)
                                .font(.orbitMeta)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .fixedSize()
                        }
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(ComposerRefRowButtonStyle(highlighted: row.id == highlightedID))
        .id(row.id)
        .onHover { inside in
            if inside { onHover?(row) }
        }
    }

    @ViewBuilder
    private func leadingMark(for row: ComposerRefMenuRow) -> some View {
        switch row.shape {
        case .workspace:
            Image(systemName: "folder")
                .font(.orbitLabel)
                .foregroundStyle(toneColor(row.tone))
        case .machine:
            Image(systemName: "display")
                .font(.orbitLabel)
                .foregroundStyle(toneColor(row.tone))
        case .round:
            Circle()
                .fill(toneColor(row.tone))
                .frame(width: 8, height: 8)
        case .square:
            RoundedRectangle(cornerRadius: 2, style: .continuous)
                .fill(toneColor(row.tone))
                .frame(width: 8, height: 8)
        }
    }

    private func skeletonRow(index: Int) -> some View {
        let titleWidths: [CGFloat] = [168, 136, 186]
        let subWidths: [CGFloat] = [96, 82, 112]
        return HStack(spacing: 10) {
            Circle()
                .fill(Color.primary.opacity(0.10))
                .frame(width: 8, height: 8)
                .frame(width: 16)
            VStack(alignment: .leading, spacing: 6) {
                RoundedRectangle(cornerRadius: 4, style: .continuous)
                    .fill(Color.primary.opacity(0.10))
                    .frame(width: titleWidths[index % titleWidths.count], height: 11)
                RoundedRectangle(cornerRadius: 3.5, style: .continuous)
                    .fill(Color.primary.opacity(0.06))
                    .frame(width: subWidths[index % subWidths.count], height: 9)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .accessibilityHidden(true)
    }

    private func highlightedTitle(_ title: String, query: String) -> AttributedString {
        var attributed = AttributedString(title)
        attributed.foregroundColor = .primary
        if let range = ComposerReferences.highlightRange(in: title, query: query),
           let attrRange = Range(range, in: attributed) {
            attributed[attrRange].foregroundColor = .accentColor
            attributed[attrRange].inlinePresentationIntent = .stronglyEmphasized
        }
        return attributed
    }

    private func toneColor(_ tone: ComposerRefMenuTone) -> Color {
        switch tone {
        case .run:  return .accentColor
        case .ok:   return .green
        case .wait: return .orange
        case .fail: return .red
        case .idle: return .secondary.opacity(0.55)
        }
    }
}

private struct ComposerRefRowButtonStyle: ButtonStyle {
    var highlighted = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(configuration.isPressed || highlighted ? Color.accentColor.opacity(0.12) : Color.clear)
                    .padding(.horizontal, 4)
            )
    }
}

private extension View {
    @ViewBuilder func refMenuSurface(shape: RoundedRectangle) -> some View {
        #if os(iOS)
        if #available(iOS 26.0, *) {
            self
                .clipShape(shape)
                .glassEffect(.regular, in: shape)
                .shadow(color: .black.opacity(0.14), radius: 14, y: 6)
        } else {
            self
                .background(.regularMaterial, in: shape)
                .clipShape(shape)
                .overlay(shape.strokeBorder(Color.primary.opacity(0.12), lineWidth: 1))
                .shadow(color: .black.opacity(0.14), radius: 14, y: 6)
        }
        #else
        self
            .background(OrbitTokens.Palette.bgRaised, in: shape)
            .clipShape(shape)
            .overlay(shape.strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
            .shadow(color: .black.opacity(0.14), radius: 14, y: 6)
        #endif
    }
}
