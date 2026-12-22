import Foundation

/// The Settings maintenance card's repository part, and the settings' probe under the workspace picker
/// (docs/wiki-repo-tiers-design.md §7.3, mock 44 ⑤) — the web's `lib/wikiRepoCard.ts`, held to the same
/// `src/shared/src/wiki-repo-card.fixture.json` by `WikiRepoCardParityTests`.
public enum WikiRepoCardCopy {
    public static func checkAndRun(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.checkAndRun) }
    public static var checkAndRun: String { checkAndRun(OrbitL10n(.en)) }                  // WIKI_CHECK_AND_RUN
    public static func runNow(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runNow) }
    public static var runNow: String { runNow(OrbitL10n(.en)) }                            // WIKI_RUN_NOW
    public static func changeWorkspace(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.changeWorkspace) }
    public static var changeWorkspace: String { changeWorkspace(OrbitL10n(.en)) }          // WIKI_CHANGE_WORKSPACE
    public static func useFolder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.useFolder) }
    public static var useFolder: String { useFolder(OrbitL10n(.en)) }                      // WIKI_USE_FOLDER
    public static func dailyLimit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.dailyLimitHit) }
    public static var dailyLimit: String { dailyLimit(OrbitL10n(.en)) }                    // WIKI_DAILY_LIMIT_HIT
    public static func runUnderWay(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runUnderWay) }
    public static var runUnderWay: String { runUnderWay(OrbitL10n(.en)) }                  // WIKI_RUN_UNDER_WAY
    public static func lastRunFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.lastRunFailed) }
    public static var lastRunFailed: String { lastRunFailed(OrbitL10n(.en)) }              // WIKI_LAST_RUN_FAILED
    public static func lastRunFailedLine(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.lastRunFailedLine) }
    public static var lastRunFailedLine: String { lastRunFailedLine(OrbitL10n(.en)) }      // WIKI_LAST_RUN_FAILED_LINE
    public static func useFolderTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.useFolderTitle) }
    public static var useFolderTitle: String { useFolderTitle(OrbitL10n(.en)) }            // WIKI_USE_FOLDER_TITLE
    public static func useFolderNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.useFolderNote) }
    public static var useFolderNote: String { useFolderNote(OrbitL10n(.en)) }              // WIKI_USE_FOLDER_NOTE
    public static func runStarted(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runStarted) }
    public static var runStarted: String { runStarted(OrbitL10n(.en)) }                    // WIKI_RUN_STARTED
    public static func runRefused(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runRefused) }
    public static var runRefused: String { runRefused(OrbitL10n(.en)) }                    // WIKI_RUN_REFUSED
    public static func probeChecking(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.probeChecking) }
    public static var probeChecking: String { probeChecking(OrbitL10n(.en)) }              // WIKI_PROBE_CHECKING
    public static func probeFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.probeFailed) }
    public static var probeFailed: String { probeFailed(OrbitL10n(.en)) }                  // WIKI_PROBE_FAILED
    public static func folderReading(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.folderReading) }
    public static var folderReading: String { folderReading(OrbitL10n(.en)) }              // WIKI_FOLDER_READING
}

/// What the card says of the last run's read, and what may be pressed.
public struct WikiRepoCard: Equatable, Sendable {
    public enum Tone: String, Sendable { case muted, warn, error }

    public let tag: String
    public let tone: Tone
    /// What was read and when: `~/work/app was not found on MacBook · checked 2h ago`.
    public let line: String
    /// Check again and run now may be pressed; when it may not, `blocked` says why.
    public let canRun: Bool
    public let blocked: String?
    /// Use this folder is offered: the last read was refused for path_overlap.
    public let useFolder: Bool

    public init(tag: String, tone: Tone, line: String, canRun: Bool, blocked: String?, useFolder: Bool) {
        self.tag = tag
        self.tone = tone
        self.line = line
        self.canRun = canRun
        self.blocked = blocked
        self.useFolder = useFolder
    }
}

/// Run now at the foot of a maintenance card with nothing to set right: whether it may be pressed, and why not.
public struct WikiRunNow: Equatable, Sendable {
    public let canRun: Bool
    public let blocked: String?

    public init(canRun: Bool, blocked: String?) {
        self.canRun = canRun
        self.blocked = blocked
    }
}

