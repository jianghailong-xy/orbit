import SwiftUI
import OrbitKit

// One engine CLI on one runner, one push from the Engines rows of that runner's page
// (ios-detail.png ④): its version and whether it is kept current, then every account it is signed
// into on that machine — Default and each one the runner added — with that account's own sign-in
// state and quota (`CodexAccounts`, the same split the New Session picker reads). Signing in, again
// or for the first time, is `RunnerSignInView` for that account, started by the press that opens it
// and folded back once the account is signed in; Add Account starts signing a new one in at once,
// under a name it picks and the user can change, and folds back once that account is signed in. On a
// phone an account's row says only where it stands — Paused, a login about to lapse, what being signed
// out costs — and its presses are on its left swipe (Pause or Resume, and Remove, after asking) and its
// long-press menu (all of those, Rename… and Sign In Again too); a Mac keeps them on the row. An added
// account's Remove deletes its sign-in from the machine; Default's, offered while another account of the
// engine is there, takes it off Orbit's list alone — the machine and the CLI in a terminal keep it — and
// the accounts then end with a line naming it and Use again, which brings it back. None of it can reach
// a machine that is offline, so there the presses are greyed and the page says why — all but Rename…
// (Default's too: a name is a label Orbit keeps, and the machine has no say), the pause, and Default's
// Remove and Use again, which Orbit keeps as well.

/// The engine page for `engine` on the runner `runnerID` — the frame `NavNode.runnerEngine` names.
struct RunnerEnginePage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let runnerID: String
    let engine: String

    var body: some View {
        if let runners = model.runners, let runner = runners.runner(runnerID) {
            RunnerEngineContent(runners: runners, runner: runner, engine: engine)
        } else {
            ContentUnavailableView(RunnerPageFormat.engineName(engine), systemImage: "desktopcomputer",
                                   description: Text(l10n.t(OrbitL10n.Sessions.composerRunnerGone)))
        }
    }
}

private struct RunnerEngineContent: View {
    @Environment(\.l10n) private var l10n
    let runners: RunnersModel
    let runner: Runner
    let engine: String
    /// Whether the app can be seen, which the page's poll reads (`ViewPoll`).
    @Environment(AppModel.self) private var model
    /// In a team an engine's page is each member's own sign-ins, and only the rest of it an owner's or admin's.
    @Environment(\.machineAccess) private var access

    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    /// Whose sign-in card is open: an account's id, or `adding` for a new one. One at a time — the
    /// runner runs one sign-in relay at a time.
    @State private var signingIn: String?
    @State private var newAccountName = ""
    /// Add Account's own: the name it picked, the accounts the runner had when it was pressed (nil
    /// before it ever was) — the one it adds is the newest the runner reports that isn't among them —
    /// and a name saved before the runner reported that account to give it to.
    @State private var newAccountPicked = ""
    @State private var accountsBeforeAdd: Set<String>?
    @State private var newAccountWaiting: String?
    /// The name field has the caret, which the card waits for; a rename of the added account is on
    /// its way, which it waits for too.
    @FocusState private var newAccountFocused: Bool
    @State private var newAccountRenaming = false
    @State private var pendingRemoval: RunnerPageFormat.AccountLine?
    /// The added Claude Code account whose Set as default confirmation is up.
    @State private var pendingSetDefault: RunnerPageFormat.AccountLine?
    /// Default's Sign out… confirmation is up; `forcingSignOut` is the second question, once the runner
    /// refused because sessions run on Default; `signOutSent` is this page's own request awaiting that word.
    @State private var pendingSignOut: RunnerPageFormat.AccountLine?
    @State private var forcingSignOut: RunnerPageFormat.AccountLine?
    @State private var signOutSent = false
    /// This page's own Set as default request is on its way: the menu item says busy until it lands.
    @State private var swapPressing = false
    /// Use again is on its way: the button stays busy until the list read after it carries Default back
    /// and its line goes.
    @State private var restoring = false
    /// The account whose Pause Account sheet is up: raised by its swipe or its long-press menu.
    @State private var pausing: RunnerPageFormat.AccountLine?
    /// The account whose card said its sign-in landed, a moment after it said so: the card folds
    /// back once the runner reports the account that way too (`foldsBack`).
    @State private var landedHere: String?
    /// The account whose rename alert is up, and the name being typed into it — seeded in the same
    /// press that raises the alert, as the session rename's is (SessionRenameAlert.swift).
    @State private var renaming: RunnerPageFormat.AccountLine?
    @State private var renameDraft = ""
    @State private var notice: String?
    /// A Fix with an agent press is on its way: its button holds until the list read after it.
    @State private var fixPressing = false

    private static let adding = "+"
    /// What a runner account's pause applies to, as the Pause Account sheet says it.
    private var pauseScope: String { l10n.t(OrbitL10n.Projects.runnerAccountPauseScope) }
    /// A Mac keeps an account's presses on its row — a pointer has no habit of swiping a row open —
    /// where a phone keeps them on the row's swipe and long-press menu.
    private static let pressesOnRow: Bool = {
        #if os(macOS)
        return true
        #else
        return false
        #endif
    }()

    var body: some View {
        let now = Date()
        let health = RunnerPageFormat.engines(runner).first { $0.engine == engine }
        let offline = RunnerPageFormat.isOffline(runner, now: now)
        Form {
            head(health, now: now)
            if engine == "dsh" {
                dshSection(offline: offline)
                    .disabled(!access.manages)
            } else if engine == CursorRuntime.engine, CursorRuntime.state(of: runner).blocks {
                cursorStateSection(health, offline: offline)
                    .disabled(!access.manages)
            } else if let health, health.installed == true, let login = RunnerPageFormat.loginEngine(engine) {
                accountsSection(health, login: login, offline: offline, now: now)
            } else if let login = RunnerPageFormat.loginEngine(engine) {
                installSection(MachinesAndModels.rowKind(MachinesAndModels.engineHealth(runner, login), install: runner.install,
                                                      engine: login),
                               installable: MachinesAndModels.installable(runner, login), offline: offline)
                    .disabled(!access.manages)
            } else if engine == "opencode" {
                installSection(MachinesAndModels.rowKind(health, install: runner.install, slug: engine),
                               installable: MachinesAndModels.installsOpenCode(runner), offline: offline)
                    .disabled(!access.manages)
            } else if engine == "pi" {
                installSection(MachinesAndModels.rowKind(health, install: runner.install, slug: engine),
                               installable: MachinesAndModels.installsFromPage(runner, engine: engine), offline: offline)
                    .disabled(!access.manages)
            }
            // Cursor CLI stays on the build Orbit pins, which a runner release moves: Update Engines Now
            // has nothing to do for it (board iOS 2).
            if engine != CursorRuntime.engine {
                updateSection(offline: offline)
                    .disabled(!access.manages)
            }
        }
        .formStyle(.grouped)
        .orbitRevealSurface()   // macOS: reveal the unified `orbitSurface` behind the grouped form
        .navigationTitle(RunnerPageFormat.engineName(engine))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .alert(l10n.t(OrbitL10n.Projects.runnerAccountRenameTitle), isPresented: renameAsked, presenting: renaming) { line in
            TextField(line.isDefault ? l10n.t(OrbitL10n.Projects.runnerAccountDefault) : l10n.t(OrbitL10n.Auth.setupName), text: $renameDraft)
            // Default action, so Return in the field commits.
            Button(l10n.t(OrbitL10n.Common.save)) { rename(line) }
                .keyboardShortcut(.defaultAction)
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        }
        .sheet(item: $pausing) { line in
            AccountPauseSheet(name: line.name, scope: pauseScope,
                              windows: RunnerPageFormat.accountWindows(runner, engine: engine, account: line.id, now: Date())) { minutes in
                await pause(line, minutes: minutes)
            }
        }
        .runnerNotice(notice)
        .onChange(of: runner.accountRemove) { _, state in signOutAnswered(state, health: health) }
        // A sign-in lands on the machine's next check-in: read it again while the page is up — and the
        // app can be seen (`ViewPoll`).
        .task(id: runner.id) {
            await ViewPoll.run(model, every: 10, inFlight: { 10 }) { await runners.load() }
        }
        .refreshable { await runners.load() }
    }

