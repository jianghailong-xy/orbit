import Foundation

/// An agent's `drive_sync` call, as its sync's card in the transcript (board docs/mocks/drive-sync-card): the same
/// live progress as the Drive popover, kept current after the agent's turn ends, since the sync runs in the
/// background. The card stays open when the sync ends; Hide folds a clean one to one line.
///
/// Web parity: `src/web/src/lib/driveSyncs.ts` (`driveSyncIdOf`) and
/// `components/drive/DriveSyncCard.tsx`, whose words these are.
public enum DriveSyncCard {
    /// Orbit's sync tool, as every engine's MCP name for it reaches the transcript.
    public static let toolName = "mcp__orbit__drive_sync"
    /// Its name while Drive was called Drive, which stored transcripts and runners already deployed carry.
    public static let documentsToolName = "mcp__orbit__documents_sync"

    /// The sync a call's answer names, or nil for one that names none (a runner from before the card). A runner
    /// that answers with a receipt puts the call's own answer under `entity`, and a refused receipt names nothing.
    public static func syncID(_ result: String?) -> String? {
        guard let data = result?.data(using: .utf8),
              let parsed = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        let receipt = parsed["receiptVersion"] != nil
        if receipt, parsed["ok"] as? Bool == false { return nil }
        let answer = receipt ? (parsed["entity"] as? [String: Any] ?? parsed) : parsed
        guard let id = answer["syncId"] as? String, !id.isEmpty else { return nil }
        return id
    }

    /// Whether a call draws as its sync's card: one that answered, naming its sync. A call still running, refused,
    /// or answered by an older runner stays an ordinary call.
    public static func drawsCard(_ card: ToolCard) -> Bool {
        (card.name == toolName || card.name == documentsToolName) && card.status == .ok && syncID(card.result) != nil
    }

    // MARK: words

    private static let en = OrbitL10n(.en)

