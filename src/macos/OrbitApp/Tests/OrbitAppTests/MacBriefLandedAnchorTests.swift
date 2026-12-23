#if os(macOS)
import AppKit
import Network
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Regression for macOS Projects › Brief landing:
/// Pressing "Review landing ›" opens the project page at `#open-item-<itemId>` and must draw the
/// landed card (Accept, Chat about this, Open task session), not the plain open-item row.
@MainActor
final class MacBriefLandedAnchorTests: XCTestCase {
    private static let projectID = "k-handoff"
    private static let projectTitle = "Session handoff"
    private static let itemID = "k-handoff-landed"
    private static let subject = "Fix the login redirect"
    private static let sessionLink = "Open task session"

    private var server: LandedStubServer?

    override func tearDown() async throws {
        server?.stop()
        server = nil
    }

    func testBriefReviewLandingShowsTheLandedCardWithAcceptAndSessionLink() async throws {
        try await landAndInspect(scheme: .light, shotName: "brief-landed-card-light.png", accept: true)
    }

    func testBriefReviewLandingShowsTheLandedCardInDark() async throws {
        try await landAndInspect(scheme: .dark, shotName: "brief-landed-card-dark.png", accept: false)
    }

    private func landAndInspect(scheme: ColorScheme, shotName: String, accept: Bool) async throws {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        _ = NSApplication.shared.perform(
            NSSelectorFromString("accessibilitySetValue:forAttribute:"),
            with: kCFBooleanTrue,
            with: "AXEnhancedUserInterface"
        )

        let stub = try LandedStubServer(routes: try stubRoutes())
        server = stub
        let url = try await stub.start()

        let app = AppModel()
        app.configureForShots(url)
        app.selectedSection = .projects

        let windowSize = NSSize(width: 1100, height: 740)
        let appearance: NSAppearance.Name = scheme == .dark ? .darkAqua : .aqua
        let rootView = MacPagePanel(section: .projects, taskSidebarRoomy: .constant(false))
            .environment(app)
            .environment(\.colorScheme, scheme)
            .environment(\.controlActiveState, .key)
            .frame(width: windowSize.width, height: windowSize.height, alignment: .topLeading)
            .background(OrbitTokens.Palette.canvas)

        let host = NSHostingView(rootView: rootView)
        host.frame = NSRect(origin: .zero, size: windowSize)
        host.appearance = NSAppearance(named: appearance)

        let window = LandedAnchorTestWindow(
            contentRect: NSRect(origin: .zero, size: windowSize),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: appearance)
        window.contentView = host
        window.setContentSize(windowSize)
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }

