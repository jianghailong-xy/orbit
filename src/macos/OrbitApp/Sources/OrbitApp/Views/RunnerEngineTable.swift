#if os(macOS)
import SwiftUI
import OrbitKit

/// One engine as a row of the web's Engines table (`RunnerEngines.tsx` + `DshRunnerStatus.tsx`), aligned 1:1
/// with the web's logic: install/reinstall/cancel/retry in place, inline Sign in and + Add account, full-row
/// click-to-expand for multi-account groups (`foldFromAnywhere`), availability summary, folded Next/status/quota,
/// quota window bars with reset times, duplicate/expiry/swap/removal notes, RemovedDefault + Use again, and
/// account ⋯ menus. The iPhone keeps `RunnerEngineRow`.
struct RunnerEngineTableRow: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.machineFormMinWidth) private var machineFormMinWidth
    /// In a team the accounts here are each member's own, and only the engine itself an owner's or admin's.
    @Environment(\.machineAccess) private var access
    let runners: RunnersModel
    let health: RunnerEngineHealth
    let runner: Runner
    let offline: Bool
    let now: Date
    /// Opens the engine's page when callers want a fallback; unused by the inline web-parity controls.
    let open: (() -> Void)?
    /// Says a refused press over the page (its `runnerNotice`).
    let show: (String) -> Void
    /// Shared open sign-in panel across all engine rows on this machine (nil when hosted standalone in tests).
    var sharedSignIn: Binding<String?>? = nil
    /// Opens a session (blocking removal session or Fix with an agent).
    var openSession: ((String) -> Void)? = nil

    /// The groups open under their heads, `runner/engine` a line each — web's `orbit:providers-open-accounts`,
    /// kept across launches the same way.
    @AppStorage("orbit.providers-open-accounts") private var openGroups = ""
    @Environment(\.openURL) private var openURL

    /// Fallback local sign-in panel state when hosted without `sharedSignIn`.
    @State private var localSignIn: String?
    /// Accounts that just finished signing in from this card, before the runner's next heartbeat reports them.
    @State private var signedInHere: Set<String> = []
    @State private var renaming: RunnerPageFormat.AccountLine?
    @State private var renameDraft = ""
    @State private var pausing: RunnerPageFormat.AccountLine?
    @State private var pendingRemoval: RunnerPageFormat.AccountLine?
    @State private var pendingSetDefault: RunnerPageFormat.AccountLine?
    @State private var pendingSignOut: RunnerPageFormat.AccountLine?
    @State private var forcingSignOut: RunnerPageFormat.AccountLine?
    @State private var signOutSent = false
    @State private var swapPressing = false
    @State private var installPressing = false
    @State private var fixPressing = false
    @State private var restoringDefault = false

    private var activeSignIn: String? {
        sharedSignIn?.wrappedValue ?? localSignIn
    }

    private func setActiveSignIn(_ value: String?) {
        if let sharedSignIn {
            sharedSignIn.wrappedValue = value
        } else {
            localSignIn = value
        }
    }

    private var effectiveHealth: RunnerEngineHealth {
        RunnerEngineTableLogic.effectiveHealth(health, runner: runner)
    }

    private var groupKey: String {
        RunnerEngineTableLogic.groupKey(runnerID: runner.id, engine: health.engine)
    }

    private var isOpen: Bool {
        RunnerEngineTableLogic.isGroupOpen(groupKey, in: openGroups)
    }

    private func setOpen(_ open: Bool) {
        openGroups = RunnerEngineTableLogic.settingGroup(groupKey, open: open, in: openGroups)
    }

    var body: some View {
        let eff = effectiveHealth
        if eff.engine == "dsh" {
            dshBody(eff)
        } else {
            engineBody(eff)
        }
    }

    // MARK: - Standard engine row (web EngineRow + AccountRow + RemovedDefault)

    private func engineBody(_ eff: RunnerEngineHealth) -> some View {
        let engine = eff.engine
        let loginEngine = RunnerPageFormat.loginEngine(engine)
        let kind = RunnerEngineTableLogic.rowKind(eff, runner: runner)
        let rawAccounts = RunnerEngineTableLogic.groupAccounts(eff, runner: runner)
        let accounts = TeamMachines.lines(RunnerEngineTableLogic.groupLines(eff, runner: runner, l10n: l10n),
                                          engine: engine, inTeam: access.inTeam)
        let grouped = !accounts.isEmpty
        let expanded = grouped && isOpen
        let regionBlocked = RunnerPageFormat.claudeRegionBlocked(runner, engine: engine)
        let cursorBlocked = engine == CursorRuntime.engine && CursorRuntime.state(of: runner).blocks
        let summary = grouped ? RunnerEngineTableLogic.groupSummary(eff, runner: runner, now: now, l10n: l10n) : nil
        let single = RunnerEngineTableLogic.singleAccountLine(eff, runner: runner, l10n: l10n)
        let standalone = grouped ? nil : RunnerEngineTableLogic.standaloneStatusAndQuota(eff, runner: runner, single: single, now: now, l10n: l10n)
        let singlePaused = !grouped && AccountPause.isPaused(single?.pausedUntil, now: now)
        let updateNote = RunnerEngineTableLogic.updateNote(eff, runner: runner, now: now, l10n: l10n)
        let updateWarn = updateNote?.tone == .warn && !offline
        let repeats = grouped ? RunnerEngineTableLogic.duplicateAccountNames(rawAccounts, l10n: l10n) : [:]
        let rawByID = Dictionary(uniqueKeysWithValues: rawAccounts.map { ($0.id, $0) })

        let headStatus: RunnerEngineTableLogic.StatusBadge? = grouped
            ? (expanded && !regionBlocked ? nil : summary?.foldedStatus)
            : standalone?.status
        let headQuota: RunnerEngineTableLogic.QuotaPresentation? = grouped
            ? (expanded && !regionBlocked ? nil : summary?.foldedQuota)
            : standalone?.quota

        let offersAdd = RunnerEngineTableLogic.offersAddAccount(eff, runner: runner)
        let primaryAction = grouped ? nil : RunnerEngineTableLogic.primaryAction(eff, runner: runner, offline: offline, l10n: l10n)
        let singleMenuNodes = grouped ? [] : standaloneMenuItems(eff, single: single)

        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center, spacing: 12) {
                if grouped {
                    // Web foldFromAnywhere: clicking anywhere on the head outside the action buttons toggles the group.
                    Button {
                        withAnimation(.easeOut(duration: 0.15)) { setOpen(!expanded) }
                    } label: {
                        headColumns(eff: eff, grouped: true, expanded: expanded, summary: summary,
                                    updateNote: updateNote, updateWarn: updateWarn,
                                    status: headStatus, quota: headQuota, dimmed: false)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(RunnerPageFormat.engineName(engine))
                    .accessibilityValue(expanded ? l10n.t(OrbitL10n.Sessions.trayExpanded) : l10n.t(OrbitL10n.Sessions.trayCollapsed))
                } else {
                    headColumns(eff: eff, grouped: false, expanded: false, summary: nil,
                                updateNote: updateNote, updateWarn: updateWarn,
                                status: headStatus, quota: headQuota, dimmed: singlePaused)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }

                // Right action column (kept outside the fold button so presses never toggle the group).
                HStack(spacing: 6) {
                    if regionBlocked {
                        Button(ClaudeRegionCopy.checkAgainTitle(l10n)) { checkRegion() }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .fixedSize()
                            .disabled(offline || !access.manages || runners.regionChecking.contains(runner.id))
                    }
                    if offersAdd, let loginEngine {
                        let addPanel = RunnerEngineTableLogic.addAccountPanel(loginEngine.rawValue)
                        Button {
                            if activeSignIn == addPanel {
                                setActiveSignIn(nil)
                            } else {
                                setActiveSignIn(addPanel)
                                withAnimation(.easeOut(duration: 0.15)) { setOpen(true) }
                            }
                        } label: {
                            Label(l10n.t(OrbitL10n.Settings.poolAddAccount), systemImage: "plus")
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .tint(OrbitTokens.Palette.brand)
                        .fixedSize()
                        .disabled(offline || !access.signsIn)
                    }
                    if let primaryAction {
                        primaryActionButton(primaryAction, eff: eff, loginEngine: loginEngine)
                            .disabled(!mayPress(primaryAction))
                    }
                    if !singleMenuNodes.isEmpty {
                        OrbitMenu(align: .trailing, minWidth: 210) {
                            singleMenuNodes
                        } label: { isOpen in
                            moreTrigger(isOpen)
                        }
                        .fixedSize()
                    }
                }
            }

            // Under-row notes, warnings, install/update panels, and inline sign-in / add-account cards.
            engineFootnotes(eff: eff, kind: kind, grouped: grouped, expanded: expanded,
                            regionBlocked: regionBlocked, cursorBlocked: cursorBlocked,
                            summary: summary, single: single, updateWarn: updateWarn,
                            loginEngine: loginEngine, offersAdd: offersAdd)

            // Expanded multi-account rows + optional RemovedDefault row.
            if expanded {
                let removedLine = access.inTeam ? nil : RunnerPageFormat.removedDefaultLine(eff, l10n: l10n)
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(accounts) { line in
                        accountRow(line, eff: eff, rawAccount: rawByID[line.id],
                                   next: summary?.nextAccountID == line.id,
                                   duplicateOf: repeats[line.id],
                                   regionBlocked: regionBlocked)
                    }
                    if let removedLine, let removedName = RunnerPageFormat.removedDefaultName(eff, l10n: l10n),
                       let loginEngine {
                        removedDefaultRow(removedLine, name: removedName, home: eff.removedDefault?.home,
                                          login: loginEngine)
                    }
                }
                .padding(.top, 2)
            }
        }
        .padding(.vertical, 6)
        .alert(l10n.t(OrbitL10n.Projects.runnerAccountRenameTitle), isPresented: asked($renaming), presenting: renaming) { line in
            TextField(line.isDefault ? l10n.t(OrbitL10n.Projects.runnerAccountDefault) : l10n.t(OrbitL10n.Settings.name), text: $renameDraft)
            Button(l10n.t(OrbitL10n.Common.save)) { rename(line) }
                .keyboardShortcut(.defaultAction)
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        }
        .sheet(item: $pausing) { line in
            AccountPauseSheet(name: line.name, scope: l10n.t(OrbitL10n.Projects.runnerAccountPauseScope),
                              windows: RunnerPageFormat.accountWindows(runner, engine: eff.engine, account: line.id, now: Date())) { minutes in
                await pause(line, minutes: minutes)
            }
        }
        .orbitConfirmation({ line in RunnerPageFormat.removalQuestion(line, health: eff, runner: runner, inTeam: access.inTeam, l10n: l10n).title },
                           isPresented: asked($pendingRemoval), presenting: pendingRemoval) { line in
            Button(l10n.t(OrbitL10n.Projects.confirmSheetRemove), role: .destructive) { remove(line) }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: { line in
            Text(RunnerPageFormat.removalQuestion(line, health: eff, runner: runner, inTeam: access.inTeam, l10n: l10n).message)
        }
        .orbitConfirmation({ line in RunnerPageFormat.signOutQuestion(line, engine: eff.engine, runner: runner, l10n: l10n).title },
                           isPresented: asked($pendingSignOut), presenting: pendingSignOut) { line in
            Button(RunnerAccountCopy.defaultSignOutConfirm(l10n), role: .destructive) { signOut(line, force: false) }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: { line in
            Text(RunnerPageFormat.signOutQuestion(line, engine: eff.engine, runner: runner, l10n: l10n).message)
        }
        .orbitConfirmation({ line in forcingSignOutQuestion(line).title },
                           isPresented: asked($forcingSignOut), presenting: forcingSignOut) { line in
            Button(RunnerAccountCopy.defaultSignOutConfirm(l10n), role: .destructive) { signOut(line, force: true) }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: { line in
            Text(forcingSignOutQuestion(line).message)
        }
        .orbitConfirmation({ line in RunnerPageFormat.setDefaultQuestion(line, health: eff, runner: runner, l10n: l10n).title },
                           isPresented: asked($pendingSetDefault), presenting: pendingSetDefault) { line in
            Button(RunnerAccountCopy.setDefaultConfirm(l10n)) { setDefault(line) }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: { line in
            Text(RunnerPageFormat.setDefaultQuestion(line, health: eff, runner: runner, l10n: l10n).message)
        }
        .onChange(of: runner.accountRemove) { _, state in signOutAnswered(state, health: eff) }
    }

    // MARK: - Head columns

    private func headColumns(
        eff: RunnerEngineHealth,
        grouped: Bool,
        expanded: Bool,
        summary: RunnerEngineTableLogic.GroupSummary?,
        updateNote: RunnerEngineUpdateNote?,
        updateWarn: Bool,
        status: RunnerEngineTableLogic.StatusBadge?,
        quota: RunnerEngineTableLogic.QuotaPresentation?,
        dimmed: Bool
    ) -> some View {
        let showColumns = status != nil || quota != nil
        return HStack(alignment: .center, spacing: 12) {
            identity(eff: eff, grouped: grouped, expanded: expanded, summary: summary,
                     updateNote: updateNote, updateWarn: updateWarn, compactMeta: showColumns)
                .frame(width: showColumns ? nameWidth : nil, alignment: .leading)
                .frame(maxWidth: showColumns ? nameWidth : .infinity, alignment: .leading)
                .opacity(dimmed ? 0.6 : 1)
            if showColumns {
                statusAndQuota(status) { quotaView(quota ?? .dash) }
                    .opacity(dimmed ? 0.6 : 1)
            }
        }
    }

    /// The machine page is too narrow for the name, the status and the usage side by side. Zero is a page
    /// not measured yet.
    private var narrow: Bool { machineFormMinWidth > 0 && machineFormMinWidth < 680 }

    private var nameWidth: CGFloat { narrow ? 170 : 210 }

    /// The status and usage columns; on a narrow page one column, the usage under the status.
    @ViewBuilder private func statusAndQuota<Quota: View>(
        _ status: RunnerEngineTableLogic.StatusBadge?, @ViewBuilder quota: () -> Quota
    ) -> some View {
        if narrow {
            VStack(alignment: .leading, spacing: 6) {
                if status != nil { statusPill(status) }
                quota()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            HStack(alignment: .center, spacing: 12) {
                statusPill(status)
                    .frame(width: 140, alignment: .leading)
                quota()
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private func identity(
        eff: RunnerEngineHealth,
        grouped: Bool,
        expanded: Bool,
        summary: RunnerEngineTableLogic.GroupSummary?,
        updateNote: RunnerEngineUpdateNote?,
        updateWarn: Bool,
        compactMeta: Bool
    ) -> some View {
        HStack(alignment: .center, spacing: 12) {
            ProviderMark(provider: eff.engine, size: 28, label: RunnerPageFormat.engineName(eff.engine))
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text(RunnerPageFormat.engineName(eff.engine))
                        .font(.orbitListTitle.weight(.semibold))
                        .lineLimit(1)
                    if grouped {
                        Image(systemName: "chevron.right")
                            .font(.orbitMeta.weight(.bold))
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .rotationEffect(.degrees(expanded ? 90 : 0))
                    }
                }
                metaLine(eff: eff, grouped: grouped, summary: summary,
                         updateNote: updateNote, updateWarn: updateWarn, compactMeta: compactMeta)
                if !grouped,
                   let block = AccountHealth.block(runners.healthBlocks, runnerID: runner.id,
                                                   engine: eff.engine, account: eff.accounts?.first?.id ?? CodexAccounts.defaultID) {
                    AccountHealthRow(block: block, now: now) { await runners.checkAccountAgain(block) }
                        .padding(.top, 2)
                }
            }
        }
    }

    @ViewBuilder
    private func metaLine(
        eff: RunnerEngineHealth,
        grouped: Bool,
        summary: RunnerEngineTableLogic.GroupSummary?,
        updateNote: RunnerEngineUpdateNote?,
        updateWarn: Bool,
        compactMeta: Bool
    ) -> some View {
        let baseMeta: Text? = {
            if grouped, let summary {
                let version = RunnerPageFormat.engineVersion(eff.version) ?? RunnerPageFormat.engineName(eff.engine)
                var text = Text("\(version) · ").foregroundStyle(OrbitTokens.Palette.text2)
                if RunnerPageFormat.claudeRegionBlocked(runner, engine: eff.engine) {
                    text = text + Text(summary.availabilityLead).foregroundStyle(OrbitTokens.Palette.text2)
                } else {
                    text = text + Text(summary.availabilityLead).fontWeight(.semibold).foregroundStyle(OrbitTokens.Palette.text1)
                }
                if let tail = summary.availabilityTail {
                    text = text + Text(" · \(tail)").foregroundStyle(OrbitTokens.Palette.text2)
                }
                return text
            }
            if let standalone = RunnerEngineTableLogic.standaloneMeta(eff, runner: runner, l10n: l10n) {
                return Text(standalone).foregroundStyle(OrbitTokens.Palette.text2)
            }
            return nil
        }()

        let noteText: Text? = updateNote.map { note in
            let color: Color = updateWarn ? RunnerInk.amber : OrbitTokens.Palette.text3
            return Text(note.text).foregroundStyle(color)
        }

        if let baseMeta, let noteText {
            if grouped && compactMeta {
                VStack(alignment: .leading, spacing: 1) {
                    baseMeta.font(.orbitMeta).lineLimit(1)
                    noteText.font(.orbitMeta).lineLimit(1)
                        .help(eff.update?.message ?? "")
                }
            } else {
                (baseMeta + Text(" · ").foregroundStyle(OrbitTokens.Palette.text3) + noteText)
                    .font(.orbitMeta)
                    .lineLimit(2)
                    .help(eff.update?.message ?? "")
            }
        } else if let baseMeta {
            baseMeta.font(.orbitMeta).lineLimit(2)
        } else if let noteText {
            noteText.font(.orbitMeta).lineLimit(1)
                .help(eff.update?.message ?? "")
        }
    }

    // MARK: - Status pills & quota column

    @ViewBuilder
    private func statusPill(_ badge: RunnerEngineTableLogic.StatusBadge?) -> some View {
        if let badge {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    if badge.tone == .info {
                        ProgressView().controlSize(.mini)
                    }
                    Text(badge.text)
                        .font(.orbitMeta)
                        .lineLimit(1)
                        .fixedSize()
                }
                .foregroundStyle(pillForeground(badge.tone))
                .padding(.horizontal, 8)
                .padding(.vertical, 2)
                .background(pillBackground(badge.tone), in: RoundedRectangle(cornerRadius: 4))
                if let detail = badge.detail {
                    Text(detail)
                        .font(.orbitMeta)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .lineLimit(1)
                        .padding(.leading, 8)
                }
            }
        } else {
            Color.clear.frame(height: 1)
        }
    }

    private func pillForeground(_ tone: RunnerEngineTableLogic.BadgeTone) -> Color {
        switch tone {
        case .ok: return RunnerInk.green
        case .warn: return RunnerInk.amber
        case .bad: return RunnerInk.red
        case .info: return OrbitTokens.Palette.brand
        case .muted: return OrbitTokens.Palette.text2
        }
    }

    private func pillBackground(_ tone: RunnerEngineTableLogic.BadgeTone) -> Color {
        switch tone {
        case .ok: return RunnerInk.green.opacity(0.12)
        case .warn: return RunnerInk.amber.opacity(0.12)
        case .bad: return RunnerInk.red.opacity(0.12)
        case .info: return OrbitTokens.Palette.brand.opacity(0.12)
        case .muted: return OrbitTokens.Palette.fillMuted
        }
    }

    @ViewBuilder
    private func quotaView(_ presentation: RunnerEngineTableLogic.QuotaPresentation,
                           quotaFailure: RunnerPageFormat.QuotaReadFailure? = nil) -> some View {
        if let failure = quotaFailure {
            VStack(alignment: .leading, spacing: 2) {
                Text(failure.title)
                    .font(.orbitMeta.weight(.medium))
                    .foregroundStyle(RunnerInk.amber)
                Text(failure.message)
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineLimit(2)
                Text(failure.hint)
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineLimit(1)
            }
        } else {
            switch presentation {
            case .dash:
                Text("—")
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text3)
            case .envKey:
                Text(l10n.t(OrbitL10n.Settings.accountCopyEnvKeyLine))
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .lineLimit(2)
            case .windows(let rows, let stale, let next):
                VStack(alignment: .leading, spacing: 5) {
                    if let next {
                        Text(RunnerPageCopy.runnerEngineNext(account: next, l10n: l10n))
                            .font(.orbitMeta.weight(.medium))
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .lineLimit(1)
                    }
                    ForEach(rows) { row in
                        compactWindowRow(row)
                    }
                    if let stale {
                        Text(stale)
                            .font(.orbitMeta)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .lineLimit(1)
                    }
                }
            case .cursorUnavailable(let plan, let next):
                VStack(alignment: .leading, spacing: 2) {
                    if let next {
                        Text(RunnerPageCopy.runnerEngineNext(account: next, l10n: l10n))
                            .font(.orbitMeta.weight(.medium))
                            .foregroundStyle(OrbitTokens.Palette.text2)
                    }
                    if let plan {
                        Text(l10n.t(OrbitL10n.Projects.runnerPlanNamed, ["plan": .text(plan)]))
                            .font(.orbitMeta.weight(.semibold))
                            .foregroundStyle(OrbitTokens.Palette.text1)
                    }
                    Text(l10n.t(OrbitL10n.Projects.usageUnavailable))
                        .font(.orbitMeta)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .help(plan.map { l10n.t(OrbitL10n.Projects.runnerPlanUsageUnavailable, ["plan": .text($0)]) }
                              ?? l10n.t(OrbitL10n.Projects.runnerSpentUsageUnavailable))
                }
            case .message(let text, let next):
                VStack(alignment: .leading, spacing: 2) {
                    if let next {
                        Text(RunnerPageCopy.runnerEngineNext(account: next, l10n: l10n))
                            .font(.orbitMeta.weight(.medium))
                            .foregroundStyle(OrbitTokens.Palette.text2)
                    }
                    Text(text)
                        .font(.orbitMeta)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .lineLimit(1)
                }
            }
        }
    }

    private func compactWindowRow(_ row: PlanUsageRow) -> some View {
        let resets = row.window.resetsAt.flatMap { RunnerPageFormat.resetsWhen($0, now: now, l10n: l10n) }
        return VStack(alignment: .leading, spacing: 2) {
            if let group = row.groupLabel {
                Text(ComposerWords(l10n).windowGroup(group))
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .lineLimit(1)
            }
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(ComposerWords(l10n).window(row.label))
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text(verbatim: row.remaining ? l10n.t(OrbitL10n.Sessions.composerPercentRemaining, ["percent": .number(row.percent)]) : "\(row.percent)%")
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .monospacedDigit()
                    .lineLimit(1)
            }
            RunnerGauge(
                fraction: row.spent ? 1 : Double(row.percent) / 100,
                tint: row.spent ? RunnerInk.red : row.nearLimit ? RunnerInk.full : Color.accentColor,
                height: 4
            )
            if let resets {
                Text(l10n.t(OrbitL10n.Settings.poolResetsWhen, ["when": .text(resets)]))
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineLimit(2)
            }
        }
        .frame(maxWidth: 220, alignment: .leading)
    }

    /// "Orbit ran" and the command, set as the board has them.
    private func ranCommand(_ command: String) -> Text {
        l10n.segments(OrbitL10n.Projects.runnerInstallRan, ["command": .text(command)]).reduce(Text("")) { line, segment in
            switch segment {
            case .text(let words): return line + Text(words).foregroundStyle(OrbitTokens.Palette.text3)
            case .tag(_, let inner):
                return line + Text(plain(inner)).font(.orbitMono).foregroundStyle(OrbitTokens.Palette.text2)
            }
        }
    }

    private func plain(_ segments: [OrbitL10n.Segment]) -> String {
        segments.map { if case .text(let words) = $0 { return words } else { return "" } }.joined()
    }

    /// The other account's name in bold.
    private func duplicateLine(_ name: String) -> Text {
        l10n.segments(OrbitL10n.Projects.runnerAccountDuplicate, ["name": .text(name)]).reduce(Text("")) { line, segment in
            switch segment {
            case .text(let words): return line + Text(words)
            case .tag(_, let inner): return line + Text(plain(inner)).fontWeight(.semibold)
            }
        }
    }

    // MARK: - Primary actions

    private func mayPress(_ action: RunnerEngineTableLogic.PrimaryAction) -> Bool {
        if case .signIn = action { return access.signsIn }
        return access.manages
    }

    @ViewBuilder
    private func primaryActionButton(
        _ action: RunnerEngineTableLogic.PrimaryAction,
        eff: RunnerEngineHealth,
        loginEngine: LoginEngine?
    ) -> some View {
        switch action {
        case .install:
            Button { install(eff.engine) } label: { Label(l10n.t(OrbitL10n.Sessions.transcriptInstall), systemImage: "arrow.down.circle") }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .tint(OrbitTokens.Palette.brand)
                .fixedSize()
                .disabled(offline || installPressing || runner.install?.inFlight == true)
        case .reinstall:
            Button { install(eff.engine) } label: { Label(l10n.t(OrbitL10n.Projects.runnerEngineReinstall), systemImage: "arrow.down.circle") }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .tint(OrbitTokens.Palette.brand)
                .fixedSize()
                .disabled(offline || installPressing || runner.install?.inFlight == true)
        case .retryInstall:
            Button(l10n.t(OrbitL10n.Common.retry)) { install(eff.engine) }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .fixedSize()
                .disabled(offline || installPressing || runner.install?.inFlight == true)
        case .cancelInstall:
            Button(l10n.t(OrbitL10n.Common.cancel)) { cancelInstall() }
                .buttonStyle(.borderless)
                .controlSize(.small)
                .foregroundStyle(OrbitTokens.Palette.text2)
                .fixedSize()
        case .addKey:
            Button { openURL(runners.baseURL.appendingPathComponent("providers/new")) } label: {
                Label(DshRuntime.addKeyWords(l10n), systemImage: "plus")
            }
            .buttonStyle(.borderless)
            .font(.orbitListSubtitle)
            .foregroundStyle(Color.accentColor)
            .fixedSize()
        case .signIn(let label):
            if let loginEngine {
                let panel = RunnerEngineTableLogic.enginePanel(loginEngine.rawValue)
                if offline {
                    Button(label) {}
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .fixedSize()
                        .disabled(true)
                } else {
                    Button(label) {
                        setActiveSignIn(activeSignIn == panel ? nil : panel)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)
                    .tint(OrbitTokens.Palette.brand)
                    .fixedSize()
                }
            }
        }
    }

    // MARK: - Under-row notes & relay panels

    @ViewBuilder
    private func engineFootnotes(
        eff: RunnerEngineHealth,
        kind: MachinesAndModels.RowKind,
        grouped: Bool,
        expanded: Bool,
        regionBlocked: Bool,
        cursorBlocked: Bool,
        summary: RunnerEngineTableLogic.GroupSummary?,
        single: RunnerPageFormat.AccountLine?,
        updateWarn: Bool,
        loginEngine: LoginEngine?,
        offersAdd: Bool
    ) -> some View {
        let engine = eff.engine
        let googleLogin = engine == "antigravity" ? runner.antigravity?.googleLogin : nil
        let envKey = engine == "antigravity" && kind == .signedIn && eff.authSource != "google"
        let loginHint = engine == "antigravity" ? EngineAuth.antigravityLoginHint(googleLogin, l10n: l10n) : nil
        let cursorHint = cursorBlocked ? RunnerPageFormat.signInHint(runner, engine: engine, l10n: l10n) : nil
        let nonLoginHint = RunnerEngineTableLogic.nonLoginHint(eff, runner: runner, l10n: l10n)

        VStack(alignment: .leading, spacing: 6) {
            // Unchecked note once under an expanded group head.
            if grouped && expanded, let summary, summary.uncheckedCount > 0, !regionBlocked {
                Text(RunnerPageCopy.runnerEngineCouldntCheckNote(l10n: l10n))
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }

            // Standalone single-account expiry warning + Renew.
            if !grouped, let single, !envKey, !regionBlocked, let loginEngine,
               let expiring = RunnerPageFormat.loginExpiresLine(single, now: now, l10n: l10n) {
                HStack(spacing: 8) {
                    Label(expiring, systemImage: "exclamationmark.triangle.fill")
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(RunnerInk.amber)
                    Button(RunnerPageCopy.engineRenew(l10n)) {
                        let panel = RunnerEngineTableLogic.enginePanel(loginEngine.rawValue)
                        setActiveSignIn(activeSignIn == panel ? nil : panel)
                    }
                    .buttonStyle(.borderless)
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(Color.accentColor)
                    .disabled(offline || !access.signsIn)
                }
            }

            // Standalone signed-out / unchecked notes.
            if !grouped, kind == .signedOut, loginHint == nil, !cursorBlocked, !regionBlocked {
                Text(RunnerPageCopy.runnerEngineSignedOutAlone(engine: RunnerPageFormat.engineName(engine), l10n: l10n))
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !grouped, kind == .unknown, loginEngine != nil, loginHint == nil, !cursorBlocked, !regionBlocked, !envKey {
                Text(RunnerPageCopy.runnerEngineCouldntCheckNote(l10n: l10n))
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }

            // Claude region blocked note.
            if regionBlocked, let region = RunnerPageFormat.claudeRegionNote(runner, now: now, l10n: l10n) {
                ClaudeRegionNoteView(region: region, offline: offline)
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text2)
            }

            if let loginHint {
                Text(loginHint)
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let cursorHint {
                Text(cursorHint)
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let nonLoginHint {
                Text(nonLoginHint)
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if googleLogin == .available, activeSignIn != RunnerEngineTableLogic.enginePanel(engine) {
                GoogleSignInTermsView()
            }

            // Installing relay panel.
            if kind == .installing {
                VStack(alignment: .leading, spacing: 4) {
                    Text(l10n.t(OrbitL10n.Projects.runnerInstallingOn, ["engine": .text(RunnerPageFormat.engineName(engine)), "machine": .text(RunnerPageFormat.displayName(runner, l10n: l10n))]))
                        .font(.orbitMeta.weight(.medium))
                    if let cmd = runner.install?.command, !cmd.isEmpty {
                        Text(cmd)
                            .font(.orbitMono)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .textSelection(.enabled)
                    }
                    Text(runner.install?.status == "pending"
                         ? l10n.t(OrbitL10n.Projects.runnerInstallPickup)
                         : l10n.t(OrbitL10n.Projects.runnerInstallLeave))
                        .font(.orbitMeta)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: 8))
            }

            // Install failed panel with Fix with an agent + Dismiss.
            if kind == .installFailed {
                let installFix = RunnerAgentFixLogic.installFailedState(runner, engine: engine, l10n: l10n)
                VStack(alignment: .leading, spacing: 6) {
                    Text(runner.install?.message.flatMap { $0.isEmpty ? nil : $0 } ?? l10n.t(OrbitL10n.Projects.runnerInstallerFailed))
                        .font(.orbitMeta)
                        .foregroundStyle(RunnerInk.red)
                        .fixedSize(horizontal: false, vertical: true)
                    if let cmd = runner.install?.command, !cmd.isEmpty {
                        ranCommand(cmd)
                            .font(.orbitMeta)
                    }
                    HStack(spacing: 12) {
                        if let installFix {
                            RunnerAgentFixButton(state: installFix, pressing: fixPressing) {
                                fixWithAnAgent(RunnerAgentFixTarget(kind: .installFailed, engine: engine))
                            }
                        }
                        Button(l10n.t(OrbitL10n.Common.dismiss)) { cancelInstall() }
                            .buttonStyle(.borderless)
                            .font(.orbitMeta.weight(.medium))
                            .foregroundStyle(Color.accentColor)
                    }
                    if let installFix {
                        RunnerAgentFixLine(state: installFix) { openSession?($0) }
                    }
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RunnerInk.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                .disabled(!access.manages)
            }

            // Update warning panel with Fix with an agent + Dismiss until next release.
            if updateWarn {
                let updateFix = RunnerAgentFixLogic.engineNotUpdatingState(runner, engine: engine, l10n: l10n)
                VStack(alignment: .leading, spacing: 6) {
                    Text(eff.update?.message.flatMap { $0.isEmpty ? nil : $0 }
                         ?? l10n.t(OrbitL10n.Projects.runnerEngineUpdateNotManaged, ["engine": .text(RunnerPageFormat.engineName(engine))]))
                        .font(.orbitMeta)
                        .foregroundStyle(RunnerInk.amber)
                        .fixedSize(horizontal: false, vertical: true)
                    if let updateFix {
                        RunnerAgentFixButton(state: updateFix, pressing: fixPressing) {
                            fixWithAnAgent(RunnerAgentFixTarget(kind: .engineNotUpdating, engine: engine))
                        }
                        RunnerAgentFixLine(state: updateFix) { openSession?($0) }
                    }
                    HStack(spacing: 8) {
                        Text(l10n.t(OrbitL10n.Projects.runnerEngineUpdateRetries))
                            .font(.orbitMeta)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                        if let latest = eff.update?.latest, !latest.isEmpty {
                            Button(RunnerPageCopy.engineUpdateDismiss(l10n)) {
                                dismissUpdateWarning(engine)
                            }
                            .buttonStyle(.borderless)
                            .font(.orbitMeta.weight(.medium))
                            .foregroundStyle(Color.accentColor)
                        }
                    }
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RunnerInk.amber.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                .disabled(!access.manages)
            }

            // Inline standalone sign-in card.
            if let loginEngine,
               activeSignIn == RunnerEngineTableLogic.enginePanel(loginEngine.rawValue),
               (googleLogin == nil || googleLogin == .available) {
                signInPanelBox {
                    RunnerSignInView(
                        runnerID: runner.id,
                        engine: loginEngine,
                        account: nil,
                        autoStart: loginEngine != .kimi,
                        onClose: { closeSignIn() },
                        onSignedIn: {
                            Task {
                                try? await Task.sleep(for: .seconds(1.5))
                                closeSignIn()
                            }
                        }
                    )
                }
            }

            // Inline Add account card (web AddEngineAccount).
            if offersAdd, let loginEngine,
               activeSignIn == RunnerEngineTableLogic.addAccountPanel(loginEngine.rawValue) {
                signInPanelBox {
                    InlineAddAccountView(
                        runners: runners,
                        runner: runner,
                        engine: loginEngine,
                        accounts: eff.accounts ?? [],
                        onClose: { closeSignIn() },
                        show: show,
                        l10n: l10n
                    )
                }
            }
        }
        .padding(.leading, 40)
    }

    // MARK: - Expanded account rows (web AccountRow + RemovedDefault)

    private func accountName(_ line: RunnerPageFormat.AccountLine) -> some View {
        Text(line.name)
            .font(.orbitListSubtitle.weight(.medium))
            .lineLimit(1)
    }

    @ViewBuilder private func accountChips(_ line: RunnerPageFormat.AccountLine, next: Bool) -> some View {
        if line.isDefault && line.name != l10n.t(OrbitL10n.Projects.runnerAccountDefault) {
            PoolChip(text: RunnerEngineSetDefaultViews.defaultChip(l10n))
        }
        if next {
            PoolChip(text: SharedPoolPage.nextChip(l10n))
                .help(l10n.t(OrbitL10n.Projects.runnerAccountNextHint))
        }
    }

    private func accountRow(
        _ line: RunnerPageFormat.AccountLine,
        eff: RunnerEngineHealth,
        rawAccount: RunnerEngineAccount?,
        next: Bool,
        duplicateOf: String?,
        regionBlocked: Bool
    ) -> some View {
        let engine = eff.engine
        let loginEngine = RunnerPageFormat.loginEngine(engine)
        let panel = RunnerEngineTableLogic.accountPanel(engine, accountID: line.id)
        let isSignedInHere = signedInHere.contains(line.id) && activeSignIn == panel
        let paused = AccountPause.isPaused(line.pausedUntil, now: now)
        let removing = RunnerEngineTableLogic.beingRemoved(runner, engine: engine, account: line.id)
        let dimmed = paused || removing
        let (status, quota) = RunnerEngineTableLogic.accountStatusAndQuota(
            line, health: eff, runner: runner, signedInHere: isSignedInHere, now: now, l10n: l10n)
        let quotaFailure = RunnerPageFormat.accountQuotaReadFailure(
            runner, engine: engine, account: line.id, auth: line.auth ?? "unknown", now: now, l10n: l10n)
        let rem = removal(line)
        let kind: MachinesAndModels.RowKind = (line.envKey || isSignedInHere)
            ? .signedIn : RunnerEngineTableLogic.accountKind(line.auth)
        let expiring = (line.envKey || removing || regionBlocked) ? nil : RunnerPageFormat.loginExpiresLine(line, now: now, l10n: l10n)
        let meta = RunnerEngineTableLogic.accountMeta(line, account: rawAccount, l10n: l10n)
        let rawDir = RunnerEngineTableLogic.rawAccountDir(rawAccount)
        let healthBlock = AccountHealth.block(runners.healthBlocks, runnerID: runner.id, engine: engine, account: line.id)
        let swapFailed = RunnerPageFormat.failedSwap(runner, line: line)
        let swapSetting = RunnerPageFormat.settingDefaultLine(runner, line: line, l10n: l10n)

        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center, spacing: 12) {
                HStack(spacing: 0) {
                    // Subtle tree rail connecting accounts under their engine mark.
                    Rectangle()
                        .fill(OrbitTokens.Palette.text3.opacity(0.22))
                        .frame(width: 1.5)
                        .padding(.leading, 13)
                        .padding(.trailing, 25.5)
                    VStack(alignment: .leading, spacing: 2) {
                        // The chips stand beside the name where both fit whole, else under it.
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 4) {
                                accountName(line)
                                accountChips(line, next: next)
                            }
                            VStack(alignment: .leading, spacing: 2) {
                                accountName(line)
                                HStack(spacing: 4) { accountChips(line, next: next) }
                                    .fixedSize()
                            }
                        }
                        if let meta {
                            Text(meta)
                                .font(.orbitMeta)
                                .foregroundStyle(OrbitTokens.Palette.text3)
                                .lineLimit(1)
                                .truncationMode(.middle)
                                .help(rawDir ?? "")
                        }
                        if let healthBlock {
                            AccountHealthRow(block: healthBlock, now: now) { await runners.checkAccountAgain(healthBlock) }
                                .padding(.top, 2)
                        }
                    }
                }
                .frame(width: nameWidth, alignment: .leading)
                .opacity(dimmed ? 0.6 : 1)

                statusAndQuota(status) { quotaView(quota, quotaFailure: quotaFailure) }
                    .opacity(dimmed ? 0.6 : 1)

                HStack(spacing: 6) {
                    if kind == .signedOut && !line.envKey && !regionBlocked
                        && RunnerPageFormat.canSignIn(runner, engine: engine) {
                        if offline || removing || !access.signsIn {
                            Button(RunnerPageCopy.signIn(l10n)) {}
                                .buttonStyle(.bordered)
                                .controlSize(.small)
                                .fixedSize()
                                .disabled(true)
                        } else {
                            Button(RunnerPageCopy.signIn(l10n)) {
                                setActiveSignIn(activeSignIn == panel ? nil : panel)
                            }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)
                            .tint(OrbitTokens.Palette.brand)
                            .fixedSize()
                        }
                    }
                    OrbitMenu(align: .trailing, minWidth: 210) {
                        accountItems(line, swapPressing: swapPressing)
                    } label: { isOpen in
                        moreTrigger(isOpen)
                    }
                    .fixedSize()
                }
            }

            // Account-level warnings & panels (duplicate, expiring, signed-out note, moving, swap, refused/blocking, sign-in).
            VStack(alignment: .leading, spacing: 5) {
                if let duplicateOf {
                    HStack(spacing: 6) {
                        duplicateLine(duplicateOf)
                            .font(.orbitMeta)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                        if RunnerPageFormat.offersRemove(line, health: eff, runner: runner) {
                            Button(l10n.t(OrbitL10n.Projects.confirmSheetRemove)) { pendingRemoval = line }
                                .buttonStyle(.borderless)
                                .font(.orbitMeta.weight(.medium))
                                .foregroundStyle(Color.accentColor)
                                .disabled(!RunnerPageFormat.canRemove(line, offline: offline) || removing)
                        }
                    }
                }
                if let expiring {
                    HStack(spacing: 8) {
                        Label(expiring, systemImage: "exclamationmark.triangle.fill")
                            .font(.orbitMeta.weight(.semibold))
                            .foregroundStyle(RunnerInk.amber)
                        Button(RunnerPageCopy.engineRenew(l10n)) {
                            setActiveSignIn(activeSignIn == panel ? nil : panel)
                        }
                        .buttonStyle(.borderless)
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                        .disabled(offline || removing || !access.signsIn)
                    }
                }
                if kind == .signedOut && !removing && !regionBlocked {
                    Text(RunnerPageCopy.engineAccountSignedOutNote(l10n))
                        .font(.orbitMeta)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                }
                if let moving = rem?.moving {
                    Text(moving)
                        .font(.orbitMeta)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                }
                if let swapSetting {
                    Text(swapSetting)
                        .font(.orbitMeta)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                }
                if let swapFailed {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(RunnerAccountCopy.runnerAccountSetDefaultFailed(name: line.name, l10n: l10n))
                                .font(.orbitMeta.weight(.semibold))
                                .foregroundStyle(RunnerInk.red)
                            Spacer(minLength: 8)
                            if let loginEngine {
                                Button(l10n.t(OrbitL10n.Common.dismiss)) { dismissSwapFailure(line, login: loginEngine) }
                                    .buttonStyle(.borderless)
                                    .font(.orbitMeta)
                                    .foregroundStyle(OrbitTokens.Palette.text2)
                            }
                        }
                        if let msg = swapFailed.message, !msg.isEmpty {
                            Text(msg)
                                .font(.orbitMeta)
                                .foregroundStyle(RunnerInk.red)
                        }
                        Text(RunnerAccountCopy.setDefaultUnchanged(l10n))
                            .font(.orbitMeta)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                    }
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RunnerInk.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                }
                if let rem, rem.refused != nil || !rem.blocking.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        if let refused = rem.refused {
                            Text(refused)
                                .font(.orbitMeta)
                                .foregroundStyle(RunnerInk.red)
                        }
                        ForEach(rem.blocking) { session in
                            Button { openSession?(session.id) } label: {
                                HStack(spacing: 6) {
                                    Circle()
                                        .fill(RunnerInk.status(session.tone))
                                        .frame(width: 6, height: 6)
                                    Text(session.title)
                                        .foregroundStyle(Color.accentColor)
                                        .lineLimit(1)
                                    if let label = session.label {
                                        Text(label).foregroundStyle(OrbitTokens.Palette.text3)
                                    }
                                    Spacer(minLength: 8)
                                    Text("\(RunnerAccountCopy.inUseOpen(l10n)) →")
                                        .foregroundStyle(Color.accentColor)
                                }
                                .font(.orbitMeta)
                            }
                            .buttonStyle(.plain)
                        }
                        if let home = line.home {
                            Text(l10n.t(OrbitL10n.Projects.runnerAccountUntouched, ["dir": .text(home), "machine": .text(RunnerPageFormat.displayName(runner, l10n: l10n))]))
                                .font(.orbitMeta)
                                .foregroundStyle(OrbitTokens.Palette.text3)
                        }
                    }
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RunnerInk.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                }
                if activeSignIn == panel, let loginEngine {
                    signInPanelBox {
                        RunnerSignInView(
                            runnerID: runner.id,
                            engine: loginEngine,
                            account: line.signInAccount,
                            autoStart: loginEngine != .kimi,
                            onClose: { closeSignIn() },
                            onSignedIn: {
                                signedInHere.insert(line.id)
                                Task {
                                    try? await Task.sleep(for: .seconds(1.5))
                                    signedInHere.remove(line.id)
                                    closeSignIn()
                                }
                            }
                        )
                    }
                }
            }
            .padding(.leading, 40)
        }
        .padding(.vertical, 6)
        .overlay(alignment: .top) {
            Rectangle().fill(OrbitTokens.Palette.text3.opacity(0.15)).frame(height: 0.5).padding(.leading, 40)
        }
    }

    private func removedDefaultRow(_ line: String, name: String, home: String?, login: LoginEngine) -> some View {
        HStack(spacing: 12) {
            Text(line)
                .font(.orbitMeta)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .lineLimit(1)
                .truncationMode(.middle)
                .help(home ?? "")
                .padding(.leading, 40)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(RunnerAccountCopy.defaultUseAgain(l10n)) { restoreDefault(name: name, login: login) }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .fixedSize()
                .disabled(restoringDefault)
        }
        .padding(.vertical, 6)
        .overlay(alignment: .top) {
            Rectangle().fill(OrbitTokens.Palette.text3.opacity(0.15)).frame(height: 0.5).padding(.leading, 40)
        }
    }

    private func signInPanelBox<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        content()
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: 8))
    }

    private func moreTrigger(_ isOpen: Bool) -> some View {
        MacMenuIconTrigger(systemImage: "ellipsis", isOpen: isOpen, size: 26, cornerRadius: 8,
                           foreground: isOpen ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
    }

    // MARK: - Menus (web RunnerAccountMenu)

    /// Standalone (non-grouped) row's ⋯ menu: Sign in / Re-sign in, Pause/Resume, Default's Sign out….
    private func standaloneMenuItems(
        _ eff: RunnerEngineHealth,
        single: RunnerPageFormat.AccountLine?
    ) -> [OrbitMenuNode] {
        let engine = eff.engine
        let loginEngine = RunnerPageFormat.loginEngine(engine)
        let kind = RunnerEngineTableLogic.rowKind(eff, runner: runner)
        let envKey = engine == "antigravity" && kind == .signedIn && eff.authSource != "google"
        let regionBlocked = RunnerPageFormat.claudeRegionBlocked(runner, engine: engine)
        var nodes: [OrbitMenuNode] = []

        if let signInLabel = RunnerEngineTableLogic.standaloneSignInMenuLabel(eff, runner: runner, l10n: l10n),
           let loginEngine {
            let panel = RunnerEngineTableLogic.enginePanel(loginEngine.rawValue)
            nodes.append(.action(OrbitMenuAction(signInLabel, systemImage: "arrow.clockwise", disabled: offline || !access.signsIn) {
                setActiveSignIn(activeSignIn == panel ? nil : panel)
            }))
        }
        if let single, !envKey, !regionBlocked, access.signsIn, canPause(single, health: eff) {
            let paused = AccountPause.isPaused(single.pausedUntil, now: now)
            if paused {
                nodes.append(.action(OrbitMenuAction(l10n.t(OrbitL10n.Settings.accountCopyResumeNow), systemImage: "play.fill") { resume(single) }))
                nodes.append(.action(OrbitMenuAction(l10n.t(OrbitL10n.Settings.accountCopyChangeDuration), systemImage: "clock") { pausing = single }))
            } else if kind == .signedIn {
                nodes.append(.action(OrbitMenuAction(l10n.t(OrbitL10n.Settings.accountCopyPause), systemImage: "pause.fill") { pausing = single }))
            }
        }
        if let single, !regionBlocked,
           RunnerPageFormat.offersSignOut(single, engine: engine, runner: runner, inTeam: access.inTeam) {
            let signingOut = RunnerEngineTableLogic.signingOutDefault(runner, engine: engine)
            if !nodes.isEmpty { nodes.append(.divider) }
            nodes.append(.action(OrbitMenuAction(
                RunnerAccountCopy.defaultSignOut(l10n),
                systemImage: "rectangle.portrait.and.arrow.right",
                role: .destructive,
                disabled: !RunnerPageFormat.canSignOut(offline: offline, pending: signingOut)
            ) {
                pendingSignOut = single
            }))
        }
        return nodes
    }

    /// An account's ⋯ menu inside an expanded group (web `RunnerAccountMenu`): Rename…, Sign In Again / Sign In,
    /// Pause… or Resume / Change Duration…, Set as default, Default's Sign out…, and Remove….
    @OrbitMenuBuilder func accountItems(_ line: RunnerPageFormat.AccountLine,
                                        swapPressing: Bool = false) -> [OrbitMenuNode] {
        let eff = effectiveHealth
        let engine = eff.engine
        let panel = RunnerEngineTableLogic.accountPanel(engine, accountID: line.id)
        let pending = removal(line)?.pending == true || RunnerEngineTableLogic.beingRemoved(runner, engine: engine, account: line.id)
        let signingOut = line.isDefault && RunnerEngineTableLogic.signingOutDefault(runner, engine: engine)
        let paused = AccountPause.isPaused(line.pausedUntil, now: now)
        let regionBlocked = RunnerPageFormat.claudeRegionBlocked(runner, engine: engine)
        OrbitMenuAction(l10n.t(OrbitL10n.Settings.accountCopyRename), systemImage: "pencil", disabled: !access.signsIn) {
            renameDraft = line.name
            renaming = line
        }
        if (line.auth == "yes" || line.auth == "unknown") && !line.envKey && !regionBlocked
            && RunnerPageFormat.canSignIn(runner, engine: engine) {
            OrbitMenuAction(line.auth == "yes" ? l10n.t(OrbitL10n.Projects.runnerAccountReSignIn) : l10n.t(OrbitL10n.Sessions.composerSignIn), systemImage: "arrow.clockwise",
                            disabled: offline || pending || !access.signsIn) {
                setActiveSignIn(activeSignIn == panel ? nil : panel)
            }
        }
        if canPause(line, health: eff) && !line.envKey && access.signsIn {
            if paused {
                OrbitMenuAction(l10n.t(OrbitL10n.Settings.accountCopyResumeNow), systemImage: "play.fill") { resume(line) }
                OrbitMenuAction(l10n.t(OrbitL10n.Settings.accountCopyChangeDuration), systemImage: "clock") { pausing = line }
            } else if line.auth == "yes" {
                OrbitMenuAction(l10n.t(OrbitL10n.Settings.accountCopyPause), systemImage: "pause.fill") { pausing = line }
            }
        }
        if RunnerPageFormat.offersSetDefault(line, engine: engine, inTeam: access.inTeam) {
            let blocked = RunnerPageFormat.setDefaultBlocked(runner, offline: offline, pressing: swapPressing, l10n: l10n)
            OrbitMenuAction(RunnerAccountCopy.setDefault(l10n),
                            subtitle: blocked ?? RunnerAccountCopy.setDefaultHint(l10n),
                            systemImage: "star", disabled: blocked != nil) { pendingSetDefault = line }
        }
        if !regionBlocked && RunnerPageFormat.offersSignOut(line, engine: engine, runner: runner, inTeam: access.inTeam) {
            OrbitMenuDivider()
            OrbitMenuAction(RunnerAccountCopy.defaultSignOut(l10n), systemImage: "rectangle.portrait.and.arrow.right",
                            role: .destructive,
                            disabled: !RunnerPageFormat.canSignOut(offline: offline, pending: signingOut)) {
                pendingSignOut = line
            }
        }
        if RunnerPageFormat.offersRemove(line, health: eff, runner: runner) {
            OrbitMenuDivider()
            OrbitMenuAction(l10n.t(OrbitL10n.Settings.accountCopyRemove), systemImage: "trash", role: .destructive,
                            disabled: !RunnerPageFormat.canRemove(line, offline: offline) || pending) { pendingRemoval = line }
        }
    }

    // MARK: - DeepSeek Harness (web DshRunnerStatus)

    private func dshBody(_ eff: RunnerEngineHealth) -> some View {
        let state = DshRuntime.state(of: runner)
        let relay = runner.install?.engine == "dsh" ? runner.install : nil
        let installing = relay?.inFlight == true
        let note = eff.installed == true
            ? RunnerAttention.updateNoteOf(eff.update, nowMs: RunnerPageFormat.nowMs(now),
                                           dismissed: runner.engineUpdateDismissals?["dsh"], l10n: l10n) : nil
        let badge: RunnerEngineTableLogic.StatusBadge = installing
            ? .init(text: l10n.t(OrbitL10n.Settings.machinesInstallingEllipsis), tone: .info)
            : state == .ready
                ? .init(text: RunnerPageCopy.engineUsesApiKeys(l10n), tone: .muted)
                : .init(text: state.words(l10n) ?? RunnerPageCopy.engineNotInstalled(l10n),
                        tone: (state == .updateRunner || state == .unsupportedVersion) ? .warn : .muted)

        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center, spacing: 12) {
                HStack(alignment: .center, spacing: 12) {
                    ProviderMark(provider: "dsh", size: 28, label: RunnerPageFormat.engineName("dsh"))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(RunnerPageFormat.engineName("dsh"))
                            .font(.orbitListTitle.weight(.semibold))
                            .lineLimit(1)
                        if installing {
                            Text(eff.installed == true ? l10n.t(OrbitL10n.Projects.runnerEngineReinstalling) : l10n.t(OrbitL10n.Projects.runnerEngineNotInstalledYet))
                                .font(.orbitMeta)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                        } else if eff.installed == true {
                            let ver = RunnerPageFormat.engineVersion(eff.version) ?? l10n.t(OrbitL10n.Projects.runnerVersionNotReported)
                            if let note {
                                (Text(ver).foregroundStyle(OrbitTokens.Palette.text2)
                                 + Text(" · ").foregroundStyle(OrbitTokens.Palette.text3)
                                 + Text(note.text).foregroundStyle(note.tone == .warn && !offline ? RunnerInk.amber : OrbitTokens.Palette.text3))
                                    .font(.orbitMeta)
                                    .lineLimit(1)
                                    .help(eff.update?.message ?? "")
                            } else {
                                Text(ver)
                                    .font(.orbitMeta)
                                    .foregroundStyle(OrbitTokens.Palette.text2)
                            }
                        } else if state == .notInstalled {
                            Text(DshRuntime.notInstalledMetaWords(l10n))
                                .font(.orbitMeta)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                        }
                    }
                }
                .frame(width: nameWidth, alignment: .leading)

                statusAndQuota(badge) {
                    Text("—")
                        .font(.orbitMeta)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }

                if !installing && state.installable {
                    Button { installDsh() } label: { Label(l10n.t(OrbitL10n.Sessions.transcriptInstall), systemImage: "arrow.down.circle") }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .tint(OrbitTokens.Palette.brand)
                        .fixedSize()
                        .disabled(offline || !access.manages || installPressing || runner.install?.inFlight == true)
                } else if !installing && state == .ready {
                    Button { openURL(runners.baseURL.appendingPathComponent("providers/new/\(DshRuntime.keyPreset)")) } label: {
                        Label(DshRuntime.addKeyWords(l10n), systemImage: "plus")
                    }
                    .buttonStyle(.borderless)
                    .font(.orbitListSubtitle)
                    .foregroundStyle(Color.accentColor)
                    .fixedSize()
                    .disabled(!access.manages)
                }
            }

            VStack(alignment: .leading, spacing: 4) {
                if !installing, let hint = state == .ready ? DshRuntime.keyOnlyHintWords(l10n)
                    : (state == .notInstalled ? nil : state.hint(l10n)) {
                    Text(hint)
                        .font(.orbitMeta)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if relay?.status == "failed", eff.installed != true {
                    Text(relay?.message.flatMap { $0.isEmpty ? nil : $0 } ?? l10n.t(OrbitL10n.Projects.runnerInstallerFailed))
                        .font(.orbitMeta)
                        .foregroundStyle(RunnerInk.red)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(RunnerInk.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                }
            }
            .padding(.leading, 40)
        }
        .padding(.vertical, 6)
    }

    // MARK: - Helpers & actions

    private func canPause(_ line: RunnerPageFormat.AccountLine, health: RunnerEngineHealth) -> Bool {
        RunnerPageFormat.keepsAccounts(health.engine) && (health.accounts ?? []).contains { $0.id == line.id }
    }

    private func removal(_ line: RunnerPageFormat.AccountLine) -> RunnerPageFormat.AccountRemoval? {
        RunnerPageFormat.removal(runner.accountRemove, engine: health.engine, account: line.id, l10n: l10n)
    }

    private func asked(_ line: Binding<RunnerPageFormat.AccountLine?>) -> Binding<Bool> {
        Binding(get: { line.wrappedValue != nil }, set: { if !$0 { line.wrappedValue = nil } })
    }

    private func forcingSignOutQuestion(_ line: RunnerPageFormat.AccountLine) -> RunnerPageFormat.RemovalQuestion {
        RunnerPageFormat.signOutAgainQuestion(line, count: removal(line)?.blocking.count ?? 0, l10n: l10n)
    }

    private func closeSignIn() {
        setActiveSignIn(nil)
        Task { await runners.load() }
    }

    private func install(_ engine: String) {
        let id = runner.id
        installPressing = true
        Task {
            if let failure = await runners.installEngine(id, engine: engine) {
                show("\(l10n.t(OrbitL10n.Projects.runnerInstallStartFailed)) — \(failure)")
            }
            installPressing = false
        }
    }

    private func installDsh() {
        let id = runner.id
        installPressing = true
        Task {
            if let failure = await runners.installDsh(id) {
                show("\(l10n.t(OrbitL10n.Projects.runnerDshInstallFailed)) — \(failure)")
            }
            installPressing = false
        }
    }

    private func cancelInstall() {
        let id = runner.id
        Task {
            if let failure = await runners.cancelInstall(id) { show(failure) }
        }
    }

    private func dismissUpdateWarning(_ engine: String) {
        let id = runner.id
        Task {
            if let failure = await runners.dismissEngineUpdateWarning(id, engine: engine) { show(failure) }
        }
    }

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

    private func checkRegion() {
        let id = runner.id
        Task {
            if let failure = await runners.checkRegion(id) {
                show("\(ClaudeRegionCopy.checkFailed(l10n)) — \(failure)")
            }
        }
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

    private func signOut(_ line: RunnerPageFormat.AccountLine, force: Bool) {
        guard let login = RunnerPageFormat.loginEngine(health.engine) else { return }
        let id = runner.id
        signOutSent = true
        Task {
            if let failure = await runners.signOutDefault(id, engine: login, force: force) {
                signOutSent = false
                show(RunnerAccountCopy.runnerDefaultSignOutFailed(name: line.name, l10n: l10n) + " — " + failure)
            }
        }
    }

    private func signOutAnswered(_ state: RunnerAccountRemoveState?, health: RunnerEngineHealth) {
        guard signOutSent, let state, state.engine == health.engine, state.account == CodexAccounts.defaultID,
              state.status != "pending" else { return }
        signOutSent = false
        guard state.status == "failed", !state.sessions.isEmpty,
              let line = RunnerPageFormat.accountLines(health, l10n: l10n).first(where: { $0.isDefault }) else { return }
        forcingSignOut = line
    }

    private func setDefault(_ line: RunnerPageFormat.AccountLine) {
        guard let login = RunnerPageFormat.loginEngine(health.engine) else { return }
        let id = runner.id
        swapPressing = true
        Task {
            if let failure = await runners.setDefaultAccount(id, engine: login, account: line.id) {
                show(RunnerAccountCopy.runnerAccountSetDefaultFailed(name: line.name, l10n: l10n) + " — " + failure)
            }
            swapPressing = false
        }
    }

    private func dismissSwapFailure(_ line: RunnerPageFormat.AccountLine, login: LoginEngine) {
        let id = runner.id
        Task {
            if let failure = await runners.dismissSetDefaultFailure(id, engine: login, account: line.id) {
                show("\(l10n.t(OrbitL10n.Projects.runnerAccountDismissFailed)) — \(failure)")
            }
        }
    }

    private func restoreDefault(name: String, login: LoginEngine) {
        let id = runner.id
        restoringDefault = true
        Task {
            if let failure = await runners.restoreDefault(id, engine: login) {
                show(RunnerAccountCopy.runnerDefaultUseAgainFailed(name: name, l10n: l10n) + " — " + failure)
            }
            restoringDefault = false
        }
    }
}

