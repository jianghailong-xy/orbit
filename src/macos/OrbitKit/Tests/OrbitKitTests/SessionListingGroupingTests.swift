import Foundation
import XCTest
@testable import OrbitKit

/// The session list drawn from `GET /sessions/listing` pages (web lib/sessionListing.test.ts).
final class SessionListingGroupingTests: XCTestCase {
    private let placed = "2026-11-20T10:00:00.000Z", spoke = "2026-11-20T11:00:00.000Z"

    private func session(_ id: String, role: SessionProjectMembership.Role? = nil, workspace: String = "here",
                         lifecycle: SessionLifecycleState = .open, approvals: Int = 0,
                         pinnedAt: String? = nil, folder: String? = nil, listedAt: String? = nil) -> Session {
        Session(id: id, title: id, status: .awaitingInput, runState: .awaitingInput, lifecycleState: lifecycle,
                agentId: workspace, assignedRunnerId: nil, pendingApprovals: approvals,
                branch: nil, updatedAt: nil, lastAssistantText: "Last reply", pinnedAt: pinnedAt,
                createdAt: "2026-11-19T00:00:00.000Z", listedAt: listedAt ?? placed, folderId: folder,
                projectMembership: role.map {
                    SessionProjectMembership(projectId: "p1", projectTitle: "Project one", projectStatus: .open, role: $0)
                })
    }

    private func project(_ id: String = "p1", members: Int, coordinator: Session? = nil, placedAt: String? = nil,
                         running: Bool = false, jobs: Bool = false) -> SessionListingEntry {
        .project(SessionListingProject(projectId: id, placedAt: placedAt ?? placed, spokeAt: spoke, memberCount: members,
                                       running: running, jobs: jobs, coordinator: coordinator))
    }

    private func listing(_ pages: [SessionListingPage], view: SessionView = .open, folders: [SessionFolder] = [],
                         projects: [ProjectSummary] = [], folderID: String? = nil,
                         placements: [ProjectPlacement] = [], offline: Bool = false) -> SessionProjectListing {
        SessionProjectGrouping.listing(pages: pages, folders: folders, projects: projects, view: view,
                                       folderID: folderID, workspaceID: "here", placements: placements,
                                       runnerOffline: offline)
    }

    private func listing(_ entries: [SessionListingEntry], view: SessionView = .open, projects: [ProjectSummary] = [],
                         placements: [ProjectPlacement] = [], offline: Bool = false) -> SessionProjectListing {
        listing([SessionListingPage(entries: entries)], view: view, projects: projects, placements: placements,
                offline: offline)
    }

    private func folder(_ id: String, _ name: String, pinnedAt: String? = nil) -> SessionFolder {
        SessionFolder(id: id, workspaceId: "here", name: name, pinnedAt: pinnedAt)
    }

    // MARK: - Project rows

    /// The project that had no row: three sessions completed, its coordinator still Open, so no member
    /// of it is in the page.
    func testACompletedProjectWithAnOpenCoordinatorIsOneRow() throws {
        let coordinator = session("c1", role: .coordinator, pinnedAt: placed, folder: "f1")
        let entries = [project(members: 3, coordinator: coordinator)]
        let out = listing(entries, view: .completed)
        XCTAssertEqual(out.entries.map(\.id), ["p1"])
        let row = try XCTUnwrap(out.projects.first)
        XCTAssertEqual(out.entries, [.project(row)])
        XCTAssertEqual(row.sessionCount, 3, "the entry's count until the placement answers")
        XCTAssertEqual(row.members, [], "an Open coordinator is no member of the Completed list")
        XCTAssertEqual(row.coordinator, coordinator)
        XCTAssertEqual(row.target, .session("c1"))
        XCTAssertEqual(row.title, "Project one")
        XCTAssertEqual([row.listedAt, row.lastTurnAt, row.createdAt, row.folderId, row.pinnedAt],
                       [placed, spoke, coordinator.createdAt, "f1", placed])
        XCTAssertTrue(out.sessions.isEmpty)
        XCTAssertTrue(out.marks.isEmpty)

        let answer = ProjectPlacement(projectId: "p1", coordinator: coordinator, waiting: [], sessionCount: 5)
        let counted = listing(entries, view: .completed, placements: [answer])
        XCTAssertEqual(counted.projects.map(\.sessionCount), [5], "the project's sessions in every workspace")
        // Where its coordinator is listed too, it is a member.
        for view in [SessionView.open, .all] {
            XCTAssertEqual(listing(entries, view: view).projects.first?.members, [coordinator])
        }
    }

