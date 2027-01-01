#if os(iOS)
import SwiftUI
import UIKit
import OrbitKit

// A new account on an iPhone (docs/mocks/iphone-welcome-redesign, owner A/A 2027-01-01). A phone can't run the
// install command, so with no machine it sends the setup to a computer and waits (`PhoneConnectPage`, from
// `NoMachineWelcomeGate`). With one, Orbit Cloud included, the machine's page asks for a model and then a first task
// (`PhoneWelcomeSteps`, from `MachineDraftPage`). The iPad and the Mac keep the welcome card.

enum PhoneWelcome {
    @MainActor static var isPhone: Bool { UIDevice.current.userInterfaceIdiom == .phone }
}

/// Three bars in the title's place: a computer, a model, a first task.
struct PhoneWelcomeProgress: View {
    let step: Int
    @Environment(\.l10n) private var l10n

    var body: some View {
        HStack(spacing: 6) {
            ForEach(1...3, id: \.self) { n in
                Capsule()
                    .fill(n < step ? Color.green : n == step ? Color.accentColor : Color.secondary.opacity(0.25))
                    .frame(width: 34, height: 4)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.phoneWelcomeProgress, ["step": .text(String(step))]))
    }
}

struct PhoneWelcomeChecking: View {
    @Environment(\.l10n) private var l10n