    // MARK: sections

    /// DeepSeek Harness has no sign-in here: every session runs on the DeepSeek key it was started with.
    /// What this machine decides is whether it can start Harness at all — and the one fix that happens
    /// here is installing the pinned CLI (web parity: DeepSeek Harness's machine rows on Machines & models).
    @ViewBuilder private func dshSection(offline: Bool) -> some View {
        let state = DshRuntime.state(of: runner)
        Section {
            Text(state.words(l10n) ?? DshRuntime.readyLineWords(l10n))
                .foregroundStyle(state == .ready ? Color.secondary : RunnerInk.amber)
            if let hint = state.hint(l10n) {
                Text(hint).font(.orbitLabel).foregroundStyle(Color.secondary)
            }
            if state.installable {
                Button(l10n.t(OrbitL10n.Projects.runnerDshInstall)) {
                    let id = runner.id
                    Task {
                        if let failure = await runners.installDsh(id) { show(failure) }
                        await runners.load()
                    }
                }
                .disabled(offline || runner.install?.inFlight == true)
            }
            if runner.install?.engine == "dsh", let message = runner.install?.message, !message.isEmpty {
                Text(message).font(.orbitLabel).foregroundStyle(Color.secondary)
            }
        }
    }

    /// An engine the machine doesn't have — a sign-in engine, or OpenCode — installed from here as the
    /// web's engine row installs it: Install, or Retry after an install that failed, and the relay's own
    /// words while it runs. Nothing for an Antigravity this runner can't run at all (`installable`).
    @ViewBuilder private func installSection(_ kind: MachinesAndModels.RowKind, installable: Bool,
                                             offline: Bool) -> some View {
        if kind == .installing || installable {
            Section {
                if kind == .installing {
                    Text(l10n.t(OrbitL10n.Settings.machinesInstallingEllipsis))
                        .foregroundStyle(Color.secondary)
                } else {
                    Button(kind == .installFailed ? l10n.t(OrbitL10n.Common.retry) : l10n.t(OrbitL10n.Settings.machinesInstallEngine, ["engine": .text(RunnerPageFormat.engineName(engine))])) { install() }
                        .disabled(offline || runner.install?.inFlight == true)
                }
                if runner.install?.engine == engine, let message = runner.install?.message, !message.isEmpty {
                    Text(message)
                        .font(.orbitLabel)
                        .foregroundStyle(Color.secondary)
                }
                // Install failed: an agent can be sent to fix it, under the failure; Retry stays as it is.
                if let fix = RunnerAgentFixLogic.installFailedState(runner, engine: engine, l10n: l10n) {
                    VStack(alignment: .leading, spacing: 6) {
                        RunnerAgentFixButton(state: fix, pressing: fixPressing) {
                            fixWithAnAgent(RunnerAgentFixTarget(kind: .installFailed, engine: engine))
                        }
                        RunnerAgentFixLine(state: fix) { openSession($0) }
                    }
                }
            } footer: {
                // Cursor CLI's page has no Update Engines Now to carry its footer.
                if engine == CursorRuntime.engine { Text(cursorFooter(offline: offline)) }
            }
        }
    }

    /// Cursor CLI on a runner that can't run it at all (board iOS 2, its four states): a runner that
    /// predates it, a platform its pinned build doesn't run on, or a build other than the pinned one —
    /// what the state means and what fixes it, and the one fix that happens here: putting the pinned build
    /// back (Reinstall). Nothing about accounts, which no sign-in here would make usable.
    @ViewBuilder private func cursorStateSection(_ health: RunnerEngineHealth?, offline: Bool) -> some View {
        let state = CursorRuntime.state(of: runner)
        Section {
            if let label = state.label {
                Text(label).foregroundStyle(RunnerInk.amber)
            }
            if let hint = CursorRuntime.stateHint(state, installationError: health?.installationError, l10n: l10n) {
                Text(hint).font(.orbitLabel).foregroundStyle(Color.secondary)
            }
            if let reinstall = CursorRuntime.installLabel(state, l10n: l10n) {
                Button(reinstall) { install() }
                    .disabled(offline || runner.install?.inFlight == true)
            }
            if runner.install?.engine == engine, let message = runner.install?.message, !message.isEmpty {
                Text(message).font(.orbitLabel).foregroundStyle(Color.secondary)
            }
        } footer: {
            Text(cursorFooter(offline: offline))
        }
    }

    /// Cursor CLI's page footer: its version is the one Orbit pins; an offline machine says what it can't do.
    private func cursorFooter(offline: Bool) -> String {
        offline ? RunnerPageCopy.enginesOfflineFooter(l10n) : CursorRuntime.enginePageFooter
    }

