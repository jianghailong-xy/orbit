#if os(iOS)
import Network
import OrbitKit
import SwiftUI
import UIKit
import XCTest
@testable import Orbit

/// The iPad's right-hand project column (docs/mocks/ipad-right-sidebar, option A) in the real `MainView` over a stub
/// server: the session list, the conversation and the docked column, on the coordinator and on a member, light and
/// dark; a plain session open; the column floating in portrait; and the docked Task sidebar. Each picture is an
/// attachment, and a PNG in `IPAD_COLUMN_SHOTS_DIR` when set.
@MainActor
final class IPadProjectColumnShotsTests: XCTestCase {
    private static let projectID = "ipc-shots-project"
    private static let projectTitle = "Cloud runner microVMs: build the VM runner and pilot it"
    private static let coordinatorID = "ipc-shots-coordinator"
    private static let plainID = "ipc-shots-plain"
    /// The second member: finished, so its row carries no live mark.
    private static let memberID = "ipc-shots-m1"

    private struct Member {
        let title: String
        let line: String
        let minutesAgo: Double
        /// The three-state fixture's payload: 4 idle, 2 running, 16 waiting on an approval.
        var state = 4
    }

    private static let members: [Member] = [
        .init(title: "Task: Early-stop case: fix the guest kernel panic in switch_root on the second boot",
              line: "Early-stop passed 3x with no panic; boot, clock next", minutesAgo: 30, state: 2),
        .init(title: "Task: Clock case: rerun test-init.py clock alone on KVM, record host load",
              line: "Clock case passed twice alone on KVM (0.47 ms)", minutesAgo: 40),
        .init(title: "Task: VM runner: fix the socket reply-file test race",
              line: "Fixed reply-file test race; runner, 86 pg specs pass", minutesAgo: 240, state: 16),
        .init(title: "Task: VM runner: merge main 47a045e981 into the project branch",
              line: "Merge of main 47a045e981 is ready to land", minutesAgo: 420),
        .init(title: "Task: VM runner: merge main and rerun the four shards",
              line: "All 4 shards passed: 85 managed-runner specs", minutesAgo: 780),
        .init(title: "Task: VM runner: merge main 7b8090f069",
              line: "Merged main 7b8090f069 cleanly; all checks pass", minutesAgo: 1500),
        .init(title: "Task: VM runner: re-run the six runner-go suites",
              line: "runner-go run 2 clean: 5,535 passed, 0 failed", minutesAgo: 1560),
        .init(title: "Task: VM runner: snapshot and restore a paused guest without losing its clock",
              line: "Restore keeps the guest clock within bounds", minutesAgo: 1620),
        .init(title: "Task: VM runner: cap memory per microVM",
              line: "Limit applied at boot; two specs added", minutesAgo: 1680),
    ] + (0..<40).map {
        .init(title: "Task: VM runner: pilot run \($0 + 1) on the shared host",
              line: "Pilot run finished", minutesAgo: 3000 + Double($0) * 60)
    }

    // MARK: the stub server's answers