    public static func pending(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String { l10n.t(OrbitL10n.Drive.syncPending) }
    public static var pending: String { pending(en) }
    public static func background(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String { l10n.t(OrbitL10n.Drive.syncBackground) }
    public static var background: String { background(en) }
    public static func openFolder(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String { l10n.t(OrbitL10n.Drive.syncOpenFolder) }
    public static var openFolder: String { openFolder(en) }
    public static func hide(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String { l10n.t(OrbitL10n.Drive.hide) }
    public static var hide: String { hide(en) }

    /// Whether Hide can fold the card to one line: the sync ended with everything sent.
    public static func folds(_ sync: DriveSync) -> Bool { sync.status == "DONE" && sync.failedCount == 0 }

    public enum Icon: Equatable, Sendable { case running, ok, stopped, bad }

    public static func icon(_ sync: DriveSync) -> Icon {
        if sync.running { return .running }
        if folds(sync) { return .ok }
        return sync.status == "STOPPED" ? .stopped : .bad
    }

    /// The card's heading.
    public static func title(_ sync: DriveSync, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if sync.running { return l10n.t(OrbitL10n.Drive.syncTitleRunning) }
        switch sync.status {
        case "FAILED": return l10n.t(OrbitL10n.Drive.syncTitleFailed)
        case "STOPPED": return l10n.t(OrbitL10n.Drive.syncTitleStopped)
        default:
            if folds(sync) && sync.filesDone == 0 { return l10n.t(OrbitL10n.Drive.syncAlreadyUpToDate) }
            if sync.failedCount > 0 {
                let total = sync.filesTotal ?? sync.filesDone + sync.failedCount
                return l10n.t(OrbitL10n.Drive.syncSyncedOfFiles, [
                    "done": .text(l10n.formatNumber(Double(sync.filesDone))),
                    "total": .text(l10n.formatNumber(Double(total))),
                ])
            }
            return l10n.t(OrbitL10n.Drive.syncSyncedFiles, ["files": .text(DriveLogic.files(sync.filesDone, l10n: l10n))])
        }
    }

    /// " in 14 h 6 min", or "" while it runs: how long an ended sync took.
    public static func took(_ sync: DriveSync, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let ended = sync.endedAt.flatMap(DriveLogic.date), let started = DriveLogic.date(sync.startedAt) else { return "" }
        return l10n.t(OrbitL10n.Drive.syncInDuration, ["duration": .text(duration(ended.timeIntervalSince(started), l10n: l10n))])
    }

    /// "12 s", "3 min 4 s": the web's `durationText`.
    public static func duration(_ seconds: TimeInterval, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let s = max(1, Int(seconds.rounded()))
        if s < 60 { return l10n.t(OrbitL10n.Drive.durationSeconds, ["seconds": .number(s)]) }
        return l10n.t(OrbitL10n.Drive.durationMinutesSeconds, ["minutes": .number(s / 60), "seconds": .number(s % 60)])
    }

    /// The folded line of a clean end: what leads the destination link, and what follows it.
    public static func foldLine(_ sync: DriveSync, l10n: OrbitL10n = OrbitL10n(.en)) -> (lead: String, rest: String) {
        let trashed = sync.filesDeleted > 0
            ? " · " + l10n.t(OrbitL10n.Drive.syncMovedToTrash, ["count": .text(l10n.formatNumber(Double(sync.filesDeleted)))])
            : ""
        if sync.filesDone == 0 {
            let checked = l10n.t(OrbitL10n.Drive.syncFilesChecked, ["count": .text(l10n.formatNumber(Double(sync.filesSame)))])
            return (l10n.t(OrbitL10n.Drive.syncAlreadyUpToDateColon), " · \(checked)\(took(sync, l10n: l10n))\(trashed)")
        }
        let same = sync.filesSame > 0
            ? " · " + l10n.t(OrbitL10n.Drive.syncAlreadySame, ["count": .text(l10n.formatNumber(Double(sync.filesSame)))])
            : ""
        return (l10n.t(OrbitL10n.Drive.syncSyncedFilesTo, ["files": .text(DriveLogic.files(sync.filesDone, l10n: l10n))]),
                " · \(DriveLogic.formatSize(sync.bytesSent))\(took(sync, l10n: l10n))\(same)\(trashed)")
    }

    /// The stats line under the bar: its bold lead, the rest, and what the right side says.
    public static func stats(_ sync: DriveSync, rate: Double?, l10n: OrbitL10n = OrbitL10n(.en)) -> (lead: String, rest: String, right: String?) {
        switch sync.status {
        case "CHECKING":
            return (l10n.t(OrbitL10n.Drive.syncCheckingLead),
                    l10n.t(OrbitL10n.Drive.syncSoFar, ["seen": .text(l10n.formatNumber(Double(sync.filesSeen)))]), nil)
        case "UPLOADING", "STOPPED":
            let files = l10n.t(OrbitL10n.Drive.syncFilesOf, [
                "done": .text(l10n.formatNumber(Double(sync.filesDone))),
                "total": .text(l10n.formatNumber(Double(sync.filesTotal ?? 0))),
            ])
            let bytes = l10n.t(OrbitL10n.Drive.bytesOf, [
                "sent": .text(DriveLogic.formatSize(sync.bytesSent)),
                "total": .text(DriveLogic.formatSize(sync.bytesTotal ?? 0)),
            ])
            let stopped = sync.status == "STOPPED"
            let pace = stopped ? nil : rate.map { rate in
                [DriveLogic.rate(rate), sync.bytesTotal.flatMap { DriveLogic.timeLeft(bytesLeft: $0 - sync.bytesSent, rate: rate, l10n: l10n) }]
                    .compactMap { $0 }.joined(separator: " · ")
            }
            return (files, "\(stopped ? l10n.t(OrbitL10n.Drive.syncSyncedWord) : "") · \(bytes)", pace)
        default:
            let trashed = sync.filesDeleted > 0
                ? " · " + l10n.t(OrbitL10n.Drive.syncMovedToTrash, ["count": .text(l10n.formatNumber(Double(sync.filesDeleted)))])
                : ""
            if folds(sync) && sync.filesDone == 0 {
                return (l10n.t(OrbitL10n.Drive.syncFilesChecked, ["count": .text(l10n.formatNumber(Double(sync.filesSame)))]),
                        "\(took(sync, l10n: l10n))\(trashed)", nil)
            }
            let lead = sync.failedCount > 0
                ? l10n.t(OrbitL10n.Drive.syncFailedCount, ["count": .text(l10n.formatNumber(Double(sync.failedCount)))])
                : DriveLogic.files(sync.filesDone, l10n: l10n)
            let same = sync.filesSame > 0
                ? l10n.t(OrbitL10n.Drive.syncAlreadySame, ["count": .text(l10n.formatNumber(Double(sync.filesSame)))])
                : nil
            return (lead, " · \(DriveLogic.formatSize(sync.bytesSent))\(took(sync, l10n: l10n))\(trashed)", same)
        }
    }

    /// "↑ charts/q3.png": the file going up now, while it runs.
    public static func current(_ sync: DriveSync) -> String? {
        guard sync.running, let path = sync.currentPath, !path.isEmpty else { return nil }
        return "↑ \(path)"
    }

    /// "4 already the same", "from out/": the line under a running card's stats.
    public static func meta(_ sync: DriveSync, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        guard sync.running else { return [] }
        var parts: [String] = []
        if sync.filesSame > 0 {
            parts.append(l10n.t(OrbitL10n.Drive.syncAlreadySame, ["count": .text(l10n.formatNumber(Double(sync.filesSame)))]))
        }
        parts.append(l10n.t(OrbitL10n.Drive.syncFromSource, ["source": .text(sync.sourceName)]))
        return parts
    }

    /// Failed paths the card shows before "Show all".
    public static let failedShown = 5

    public static func showAll(_ sync: DriveSync, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Drive.syncShowAllCount, ["count": .text(l10n.formatNumber(Double(sync.failedCount)))])
    }
}
