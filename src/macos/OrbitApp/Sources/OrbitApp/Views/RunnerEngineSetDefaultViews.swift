import SwiftUI
import OrbitKit

/// Set as default chrome drawn by `RunnerEnginePage`, and by `SetDefaultShotsTests` through
/// ImageRenderer — the same views, fed a fixture `Runner`.
enum RunnerEngineSetDefaultViews {

    /// Web's DEFAULT chip: a Default renamed in Orbit (or promoted by Set as default while keeping its name).
    static func defaultChip(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerAccountDefaultChip) }

    /// The Set as default item in an account's long-press menu: its name, and what it does or why not.
    struct MenuItemLabel: View {
        @Environment(\.l10n) private var l10n
        let blocked: String?

        var body: some View {
            VStack(alignment: .leading, spacing: 2) {
                Text(RunnerAccountCopy.setDefault(l10n))
                Text(blocked ?? RunnerAccountCopy.setDefaultHint(l10n))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
            }
        }
    }

    /// The confirmation's title, body and Make default / Cancel — what `.orbitConfirmation` asks.
    struct Confirm: View {
        @Environment(\.l10n) private var l10n
        let question: RunnerPageFormat.RemovalQuestion
        var confirm: String? = nil

        var body: some View {
            VStack(spacing: 14) {
                Text(question.title)
                    .font(.headline)
                    .multilineTextAlignment(.center)
                Text(question.message)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                HStack(spacing: 0) {
                    Text(l10n.t(OrbitL10n.Common.cancel))
                        .frame(maxWidth: .infinity)
                        .foregroundStyle(Color.accentColor)
                    Divider().frame(height: 36)
                    Text(confirm ?? RunnerAccountCopy.setDefaultConfirm(l10n))
                        .fontWeight(.semibold)
                        .frame(maxWidth: .infinity)
                        .foregroundStyle(Color.accentColor)
                }
                .font(.body)
            }
            .padding(18)
            .frame(width: 360)
            .background(.background, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
    }

    /// Under an account while a swap waits, fails, or — with nothing left — once it is done.
    struct SwapStatus: View {
        @Environment(\.l10n) private var l10n
        let runner: Runner
        let line: RunnerPageFormat.AccountLine

        var body: some View {
            VStack(alignment: .leading, spacing: 2) {
                if let setting = RunnerPageFormat.settingDefaultLine(runner, line: line, l10n: l10n) {
                    Text(setting)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                }
                if let failed = RunnerPageFormat.failedSwap(runner, line: line) {
                    Text(RunnerAccountCopy.runnerAccountSetDefaultFailed(name: line.name, l10n: l10n))
                        .font(.orbitLabel)
                        .foregroundStyle(RunnerInk.red)
                    if let message = failed.message, !message.isEmpty {
                        Text(message)
                            .font(.orbitLabel)
                            .foregroundStyle(RunnerInk.red)
                    }
                    Text(RunnerAccountCopy.setDefaultUnchanged(l10n))
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    /// One account's head on the engine page: name, DEFAULT / NEXT chips, directory, sign-in status.
    struct AccountHead: View {
        @Environment(\.l10n) private var l10n
        let line: RunnerPageFormat.AccountLine
        var next = false
        var status: String? = nil
        var statusTone: RunnerPageFormat.Tone = .ok

        var body: some View {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 4) {
                        Text(line.name).font(.headline)
                        if line.isDefault && line.name != l10n.t(OrbitL10n.Projects.runnerAccountDefault) {
                            PoolChip(text: RunnerEngineSetDefaultViews.defaultChip(l10n))
                        }
                        if next { PoolChip(text: SharedPoolPage.nextChip(l10n)) }
                    }
                    if let subtitle = line.subtitle {
                        Text(subtitle)
                            .font(.orbitLabel)
                            .foregroundStyle(Color.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }
                Spacer(minLength: 8)
                if let status {
                    Text(status)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(RunnerInk.status(statusTone))
                }
            }
        }
    }

    /// The engine-page account row as Set as default shots draw it: head + swap status.
    struct AccountRow: View {
        @Environment(\.l10n) private var l10n
        let runner: Runner
        let line: RunnerPageFormat.AccountLine
        var next = false

        var body: some View {
            VStack(alignment: .leading, spacing: 10) {
                AccountHead(line: line, next: next,
                            status: RunnerPageFormat.authStatus(line.auth, l10n: l10n)?.text,
                            statusTone: RunnerPageFormat.authStatus(line.auth, l10n: l10n)?.tone ?? .muted)
                SwapStatus(runner: runner, line: line)
            }
            .padding(.vertical, 4)
        }
    }

    /// An added account's menu as the long-press draws it, with Set as default and its hint open.
    struct MenuPanel: View {
        @Environment(\.l10n) private var l10n
        let blocked: String?

        var body: some View {
            VStack(alignment: .leading, spacing: 0) {
                menuRow(l10n.t(OrbitL10n.Settings.accountCopyRename))
                menuRow(l10n.t(OrbitL10n.Settings.accountCopySignInAgain))
                menuRow(l10n.t(OrbitL10n.Settings.accountCopyPause))
                MenuItemLabel(blocked: blocked)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Divider()
                Text(l10n.t(OrbitL10n.Settings.accountCopyRemove))
                    .foregroundStyle(RunnerInk.red)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
            }
            .frame(width: 280)
            .background(.background, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .shadow(color: .black.opacity(0.18), radius: 14, y: 6)
        }

        private func menuRow(_ title: String) -> some View {
            Text(title)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}
