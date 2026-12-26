import Foundation

// The maintenance part of the Wiki home's status line (criterion 5, mock 12 ④) — a port of the web's
// `src/web/src/lib/wikiHealth.ts`, word for word. Both are held to `src/shared/src/wiki-health.fixture.json`
// (`WikiHealthCopyParityTests` here, `lib/wikiHealth.test.ts` there), and every constant below is looked up
// by its declaration in the web's file, so the two clients say one sentence for one read.

/// The status line's words (UI copy is English), each the web constant named beside it.
public enum WikiHealthCopy {
    public static func maintenanceOff(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.maintenanceOff) }
    public static var maintenanceOff: String { maintenanceOff(OrbitL10n(.en)) }                        // WIKI_MAINTENANCE_OFF
    public static func setUp(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.maintenanceSetUp) }
    public static var setUp: String { setUp(OrbitL10n(.en)) }                                          // WIKI_MAINTENANCE_SET_UP
    public static func maintenanceOn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.maintenanceOn) }
    public static var maintenanceOn: String { maintenanceOn(OrbitL10n(.en)) }                          // WIKI_MAINTENANCE_ON
    public static func maintenanceBehind(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.maintenanceBehind) }
    public static var maintenanceBehind: String { maintenanceBehind(OrbitL10n(.en)) }                  // WIKI_MAINTENANCE_BEHIND
    public static func dailyLimitReached(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.dailyLimitReached) }
    public static var dailyLimitReached: String { dailyLimitReached(OrbitL10n(.en)) }                  // WIKI_DAILY_LIMIT_REACHED
    public static func reviewQueueFull(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reviewQueueFull) }
    public static var reviewQueueFull: String { reviewQueueFull(OrbitL10n(.en)) }                      // WIKI_REVIEW_QUEUE_FULL
    public static func maintained(_ ago: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.maintained, ["ago": .text(ago)])
    }
    public static func maintainingNow(_ ago: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.maintainingNow, ["ago": .text(ago)])
    }
    public static func toCatchUp(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.toCatchUp, ["count": .text(WikiArticleCopy.count(count, l10n: l10n))])
    }
    public static func behindBy(_ count: Int, lag: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.behindBy, ["count": .text(WikiArticleCopy.count(count, l10n: l10n)), "lag": .text(lag)])
    }
    public static func lastRun(_ ago: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.lastRun, ["ago": .text(ago)])
    }
    public static func lastSuccess(_ ago: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.lastSuccess, ["ago": .text(ago)])
    }
    public static func failed(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.maintenanceFailed, ["count": .number(count)])
    }

    // MARK: the server's reasons (mock 35 ⑥, P9)

    public static func reasonWorker(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reasonWorker) }
    public static var reasonWorker: String { reasonWorker(OrbitL10n(.en)) }                            // WIKI_REASON_WORKER
    public static func reasonUnconfigured(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reasonUnconfigured) }
    public static var reasonUnconfigured: String { reasonUnconfigured(OrbitL10n(.en)) }                // WIKI_REASON_UNCONFIGURED
    public static func reasonKeyRefused(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reasonKeyRefused) }
    public static var reasonKeyRefused: String { reasonKeyRefused(OrbitL10n(.en)) }                    // WIKI_REASON_KEY_REFUSED
    public static func reasonUnreachable(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reasonUnreachable) }
    public static var reasonUnreachable: String { reasonUnreachable(OrbitL10n(.en)) }                  // WIKI_REASON_UNREACHABLE
    public static func reasonRunnerOffline(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reasonRunnerOffline) }
    public static var reasonRunnerOffline: String { reasonRunnerOffline(OrbitL10n(.en)) }              // WIKI_REASON_RUNNER_OFFLINE
    public static func reasonRunnerUpgrade(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reasonRunnerUpgrade) }
    public static var reasonRunnerUpgrade: String { reasonRunnerUpgrade(OrbitL10n(.en)) }              // WIKI_REASON_RUNNER_UPGRADE

    // MARK: the repository's part (docs/wiki-repo-tiers-design.md §7.2, mock 44 ⑤)

    public static func repoFolder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.repoFolder) }
    public static var repoFolder: String { repoFolder(OrbitL10n(.en)) }                                // WIKI_REPO_FOLDER
    public static func repoFolderShort(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.repoFolderShort) }
    public static var repoFolderShort: String { repoFolderShort(OrbitL10n(.en)) }                      // WIKI_REPO_FOLDER_SHORT
    public static func repoPaused(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.repoPaused) }
    public static var repoPaused: String { repoPaused(OrbitL10n(.en)) }                                // WIKI_REPO_PAUSED
    public static func repoWrongShort(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.repoWrongShort) }
    public static var repoWrongShort: String { repoWrongShort(OrbitL10n(.en)) }                        // WIKI_REPO_WRONG_SHORT
    public static func repoFix(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.repoFix) }
    public static var repoFix: String { repoFix(OrbitL10n(.en)) }                                      // WIKI_REPO_FIX
    public static func repoCommitAnchors(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.repoCommitAnchors) }
    public static var repoCommitAnchors: String { repoCommitAnchors(OrbitL10n(.en)) }                  // WIKI_REPO_COMMIT_ANCHORS
    public static func repoPaused(_ detail: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.repoPausedDetail, ["detail": .text(detail)])
    }
    public static func repoFolderHint(_ detail: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let detail, !detail.isEmpty { return l10n.t(OrbitL10n.Wiki.repoFolderHintDetail, ["detail": .text(detail)]) }
        return l10n.t(OrbitL10n.Wiki.repoFolderHint)
    }
}