    func testAProjectWithNoCoordinatorAndNoLoadedMemberIsStillARow() throws {
        let summary = ProjectSummary(id: "p1", title: "Project summary", buckets: ProjectBuckets(running: 2),
                                     taskCounts: ProjectSidebarTaskCounts(done: 1, failed: 0, total: 3))
        let row = try XCTUnwrap(listing([project(members: 2)], projects: [summary]).projects.first)
        XCTAssertEqual(row.title, "Project summary")
        XCTAssertEqual(row.sessionCount, 2)
        XCTAssertEqual(row.line, SessionLine(text: "No coordinator", tone: .preview))
        XCTAssertEqual(row.target, .project("p1"))
        XCTAssertEqual([row.listedAt, row.lastTurnAt, row.createdAt], [placed, spoke, placed])
        XCTAssertEqual(row.runningCount, 2)
        XCTAssertEqual(row.taskCounts, summary.taskCounts)

        // Not in the sidebar: the title of a membership the placement read brought, wherever it runs.
        let away = session("m1", role: .task, workspace: "elsewhere", approvals: 1)
        let answer = ProjectPlacement(projectId: "p1", coordinator: nil, waiting: [away], sessionCount: 2)
        let named = try XCTUnwrap(listing([project(members: 2)], placements: [answer]).projects.first)
        XCTAssertEqual(named.title, "Project one")
        XCTAssertEqual(named.members, [])
        // Nothing names it at all.
        XCTAssertEqual(listing([project(members: 2)]).projects.first?.title, "Project")
    }

    func testARowReadsTheSessionsWaitingHereAndNamesTheOnesWaitingElsewhere() throws {
        let coordinator = session("c1", role: .coordinator)
        let here = session("m1", role: .task, approvals: 1)
        let away = session("m2", role: .task, workspace: "elsewhere", approvals: 1)
        func row(_ waiting: [Session]) throws -> SessionProjectRow {
            let answer = ProjectPlacement(projectId: "p1", coordinator: coordinator, waiting: waiting, sessionCount: 6)
            return try XCTUnwrap(listing([project(members: 4, coordinator: coordinator)], placements: [answer]).projects.first)
        }
        let local = try row([here])
        XCTAssertEqual(local.members, [coordinator, here])
        XCTAssertEqual(local.indicator, .needsYou)
        XCTAssertEqual(local.target, .session("m1"))
        let remote = try row([away])
        XCTAssertEqual(remote.members, [coordinator])
        XCTAssertNil(remote.indicator)
        XCTAssertEqual(remote.target, .session("m2"))
        // The coordinator itself, as the newer read has it, once.
        let asking = session("c1", role: .coordinator, approvals: 1)
        let own = try row([asking])
        XCTAssertEqual(own.members, [asking])
        XCTAssertEqual(own.indicator, .needsYou)
        XCTAssertEqual(own.target, .session("c1"))
    }

    func testTheEntrySaysWhetherAMemberNotLoadedRuns() {
        for (running, jobs) in [(true, false), (false, true)] {
            let entries = [project(members: 2, running: running, jobs: jobs)]
            XCTAssertEqual(listing(entries).projects.first?.indicator, .running)
            XCTAssertNil(listing(entries, offline: true).projects.first?.indicator)
        }
    }

    func testMembersOfAProjectCoordinatedElsewhereAreTheirOwnMarkedRows() {
        let coordinator = session("c1", role: .coordinator, workspace: "elsewhere")
        let m1 = session("m1", role: .task), m2 = session("m2", role: .task), plain = session("s1")
        let answer = ProjectPlacement(projectId: "p1", coordinator: coordinator, waiting: [], sessionCount: 3)
        for view in [SessionView.open, .completed, .all] {
            let out = listing([.session(m1), .session(plain), .session(m2)], view: view, placements: [answer])
            XCTAssertTrue(out.projects.isEmpty)
            XCTAssertEqual(out.entries, [.session(m1), .session(plain), .session(m2)])
            XCTAssertEqual(out.sessions, [m1, plain, m2])
            let mark = SessionProjectMark(projectId: "p1", title: "Project one", status: .open, taskCounts: nil,
                                          runningCount: 0)
            XCTAssertEqual(out.marks, ["m1": mark, "m2": mark])
        }
    }

