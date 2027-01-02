import SwiftUI
import OrbitKit

// A new account's first sign-in (docs/mocks/new-user-onboarding, boards 02–03, the owner's A/A/A/A): one
// card, in the page the account lands on, with three steps — a computer, a model, a first message. The
// web's WelcomeCard.tsx, drawn with the setup card's own pieces (`SetupStepRow`, `setupCardSurface`,
// `SetupInk`). The words are OrbitKit's `WelcomeCopy`, held to the web's welcomeCopy.ts; the rules are
// `Welcome`'s. Only while the account has never had a session (`AppModel.newAccount`).

/// The card's head: who it greets and what Orbit is, in one sentence.
struct WelcomeHead: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    private var words: WelcomeCopy.Words { WelcomeCopy.Words(l10n) }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "sparkles")
                .font(.orbitGlyph)
                .foregroundStyle(Color.accentColor)
                .frame(width: 30, height: 30)
                .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            VStack(alignment: .leading, spacing: 1) {
                Text(words.title(name: app.user?.name))
                    .font(.headline)
                Text(words.lead)
                    .font(.orbitListSubtitle)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// A step's title and the line under it.
private struct WelcomeStepHead: View {
    let title: String
    var help: String? = nil

    var body: some View {
        Text(title).fontWeight(.semibold)
        if let help {
            Text(help)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// What a step does once an earlier one is done.
private struct WelcomeLater: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.orbitLabel)
            .foregroundStyle(.tertiary)
            .padding(.top, 6)
    }
}

/// The last step: three first messages to try. Picking one only fills the composer.
struct WelcomeExamplesStep: View {
    let step: Int
    let console: ConsoleModel
    @Environment(\.l10n) private var l10n
    private var words: WelcomeCopy.Words { WelcomeCopy.Words(l10n) }

    var body: some View {
        SetupStepRow(number: step, done: false) {
            WelcomeStepHead(title: words.first, help: words.firstHelp)
            VStack(spacing: 6) {
                ForEach(words.examples, id: \.self) { example in
                    let picked = Welcome.picked(console.composerText, example)
                    Button { console.fillFromWelcome(example) } label: {
                        Text(example)
                            .foregroundStyle(.primary)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 8)
                            .background(picked ? Color.accentColor.opacity(0.12) : SetupInk.options,
                                        in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay {
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .strokeBorder(picked ? Color.accentColor : .clear, lineWidth: 1)
                            }
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(picked ? .isSelected : [])
                }
            }
            .padding(.top, 8)
        }
    }
}

// MARK: - an account with no machine (board 02, P3)

/// Where an account with no machine lands (`DefaultLanding.runners`): the welcome card when the account
/// is new, with no machine and no managed runner to set up, else what the page shows everybody. Decided
/// once, as the web's guide latches its first list: a machine registering but not yet online keeps the
/// card, which moves on to that machine's new session page as it comes online.
struct NoMachineWelcomeGate<Fallback: View>: View {
    @Environment(AppModel.self) private var app
    @ViewBuilder let fallback: () -> Fallback
    @State private var welcomes: Bool?
    @State private var connects = false
    @State private var triedCloud = false

    var body: some View {
        Group {
            if noMachine, let team = app.accounts.team, !app.accounts.manages, app.managedRunner?.display?.ensure != true {
                // A machine is an owner's or an admin's to add: anyone else has no step to take here, but for a Cloud
                // Machine of their own while the team has one for them.
                ContentUnavailableView(TeamAccounts.noMachine(team.name), systemImage: "desktopcomputer",
                                       description: Text(TeamAccounts.noMachineHelp))
            } else if onPhone {
                phone
            } else if welcomes == true {
                NoMachineWelcomePage()
            } else {
                fallback()
            }
        }
        // Asked only of an account with no machine: nobody else can be shown the card here.
        .task(id: noMachine) {
            if noMachine { await app.readNewAccount() }
        }
        .onChange(of: decision, initial: true) { _, decided in
            if welcomes == nil, let decided { welcomes = decided }
        }
    }

    private var onPhone: Bool {
        #if os(iOS)
        PhoneWelcome.isPhone
        #else
        false
        #endif
    }

    /// The iPhone's own pages (docs/mocks/iphone-welcome-redesign). Once it asks for a computer it keeps asking until
    /// one comes online, as the card does.
    @ViewBuilder private var phone: some View {
        #if os(iOS)
        if connects {
            PhoneConnectPage()
        } else if noMachine {
            Group {
                switch phoneStep {
                case .machines:
                    if opensCloud { PhoneWelcomeChecking().task { await openCloud() } } else { fallback() }
                case .failed: PhoneWelcomeFailed()
                case .checking, .connect: PhoneWelcomeChecking()
                }
            }
            .onChange(of: phoneStep, initial: true) { _, step in if step == .connect { connects = true } }
        } else {
            fallback()
        }
        #endif
    }

    /// A new account whose Orbit Cloud machine the list does not have yet, as after a read that failed at launch.
    private var opensCloud: Bool { !triedCloud && app.newAccount == true && app.accounts.manages }

    /// Its page, where the welcome goes on with the model. One that is only offered is set up first, as signing in
    /// does; where that is refused the machine list says why.
    private func openCloud() async {
        if app.managedRunner?.display?.ensure == true { await app.managedRunner?.ensure() }
        await app.agents?.refreshRunnerSnapshot()
        guard !Task.isCancelled else { return }
        triedCloud = true
        if let id = app.managedRunner?.status?.runnerId, app.agents?.runnerRow(id) != nil { app.openMachineDraft(id) }
    }

    private var phoneStep: Welcome.PhoneStep {
        let offered = ManagedRunnerLogic.onboarding(app.managedRunner?.display, runnerCount: 0,
                                                    status: app.managedRunner?.status, teamRole: app.accounts.team?.role) != nil
        return Welcome.phoneStep(cloud: app.managedRunner?.read ?? .unread, cloudOffered: offered,
                                 sessions: app.newAccountRead, isNew: app.newAccount == true)
    }

    /// The machine list has answered, and it is empty.
    private var noMachine: Bool {
        guard let runners = app.runners, runners.loadState.hasLoaded, !runners.loadState.lastLoadFailed
        else { return false }
        return runners.runners.isEmpty
    }

    /// Nil while it can't be told yet: the machines or the sessions not read.
    private var decision: Bool? {
        guard let runners = app.runners, runners.loadState.hasLoaded, !runners.loadState.lastLoadFailed
        else { return nil }
        guard noMachine else { return false }
        guard let new = app.newAccount else { return nil }
        return new && ManagedRunnerLogic.onboarding(app.managedRunner?.display, runnerCount: 0,
                                                     status: app.managedRunner?.status, teamRole: app.accounts.team?.role) == nil
    }
}

/// The card on a page of its own, centred in the room it has.
private struct NoMachineWelcomePage: View {
    var body: some View {
        ScrollView {
            NoMachineWelcomeCard()
                .frame(maxWidth: 620)
                .frame(maxWidth: .infinity)
                .padding(14)
        }
        .orbitRevealSurface()
    }
}

/// Step 1 is connecting a computer — the agent's prompt, then the install command as Add Runner gives it — and steps 2–3 open
/// after it. The machine list is read every 5 s, as the web's guide reads it, until one comes online.
private struct NoMachineWelcomeCard: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    private var words: WelcomeCopy.Words { WelcomeCopy.Words(l10n) }
    @State private var platform = RunnerPageFormat.Platform.linux
    @State private var baseline: Set<String>?
    @State private var addingRunner = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            WelcomeHead()
            Divider().padding(.top, 12)
            SetupStepRow(number: 1, done: false) {
                WelcomeStepHead(title: words.computer, help: words.computerOwn)
                AgentSetupPromptBox()
                    .padding(.top, 8)
                Text(words.runYourself)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .padding(.top, 12)
                Picker(words.computer, selection: $platform) {
                    ForEach(RunnerPageFormat.Platform.allCases) { platform in
                        Text(platform.label(l10n)).tag(platform)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()
                .padding(.top, 8)
                RunnerInstallCommandBox(platform: platform)
                    .padding(.top, 8)
                HStack(spacing: 6) {
                    ProgressView().controlSize(.small)
                    Text(words.waitingConnect)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, 8)
                // Add Runner has the code entry for a machine with no browser, and the way to tell what went wrong.
                HStack(spacing: 14) {
                    Button(words.noBrowser) { addingRunner = true }
                    Button(words.havingTrouble) { addingRunner = true }
                }
                .buttonStyle(.plain)
                .font(.orbitLabel)
                .foregroundStyle(Color.accentColor)
                .padding(.top, 6)
            }
            Divider()
            SetupStepRow(number: 2, done: false) {
                WelcomeStepHead(title: words.model, help: words.modelHelp)
                WelcomeLater(text: words.afterStepOne)
            }
            Divider()
            SetupStepRow(number: 3, done: false) {
                WelcomeStepHead(title: words.first)
                WelcomeLater(text: words.afterStepOne)
            }
        }
        .setupCardSurface()
        .sheet(isPresented: $addingRunner) { AddRunnerSheet() }
        .task { await waitForAMachine() }
    }

    /// Until a machine that wasn't online comes online; then its new session page, where the card greets
    /// it again with steps 2 and 3 (web `RunnerRegisterGuide`'s welcome branch).
    private func waitForAMachine() async {
        guard let runners = app.runners else { return }
        while !Task.isCancelled {
            if let baseline {
                if let arrived = RunnerPageFormat.newlyOnline(runners.runners, baseline: baseline) {
                    app.openMachineDraft(arrived.id)
                    return
                }
            } else if runners.loadState.hasLoaded, !runners.loadState.lastLoadFailed {
                baseline = RunnerPageFormat.onlineIDs(runners.runners)
            }
            await VisibilityGate.app.pause(5)   // not while the app cannot be seen (§4 R3)
            guard !Task.isCancelled else { return }
            await runners.load()
        }
    }
}