/// One part of the status line: its words, how it is coloured and marked, and where it leads when it is a
/// link (the web's `WikiStatusPart`).
public struct WikiStatusPart: Equatable, Sendable {
    /// muted: grey; warn: amber, a run that waits; error: red, a run that broke.
    public enum Tone: String, Sendable { case plain, muted, warn, error }
    /// check: a green ✓ after it; dot: a coloured dot before it; spin: a spinner before it on a wide screen.
    public enum Mark: String, Sendable { case none, check, dot, spin }
    /// settings: the space's Wiki settings; run: the run that ended last — its session, or its row on Activity.
    public enum Link: String, Sendable { case none, settings, run }

    public let text: String
    public let tone: Tone
    public let mark: Mark
    public let link: Link
    public let strong: Bool
    /// What a pointer resting on it is told (the folder tier's cost); nil when there is nothing more to say.
    public let hint: String?

    public init(_ text: String, tone: Tone = .plain, mark: Mark = .none, link: Link = .none, strong: Bool = false,
                hint: String? = nil) {
        self.text = text
        self.tone = tone
        self.mark = mark
        self.link = link
        self.strong = strong
        self.hint = hint
    }
}

public enum WikiHealthLogic {
    /// "just now", "4m ago", "2h ago", "1d ago", "3w ago" — the web's `wikiAgo`. A time that cannot be
    /// read, or one a little ahead of this clock, is no time ago at all.
    public static func ago(_ iso: String, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let date = RelativeTime.parse(iso) else { return l10n.t(OrbitL10n.Wiki.agoJustNow) }
        let diff = now.timeIntervalSince(date)
        let minute = 60.0, hour = 3600.0, day = 86_400.0
        if diff < minute { return l10n.t(OrbitL10n.Wiki.agoJustNow) }
        if diff < hour { return l10n.t(OrbitL10n.Wiki.agoMinutes, ["n": .number(Int(diff / minute))]) }
        if diff < day { return l10n.t(OrbitL10n.Wiki.agoHours, ["n": .number(Int(diff / hour))]) }
        if diff < 7 * day { return l10n.t(OrbitL10n.Wiki.agoDays, ["n": .number(Int(diff / day))]) }
        return l10n.t(OrbitL10n.Wiki.agoWeeks, ["n": .number(Int(diff / (7 * day)))])
    }