    // MARK: - Entries

    func testAnEntryOnTwoPagesIsDrawnOnce() {
        let a = session("a"), b = session("b"), c = session("c")
        let pages = [SessionListingPage(entries: [.session(a), project(members: 2), .session(b)], next: "n"),
                     SessionListingPage(entries: [.session(b), project(members: 2), .session(c)])]
        for view in [SessionView.open, .completed] {
            let out = listing(pages, view: view)
            XCTAssertEqual(out.entries.map(\.id), ["a", "p1", "b", "c"])
            XCTAssertEqual(out.sessions, [a, b, c])
            XCTAssertEqual(out.projects.map(\.id), ["p1"])
        }
    }

    func testAPinMovesARowInOpenAndAllWhileCompletedKeepsTheServersOrder() {
        let pages = [SessionListingPage(entries: [.session(session("b")), .session(session("a"))], next: "n"),
                     SessionListingPage(entries: [
                         .session(session("new", listedAt: "2026-11-20T12:00:00.000Z")),
                         project(members: 1, coordinator: session("c1", role: .coordinator, pinnedAt: placed),
                                 placedAt: "2026-11-01T00:00:00.000Z"),
                     ])]
        // Two at one placement stay as the server sent them.
        XCTAssertEqual(listing(pages).entries.map(\.id), ["p1", "new", "b", "a"])
        XCTAssertEqual(listing(pages, view: .all).entries.map(\.id), ["p1", "new", "b", "a"])
        XCTAssertEqual(listing(pages, view: .completed).entries.map(\.id), ["b", "a", "new", "p1"])
    }

    // MARK: - Folder rows

    func testFolderRowsAreTheServersTalliesWithNoSessionLoaded() {
        let folders = [folder("f10", "Sprint 10"), folder("f2", "Sprint 2"), folder("new", "Made since"),
                       folder("pin", "Zed", pinnedAt: placed)]
        let preview = SessionFolderPreview(title: "Newest", timestamp: placed)
        let pages = [SessionListingPage(folders: [
            SessionListingFolder(folderId: "f2", rowCount: 70, needsYou: 2, running: true, preview: preview),
            SessionListingFolder(folderId: "f10", rowCount: 45, jobs: true),
            SessionListingFolder(folderId: "pin", rowCount: 1),
            SessionListingFolder(folderId: "deleted", rowCount: 9),
        ], entries: []), SessionListingPage(entries: [])]

        let open = listing(pages, folders: folders)
        XCTAssertEqual(open.folders.map(\.id), ["pin", "new", "f2", "f10"])
        XCTAssertEqual(open.folders.map(\.sessionCount), [1, 0, 70, 45])
        XCTAssertEqual(open.folders.map(\.status), [.idle, .idle, .needsYou(2), .running])
        XCTAssertEqual(open.folders.map(\.preview), [nil, nil, preview, nil])
        XCTAssertEqual(listing(pages, view: .all, folders: folders).folders, open.folders)
        XCTAssertEqual(listing(pages, view: .completed, folders: folders).folders.map(\.id), ["pin", "f2", "f10"])
        XCTAssertTrue(listing(pages, folders: folders, folderID: "f2").folders.isEmpty)
        XCTAssertEqual(listing(pages, folders: folders, offline: true).folders.map(\.status),
                       [.idle, .idle, .needsYou(2), .idle])
    }

