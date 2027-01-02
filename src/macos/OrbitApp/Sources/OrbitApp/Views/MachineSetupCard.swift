import SwiftUI
import OrbitKit

/// The setup card's colours, shared with the welcome card that grows out of it (`WelcomeCard`).
enum SetupInk {
    /// The card, off the page behind it in both appearances.
    static let card = Color(light: .white, dark: Color(red: 0.17, green: 0.17, blue: 0.18))
    /// The folder options' grouped band.
    static let options = Color.secondary.opacity(0.1)
    static let found = Color(light: Color(red: 0.102, green: 0.498, blue: 0.216),
                             dark: Color(red: 0.25, green: 0.75, blue: 0.40))
    static let warn = Color(light: Color(red: 0.76, green: 0.443, blue: 0.047),
                            dark: Color(red: 0.95, green: 0.65, blue: 0.25))
}

/// One numbered step of the setup card, a tick once it is done; the welcome card's steps too.
struct SetupStepRow<Content: View>: View {
    let number: Int
    let done: Bool
    @ViewBuilder let content: () -> Content

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Group {
                if done {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.orbitProse)
                        .foregroundStyle(Color.green)
                } else {
                    Text(verbatim: "\(number)")
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 22, height: 22)
                        .overlay { Circle().strokeBorder(Color.secondary.opacity(0.5), lineWidth: 1) }
                }
            }
            .frame(width: 22, height: 22)
            VStack(alignment: .leading, spacing: 2) { content() }
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 11)
    }
}

extension View {
    /// The setup card's surface: off the page behind it, a hairline, a soft shadow.
    func setupCardSurface() -> some View {
        self
            .padding(.horizontal, 14)
            .padding(.top, 14)
            .padding(.bottom, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(SetupInk.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.5)
            }
            .shadow(color: .black.opacity(0.05), radius: 5, y: 2)
    }
}

/// A machine's own new session page. The machine's row is read again while the page is up, so a
/// runner updating itself or a machine coming back moves the card by itself.
struct MachineDraftPage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let runnerID: String
    /// Kept by the app (`AppModel.machineSetup(for:)`): the view comes and goes on the way.
    @State private var setup: MachineSetupModel?

    private var runner: Runner? { app.agents?.runnerRow(runnerID) }

    var body: some View {
        Group {
            if let setup {
                MachineDraftContent(setup: setup, addsWorkspace: addsWorkspace)
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        #if os(iOS)
        // The title bar is the machine's: there is no workspace name to write yet (board 03 ①). Beside
        // the drawer's hamburger, on the bar rather than in a platter with it (see `AgentPanes`).
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if welcomesOnPhone {
                ToolbarItem(placement: .principal) { PhoneWelcomeProgress(step: setup?.onFirstTask == true ? 3 : 2) }
            } else if #available(iOS 26.0, *) {
                ToolbarItem(placement: .topBarLeading) { title }
                    .sharedBackgroundVisibility(.hidden)
            } else {
                ToolbarItem(placement: .topBarLeading) { title }
            }
        }
        #endif
        .task(id: runnerID) {
            guard let agents = app.agents else { return }
            while !Task.isCancelled {
                await agents.refreshRunnerSnapshot()
                guard !Task.isCancelled else { return }
                if let runner {
                    setup = setup ?? app.machineSetup(for: runner)
                } else if agents.loadState.hasLoaded {
                    // Gone from the list: it has no page, rather than a spinner for good.
                    app.leaveMachineDraft(runnerID)
                    return
                }
                // More often while it is still connecting: its first heartbeat opens the folder field.
                // Not while the app cannot be seen (§4 R3): shown again, it reads once, at once.
                await VisibilityGate.app.pause(MachineSetup.refreshSeconds(for: runner))
            }
        }
        .onChange(of: runner, initial: true) { _, _ in adopt() }
        .onChange(of: setup == nil) { _, _ in adopt() }
        .onChange(of: bare) { _, _ in adopt() }
        // The machine got a workspace some other way, or from a create still being settled: the page
        // moves on to it once nothing of its own is out.
        .onChange(of: movedOn, initial: true) { _, now in
            if now { app.machineGotWorkspace(runnerID) }
        }
    }

    /// Opened as New workspace on a machine that has one (docs/mocks/new-workspace-form/02-apple-entry): the page
    /// makes one more, so it neither moves on to the first nor calls itself a new session.
    private var addsWorkspace: Bool { app.addsWorkspace(on: runnerID) }

    #if os(iOS)
    /// An iPhone's new account gets the welcome's own pages here, which carry their progress in the bar.
    private var welcomesOnPhone: Bool {
        PhoneWelcome.isPhone && app.newAccount != false && bare && !addsWorkspace && runner?.teamShared != true
    }

    /// `.fixedSize()` because iOS 26 proposes a leading item far less than its width, which drew it as "Cr…".
    private var title: some View {
        Text(MachineSetupCopy.create(l10n))
            .font(.headline)
            .fixedSize()
    }
    #endif

    /// Only while the list says so: before it has answered a machine is not known to be bare.
    private var bare: Bool {
        app.agents?.loadState.hasLoaded == true && app.agents?.firstWorkspace(onRunner: runnerID) == nil
    }

    private var movedOn: Bool {
        guard !addsWorkspace, app.agents?.firstWorkspace(onRunner: runnerID) != nil else { return false }
        return setup?.busy != true
    }

    private func adopt() {
        guard let runner else { return }
        setup?.adopt(runner: runner, bare: bare)
    }
}

