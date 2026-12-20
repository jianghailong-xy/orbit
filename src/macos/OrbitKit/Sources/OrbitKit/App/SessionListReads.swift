import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// How much of an unversioned session list (Completed, Trash, All) one read asks for, and how its
/// poll paces itself. The server builds those lists whole on every read, with no version to answer
/// an unchanged one from: on 2026-12-13 one Mac asked for the whole Completed list — some 14,000
/// sessions, 55–75 s to build — about 1,700 times an hour, and the stacked reads used up the
/// apiserver's database pool.
public enum SessionListPage {
    /// A workspace list's page, and what scrolling to its end adds to it: web's `SESSION_PAGE_SIZE`.
    public static let size = 40
    /// The Completed sessions a scheduled chat's history reads: web's `SCHEDULED_CHAT_HISTORY_COMPLETED`.
    public static let scheduledHistory = 100
    /// A project's own Completed members. The web reads them unbounded; a project's few hundred rows
    /// at most are kept whole while one read can still never be the account's whole history.
    public static let projectCap = 500
    /// How a Completed / Trash / All page polls while the control stream is down: 15 s, 30, 60, then
    /// every 120 s — four reads in five minutes, after the page's own first one.
    public static let streamDown = PollSchedule.StreamDownBackoff(first: 15, cap: 120)
    /// How long a read that timed out keeps the identical read from going out again.
    public static let timeoutCooldown: TimeInterval = 60
}

/// One read of a list at a time, per key: a read asked for while the same one is on the wire waits
/// for that one's answer instead of sending another. A read that timed out keeps the identical
/// read from going out again for `cooldown` (it throws ``CoolingDown`` instead): a server that took
/// longer than the client would wait is not helped by being asked again at once.
@MainActor
public final class SingleFlightRead<Key: Hashable, Value: Sendable> {
    /// The identical read timed out moments ago; it may go out again at `until`.
    public struct CoolingDown: Error, Equatable {
        public let until: Date
    }

    private var running: [Key: Task<Value, Error>] = [:]
    private var coolUntil: [Key: Date] = [:]
    private let cooldown: TimeInterval
    private let now: () -> Date

    public init(cooldown: TimeInterval = SessionListPage.timeoutCooldown, now: @escaping () -> Date = Date.init) {
        self.cooldown = cooldown
        self.now = now
    }

    /// Whether the read for `key` is on the wire.
    public func isInFlight(_ key: Key) -> Bool { running[key] != nil }

    public func read(_ key: Key, _ body: @escaping () async throws -> Value) async throws -> Value {
        if let task = running[key] { return try await task.value }
        if let until = coolUntil[key] {
            guard now() >= until else { throw CoolingDown(until: until) }
            coolUntil[key] = nil
        }
        let task = Task { try await body() }
        running[key] = task
        do {
            let value = try await task.value
            running[key] = nil
            return value
        } catch {
            running[key] = nil
            if Self.isTimeout(error) { coolUntil[key] = now().addingTimeInterval(cooldown) }
            throw error
        }
    }

    /// The client gave up waiting for the answer.
    public static func isTimeout(_ error: Error) -> Bool {
        (error as? URLError)?.code == .timedOut
    }
}

/// One project's answer in `GET /sessions/project-placement`: what a workspace list places that
/// project's row with — the web's `ProjectPlacement` (lib/queries.ts, `useSessionProjectData`).
///
/// A workspace list read a page at a time no longer holds the account's whole Completed list, so it
/// cannot find there the coordinator of a project whose members it shows when that coordinator runs
/// in another workspace — which decides whether the project is a row here or its members are rows of
/// their own. This read brings exactly those: each named project's coordinator, Open or Completed,
/// and its members waiting on the owner. It is bounded by the projects the page names.
public struct ProjectPlacement: Decodable, Equatable, Sendable {
    public let projectId: String
    /// Open or Completed, wherever it runs; nil for a project with none (or one in Trash).
    public let coordinator: Session?
    /// The project's sessions in the list's view that are waiting on the owner, in any workspace.
    public let waiting: [Session]
    /// How many sessions the project has in the list's view, in any workspace, its coordinator counted.
    public let sessionCount: Int

    public init(projectId: String, coordinator: Session?, waiting: [Session], sessionCount: Int) {
        self.projectId = projectId
        self.coordinator = coordinator
        self.waiting = waiting
        self.sessionCount = sessionCount
    }

    /// The projects a list shows, by id: the ones its rows are members of, sorted. A Trash list places
    /// none (web `sessionProjectIds`).
    public static func projectIds(in sessions: [Session], view: SessionView) -> [String] {
        guard view != .trash else { return [] }
        return Array(Set(sessions.compactMap { $0.projectMembership?.projectId })).sorted()
    }

    /// The projects listing entries show, by id and sorted: each project entry's, and the ones the
    /// session entries are members of. The listing has no Trash view to leave out.
    public static func projectIds(in entries: [SessionListingEntry]) -> [String] {
        Array(Set(entries.compactMap { entry in
            switch entry {
            case .session(let session): return session.projectMembership?.projectId
            case .project(let project): return project.projectId
            }
        })).sorted()
    }

    /// The rows the answers bring for the list's project grouping: coordinators, then waiting members.
    public static func sessions(_ answers: [ProjectPlacement]) -> [Session] {
        answers.compactMap(\.coordinator) + answers.flatMap(\.waiting)
    }
}