    var body: some View {
        ProgressView(l10n.t(OrbitL10n.Sessions.phoneWelcomeChecking))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// A read that failed is said to have failed, never taken for an account with no computer.
struct PhoneWelcomeFailed: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n

    var body: some View {
        ContentUnavailableView {
            Label {
                Text(l10n.t(OrbitL10n.Sessions.phoneWelcomeCheckFailed))
            } icon: {
                Image(systemName: "exclamationmark.triangle").foregroundStyle(Color.orange)
            }
        } description: {
            Text(l10n.t(OrbitL10n.Sessions.phoneWelcomeCheckFailedHelp))
        }
        .safeAreaInset(edge: .bottom) {
            Button { Task { await app.readWelcomeAgain() } } label: {
                Text(l10n.t(OrbitL10n.Projects.runnerLocalTryAgain))
                    .fontWeight(.semibold)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .buttonBorderShape(.capsule)
            .controlSize(.large)
            .padding(.horizontal, 24)
            .padding(.vertical, 12)
        }
    }
}

// MARK: - a computer

struct PhoneConnectPage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @State private var sharing = false
    @State private var sent = false
    @State private var otherWays = false
    /// The machines online when the wait began; nil until the list has been read once.
    @State private var baseline: Set<String>?

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                Group {
                    if sent { ProgressView().controlSize(.large) } else { art }
                }
                .frame(height: 110)
                .padding(.top, 20)
                VStack(spacing: 8) {
                    Text(l10n.t(sent ? OrbitL10n.Sessions.phoneWelcomeWaiting : OrbitL10n.Sessions.phoneWelcomeConnect))
                        .font(.title.weight(.bold))
                    Text(l10n.t(sent ? OrbitL10n.Sessions.phoneWelcomeWaitingHelp : OrbitL10n.Sessions.phoneWelcomeConnectHelp))
                        .foregroundStyle(.secondary)
                }
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                VStack(spacing: 0) {
                    if sent {
                        step(1, OrbitL10n.Sessions.phoneWelcomeShared, OrbitL10n.Sessions.phoneWelcomeSharedHelp, done: true)
                    } else {
                        step(1, OrbitL10n.Sessions.phoneWelcomeSendStep, OrbitL10n.Sessions.phoneWelcomeSendStepHelp)
                    }
                    Divider().padding(.leading, 57)
                    step(2, OrbitL10n.Sessions.phoneWelcomePasteStep, OrbitL10n.Sessions.phoneWelcomePasteStepHelp)
                    Divider().padding(.leading, 57)
                    step(3, OrbitL10n.Sessions.phoneWelcomeApproveStep, OrbitL10n.Sessions.phoneWelcomeApproveStepHelp)
                }
                .phoneWelcomeGroup()
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 20)
        }
        .safeAreaInset(edge: .bottom) { actions }
        .toolbar { ToolbarItem(placement: .principal) { PhoneWelcomeProgress(step: 1) } }
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $sharing) {
            SetupShareSheet(text: WelcomeCopy.welcomeAgentPrompt(origin: app.baseURL.map(RunnerPageFormat.origin) ?? "")) { completed in
                if completed { sent = true }
                sharing = false
            }
            .presentationDetents([.medium, .large])
        }
        .sheet(isPresented: $otherWays) { AddRunnerSheet(otherWays: true) }
        .task { await waitForAMachine() }
    }

    private var art: some View {
        HStack(spacing: 16) {
            Image(systemName: "iphone")
            Image(systemName: "arrow.right").font(.title2).foregroundStyle(Color.accentColor)
            Image(systemName: "laptopcomputer")
        }
        .font(.largeTitle)
        .imageScale(.large)
        .foregroundStyle(.secondary)
        .accessibilityHidden(true)
    }

    private func step(_ number: Int, _ title: String, _ help: String, done: Bool = false) -> some View {
        HStack(spacing: 13) {
            Group {
                if done {
                    Image(systemName: "checkmark").foregroundStyle(.white)
                } else {
                    Text(verbatim: "\(number)").foregroundStyle(Color.accentColor)
                }
            }
            .font(.orbitLabel.weight(.bold))
            .frame(width: 28, height: 28)
            .background(done ? Color.green : Color.accentColor.opacity(0.15), in: Circle())
            VStack(alignment: .leading, spacing: 1) {
                Text(l10n.t(title)).fontWeight(.semibold)
                Text(l10n.t(help)).font(.orbitListSubtitle).foregroundStyle(.secondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 13)
        .accessibilityElement(children: .combine)
    }

    private var actions: some View {
        VStack(spacing: 12) {
            if sent {
                sendButton(OrbitL10n.Sessions.phoneWelcomeSendAgain).buttonStyle(.bordered)
            } else {
                sendButton(OrbitL10n.Sessions.phoneWelcomeSend).buttonStyle(.borderedProminent)
            }
            Button(l10n.t(OrbitL10n.Sessions.phoneWelcomeOtherWays)) { otherWays = true }
        }
        .buttonBorderShape(.capsule)
        .controlSize(.large)
        .padding(.horizontal, 24)
        .padding(.vertical, 12)
        .background(.background)
    }

    private func sendButton(_ title: String) -> some View {
        Button { sharing = true } label: {
            Label(l10n.t(title), systemImage: "square.and.arrow.up")
                .fontWeight(.semibold)
                .frame(maxWidth: .infinity)
        }
    }

    /// Until a machine that wasn't online comes online, whichever way it was connected; then its own page, where the
    /// welcome goes on with the model.
    private func waitForAMachine() async {
        guard let runners = app.runners else { return }
        while !Task.isCancelled {
            if let baseline {
                if let arrived = RunnerPageFormat.newlyOnline(runners.runners, baseline: baseline) {
                    otherWays = false
                    sharing = false
                    app.openMachineDraft(arrived.id)
                    return
                }
            } else if runners.loadState.hasLoaded, !runners.loadState.lastLoadFailed {
                baseline = RunnerPageFormat.onlineIDs(runners.runners)
            }
            await VisibilityGate.app.pause(5)
            guard !Task.isCancelled else { return }
            await runners.load()
        }
    }
}

/// The system share sheet, which says whether anything was sent: `ShareLink` does not.
private struct SetupShareSheet: UIViewControllerRepresentable {
    let text: String
    let ended: (Bool) -> Void

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let sheet = UIActivityViewController(activityItems: [text], applicationActivities: nil)
        sheet.completionWithItemsHandler = { _, completed, _, _ in ended(completed) }
        return sheet
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

// MARK: - a model, then a first task

struct PhoneWelcomeSteps: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase
    let setup: MachineSetupModel

    private var signedInHere: Bool {
        LoginEngine.allCases.contains { MachineSetup.signedIn($0.rawValue, on: setup.runner) }
    }

    var body: some View {
        Group {
            if setup.hasModel == nil {
                PhoneWelcomeChecking()
            } else if setup.onFirstTask { PhoneFirstTaskPage(setup: setup) } else { PhoneModelPage(setup: setup, signedIn: read) }
        }
        // Read again when an engine's sign-in shows up on the machine, and on the way back from the web, where a key
        // is added.
        .task(id: signedInHere) { await readModel() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { read() } }
    }

    private func read() { Task { await readModel() } }

    private func readModel() async {
        let answer = await app.hasModel(runnerID: setup.runnerID)
        // A failed read keeps what was known; with nothing known the model step is shown, which can be skipped.
        setup.hasModel = signedInHere || (answer ?? setup.hasModel ?? false)
    }
}

private struct PhoneModelPage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL
    let setup: MachineSetupModel
    let signedIn: () -> Void
    @State private var signingIn: LoginEngine?

    private var isCloud: Bool {
        guard let id = app.managedRunner?.status?.runnerId else { return false }
        return PublicID.storageKey(id) == PublicID.storageKey(setup.runnerID)
    }
    private var machine: String {
        RunnerPageFormat.displayName(setup.runner, managedRunnerID: app.managedRunner?.status?.runnerId, l10n: l10n)
    }
    private var engines: [LoginEngine] { MachineSetup.installedLogins(setup.runner.engines) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if isCloud {
                    Label(l10n.t(OrbitL10n.Sessions.phoneWelcomeCloudIsComputer), systemImage: "cloud")
                        .font(.orbitListSubtitle)
                        .foregroundStyle(.secondary)
                }
                VStack(alignment: .leading, spacing: 8) {
                    Text(WelcomeCopy.Words(l10n).model).font(.title.weight(.bold))
                    Text(l10n.t(OrbitL10n.Sessions.phoneWelcomeModelHelp, ["machine": .text(machine)]))
                        .foregroundStyle(.secondary)
                }
                .padding(.bottom, 10)
                VStack(spacing: 0) {
                    if engines.isEmpty {
                        HStack(spacing: 10) {
                            ProgressView()
                            Text(l10n.t(OrbitL10n.Sessions.phoneWelcomeEnginesStarting, ["machine": .text(machine)]))
                                .foregroundStyle(.secondary)
                            Spacer(minLength: 0)
                        }
                        .padding(16)
                    }
                    ForEach(engines) { engine in
                        if engine != engines.first { Divider().padding(.leading, 61) }
                        row(title(engine), l10n.t(OrbitL10n.Sessions.phoneWelcomeSignInTo, ["engine": .text(engine.displayName)])) {
                            ProviderMark(provider: engine.rawValue, size: 32)
                        } action: { signingIn = engine }
                    }
                }
                .phoneWelcomeGroup()
                row(l10n.t(OrbitL10n.Sessions.phoneWelcomeApiKey), l10n.t(OrbitL10n.Sessions.phoneWelcomeApiKeyHelp)) {
                    Image(systemName: "key").frame(width: 32, height: 32)
                } action: {
                    if let base = app.baseURL { openURL(base.appendingPathComponent("settings/providers/new")) }
                }
                .phoneWelcomeGroup()
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 24)
            .padding(.vertical, 20)
        }
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 6) {
                Button(l10n.t(OrbitL10n.Sessions.phoneWelcomeSkip)) { setup.skippedModel = true }
                    .controlSize(.large)
                Text(l10n.t(OrbitL10n.Sessions.phoneWelcomeSkipHelp))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 24)
            .padding(.vertical, 12)
            .background(.background)
        }
        // A sign-in runs on the machine, so an Orbit Cloud one that went to sleep is woken for it.
        .task { if isCloud { await app.managedRunner?.wakeForSignIn() } }
        .sheet(item: $signingIn) { engine in
            NavigationStack {
                ScrollView {
                    RunnerSignInView(runnerID: setup.runnerID, engine: engine, autoStart: true,
                                     onClose: { signingIn = nil },
                                     onSignedIn: { signingIn = nil; signedIn() })
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(20)
                }
                .navigationTitle(l10n.t(OrbitL10n.Sessions.phoneWelcomeSignInTo, ["engine": .text(engine.displayName)]))
                .navigationBarTitleDisplayMode(.inline)
            }
            .presentationDetents([.medium, .large])
        }
    }

    /// The subscription's name, where it is not the engine's.
    private func title(_ engine: LoginEngine) -> String {
        switch engine {
        case .claude: return "Claude"
        case .codex: return "ChatGPT"
        case .kimi: return "Kimi"
        default: return engine.displayName
        }
    }

    private func row<Mark: View>(_ title: String, _ help: String, @ViewBuilder mark: () -> Mark,
                                 action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 13) {
                mark()
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).fontWeight(.semibold).foregroundStyle(.primary)
                    Text(help).font(.orbitListSubtitle).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.orbitLabel.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// The first task, before there is a workspace: Start makes one in a new folder and its draft sends the words. Change