    func testAFolderWaitsAndQueuesAsTheServerSays() {
        let folders = ["a", "b", "c", "d"].map { folder($0, $0) }
        let pages = [SessionListingPage(folders: [
            SessionListingFolder(folderId: "a", rowCount: 3, waiting: true, queued: true, waitingCount: 3),
            // A server before the count.
            SessionListingFolder(folderId: "b", rowCount: 3, waiting: true),
            SessionListingFolder(folderId: "c", rowCount: 3, running: true, waiting: true),
            SessionListingFolder(folderId: "d", rowCount: 3, running: true, waiting: true, waitingCount: 0),
        ], entries: [])]
        let rows = listing(pages, folders: folders).folders
        XCTAssertEqual(rows.map(\.waiting), [3, 1, 0, 0])
        XCTAssertEqual(rows.map(\.queued), [true, false, false, false])
        let offline = listing(pages, folders: folders, offline: true).folders
        XCTAssertEqual(offline.map(\.waiting), [0, 0, 0, 0])
        XCTAssertFalse(offline.contains(where: \.queued))
    }

    func testAFolderRunsWhileAProjectTheServerFilesInItIsLanding() {
        let at = ISO8601DateFormatter().string(from: Date())
        let job = ProjectIntegrationInFlight(state: "RUNNING", startedAt: at, kind: "LANDING_STEP_SHELL",
                                             phase: "FETCH", heartbeatAt: at, liveness: "LIVE")
        let landing = ProjectSummary(id: "p1", title: "Project one",
                                     integration: ProjectListIntegration(line: .projectBranch, ref: "project/one",
                                                                         activeJobCount: 1, inFlight: job))
        let folders = ["a", "b"].map { folder($0, $0) }
        let pages = [SessionListingPage(folders: [
            SessionListingFolder(folderId: "a", rowCount: 1, projectIds: ["p1"]),
            // A server before the field.
            SessionListingFolder(folderId: "b", rowCount: 1),
        ], entries: [])]
        XCTAssertEqual(listing(pages, view: .all, folders: folders, projects: [landing]).folders.map(\.status),
                       [.running, .idle])
        XCTAssertEqual(listing(pages, view: .all, folders: folders, projects: [landing], offline: true).folders.map(\.status),
                       [.idle, .idle])
    }

    // MARK: - The shared fixture

    private struct Fixture: Decodable {
        struct Row: Decodable {
            let id: String
            let workspace, lifecycle, folder, project, role, activity: String?
            let pinnedAt, listedAt, createdAt, lastTurnAt, completedAt, archivedAt: String?
        }
        struct Folder: Decodable { let id, name: String }
        struct Entry: Decodable {
            let kind, id: String
            let coordinator, placedAt, spokeAt: String?
            let memberCount: Int?
            let running, jobs: Bool?
        }
        struct Expected: Decodable {
            let folders: [SessionListingFolder]?
            let entries: [Entry]
        }
        struct Read: Decodable {
            let view: String
            let folderId: String?
            let expected: Expected
        }
        struct Case: Decodable {
            let name: String
            let folders: [Folder]
            let sessions: [Row]
            let reads: [Read]
        }
        let defaultCreatedAt: String
        let cases: [Case]
    }