/// Inline "+ Add account" panel (web `AddEngineAccount`): editable account name + `RunnerSignInView`,
/// auto-saving any rename once the runner reports the new account and folding away once signed in.
private struct InlineAddAccountView: View {
    @Environment(\.l10n) private var l10n
    let runners: RunnersModel
    let runner: Runner
    let engine: LoginEngine
    let accounts: [RunnerEngineAccount]
    let onClose: () -> Void
    let show: (String) -> Void

    @State private var picked: String
    @State private var name: String
    @State private var had: Set<String>
    @State private var waiting: String?
    @State private var renaming = false
    @FocusState private var focused: Bool

    init(runners: RunnersModel, runner: Runner, engine: LoginEngine,
         accounts: [RunnerEngineAccount], onClose: @escaping () -> Void,
         show: @escaping (String) -> Void, l10n: OrbitL10n) {
        self.runners = runners
        self.runner = runner
        self.engine = engine
        self.accounts = accounts
        self.onClose = onClose
        self.show = show
        let initial = RunnerPageFormat.defaultAccountName(accounts, l10n: l10n)
        _picked = State(initialValue: initial)
        _name = State(initialValue: initial)
        _had = State(initialValue: Set(accounts.map(\.id)))
    }

    private var added: RunnerEngineAccount? {
        accounts.filter { !had.contains($0.id) }.last
    }

