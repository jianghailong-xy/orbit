#if os(macOS)
import SwiftUI
import OrbitKit

/// One engine as a row of the web's Engines table (board docs/mocks/macos-web-alignment, Machines): the mark with
/// its name and version, where its sign-in stands as a pill, its quota, Add account, and the ⋯ menu. The failure,
/// hint and Sign In lines the list row carries stay under it. An engine with several accounts heads their
/// group and folds it, as web's `EngineRow` does: the chevron opens a row per account under it. The iPhone
/// keeps `RunnerEngineRow`.
struct RunnerEngineTableRow: View {
    let runners: RunnersModel
    let health: RunnerEngineHealth
    let runner: Runner
    let offline: Bool
    let now: Date
    /// Opens the engine's page (its accounts, its install); nil for an engine with no page.
    let open: (() -> Void)?
    /// Says a refused press over the page (its `runnerNotice`).
    let show: (String) -> Void
    /// The groups open under their heads, `runner/engine` a line each — web's `orbit:providers-open-accounts`,
    /// kept across launches the same way.
    @AppStorage("orbit.providers-open-accounts") private var openGroups = ""
    @Environment(\.openURL) private var openURL

    // An account's ⋯ menu (web `RunnerAccountMenu`), the engine page's presses and questions in the table:
    /// Whose sign-in card is open under its row: an account's id. One at a time, as on the engine page.
    @State private var signingIn: String?
    @State private var renaming: RunnerPageFormat.AccountLine?
    @State private var renameDraft = ""
    @State private var pausing: RunnerPageFormat.AccountLine?
    @State private var pendingRemoval: RunnerPageFormat.AccountLine?
    @State private var pendingSetDefault: RunnerPageFormat.AccountLine?
    @State private var pendingSignOut: RunnerPageFormat.AccountLine?
    @State private var forcingSignOut: RunnerPageFormat.AccountLine?
    @State private var signOutSent = false
    @State private var swapPressing = false

    private static let pauseScope = "Personal account · This runner. Paused sessions wait until it resumes or you switch accounts."