/// opens Create workspace, for a repository or a folder that is there; the words then wait in that draft.
private struct PhoneFirstTaskPage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let setup: MachineSetupModel
    @State private var choosing = false
    @State private var starting = false
    @State private var problem: String?
    @FocusState private var typing: Bool

    private var words: WelcomeCopy.Words { WelcomeCopy.Words(l10n) }
    private var runner: Runner { setup.runner }
    private var machine: String {
        RunnerPageFormat.displayName(runner, managedRunnerID: app.managedRunner?.status?.runnerId, l10n: l10n)
    }
    private var managedState: ManagedSetupState? {
        ManagedRunnerLogic.managedSetupState(runnerID: runner.id, status: app.managedRunner?.status)
    }
    /// Why no folder can be made there yet.
    private var blocked: String? {
        guard managedState == nil else { return nil }
        if !AgentListLogic.isOnline(runner) {
            return MachineSetup.isConnecting(runner) ? MachineSetupCopy.setupConnectingCreate(machine: machine, l10n: l10n)
                : MachineSetupCopy.setupOfflineCreate(machine: machine, l10n: l10n)
        }
        guard !MachineSetup.checksFolders(runner) else { return nil }
        return MachineSetup.updatesItself(runner) ? MachineSetupCopy.setupUpdatingCreate(machine: machine, l10n: l10n)
            : MachineSetupCopy.setupNeedsUpdate(machine: machine, l10n: l10n)
    }
    private var task: String { setup.firstTask.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 9) {
                Text(l10n.t(OrbitL10n.Sessions.phoneWelcomeFirstTask)).font(.title.weight(.bold))
                Text(l10n.t(OrbitL10n.Sessions.phoneWelcomeFirstTaskHelp))
                    .foregroundStyle(.secondary)
                    .padding(.bottom, 10)
                ForEach(words.examples, id: \.self) { example in
                    let picked = Welcome.picked(setup.firstTask, example)
                    Button { setup.firstTask = example } label: {
                        Text(example)
                            .foregroundStyle(.primary)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 13)
                            .phoneWelcomeGroup(picked: picked)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(picked ? .isSelected : [])
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 24)
            .padding(.vertical, 20)
        }
        .scrollDismissesKeyboard(.interactively)
        .disabled(starting)
        .safeAreaInset(edge: .bottom) { composer }
        .sheet(isPresented: $choosing) {
            NavigationStack {
                ScrollView { MachineSetupCard(setup: setup).padding(14) }
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button { choosing = false } label: { Image(systemName: "xmark") }
                                .accessibilityLabel(l10n.t(OrbitL10n.Common.close))
                        }
                    }
            }
        }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "folder").accessibilityHidden(true)
                Text(l10n.t(OrbitL10n.Sessions.phoneWelcomeNewFolder, ["machine": .text(machine)]))
                    .lineLimit(1)
                Spacer(minLength: 0)
                Button(l10n.t(OrbitL10n.Sessions.phoneWelcomeChange)) {
                    setup.sendsFirstTask = false
                    choosing = true
                }
                .fontWeight(.semibold)
                .foregroundStyle(Color.accentColor)
            }
            .font(.orbitListSubtitle)
            .foregroundStyle(.secondary)
            Divider()
            HStack(alignment: .bottom, spacing: 10) {
                TextField(words.placeholder, text: Binding(get: { setup.firstTask }, set: { setup.firstTask = $0 }), axis: .vertical)
                    .lineLimit(1...6)
                    .focused($typing)
                    .padding(.vertical, 6)
                Button(action: start) {
                    Group {
                        if starting { ProgressView().tint(.white) } else { Image(systemName: "arrow.up").fontWeight(.bold) }
                    }
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
                    .background(task.isEmpty || blocked != nil ? Color.secondary.opacity(0.4) : Color.accentColor, in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(task.isEmpty || blocked != nil)
                .accessibilityLabel(l10n.t(OrbitL10n.Sessions.phoneWelcomeStart))
            }
            if let line = problem ?? setup.createError ?? blocked {
                Text(line)
                    .font(.orbitLabel)
                    .foregroundStyle(problem == nil && setup.createError == nil ? SetupInk.warn : Color.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .disabled(starting)
        .padding(14)
        .phoneWelcomeGroup()
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
    }

    private func start() {
        guard !starting, !task.isEmpty, blocked == nil else { return }
        typing = false
        starting = true
        problem = nil
        Task {
            defer { starting = false }
            guard let folder = await freeFolder() else {
                problem = MachineSetupCopy.setupNoAnswer(machine: machine, l10n: l10n)
                return
            }
            // With no model the words wait in the draft, which says what it needs.
            setup.sendsFirstTask = setup.hasModel == true
            await setup.create(folder, name: MachineSetup.followedName(folder: folder.path), on: runner.id,
                               githubRunnerIDs: [], in: app)
        }
    }

    /// A folder that is not there yet. An Orbit Cloud machine that isn't up can't be asked, and has none.
    private func freeFolder() async -> PickedFolder? {
        let root = MachineSetup.setupFolderRoot(runner, managedState: managedState)
        for name in Welcome.firstFolders {
            let path = MachineSetup.newFolderPath(root: root, name: name)
            if managedState != nil { return .new(name: name, path: path) }
            guard case .answered(let found) = await app.probeDir(runnerID: runner.id, path: path, ask: true),
                  found.error == nil else { return nil }
            if !found.exists { return .new(name: name, path: path) }
        }
        return nil
    }
}

private extension View {
    /// A group's surface, tinted when it is the example picked.
    func phoneWelcomeGroup(picked: Bool = false) -> some View {
        let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)
        return background(picked ? AnyShapeStyle(Color.accentColor.opacity(0.15))
                                 : AnyShapeStyle(Color(uiColor: .secondarySystemBackground)), in: shape)
            .overlay { shape.strokeBorder(picked ? Color.accentColor : .clear, lineWidth: 1.5) }
    }
}
#endif