    private var addedName: String? {
        added.map { CodexAccounts.label($0.id, accounts: accounts, l10n: l10n) }
    }

    private var isDone: Bool {
        added?.auth == "yes"
            && !focused
            && waiting == nil
            && !renaming
            && name.trimmingCharacters(in: .whitespacesAndNewlines) == addedName
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text(l10n.t(OrbitL10n.Projects.runnerAccountNameLabel))
                    .font(.orbitMeta.weight(.medium))
                    .foregroundStyle(OrbitTokens.Palette.text2)
                TextField(l10n.t(OrbitL10n.Projects.runnerAccountNamePlaceholder), text: $name)
                    .textFieldStyle(.roundedBorder)
                    .frame(maxWidth: 240)
                    .focused($focused)
                    .onSubmit { focused = false }
            }
            RunnerSignInView(
                runnerID: runner.id,
                engine: engine,
                accountName: name,
                autoStart: engine != .kimi,
                onClose: onClose
            )
        }
        .onChange(of: focused) { _, isFocused in
            if !isFocused { saveName() }
        }
        .onChange(of: added?.id) { _, _ in
            guard let added, let pending = waiting else { return }
            waiting = nil
            renameAdded(added, to: pending)
        }
        .onChange(of: isDone) { _, done in
            if done { onClose() }
        }
        .onDisappear { saveName() }
    }

    private func saveName() {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            name = addedName ?? waiting ?? picked
        } else if let added {
            if trimmed != addedName { renameAdded(added, to: trimmed) }
        } else {
            waiting = trimmed
        }
    }

    private func renameAdded(_ account: RunnerEngineAccount, to target: String) {
        let id = runner.id
        renaming = true
        Task {
            if let failure = await runners.renameAccount(id, engine: engine, account: account.id, name: target) {
                show("\(l10n.t(OrbitL10n.Projects.runnerAccountRenameFailed)) — \(failure)")
            }
            renaming = false
        }
    }
}
#endif
