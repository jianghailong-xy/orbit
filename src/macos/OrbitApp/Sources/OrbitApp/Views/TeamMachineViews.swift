import SwiftUI
import OrbitKit

// The Team Cloud Machine (docs/mocks/team-accounts, board 14): what a list, its page and a session on it say of the one
// machine every member shares, which uses only the team's keys.

extension AppModel {
    /// The team's keys as its admins read them; nil until they are read.
    var teamKeys: [ConfiguredProvider]? { agents?.ownKeysState.hasLoaded == true ? agents?.ownKeys : nil }

    var teamMachineNeedsKey: Bool {
        TeamMachines.needsKey(runners?.runners ?? [], keys: teamKeys, manages: accounts.manages)
    }

    /// Set up my Cloud Machine, beside the Team Cloud Machine.
    var offersOwnMachine: Bool {
        TeamMachines.offersOwn(TeamMachines.shared(runners?.runners ?? [])?.canEnsureOwnMachine, role: accounts.team?.role)
    }

    /// Connect a provider, which is the web's form.
    var newProviderURL: URL? {
        guard let baseURL, let slug = accounts.team?.slug else { return nil }
        return baseURL.appendingPathComponent("a").appendingPathComponent(slug)
            .appendingPathComponent("settings/providers/new")
    }
}

// MARK: in a list

/// Under the Team Cloud Machine, for an admin of a team with no key on.
struct TeamMachineAddKeyRow: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL

    var body: some View {
        Button { if let url = model.newProviderURL { openURL(url) } } label: {
            TeamMachineActionLabel(title: l10n.t(OrbitL10n.Settings.teamMachineAddKey),
                                   detail: l10n.t(OrbitL10n.Settings.teamMachineAddKeyDetail))
        }
        .runnerRowButtonStyle()
        .accessibilityIdentifier("team-machine-add-key")
    }
}

/// For a member with no Cloud Machine of their own. `onEnsured` gets the machine the server made.
struct TeamMachineSetUpRow: View {
    var onEnsured: ((String) -> Void)?
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    var body: some View {
        Button { Task { await model.managedRunner?.ensure(offered: true, then: onEnsured) } } label: {
            TeamMachineActionLabel(title: l10n.t(OrbitL10n.Settings.teamMachineSetUp),
                                   detail: l10n.t(OrbitL10n.Settings.teamMachineSetUpDetail),
                                   error: model.managedRunner?.errorText)
        }
        .runnerRowButtonStyle()
        .disabled(model.managedRunner?.acting == true)
        .accessibilityIdentifier("team-machine-set-up")
    }
}

private struct TeamMachineActionLabel: View {
    let title: String
    let detail: String
    var error: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: "plus").foregroundStyle(Color.accentColor).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).foregroundStyle(Color.accentColor)
                Text(detail).font(.orbitListSubtitle).foregroundStyle(Color.secondary)
                if let error { Text(error).font(.orbitListSubtitle).foregroundStyle(RunnerInk.red) }
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }
}

// MARK: its page

/// Shared by, in the place of Assigned to: the team, and what sharing means for a private session.
struct TeamMachineSharedBySection: View {
    let runner: Runner
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.machineFormMinWidth) private var machineFormMinWidth

    var body: some View {
        Section {
            if let team = model.accounts.team {
                HStack(spacing: 12) {
                    AccountMark(account: team, size: 32)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(team.name).lineLimit(1)
                        Text(l10n.t(OrbitL10n.Settings.teamMachineStartsHere))
                            .font(.orbitListSubtitle)
                            .foregroundStyle(Color.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("team-machine-shared-by")
            }
        } header: {
            RunnerSectionHeader(l10n.t(OrbitL10n.Settings.teamMachineSharedBy))
        } footer: {
            if let notice = runner.sharedNotice { Text(notice) }
        }
        .modifier(MachineFormColumn(minWidth: machineFormMinWidth))
    }
}

/// The engines it runs, each on a team key. There is nothing to sign in to here.
struct TeamMachineEngineRows: View {
    let runner: Runner
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL
    @Environment(\.machineAccess) private var access
    var body: some View {
        ForEach(TeamMachines.engineRows(runner, keys: model.teamKeys, manages: access.manages, l10n: l10n)) { row in
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.name)
                    if let detail = row.detail {
                        Text(detail).font(.orbitListSubtitle).foregroundStyle(Color.secondary).lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                if row.ready {
                    Text(l10n.t(OrbitL10n.Projects.landingPageReady))
                        .font(.orbitListSubtitle)
                        .foregroundStyle(RunnerInk.green)
                } else if row.addsKey {
                    Button(l10n.t(OrbitL10n.Settings.teamMachineAddKey)) { if let url = model.newProviderURL { openURL(url) } }
                        .buttonStyle(.borderless)
                        .accessibilityIdentifier("team-machine-add-key-\(row.engine)")
                }
            }
        }
    }
}

