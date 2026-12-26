import AppKit
import Network
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// The Mac's Scheduled page as a person clicks it (docs/mocks/schedule-run-session 01 ① ⑤, 02 ①): the timeline and
/// the right-hand column, drawn by the real views over a stub server, after a click on a real row. PNGs land in
/// `src/macos/build/evidence/scheduled-mac-column/`, light and dark.
@MainActor
final class ScheduledMacColumnShotsTests: XCTestCase {
    private var dir: URL {
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/scheduled-mac-column")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private var server: ShotsStubServer?

    override func tearDown() async throws {
        server?.stop()
        server = nil
    }

    // MARK: the fixture (the board's: "Engine version bump" ran today and runs again tomorrow)

    private static let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private func fixture(now: Date) throws -> [String: Data] {
        let zone = TimeZone.current.identifier
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = .current
        let today = cal.startOfDay(for: now)
        let at = { (day: Int, hour: Int, minute: Int) -> String in
            Self.iso.string(from: cal.date(byAdding: DateComponents(day: day, hour: hour, minute: minute), to: today)!)
        }
        // Today's run: planned two hours ago, so it has ended whatever the hour the test runs at.
        let ranAt = now.addingTimeInterval(-2 * 3600)
        let planned = Self.iso.string(from: ranAt)
        let run = ScheduleRunView(id: "run-today", scheduleId: "sch-bump", plannedAt: planned, state: "CHANGED",
                                  startedAt: planned, endedAt: Self.iso.string(from: ranAt.addingTimeInterval(24 * 60)),
                                  sessionId: "S-run", key: "codex 0.173.0",
                                  summary: "codex 0.172.0 → 0.173.0; claude 2.1.333 → 2.1.334. Landed on main: 4b5533697d.")
        var bump = ScheduleView(id: "sch-bump", title: "Engine version bump",
                                intent: "Every day at 06:00 check the latest Codex and Claude Code releases against the pins",
                                prompt: "Check the latest releases against the pinned versions.",
                                rule: .daily(time: "06:00"), timezone: zone, workspaceId: "ws1", workspaceName: "orbit-ws01",
                                accessLevel: "LAND", runsPerWeek: 7,
                                envelope: ScheduleEnvelope(workspaceId: "ws1", accessLevel: "LAND", runsPerWeek: 7),
                                note: "Kimi manifest URL redirects (302), use curl -L.",
                                nextDueAt: at(1, 6, 0), createdFromSessionId: "S-asked", lastRun: run)
        bump.engine = "codex"
        let check = ScheduleView(id: "sch-pg", title: "Production Postgres daily check",
                                 intent: "Every day at 08:00 check replication lag and the last base backup",
                                 rule: .daily(time: "08:00"), timezone: zone, workspaceId: "ws1", workspaceName: "orbit-ws01",
                                 envelope: ScheduleEnvelope(workspaceId: "ws1", accessLevel: "CHECK_ONLY", runsPerWeek: 7),
                                 nextDueAt: at(1, 8, 0))
        let enc = JSONEncoder()
        func json(_ value: some Encodable) throws -> String { String(decoding: try enc.encode(value), as: UTF8.self) }
        let list = #"{"schedules":[\#(try json(bump)),\#(try json(check))],"runs":[\#(try json(run))],"waitingTasks":[]}"#
        let detail = { (s: ScheduleView, last: ScheduleRunView?) throws -> String in
            #"""
            {"schedule":\#(try json(s)),"readBack":"\#(s.intent)","lastRun":\#(try last.map(json) ?? "null"),
             "recentRuns":[\#(try last.map(json) ?? "")],"findings":[],"usage":{"runs":9,"minutes":212},
             "history":[],"pendingCards":[]}
            """#
        }
        let opening = { (s: ScheduleView, when: String, may: String) -> String in
            #"""
            {"sessionId":null,"opening":{"scheduleId":"\#(s.id)","title":"\#(s.title)","revision":1,"does":"\#(s.intent)",
             "when":"\#(when)","runsIn":"orbit-ws01 · Codex agent","may":"\#(may)","costs":"7 runs a week"}}
            """#
        }
        let session = #"""
        {"id":"S-run","title":"Engine version bump","status":"SUCCEEDED","agentId":"ws1","engine":"codex","provider":"codex",
         "model":"gpt-5.5","createdAt":"\#(planned)","updatedAt":"\#(planned)"}
        """#
        let events = [
            #"{"seq":1,"type":"user","turnId":"t1","payload":{"text":"Check the latest Codex, Claude Code, OpenCode, Kimi Code, Antigravity and Cursor releases against the pinned versions…"}}"#,
            #"{"seq":2,"type":"assistant","turnId":"t1","payload":{"text":"Three engines have newer releases than the repo pins: codex 0.173.0, claude 2.1.334 and antigravity 1.5.22. I'll update the pins and prove they install."}}"#,
            #"{"seq":3,"type":"assistant","turnId":"t1","payload":{"text":"The amd64 image builds with the smoke check passing, and the Python tests match main's baseline (no new failures)."}}"#,
        ].joined(separator: ",")
        return [
            "/api/schedules": Data(list.utf8),
            "/api/schedules/drafts": Data(#"{"drafts":[]}"#.utf8),
            "/api/schedules/sch-bump": Data(try detail(bump, run).utf8),
            "/api/schedules/sch-pg": Data(try detail(check, nil).utf8),
            "/api/schedules/sch-bump/change": Data(opening(bump, "Every day at 06:00 · \(zone)", "Edit and land on main").utf8),
            "/api/schedules/sch-pg/change": Data(opening(check, "Every day at 08:00 · \(zone)", "Check only").utf8),
            "/api/sessions/S-run": Data(session.utf8),
            // The workspace the change conversation's composer drafts in.
            "/api/agents": Data(#"[{"id":"ws1","name":"orbit-ws01","runnerId":"r1"}]"#.utf8),
            "/api/sessions/S-run/events/page": Data(#"{"events":[\#(events)],"hasMore":false}"#.utf8),
        ]
    }

    // MARK: the frames

    private func app(now: Date) async throws -> AppModel {
        let stub = try ShotsStubServer(routes: try fixture(now: now))
        server = stub
        let url = try await stub.start()
        let app = AppModel()
        app.configureForShots(url)
        let scheduled = try XCTUnwrap(app.scheduled)
        await app.agents?.load()
        await scheduled.load()
        for s in scheduled.schedules { await scheduled.loadDetail(s.id) }
        XCTAssertEqual(scheduled.schedules.count, 2, "the stub's list was read")
        return app
    }

    /// Click the row titled `title` in the group `group` (Today, Tomorrow), as a person would.
    private func click(_ app: AppModel, group: ScheduleDisplay.GroupKey, title: String) throws {
        let scheduled = try XCTUnwrap(app.scheduled)
        let groups = scheduled.timeline(now: Date())
        let found = try XCTUnwrap(groups.first { $0.key == group }, "group \(group)")
        let rows = ScheduleTimelineRows.rows(found, scheduled: scheduled, now: Date(), wide: true,
                                             l10n: OrbitL10n(.en), openTask: { _ in })
        let row = try XCTUnwrap(rows.first { $0.title == title }, "row \(title) in \(group)")
        row.open()
    }

    /// A wide window, as the reader's full screen is: wide enough that a fixed list would leave the column most of it.
    private static let size = CGSize(width: 1600, height: 900)

    private func shoot(_ app: AppModel, _ name: String) async throws {
        for scheme in [ColorScheme.light, .dark] {
            // The app's own panel, so the shot shows how it splits the width between the timeline and the column.
            let content = MacPagePanel(section: .scheduled, taskSidebarRoomy: .constant(false))
                .environment(app)
                .environment(\.controlActiveState, .key)
                .frame(width: Self.size.width, height: Self.size.height, alignment: .topLeading)
                .background(OrbitTokens.Palette.canvas)
            let host = NSHostingView(rootView: content)
            host.frame = NSRect(origin: .zero, size: Self.size)
            let window = KeyWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
            window.contentView = host
            window.makeKeyAndOrderFront(nil)
            // Long enough for the views' reads (detail, change, the run's session) to come back and draw.
            for _ in 0..<40 {
                host.layoutSubtreeIfNeeded()
                // Sleep, not spin the run loop: the views' reads resume on the main actor, which a spinning test holds.
                try await Task.sleep(nanoseconds: 150_000_000)
            }
            let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
            try png.write(to: dir.appendingPathComponent("\(scheme == .dark ? "dark" : "light")-\(name).png"))
            window.orderOut(nil)
        }
    }

    func testClickedRows() async throws {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let app = try await app(now: Date())
        // 01 ①: today's ticked run row.
        try click(app, group: .today, title: "Engine version bump")
        try await shoot(app, "1-today-run-row")
        let console = app.consoleRegistry?.peek("S-run")
        print("Run column: columnSessionID=\(app.scheduled?.columnSessionID ?? "nil") console=\(console != nil) "
              + "items=\(console?.state.items.count ?? -1) errorText=\(app.scheduled?.errorText ?? "nil")")
        // 02 ①: tomorrow's row of the same schedule.
        try click(app, group: .tomorrow, title: "Engine version bump")
        try await shoot(app, "2-tomorrow-schedule-row")
        print("Not started column: change=\(String(describing: app.scheduled?.changes["sch-bump"])) "
              + "errorText=\(app.scheduled?.errorText ?? "nil")")
        let direct = await app.scheduled?.changeConversation("sch-bump")
        await app.scheduled?.loadChange("sch-bump")
        print("After loadChange: change=\(app.scheduled?.changes["sch-bump"] != nil)")
        print("Direct change read: \(String(describing: direct)) errorText=\(app.scheduled?.errorText ?? "nil")")
        // 02 ①: Schedule › swaps the column for the schedule's detail.
        app.scheduled?.inspectedAsSchedule = true
        try await shoot(app, "3-schedule-detail")
        print("Shots written to \(dir.path); requests: \(server?.requests ?? [])")
    }
}

/// A borderless window that can be key, so the accent draws as it does in the app.
private final class KeyWindow: NSWindow {
    override var canBecomeKey: Bool { true }
}

/// The smallest HTTP server the shots need: GET by path from `routes` (query ignored), 404 `{}` for the rest, one
/// request per connection. Every model reads through it exactly as it reads a real server.
final class ShotsStubServer: @unchecked Sendable {
    private let listener: NWListener
    private let routes: [String: Data]
    private let queue = DispatchQueue(label: "shots-stub")
    private let lock = NSLock()
    private var seen: [String] = []

    var requests: [String] {
        lock.lock(); defer { lock.unlock() }
        return seen
    }

    init(routes: [String: Data]) throws {
        self.routes = routes
        listener = try NWListener(using: .tcp, on: .any)
    }

    func start() async throws -> URL {
        let port: UInt16 = try await withCheckedThrowingContinuation { cont in
            var resumed = false
            listener.stateUpdateHandler = { [listener] state in
                guard !resumed else { return }
                switch state {
                case .ready:
                    resumed = true
                    cont.resume(returning: listener.port?.rawValue ?? 0)
                case .failed(let error):
                    resumed = true
                    cont.resume(throwing: error)
                default: break
                }
            }
            listener.newConnectionHandler = { [weak self] connection in self?.serve(connection) }
            listener.start(queue: queue)
        }
        return URL(string: "http://127.0.0.1:\(port)")!
    }

    func stop() { listener.cancel() }

    private func serve(_ connection: NWConnection) {
        connection.start(queue: queue)
        read(connection, buffer: Data())
    }

    /// HTTP/1.1 with keep-alive: URLSession reuses a connection for its next request, so each one is answered and the
    /// connection read on, never closed under a request already sent on it.
    private func read(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, done, error in
            guard let self else { return }
            var buffer = buffer
            if let data { buffer.append(data) }
            self.answer(connection, buffer: &buffer)
            if done || error != nil { connection.cancel() } else { self.read(connection, buffer: buffer) }
        }
    }

    /// Answer every whole request in `buffer`, leaving a partial one there.
    private func answer(_ connection: NWConnection, buffer: inout Data) {
        while let head = buffer.range(of: Data("\r\n\r\n".utf8)) {
            let lines = String(decoding: buffer[..<head.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
            let length = lines.dropFirst().compactMap { line -> Int? in
                let parts = line.split(separator: ":", maxSplits: 1)
                guard parts.count == 2, parts[0].lowercased() == "content-length" else { return nil }
                return Int(parts[1].trimmingCharacters(in: .whitespaces))
            }.first ?? 0
            guard buffer.distance(from: buffer.startIndex, to: head.upperBound) + length <= buffer.count else { return }
            let end = buffer.index(head.upperBound, offsetBy: length)
            buffer = Data(buffer[end...])
            let parts = (lines.first ?? "").split(separator: " ")
            let method = parts.first.map(String.init) ?? "GET"
            let target = parts.count > 1 ? String(parts[1]) : "/"
            let path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
            lock.lock(); seen.append("\(method) \(target)"); lock.unlock()
            let body = routes[method == "GET" ? path : "\(method) \(path)"]
            let status = body == nil ? "404 Not Found" : "200 OK"
            let payload = body ?? Data("{}".utf8)
            var response = Data("HTTP/1.1 \(status)\r\nContent-Type: application/json\r\nContent-Length: \(payload.count)\r\n\r\n".utf8)
            response.append(payload)
            connection.send(content: response, completion: .contentProcessed { _ in })
        }
    }
}