    /// How old the oldest waiting fact is: hours up to three days, then days — the web's `wikiLag`.
    public static func lag(_ seconds: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let s = max(0, seconds)
        if s < 3600 { return l10n.t(OrbitL10n.Wiki.lagMinutes, ["n": .number(s / 60)]) }
        if s < 3 * 86_400 { return l10n.t(OrbitL10n.Wiki.lagHours, ["n": .number(s / 3600)]) }
        return l10n.t(OrbitL10n.Wiki.lagDays, ["n": .number(s / 86_400)])
    }

    /// The maintenance part of the line in the space's look (contract `maintenance.health.look`) — the
    /// web's `wikiMaintenanceParts`. A look this build does not know draws nothing.
    public static func parts(_ health: WikiMaintenanceHealth, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> [WikiStatusPart] {
        let catchUp = WikiStatusPart(WikiHealthCopy.toCatchUp(health.backlog, l10n: l10n))
        switch health.look {
        case .off:
            return [WikiStatusPart(WikiHealthCopy.maintenanceOff(l10n), tone: .muted),
                    WikiStatusPart(WikiHealthCopy.setUp(l10n), link: .settings)]
        case .running:
            return [WikiStatusPart(WikiHealthCopy.maintainingNow(ago(health.running?.startedAt ?? "", now: now, l10n: l10n), l10n: l10n), mark: .spin),
                    catchUp]
        case .behind:
            var parts = [WikiStatusPart(WikiHealthCopy.maintenanceBehind(l10n), tone: .warn, mark: .dot, strong: true),
                         WikiStatusPart(WikiHealthCopy.behindBy(health.backlog, lag: lag(health.lagSeconds, l10n: l10n), l10n: l10n), tone: .warn)]
            if let lastRunAt = health.lastRunAt { parts.append(WikiStatusPart(WikiHealthCopy.lastRun(ago(lastRunAt, now: now, l10n: l10n), l10n: l10n))) }
            if health.dailyLimitReached {
                parts.append(WikiStatusPart(WikiHealthCopy.dailyLimitReached(l10n)))
            } else if health.held?.reason == .reviewQueueFull {
                parts.append(WikiStatusPart(WikiHealthCopy.reviewQueueFull(l10n)))
            }
            return parts
        case .failing:
            var parts = [WikiStatusPart(WikiHealthCopy.failed(health.consecutiveFailures, l10n: l10n), tone: .error, mark: .dot, strong: true)]
            if let lastOkAt = health.lastOkAt { parts.append(WikiStatusPart(WikiHealthCopy.lastSuccess(ago(lastOkAt, now: now, l10n: l10n), l10n: l10n))) }
            parts.append(catchUp)
            if health.lastRun?.sessionId != nil || health.lastRun?.jobId != nil {
                parts.append(WikiStatusPart(WikiModeCopy.viewRun(l10n), link: .run))
            }
            return parts
        case .ok:
            let lead = health.lastOkAt.map { WikiStatusPart(WikiHealthCopy.maintained(ago($0, now: now, l10n: l10n), l10n: l10n), mark: .check) }
                ?? WikiStatusPart(WikiHealthCopy.maintenanceOn(l10n))
            return [lead, catchUp]
        case .unknown:
            return []
        }
    }

    /// Why the server's runs do not move, while the server executes the account's wiki — the web's
    /// `wikiServerReason`: the first that holds of the worker, the model's configuration, its key and its
    /// reachability, then — while maintenance is on or a read of the repository waits — the runner.
    public static func serverReason(_ health: WikiSpaceHealth, l10n: OrbitL10n = OrbitL10n(.en)) -> WikiStatusPart? {
        guard health.serverExecutes else { return nil }
        let reason = { (text: String, tone: WikiStatusPart.Tone) in WikiStatusPart(text, tone: tone, mark: .dot, strong: true) }
        switch health.systemModel?.state {
        case .workerNotRunning?: return reason(WikiHealthCopy.reasonWorker(l10n), .error)
        case .unconfigured?:     return reason(WikiHealthCopy.reasonUnconfigured(l10n), .error)
        case .authFailed?:       return reason(WikiHealthCopy.reasonKeyRefused(l10n), .error)
        case .down?:             return reason(WikiHealthCopy.reasonUnreachable(l10n), .warn)
        default:                 break
        }
        guard let repo = health.repo, health.maintenance.enabled || repo.pending > 0 else { return nil }
        // The repository part says it already: the latest run read nothing for this very reason (`repoParts`).
        if !repoParts(health, narrow: false, l10n: l10n).isEmpty, repo.reason == repo.look.rawValue { return nil }
        switch repo.look {
        case .runnerOffline: return reason(WikiHealthCopy.reasonRunnerOffline(l10n), .warn)
        case .runnerUpgrade: return reason(WikiHealthCopy.reasonRunnerUpgrade(l10n), .warn)
        default:             return nil
        }
    }

    /// The repository's part of the line (see `WikiHealthCopy.repoFolder`) — the web's `wikiRepoParts`: its words
    /// first, and on a wide screen `Fix in Settings` after them when somebody has to act. Nothing while maintenance
    /// is off, on git, and from a read that names no tier.
    public static func repoParts(_ health: WikiSpaceHealth, narrow: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> [WikiStatusPart] {
        guard health.maintenance.enabled, let repo = health.repo, let tier = repo.tier,
              tier != .git, tier != .unknown else { return [] }
        if tier == .folder {
            return narrow
                ? [WikiStatusPart(WikiHealthCopy.repoFolderShort(l10n), tone: .muted, link: .settings)]
                : [WikiStatusPart(WikiHealthCopy.repoFolder(l10n), tone: .muted, link: .settings,
                                  hint: WikiHealthCopy.repoFolderHint(repo.detail, l10n: l10n))]
        }
        let wrong = tier == .wrongRepository
        let tone: WikiStatusPart.Tone = wrong || WikiRepoTier.reasonNeedsAttention(repo.reason) ? .error : .warn
        let detail = (repo.detail?.isEmpty == false) ? repo.detail : nil
        let said: String
        if narrow {
            said = wrong ? WikiHealthCopy.repoWrongShort(l10n) : WikiHealthCopy.repoPaused(l10n)
        } else if wrong {
            said = detail ?? WikiHealthCopy.repoWrongShort(l10n)
        } else {
            said = detail.map { WikiHealthCopy.repoPaused($0, l10n: l10n) } ?? WikiHealthCopy.repoPaused(l10n)
        }
        let words = WikiStatusPart(said, tone: tone, mark: .dot, strong: true)
        return narrow ? [words] : [words, WikiStatusPart(WikiHealthCopy.repoFix(l10n), link: .settings)]
    }

    /// The status line's whole maintenance part — the web's `wikiStatusParts`: the look's parts, then the server's
    /// reason and the repository's words before their links, and `Fix in Settings` last. `narrow` is a phone's line,
    /// which says the repository's short words.
    public static func parts(_ health: WikiSpaceHealth, now: Date, narrow: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> [WikiStatusPart] {
        let parts = parts(health.maintenance, now: now, l10n: l10n)
        let repo = repoParts(health, narrow: narrow, l10n: l10n)
        let fixText = WikiHealthCopy.repoFix(l10n)
        let said = (serverReason(health, l10n: l10n).map { [$0] } ?? [])
            + repo.filter { $0.link == .none || $0.text != fixText }
        let fix = repo.filter { $0.text == fixText }
        guard let link = parts.firstIndex(where: { $0.link != .none }) else { return parts + said + fix }
        return Array(parts[..<link]) + said + Array(parts[link...]) + fix
    }

    /// The parts as one line of text: `●` before a dot, `✓` after a check, ` · ` between — the web's
    /// `wikiStatusText`, and what VoiceOver reads.
    public static func text(_ parts: [WikiStatusPart]) -> String {
        parts.map { part in
            (part.mark == .dot ? "● " : "") + part.text + (part.mark == .check ? " ✓" : "")
        }
        .joined(separator: " · ")
    }
}
