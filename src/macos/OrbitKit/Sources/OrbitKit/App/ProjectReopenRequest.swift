import Foundation

/// The PROJECT_REOPEN owner request on the Apple clients (docs/project-reopen-request-design.md §6): an agent asking the
/// owner to reopen a settled project. The words of its card and the rules over its payload, with no view in them.
/// Web parity: the card the web draws from the same fields.
public enum ProjectReopenCopy {
    /// The card's words in one UI language, read from the shared catalog (`projects.reopen…` and the
    /// owner-request words in `sessions.*`); the static members below are the English ones.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public func title(_ projectTitle: String) -> String {
            l10n.t(OrbitL10n.Projects.reopenHeading, ["title": .text(projectTitle)])
        }
        public var whyLabel: String { l10n.t(OrbitL10n.Projects.landingChangeWhy) }
        public var plannedWorkLabel: String { l10n.t(OrbitL10n.Projects.reopenPlannedWork) }
        public func agentSays(_ why: String) -> String {
            l10n.t(OrbitL10n.Sessions.approvalSettingsAgentSays, ["why": .text(why)])
        }
        public var reopen: String { l10n.t(OrbitL10n.Sessions.ownerRequestReopen) }
        public var chat: String { l10n.t(OrbitL10n.Sessions.approvalChatEmoji) }
        public var declinePlaceholder: String { l10n.t(OrbitL10n.Sessions.approvalSettingsDeclinePlaceholder) }
        public var decline: String { l10n.t(OrbitL10n.Sessions.ownerRequestDecline) }
        public var keep: String { l10n.t(OrbitL10n.Sessions.ownerRequestKeepIt) }
        public var projectPageRow: String { l10n.t(OrbitL10n.Projects.reopenRowTitle) }
        public var declined: String { l10n.t(OrbitL10n.Sessions.ownerRequestDeclined) }
        public var openProject: String { l10n.t(OrbitL10n.Sessions.consoleOpenProject) }
        public var foot: String { l10n.t(OrbitL10n.Projects.reopenFoot) }
    }

    private static let en = Words(OrbitL10n(.en))

    public static func title(_ projectTitle: String) -> String { en.title(projectTitle) }
    public static var whyLabel: String { en.whyLabel }
    public static var plannedWorkLabel: String { en.plannedWorkLabel }
    public static func agentSays(_ why: String) -> String { en.agentSays(why) }
    public static var reopen: String { en.reopen }
    public static var chat: String { en.chat }
    public static var declinePlaceholder: String { en.declinePlaceholder }
    public static var decline: String { en.decline }
    public static var keep: String { en.keep }
    public static var projectPageRow: String { en.projectPageRow }
    public static var declined: String { en.declined }
    public static var openProject: String { en.openProject }
    public static var foot: String { en.foot }

    /// "↺ Reopened “Share to Orbit” · Nov 23 14:02", as the web folds an answered card.
    public static func reopenedLine(_ request: OwnerRequest, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "↺ " + reopened(request, l10n: l10n)
    }

    /// An answered card's one line on a phone, after its icon: the project, and how it was answered.
    /// "Reopened “Share to Orbit” · Nov 23 14:02" / "Reopen project “Share to Orbit”? · Declined: “Not now”".
    public static func phoneLine(_ request: OwnerRequest, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        request.state == .done ? reopened(request, l10n: l10n)
            : "\(OwnerRequests.displayTitle(request, l10n: l10n)) · \(outcomeLine(request, l10n: l10n))"
    }

    /// The server writes the project's title into the request's own (`Reopen project “<title>”?`).
    private static func reopened(_ request: OwnerRequest, l10n: OrbitL10n) -> String {
        var title = request.title
        if title.hasPrefix("Reopen project “"), title.hasSuffix("”?") {
            title = String(title.dropFirst("Reopen project “".count).dropLast(2))
        }
        guard let at = request.resolvedAt, let date = RelativeTime.parse(at) else {
            return l10n.t(OrbitL10n.Projects.reopenReopened, ["title": .text(title)])
        }
        return l10n.t(OrbitL10n.Projects.reopenReopenedAt, ["title": .text(title), "time": .text(when(date, l10n))])
    }

    /// "Done since Nov 18" / "Cancelled since Nov 18".
    public static func settledLine(status: String?, settledAt: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let cancelled = status == "CANCELLED"
        guard let settledAt, let date = RelativeTime.parse(settledAt) else {
            return l10n.t(cancelled ? OrbitL10n.Common.statusCancelled : OrbitL10n.Common.statusDone)
        }
        return l10n.t(cancelled ? OrbitL10n.Projects.reopenCancelledSince : OrbitL10n.Projects.reopenDoneSince,
                      ["date": .text(monthDay(date, l10n))])
    }

    /// "Asked by <session>" outside that session; nil when no title is known.
    public static func askedBy(_ title: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let title, !title.isEmpty else { return nil }
        return l10n.t(OrbitL10n.Projects.reopenAskedByPlain, ["title": .text(title)])
    }

    /// "Also asked by A, B" for the askers after the first; nil for a lone asker.
    public static func alsoAskedBy(_ titles: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        titles.isEmpty ? nil : l10n.t(OrbitL10n.Projects.reopenAlsoAskedBy, [
            "titles": .text(titles.joined(separator: l10n.t(OrbitL10n.Sessions.ownerRequestListSeparator))),
        ])
    }

    /// The collapsed line once answered: "Reopened · Nov 23 14:02" or "Declined: <reason>".
    public static func outcomeLine(_ request: OwnerRequest, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch request.state {
        case .declined:
            let note = request.resolutionNote?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return note.isEmpty ? Words(l10n).declined
                : l10n.t(OrbitL10n.Sessions.ownerRequestDeclinedNote, ["note": .text(note)])
        case .done:
            guard let at = request.resolvedAt, let date = RelativeTime.parse(at) else {
                return l10n.t(OrbitL10n.Projects.reopenOutcomeReopened)
            }
            return l10n.t(OrbitL10n.Projects.reopenOutcomeReopenedAt,
                          ["time": .text(when(date, l10n))])
        case .expired: return l10n.t(OrbitL10n.Sessions.ownerRequestExpiredUnanswered)
        case .withdrawn:
            let note = request.resolutionNote?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return note.isEmpty ? l10n.t(OrbitL10n.Sessions.ownerRequestWithdrawn)
                : l10n.t(OrbitL10n.Sessions.ownerRequestWithdrawnNote, ["note": .text(note)])
        case .pending: return ""
        }
    }

    /// "Nov 23 14:02": when a card was answered.
    static func when(_ date: Date, _ l10n: OrbitL10n) -> String { "\(monthDay(date, l10n)) \(clock(date, l10n))" }
    private static func monthDay(_ date: Date, _ l10n: OrbitL10n) -> String {
        l10n.formatDate(date, template: "MMMd")
    }
    private static func clock(_ date: Date, _ l10n: OrbitL10n) -> String {
        l10n.formatDate(date, template: "Hm")
    }
}