/// The page is the card alone (owner 2026-11-16): no composer under it, and nothing waiting there.
private struct MachineDraftContent: View {
    @Environment(AppModel.self) private var app
    let setup: MachineSetupModel
    /// New workspace on a machine that has one: the card's hint says a full path is taken too.
    let addsWorkspace: Bool

    /// A new account's bare machine: the card greets it (web `machineWelcome`).
    private var welcome: Bool { app.newAccount == true && setup.bare && !addsWorkspace }

    var body: some View {
        content
            // A new account's first machine wears the welcome card's head (docs/mocks/new-user-onboarding):
            // read whether it is one as the page appears, as the web's query does.
            .task { await app.readNewAccount() }
    }

    @ViewBuilder private var content: some View {
        #if os(iOS)
        // Nobody signs in on the Team Cloud Machine, which the phone's model step asks for: it keeps the card.
        if PhoneWelcome.isPhone, setup.bare, !addsWorkspace, app.newAccount != false, setup.runner.teamShared != true {
            if app.newAccount == nil { PhoneWelcomeChecking() } else { PhoneWelcomeSteps(setup: setup) }
        } else {
            card
        }
        #else
        card
        #endif
    }

    private var card: some View {
        ScrollView {
            MachineSetupCard(setup: setup, welcome: welcome, addsWorkspace: addsWorkspace)
                .frame(maxWidth: ConversationCardWidth.max)
                .frame(maxWidth: .infinity)
                .padding(14)
        }
        #if os(iOS)
        .scrollDismissesKeyboard(.interactively)   // swipe the card to lower the keyboard
        #endif
    }
}