    var body: some View {
        let windows = RunnerPageFormat.engineWindows(runner, engine: health.engine)
        let accounts = groupLines
        let status = dshInstalling ? RunnerPageFormat.Status(text: "Installing…", tone: .muted)
            : foldedStatus(accounts) ?? RunnerPageFormat.engineStatus(health, runner: runner)
        let expanded = !accounts.isEmpty && isOpen
        let single = accounts.isEmpty ? singleLine : nil
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 12) {
                identity(grouped: !accounts.isEmpty, expanded: expanded)
                    .frame(width: 190, alignment: .leading)
                // Open, the status and quota are each account's, on its own row (web: an open head has
                // no columns for them).
                pill(expanded ? nil : status)
                    .frame(width: 120, alignment: .leading)
                Text(expanded ? "" : isDsh ? "—" : quota(windows))
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if isDsh {
                    dshAction
                } else if let open, health.installed == true {
                    Button { open() } label: { Label("Add account", systemImage: "plus") }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .tint(OrbitTokens.Palette.brand)
                        .fixedSize()
                        .disabled(offline)
                }
                // Standing alone, the engine is its one account, and its ⋯ is that account's (web: a row
                // that heads no group carries `RunnerAccountMenu`); a group's head keeps only the page.
                OrbitMenu(align: .trailing, minWidth: 200) {
                    if let single {
                        accountItems(single)
                    }
                    if let open {
                        if single != nil { OrbitMenuDivider() }
                        OrbitMenuAction("Open engine page", systemImage: "arrow.up.right", action: open)
                    }
                } label: { isOpen in
                    moreTrigger(isOpen)
                }
                .fixedSize()
                .disabled(open == nil && single == nil)
            }
            notes(grouped: !accounts.isEmpty).padding(.leading, 40)
            if let single, signingIn == single.id {
                signInCard(single).padding(.leading, 40)
            }
            if expanded {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(accounts) { accountRow($0) }
                }
                .padding(.top, 2)
            }
        }
        .padding(.vertical, 6)
        .alert("Rename Account", isPresented: asked($renaming), presenting: renaming) { line in
            TextField(line.isDefault ? "Default" : "Name", text: $renameDraft)
            Button("Save") { rename(line) }
                .keyboardShortcut(.defaultAction)
            Button("Cancel", role: .cancel) {}
        }
        .sheet(item: $pausing) { line in
            AccountPauseSheet(name: line.name, scope: Self.pauseScope) { minutes in
                await pause(line, minutes: minutes)
            }
        }
        .orbitConfirmation({ line in RunnerPageFormat.removalQuestion(line, health: health, runner: runner).title },
                           isPresented: asked($pendingRemoval), presenting: pendingRemoval) { line in
            Button("Remove", role: .destructive) { remove(line) }
            Button("Cancel", role: .cancel) {}
        } message: { line in
            Text(RunnerPageFormat.removalQuestion(line, health: health, runner: runner).message)
        }
        .orbitConfirmation({ line in RunnerPageFormat.signOutQuestion(line, engine: health.engine, runner: runner).title },
                           isPresented: asked($pendingSignOut), presenting: pendingSignOut) { line in
            Button(RunnerAccountCopy.RUNNER_DEFAULT_SIGN_OUT_CONFIRM, role: .destructive) { signOut(line, force: false) }
            Button("Cancel", role: .cancel) {}
        } message: { line in
            Text(RunnerPageFormat.signOutQuestion(line, engine: health.engine, runner: runner).message)
        }
        .orbitConfirmation({ line in forcingSignOutQuestion(line).title },
                           isPresented: asked($forcingSignOut), presenting: forcingSignOut) { line in
            Button(RunnerAccountCopy.RUNNER_DEFAULT_SIGN_OUT_CONFIRM, role: .destructive) { signOut(line, force: true) }
            Button("Cancel", role: .cancel) {}
        } message: { line in
            Text(forcingSignOutQuestion(line).message)
        }
        .orbitConfirmation({ line in RunnerPageFormat.setDefaultQuestion(line, health: health, runner: runner).title },
                           isPresented: asked($pendingSetDefault), presenting: pendingSetDefault) { line in
            Button(RunnerAccountCopy.RUNNER_ACCOUNT_SET_DEFAULT_CONFIRM) { setDefault(line) }
            Button("Cancel", role: .cancel) {}
        } message: { line in
            Text(RunnerPageFormat.setDefaultQuestion(line, health: health, runner: runner).message)
        }
        .onChange(of: runner.accountRemove) { _, state in signOutAnswered(state) }
    }

    /// The engine's one account, which a row heading no group is (web `EngineRow`'s `single`): only for an
    /// installed engine with a sign-in that Orbit can act on here.
    private var singleLine: RunnerPageFormat.AccountLine? {
        guard health.installed == true, RunnerPageFormat.loginEngine(health.engine) != nil,
              !(health.engine == CursorRuntime.engine && CursorRuntime.state(of: runner).blocks) else { return nil }
        return RunnerPageFormat.accountLines(health).first
    }

    private func moreTrigger(_ isOpen: Bool) -> some View {
        MacMenuIconTrigger(systemImage: "ellipsis", isOpen: isOpen, size: 26, cornerRadius: 8,
                           foreground: isOpen ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
    }

    /// The accounts this row heads, as the engine page lists them; none for an engine with one.
    private var groupLines: [RunnerPageFormat.AccountLine] {
        guard health.installed == true, RunnerPageFormat.loginEngine(health.engine) != nil else { return [] }
        let lines = RunnerPageFormat.accountLines(health)
        return lines.first?.signInAccount == nil ? [] : lines
    }

    private var groupKey: String { "\(runner.id)/\(health.engine)" }

    private var isOpen: Bool { openGroups.split(separator: "\n").contains { $0 == groupKey } }

    private func setOpen(_ open: Bool) {
        var keys = openGroups.split(separator: "\n").map(String.init).filter { $0 != groupKey }
        if open { keys.append(groupKey) }
        openGroups = keys.joined(separator: "\n")
    }

    /// The mark, name and version; heading a group, a toggle with a chevron after the name, as web's
    /// `re-grp-toggle` is — Add account beside it stays a button of its own.
    @ViewBuilder private func identity(grouped: Bool, expanded: Bool) -> some View {
        let content = HStack(spacing: 12) {
            ProviderMark(provider: health.engine, size: 28, label: RunnerPageFormat.engineName(health.engine))
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Text(RunnerPageFormat.engineName(health.engine))
                        .font(.orbitListTitle.weight(.semibold))
                        .lineLimit(1)
                    if grouped {
                        Image(systemName: "chevron.right")
                            .font(.orbitMeta.weight(.bold))
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .rotationEffect(.degrees(expanded ? 90 : 0))
                    }
                }
                if health.installed == true, let version = RunnerPageFormat.engineVersion(health.version) {
                    Text(version).font(.orbitMeta).foregroundStyle(OrbitTokens.Palette.text2)
                }
            }
        }
        if grouped {
            Button {
                withAnimation(.easeOut(duration: 0.15)) { setOpen(!expanded) }
            } label: {
                content.contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(RunnerPageFormat.engineName(health.engine))
            .accessibilityValue(expanded ? "Expanded" : "Collapsed")
        } else {
            content
        }
    }

    @ViewBuilder private func pill(_ status: RunnerPageFormat.Status?) -> some View {
        if let status {
            Text(status.text)
                .font(.orbitMeta)
                .foregroundStyle(status.tone == .muted ? OrbitTokens.Palette.text2 : RunnerInk.status(status.tone))
                .lineLimit(1)
                .fixedSize()   // one line, as web's Badge: a long state ("Unsupported version") runs past the column
                .padding(.horizontal, 8).padding(.vertical, 2)
                .background(status.tone == .muted ? OrbitTokens.Palette.fillMuted : RunnerInk.status(status.tone).opacity(0.12),
                            in: RoundedRectangle(cornerRadius: 4))
        } else {
            Color.clear.frame(height: 1)
        }
    }

    /// One account of an open group, in its head's columns (web `AccountRow`): its name with the DEFAULT
    /// and NEXT chips and where its login lives, its sign-in, and the window that stops it first. Renaming,
    /// pausing and removing it are the engine page's, which the head's ⋯ opens.
    private func accountRow(_ line: RunnerPageFormat.AccountLine) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            accountLine(line)
            if signingIn == line.id {
                signInCard(line).padding(.leading, 40).padding(.bottom, 6)
            }
        }
        .overlay(alignment: .top) {
            Rectangle().fill(OrbitTokens.Palette.text3.opacity(0.15)).frame(height: 0.5).padding(.leading, 40)
        }
    }

    private func accountLine(_ line: RunnerPageFormat.AccountLine) -> some View {
        let paused = AccountPause.isPaused(line.pausedUntil, now: now)
        let status = paused ? RunnerPageFormat.Status(text: "Paused", tone: .muted) : RunnerPageFormat.authStatus(line.auth)
        let window = line.auth == "yes"
            ? RunnerPageFormat.accountWindow(runner, engine: health.engine, account: line.id, now: now) : nil
        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Text(line.name)
                        .font(.orbitListSubtitle.weight(.medium))
                        .lineLimit(1)
                    if line.isDefault && line.name != "Default" {
                        PoolChip(text: RunnerEngineSetDefaultViews.defaultChip)
                    }
                    if RunnerPageFormat.marksNext(runner, engine: health.engine, account: line.id, now: now) {
                        PoolChip(text: SharedPoolPage.nextChip)
                    }
                }
                if let subtitle = line.subtitle {
                    Text(subtitle)
                        .font(.orbitMeta)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
            .padding(.leading, 40)
            .frame(width: 190, alignment: .leading)
            .opacity(paused ? 0.6 : 1)
            pill(line.envKey ? RunnerPageFormat.Status(text: "env key", tone: .muted) : status)
                .frame(width: 120, alignment: .leading)
                .opacity(paused ? 0.6 : 1)
            Text(line.auth == "yes" ? quota(window.map { [$0] } ?? []) : "")
                .font(.orbitMeta)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
                .frame(maxWidth: .infinity, alignment: .leading)
                .opacity(paused ? 0.6 : 1)
            // Signed out, the row's way back in stands where Add account does on the head (web `action()`).
            if line.auth == "no", !line.envKey, signingIn != line.id,
               RunnerPageFormat.canSignIn(runner, engine: health.engine) {
                Button(RunnerPageCopy.RUNNER_SIGN_IN) { signingIn = line.id }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .tint(OrbitTokens.Palette.brand)
                    .fixedSize()
                    .disabled(offline || removal(line)?.pending == true)
            }
            OrbitMenu(align: .trailing, minWidth: 200) {
                accountItems(line)
            } label: { isOpen in
                moreTrigger(isOpen)
            }
            .fixedSize()
        }
        .padding(.vertical, 6)
    }

    /// The first quota window, in the web's short form, or its words for none.
    private func quota(_ windows: [PlanUsageRow]) -> String {
        guard let first = windows.first else { return "No quota reported" }
        return "\(first.label) \(first.percent)%\(first.remaining ? " remaining" : "")"
    }

    // MARK: account menu

    /// An account's ⋯ (web `RunnerAccountMenu`, the engine page's `accountMenu`): Rename…, its sign-in,
    /// Pause… or Resume, Set as default, Default's Sign out…, and Remove….
    @OrbitMenuBuilder func accountItems(_ line: RunnerPageFormat.AccountLine) -> [OrbitMenuNode] {
        let pending = removal(line)?.pending == true
        let paused = AccountPause.isPaused(line.pausedUntil, now: now)
        OrbitMenuAction("Rename…", systemImage: "pencil") {
            renameDraft = line.name
            renaming = line
        }
        if (line.auth == "yes" || line.auth == "unknown") && !line.envKey
            && RunnerPageFormat.canSignIn(runner, engine: health.engine) {
            OrbitMenuAction(line.auth == "yes" ? "Sign In Again" : "Sign In", systemImage: "arrow.clockwise",
                            disabled: offline || pending) { signingIn = line.id }
        }
        if canPause(line) {
            if paused {
                OrbitMenuAction("Resume Now", systemImage: "play.fill") { resume(line) }
                OrbitMenuAction("Change Duration…", systemImage: "clock") { pausing = line }
            } else if line.auth == "yes" {
                OrbitMenuAction("Pause…", systemImage: "pause.fill") { pausing = line }
            }
        }
        if RunnerPageFormat.offersSetDefault(line, engine: health.engine) {
            let blocked = RunnerPageFormat.setDefaultBlocked(runner, offline: offline, pressing: swapPressing)
            OrbitMenuAction(RunnerAccountCopy.RUNNER_ACCOUNT_SET_DEFAULT,
                            subtitle: blocked ?? RunnerAccountCopy.RUNNER_ACCOUNT_SET_DEFAULT_HINT,
                            systemImage: "star", disabled: blocked != nil) { pendingSetDefault = line }
        }
        if RunnerPageFormat.offersSignOut(line, engine: health.engine, runner: runner) {
            OrbitMenuDivider()
            OrbitMenuAction(RunnerAccountCopy.RUNNER_DEFAULT_SIGN_OUT, systemImage: "rectangle.portrait.and.arrow.right",
                            role: .destructive,
                            disabled: !RunnerPageFormat.canSignOut(offline: offline, pending: pending)) {
                pendingSignOut = line
            }
        }
        if RunnerPageFormat.offersRemove(line, health: health, runner: runner) {
            OrbitMenuDivider()
            OrbitMenuAction("Remove…", systemImage: "trash", role: .destructive,
                            disabled: !RunnerPageFormat.canRemove(line, offline: offline)) { pendingRemoval = line }
        }
    }

    /// The account's sign-in, started at once under its row; it folds back a moment after it lands.
    @ViewBuilder private func signInCard(_ line: RunnerPageFormat.AccountLine) -> some View {
        if let login = RunnerPageFormat.loginEngine(health.engine) {
            RunnerSignInView(runnerID: runner.id, engine: login, account: line.signInAccount, autoStart: true,
                             onClose: { closeSignIn() },
                             onSignedIn: {
                                 Task {
                                     try? await Task.sleep(for: .seconds(1.5))
                                     closeSignIn()
                                 }
                             })
        }
    }

    private func canPause(_ line: RunnerPageFormat.AccountLine) -> Bool {
        RunnerPageFormat.keepsAccounts(health.engine) && (health.accounts ?? []).contains { $0.id == line.id }
    }

    private func removal(_ line: RunnerPageFormat.AccountLine) -> RunnerPageFormat.AccountRemoval? {
        RunnerPageFormat.removal(runner.accountRemove, engine: health.engine, account: line.id)
    }

    private func asked(_ line: Binding<RunnerPageFormat.AccountLine?>) -> Binding<Bool> {
        Binding(get: { line.wrappedValue != nil }, set: { if !$0 { line.wrappedValue = nil } })
    }

    private func forcingSignOutQuestion(_ line: RunnerPageFormat.AccountLine) -> RunnerPageFormat.RemovalQuestion {
        RunnerPageFormat.signOutAgainQuestion(line, count: removal(line)?.blocking.count ?? 0)
    }

    private func closeSignIn() {
        signingIn = nil
        Task { await runners.load() }
    }

    private func pause(_ line: RunnerPageFormat.AccountLine, minutes: Int?) async -> String? {
        guard let login = RunnerPageFormat.loginEngine(health.engine) else { return nil }
        return await runners.pauseAccount(runner.id, engine: login, account: line.id, durationMinutes: minutes)
    }

    private func resume(_ line: RunnerPageFormat.AccountLine) {
        Task {
            if let failure = await pause(line, minutes: nil) { show(failure) }
        }
    }

    /// The session rename's rules: trimmed, and an empty or unchanged name changes nothing.
    private func rename(_ line: RunnerPageFormat.AccountLine) {
        guard let login = RunnerPageFormat.loginEngine(health.engine) else { return }
        let name = renameDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name != line.name else { return }
        let id = runner.id
        Task {
            if let failure = await runners.renameAccount(id, engine: login, account: line.id, name: name) { show(failure) }
        }
    }

    private func remove(_ line: RunnerPageFormat.AccountLine) {
        guard let login = RunnerPageFormat.loginEngine(health.engine) else { return }
        let id = runner.id
        Task {
            if let failure = await runners.removeAccount(id, engine: login, account: line.id) { show(failure) }
        }
    }

    /// Default's Sign out…, asked again with `force` once the runner refuses over running sessions.
    private func signOut(_ line: RunnerPageFormat.AccountLine, force: Bool) {
        guard let login = RunnerPageFormat.loginEngine(health.engine) else { return }
        let id = runner.id
        signOutSent = true
        Task {
            if let failure = await runners.signOutDefault(id, engine: login, force: force) {
                signOutSent = false
                show(RunnerAccountCopy.runnerDefaultSignOutFailed(name: line.name) + " — " + failure)
            }
        }
    }

    /// The runner's word on this row's own sign-out: sessions running on Default raise the second question.
    private func signOutAnswered(_ state: RunnerAccountRemoveState?) {
        guard signOutSent, let state, state.engine == health.engine, state.account == CodexAccounts.defaultID,
              state.status != "pending" else { return }
        signOutSent = false
        guard state.status == "failed", !state.sessions.isEmpty,
              let line = RunnerPageFormat.accountLines(health).first(where: { $0.isDefault }) else { return }
        forcingSignOut = line
    }

    private func setDefault(_ line: RunnerPageFormat.AccountLine) {
        guard let login = RunnerPageFormat.loginEngine(health.engine) else { return }
        let id = runner.id
        swapPressing = true
        Task {
            if let failure = await runners.setDefaultAccount(id, engine: login, account: line.id) {
                show(RunnerAccountCopy.runnerAccountSetDefaultFailed(name: line.name) + " — " + failure)
            }
            swapPressing = false
        }
    }

    /// A folded group's status when some of its accounts are signed out (web `FoldedAccounts`): how many,
    /// so one signed-out account never reads as the whole engine signed out. Nil otherwise.
    private func foldedStatus(_ accounts: [RunnerPageFormat.AccountLine]) -> RunnerPageFormat.Status? {
        guard !RunnerPageFormat.claudeRegionBlocked(runner, engine: health.engine) else { return nil }
        let out = accounts.filter { $0.auth == "no" && !$0.envKey }.count
        return out > 0 ? RunnerPageFormat.Status(text: "\(out) signed out", tone: .warn) : nil
    }

    /// What the list row says under its status: a failed update, why Google sign-in is out, Sign In, a check with no
    /// answer. A group's head offers no Sign In: its sign-ins are its accounts', each on its own row.
    @ViewBuilder private func notes(grouped: Bool) -> some View {
        if isDsh {
            dshNotes
        } else {
            otherNotes(grouped: grouped)
        }
    }

    // MARK: DeepSeek Harness

    /// DeepSeek Harness has no sign-in and no page of its own on a Mac, as on the web (`DshRunnerStatus`):
    /// its row says whether this machine can start it, and makes the one fix there is — installing the
    /// pinned CLI, or reinstalling a version Orbit doesn't support. Ready, it offers + Add key instead.
    private var isDsh: Bool { health.engine == "dsh" }

    private var dshInstalling: Bool {
        isDsh && runner.install?.engine == "dsh" && runner.install?.inFlight == true
    }

    @ViewBuilder private var dshAction: some View {
        let state = DshRuntime.state(of: runner)
        if dshInstalling {
            EmptyView()
        } else if state.installable {
            Button { installDsh() } label: { Label("Install", systemImage: "arrow.down.circle") }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .tint(OrbitTokens.Palette.brand)
                .fixedSize()
                .disabled(offline || runner.install?.inFlight == true)
        } else if state == .ready {
            // The API keys list's "+ Add key": a blue text link. The keys are the account's, so offline doesn't hold it.
            Button { openURL(runners.baseURL.appendingPathComponent("providers/new/\(DshRuntime.keyPreset)")) } label: {
                Label(DshRuntime.addKey, systemImage: "plus")
            }
            .buttonStyle(.borderless)
            .font(.orbitListSubtitle)
            .foregroundStyle(Color.accentColor)
            .fixedSize()
        }
    }

    @ViewBuilder private var dshNotes: some View {
        let state = DshRuntime.state(of: runner)
        if dshInstalling {
            Text(health.installed == true ? "Reinstalling" : "Not installed yet")
                .font(.orbitMeta).foregroundStyle(OrbitTokens.Palette.text2)
        } else {
            if state == .notInstalled {
                Text(DshRuntime.notInstalledMeta).font(.orbitMeta).foregroundStyle(OrbitTokens.Palette.text2)
            } else if let hint = state == .ready ? DshRuntime.keyOnlyHint : state.hint {
                Text(hint).font(.orbitMeta).foregroundStyle(OrbitTokens.Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // The machine's own words for an install that failed, which nothing here can guess.
            if runner.install?.engine == "dsh", runner.install?.status == "failed", health.installed != true {
                Text(runner.install?.message.flatMap { $0.isEmpty ? nil : $0 } ?? "The installer failed.")
                    .font(.orbitMeta).foregroundStyle(RunnerInk.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func installDsh() {
        let id = runner.id
        Task {
            if let failure = await runners.installDsh(id) { show("Couldn't install DeepSeek Harness — " + failure) }
            await runners.load()
        }
    }

    @ViewBuilder private func otherNotes(grouped: Bool) -> some View {
        let dismissed = runner.engineUpdateDismissals?[health.engine]
        if let failed = RunnerPageFormat.updateFailedLine(health, now: now, dismissed: dismissed) {
            Text(failed).font(.orbitMeta).foregroundStyle(RunnerInk.amber)
        }
        if let hint = RunnerPageFormat.signInHint(runner, engine: health.engine) {
            Text(hint).font(.orbitMeta).foregroundStyle(OrbitTokens.Palette.text2)
        } else if RunnerPageFormat.needsSignIn(health) {
            if !grouped && !RunnerPageFormat.claudeRegionBlocked(runner, engine: health.engine) {
                RunnerCapsule(enabled: !offline) { Text(RunnerPageCopy.RUNNER_SIGN_IN) }
            }
        } else if !RunnerPageFormat.claudeRegionBlocked(runner, engine: health.engine),
                  !(health.engine == CursorRuntime.engine && CursorRuntime.state(of: runner).blocks),
                  let note = RunnerPageFormat.couldntCheckNote(health, engine: health.engine) {
            Text(note).font(.orbitMeta).foregroundStyle(OrbitTokens.Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
#endif