    private func session(_ id: String, _ title: String, line: String, minutesAgo: Double, state: Int = 4,
                         role: String? = nil) throws -> [String: Any] {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let url = root.appendingPathComponent("scripts/acceptance/session-three-state-check/fixture.json")
        let rows = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
        var row = try XCTUnwrap(rows[state]["payload"] as? [String: Any])
        let at = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-minutesAgo * 60))
        row["id"] = id
        row["title"] = title
        row["agentId"] = "ws1"
        row["engine"] = "claude"
        row["lastAssistantText"] = line
        for key in ["createdAt", "updatedAt", "lastTurnAt"] { row[key] = at }
        if let role {
            if role == "COORDINATOR" { row["projectId"] = Self.projectID }
            row["projectMembership"] = ["projectId": Self.projectID, "projectTitle": Self.projectTitle,
                                        "projectStatus": "OPEN", "role": role]
            if role == "TASK" { row["taskId"] = "ipc-shots-task-\(id)" }
        }
        return row
    }

    private func routes() throws -> [String: Data] {
        let now = ISO8601DateFormatter().string(from: Date())
        var sessions = [
            try session(Self.coordinatorID, Self.projectTitle, line: "Confirmed clock evidence rev 2; early-stop panic still open",
                        minutesAgo: 40, role: "COORDINATOR"),
            try session(Self.plainID, "Permanent multi-computer setup for the lab", line: "Both machines are enrolled",
                        minutesAgo: 13),
            try session("ipc-shots-plain-2", "Previews that work for apps", line: "Apps code hit main; sync task next",
                        minutesAgo: 60),
        ]
        for (index, member) in Self.members.enumerated() {
            sessions.append(try session("ipc-shots-m\(index)", member.title, line: member.line,
                                        minutesAgo: member.minutesAgo, state: member.state, role: "TASK"))
        }
        let project: [String: Any] = [
            "id": Self.projectID, "title": Self.projectTitle, "status": "OPEN", "createdAt": now, "updatedAt": now,
            "startedAt": now, "coordinatorWorkspaceId": "ws1", "_count": ["tasks": 56],
            "taskCounts": ["done": 45, "failed": 1, "total": 56], "buckets": ["done": 45, "failed": 1, "ready": 10],
        ]
        let task: [String: Any] = [
            "id": "ipc-shots-task-\(Self.memberID)", "title": "Clock case: rerun test-init.py clock alone on KVM, record host load",
            "status": "OPEN", "createdAt": now, "updatedAt": now, "projectId": Self.projectID,
            "description": "Run the clock case alone on a KVM host and record the host's load before each run.",
            "acceptanceCriteria": "Two runs with the drift under 10 ms, each with its host load.",
        ]
        let events = #"{"events":[{"seq":1,"type":"user","turnId":"t0","payload":{"text":"Where does the clock case stand?"}},{"seq":2,"type":"assistant","turnId":"t0","payload":{"text":"The clock case ran alone on a KVM host, with its load recorded before each run. The furthest drift was 0.47 ms, well under the 10 ms bound."}}],"hasMore":false}"#
        var routes = [
            "/api/agents": Data(#"[{"id":"ws1","name":"orbit-ws01","runnerId":"r1"}]"#.utf8),
            "/api/sessions": try JSONSerialization.data(withJSONObject: sessions),
            "/api/session-folders": Data("[]".utf8),
            "/api/projects": try JSONSerialization.data(withJSONObject: [project]),
            "/api/projects/sidebar": try JSONSerialization.data(withJSONObject: [project]),
            "/api/tasks/ipc-shots-task-\(Self.memberID)": try JSONSerialization.data(withJSONObject: task),
        ]
        for row in sessions {
            let id = try XCTUnwrap(row["id"] as? String)
            routes["/api/sessions/\(id)"] = try JSONSerialization.data(withJSONObject: row)
            routes["/api/sessions/\(id)/events/page"] = Data(events.utf8)
        }
        return routes
    }

    // MARK: the shots

    private func pump(_ seconds: Double) async throws { try await Task.sleep(nanoseconds: UInt64(seconds * 1e9)) }

    /// Turns the scene, and sizes the window to that orientation: an iPad in windowed-apps mode refuses the turn, and
    /// the window then lays out at the turned size over the unturned scene.
    private func turn(_ scene: UIWindowScene, _ window: UIWindow, _ orientation: UIInterfaceOrientationMask) async throws {
        scene.requestGeometryUpdate(.iOS(interfaceOrientations: orientation)) { print("scene not turned: \($0.localizedDescription)") }
        try await pump(1.5)
        let size = scene.coordinateSpace.bounds.size
        let (short, long) = (min(size.width, size.height), max(size.width, size.height))
        window.frame = CGRect(origin: .zero, size: orientation == .portrait
            ? CGSize(width: short, height: long) : CGSize(width: long, height: short))
        try await pump(0.5)
    }

    private func split(in controller: UIViewController?) -> UISplitViewController? {
        (controller as? UISplitViewController) ?? controller?.children.lazy.compactMap { self.split(in: $0) }.first
    }

    private func save(_ window: UIWindow, _ name: String) throws {
        let image = UIGraphicsImageRenderer(size: window.bounds.size).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["IPAD_COLUMN_SHOTS_DIR"], let png = image.pngData() {
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
        }
    }

    func testProjectColumn() async throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "The column is an iPad layout.")
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        // Mid-afternoon wherever the test runs, so the members fall on today and yesterday.
        let zone = NSTimeZone.default
        let hour = Calendar(identifier: .gregorian).dateComponents(in: .gmt, from: Date()).hour ?? 0
        let offset = 16 - hour
        NSTimeZone.default = try XCTUnwrap(TimeZone(secondsFromGMT: (offset > 12 ? offset - 24 : offset) * 3600))
        let stub = try ColumnStubServer(routes: try routes())
        let folded = UserDefaults.standard.object(forKey: "orbit.projectColumnFolded")
        let sidebar = UserDefaults.standard.object(forKey: "shell.sidebarVisible")
        let app = AppModel()
        app.configureForShots(try await stub.start())
        app.selectedSection = .agents
        app.selectedAgentID = "ws1"
        let window = UIWindow(windowScene: scene)
        defer {
            window.isHidden = true
            stub.stop()
            NSTimeZone.default = zone
            UserDefaults.standard.set(folded, forKey: "orbit.projectColumnFolded")
            UserDefaults.standard.set(sidebar, forKey: "shell.sidebarVisible")
        }
        try await turn(scene, window, .landscapeRight)
        window.rootViewController = UIHostingController(rootView: MainView().environment(app))
        window.overrideUserInterfaceStyle = .light
        window.makeKeyAndVisible()
        for _ in 0..<60 where app.sessions.isEmpty { try await pump(0.25) }
        XCTAssertEqual(app.sessions.count, Self.members.count + 3)
        // The sidebar folded, as in the design: open, it leaves the column no room to dock in.
        try XCTUnwrap(split(in: window.rootViewController)).hide(.primary)
        try await pump(1)

        app.openProjectSessions(Self.projectID, inColumn: true)
        for _ in 0..<40 where app.projectSessionCount(Self.projectID) == nil { try await pump(0.25) }
        try await pump(1.5)
        XCTAssertEqual(app.selectedAgentSessionID, Self.coordinatorID)
        XCTAssertTrue(app.isIPadProjectColumnShowing(Self.projectID), "docked beside the conversation")
        XCTAssertFalse(app.iPadProjectColumnVisibility.overlay)
        XCTAssertEqual(app.projectSessionCount(Self.projectID), 50)
        try save(window, "coordinator-light")
        window.overrideUserInterfaceStyle = .dark
        try await pump(1)
        try save(window, "coordinator-dark")

        app.openProjectMember(try XCTUnwrap(app.session(id: Self.memberID)), push: false)
        try await pump(2)
        XCTAssertTrue(app.isIPadProjectColumnShowing(Self.projectID), "a member switches only the conversation")
        try save(window, "member-dark")
        window.overrideUserInterfaceStyle = .light
        try await pump(1)
        try save(window, "member-light")

        app.openTaskOverPage("ipc-shots-task-\(Self.memberID)")
        try await pump(3)
        try save(window, "task-sidebar-light")
        window.overrideUserInterfaceStyle = .dark
        try await pump(1)
        try save(window, "task-sidebar-dark")
        window.overrideUserInterfaceStyle = .light
        app.closeTaskOverPage()

        try await turn(scene, window, .portrait)
        app.setIPadProjectColumnFolded(false)
        try await pump(2)
        XCTAssertTrue(app.iPadProjectColumnVisibility.overlay, "it floats where the conversation is too narrow")
        try save(window, "portrait-floating-light")
        try await turn(scene, window, .landscapeRight)

        app.setIPadProjectColumnFolded(true)
        app.selectedAgentSessionID = Self.plainID
        try await pump(2)
        try save(window, "plain-session-light")
    }
}

