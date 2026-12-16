import Foundation

/// One recency section of a project's sessions page: its member sessions.
///
/// The merges into main the project has made are not on this timeline any more: they are rows of the
/// project's Landings window, which the page's Landings row opens (owner 2026-10-27, contract §2.9
/// LS6 and §3.6, revision 28).
public struct ProjectTimelineSection: Identifiable, Equatable, Sendable {
    public let title: String
    public let sessions: [Session]
    public var id: String { title }

    public init(title: String, sessions: [Session]) {
        self.title = title
        self.sessions = sessions
    }
}

public enum ProjectTimeline {
    /// The buckets and their titles are `SessionTimeGrouping`'s, without a Pinned section: the
    /// project's page has none. Each session is placed and ordered by `listedAt` (`createdAt` when
    /// null), then `createdAt`, then id, as its row's time reads (contracts/session-list-order.fixtures.json).
    public static func sections(sessions: [Session], now: Date = Date(),
                                calendar: Calendar = .current) -> [ProjectTimelineSection] {
        let titles = SessionTimeGrouping.bucketTitles
        let cuts = SessionTimeGrouping.DayCuts(now: now, calendar: calendar)
        var buckets: [[Session]] = Array(repeating: [], count: titles.count)
        for session in SessionFilter.listedOrder(sessions) {
            buckets[SessionTimeGrouping.bucketIndex(at: session.listedAt ?? session.createdAt,
                                                    cuts: cuts)].append(session)
        }
        return buckets.enumerated().compactMap { index, sessions in
            sessions.isEmpty ? nil : ProjectTimelineSection(title: titles[index], sessions: sessions)
        }
    }
}
