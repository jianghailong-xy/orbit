#if os(macOS)
import AppKit
import Network
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Regression test for macOS Projects › Brief blocker navigation:
/// Pressing "Open blocker ›" in `ProjectsBriefView` navigates to `ProjectDetailView` with
/// `model.projectPageAnchor = (projectID, "blocker-<id>")`. Because `ProjectDetailModel.load()`
/// delivers `document` before `/panorama`, `/coordinator/status`, and `/open-items` answer,
/// scrolling as soon as `document` renders gets pushed back below a 740pt window once those cards
/// insert above the Blockers card. `landOnBriefAnchor` must wait for `store.refreshing` to settle
/// so the selected blocker row finishes inside the visible viewport.
@MainActor
final class MacBriefBlockerAnchorTests: XCTestCase {
    private static let projectID = "ios-perf"
    private static let projectTitle = "iOS client performance and memory"
    private static let targetBlockerID = "ios-perf-blocker-1"
    private static let targetBlockerText = "Allow background refresh on cellular data?"

    private var server: DelayedProjectsStubServer?

    override func tearDown() async throws {
        server?.stop()
        server = nil
    }

    // MARK: - Fixture (titles/text from "normal: the board" in src/shared/src/projects-brief.fixture.json)

    private func stubRoutes() throws -> [String: DelayedProjectsStubServer.Route] {
        let encoder = JSONEncoder()
        func encode<T: Encodable>(_ value: T) throws -> Data {
            try encoder.encode(value)
        }

        let blockers: [ProjectBlocker] = [
            ProjectBlocker(
                id: Self.targetBlockerID,
                kind: "OWNER_DECISION",
                owner: "USER",
                severity: "CRITICAL",
                requiredAction: Self.targetBlockerText,
                subjectTitle: "Background refresh policy",
                firstSeenAt: "2026-08-22T18:10:40.000Z",
                escalatedAt: "2026-08-22T18:10:40.000Z"
            ),
            ProjectBlocker(
                id: "ios-perf-blocker-2",
                kind: "OWNER_DECISION",
                owner: "USER",
                severity: "CRITICAL",
                requiredAction: "Sample blocker 2",
                firstSeenAt: "2026-08-23T18:10:40.000Z",
                escalatedAt: "2026-08-23T18:10:40.000Z"
            ),
            ProjectBlocker(
                id: "ios-perf-blocker-3",
                kind: "OWNER_DECISION",
                owner: "USER",
                severity: "CRITICAL",
                requiredAction: "Sample blocker 3",
                firstSeenAt: "2026-08-24T18:10:40.000Z",
                escalatedAt: "2026-08-24T18:10:40.000Z"
            ),
            ProjectBlocker(
                id: "ios-perf-blocker-4",
                kind: "OWNER_DECISION",
                owner: "USER",
                severity: "CRITICAL",
                requiredAction: "Sample blocker 4",
                firstSeenAt: "2026-08-25T18:10:40.000Z",
                escalatedAt: "2026-08-25T18:10:40.000Z"
            ),
            ProjectBlocker(
                id: "ios-perf-blocker-5",
                kind: "OWNER_DECISION",
                owner: "USER",
                severity: "CRITICAL",
                requiredAction: "Sample blocker 5",
                firstSeenAt: "2026-08-26T18:10:40.000Z",
                escalatedAt: "2026-08-26T18:10:40.000Z"
            ),
            ProjectBlocker(
                id: "ios-perf-blocker-6",
                kind: "OWNER_DECISION",
                owner: "USER",
                severity: "CRITICAL",
                requiredAction: "Sample blocker 6",
                firstSeenAt: "2026-08-27T18:10:40.000Z",
                escalatedAt: "2026-08-27T18:10:40.000Z"
            ),
            ProjectBlocker(
                id: "ios-perf-blocker-7",
                kind: "OWNER_DECISION",
                owner: "USER",
                severity: "CRITICAL",
                requiredAction: "Sample blocker 7",
                firstSeenAt: "2026-08-28T18:10:40.000Z",
                escalatedAt: "2026-08-28T18:10:40.000Z"
            ),
            ProjectBlocker(
                id: "ios-perf-blocker-8",
                kind: "OWNER_DECISION",
                owner: "USER",
                severity: "CRITICAL",
                requiredAction: "Sample blocker 8",
                firstSeenAt: "2026-08-29T18:10:40.000Z",
                escalatedAt: "2026-08-29T18:10:40.000Z"
            ),
        ]

        let summary = ProjectSummary(
            id: Self.projectID,
            title: Self.projectTitle,
            status: .open,
            goal: "Cut cold-launch memory below 95 MB and eliminate main-thread stalls across transcript scroll and background resume.",
            createdAt: "2026-08-20T10:00:00.000Z",
            updatedAt: "2026-12-16T15:10:40.000Z",
            taskCount: 14,
            buckets: ProjectBuckets(running: 2, ready: 3, blocked: 2, awaitingVerification: 1, done: 5, failed: 1, cancelled: 0),
            lastActivityAt: "2026-12-16T15:10:40.000Z",
            attention: ProjectListAttention(
                userBlockers: blockers.count,
                maxSeverity: .critical,
                attentionSinceAt: "2026-08-22T18:10:40.000Z"
            ),
            startedAt: "2026-08-20T10:00:00.000Z",
            startedAtRead: true,
            mainBranch: "main"
        )

        let criteria: [ProjectCriterion] = [
            ProjectCriterion(id: "crit-1", key: "cold-launch-mem", ordinal: 1,
                             text: "Cold launch resident memory stays below 95 MB on iPhone 15 Pro across 10 consecutive launches.",
                             satisfied: true, landing: "LANDED"),
            ProjectCriterion(id: "crit-2", key: "scroll-hitches", ordinal: 2,
                             text: "Transcript scrolling over 500 mixed markdown and image turns sustains 0 hitches above 16 ms.",
                             satisfied: false),
            ProjectCriterion(id: "crit-3", key: "bg-resume", ordinal: 3,
                             text: "Background resume reconnects the control stream and refreshes open sessions without blocking the main thread.",
                             satisfied: false),
            ProjectCriterion(id: "crit-4", key: "image-cache-cap", ordinal: 4,
                             text: "Decoded image cache stays bounded under memory pressure warnings and evicts offscreen thumbnails immediately.",
                             satisfied: true, landing: "LANDED"),
        ]

        let document = ProjectDocument(
            id: Self.projectID,
            title: Self.projectTitle,
            status: .open,
            goal: """
            Cut cold-launch resident memory below 95 MB on iPhone 15 Pro and remove main-thread stalls during transcript scroll, \
            image decoding, and background resume across all active sessions.
            """,
            instructions: """
            Profile every change with Instruments Allocations and Time Profiler on a physical device before landing. \
            Keep decoded image caches bounded and verify that background URLSession transfers never wake the UI thread unnecessarily.
            """,
            createdAt: "2026-08-20T10:00:00.000Z",
            updatedAt: "2026-12-16T15:10:40.000Z",
            configRevision: "3",
            coordinatorSessionId: "coord-ios-perf",
            coordinatorWorkspaceId: "ws-ios",
            taskCount: 14,
            acceptanceCriteriaItems: criteria,
            integration: ProjectIntegrationSettings(line: .main, ref: "main", upstreamRef: "main", locked: false),
            blockers: ProjectBlockers(open: blockers, resolved: [], resolvedCount: 0),
            startedAt: "2026-08-20T10:00:00.000Z",
            startedAtRead: true
        )

        let panorama = ProjectPanorama(
            buckets: ProjectPanoramaBuckets(running: 2, ready: 3, blocked: 2, awaitingVerification: 1, done: 5, failed: 1, cancelled: 0),
            shape: ProjectPanorama.Shape(taskCount: 14, edgeCount: 6)
        )

        let coordinator = ProjectCoordinatorStatus(
            projectId: Self.projectID,
            readAt: "2026-12-16T18:10:00.000Z",
            state: .live,
            coordination: ProjectCoordinatorStatus.Coordination(
                sessionId: "coord-ios-perf",
                session: ProjectCoordinatorStatus.Session(
                    id: "coord-ios-perf",
                    title: "iOS client performance coordinator",
                    runState: .awaitingInput,
                    lifecycleState: .open,
                    lastTurnAt: "2026-12-16T15:10:40.000Z"
                ),
                workspaceId: "ws-ios",
                workspaceName: "orbit-ios",
                wakeups: ProjectCoordinatorStatus.Wakeups(state: "DELIVERED", at: "2026-12-16T15:05:00.000Z"),
                fuse: ProjectCoordinatorStatus.Fuse(selfStartedToday: 4, limit: 30, paused: false)
            ),
            openability: ProjectCoordinatorStatus.Openability(canOpen: true)
        )

        let openItems = ProjectOpenItemsView(
            needsYou: [
                ProjectOpenItemRow(
                    itemId: "oi-1",
                    kind: .coordinatorQuestion,
                    title: "Cap decoded thumbnail cache at 32 MB or 48 MB?",
                    detailLine: "A 32 MB cap holds resident memory under 90 MB on 4 GB devices, while 48 MB avoids re-decoding during rapid back-scroll.",
                    waitingSince: "2026-12-15T10:00:00.000Z",
                    assignee: .owner,
                    actions: [.answer],
                    primaryAction: .answer,
                    question: CoordinatorQuestion(question: "Cap decoded thumbnail cache at 32 MB or 48 MB?")
                ),
                ProjectOpenItemRow(
                    itemId: "oi-2",
                    kind: .coordinatorQuestion,
                    title: "Drop legacy pre-iOS 18 scroll-view prefetch fallback?",
                    detailLine: "Removing the fallback deletes 420 lines of synchronous frame measurement in the transcript host.",
                    waitingSince: "2026-12-15T12:00:00.000Z",
                    assignee: .owner,
                    actions: [.answer],
                    primaryAction: .answer,
                    question: CoordinatorQuestion(question: "Drop legacy pre-iOS 18 scroll-view prefetch fallback?")
                ),
                ProjectOpenItemRow(
                    itemId: "oi-3",
                    kind: .coordinatorQuestion,
                    title: "Allow deferred markdown syntax highlighting past 200 lines?",
                    detailLine: "Deferring syntax highlighting on long code blocks removes 28 ms spikes when opening heavy sessions.",
                    waitingSince: "2026-12-15T14:00:00.000Z",
                    assignee: .owner,
                    actions: [.answer],
                    primaryAction: .answer,
                    question: CoordinatorQuestion(question: "Allow deferred markdown syntax highlighting past 200 lines?")
                ),
                ProjectOpenItemRow(
                    itemId: "oi-4",
                    kind: .coordinatorQuestion,
                    title: "Evict offscreen session reducers after 15 minutes idle?",
                    detailLine: "Releasing inactive session reducers saves 18 MB per background conversation and reloads from disk in under 30 ms.",
                    waitingSince: "2026-12-15T16:00:00.000Z",
                    assignee: .owner,
                    actions: [.answer],
                    primaryAction: .answer,
                    question: CoordinatorQuestion(question: "Evict offscreen session reducers after 15 minutes idle?")
                ),
                ProjectOpenItemRow(
                    itemId: "oi-5",
                    kind: .coordinatorQuestion,
                    title: "Keep Instruments signposts compiled in TestFlight beta builds?",
                    detailLine: "OSSignposter points add negligible overhead and let QA capture trace timelines on beta devices.",
                    waitingSince: "2026-12-15T18:00:00.000Z",
                    assignee: .owner,
                    actions: [.answer],
                    primaryAction: .answer,
                    question: CoordinatorQuestion(question: "Keep Instruments signposts compiled in TestFlight beta builds?")
                ),
            ]
        )

        let tasksPage = ProjectTaskPage(items: [
            ProjectTaskRow(id: "t-1", title: "Move markdown AST parsing off the main actor", status: "IN_PROGRESS", workState: "RUNNING"),
            ProjectTaskRow(id: "t-2", title: "Bound NSCache cost limit for attachment thumbnails", status: "DONE", workState: "DONE"),
            ProjectTaskRow(id: "t-3", title: "Coalesce SSE reconnect refreshes on foreground resume", status: "OPEN", workState: "READY"),
        ])

        let summaryList = try encode([summary])
        let base = "/api/projects/\(Self.projectID)"
        let slowDelay: TimeInterval = 0.7

        return [
            "/api/projects": .init(delay: 0, body: summaryList),
            "/api/projects/sidebar": .init(delay: 0, body: summaryList),
            base: .init(delay: 0, body: try encode(document)),
            "\(base)/panorama": .init(delay: slowDelay, body: try encode(panorama)),
            "\(base)/coordinator/status": .init(delay: slowDelay, body: try encode(coordinator)),
            "\(base)/open-items": .init(delay: slowDelay, body: try encode(openItems)),
            "\(base)/tasks/page": .init(delay: 0, body: try encode(tasksPage)),
            "\(base)/crossings": .init(delay: 0, body: Data("[]".utf8)),
            "\(base)/dependency-graph": .init(delay: 0, body: Data(#"{"nodes":[],"edges":[]}"#.utf8)),
            "\(base)/panorama/ready": .init(delay: 0, body: Data(#"{"items":[]}"#.utf8)),
        ]
    }

    // MARK: - Test

    func testBriefBlockerPressScrollsTargetBlockerIntoVisibleViewportAfterReadsSettle() async throws {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        // Ask SwiftUI to populate its in-process macOS accessibility node tree (same attribute VoiceOver sets).
        _ = NSApplication.shared.perform(
            NSSelectorFromString("accessibilitySetValue:forAttribute:"),
            with: kCFBooleanTrue,
            with: "AXEnhancedUserInterface"
        )

        let stub = try DelayedProjectsStubServer(routes: try stubRoutes())
        server = stub
        let url = try await stub.start()

        let app = AppModel()
        app.configureForShots(url)
        app.selectedSection = .projects

        let windowSize = NSSize(width: 1100, height: 740)
        let rootView = MacPagePanel(section: .projects, taskSidebarRoomy: .constant(false))
            .environment(app)
            .environment(\.colorScheme, .light)
            .environment(\.controlActiveState, .key)
            .frame(width: windowSize.width, height: windowSize.height, alignment: .topLeading)
            .background(OrbitTokens.Palette.canvas)

        let host = NSHostingView(rootView: rootView)
        host.frame = NSRect(origin: .zero, size: windowSize)
        host.appearance = NSAppearance(named: .aqua)

        let window = AnchorTestWindow(
            contentRect: NSRect(origin: .zero, size: windowSize),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: .aqua)
        window.contentView = host
        window.setContentSize(windowSize)
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }

        // 1. Wait for the Projects › Brief list and its blocker read to finish and draw.
        let projectKey = PublicID.storageKey(Self.projectID)
        let briefDeadline = Date().addingTimeInterval(5)
        while Date() < briefDeadline {
            host.layoutSubtreeIfNeeded()
            if app.projects?.loadState.hasLoaded == true,
               app.projects?.briefBlockers[projectKey]?.isEmpty == false {
                break
            }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        try await Task.sleep(nanoseconds: 250_000_000)
        host.layoutSubtreeIfNeeded()

        XCTAssertEqual(app.projects?.loadState.hasLoaded, true, "Projects list should load from stub")
        XCTAssertEqual(app.projects?.briefBlockers[projectKey]?.first?.id, Self.targetBlockerID,
                       "Brief should load the project's open blockers")

        // 2. Press the real "Open blocker ›" button in ProjectsBriefView via the accessibility tree.
        _ = host.accessibilityChildren()
        host.layoutSubtreeIfNeeded()
        try await Task.sleep(nanoseconds: 100_000_000)

        let openBlockerButton = try XCTUnwrap(
            findAccessibilityButton(in: window, matching: "Open blocker"),
            "ProjectsBriefView should render an 'Open blocker ›' button for the target blocker"
        )
        let pressed = axPerformPress(on: openBlockerButton)
        XCTAssertTrue(pressed, "Pressing 'Open blocker ›' in ProjectsBriefView should succeed")

        // 3. Wait for navigation to ProjectDetailView and all concurrent reads (including delayed
        //    panorama, coordinator, and open-items) to finish, plus ~1.5s for scroll landing.
        let detail = try XCTUnwrap(app.projects?.detail(Self.projectID))
        let loadDeadline = Date().addingTimeInterval(8)
        while Date() < loadDeadline {
            host.layoutSubtreeIfNeeded()
            if app.selectedProjectID == Self.projectID,
               detail.document != nil,
               detail.panorama != nil,
               detail.coordinator != nil,
               detail.openItems != nil,
               !detail.refreshing {
                break
            }
            try await Task.sleep(nanoseconds: 50_000_000)
        }

        XCTAssertEqual(app.selectedProjectID, Self.projectID, "Pressing 'Open blocker ›' must open the project page")
        XCTAssertNotNil(detail.document, "Project document should load")
        XCTAssertNotNil(detail.panorama, "Delayed panorama read should finish")
        XCTAssertNotNil(detail.coordinator, "Delayed coordinator read should finish")
        XCTAssertNotNil(detail.openItems, "Delayed open-items read should finish")
        XCTAssertFalse(detail.refreshing, "Project detail load should settle")
        print("BRIEF_ANCHOR_PENDING pending=\(String(describing: app.projectPageAnchor)) selected=\(String(describing: app.selectedProjectID))")

        // Allow landOnBriefAnchor's 0.4s dispatch delay + scroll animation + layout to complete (~1.5s).
        for _ in 0..<15 {
            host.layoutSubtreeIfNeeded()
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        host.layoutSubtreeIfNeeded()
        print("BRIEF_ANCHOR_PENDING_AFTER_WAIT pending=\(String(describing: app.projectPageAnchor))")
        XCTAssertNil(app.projectPageAnchor, "Open blocker should have consumed projectPageAnchor after the landing wait")

        // 4. Locate the enclosing NSScrollView and the target blocker row's frame.
        let scrollView = try XCTUnwrap(largestScrollView(in: host), "ProjectDetailView should host an NSScrollView")
        let documentView = try XCTUnwrap(scrollView.documentView, "NSScrollView should have a documentView")
        let clipView = scrollView.contentView
        let docVisibleRect = scrollView.documentVisibleRect

        let blockerElement = try XCTUnwrap(
            findAccessibilityText(in: scrollView, containing: Self.targetBlockerText),
            "ProjectDetailView should render the target blocker row '\(Self.targetBlockerText)'"
        )
        let blockerScreenFrame = axFrame(of: blockerElement)
        let clipScreenFrame = window.convertToScreen(clipView.convert(clipView.bounds, to: nil))
        let blockerWindowFrame = window.convertFromScreen(blockerScreenFrame)
        let blockerDocRect = documentView.convert(blockerWindowFrame, from: nil)
        let yFromViewportTop = clipScreenFrame.maxY - blockerScreenFrame.maxY

        // 5. Save a PNG of the landed window before asserting visibility so both pass and fail runs keep evidence.
        let shotURL = try saveWindowPNG(window: window)
        print("BRIEF_ANCHOR_SHOT path=\(shotURL.path)")
        let docYMin = String(format: "%.1f", blockerDocRect.minY)
        let docYMax = String(format: "%.1f", blockerDocRect.maxY)
        let visYMin = String(format: "%.1f", docVisibleRect.minY)
        let visYMax = String(format: "%.1f", docVisibleRect.maxY)
        let topOffset = String(format: "%.1f", yFromViewportTop)
        let viewportH = String(format: "%.1f", clipScreenFrame.height)
        print(
            "BRIEF_ANCHOR_MEASURE documentFlipped=\(documentView.isFlipped) "
                + "blockerDocY=\(docYMin)..\(docYMax) "
                + "docVisibleY=\(visYMin)..\(visYMax) "
                + "yFromViewportTop=\(topOffset) "
                + "viewportHeight=\(viewportH)"
        )

        // 6. Verify no write requests were made.
        let writeMethods: Set<String> = ["POST", "PATCH", "PUT", "DELETE"]
        let writes = stub.requests.filter { writeMethods.contains($0.method.uppercased()) }
        XCTAssertTrue(writes.isEmpty, "Opening a blocker from Brief must make no write requests, saw: \(writes)")

        // 7. Verify the Blockers card sits well below the 740pt window height in document coordinates
        //    (confirming the test genuinely reproduces the overflow scenario) and that the target
        //    blocker row landed inside the scroll view's visible rect.
        let blockerTopFromDocTop = documentView.isFlipped
            ? blockerDocRect.minY
            : (documentView.bounds.height - blockerDocRect.maxY)
        XCTAssertGreaterThan(
            blockerTopFromDocTop,
            windowSize.height,
            "Target blocker must start below the 740pt window top (measured \(blockerTopFromDocTop)pt) so scrolling is required"
        )
        XCTAssertGreaterThanOrEqual(
            blockerDocRect.minY,
            docVisibleRect.minY - 2,
            "Blocker row top (\(blockerDocRect.minY)) must not be above visible rect (\(docVisibleRect.minY))"
        )
        XCTAssertLessThanOrEqual(
            blockerDocRect.maxY,
            docVisibleRect.maxY + 2,
            "Blocker row bottom (\(blockerDocRect.maxY)) must be inside visible rect maxY (\(docVisibleRect.maxY))"
        )
        XCTAssertGreaterThanOrEqual(
            blockerScreenFrame.minY,
            clipScreenFrame.minY - 2,
            "Blocker row must not sit below the scroll viewport bottom"
        )
        XCTAssertLessThanOrEqual(
            blockerScreenFrame.maxY,
            clipScreenFrame.maxY + 2,
            "Blocker row must not sit above the scroll viewport top"
        )
    }

    // MARK: - View & Accessibility Helpers

    private func saveWindowPNG(window: NSWindow, filename customFilename: String? = nil) throws -> URL {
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
                .appendingPathComponent("brief-anchor-shots", isDirectory: true)
        }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let filename = customFilename
            ?? env["BRIEF_SHOT_NAME"].flatMap { $0.isEmpty ? nil : $0 }
            ?? "brief-blocker-anchor.png"
        let out = dir.appendingPathComponent(filename)
        try png.write(to: out)
        return out
    }

    private func largestScrollView(in root: NSView) -> NSScrollView? {
        var found: [NSScrollView] = []
        var queue: [NSView] = [root]
        while !queue.isEmpty {
            let current = queue.removeFirst()
            if let sv = current as? NSScrollView {
                found.append(sv)
            }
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
        if let frame = obj.accessibilityFrame?() {
            return frame
        }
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
                if frame.width > 0 && frame.height > 0 {
                    return element
                }
            }
        }
        return nil
    }
}

private final class AnchorTestWindow: NSWindow {
    override var canBecomeKey: Bool { true }
}

/// Minimal local HTTP/1.1 stub server supporting per-path response delays and method/path logging.
/// Uses `Connection: close` per request so slow responses never head-of-line-block fast ones.
private final class DelayedProjectsStubServer: @unchecked Sendable {
    struct Route: Sendable {
        let delay: TimeInterval
        let body: Data
    }

    struct RecordedRequest: Sendable, CustomStringConvertible {
        let method: String
        let path: String
        var description: String { "\(method) \(path)" }
    }

    private let listener: NWListener
    private let routes: [String: Route]
    private let queue = DispatchQueue(label: "brief-anchor-stub", attributes: .concurrent)
    private let lock = NSLock()
    private var seen: [RecordedRequest] = []
    private var started = false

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
        lock.unlock()

        let route = method == "GET" ? routes[path] : nil
        let status = route == nil ? "404 Not Found" : "200 OK"
        let payload = route?.body ?? Data("{}".utf8)
        let delay = route?.delay ?? 0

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