/// A loopback HTTP server: a GET by path from `routes`, 404 for the rest, one request per connection. The app's own
/// REST session takes no `URLProtocol`, so the models read this as they read a real server. Only Open has sessions.
/// `refused` answers a write ("POST /api/…") with a 409 and that body.
final class ColumnStubServer: @unchecked Sendable {
    private let listener: NWListener
    private let routes: [String: Data]
    private let refused: [String: Data]
    private let queue = DispatchQueue(label: "ipad-column-shots")

    init(routes: [String: Data], refused: [String: Data] = [:]) throws {
        self.routes = routes
        self.refused = refused
        listener = try NWListener(using: .tcp, on: .any)
    }

    func start() async throws -> URL {
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { return }
            connection.start(queue: queue)
            read(connection, Data())
        }
        listener.start(queue: queue)
        for _ in 0..<100 where listener.state != .ready { try await Task.sleep(nanoseconds: 50_000_000) }
        let port = try XCTUnwrap(listener.port?.rawValue)
        return try XCTUnwrap(URL(string: "http://127.0.0.1:\(port)"))
    }

    func stop() { listener.cancel() }

    private func read(_ connection: NWConnection, _ held: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, done, error in
            guard let self else { return }
            let request = held + (data ?? Data())
            guard request.range(of: Data("\r\n\r\n".utf8)) != nil else {
                if done || error != nil { connection.cancel() } else { read(connection, request) }
                return
            }
            let line = String(decoding: request, as: UTF8.self).components(separatedBy: "\r\n")[0].split(separator: " ")
            let target = line[1].split(separator: "?", maxSplits: 1).map(String.init)
            var body = line[0] == "GET" ? routes[target[0]] : routes["\(line[0]) \(target[0])"]
            if target[0] == "/api/sessions", target.count > 1, target[1].contains("view=completed") { body = Data("[]".utf8) }
            let refusal = refused["\(line[0]) \(target[0])"]
            let payload = body ?? refusal ?? Data("{}".utf8)
            let head = "HTTP/1.1 \(refusal != nil ? "409 Conflict" : body == nil ? "404 Not Found" : "200 OK")\r\nContent-Type: application/json\r\nContent-Length: \(payload.count)\r\nConnection: close\r\n\r\n"
            connection.send(content: Data(head.utf8) + payload, completion: .contentProcessed { _ in connection.cancel() })
        }
    }
}
#endif