/// Wake, for whoever may work there, and Put to sleep, for its owners and admins — each where the server offers it.
struct TeamMachinePowerSection: View {
    let runnerID: String
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.machineFormMinWidth) private var machineFormMinWidth

    var body: some View {
        if let managed = model.managedRunner?.model(for: runnerID) {
            let role = model.accounts.team?.role
            let wakes = TeamMachines.wakes(managed.status, role: role)
            let sleeps = TeamMachines.sleeps(managed.status, role: role)
            if wakes || sleeps {
                Section {
                    if wakes {
                        Button(l10n.t(OrbitL10n.Settings.teamMachineWake)) { Task { await managed.wake() } }
                            .accessibilityIdentifier("team-machine-wake")
                    }
                    if sleeps {
                        Button(l10n.t(OrbitL10n.Settings.teamMachineSleep)) { Task { await managed.sleep() } }
                            .accessibilityIdentifier("team-machine-sleep")
                    }
                } footer: {
                    if let error = managed.errorText { Text(error).foregroundStyle(RunnerInk.red) }
                }
                .disabled(managed.acting)
                .modifier(MachineFormColumn(minWidth: machineFormMinWidth))
            }
        }
    }
}

// MARK: in a session

/// Over the composer of a private session about to start on the Team Cloud Machine. It holds nothing up: the session starts
/// as it would. `cloud` is where a Drive chat would run.
struct TeamMachinePrivateNotice: View {
    let draft: ConsoleModel
    var cloud: DriveChatCloud?
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @State private var accepted = false

    var body: some View {
        let accounts = model.accounts
        let machine = placement
        if accounts.team != nil {
            Group {
                if TeamMachines.warnsPrivate(teamShared: machine.teamShared,
                                             visibility: draft.draftVisibility ?? accounts.visibilityDefault ?? .onlyMe,
                                             role: accounts.team?.role) {
                    TeamMachineNotice(title: l10n.t(OrbitL10n.Sessions.teamMachinePrivateTitle),
                                      text: l10n.t(OrbitL10n.Sessions.teamMachinePrivateNotice),
                                      error: model.managedRunner?.errorText) {
                        if TeamMachines.offersOwn(machine.canEnsureOwnMachine, role: accounts.team?.role), !accepted {
                            Button(l10n.t(OrbitL10n.Settings.teamMachineSetUp)) { setUp() }
                                .disabled(model.managedRunner?.acting == true)
                                .accessibilityIdentifier("team-machine-set-up")
                        }
                    }
                    .accessibilityIdentifier("team-machine-private-notice")
                } else {
                    Color.clear.frame(height: 0)
                }
            }
            .task { if accounts.visibilityDefault == nil { await accounts.loadVisibilityDefault() } }
        }
    }

    /// The server's word on the machine it would pick, else the machine's own row.
    private var placement: (teamShared: Bool?, canEnsureOwnMachine: Bool?) {
        if let cloud { return (cloud.teamShared, cloud.canEnsureOwnMachine) }
        let preview = draft.explicitMachine == nil ? draft.machinePreview : nil
        let machine = draft.explicitMachine ?? draft.automaticMachine
        let row = (preview?.runnerId ?? machine?.runnerId ?? draft.runnerID).flatMap { id in
            model.agents?.runnerRows.first { PublicID.storageKey($0.id) == PublicID.storageKey(id) }
        }
        return (preview?.teamShared ?? machine?.runner?.teamShared ?? row?.teamShared ?? draft.teamSharedMachine,
                preview?.canEnsureOwnMachine ?? row?.canEnsureOwnMachine)
    }

    private func setUp() {
        Task {
            guard await model.managedRunner?.ensure(offered: true) == true else { return }
            accepted = true
            await model.runners?.load()
        }
    }
}

/// A session held until the team has a key for its engine: why, and for an owner or admin the way to add one.
struct TeamKeyHoldCardView: View {
    let console: ConsoleModel
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL

    var body: some View {
        if let session = model.session(id: console.sessionID), NoTeamKey.holds(session) {
            TeamMachineNotice(title: l10n.t(OrbitL10n.Sessions.noTeamKeyTitle),
                              text: NoTeamKey.text(console.sessionError ?? session.error, manages: model.accounts.manages, l10n: l10n)) {
                if model.accounts.manages {
                    Button(l10n.t(OrbitL10n.Settings.teamMachineAddKey)) { if let url = model.newProviderURL { openURL(url) } }
                        .accessibilityIdentifier("team-key-hold-add")
                }
            }
            .accessibilityIdentifier("team-key-hold")
        }
    }
}

/// `AccountPausedCardView`'s card.
private struct TeamMachineNotice<Actions: View>: View {
    let title: String
    let text: String
    var error: String?
    @ViewBuilder let actions: Actions

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "exclamationmark.circle.fill")
                .foregroundStyle(.orange)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.subheadline.weight(.semibold))
                    Text(text).font(.footnote).foregroundStyle(.secondary)
                    if let error { Text(error).font(.footnote).foregroundStyle(.red) }
                }
                .fixedSize(horizontal: false, vertical: true)
                actions.buttonStyle(.bordered).controlSize(.small)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 10)
        .padding(.horizontal, 14)
        .background(Color.orange.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.orange.opacity(0.35)))
        .accessibilityElement(children: .contain)
        .padding(.bottom, .composerBandGap)
    }
}