public enum WikiRepoCardLogic {
    /// The web's `wikiRepoCard`: nil while maintenance is off, or the last run read git and did not fail.
    public static func card(_ health: WikiSpaceHealth, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> WikiRepoCard? {
        let maintenance = health.maintenance
        guard maintenance.enabled else { return nil }
        let repo = health.repo
        let tier = repo?.tier == .unknown ? nil : repo?.tier
        let failed = maintenance.lastRun?.outcome == "failed"
        if (tier == nil || tier == .git) && !failed { return nil }
        let tag: String
        let tone: WikiRepoCard.Tone
        switch tier {
        case .folder?: (tag, tone) = (WikiHealthCopy.repoFolderShort(l10n), .muted)
        case .sessions?: (tag, tone) = (WikiHealthCopy.repoPaused(l10n), repo?.reason == "fetch_refused" ? .error : .warn)
        case .wrongRepository?: (tag, tone) = (WikiHealthCopy.repoWrongShort(l10n), .error)
        default: (tag, tone) = (WikiRepoCardCopy.lastRunFailed(l10n), .error)
        }
        let said: String
        switch tier {
        case .folder?: said = WikiRepoCardCopy.folderReading(l10n)
        case .sessions?, .wrongRepository?: said = repo?.detail ?? tag
        default: said = WikiRepoCardCopy.lastRunFailedLine(l10n)
        }
        let when = repo?.checkedAt ?? maintenance.lastRun?.endedAt
        let line = when.map { l10n.t(OrbitL10n.Wiki.checkedAgo, ["said": .text(said), "ago": .text(WikiHealthLogic.ago($0, now: now, l10n: l10n))]) } ?? said
        let blocked = runBlocked(maintenance, l10n: l10n)
        return WikiRepoCard(tag: tag, tone: tone, line: line, canRun: blocked == nil, blocked: blocked,
                            useFolder: repo?.reason == "path_overlap")
    }

    private static func runBlocked(_ maintenance: WikiMaintenanceHealth, l10n: OrbitL10n) -> String? {
        maintenance.running != nil ? WikiRepoCardCopy.runUnderWay(l10n)
            : maintenance.dailyLimitReached ? WikiRepoCardCopy.dailyLimit(l10n) : nil
    }

    /// The web's `wikiRunNow`: Run now under a card with nothing to set right — whether it may be pressed and why not.
    /// Nil while maintenance is off, or while `card` draws Check again and run now.
    public static func runNow(_ health: WikiSpaceHealth, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> WikiRunNow? {
        guard health.maintenance.enabled, card(health, now: now, l10n: l10n) == nil else { return nil }
        let blocked = runBlocked(health.maintenance, l10n: l10n)
        return WikiRunNow(canRun: blocked == nil, blocked: blocked)
    }
}

/// `POST /wiki/spaces/:id/maintenance/probe`: which tier the chosen workspace's folder would be read on, in the words
/// the server says it (contract `maintenance.probe`). `tone` is ok, folder, paused, wrong or unchecked.
public struct WikiRepoProbeAnswer: Codable, Equatable, Sendable {
    public let workspaceId: String
    public let tier: String?
    public let reason: String?
    public let origin: String?
    public let tone: String
    public let title: String
    public let note: String?
    public let canTurnOn: Bool
    public let checkedAt: String

    public init(workspaceId: String, tier: String?, reason: String?, origin: String?, tone: String, title: String,
                note: String?, canTurnOn: Bool, checkedAt: String) {
        self.workspaceId = workspaceId
        self.tier = tier
        self.reason = reason
        self.origin = origin
        self.tone = tone
        self.title = title
        self.note = note
        self.canTurnOn = canTurnOn
        self.checkedAt = checkedAt
    }
}

/// What Check again and run now sends: `acceptFolder` true for Use this folder, left out otherwise.
public struct WikiMaintenanceRunRequest: Encodable, Sendable {
    public let acceptFolder: Bool?

    public init(acceptFolder: Bool?) { self.acceptFolder = acceptFolder }
}

/// `POST /wiki/spaces/:id/maintenance/run`: the run made.
public struct WikiMaintenanceRunNow: Codable, Equatable, Sendable {
    public let jobId: String
    public let runId: String
}
