import SwiftUI
import OrbitKit

/// Later ▾ (docs/runner-update-drain-design.md §2): put the update a runner drains for off for an
/// hour, until tonight 02:00 or until tomorrow 09:00. The Mac draws the web's menu (board 3 ⑦); iOS
/// asks board 5's three choices through `orbitConfirmation`, an alert on a phone and a panel on a
/// tablet. `change` is the postponed card's Change ▾. The runner ends its drain at once; the runners
/// are read again so the card and what waited move on.
struct RunnerUpdateLaterControl: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app
    let runnerID: String
    var version: String?
    var machine: String?
    var change = false
    @State private var sheet = false
    @State private var busy = false
    @State private var failure: String?

    private var title: String { change ? RunnerPageCopy.updateChange(l10n) : RunnerPageCopy.updateLater(l10n) }

    var body: some View {
        control
            .disabled(busy)
            .alert(RunnerPageCopy.updatePostponeFailed(l10n), isPresented: Binding(
                get: { failure != nil }, set: { if !$0 { failure = nil } })) {
                Button(l10n.t(OrbitL10n.Common.ok), role: .cancel) { failure = nil }
            } message: {
                Text(failure ?? "")
            }
            .accessibilityIdentifier("runner-update-later")
    }

    #if os(iOS)
    @ViewBuilder private var control: some View {
        Button { sheet = true } label: { Text(title + "…").frame(maxWidth: .infinity) }
            .buttonStyle(.bordered)
            // Asked through the app's one confirmation style (ConfirmationStyle.swift): an alert on a
            // phone, the anchored panel on a tablet.
            .orbitConfirmation(RunnerUpdateLater.sheetMessage(version: version, machine: machine, l10n: l10n),
                               isPresented: $sheet) {
                ForEach(RunnerUpdateLater.sheetRows(now: Date(), l10n: l10n), id: \.choice) { row in
                    Button(row.label) { postpone(row.until) }
                }
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
            }
    }
    #else
    @ViewBuilder private var control: some View {
        OrbitMenu(align: .trailing, minWidth: 210) {
            for row in RunnerUpdateLater.menuRows(now: Date(), l10n: l10n) {
                OrbitMenuAction(row.label, trailing: row.detail.map { .text($0) }) {
                    postpone(row.until)
                }
            }
        } label: { isOpen in
            HStack(spacing: 4) {
                Text(title)
                    .font(.orbitListTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Image(systemName: "chevron.down")
                    .font(.orbitChevronFine)
                    .foregroundStyle(OrbitTokens.Palette.text3)
            }
            .padding(.horizontal, 12)
            .frame(height: 30)
            .background(isOpen ? OrbitTokens.Palette.bgHover : OrbitTokens.Palette.bgBase,
                        in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
        }
        .fixedSize()
    }
    #endif

    private func postpone(_ until: Date) {
        busy = true
        Task {
            failure = await app.runners?.postponeUpdate(runnerID, until: until)
            busy = false
        }
    }
}
