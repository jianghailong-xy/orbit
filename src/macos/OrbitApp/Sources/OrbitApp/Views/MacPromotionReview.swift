#if os(macOS)
import SwiftUI
import OrbitKit

/// Web's review dialog (`ReviewCard`): the title and the close button, the rows, which scroll once
/// they outgrow the window, and the answers under them.
struct MacReviewWindow<Rows: View, Foot: View>: View {
    let title: String
    @ViewBuilder let rows: () -> Rows
    @ViewBuilder let foot: () -> Foot

    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    @State private var hoveringClose = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: 8) {
                Text(title)
                    .font(.orbitProjectCardTitle).foregroundStyle(OrbitTokens.Palette.text1)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 20)
                Button { dismiss() } label: {
                    Image(systemName: "xmark").font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text3)
                        .frame(width: 32, height: 32)
                        .background(hoveringClose ? OrbitTokens.Palette.bgHover : .clear,
                                    in: RoundedRectangle(cornerRadius: 10))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .keyboardShortcut(.cancelAction)
                .onHover { hoveringClose = $0 }
                .accessibilityLabel(l10n.t(OrbitL10n.Common.close))
                .padding(.top, 12)
            }
            .padding(.leading, 24).padding(.trailing, 12).padding(.bottom, 8)
            CappedHeight(cap: 540) {
                ScrollView {
                    rows()
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 14).padding(.top, 10).padding(.bottom, 12)
                        .textSelection(.enabled)
                }
                .scrollBounceBehavior(.basedOnSize)
            }
            .padding(.horizontal, 24)
            VStack(alignment: .leading, spacing: 0) { foot() }
                .padding(.horizontal, 24).padding(.bottom, 10)
        }
        .frame(width: 720)
        .background(OrbitTokens.Palette.bgRaised)
    }
}

/// As tall as what it holds, up to a cap.
private struct CappedHeight: Layout {
    let cap: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let ideal = subviews.first?.sizeThatFits(.init(width: proposal.width, height: nil)) ?? .zero
        return CGSize(width: proposal.width ?? ideal.width, height: min(ideal.height, cap))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: .init(bounds.size))
    }
}

/// A merge's rows: web's label column with the value beside it (`.criteria-decision-kv`).
struct MacPromotionRows: View {
    let rows: [PromotionReviewRows.Row]

    private typealias Palette = OrbitTokens.Palette

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(rows, id: \.label) { row in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(row.label).foregroundStyle(Palette.text3)
                        .frame(width: 84, alignment: .leading)
                    VStack(alignment: .leading, spacing: 5) {
                        HStack(alignment: .center, spacing: 6) {
                            if row.spins { ProgressView().controlSize(.mini) }
                            row.runs.map(text).reduce(Text("")) { $0 + $1 }
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        ForEach(Array(row.bullets.enumerated()), id: \.offset) { _, bullet in
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text("•")
                                Text(bullet).fixedSize(horizontal: false, vertical: true)
                            }
                            .padding(.leading, 6)
                        }
                    }
                    .foregroundStyle(Palette.text2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .font(.orbitNote)
        .lineSpacing(5)
    }

    private func text(_ run: PromotionReviewRows.Run) -> Text {
        switch run.face {
        case .plain: return Text(run.text)
        case .mono: return Text(run.text).font(.orbitMonoCompact)
        case .ok: return Text(run.text).fontWeight(.semibold).foregroundColor(OrbitTokens.Menu.successFg)
        case .bad: return Text(run.text).fontWeight(.semibold).foregroundColor(Palette.error)
        case .warn: return Text(run.text).fontWeight(.semibold).foregroundColor(Palette.warning)
        }
    }
}
#endif