        let projectKey = PublicID.storageKey(Self.projectID)
        let briefDeadline = Date().addingTimeInterval(5)
        while Date() < briefDeadline {
            host.layoutSubtreeIfNeeded()
            if app.projects?.loadState.hasLoaded == true,
               app.projects?.briefOpenItems[projectKey]?.needsYou.isEmpty == false {
                break
            }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        try await Task.sleep(nanoseconds: 250_000_000)
        host.layoutSubtreeIfNeeded()

        XCTAssertEqual(app.projects?.loadState.hasLoaded, true, "Projects list should load from stub")
        XCTAssertEqual(app.projects?.briefOpenItems[projectKey]?.needsYou.first?.itemId, Self.itemID,
                       "Brief should load the landed open item")

        _ = host.accessibilityChildren()
        host.layoutSubtreeIfNeeded()
        try await Task.sleep(nanoseconds: 100_000_000)

        let review = try XCTUnwrap(
            findAccessibilityButton(in: window, matching: "Review landing"),
            "ProjectsBriefView should render a 'Review landing ›' button"
        )
        XCTAssertTrue(axPerformPress(on: review), "Pressing 'Review landing ›' should succeed")

        let detail = try XCTUnwrap(app.projects?.detail(Self.projectID))
        let loadDeadline = Date().addingTimeInterval(8)
        while Date() < loadDeadline {
            host.layoutSubtreeIfNeeded()
            if app.selectedProjectID == Self.projectID,
               detail.document != nil,
               detail.openItems != nil,
               !detail.refreshing {
                break
            }
            try await Task.sleep(nanoseconds: 50_000_000)
        }

        XCTAssertEqual(app.selectedProjectID, Self.projectID, "Review landing must open the project page")
        XCTAssertNotNil(detail.openItems, "Open items should load")
        XCTAssertFalse(detail.refreshing, "Project detail load should settle")
        print("BRIEF_LANDED_ANCHOR pending=\(String(describing: app.projectPageAnchor)) selected=\(String(describing: app.selectedProjectID))")

        for _ in 0..<15 {
            host.layoutSubtreeIfNeeded()
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        host.layoutSubtreeIfNeeded()

        let shotURL = try saveWindowPNG(window: window, filename: shotName)
        print("BRIEF_LANDED_SHOT path=\(shotURL.path)")
        print("BRIEF_LANDED_ANCHOR_AFTER_WAIT pending=\(String(describing: app.projectPageAnchor))")
        XCTAssertNil(app.projectPageAnchor, "Review landing should have consumed projectPageAnchor after the landing wait")

        let acceptButton = try XCTUnwrap(
            findAccessibilityButton(in: window, matching: "Accept"),
            "The landed card should draw Accept where Review landing sent the owner"
        )
        let sessionButton = try XCTUnwrap(
            findAccessibilityButton(in: window, matching: Self.sessionLink),
            "The landed card should draw the Open task session link"
        )
        XCTAssertNotNil(
            findAccessibilityText(in: window, containing: Self.subject),
            "The landed card should name the work that landed"
        )
        XCTAssertNotNil(
            findAccessibilityButton(in: window, matching: "Chat about this"),
            "The landed card should draw Chat about this"
        )

        let scrollView = try XCTUnwrap(largestScrollView(in: host), "ProjectDetailView should host an NSScrollView")
        print("BRIEF_LANDED_SCROLL offset=\(scrollView.contentView.bounds.origin) visible=\(scrollView.documentVisibleRect)")
        let clipScreenFrame = window.convertToScreen(scrollView.contentView.convert(scrollView.contentView.bounds, to: nil))
        let acceptFrame = axFrame(of: acceptButton)
        XCTAssertGreaterThan(acceptFrame.height, 0, "Accept should have a visible frame")
        XCTAssertGreaterThanOrEqual(acceptFrame.minY, clipScreenFrame.minY - 2,
                                    "Accept must sit inside the visible project page, without a further scroll")
        XCTAssertLessThanOrEqual(acceptFrame.maxY, clipScreenFrame.maxY + 2,
                                 "Accept must sit inside the visible project page, without a further scroll")
        XCTAssertGreaterThan(axFrame(of: sessionButton).height, 0, "Open task session should have a visible frame")

        if accept {
            XCTAssertTrue(axPerformPress(on: acceptButton), "Pressing Accept on the landed card should succeed")
            let acceptDeadline = Date().addingTimeInterval(4)
            while Date() < acceptDeadline {
                let posts = stub.requests.filter {
                    $0.method.uppercased() == "POST" && $0.path.hasSuffix("/open-items/\(Self.itemID)/accept")
                }
                if posts.count >= 1 { break }
                try await Task.sleep(nanoseconds: 50_000_000)
            }
            try await Task.sleep(nanoseconds: 200_000_000)
            let posts = stub.requests.filter {
                $0.method.uppercased() == "POST" && $0.path.hasSuffix("/open-items/\(Self.itemID)/accept")
            }
            XCTAssertEqual(posts.count, 1, "Accept must send the accept request once, saw: \(stub.requests)")
        }
    }

    private func stubRoutes() throws -> [String: LandedStubServer.Route] {
        let encoder = JSONEncoder()
        func encode<T: Encodable>(_ value: T) throws -> Data {
            try encoder.encode(value)
        }

        let landed = ProjectOpenItemRow(
            itemId: Self.itemID,
            kind: .landedWithoutConfirmation,
            title: "Reached main without your confirmation: \(Self.subject)",
            detailLine: "7d3e9b01c2a4 is on main · seen by Orbit",
            waitingSince: "2026-12-16T12:10:40.000Z",
            assignee: .owner,
            taskId: "34npLoginRedirect0001",
            sessionId: "1TtLoginRedirectRun01",
            delivery: ProjectOpenItemRow.Delivery(state: "NOT_REQUIRED", sessionId: "coord-k-handoff"),
            actions: [.accept, .openTaskSession],
            requiredAction: "This work reached main without your confirmation — accept it, or use Chat about this to have the coordinator file a task that reverts it.",
            primaryAction: .accept
        )

        let summary = ProjectSummary(
            id: Self.projectID,
            title: Self.projectTitle,
            status: .open,
            goal: "Hand a live session from one Mac to another without dropping the transcript.",
            createdAt: "2026-12-01T10:00:00.000Z",
            updatedAt: "2026-12-16T12:10:40.000Z",
            taskCount: 4,
            buckets: ProjectBuckets(running: 0, ready: 0, blocked: 0, awaitingVerification: 0, done: 4, failed: 0, cancelled: 0),
            lastActivityAt: "2026-12-16T12:10:40.000Z",
            attention: ProjectListAttention(
                ownerItems: [
                    ProjectListOwnerItem(kind: .landedWithoutConfirmation, count: 1,
                                         oldestWaitingSince: "2026-12-16T12:10:40.000Z")
                ]
            ),
            startedAt: "2026-12-01T10:00:00.000Z",
            startedAtRead: true,
            mainBranch: "main"
        )

        let document = ProjectDocument(
            id: Self.projectID,
            title: Self.projectTitle,
            status: .open,
            goal: "Hand a live session from one Mac to another without dropping the transcript.",
            instructions: "Keep the transcript continuous across the handoff.",
            createdAt: "2026-12-01T10:00:00.000Z",
            updatedAt: "2026-12-16T12:10:40.000Z",
            configRevision: "1",
            coordinatorSessionId: "coord-k-handoff",
            coordinatorWorkspaceId: "ws-handoff",
            taskCount: 4,
            acceptanceCriteriaItems: [
                ProjectCriterion(id: "crit-1", key: "handoff", ordinal: 1,
                                 text: "A live session moves to the other Mac with its transcript intact.",
                                 satisfied: true, landing: "LANDED")
            ],
            integration: ProjectIntegrationSettings(line: .main, ref: "main", upstreamRef: "main", locked: false),
            blockers: ProjectBlockers(open: [], resolved: [], resolvedCount: 0),
            startedAt: "2026-12-01T10:00:00.000Z",
            startedAtRead: true
        )

        let panorama = ProjectPanorama(
            buckets: ProjectPanoramaBuckets(running: 0, ready: 0, blocked: 0, awaitingVerification: 0, done: 4, failed: 0, cancelled: 0),
            shape: ProjectPanorama.Shape(taskCount: 4, edgeCount: 0)
        )

        let coordinator = ProjectCoordinatorStatus(
            projectId: Self.projectID,
            readAt: "2026-12-16T18:10:00.000Z",
            state: .live,
            coordination: ProjectCoordinatorStatus.Coordination(
                sessionId: "coord-k-handoff",
                session: ProjectCoordinatorStatus.Session(
                    id: "coord-k-handoff",
                    title: "Session handoff coordinator",
                    runState: .awaitingInput,
                    lifecycleState: .open,
                    lastTurnAt: "2026-12-16T12:10:40.000Z"
                ),
                workspaceId: "ws-handoff",
                workspaceName: "orbit-handoff",
                wakeups: ProjectCoordinatorStatus.Wakeups(state: "DELIVERED", at: "2026-12-16T12:05:00.000Z"),
                fuse: ProjectCoordinatorStatus.Fuse(selfStartedToday: 1, limit: 30, paused: false)
            ),
            openability: ProjectCoordinatorStatus.Openability(canOpen: true)
        )

        let openItems = ProjectOpenItemsView(needsYou: [landed])
        let emptyItems = ProjectOpenItemsView(needsYou: [])
        let tasksPage = ProjectTaskPage(items: [
            ProjectTaskRow(id: "34npLoginRedirect0001", title: Self.subject, status: "DONE", workState: "DONE")
        ])

        let summaryList = try encode([summary])
        let base = "/api/projects/\(Self.projectID)"
        return [
            "/api/projects": .init(delay: 0, body: summaryList),
            "/api/projects/sidebar": .init(delay: 0, body: summaryList),
            base: .init(delay: 0, body: try encode(document)),
            "\(base)/panorama": .init(delay: 0.2, body: try encode(panorama)),
            "\(base)/coordinator/status": .init(delay: 0.2, body: try encode(coordinator)),
            "\(base)/open-items": .init(delay: 0.2, body: try encode(openItems), afterAccept: try encode(emptyItems)),
            "\(base)/tasks/page": .init(delay: 0, body: try encode(tasksPage)),
            "\(base)/crossings": .init(delay: 0, body: Data("[]".utf8)),
            "\(base)/dependency-graph": .init(delay: 0, body: Data(#"{"nodes":[],"edges":[]}"#.utf8)),
            "\(base)/panorama/ready": .init(delay: 0, body: Data(#"{"items":[]}"#.utf8)),
            "\(base)/open-items/\(Self.itemID)/accept": .init(delay: 0, body: Data("{}".utf8), method: "POST"),
        ]
    }

    private func saveWindowPNG(window: NSWindow, filename: String) throws -> URL {
        let view = try XCTUnwrap(window.contentView)
        view.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))

        let env = ProcessInfo.processInfo.environment
        let dir: URL
        if let custom = env["BRIEF_SHOTS_DIR"], !custom.isEmpty {
            dir = URL(fileURLWithPath: custom, isDirectory: true)
        } else {
            dir = FileManager.default.temporaryDirectory
                .appendingPathComponent("brief-landed-shots", isDirectory: true)
        }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let out = dir.appendingPathComponent(filename)
        try png.write(to: out)
        return out
    }

    private func largestScrollView(in root: NSView) -> NSScrollView? {
        var found: [NSScrollView] = []
        var queue: [NSView] = [root]
        while !queue.isEmpty {
            let current = queue.removeFirst()
            if let sv = current as? NSScrollView { found.append(sv) }
            queue.append(contentsOf: current.subviews)
        }
        return found.max { ($0.bounds.width * $0.bounds.height) < ($1.bounds.width * $1.bounds.height) }
    }

    private func allAccessibilityNodes(from root: Any) -> [NSObject] {
        var result: [NSObject] = []
        var queue: [Any] = [root]
        var visited = Set<ObjectIdentifier>()
        while !queue.isEmpty {
            let item = queue.removeFirst()
            let obj = item as AnyObject
            let id = ObjectIdentifier(obj)
            if visited.contains(id) { continue }
            visited.insert(id)
            if let nsObj = item as? NSObject {
                result.append(nsObj)
                if let children = axChildren(of: nsObj) {
                    queue.append(contentsOf: children)
                }
            }
            if let win = item as? NSWindow, let content = win.contentView {
                queue.append(content)
            }
            if let view = item as? NSView {
                queue.append(contentsOf: view.subviews)
            }
        }
        return result
    }

    private func axChildren(of element: NSObject) -> [Any]? {
        let obj: AnyObject = element
        return obj.accessibilityChildren?()
    }

    private func axRole(of element: NSObject) -> NSAccessibility.Role? {
        let obj: AnyObject = element
        return obj.accessibilityRole?()
    }

    private func axStrings(of element: NSObject) -> [String] {
        let obj: AnyObject = element
        var values: [String] = []
        if let title = obj.accessibilityTitle?(), !title.isEmpty { values.append(title) }
        if let label = obj.accessibilityLabel?(), !label.isEmpty { values.append(label) }
        let valueSel = NSSelectorFromString("accessibilityValue")
        if element.responds(to: valueSel),
           let text = element.perform(valueSel)?.takeUnretainedValue() as? String,
           !text.isEmpty {
            values.append(text)
        }
        return values
    }

    private func axFrame(of element: NSObject) -> NSRect {
        let obj: AnyObject = element
        if let frame = obj.accessibilityFrame?() { return frame }
        return .zero
    }

    private func axPerformPress(on element: NSObject) -> Bool {
        let obj: AnyObject = element
        return obj.accessibilityPerformPress?() ?? false
    }

    private func findAccessibilityButton(in root: Any, matching substring: String) -> NSObject? {
        for element in allAccessibilityNodes(from: root) {
            guard axRole(of: element) == .button else { continue }
            if axStrings(of: element).contains(where: { $0.localizedCaseInsensitiveContains(substring) }) {
                return element
            }
            if let children = axChildren(of: element) {
                for child in children {
                    if let childObj = child as? NSObject,
                       axStrings(of: childObj).contains(where: { $0.localizedCaseInsensitiveContains(substring) }) {
                        return element
                    }
                }
            }
        }
        return nil
    }

    private func findAccessibilityText(in root: Any, containing substring: String) -> NSObject? {
        let textRoles: Set<NSAccessibility.Role> = [.staticText, .textArea, .group]
        for element in allAccessibilityNodes(from: root) {
            guard let role = axRole(of: element), textRoles.contains(role) else { continue }
            if axStrings(of: element).contains(where: { $0.contains(substring) }) {
                let frame = axFrame(of: element)
                if frame.width > 0 && frame.height > 0 { return element }
            }
        }
        return nil
    }
}

private final class LandedAnchorTestWindow: NSWindow {
    override var canBecomeKey: Bool { true }
}

private final class LandedStubServer: @unchecked Sendable {
    struct Route: Sendable {
        let delay: TimeInterval
        let body: Data
        var afterAccept: Data? = nil
        var method: String = "GET"
    }

    struct RecordedRequest: Sendable, CustomStringConvertible {
        let method: String
        let path: String
        var description: String { "\(method) \(path)" }
    }

    private let listener: NWListener
    private let routes: [String: Route]
    private let queue = DispatchQueue(label: "brief-landed-stub", attributes: .concurrent)
    private let lock = NSLock()
    private var seen: [RecordedRequest] = []
    private var started = false
    private var accepted = false

    var requests: [RecordedRequest] {
        lock.lock()
        defer { lock.unlock() }
        return seen
    }

    init(routes: [String: Route]) throws {
        self.routes = routes
        listener = try NWListener(using: .tcp, on: .any)
    }

    func start() async throws -> URL {
        let port: UInt16 = try await withCheckedThrowingContinuation { cont in
            listener.stateUpdateHandler = { [weak self, listener] state in
                guard let self else { return }
                self.lock.lock()
                defer { self.lock.unlock() }
                guard !self.started else { return }
                switch state {
                case .ready:
                    self.started = true
                    cont.resume(returning: listener.port?.rawValue ?? 0)
                case .failed(let error):
                    self.started = true
                    cont.resume(throwing: error)
                default:
                    break
                }
            }
            listener.newConnectionHandler = { [weak self] connection in
                self?.serve(connection)
            }
            listener.start(queue: queue)
        }
        return URL(string: "http://127.0.0.1:\(port)")!
    }

    func stop() {
        listener.cancel()
    }

    private func serve(_ connection: NWConnection) {
        connection.start(queue: queue)
        receive(connection, buffer: Data())
    }

    private func receive(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] data, _, isComplete, error in
            guard let self else { return }
            var nextBuffer = buffer
            if let data { nextBuffer.append(data) }
            if let headerEnd = nextBuffer.range(of: Data("\r\n\r\n".utf8)) {
                self.respond(connection, headerData: nextBuffer[..<headerEnd.lowerBound])
                return
            }
            if isComplete || error != nil {
                connection.cancel()
            } else {
                self.receive(connection, buffer: nextBuffer)
            }
        }
    }

    private func respond(_ connection: NWConnection, headerData: Data.SubSequence) {
        let headerText = String(decoding: headerData, as: UTF8.self)
        let firstLine = headerText.components(separatedBy: "\r\n").first ?? ""
        let parts = firstLine.split(separator: " ")
        let method = parts.first.map(String.init) ?? "GET"
        let rawTarget = parts.count > 1 ? String(parts[1]) : "/"
        let path = String(rawTarget.split(separator: "?", maxSplits: 1).first ?? "")

        lock.lock()
        seen.append(RecordedRequest(method: method, path: path))
        if method == "POST", path.hasSuffix("/accept") { accepted = true }
        let acceptedNow = accepted
        lock.unlock()

        let route = routes[path]
        let allowed = route.map { $0.method == method } ?? false
        let status = allowed ? "200 OK" : "404 Not Found"
        var payload = allowed ? (route?.body ?? Data("{}".utf8)) : Data("{}".utf8)
        if allowed, method == "GET", acceptedNow, let after = route?.afterAccept {
            payload = after
        }
        let delay = allowed ? (route?.delay ?? 0) : 0

        let sendResponse = {
            var response = Data(
                "HTTP/1.1 \(status)\r\nContent-Type: application/json\r\nContent-Length: \(payload.count)\r\nConnection: close\r\n\r\n".utf8
            )
            response.append(payload)
            connection.send(content: response, completion: .contentProcessed { _ in
                connection.cancel()
            })
        }

        if delay > 0 {
            queue.asyncAfter(deadline: .now() + delay, execute: sendResponse)
        } else {
            sendResponse()
        }
    }
}
#endif
