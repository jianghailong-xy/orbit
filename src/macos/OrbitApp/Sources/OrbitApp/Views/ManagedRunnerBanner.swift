import OrbitKit
import SwiftUI

/// The managed runner's state (docs/managed-runner-design.md, "Server and three client interfaces"):
/// above the composer of a workspace on the managed runner, and on Machines & models for an account
/// with no runner yet. The words are the shared display's (`ManagedRunnerLogic.display`, the same as
/// the web's), and the actions only those the server allows: Retry, Set up, and the way to the
/// runner's runtimes when what it lacks is one signed in.
struct ManagedRunnerBanner: View {
    let display: ManagedRunnerDisplay
    /// The managed runner, for the way to its runtimes; nil before a mapping exists.
    var runnerID: String? = nil
    /// Set up on an account that already has a runner or a workspace asks first (D3); the
    /// new-account landing keeps its one click.
    var confirmsSetup = false
    /// Where the server's answer takes the reader: the managed runner's own machine page (D1). Nil
    /// leaves the banner where it is.
    var onEnsured: ((String) -> Void)? = nil
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @State private var askingSetup = false

    private var managedRunner: ManagedRunnerModel? { model.managedRunner?.model(for: runnerID) }

    /// The kinds that ask for somebody's attention rather than time.
    private var attention: Bool {
        switch display.kind {
        case .failed, .waitingOperator, .removed, .removing, .notOffered, .modelUnavailable: return true
        default: return false
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center, spacing: 7) {
                if display.moving {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: attention ? "exclamationmark.circle.fill" : "circle.fill")
                        .foregroundStyle(attention ? Color.orange : Color.accentColor)
                        .imageScale(attention ? .medium : .small)
                }
                Text(display.localizedTitle(l10n)).font(.orbitProse.bold())
            }
            Text(display.localizedDetail(l10n)).font(.orbitLabel).foregroundStyle(.secondary)
            if let error = managedRunner?.errorText {
                Text(error).font(.orbitLabel).foregroundStyle(.red)
            }
            let signIn = display.signIn && managedRunner?.teamRunnerID == nil
            if display.retry || display.ensure || signIn {
                HStack(spacing: 10) {
                    if signIn, let runnerID {
                        Button(ManagedRunnerCopy.signIn(l10n)) { model.route(to: .runner(runnerID)) }
                            .buttonStyle(.bordered)
                    }
                    if display.retry {
                        Button(ManagedRunnerCopy.retry(l10n)) { Task { await managedRunner?.retry() } }
                            .buttonStyle(.borderedProminent)
                            .disabled(managedRunner?.acting == true)
                    }
                    if display.ensure {
                        Button(ManagedRunnerCopy.ensure(l10n)) {
                            if confirmsSetup { askingSetup = true } else { ensure() }
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(managedRunner?.acting == true)
                    }
                }
                .padding(.top, 2)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .composerBandWash(attention ? .orange : .accentColor, opacity: 0.09)
        .accessibilityElement(children: .contain)
        .orbitConfirmation(ManagedRunnerCopy.Confirm.title(l10n), isPresented: $askingSetup) {
            Button(ManagedRunnerCopy.Confirm.action(l10n)) { ensure() }
            Button(ManagedRunnerCopy.Confirm.cancel(l10n), role: .cancel) {}
        } message: {
            Text(ManagedRunnerCopy.Confirm.body(l10n))
        }
    }

    /// One press, one idempotency key (`ManagedRunnerModel.ensure`). The accepted answer names the
    /// runner; where a caller asked for it, that is where the reader lands.
    private func ensure() {
        Task { await model.managedRunner?.ensure(then: onEnsured) }
    }
}