    /// The engine, its version and whether it is kept current.
    @ViewBuilder private func head(_ health: RunnerEngineHealth?, now: Date) -> some View {
        Section {
            HStack(spacing: 12) {
                ProviderMark(provider: engine, size: 30, label: RunnerPageFormat.engineName(engine))
                VStack(alignment: .leading, spacing: 1) {
                    Text(RunnerPageFormat.engineName(engine))
                        .font(.headline)
                    Text(versionLine(health, now: now))
                        .font(.orbitListSubtitle)
                        .foregroundStyle(Color.secondary)
                    // The check got no answer: said once here, as the web puts it under the group's
                    // head. Signing in is not the fix for a timeout.
                    if let health,
                       let note = RunnerPageFormat.couldntCheckNote(health, engine: engine, l10n: l10n),
                       !RunnerPageFormat.claudeRegionBlocked(runner, engine: engine),
                       !(engine == CursorRuntime.engine && CursorRuntime.state(of: runner).blocks) {
                        Text(note)
                            .font(.orbitLabel)
                            .foregroundStyle(Color.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let health, let failed = RunnerPageFormat.updateFailedLine(
                        health, now: now, dismissed: runner.engineUpdateDismissals?[engine], l10n: l10n) {
                        Text(failed)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(RunnerInk.amber)
                    }
                    // Until the next release: only a warning against a known latest has one to wait for.
                    if let health, RunnerPageFormat.offersUpdateWarningDismiss(runner, health: health, now: now) {
                        Button(RunnerPageCopy.engineUpdateDismiss(l10n)) { dismissUpdateWarning() }
                            .disabled(!access.manages)
                            .linkButtonStyle()
                            .font(.orbitLabel)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 4)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
        }
    }

    /// Every login the engine has on that machine, each with its own state and quota. Antigravity's are
    /// Google sign-ins, drawn the same way: the runner's own is Default, and Add Account signs another
    /// one in where the runner can keep it apart (`RunnerPageFormat.canAddAccount`) — a macOS runner, or
    /// one too old to sign in with Google at all, says so instead. Every Google sign-in on the page
    /// starts above the section's footer, so Google's terms are said there, once. While Default is
    /// removed from Orbit, the accounts that remain are listed — the only one too — and end with
    /// Default's line and Use again.
    @ViewBuilder private func accountsSection(_ health: RunnerEngineHealth, login: LoginEngine, offline: Bool,
                                              now: Date) -> some View {
        let lines = TeamMachines.lines(
            RunnerPageFormat.accountLines(health, usage: CodexAccounts.usage(engine, planUsage: runner.planUsage,
                                                                             engines: runner.engines), l10n: l10n),
            engine: engine, inTeam: access.inTeam)
        Section {
            ForEach(lines) { line in
                let canPause = RunnerPageFormat.keepsAccounts(engine)
                    && (health.accounts ?? []).contains { $0.id == line.id }
                // A row whose sign-in card is open has no swipe: its code field takes the drags.
                withActions(accountRow(line, login: login, offline: offline, now: now, canPause: canPause),
                            id: "\(engine)/\(line.id)",
                            trailing: signingIn == line.id ? []
                                : trailingActions(line, health: health, canPause: canPause, offline: offline, now: now),
                            menu: accountMenu(line, health: health, canPause: canPause, offline: offline, now: now))
                    // On the account's own row, whose swipe or menu raises it, so the panel opens
                    // against the row rather than at the top of the page.
                    .orbitConfirmation({ _ in removalTitle },
                                       isPresented: removalAsked, presenting: pendingRemoval) { line in
                        Button(l10n.t(OrbitL10n.Settings.poolRemove), role: .destructive) { remove(line) }
                        Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
                    } message: { line in
                        Text(removalNote(line))
                    }
                    .orbitConfirmation({ _ in pendingSignOut.map { signOutQuestion($0).title } ?? "" },
                                       isPresented: signOutAsked, presenting: pendingSignOut) { line in
                        Button(RunnerAccountCopy.defaultSignOutConfirm(l10n), role: .destructive) {
                            signOut(line, force: false)
                        }
                        Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
                    } message: { line in
                        Text(signOutQuestion(line).message)
                    }
                    .orbitConfirmation({ _ in forcingSignOut.map { forcingSignOutQuestion($0).title } ?? "" },
                                       isPresented: forceSignOutAsked, presenting: forcingSignOut) { line in
                        Button(RunnerAccountCopy.defaultSignOutConfirm(l10n), role: .destructive) {
                            signOut(line, force: true)
                        }
                        Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
                    } message: { line in
                        Text(forcingSignOutQuestion(line).message)
                    }
                    .orbitConfirmation({ _ in setDefaultTitle },
                                       isPresented: setDefaultAsked, presenting: pendingSetDefault) { line in
                        Button(RunnerAccountCopy.setDefaultConfirm(l10n)) { setDefault(line) }
                        Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
                    } message: { line in
                        Text(setDefaultNote(line))
                    }
            }
            if !access.inTeam, let removed = RunnerPageFormat.removedDefaultLine(health, l10n: l10n),
               let name = RunnerPageFormat.removedDefaultName(health, l10n: l10n) {
                removedDefaultRow(removed, name: name, login: login)
            }
            // A machine blocked for the Claude region adds no Claude account — that is a sign-in — and
            // offers Check Again in Add Account's place (board 03); the accounts stay as they are.
            if RunnerPageFormat.claudeRegionBlocked(runner, engine: engine) {
                Button(ClaudeRegionCopy.checkAgainTitle(l10n)) { checkRegion() }
                    .disabled(offline || !access.manages || runners.regionChecking.contains(runner.id))
            } else if RunnerPageFormat.keepsAccounts(engine), RunnerPageFormat.canSignIn(runner, engine: engine),
                      lines.isEmpty || (access.inTeam && signingIn == CodexAccounts.defaultID) {
                // The card stays up once the account it signs in is listed, until that sign-in ends.
                firstSignInRow(login: login, offline: offline)
            } else if RunnerPageFormat.canAddAccount(runner, engine: engine) {
                addAccountRow(health, login: login, offline: offline)
            } else if let hint = RunnerPageFormat.signInHint(runner, engine: engine, l10n: l10n) {
                Text(hint)
                    .font(.orbitLabel)
                    .foregroundStyle(Color.secondary)
            }
        } header: {
            RunnerSectionHeader(RunnerPageFormat.accountsTitle(runner, engine: engine, l10n: l10n))
        } footer: {
            if access.inTeam { Text(TeamMachines.signInsNote) }
            if RunnerPageFormat.claudeRegionBlocked(runner, engine: engine),
               let region = RunnerPageFormat.claudeRegionNote(runner, now: now, l10n: l10n) {
                ClaudeRegionNoteView(region: region, offline: offline)
            } else if engine == "antigravity" && RunnerPageFormat.antigravityCanSignIn(runner) {
                VStack(alignment: .leading, spacing: 8) {
                    GoogleSignInTermsView()
                    if offline {
                        Text(RunnerPageCopy.enginesOfflineFooter(l10n))
                    }
                }
            } else if engine == CursorRuntime.engine {
                Text(cursorFooter(offline: offline))
            } else if offline {
                Text(RunnerPageCopy.enginesOfflineFooter(l10n))
            }
        }
        // A name saved for the account Add Account is adding, before the runner reported it, goes to
        // that account once it does — whether or not its card is still open.
        .onChange(of: newAccount(health)?.id) { _, _ in
            guard let added = newAccount(health), let name = newAccountWaiting else { return }
            newAccountWaiting = nil
            renameNewAccount(added, to: name)
        }
    }

    /// Update Engines Now updates every CLI on the machine, this one with them. DeepSeek Harness's footer
    /// says it has no sign-in rather than where sign-ins live.
    @ViewBuilder private func updateSection(offline: Bool) -> some View {
        Section {
            Button(RunnerPageCopy.updateEnginesNow(l10n)) { updateEngines() }
                .disabled(offline || RunnerPageFormat.engineUpdateInFlight(runner.install))
            let relay = RunnerPageFormat.updateRelayLines(runner.install, l10n: l10n)
            if !relay.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(relay.enumerated()), id: \.offset) { _, line in
                        Text(line.text)
                            .font(.orbitLabel)
                            .foregroundStyle(line.failed ? RunnerInk.red : Color.secondary)
                    }
                }
            }
            // A failed line: an agent can be sent to fix it, under the report, as on an Install failed panel.
            if let fix = RunnerAgentFixLogic.engineUpdateState(runner, l10n: l10n) {
                VStack(alignment: .leading, spacing: 6) {
                    RunnerAgentFixButton(state: fix, pressing: fixPressing) {
                        fixWithAnAgent(RunnerAgentFixTarget(kind: .engineUpdateFailed, engine: nil))
                    }
                    RunnerAgentFixLine(state: fix) { openSession($0) }
                }
            }
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                Text(offline ? RunnerPageCopy.enginesOfflineFooter(l10n)
                     : RunnerPageFormat.isManaged(runner)
                         ? (engine == "dsh" ? DshRuntime.managedEnginePageFooterWords(l10n) : RunnerPageCopy.enginesManagedFooter(l10n))
                     : engine == "dsh" ? DshRuntime.enginePageFooterWords(l10n) : RunnerPageCopy.enginesFooter(l10n))
                TeamAdminOnlyNote()
            }
        }
    }