/// Creates a workspace from a GitHub repository or a folder checked on the selected machine.
struct MachineSetupCard: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @Environment(\.scenePhase) private var scenePhase
    let setup: MachineSetupModel
    /// A new account's first machine (docs/mocks/new-user-onboarding): the welcome card's head in place
    /// of "New workspace on <machine>".
    var welcome = false
    /// New workspace on a machine that has one (docs/mocks/new-workspace-form/02-apple-entry, owner A): the folder
    /// hint says a full path is taken too, and on iOS, whose title bar names the machine, the card draws no head.
    var addsWorkspace = false

    @State private var addingRunner = false
    /// The selected machine's answer for the path it was asked to check.
    @State private var answer: Answer?
    /// Check again: the same path asked once more.
    @State private var attempt = 0

    private struct Answer: Equatable {
        let runnerID: String
        let path: String
        let outcome: DirProbeRelay.Outcome
    }

    private struct Question: Equatable {
        let runnerID: String
        let path: String?
        let attempt: Int
    }

    private var runners: [Runner] {
        app.agents?.runnerRows ?? [setup.runner]
    }

    private var githubRunnerIDs: [String] {
        if runners.count == 1 { return runners.map(\.id) }
        return setup.githubRunnerIDs.filter { id in runners.contains { $0.id == id } }
    }

    private var runner: Runner {
        let id = fromGithub ? githubRunnerIDs.first : setup.localRunnerID
        return runners.first { $0.id == id } ?? setup.runner
    }

    private var machine: String { machineLabel(runner) }
    private func machineLabel(_ runner: Runner) -> String {
        RunnerPageFormat.displayName(runner, managedRunnerID: app.managedRunner?.status?.runnerId, l10n: l10n)
    }

    private var offline: Bool { managedState == nil && !AgentListLogic.isOnline(runner) }
    private var checksFolders: Bool {
        fullPath ? MachineSetup.answersDirProbe(runner) : MachineSetup.checksFolders(runner)
    }
    /// Nothing can be checked or made here yet: the notice says why.
    private var managedState: ManagedSetupState? { ManagedRunnerLogic.managedSetupState(runnerID: runner.id, status: app.managedRunner?.status) }
    private var disabled: Bool { managedState == nil && (offline || !checksFolders) }
    private var root: String { MachineSetup.setupFolderRoot(runner, managedState: managedState) }
    private var folder: String { setup.folder }

    /// A full path is asked about as typed; a name where it would go, as it is typed: a folder, or a file, may be
    /// there already (docs/mocks/new-workspace-form, decision 2 A).
    private var question: String? {
        guard !fromGithub, !setup.existingFolder || MachineSetup.isFolderPath(folder) else { return nil }
        return MachineSetup.folderQuestion(folder: folder, root: root, canAsk: managedState == nil && !disabled)
    }

    /// The folder field holds a whole path: no home prefix before it.
    private var fullPath: Bool { setup.existingFolder || MachineSetup.isFolderPath(folder) }

    /// The iOS workspace page already has a navigation title.
    private var headless: Bool {
        #if os(iOS)
        addsWorkspace
        #else
        false
        #endif
    }

    /// The answer to the question standing now; one to an earlier name is no answer to this one.
    private var current: DirProbeRelay.Outcome? {
        guard let answer, let question, answer.runnerID == runner.id, answer.path == question else { return nil }
        return answer.outcome
    }

    private var found: DirProbe? {
        guard case .answered(let probe)? = current else { return nil }
        return probe
    }

    /// From GitHub: offered only where the deployment has a GitHub App.
    private var github: GithubIntegration? { app.github?.available == true ? app.github : nil }
    /// The folder field is the repository picker.
    private var fromGithub: Bool { github != nil && setup.githubOpen }
    /// The folder the Name follows: the typed one (a full path's last segment), or the picked repository's.
    private var followed: String {
        if fromGithub {
            if case .github(let pick)? = setup.repository { return pick.name }
            return ""
        }
        return MachineSetup.followedName(folder: folder)
    }

    private var candidate: PickedFolder? {
        if fromGithub { return github?.usable == true && !githubRunnerIDs.isEmpty ? setup.repository : nil }
        if setup.existingFolder && !MachineSetup.isFolderPath(folder) { return nil }
        // A managed runner that isn't up takes a name unchecked, but a full path only once it is checked.
        return MachineSetup.typedPick(folder: folder, found: found, root: root, machine: machine, managedState: managedState,
                                      l10n: l10n)
    }

    private var canCreate: Bool {
        // Not the folder field's lock on From GitHub: a machine too old to make folders may clone, and the picker
        // says when it can't. A managed runner that isn't up takes a typed folder unchecked.
        MachineSetup.canCreate(pick: candidate, name: setup.name.name(folder: followed), online: !offline,
                               checksFolders: fromGithub || checksFolders, creating: setup.creating,
                               managedState: managedState)
    }

    private func create() {
        guard canCreate, let candidate else { return }
        Task { await setup.create(candidate, name: setup.name.name(folder: followed), on: runner.id,
                                  githubRunnerIDs: githubRunnerIDs, in: app) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if welcome { WelcomeHead() } else if !headless { head }
            if let github {
                Picker(l10n.t(OrbitL10n.Projects.machineSetupSource), selection: Binding(get: { setup.githubOpen }, set: {
                    setup.githubOpen = $0
                    setup.repository = nil
                })) {
                    Text(MachineSetupCopy.fromGithub(l10n)).tag(true)
                    Text(l10n.t(OrbitL10n.Projects.machineSetupFromMachine)).tag(false)
                }
                .pickerStyle(.segmented)
                .padding(.vertical, 10)
                meta(fromGithub ? l10n.t(OrbitL10n.Projects.machineSetupGithubSub)
                                : l10n.t(OrbitL10n.Projects.machineSetupLocalSub))
                if fromGithub {
                    githubField(github)
                    if github.usable { githubMachines }
                } else { localFields }
            } else { localFields }
            if let notice { noticeLine(notice) }
            if !fromGithub || github?.usable == true {
                nameField.padding(.vertical, 11)
            }
        }
        .disabled(setup.creating)
        .setupCardSurface()
        .sheet(isPresented: $addingRunner) { AddRunnerSheet() }
        // Whether the deployment has a GitHub App, and the account's connection; again on the way back from
        // GitHub's sign-in in the browser.
        .task { await app.loadGithub() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await app.loadGithub() } }
        }
        // As it is typed, once it has settled.
        .task(id: Question(runnerID: runner.id, path: question, attempt: attempt)) {
            guard let asked = question else { return }
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            let outcome = await app.probeDir(runnerID: runner.id, path: asked, ask: true)
            if !Task.isCancelled { answer = Answer(runnerID: runner.id, path: asked, outcome: outcome) }
        }
    }

    private var head: some View {
        Text(MachineSetupCopy.create(l10n)).font(.headline)
    }

    private var localFields: some View {
        VStack(alignment: .leading, spacing: 8) {
            machineMenu
            Picker(l10n.t(OrbitL10n.Projects.machineSetupFolderType), selection: Binding(get: { fullPath }, set: {
                setup.existingFolder = $0
                setup.typed = ""
            })) {
                Text(l10n.t(OrbitL10n.Projects.machineSetupExistingFolder)).tag(true)
                Text(l10n.t(OrbitL10n.Sessions.folderDialogNew)).tag(false)
            }
            .pickerStyle(.segmented)
            folderField
        }
        .padding(.top, 10)
    }

    /// Every machine with how it stands, then Connect a machine: a menu, as a picker cannot hold an action.
    private var machineMenu: some View {
        LabeledContent(l10n.t(OrbitL10n.Settings.secretsColMachine)) {
            Menu {
                Picker(l10n.t(OrbitL10n.Settings.secretsColMachine), selection: Binding(get: { runner.id }, set: {
                    // Picking the machine already chosen keeps what is typed.
                    guard $0 != runner.id else { return }
                    setup.localRunnerID = $0
                    setup.typed = ""
                    setup.name = WorkspaceNameField()
                })) {
                    ForEach(runners) { row in Text(machineLine(row)).tag(row.id) }
                }
                .pickerStyle(.inline)
                .labelsHidden()
                if app.accounts.manages {
                    Divider()
                    Button("\(l10n.t(OrbitL10n.Projects.machineSetupConnect))…", systemImage: "plus") { addingRunner = true }
                }
            } label: {
                Text(machineLine(runner))
            }
        }
    }

    private func machineLine(_ row: Runner) -> String {
        let presence = ManagedRunnerLogic.row(runnerID: row.id, status: app.managedRunner?.status(for: row.id), l10n: l10n)?.label
            ?? (AgentListLogic.isOnline(row) ? RunnerPageCopy.online(l10n) : RunnerPageCopy.offline(l10n))
        return [machineLabel(row), presence, TeamMachines.listLine(row, l10n: l10n)].compactMap { $0 }.joined(separator: " · ")
    }

    @ViewBuilder private var githubMachines: some View {
        if runners.count > 1 {
            VStack(alignment: .leading, spacing: 4) {
                Text(l10n.t(OrbitL10n.Projects.machineSetupRunOn)).fontWeight(.semibold)
                ForEach(RunnerPageFormat.managedFirst(runners, managedRunnerID: app.managedRunner?.status?.runnerId)) { row in
                    Toggle([machineLabel(row), TeamMachines.listLine(row, l10n: l10n)].compactMap { $0 }.joined(separator: " · "), isOn: Binding(get: { githubRunnerIDs.contains(row.id) }, set: { selected in
                        setup.githubRunnerIDs = githubRunnerIDs.filter { $0 != row.id }
                        if selected { setup.githubRunnerIDs.append(row.id) }
                    }))
                }
                meta(l10n.t(OrbitL10n.Projects.machineSetupAddMore))
            }
            .padding(.top, 10)
        }
    }

    /// Why nothing can be checked yet: the machine isn't here, or it can't be asked about a path. Never heard
    /// from is a machine still coming up, not one gone away, nor one too old to check folders.
    private var notice: String? {
        if let state = managedState {
            if fromGithub && state == .preparing { return l10n.t(OrbitL10n.Projects.machineSetupCloudReadyNotice) }
            return state == .preparing ? ManagedRunnerCopy.Setup.Notice.preparing(l10n) : ManagedRunnerCopy.Setup.Notice.asleep(l10n)
        }
        if offline {
            return MachineSetup.isConnecting(runner) ? MachineSetupCopy.setupConnectingCreate(machine: machine, l10n: l10n)
                : MachineSetupCopy.setupOfflineCreate(machine: machine, l10n: l10n)
        }
        guard !fromGithub, !checksFolders else { return nil }
        return MachineSetup.updatesItself(runner)
            ? MachineSetupCopy.setupUpdatingCreate(machine: machine, l10n: l10n)
            : MachineSetupCopy.setupNeedsUpdate(machine: machine, l10n: l10n)
    }

    private func noticeLine(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(text)
                .font(.orbitLabel)
                .foregroundStyle(SetupInk.warn)
                .fixedSize(horizontal: false, vertical: true)
            if managedState == nil, !offline, !checksFolders, !MachineSetup.updatesItself(runner) { openMachine }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SetupInk.warn.opacity(0.12), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .padding(.top, 10)
    }

    private var openMachine: some View {
        Button(MachineSetupCopy.openMachine(l10n)) { app.route(to: .runner(runner.id)) }
            .buttonStyle(.plain)
            .font(.orbitLabel)
            .foregroundStyle(Color.accentColor)
    }

    // MARK: the folder

    private var folderField: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(MachineSetupCopy.folder(l10n)).fontWeight(.semibold)
            HStack(spacing: 4) {
                if !fullPath {
                    Text(MachineSetup.newFolderPath(root: root, name: ""))
                        .font(.orbitMono)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.head)
                }
                TextField(setup.existingFolder ? "/path/to/folder" : MachineSetupCopy.newFolderName(l10n),
                          text: Binding(get: { setup.typed }, set: { setup.typed = $0 }))
                    .textFieldStyle(.roundedBorder)
                    .font(.orbitMono)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                    .onSubmit { create() }
                    .accessibilityLabel(MachineSetupCopy.folder(l10n))
            }
            .disabled(disabled || setup.creating)
            if setup.existingFolder && !MachineSetup.isFolderPath(folder) {
                meta(l10n.t(OrbitL10n.Projects.machineSetupFullPath))
            } else { folderLine }
        }
    }

    /// What the folder says: what the field does while nothing is typed, then what the machine finds where it
    /// would go; or, after a refused Create workspace, why.
    @ViewBuilder private var folderLine: some View {
        switch MachineSetup.folderLine(folder: folder, createError: setup.createError, found: found,
                                       unanswered: current != nil && found == nil, machine: machine, managedState: managedState,
                                       pathHintRoot: addsWorkspace ? root : nil, l10n: l10n) {
        case .meta(let text):
            meta(text)
        case .verdict(let text, let tone):
            verdictLine(text, tone: tone)
        case .createFailed(let text):
            verdictLine(text, tone: .bad)
        case .noAnswer:
            noAnswer { attempt += 1 }
        case .checking:
            Text(MachineSetupCopy.setupChecking(machine: machine, l10n: l10n))
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
        }
    }

    // MARK: the name

    private var nameField: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(MachineSetupCopy.name(l10n)).fontWeight(.semibold)
            HStack(spacing: 8) {
                // The folder's until it is edited; from then on what was typed, emptied included.
                TextField(WorkspaceNameField.placeholder(folder: followed, l10n: l10n),
                          text: Binding(get: { setup.name.shown(folder: followed) },
                                        set: { setup.name.edit($0, folder: followed) }))
                    .textFieldStyle(.roundedBorder)
                    .onSubmit { create() }
                    .accessibilityLabel(MachineSetupCopy.name(l10n))
                    .disabled((fromGithub ? offline : disabled) || setup.creating)
                Button(action: create) {
                    HStack(spacing: 6) {
                        if setup.creating { ProgressView().controlSize(.mini) }
                        Text(MachineSetupCopy.create(l10n))
                    }
                }
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
                .controlSize(.small)
                .fontWeight(.semibold)
                .disabled(!canCreate)
            }
            let line = setup.name.line(folder: followed, l10n: l10n)
            if line.bad { verdictLine(line.text, tone: .bad) } else { meta(line.text) }
        }
    }

    private func githubField(_ integration: GithubIntegration) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            GithubFolderOption(runner: runner, integration: integration, queued: managedState != nil && !AgentListLogic.isOnline(runner),
                               disabled: setup.creating || (offline && integration.usable),
                               onCandidate: { setup.repository = $0 }, onEnter: { create() })
            if let why = setup.createError {
                verdictLine(MachineSetupCopy.setupCreateFailed(why: why, l10n: l10n), tone: .bad)
            } else if case .github(let pick)? = setup.repository {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(MachineSetupCopy.setupGithubDonePath(repository: pick.repository,
                                                              path: MachineSetup.homeShortPath(pick.path), l10n: l10n))
                        .font(.orbitMono)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    meta(MachineSetupCopy.githubDone(l10n))
                }
            }
        }
        .padding(.top, 10)
    }

    // MARK: lines

    /// A check the machine gave no answer to, and the way to ask it again.
    private func noAnswer(again: @escaping () -> Void) -> some View {
        HStack(spacing: 6) {
            verdictLine(MachineSetupCopy.setupNoAnswer(machine: machine, l10n: l10n), tone: .bad)
            Button(MachineSetupCopy.checkAgain(l10n), action: again)
                .buttonStyle(.plain)
                .font(.orbitLabel)
                .foregroundStyle(Color.accentColor)
        }
    }

    private func meta(_ text: String) -> some View {
        Text(text)
            .font(.orbitLabel)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func verdictLine(_ text: String, tone: FolderVerdict.Tone) -> some View {
        Text(text)
            .font(.orbitLabel)
            .foregroundStyle(tone == .ok ? SetupInk.found : tone == .warn ? SetupInk.warn : Color.red)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// The first line of a conversation that made its workspace (rule 8): what was made, where, and the two
/// ways to change it. Having said that is what lets the send ask nothing more first.
struct CreatedWorkspaceLineView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let line: CreatedWorkspaceLine
    let console: ConsoleModel

    @State private var renaming = false
    @State private var draft = ""
    @State private var showSettings = false

    /// Where the clone stands, from the detail's cloneState and what the stream said since (`WorkspaceClone.now`). Nil
    /// for a workspace that was not cloned from GitHub.
    private var clone: CloneHeard? {
        guard line.cloneState != nil else { return nil }
        return WorkspaceClone.now(stored: line.cloneState, live: app.cloneLedger.heard(line.workspaceID),
                                  storedAt: console.madeWorkspaceReadAt)
    }

    var body: some View {
        if let clone, let repository = line.repository, line.live, clone.state != .ready {
            CloneStatusLineView(line: line, repository: repository, clone: clone, showSettings: $showSettings)
                .sheet(isPresented: $showSettings) {
                    if let agents = app.agents, let agent = agents.agent(line.workspaceID) {
                        AgentSettingsSheet(agents: agents, agent: agent)
                    }
                }
        } else {
            created
        }
    }

    private var created: some View {
        VStack(spacing: 2) {
            // All on one line where it fits; a path that doesn't goes under it, whole, rather than
            // breaking at one of its slashes.
            ViewThatFits(in: .horizontal) {
                Text(madeAndWhere)
                VStack(spacing: 0) {
                    Text(made)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                    if let path = line.path {
                        Text(path)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }
            }
            // A workspace cloned from GitHub names its repository, a link to it there.
            if let repository = line.repository, let url = URL(string: "https://github.com/\(repository)") {
                Link(destination: url) {
                    HStack(spacing: 3) {
                        GithubMark()
                        Text(repository)
                    }
                }
                .foregroundStyle(Color.accentColor)
            }
            if line.live {
                HStack(spacing: 5) {
                    Button(MachineSetupCopy.createdRename(l10n)) {
                        draft = line.name
                        renaming = true
                    }
                    Text(verbatim: "·")
                    Button(MachineSetupCopy.createdSettings(l10n)) { showSettings = true }
                        .disabled(app.agents?.agent(line.workspaceID) == nil)
                }
                .buttonStyle(.plain)
                .foregroundStyle(Color.accentColor)
            }
        }
        .font(.orbitLabel)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity)
        .accessibilityIdentifier("created-workspace")
        .alert(MachineSetupCopy.createdRenameLabel(l10n), isPresented: $renaming) {
            TextField(MachineSetupCopy.createdRenameLabel(l10n), text: $draft)
            Button(l10n.t(OrbitL10n.Common.save)) {
                Task {
                    await console.renameCreatedWorkspace(draft)
                    await app.agents?.load()
                }
            }
            .keyboardShortcut(.defaultAction)
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        }
        .sheet(isPresented: $showSettings) {
            if let agents = app.agents, let agent = agents.agent(line.workspaceID) {
                AgentSettingsSheet(agents: agents, agent: agent)
            }
        }
    }

    private var made: AttributedString {
        var name = AttributedString(line.name)
        name.inlinePresentationIntent = .stronglyEmphasized
        return AttributedString("\(MachineSetupCopy.createdWorkspace(l10n)) ") + name
            + AttributedString(" \(MachineSetupCopy.createdOn(l10n)) \(line.machine)")
    }

    private var madeAndWhere: AttributedString {
        line.path.map { made + AttributedString(" · \($0)") } ?? made
    }
}

/// The same first line while a GitHub workspace's clone has not finished (board 01, P5), the port of web's
/// `CloneStatusLine`: Cloning with git's percentage, or why it failed with the way out — Retry always
/// (POST /workspaces/:id/clone/retry), and before it what the reason asks for: the App installed again, GitHub connected
/// again, or the workspace's settings for a folder already taken.
struct CloneStatusLineView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL
    let line: CreatedWorkspaceLine
    let repository: String
    let clone: CloneHeard
    @Binding var showSettings: Bool

    @State private var retrying = false

    private var failure: CloneFailure? { clone.state == .failed ? WorkspaceClone.failureOf(line.cloneError) : nil }

    var body: some View {
        Group {
            if let failure {
                failed(failure)
            } else {
                running
            }
        }
        .font(.orbitLabel)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity)
        .accessibilityIdentifier("created-workspace")
        // Where to install the App again: only asked for when the App is what is missing.
        .task(id: failure) {
            if failure == .appRemoved, app.github == nil { await app.loadGithub() }
        }
    }

    private var running: some View {
        VStack(spacing: 4) {
            HStack(spacing: 5) {
                ProgressView().controlSize(.mini)
                Text(clone.state == .cloning ? MachineSetupCopy.cloneCloning(l10n) : MachineSetupCopy.cloneWaiting(l10n))
                Text(repository).fontWeight(.semibold).foregroundStyle(.primary)
                Text(MachineSetupCopy.createdOn(l10n))
                Text(line.machine).fontWeight(.semibold).foregroundStyle(.primary)
            }
            .lineLimit(1)
            .truncationMode(.middle)
            if let progress = clone.progress {
                HStack(spacing: 6) {
                    ProgressView(value: Double(progress), total: 100)
                        .frame(width: 120)
                        .accessibilityLabel("\(MachineSetupCopy.cloneCloning(l10n)) \(repository)")
                    Text(verbatim: "\(progress)%").monospacedDigit()
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func failed(_ failure: CloneFailure) -> some View {
        VStack(spacing: 3) {
            // The mark rides inside the reason, so a long reason wraps with it.
            (Text(Image(systemName: "exclamationmark.circle.fill")) + Text(verbatim: " ") + Text(reason(failure)))
                .foregroundStyle(Color.red)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 5) {
                switch failure {
                case .appRemoved:
                    if let installURL = app.github?.installUrl.flatMap(URL.init(string:)) {
                        Link(destination: installURL) {
                            HStack(spacing: 3) {
                                Text(MachineSetupCopy.cloneInstallOnGithub(l10n))
                                Image(systemName: "arrow.up.right.square")
                            }
                        }
                        Text(verbatim: "·")
                    }
                    retryButton
                case .signInExpired:
                    Button(MachineSetupCopy.cloneReconnect(l10n)) { reconnect() }
                    Text(verbatim: "·")
                    retryButton
                case .folderTaken, .other:
                    retryButton
                    Text(verbatim: "·")
                    Button(MachineSetupCopy.createdSettings(l10n)) { showSettings = true }
                        .disabled(app.agents?.agent(line.workspaceID) == nil)
                }
            }
            .buttonStyle(.plain)
            .foregroundStyle(Color.accentColor)
        }
    }

    private func reason(_ failure: CloneFailure) -> String {
        switch failure {
        case .appRemoved: return MachineSetupCopy.cloneAppRemoved(repository: repository, l10n: l10n)
        case .signInExpired: return MachineSetupCopy.cloneSignInExpired(l10n)
        case .folderTaken, .other:
            return MachineSetupCopy.cloneCouldNot(repository: repository, why: WorkspaceClone.reason(line.cloneError), l10n: l10n)
        }
    }

    private var retryButton: some View {
        Button(MachineSetupCopy.cloneRetry(l10n)) {
            retrying = true
            Task {
                if let why = await app.retryClone(workspaceID: line.workspaceID) {
                    app.showToast(MachineSetupCopy.cloneRetryFailed(l10n), detail: why, tone: .error)
                }
                retrying = false
            }
        }
        .disabled(retrying)
    }

    private func reconnect() {
        Task {
            do {
                openURL(try await app.githubSignInURL())
            } catch {
                app.showToast(MachineSetupCopy.setupGithubConnectFailed(why: APIClient.failureReason(error), l10n: l10n), tone: .error)
            }
        }
    }
}