    private func fixture() throws -> (Fixture, rows: [String: Any]) {
        var dir = URL(fileURLWithPath: #filePath)
        for _ in 0..<12 {
            dir.deleteLastPathComponent()
            guard let data = try? Data(contentsOf: dir.appendingPathComponent("contracts/session-listing.fixtures.json"))
            else { continue }
            let raw = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            return (try JSONDecoder().decode(Fixture.self, from: data), try XCTUnwrap(raw["rows"] as? [String: Any]))
        }
        throw CocoaError(.fileNoSuchFile)
    }

    private struct Shape: Equatable {
        let id: String
        var coordinator, listedAt, lastTurnAt, mark: String?
        var pinned = false, needsYou = false, running = false
    }

    private func shape(_ out: SessionProjectListing) -> [Shape] {
        out.entries.map { entry in
            switch entry {
            case .session(let session):
                return Shape(id: session.id, mark: out.marks[session.id]?.projectId, pinned: session.pinnedAt != nil)
            case .project(let row):
                return Shape(id: row.id, coordinator: row.coordinator?.id, listedAt: row.listedAt,
                             lastTurnAt: row.lastTurnAt, pinned: row.pinnedAt != nil, needsYou: row.needsYou,
                             running: row.running)
            }
        }
    }

    /// Every read of contracts/session-listing.fixtures.json draws the same folder rows and entries from
    /// the server's answer, on one page or cut into many, as from the same sessions read whole.
    func testPagesDrawTheListReadWhole() throws {
        let (fixture, activities) = try fixture()
        for c in fixture.cases {
            let all = try c.sessions.map { s -> Session in
                var json = try XCTUnwrap(activities[s.activity ?? "none"] as? [String: Any])
                json["id"] = s.id
                json["title"] = s.id
                json["agentId"] = s.workspace ?? "here"
                json["lifecycleState"] = s.lifecycle == "completed" ? "COMPLETED" : "OPEN"
                json["folderId"] = s.folder
                json["pinnedAt"] = s.pinnedAt
                json["listedAt"] = s.listedAt
                json["lastTurnAt"] = s.lastTurnAt
                json["createdAt"] = s.createdAt ?? fixture.defaultCreatedAt
                json["completedAt"] = s.lifecycle == "completed" ? s.completedAt ?? s.archivedAt ?? s.listedAt : nil
                json["projectMembership"] = s.project.map {
                    ["projectId": $0, "projectTitle": $0, "projectStatus": "OPEN", "role": s.role ?? "TASK"]
                }
                return try JSONDecoder().decode(Session.self, from: JSONSerialization.data(withJSONObject: json))
            }
            let byID = Dictionary(uniqueKeysWithValues: all.map { ($0.id, $0) })
            let coordinators = all.filter { $0.projectMembership?.role == .coordinator }
            let folders = c.folders.map { folder($0.id, $0.name) }
            for read in c.reads {
                let view = try XCTUnwrap(SessionView(rawValue: read.view))
                let listed = all.filter { view == .all || $0.effectiveLifecycleState == view.lifecycleState }
                let waiting = listed.filter { ($0.pendingApprovals ?? 0) > 0 }
                let placements = Set(all.compactMap { $0.projectMembership?.projectId }).map { id in
                    ProjectPlacement(projectId: id,
                                     coordinator: coordinators.first { $0.projectMembership?.projectId == id },
                                     waiting: waiting.filter { $0.projectMembership?.projectId == id }, sessionCount: 1)
                }
                let instant = { (iso: String?) in iso.flatMap(RelativeTime.parse) ?? .distantPast }
                let here = listed.filter { $0.agentId == "here" }.sorted {
                    let a = instant($0.completedAt), b = instant($1.completedAt)
                    if view == .completed, a != b { return a > b }
                    let c = instant($0.createdAt), d = instant($1.createdAt)
                    return c == d ? $0.id < $1.id : c > d
                }
                let whole = SessionProjectGrouping.listing(here, folders: folders, projects: [], view: view, byTag: false,
                                                           folderID: read.folderId, workspaceID: "here",
                                                           coordinators: coordinators, contentSessions: waiting)
                let entries = read.expected.entries.map { e -> SessionListingEntry in
                    guard e.kind == "project" else { return .session(byID[e.id]!) }
                    return .project(SessionListingProject(
                        projectId: e.id, placedAt: e.placedAt!, spokeAt: e.spokeAt!, memberCount: e.memberCount!,
                        running: e.running!, jobs: e.jobs!, coordinator: e.coordinator.map { byID[$0]! }))
                }
                for size in [40, 1] {
                    let label = "\(c.name), \(read.view) \(read.folderId ?? ""), \(size) a page"
                    let pages = stride(from: 0, to: max(entries.count, 1), by: size).map { start in
                        SessionListingPage(folders: start == 0 ? read.expected.folders : nil,
                                           entries: Array(entries[start..<min(start + size, entries.count)]))
                    }
                    let paged = listing(pages, view: view, folders: folders, folderID: read.folderId,
                                        placements: placements)
                    XCTAssertEqual(paged.folders, whole.folders, label)
                    if view == .completed {
                        XCTAssertEqual(shape(paged), shape(whole), label)
                    } else {
                        // Open and All are cut into sections, each sorted on its own, so the flat order is
                        // only the same up to ties.
                        XCTAssertEqual(shape(paged).sorted { $0.id < $1.id }, shape(whole).sorted { $0.id < $1.id }, label)
                    }
                }
            }
        }
    }
}