    // MARK: rows

    /// One account: its name and where it lives, where it stands, its windows — a login about to lapse,
    /// a pause, what being signed out costs — and its way (back) in where it is out.
    @ViewBuilder private func accountRow(_ line: RunnerPageFormat.AccountLine, login: LoginEngine, offline: Bool,
                                         now: Date, canPause: Bool) -> some View {
        let unknown = line.auth == "unknown"
        // No reading is shown for a check that got no answer: the snapshot beside it may be older
        // than the account's last sign-out (web's QuotaCell).
        let windows = unknown ? [] : RunnerPageFormat.accountWindows(runner, engine: engine, account: line.id, now: now)
        let alone = (runner.engines?.first(where: { $0.engine == engine })?.accounts?.count ?? 0) < 2
        // A Cursor CLI account a turn met Cursor's limit on is spent until its usage resets, which no
        // reading says (web's "Spent · resets …").
        let spent = line.auth == "yes"
            ? RunnerPageFormat.accountUsageLimit(runner, engine: engine, account: line.id, now: now) : nil
        let status = spent.map { RunnerPageFormat.Status(text: CursorRuntime.spentStatus($0, now: now, l10n: l10n), tone: .warn) }
            ?? RunnerPageFormat.authStatus(line.auth, l10n: l10n)
        let removal = RunnerPageFormat.removal(runner.accountRemove, engine: engine, account: line.id, l10n: l10n)
        // On a machine blocked for the Claude region an account says its sign-in alone: no quota is read
        // there, and nothing signs it in again or renews it (web parity).
        let regionBlocked = RunnerPageFormat.claudeRegionBlocked(runner, engine: engine)
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 4) {
                        Text(line.name)
                            .font(.headline)
                        // Web's DEFAULT chip: a Default renamed in Orbit, or promoted by Set as default
                        // while keeping its name (`AccountName`'s re-chip).
                        if line.isDefault && line.name != l10n.t(OrbitL10n.Projects.runnerAccountDefault) {
                            PoolChip(text: RunnerEngineSetDefaultViews.defaultChip(l10n))
                        }
                        // Where Automatic starts the next session — the account pools' mark for the same
                        // thing (web `AccountName`).
                        if RunnerPageFormat.marksNext(runner, engine: engine, account: line.id, now: now) {
                            PoolChip(text: SharedPoolPage.nextChip(l10n))
                        }
                    }
                    if let subtitle = line.subtitle {
                        // What doesn't fit goes from the middle: a Kimi account's site leads the line,
                        // and the directory's last part is what tells two accounts apart.
                        Text(subtitle)
                            .font(.orbitLabel)
                            .foregroundStyle(Color.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }
                Spacer(minLength: 8)
                if let status {
                    Text(status.text)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(RunnerInk.status(status.tone))
                }
            }
            if !windows.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(PlanUsageDisplayGroup.headed(windows, provider: engine)) { row in
                        RunnerWindowRow(row: row, resets: RunnerPageFormat.resetsLine(row, now: now, l10n: l10n))
                    }
                }
            } else if line.envKey {
                Text(l10n.t(OrbitL10n.Settings.accountCopyEnvKeyLine))
                    .font(.orbitLabel)
                    .foregroundStyle(Color.secondary)
            } else if let failure = RunnerPageFormat.accountQuotaReadFailure(runner, engine: engine, account: line.id,
                                                                            auth: line.auth ?? "unknown", now: now, l10n: l10n) {
                // Antigravity's quota read ended without an answer: why, in agy's words, instead of
                // "No quota reported" beside a sign-in that still holds (board 08).
                quotaReadFailure(failure)
            } else if line.auth == "yes", engine == CursorRuntime.engine {
                // Cursor reports no share of this account's usage, or only 0%, which is no reading
                // (contract §11): under the plan's name, no number at all rather than one Orbit made up.
                cursorUsageUnavailable(plan: line.plan)
            } else if line.auth == "yes", RunnerPageFormat.reportsQuota(engine), !regionBlocked {
                // Kimi only: a read that held no window at all is a plan with no quota limit, said so —
                // not the failed-or-never-ran read's "No quota reported" (web QuotaCell).
                Text(RunnerPageFormat.accountNoQuotaLimit(runner, engine: engine, account: line.id)
                     ? RunnerPageCopy.engineNoQuotaLimit(l10n) : RunnerPageCopy.engineNoQuota(l10n))
                    .font(.orbitLabel)
                    .foregroundStyle(Color.secondary)
            } else if unknown, !regionBlocked {
                Text(RunnerPageCopy.engineNoReading(l10n))
                    .font(.orbitLabel)
                    .foregroundStyle(Color.secondary)
            }
            // A login about to lapse, said before it does the way Claude Code says it, with the way to
            // renew it beside it: the row's own sign-in, into the same account.
            if signingIn != line.id, !regionBlocked, let expiring = RunnerPageFormat.loginExpiresLine(line, now: now, l10n: l10n) {
                HStack(alignment: .firstTextBaseline) {
                    Label(expiring, systemImage: "exclamationmark.triangle.fill")
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(RunnerInk.amber)
                    Spacer(minLength: 8)
                    Button(RunnerPageCopy.engineRenew(l10n)) { signingIn = line.id }
                        .buttonStyle(.bordered)
                        .buttonBorderShape(.capsule)
                        .controlSize(.small)
                        .disabled(offline || !access.signsIn || removal?.pending == true)
                }
            }
            // Default's relayed state is always its sign-out: the runner is taking the login off the machine.
            if line.isDefault, removal?.pending == true {
                Text(RunnerAccountCopy.defaultSigningOut(l10n))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
            }
            if let moving = removal?.moving {
                Text(moving)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
            }
            // Becoming the Default, or a swap that failed: the same chrome Set as default shots render.
            RunnerEngineSetDefaultViews.SwapStatus(runner: runner, line: line)
            if let refused = removal?.refused {
                Text(refused)
                    .font(.orbitLabel)
                    .foregroundStyle(RunnerInk.red)
            }
            // Refused because sessions are running in it: which ones, each a way to it (web parity).
            if let blocking = removal?.blocking, !blocking.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(blocking) { session in
                        blockingSessionRow(session)
                    }
                }
            }
            if let block = AccountHealth.block(runners.healthBlocks, runnerID: runner.id, engine: engine, account: line.id) {
                AccountHealthRow(block: block, now: now) { await runners.checkAccountAgain(block) }
            }
            if signingIn == line.id {
                RunnerSignInView(runnerID: runner.id, engine: login, account: line.signInAccount, autoStart: true,
                                 onClose: { closeSignIn() }, onSignedIn: { landed(line.id) })
            } else if Self.pressesOnRow && canPause && (line.auth == "yes" || AccountPause.isPaused(line.pausedUntil, now: now)) {
                AccountPauseControls(name: line.name, pausedUntil: line.pausedUntil, scope: pauseScope, windows: windows,
                                     canManage: access.signsIn, signedInAction: regionBlocked ? nil : { signingIn = line.id },
                                     signInDisabled: offline || !access.signsIn || removal?.pending == true) { minutes in
                    await runners.pauseAccount(runner.id, engine: login, account: line.id, durationMinutes: minutes)
                }
            } else {
                if !Self.pressesOnRow {
                    // Paused is the row's state; Resume and a new duration are its swipe's and menu's.
                    AccountPauseLine(pausedUntil: line.pausedUntil)
                }
                if !regionBlocked, let note = RunnerPageFormat.signedOutNote(line, alone: alone, engine: engine, l10n: l10n)
                    ?? RunnerPageFormat.keychainUnreadableNote(line, l10n: l10n) {
                    Text(note)
                        .font(.orbitLabel)
                        .foregroundStyle(Color.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                // A Default that runs on the machine's Gemini key is not signed in to Google. Alone it
                // offers that sign-in, as it always has — on a runner too old to add accounts it is the
                // only way in; beside Google accounts Add Account is where another joins (as on web). On a
                // phone an account signed in is signed in again from its long-press menu.
                // The check got no answer: no sign-in on the row (it is the menu's, for the case the
                // login really is gone). A Mac keeps its Sign In Again on a signed-in row; a phone
                // offers one only where the account is out.
                if RunnerPageFormat.canSignIn(runner, engine: engine) && (!line.envKey || alone)
                    && (line.auth == "no" || (Self.pressesOnRow && line.auth == "yes")) {
                    Button(line.envKey ? l10n.t(OrbitL10n.Settings.accountCopySignInWithGoogle) : line.auth == "yes" ? l10n.t(OrbitL10n.Settings.accountCopySignInAgain) : RunnerPageCopy.signIn(l10n)) {
                        signingIn = line.id
                    }
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.capsule)
                    .controlSize(.small)
                    .disabled(offline || !access.signsIn || removal?.pending == true)
                }
            }
        }
        .padding(.vertical, 4)
        .onChange(of: foldsBack(line, now: now)) { _, fold in
            if fold { closeSignIn() }
        }
    }

    /// One session a refused removal lists: its dot, its title as a link, where it stands, and Open
    /// session — the whole row a press that opens it.
    private func blockingSessionRow(_ session: RunnerPageFormat.BlockingSession) -> some View {
        Button { openSession(session.id) } label: {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Circle()
                    .fill(RunnerInk.status(session.tone))
                    .frame(width: 6, height: 6)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] }
                Text(session.title)
                    .foregroundStyle(Color.accentColor)
                    .lineLimit(1)
                    .truncationMode(.tail)
                if let label = session.label {
                    Text(label)
                        .foregroundStyle(Color.secondary)
                }
                Spacer(minLength: 8)
                Text("\(RunnerAccountCopy.inUseOpen(l10n)) →")
                    .foregroundStyle(Color.accentColor)
            }
            .font(.orbitLabel)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// The row with its presses: its long-press menu, and its left swipe — on a phone (iOS 26,
    /// compact width) drawn as the session list draws its own (`circleSwipeActions`), since the
    /// system's would be stretched to the whole height of an account's row; elsewhere the system's.
    @ViewBuilder private func withActions<Row: View, Menu: View>(_ row: Row, id: String, trailing: [RowSwipeAction],
                                                                 menu: Menu) -> some View {
        #if os(iOS)
        if #available(iOS 26.0, *), horizontalSizeClass == .compact, !trailing.isEmpty {
            row
                .contextMenu { menu }
                .circleSwipeActions(id: id, leading: [], trailing: trailing, leadingFullSwipe: false)
        } else {
            systemSwipeActions(row, trailing: trailing)
                .contextMenu { menu }
        }
        #else
        systemSwipeActions(row, trailing: trailing)
            .contextMenu { menu }
        #endif
    }

    private func systemSwipeActions<Row: View>(_ row: Row, trailing: [RowSwipeAction]) -> some View {
        row.swipeActions(edge: .trailing, allowsFullSwipe: false) {
            ForEach(trailing) { action in
                Button(role: action.role, action: action.perform) {
                    Label(action.title, systemImage: action.systemImage)
                }
                .tint(action.tint)
                .disabled(!action.isEnabled)
            }
        }
    }

    /// An account's left swipe, from the screen edge inward: Remove outermost — an added account's, and
    /// Default's while another account is there (`RunnerPageFormat.offersRemove`), after asking, never by
    /// a full swipe — then Pause, or Resume while it is paused. Pause opens the Pause Account sheet;
    /// Resume is done at once. Both work offline: a pause is Orbit's to keep, as Default's removal is.
    private func trailingActions(_ line: RunnerPageFormat.AccountLine, health: RunnerEngineHealth, canPause: Bool,
                                 offline: Bool, now: Date) -> [RowSwipeAction] {
        var actions: [RowSwipeAction] = []
        if RunnerPageFormat.offersRemove(line, health: health, runner: runner) {
            actions.append(RowSwipeAction(title: l10n.t(OrbitL10n.Settings.poolRemove), systemImage: "trash", tint: .red, role: .destructive,
                                          isEnabled: RunnerPageFormat.canRemove(line, offline: offline),
                                          perform: { pendingRemoval = line }))
        }
        if canPause {
            if AccountPause.isPaused(line.pausedUntil, now: now) {
                actions.append(RowSwipeAction(title: l10n.t(OrbitL10n.Projects.scheduleActionsResume), systemImage: "play", tint: .green,
                                              isEnabled: access.signsIn, perform: { resume(line) }))
            } else if line.auth == "yes" {
                actions.append(RowSwipeAction(title: l10n.t(OrbitL10n.Projects.scheduleActionsPause), systemImage: "pause", tint: .orange,
                                              isEnabled: access.signsIn, perform: { pausing = line }))
            }
        }
        return actions
    }

    /// An account's long-press menu: everything its row and swipe offer, so it is all in reach of
    /// VoiceOver and of anyone who doesn't swipe. Rename stays out of the swipe: it opens an editor
    /// rather than performing the action, which is not what a swipe promises (SessionRowActions.swift);
    /// Sign In Again opens the account's sign-in on its row, so it is the menu's alone too.
    @ViewBuilder private func accountMenu(_ line: RunnerPageFormat.AccountLine, health: RunnerEngineHealth,
                                          canPause: Bool, offline: Bool, now: Date) -> some View {
        let removal = RunnerPageFormat.removal(runner.accountRemove, engine: engine, account: line.id, l10n: l10n)
        Button {
            renameDraft = line.name
            renaming = line
        } label: {
            Label(l10n.t(OrbitL10n.Settings.accountCopyRename), systemImage: "pencil")
        }
        .disabled(!access.signsIn)
        if (line.auth == "yes" || (line.auth == "unknown" && !line.keychainUnreadable)) && !line.envKey
            && RunnerPageFormat.canSignIn(runner, engine: engine) {
            // The row's own sign-in, where the check couldn't answer and the row shows no button: an
            // escape hatch, not the fix. On a signed-in account it is the old Sign In Again. Not where the
            // Mac's Keychain is locked: a new sign-in would go into the same Keychain.
            Button { signingIn = line.id } label: {
                Label(line.auth == "yes" ? l10n.t(OrbitL10n.Settings.accountCopySignInAgain) : l10n.t(OrbitL10n.Settings.runnerSignIn), systemImage: "arrow.clockwise")
            }
            .disabled(offline || !access.signsIn || removal?.pending == true)
        }
        if canPause, access.signsIn {
            if AccountPause.isPaused(line.pausedUntil, now: now) {
                Button { resume(line) } label: { Label(l10n.t(OrbitL10n.Settings.accountCopyResumeNow), systemImage: "play.fill") }
                Button { pausing = line } label: { Label(l10n.t(OrbitL10n.Settings.accountCopyChangeDuration), systemImage: "clock") }
            } else if line.auth == "yes" {
                Button { pausing = line } label: { Label(l10n.t(OrbitL10n.Settings.accountCopyPause), systemImage: "pause.fill") }
            }
        }
        // What it does under its name, or why it can't be chosen now (web / Android Set as default).
        if RunnerPageFormat.offersSetDefault(line, engine: engine, inTeam: access.inTeam) {
            let blocked = RunnerPageFormat.setDefaultBlocked(runner, offline: offline, pressing: swapPressing, l10n: l10n)
            Button { pendingSetDefault = line } label: {
                RunnerEngineSetDefaultViews.MenuItemLabel(blocked: blocked)
            }
            .disabled(blocked != nil)
        }
        if RunnerPageFormat.offersSignOut(line, engine: engine, runner: runner, inTeam: access.inTeam) {
            Divider()
            Button(role: .destructive) { pendingSignOut = line } label: {
                Label(RunnerAccountCopy.defaultSignOut(l10n), systemImage: "rectangle.portrait.and.arrow.right")
            }
            .disabled(!RunnerPageFormat.canSignOut(offline: offline, pending: removal?.pending == true))
        }
        if RunnerPageFormat.offersRemove(line, health: health, runner: runner) {
            Divider()
            Button(role: .destructive) { pendingRemoval = line } label: {
                Label(l10n.t(OrbitL10n.Settings.accountCopyRemove), systemImage: "trash")
            }
            .disabled(!RunnerPageFormat.canRemove(line, offline: offline))
        }
    }

    /// Add Account: the same sign-in as every account here, started by the press itself under a name
    /// the page picks (`RunnerPageFormat.defaultAccountName`). The runner gives the account a directory
    /// of its own, so Default — and the CLI in a terminal — is untouched. The name stays editable, and
    /// Return, leaving the field or the card going away saves it as Rename… does — which names only an
    /// account the runner reports, so a name saved before the new one is reported waits for it. Once
    /// that account is signed in, reported and named, the card folds back into Add Account: its row is
    /// what was added, and Rename… is where its name changes from then on (web AddEngineAccount).
    @ViewBuilder private func addAccountRow(_ health: RunnerEngineHealth, login: LoginEngine,
                                            offline: Bool) -> some View {
        if signingIn == Self.adding {
            VStack(alignment: .leading, spacing: 10) {
                TextField(l10n.t(OrbitL10n.Projects.runnerAccountNameLabel), text: $newAccountName, prompt: Text(l10n.t(OrbitL10n.Projects.runnerAccountNamePlaceholder)))
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled()
                    .focused($newAccountFocused)
                    // Return is done typing: the focus leaving saves the name, as a click elsewhere does.
                    .onSubmit { newAccountFocused = false }
                RunnerSignInView(runnerID: runner.id, engine: login, accountName: newAccountName, autoStart: true,
                                 onClose: { closeSignIn() })
            }
            .padding(.vertical, 4)
            .onChange(of: newAccountFocused) { _, focused in
                if !focused { saveNewAccountName(health) }
            }
            .onChange(of: newAccountDone(health)) { _, done in
                if done { closeSignIn() }
            }
            .onDisappear { saveNewAccountName(health) }
        } else {
            Button(l10n.t(OrbitL10n.Settings.accountCopyAddAccount)) {
                let accounts = health.accounts ?? []
                newAccountPicked = RunnerPageFormat.defaultAccountName(accounts, l10n: l10n)
                newAccountName = newAccountPicked
                accountsBeforeAdd = Set(accounts.map(\.id))
                newAccountWaiting = nil
                signingIn = Self.adding
            }
            .disabled(offline || !access.signsIn)
        }
    }

    /// A member's first sign-in to an engine that keeps accounts: it names none, and the server gives them one of their own,
    /// called after them.
    @ViewBuilder private func firstSignInRow(login: LoginEngine, offline: Bool) -> some View {
        if signingIn == CodexAccounts.defaultID {
            RunnerSignInView(runnerID: runner.id, engine: login, autoStart: true, onClose: { closeSignIn() },
                             onSignedIn: {
                                 Task {
                                     try? await Task.sleep(for: .seconds(1.5))
                                     closeSignIn()
                                 }
                             })
                .padding(.vertical, 4)
        } else {
            Button(RunnerPageCopy.signIn(l10n)) { signingIn = CodexAccounts.defaultID }
                .disabled(offline || !access.signsIn)
        }
    }

    /// Where an engine's accounts end while its Default is removed from Orbit (web `RemovedDefault`):
    /// which one it is and where it lives on the machine, which keeps it and its sign-in, and Use again,
    /// which brings it back — Orbit's own record, as the removal is, so it works with the runner offline.
    private func removedDefaultRow(_ line: String, name: String, login: LoginEngine) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(line)
                .font(.orbitLabel)
                .foregroundStyle(Color.secondary)
            Spacer(minLength: 8)
            Button(RunnerAccountCopy.defaultUseAgain(l10n)) { restoreDefault(login, name: name) }
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
                .controlSize(.small)
                .disabled(restoring)
        }
        .padding(.vertical, 4)
    }

    // MARK: words

    /// `**Free plan** · Usage unavailable — Cursor doesn’t report how many of the Free plan’s requests
    /// are left.` (board iOS 2 ③).
    private func cursorUsageUnavailable(plan: String?) -> some View {
        var line = AttributedString()
        if let plan {
            var name = AttributedString(l10n.t(OrbitL10n.Projects.runnerPlanNamed, ["plan": .text(plan)]))
            name.inlinePresentationIntent = .stronglyEmphasized
            line = name + AttributedString(RunnerPageCopy.lineSeparator(l10n))
        }
        line += AttributedString(CursorRuntime.usageUnavailable(plan: plan, l10n: l10n))
        return Text(line)
            .font(.orbitLabel)
            .foregroundStyle(Color.secondary)
    }

    /// A quota read that ended without an answer (board 08): the amber verdict, agy's own error — two
    /// lines at most, selectable so it can be copied — and what to check with when it was tried.
    private func quotaReadFailure(_ failure: RunnerPageFormat.QuotaReadFailure) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(failure.title, systemImage: "exclamationmark.triangle.fill")
                .font(.orbitListSubtitle.weight(.semibold))
                .foregroundStyle(RunnerInk.amber)
            Text(failure.message)
                .font(.orbitMono)
                .foregroundStyle(Color.secondary)
                .lineLimit(2)
                .truncationMode(.tail)
                .textSelection(.enabled)
                .padding(.horizontal, 9)
                .padding(.vertical, 7)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
            Text(failure.hint)
                .font(.orbitLabel)
                .foregroundStyle(Color.secondary)
        }
    }

    /// `2.1.284 · checked 6m ago` — the updater's own footnote, amber when this machine has drifted.
    private func versionLine(_ health: RunnerEngineHealth?, now: Date) -> AttributedString {
        typealias Colour = AttributeScopes.SwiftUIAttributes.ForegroundColorAttribute
        guard let health, health.installed == true else {
            // A runner too old for Cursor CLI, or on a platform it doesn't run on, has nothing to install.
            if engine == CursorRuntime.engine, let label = CursorRuntime.state(of: runner).blocksLabel {
                return AttributedString(label)
            }
            return AttributedString(RunnerPageCopy.engineNotInstalled(l10n))
        }
        let version = RunnerPageFormat.engineVersion(health.version)
        var line = AttributedString(version ?? "")
        // Cursor CLI's build is the one Orbit pins, which its note says.
        if let note = RunnerAttention.updateNoteOf(health.update, nowMs: RunnerPageFormat.nowMs(now),
                                                   pinned: engine == CursorRuntime.engine,
                                                   dismissed: runner.engineUpdateDismissals?[engine], l10n: l10n) {
            if version != nil { line += AttributedString(RunnerPageCopy.lineSeparator(l10n)) }
            var words = AttributedString(note.text)
            if note.tone == .warn { words[Colour.self] = RunnerInk.amber }
            line += words
        }
        // The machine blocked for the Claude region: the head says so in the row's own words, as the
        // machine page's Claude Code row does.
        if RunnerPageFormat.claudeRegionBlocked(runner, engine: engine) {
            if !line.characters.isEmpty { line += AttributedString(RunnerPageCopy.lineSeparator(l10n)) }
            var words = AttributedString(ClaudeRegionCopy.notSupported(l10n))
            words[Colour.self] = RunnerInk.amber
            line += words
        }
        return line
    }

    private var removalAsked: Binding<Bool> {
        Binding(get: { pendingRemoval != nil }, set: { if !$0 { pendingRemoval = nil } })
    }

    private var signOutAsked: Binding<Bool> {
        Binding(get: { pendingSignOut != nil }, set: { if !$0 { pendingSignOut = nil } })
    }

    private var forceSignOutAsked: Binding<Bool> {
        Binding(get: { forcingSignOut != nil }, set: { if !$0 { forcingSignOut = nil } })
    }

    private func signOutQuestion(_ line: RunnerPageFormat.AccountLine) -> RunnerPageFormat.RemovalQuestion {
        RunnerPageFormat.signOutQuestion(line, engine: engine, runner: runner, l10n: l10n)
    }

    /// The second question names the sessions the runner refused over.
    private func forcingSignOutQuestion(_ line: RunnerPageFormat.AccountLine) -> RunnerPageFormat.RemovalQuestion {
        let count = RunnerPageFormat.removal(runner.accountRemove, engine: engine, account: line.id, l10n: l10n)?.blocking.count ?? 0
        return RunnerPageFormat.signOutAgainQuestion(line, count: count, l10n: l10n)
    }

    private var setDefaultAsked: Binding<Bool> {
        Binding(get: { pendingSetDefault != nil }, set: { if !$0 { pendingSetDefault = nil } })
    }

    private var renameAsked: Binding<Bool> {
        Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })
    }

    private var removalTitle: String {
        guard let line = pendingRemoval else { return l10n.t(OrbitL10n.Settings.poolRemove) }
        return removalQuestion(line).title
    }

    private var setDefaultTitle: String {
        guard let line = pendingSetDefault else { return RunnerAccountCopy.setDefault(l10n) }
        return setDefaultQuestion(line).title
    }

    private func removalNote(_ line: RunnerPageFormat.AccountLine) -> String {
        removalQuestion(line).message
    }

    private func setDefaultNote(_ line: RunnerPageFormat.AccountLine) -> String {
        setDefaultQuestion(line).message
    }

    /// Default's removal in the web's words; an added account's in the page's own, or — while Default is
    /// removed from Orbit — the web's, which never send its workspaces to Default (`removalQuestion`).
    private func removalQuestion(_ line: RunnerPageFormat.AccountLine) -> RunnerPageFormat.RemovalQuestion {
        let health = RunnerPageFormat.engines(runner).first { $0.engine == engine } ?? RunnerEngineHealth(engine: engine)
        return RunnerPageFormat.removalQuestion(line, health: health, runner: runner, inTeam: access.inTeam, l10n: l10n)
    }

    private func setDefaultQuestion(_ line: RunnerPageFormat.AccountLine) -> RunnerPageFormat.RemovalQuestion {
        let health = RunnerPageFormat.engines(runner).first { $0.engine == engine } ?? RunnerEngineHealth(engine: engine)
        return RunnerPageFormat.setDefaultQuestion(line, health: health, runner: runner, l10n: l10n)
    }

    // MARK: presses

    private func closeSignIn() {
        signingIn = nil
        landedHere = nil
        Task { await runners.load() }
    }

    /// The card for account `id` said its sign-in landed. It says so for a moment, and folds back once
    /// the runner reports the account that way too (`foldsBack`) — read again now, not on the next pass.
    private func landed(_ id: String) {
        Task {
            try? await Task.sleep(for: .seconds(1.5))
            landedHere = id
            await runners.load()
        }
    }

    /// Whether an account's open card folds back: its sign-in landed, and the row it folds into says
    /// so — signed in, and no longer a login about to lapse (a renewal moves the lapse a month on).
    private func foldsBack(_ line: RunnerPageFormat.AccountLine, now: Date) -> Bool {
        signingIn == line.id && landedHere == line.id && line.auth == "yes"
            && RunnerPageFormat.loginExpiresLine(line, now: now, l10n: l10n) == nil
    }

    /// Pause an account for `minutes`, or resume it (nil): the Pause Account sheet's press, a swipe's
    /// or a menu's. The model reads the runner again after the write.
    private func pause(_ line: RunnerPageFormat.AccountLine, minutes: Int?) async -> String? {
        guard let login = RunnerPageFormat.loginEngine(engine) else { return nil }
        return await runners.pauseAccount(runner.id, engine: login, account: line.id, durationMinutes: minutes)
    }

    private func resume(_ line: RunnerPageFormat.AccountLine) {
        Task {
            if let failure = await pause(line, minutes: nil) { show(failure) }
        }
    }

    /// The session rename's rules: trimmed, and an empty or unchanged name changes nothing.
    private func rename(_ line: RunnerPageFormat.AccountLine) {
        guard let login = RunnerPageFormat.loginEngine(engine) else { return }
        let name = renameDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name != line.name else { return }
        let id = runner.id
        Task {
            if let failure = await runners.renameAccount(id, engine: login, account: line.id, name: name) { show(failure) }
        }
    }

    /// The account Add Account added: the newest the runner reports that it didn't have when the
    /// button was pressed. Nil until the runner reports it.
    private func newAccount(_ health: RunnerEngineHealth) -> RunnerEngineAccount? {
        guard let had = accountsBeforeAdd else { return nil }
        return (health.accounts ?? []).last { !had.contains($0.id) }
    }

    /// Whether Add Account is done: the account it added is signed in by the runner's own word and
    /// carries the name in the field. Not while that name is still being typed or saved — a rename
    /// that failed leaves it differing, and the card open — and never after a sign-in that failed or
    /// was cancelled, which reports no such account.
    private func newAccountDone(_ health: RunnerEngineHealth) -> Bool {
        guard let added = newAccount(health), added.auth == "yes" else { return false }
        return !newAccountFocused && newAccountWaiting == nil && !newAccountRenaming
            && newAccountName.trimmingCharacters(in: .whitespacesAndNewlines)
                == CodexAccounts.label(added.id, accounts: [added], l10n: l10n)
    }

    /// Save the name typed for the account Add Account is adding. An empty one changes nothing, as in
    /// Rename…: the field goes back to the name the account has.
    private func saveNewAccountName(_ health: RunnerEngineHealth) {
        let name = newAccountName.trimmingCharacters(in: .whitespacesAndNewlines)
        let added = newAccount(health)
        if name.isEmpty {
            newAccountName = added.map { CodexAccounts.label($0.id, accounts: [$0], l10n: l10n) }
                ?? newAccountWaiting ?? newAccountPicked
        } else if let added {
            renameNewAccount(added, to: name)
        } else {
            newAccountWaiting = name
        }
    }

    /// Rename… for the account Add Account added; the name it already has changes nothing.
    private func renameNewAccount(_ account: RunnerEngineAccount, to name: String) {
        guard let login = RunnerPageFormat.loginEngine(engine),
              name != CodexAccounts.label(account.id, accounts: [account], l10n: l10n) else { return }
        let id = runner.id
        newAccountRenaming = true
        Task {
            if let failure = await runners.renameAccount(id, engine: login, account: account.id, name: name) { show(failure) }
            newAccountRenaming = false
        }
    }

    private func remove(_ line: RunnerPageFormat.AccountLine) {
        guard let login = RunnerPageFormat.loginEngine(engine) else { return }
        let id = runner.id
        Task {
            if let failure = await runners.removeAccount(id, engine: login, account: line.id) { show(failure) }
        }
    }

    /// Sign out…: the runner deletes Default's credential. Asked again with `force` once the runner
    /// refuses over running sessions (`signOutRefused`); a control-plane refusal is said at once.
    private func signOut(_ line: RunnerPageFormat.AccountLine, force: Bool) {
        guard let login = RunnerPageFormat.loginEngine(engine) else { return }
        let id = runner.id
        signOutSent = true
        Task {
            if let failure = await runners.signOutDefault(id, engine: login, force: force) {
                signOutSent = false
                show(RunnerAccountCopy.runnerDefaultSignOutFailed(name: line.name, l10n: l10n) + " — " + failure)
            }
        }
    }

    /// The runner's word on this page's own sign-out: sessions running on Default raise the second
    /// question; any other end settles the request.
    private func signOutAnswered(_ state: RunnerAccountRemoveState?, health: RunnerEngineHealth?) {
        guard signOutSent, let state, state.engine == engine, state.account == CodexAccounts.defaultID,
              state.status != "pending" else { return }
        signOutSent = false
        guard state.status == "failed", !state.sessions.isEmpty,
              let line = RunnerPageFormat.accountLines(health ?? RunnerEngineHealth(engine: engine), usage: nil, l10n: l10n)
                  .first(where: { $0.isDefault }) else { return }
        forcingSignOut = line
    }

    /// Make default: the runner swaps this login with ~/.claude. A control-plane refusal is said over
    /// the web's failed title; a machine failure rides in `claudeAccountSwap` after the list is read.
    private func setDefault(_ line: RunnerPageFormat.AccountLine) {
        guard let login = RunnerPageFormat.loginEngine(engine) else { return }
        let id = runner.id
        swapPressing = true
        Task {
            if let failure = await runners.setDefaultAccount(id, engine: login, account: line.id) {
                show(RunnerAccountCopy.runnerAccountSetDefaultFailed(name: line.name, l10n: l10n) + " — " + failure)
            }
            swapPressing = false
        }
    }

    /// Use again: Default back in Orbit's use. The model reads the runner again after the write, so the
    /// line goes once the list carries Default back; one that fails says so above the server's reason.
    private func restoreDefault(_ login: LoginEngine, name: String) {
        let id = runner.id
        restoring = true
        Task {
            if let failure = await runners.restoreDefault(id, engine: login) {
                show(RunnerAccountCopy.runnerDefaultUseAgainFailed(name: name, l10n: l10n) + "\n" + failure)
            }
            restoring = false
        }
    }

    private func updateEngines() {
        let id = runner.id
        Task {
            if let failure = await runners.updateEngines(id) { show(failure) }
        }
    }

    private func dismissUpdateWarning() {
        let id = runner.id
        let slug = engine
        Task {
            if let failure = await runners.dismissEngineUpdateWarning(id, engine: slug) { show(failure) }
        }
    }

    /// Fix with an agent on a failed install or engine update: one press, no sheet; the list read after it
    /// turns the button into the fixing line, and the page stays. A refusal is the server's own sentence.
    private func fixWithAnAgent(_ target: RunnerAgentFixTarget) {
        let id = runner.id
        fixPressing = true
        Task {
            if let failure = await runners.fixAttention(id, target: target) {
                show("\(RunnerPageCopy.agentFixFailed(l10n)) — \(failure)")
            }
            fixPressing = false
        }
    }

    /// The session fixing it: its conversation, after the Settings sheet comes down.
    private func openSession(_ id: String) {
        model.settingsPresented = false
        model.route(to: .session(id))
    }

    private func install() {
        let id = runner.id
        let slug = engine
        Task {
            if let failure = await runners.installEngine(id, engine: slug) { show(failure) }
        }
    }

    /// Check again (docs/claude-region-check-contract.md §7), held until the check it asked for is back.
    private func checkRegion() {
        let id = runner.id
        Task {
            if let failure = await runners.checkRegion(id) {
                show("\(ClaudeRegionCopy.checkFailed(l10n)) — \(failure)")
            }
        }
    }

    private func show(_ text: String) {
        notice = text
        Task {
            try? await Task.sleep(for: .seconds(3))
            if notice == text { notice = nil }
        }
    }
}
