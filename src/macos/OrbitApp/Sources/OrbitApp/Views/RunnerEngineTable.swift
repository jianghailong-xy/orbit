#if os(macOS)
import SwiftUI
import OrbitKit

/// One engine as a row of the web's Engines table (board docs/mocks/macos-web-alignment, Machines): the mark with
/// its name and version, where its sign-in stands as a pill, its quota, Add account, and the ⋯ menu. The failure,
/// hint and Sign In lines the list row carries stay under it. An engine with several accounts heads their
/// group and folds it, as web's `EngineRow` does: the chevron opens a row per account under it. The iPhone
/// keeps `RunnerEngineRow`.
struct RunnerEngineTableRow: View {
    let health: RunnerEngineHealth
    let runner: Runner
    let offline: Bool
    let now: Date
    /// Opens the engine's page (its accounts, its install); nil for an engine with no page.
    let open: (() -> Void)?
    /// The groups open under their heads, `runner/engine` a line each — web's `orbit:providers-open-accounts`,
    /// kept across launches the same way.
    @AppStorage("orbit.providers-open-accounts") private var openGroups = ""

    var body: some View {
        let status = RunnerPageFormat.engineStatus(health, runner: runner)
        let windows = RunnerPageFormat.engineWindows(runner, engine: health.engine)
        let accounts = groupLines
        let expanded = !accounts.isEmpty && isOpen
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 12) {
                identity(grouped: !accounts.isEmpty, expanded: expanded)
                    .frame(width: 190, alignment: .leading)
                // Open, the status and quota are each account's, on its own row (web: an open head has
                // no columns for them).
                pill(expanded ? nil : status)
                    .frame(width: 120, alignment: .leading)
                Text(expanded ? "" : quota(windows))
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let open, health.installed == true {
                    Button { open() } label: { Label("Add account", systemImage: "plus") }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .tint(OrbitTokens.Palette.brand)
                        .fixedSize()
                        .disabled(offline)
                }
                OrbitMenu(align: .trailing, minWidth: 180) {
                    if let open {
                        OrbitMenuAction("Open engine page", systemImage: "arrow.up.right", action: open)
                    }
                } label: { isOpen in
                    MacMenuIconTrigger(systemImage: "ellipsis", isOpen: isOpen, size: 26, cornerRadius: 8,
                                       foreground: isOpen ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
                }
                .fixedSize()
                .disabled(open == nil)
            }
            notes.padding(.leading, 40)
            if expanded {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(accounts) { accountRow($0) }
                }
                .padding(.top, 2)
            }
        }
        .padding(.vertical, 6)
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
            pill(line.envKey ? RunnerPageFormat.Status(text: "env key", tone: .muted) : status)
                .frame(width: 120, alignment: .leading)
            Text(line.auth == "yes" ? quota(window.map { [$0] } ?? []) : "")
                .font(.orbitMeta)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 6)
        .overlay(alignment: .top) {
            Rectangle().fill(OrbitTokens.Palette.text3.opacity(0.15)).frame(height: 0.5).padding(.leading, 40)
        }
        .opacity(paused ? 0.6 : 1)
    }

    /// The first quota window, in the web's short form, or its words for none.
    private func quota(_ windows: [PlanUsageRow]) -> String {
        guard let first = windows.first else { return "No quota reported" }
        return "\(first.label) \(first.percent)%\(first.remaining ? " remaining" : "")"
    }

    /// What the list row says under its status: a failed update, why Google sign-in is out, Sign In, a check with no
    /// answer.
    @ViewBuilder private var notes: some View {
        let dismissed = runner.engineUpdateDismissals?[health.engine]
        if let failed = RunnerPageFormat.updateFailedLine(health, now: now, dismissed: dismissed) {
            Text(failed).font(.orbitMeta).foregroundStyle(RunnerInk.amber)
        }
        if let hint = RunnerPageFormat.signInHint(runner, engine: health.engine) {
            Text(hint).font(.orbitMeta).foregroundStyle(OrbitTokens.Palette.text2)
        } else if RunnerPageFormat.needsSignIn(health) {
            if !RunnerPageFormat.claudeRegionBlocked(runner, engine: health.engine) {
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
