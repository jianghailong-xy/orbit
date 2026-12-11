import SwiftUI
import OrbitKit

/// In the Update card's place on a runner the account's Beta updates holds back from a newer beta (`betaHeld`,
/// docs/runner-beta-updates-design.md, "What the owner sees"), self-managed or Orbit Cloud alike: the beta it is held
/// from, and a button that opens Settings › General at the Beta updates row. No Update Now: the hold is the account's
/// choice, not something to override here. The web's `BetaHeldCard`.
struct RunnerBetaHeldSection: View {
    let latest: String
    @Environment(AppModel.self) private var model

    var body: some View {
        Section {
            Text(RunnerPageCopy.runnerBetaHeldTitle(latest: latest))
                .fontWeight(.semibold)
                .padding(.vertical, 4)
                .listRowBackground(Color.orange.opacity(0.08))
                .accessibilityIdentifier("runner-beta-held")
            Button {
                if let place = SettingsFromConversation.place("acceptBetaUpdates") { model.openSettings(at: place) }
            } label: {
                #if os(iOS)
                Text(RunnerPageCopy.RUNNER_BETA_HELD_ACTION).frame(maxWidth: .infinity)
                #else
                Text(RunnerPageCopy.RUNNER_BETA_HELD_ACTION)
                #endif
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("runner-beta-held-open")
        }
    }
}
