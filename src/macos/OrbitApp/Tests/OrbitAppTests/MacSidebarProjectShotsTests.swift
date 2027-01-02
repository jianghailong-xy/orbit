#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Visual verification of clicking a project row in the Mac's left sidebar (`SectionSidebar`),
/// matching web desktop (`docs/mocks/project-row-opens-coordinator`):
/// 1. Clicking a sidebar project row opens its coordinator without the workspace's middle session
///    list and lights the project row (not the workspace row).
/// 2. Clicking a member in the right-hand project column switches only the conversation, keeping
///    the middle session list hidden and the project row lit.
/// 3. Clicking the workspace row restores the workspace's middle session list and lights the
///    workspace row.
@MainActor
final class MacSidebarProjectShotsTests: XCTestCase {
    private static let projectID = "spc-shots-project-vm"
    private static let projectTitle = "Cloud runner microVMs: build the VM runner"
    private static let coordinatorID = "spc-shots-coordinator"
    private static let memberID = "spc-shots-member-clock"

    private var outDir: URL {
        if let env = ProcessInfo.processInfo.environment["ORBIT_SHOTS_DIR"], !env.isEmpty {
            let out = URL(fileURLWithPath: env)
            try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
            return out
        }
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/sidebar-project-click")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("sidebar-project-click")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func repoRoot() -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("scripts/acceptance").path) { break }
            dir = dir.deletingLastPathComponent()
        }
        return dir
    }

    private func pump(_ seconds: Double) async throws {
        let steps = max(1, Int(seconds / 0.15))
        for _ in 0..<steps {
            try await Task.sleep(nanoseconds: 150_000_000)
        }
    }

    private func sessionRow(_ id: String, _ title: String, line: String, minutesAgo: Double,
                            state: Int = 4, role: String? = nil) throws -> [String: Any] {
        let url = repoRoot().appendingPathComponent("scripts/acceptance/session-three-state-check/fixture.json")
        let rows = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
        var row = try XCTUnwrap(rows[state]["payload"] as? [String: Any])
        let at = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-minutesAgo * 60))
        row["id"] = id
        row["title"] = title
        row["agentId"] = "ws1"
        row["engine"] = "claude"
        row["lastAssistantText"] = line
        for key in ["createdAt", "updatedAt", "lastTurnAt"] { row[key] = at }
        for key in ["projectId", "projectMembership", "taskId", "project", "task"] { row[key] = nil }
        if let role {
            if role == "COORDINATOR" { row["projectId"] = Self.projectID }
            row["projectMembership"] = [
                "projectId": Self.projectID,
                "projectTitle": Self.projectTitle,
                "projectStatus": "OPEN",
                "role": role,
            ]
            if role == "TASK" { row["taskId"] = "spc-task-\(id)" }
        }
        return row
    }

    private func routes() throws -> [String: Data] {
        let iso = ISO8601DateFormatter()
        let now = Date()
        let stamp = { (minutesAgo: Double) in iso.string(from: now.addingTimeInterval(-minutesAgo * 60)) }

        let sessions: [[String: Any]] = [
            try sessionRow(Self.coordinatorID, Self.projectTitle,
                           line: "Confirmed clock evidence rev 2; early-stop guest boot check running",
                           minutesAgo: 6, role: "COORDINATOR"),
            try sessionRow("spc-shots-member-boot",
                           "Task: Early-stop case: fix guest switch_root on second boot",
                           line: "Running 3x boot verification loop on KVM host…",
                           minutesAgo: 3, state: 2, role: "TASK"),
            try sessionRow(Self.memberID,
                           "Task: Clock case: rerun test-init.py clock alone on KVM",
                           line: "Clock drift 0.47 ms across two runs (well under 10 ms bound)",
                           minutesAgo: 18, role: "TASK"),
            try sessionRow("spc-shots-member-merge",
                           "Task: Merge main into the VM runner project branch",
                           line: "Merged cleanly; 85 managed-runner specs passed",
                           minutesAgo: 95, role: "TASK"),
            try sessionRow("spc-shots-plain-1",
                           "Align macOS sidebar project interaction with web",
                           line: "Verified OrbitKit and OrbitApp tests on macOS",
                           minutesAgo: 12),
            try sessionRow("spc-shots-plain-2",
                           "Bare-domain ingress rehearsal and cert watch",
                           line: "Monitoring checks active for 14-day cert window",
                           minutesAgo: 55),
        ]

        let projects: [[String: Any]] = [
            [
                "id": "spc-shots-project-wiki",
                "title": "Wiki run failures: show the error",
                "status": "OPEN",
                "createdAt": stamp(1800),
                "updatedAt": stamp(15),
                "lastActivityAt": stamp(15),
                "buckets": ["ready": 1, "running": 0, "done": 4],
                "attention": [
                    "ownerItems": [
                        ["kind": "COORDINATOR_QUESTION", "count": 1, "oldestWaitingSince": stamp(22)],
                    ],
                ],
            ],
            [
                "id": "spc-shots-project-one-ui",
                "title": "One UI across web, Mac and iOS",
                "status": "OPEN",
                "createdAt": stamp(2400),
                "updatedAt": stamp(25),
                "lastActivityAt": stamp(25),
                "buckets": ["ready": 2, "running": 0, "done": 19],
                "attention": [
                    "ownerItems": [
                        ["kind": "PROMOTION_APPROVAL", "count": 1, "oldestWaitingSince": stamp(14)],
                    ],
                ],
            ],
            [
                "id": Self.projectID,
                "title": Self.projectTitle,
                "status": "OPEN",
                "createdAt": stamp(900),
                "updatedAt": stamp(3),
                "startedAt": stamp(880),
                "lastActivityAt": stamp(3),
                "coordinatorWorkspaceId": "ws1",
                "_count": ["tasks": 56],
                "taskCounts": ["done": 45, "failed": 0, "total": 56],
                "buckets": ["done": 45, "running": 1, "ready": 10],
                "attention": ["ownerItems": []],
            ],
            [
                "id": "spc-shots-project-ceph",
                "title": "ClickHouse on Ceph: RADOS storage",
                "status": "OPEN",
                "createdAt": stamp(3200),
                "updatedAt": stamp(40),
                "lastActivityAt": stamp(40),
                "buckets": ["done": 63, "running": 1, "ready": 8],
                "attention": ["ownerItems": []],
            ],
        ]

        let coordinatorEvents = #"""
        {"events":[
          {"seq":1,"type":"user","turnId":"t1","payload":{"text":"Summarize where the microVM runner pilot stands and what is left before promotion."}},
          {"seq":2,"type":"assistant","turnId":"t1","payload":{"text":"45 of 56 tasks are done and verified on the KVM host:\n\n• **Clock drift check**: Passed twice alone on KVM with 0.47 ms maximum drift (under the 10 ms bound).\n• **Socket reply-file race**: Fixed and verified across 86 PostgreSQL integration specs.\n• **In progress**: Early-stop second-boot `switch_root` verification is running its 3× loop now."}}
        ],"hasMore":false}
        """#

        let memberEvents = #"""
        {"events":[
          {"seq":1,"type":"user","turnId":"t1","payload":{"text":"Run test-init.py clock alone on the KVM host and record host load before each run."}},
          {"seq":2,"type":"assistant","turnId":"t1","payload":{"text":"Completed two isolated runs of `test-init.py clock` on KVM:\n\n• Run 1 (load `0.18 0.21 0.19`): guest clock offset **0.39 ms**.\n• Run 2 (load `0.15 0.19 0.18`): guest clock offset **0.47 ms**.\n\nBoth runs finished well within the 10 ms acceptance threshold."}}
        ],"hasMore":false}
        """#

        var map: [String: Data] = [
            "/api/runners": Data(#"[{"id":"r1","name":"HPC","online":true}]"#.utf8),
            "/api/agents": Data(#"[{"id":"ws1","name":"orbit-ws01","runnerId":"r1"},{"id":"ws2","name":"ClickHouse-on-Ceph","runnerId":"r1"},{"id":"ws3","name":"wikids","runnerId":"r1"}]"#.utf8),
            "/api/sessions": try JSONSerialization.data(withJSONObject: sessions),
            "/api/session-folders": Data("[]".utf8),
            "/api/projects": try JSONSerialization.data(withJSONObject: projects),
            "/api/projects/sidebar": try JSONSerialization.data(withJSONObject: projects),
            "/api/auth/capabilities": Data(#"{"documents":{"enabled":true}}"#.utf8),
            "/api/wiki/spaces": Data("[]".utf8),
            "/api/schedules": Data(#"{"schedules":[],"runs":[],"waitingTasks":[]}"#.utf8),
            "/api/schedules/drafts": Data(#"{"drafts":[]}"#.utf8),
        ]
        for row in sessions {
            let id = try XCTUnwrap(row["id"] as? String)
            map["/api/sessions/\(id)"] = try JSONSerialization.data(withJSONObject: row)
            let body = (id == Self.memberID) ? memberEvents : coordinatorEvents
            map["/api/sessions/\(id)/events/page"] = Data(body.utf8)
        }
        return map
    }

    private func snapshot(_ name: String, _ window: NSWindow) throws {
        window.contentView?.layoutSubtreeIfNeeded()
        let frame = try XCTUnwrap(window.contentView?.superview ?? window.contentView)
        let rep = try XCTUnwrap(frame.bitmapImageRepForCachingDisplay(in: frame.bounds))
        frame.cacheDisplay(in: frame.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        let url = outDir.appendingPathComponent("\(name).png")
        try png.write(to: url)
        print("SHOT \(url.path) window=\(window.frame)")
    }

    func testSidebarProjectClickMatchesWebFlow() async throws {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)

        let defaults = UserDefaults.standard
        let keys = [
            "shell.sidebarVisible",
            "orbit.projectColumnFolded",
            "orbit.projectColWidth",
            "sidebar.workspacesExpanded",
            "sidebar.projectsExpanded",
        ]
        let saved = keys.map { ($0, defaults.object(forKey: $0)) }
        defaults.set(true, forKey: "shell.sidebarVisible")
        defaults.set(false, forKey: "orbit.projectColumnFolded")
        defaults.set(320.0, forKey: "orbit.projectColWidth")
        defaults.set(true, forKey: "sidebar.workspacesExpanded")
        defaults.set(true, forKey: "sidebar.projectsExpanded")
        defer {
            for (k, v) in saved {
                if let v { defaults.set(v, forKey: k) }
                else { defaults.removeObject(forKey: k) }
            }
        }

        let stub = try ShotsStubServer(routes: try routes())
        let url = try await stub.start()
        defer { stub.stop() }

        let app = AppModel()
        app.configureForShots(url)
        app.user = try JSONDecoder().decode(
            User.self,
            from: Data(#"{"id":"0190a000-0000-7000-8000-000000000001","email":"hailong@orbit.dev","name":"jianghailong.rd"}"#.utf8)
        )
        app.signedIn = true
        app.selectedSection = .agents
        app.selectedAgentID = "ws1"

        let controller = NSHostingController(
            rootView: MainView()
                .environment(app)
                .frame(minWidth: 820, minHeight: 520)
        )
        controller.sceneBridgingOptions = [.toolbars, .title]
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1440, height: 760),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: .aqua)
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 1440, height: 760))
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }

        try await pump(2.5)

        // 1. Click a project row in the left sidebar: coordinator opens, middle session list is gone,
        //    project row is lit (workspace row is not), and the right-hand project column shows members.
        app.openMacSidebarProject(Self.projectID)
        try await pump(2.5)
        XCTAssertEqual(app.projectSessionsColumnDestination?.projectID, Self.projectID)
        XCTAssertEqual(app.selectedAgentSessionID, Self.coordinatorID)
        try snapshot("01-sidebar-project-click", window)

        // 2. Click a member session in the right-hand project column: only the conversation switches;
        //    the middle session list stays hidden and the project row stays lit.
        let member = try XCTUnwrap(app.session(id: Self.memberID))
        app.selectProjectColumnMember(member)
        try await pump(2.0)
        XCTAssertEqual(app.projectSessionsColumnDestination?.projectID, Self.projectID)
        XCTAssertEqual(app.selectedAgentSessionID, Self.memberID)
        try snapshot("02-project-column-member", window)

        // 3. Re-click the lit project row to return to the coordinator, then click the workspace row
        //    to restore the workspace's middle session list and light the workspace row.
        app.openMacSidebarProject(Self.projectID)
        XCTAssertEqual(app.selectedAgentSessionID, Self.coordinatorID)
        app.openAgent("ws1")
        try await pump(2.0)
        XCTAssertNil(app.projectSessionsColumnDestination)
        XCTAssertEqual(app.projectSessionsColumn?.projectID, Self.projectID)
        XCTAssertEqual(app.selectedAgentSessionID, Self.coordinatorID)
        try snapshot("03-workspace-click-restores-list", window)
    }
}
#endif
