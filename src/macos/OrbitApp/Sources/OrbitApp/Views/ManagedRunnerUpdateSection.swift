import SwiftUI
import OrbitKit

/// Orbit Cloud's Update card (docs/managed-runner-update-now-design.md, board 5): a newer build is available,
/// restarting into it, or updated. Update Now… asks the server first; a busy runner answers with the turns and
/// background jobs it would stop, which the confirmation names before the red button interrupts them.
/// Driven by the managed status's `update`; no card for a runner on the current build.
struct ManagedRunnerUpdateSection: View {
    let managedRunner: ManagedRunnerModel
    /// Told `Restarting…` once the server took it.
    var onNotice: ((String) -> Void)? = nil
    @State private var asking: ManagedRunnerUpdateLogic.Confirmation?
    @State private var failure: String?
    /// The machine page's row width (A26), set on its Form; zero leaves the card where the grouped style draws it.
    @Environment(\.machineFormMinWidth) private var machineFormMinWidth
    @Environment(\.l10n) private var l10n

    var body: some View {
        // The account's Beta updates holds it back from a newer beta (docs/runner-beta-updates-design.md): that line, in this card's place.
        if let latest = RunnerBetaHeld.held(managedRunner.status?.betaHeld) {
            RunnerBetaHeldSection(latest: latest)
        } else if let card = ManagedRunnerUpdateLogic.card(status: managedRunner.status, updated: managedRunner.updated,
                                                      pendingTurns: managedRunner.pending?.interruptedTurns, l10n: l10n) {
            Section {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(card.title).fontWeight(.semibold)
                        Spacer(minLength: 8)
                        Text(card.tag)
                            .font(.orbitLabel)
                            .foregroundStyle(card.warn ? RunnerInk.amber : Color.secondary)
                            .lineLimit(1)
                    }
                    if !card.body.isEmpty {
                        Text(card.body).foregroundStyle(Color.secondary)
                    }
                }
                .padding(.vertical, 4)
                .listRowBackground(card.warn ? Color.orange.opacity(0.08) : nil)
                if card.canUpdateNow {
                    Button { press(card) } label: {
                        #if os(iOS)
                        Text(RunnerPageCopy.updateNow(l10n)).frame(maxWidth: .infinity)
                        #else
                        Text(RunnerPageCopy.updateNow(l10n))
                        #endif
                    }
                    .buttonStyle(.bordered)
                    .disabled(managedRunner.acting)
                    .accessibilityIdentifier("runner-update-now")
                    .orbitConfirmation({ $0.title }, isPresented: askingShown, presenting: asking) { confirmation in
                        Button(confirmation.confirm, role: .destructive) { interrupt(turns: confirmation.turns.count, build: confirmation.build) }
                        Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
                    } message: { confirmation in
                        Text(confirmation.message)
                    }
                    .alert(RunnerPageCopy.updateNowFailed(l10n), isPresented: Binding(
                        get: { failure != nil }, set: { if !$0 { failure = nil } })) {
                        Button(l10n.t(OrbitL10n.Common.ok), role: .cancel) { failure = nil }
                    } message: {
                        Text(failure ?? "")
                    }
                }
            }
            .modifier(MachineFormColumn(minWidth: machineFormMinWidth))
        }
    }

    private var askingShown: Binding<Bool> {
        Binding(get: { asking != nil }, set: { if !$0 { asking = nil } })
    }

    /// Ask without interrupting: an idle runner restarts at once, a busy one answers with what it would stop.
    private func press(_ card: ManagedRunnerUpdateLogic.Card) {
        Task {
            switch await managedRunner.updateNow(interruptTurns: false, turns: 0, to: card.build) {
            case .started:
                onNotice?(RunnerPageCopy.managedUpdateRestartingTitle(
                    build: ManagedRunnerUpdateLogic.buildName(card.build, l10n: l10n), l10n: l10n))
            case .busy(let busy):
                asking = ManagedRunnerUpdateLogic.confirmation(busy, build: card.build, now: Date(), l10n: l10n)
            case .failed(let reason):
                failure = reason
            }
        }
    }

    private func interrupt(turns: Int, build: ManagedRunnerBuild) {
        Task {
            switch await managedRunner.updateNow(interruptTurns: true, turns: turns, to: build) {
            case .started:
                break
            case .busy, .failed:
                failure = RunnerPageCopy.updateNowFailed(l10n)
            }
        }
    }
}
