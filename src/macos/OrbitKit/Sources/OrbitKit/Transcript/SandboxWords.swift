import Foundation

/// The Sandboxes row's words in the reader's language: `SessionSandbox` says in English what the account's
/// Sandboxes page (`AccountSandboxes`) says in either (Android `SandboxWords`).
extension OrbitL10n {
    /// The folded row `SessionSandbox.fold` made: its label, its counts and what VoiceOver says.
    public func sandboxRow(_ row: BackgroundRowRule.Row) -> BackgroundRowRule.Row {
        var said = row
        said.countParts = row.countParts.map { part in
            var part = part
            let count = String(part.text.prefix(while: \.isNumber))
            part.text = t(part.kind == "queued" ? OrbitL10n.Sessions.displayCountQueued : OrbitL10n.Sessions.displayCountRunning,
                          ["count": .text(count)])
            return part
        }
        said.countLine = said.countParts.isEmpty ? nil : said.countParts.map(\.text).joined(separator: " · ")
        said.label = t(OrbitL10n.Sessions.transcriptSandboxes)
        let summary = said.countLine ?? String(row.accessibilityLabel.dropFirst("\(row.label), ".count))
        said.accessibilityLabel = t(OrbitL10n.Sessions.transcriptSandboxesNamed, ["summary": .text(summary)])
        return said
    }

    /// `SessionSandbox.stateLine(now:)`: the state, and when a deleted one went.
    public func sandboxState(_ row: SessionSandbox, now: Date) -> String {
        let account = Self.account(row)
        let line = row.stateLine(now: now)
        let state = AccountSandboxes.stateLine(account)
        let ago = line.hasPrefix(state) ? line.dropFirst(state.count).trimmingCharacters(in: .whitespaces) : ""
        return AccountSandboxes.stateLine(account, l10n: self) + (ago.isEmpty ? "" : " " + agoWords(ago))
    }

    /// `SessionSandbox.diskLine`.
    public func sandboxDisk(_ row: SessionSandbox) -> String? { AccountSandboxes.accountDiskLine(Self.account(row), l10n: self) }

    /// `SessionSandbox.timeLine(now:)`.
    public func sandboxTime(_ row: SessionSandbox, now: Date) -> String? {
        AccountSandboxes.timeLine(Self.account(row), now: now, l10n: self)
    }

    /// `SessionSandbox.deletionDetail`: when a deleted one went, and why.
    public func sandboxDeletionDetail(_ row: SessionSandbox) -> String? {
        guard let detail = row.deletionDetail else { return nil }
        return language == .en ? detail : AccountSandboxes.deletedLine(Self.account(row), l10n: self)
    }

    /// `SessionSandbox.stopMessage`: what Stop's question says it does.
    public func sandboxStopQuestion(_ row: SessionSandbox) -> String {
        switch row.kind {
        case "WINDOWS": return t(OrbitL10n.Settings.sandboxesWindowsStopCopy)
        case "MACOS": return t(OrbitL10n.Settings.sandboxesMacosStopCopy)
        case "ANDROID": return t(OrbitL10n.Settings.sandboxesAndroidStopCopy)
        default: return t(OrbitL10n.Sessions.transcriptSandboxStopDesc)
        }
    }

    private static func account(_ row: SessionSandbox) -> AccountSandbox {
        AccountSandbox(id: row.id, kind: row.kind, state: row.state, imageRef: row.imageRef, diskGiB: row.diskGiB,
                       createdAt: row.createdAt, stopsAt: row.stopsAt, stopReason: row.stopReason, purgeAt: row.purgeAt,
                       purgedAt: row.purgedAt, purgeReason: row.purgeReason, diskUsedBytes: row.diskUsedBytes,
                       queuePosition: row.queuePosition, queuedAt: row.queuedAt, runStartedAt: row.runStartedAt)
    }
}