/// What a PROJECT_REOPEN request's payload holds: `{projectId, statusAtAsk, settledAt, plannedWork, askers}`.
public struct ProjectReopenFacts: Equatable, Sendable {
    public struct Asker: Equatable, Sendable {
        public let sessionId: String
        public let title: String?
    }
    public let projectId: String
    public let statusAtAsk: String?
    public let settledAt: String?
    public let plannedWork: String
    public let askers: [Asker]

    /// Nil for a request that is not a PROJECT_REOPEN or whose payload names no project.
    public init?(_ request: OwnerRequest) {
        guard request.kind == .projectReopen, let payload = request.payload,
              let projectId = payload["projectId"]?.stringValue ?? request.projectId else { return nil }
        self.projectId = projectId
        statusAtAsk = payload["statusAtAsk"]?.stringValue
        settledAt = payload["settledAt"]?.stringValue
        plannedWork = payload["plannedWork"]?.stringValue ?? ""
        if case .array(let rows)? = payload["askers"] {
            askers = rows.compactMap { row in
                row["sessionId"]?.stringValue.map { Asker(sessionId: $0, title: row["title"]?.stringValue) }
            }
        } else {
            askers = []
        }
    }

    /// The titles of the askers after the one whose card this is.
    public func otherAskerTitles(besides sessionId: String) -> [String] {
        askers.filter { $0.sessionId != sessionId }.compactMap { $0.title }.filter { !$0.isEmpty }
    }
}

extension OwnerRequests {
    /// The pending PROJECT_REOPEN requests of one project, newest first: what its page draws as its row.
    public static func pendingReopens(_ requests: [OwnerRequest], projectID: String) -> [OwnerRequest] {
        let key = PublicID.storageKey(projectID)
        return requests.filter {
            $0.kind == .projectReopen && $0.state == .pending
                && ProjectReopenFacts($0).map { PublicID.storageKey($0.projectId) == key } == true
        }
    }
}
