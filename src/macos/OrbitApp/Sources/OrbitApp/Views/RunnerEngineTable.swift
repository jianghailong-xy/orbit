#if os(macOS)
import SwiftUI
import OrbitKit

/// One engine as a row of the web's Engines table (board docs/mocks/macos-web-alignment, Machines): the mark with
/// its name and version, where its sign-in stands as a pill, its quota, Add account, and the ⋯ menu. The failure,
/// hint and Sign In lines the list row carries stay under it. The iPhone keeps `RunnerEngineRow`.
struct RunnerEngineTableRow: View {
    let health: RunnerEngineHealth
    let runner: Runner
    let offline: Bool
    let now: Date
    /// Opens the engine's page (its accounts, its install); nil for an engine with no page.
    let open: (() -> Void)?

    var body: some View {
        let status = RunnerPageFormat.engineStatus(health, runner: runner)
        let windows = RunnerPageFormat.engineWindows(runner, engine: health.engine)
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 12) {
                HStack(spacing: 12) {
                    ProviderMark(provider: health.engine, size: 28, label: RunnerPageFormat.engineName(health.engine))
                    VStack(alignment: .leading, spacing: 1) {
                        Text(RunnerPageFormat.engineName(health.engine))
                            .font(.orbitListTitle.weight(.semibold))
                            .lineLimit(1)
                        if health.installed == true, let version = RunnerPageFormat.engineVersion(health.version) {
                            Text(version).font(.orbitMeta).foregroundStyle(OrbitTokens.Palette.text2)
                        }
                    }
                }
                .frame(width: 190, alignment: .leading)
                Group {
                    if let status {
                        Text(status.text)
                            .font(.orbitMeta)
                            .foregroundStyle(status.tone == .muted ? OrbitTokens.Palette.text2 : RunnerInk.status(status.tone))
                            .padding(.horizontal, 8).padding(.vertical, 2)
                            .background(status.tone == .muted ? OrbitTokens.Palette.fillMuted : RunnerInk.status(status.tone).opacity(0.12),
                                        in: RoundedRectangle(cornerRadius: 4))
                    }
                }
                .frame(width: 120, alignment: .leading)
                Text(quota(windows))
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
        }
        .padding(.vertical, 6)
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
