import OrbitKit
import SwiftUI

/// The offer of Orbit's own model under a held first message (web `OrbitModelCard`, docs/orbit-models-design.md §3).
/// Start free accepts the free credit and sends the message in one press; Connect your own turns the card into the ways
/// to connect one, with the message still held.
struct OrbitModelOfferCard: View {
    @Environment(\.l10n) private var l10n
    let draft: ConsoleModel
    let modelName: String

    var body: some View {
        OrbitModelCardFrame(tint: .accentColor) {
            if draft.orbitConnecting {
                ConnectOwnModel(runnerID: draft.runnerID, engines: draft.runnerEngines,
                                keyPage: draft.webConnectProviderURL(), back: l10n.t(OrbitL10n.Sessions.orbitOfferBack),
                                onBack: { draft.orbitConnecting = false },
                                onSignedIn: { engine in Task { await draft.sendHeldMessage(on: engine) } })
            } else {
                offer
            }
        }
        .accessibilityIdentifier("orbit-model-offer")
    }

    @ViewBuilder
    private var offer: some View {
        Text(l10n.t(OrbitL10n.Sessions.freeTrialCardTitle)).font(.orbitProse.bold())
        Text(l10n.t(OrbitL10n.Sessions.orbitOfferTry,
                    ["model": .text(modelName), "amount": .text(OrbitModels.freeUse)]))
            .font(.orbitProse)
            .fixedSize(horizontal: false, vertical: true)
        Text(l10n.t(OrbitL10n.Sessions.orbitOfferFine))
            .font(.orbitLabel).foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        if let error = draft.orbitStartError {
            Text(l10n.t(OrbitL10n.Sessions.orbitOfferFailed, ["error": .text(error)]))
                .font(.orbitLabel).foregroundStyle(.red)
                .fixedSize(horizontal: false, vertical: true)
        }
        FlowLayout(spacing: 8) {
            Button { Task { await draft.startOnOrbitModel() } } label: {
                HStack(spacing: 6) {
                    if draft.orbitStarting { ProgressView().controlSize(.small) }
                    Text(l10n.t(OrbitL10n.Sessions.orbitOfferStart))
                }
            }
            .buttonStyle(.borderedProminent)
            Button(l10n.t(OrbitL10n.Sessions.freeTrialConnect)) { draft.orbitConnecting = true }
                .buttonStyle(.bordered)
        }
        .disabled(draft.orbitStarting)
    }
}

/// Why Orbit's own models stopped the agent (web `OrbitModelsStopCard`). The one way on it offers is a model of the
/// person's own; once the conversation has moved on (`live` false) the card is history and offers nothing.
struct OrbitModelsStopCardView: View {
    @Environment(\.l10n) private var l10n
    let stop: OrbitModelsStop
    let live: Bool
    let console: ConsoleModel?
    @State private var connecting = false

    var body: some View {
        OrbitModelCardFrame(tint: .orange) {
            Label(stop.title(l10n), systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange).font(.orbitProse.bold())
            Text(stop.body(l10n)).font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if live, let console {
                if connecting {
                    ConnectOwnModel(runnerID: console.runnerID, engines: console.runnerEngines,
                                    keyPage: console.webConnectProviderURL(), back: l10n.t(OrbitL10n.Common.close),
                                    onBack: { connecting = false }, onSignedIn: { _ in connecting = false })
                } else {
                    Button(l10n.t(OrbitL10n.Sessions.freeTrialConnect)) { connecting = true }
                        .buttonStyle(.borderedProminent)
                }
            }
        }
        .accessibilityIdentifier("orbit-models-stop")
    }
}

private struct OrbitModelCardFrame<Content: View>: View {
    let tint: Color
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 8) { content }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
            .accessibilityElement(children: .contain)
    }
}

/// The ways to a model of one's own: a sign-in on this machine, in place, or an API key, added in the web app (web
/// `ConnectStep`).
struct ConnectOwnModel: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL
    let runnerID: String?
    let engines: [RunnerEngineHealth]?
    /// Where an API key is added, in the web app.
    let keyPage: URL
    let back: String
    let onBack: () -> Void
    let onSignedIn: (LoginEngine) -> Void
    @State private var signingIn: LoginEngine?

    var body: some View {
        Text(l10n.t(OrbitL10n.Sessions.freeTrialConnectTitle)).font(.orbitProse.bold())
        if let engine = signingIn, let runnerID {
            RunnerSignInView(runnerID: runnerID, engine: engine, autoStart: true, onClose: { signingIn = nil },
                             onSignedIn: { onSignedIn(engine) })
        } else {
            ForEach(MachineSetup.installedLogins(engines)) { engine in
                option(l10n.t(OrbitL10n.Sessions.freeTrialSignIn, ["engine": .text(engine.displayName)]),
                       meta: l10n.t(OrbitL10n.Sessions.freeTrialSignInMeta)) { signingIn = engine }
            }
            option(l10n.t(OrbitL10n.Sessions.freeTrialAddKey), meta: l10n.t(OrbitL10n.Sessions.freeTrialAddKeyMeta)) {
                openURL(keyPage)
            }
            Button(back, action: onBack).buttonStyle(.bordered)
        }
    }

    private func option(_ title: String, meta: String, press: @escaping () -> Void) -> some View {
        Button(action: press) {
            HStack {
                Text(title)
                Spacer(minLength: 8)
                Text(meta).font(.orbitLabel).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 40)
            .contentShape(Rectangle())
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.3)))
        }
        .buttonStyle(.plain)
    }
}
