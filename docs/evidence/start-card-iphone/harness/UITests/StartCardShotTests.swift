import XCTest

// The iPhone start card against a real apiserver (seed.mjs), driven and photographed the way a
// person reads it: the conversation's preview, the review sheet it opens, the plan (the 7-task plan
// drawn whole, the 21-task plan as the fixed-height preview and the full-screen graph it opens),
// one setting opened in place (the merge check with its timeout field) and the Automatic sentence,
// a request that stops standing while it is on screen, and the request opened from the project page.
//
// What the run needs reaches the runner as TEST_RUNNER_SHOTS_* (run.sh): the server, the owner's
// sign-in and token, and the seeded ids. Every picture is kept in the result bundle and, when
// SHOTS_DIR is set, written there by name. A state that never showed fails the test, and the
// picture is kept anyway.
final class StartCardShotTests: XCTestCase {
    private var notes: [String] = []
    private let env = ProcessInfo.processInfo.environment

    override func setUp() {
        continueAfterFailure = true
    }

    override func tearDown() {
        let file = name.components(separatedBy: CharacterSet.alphanumerics.inverted).joined()
        write(notes.joined(separator: "\n"), "\(file)-notes.txt")
    }

    // MARK: the three walks

    /// The 7-task plan: preview, review top, the plan drawn whole, and the merge check opened in place.
    func test1SevenTaskPlan() {
        let app = open(session: "SHOTS_P7_SESSION", "p7")
        guard waitFor(app, "View details & act", 120, "p7-preview") else { return }
        bring(app, element(app, "View details & act"), between: 200, and: 760, "p7-preview")
        shot(app, "01-conversation-preview")

        press(element(app, "View details & act"))
        guard waitFor(app, "FROM ORBIT", 30, "p7-review") else { return }
        settle(3)
        shot(app, "02-review-top")

        let plan = element(app, "Plan · 7")
        bring(app, plan, between: 140, and: 600, "p7-plan")
        settle(1.5)
        shot(app, "03-plan-7-fitted")
        // The foot of the plan drawn whole: T7 and View tasks above the pinned footer.
        bring(app, element(app, "View tasks"), between: 380, and: 740, "p7-plan-foot")
        settle(1.5)
        shot(app, "03b-plan-7-fitted-foot")

        let merge = buttons(app, beginning: "Merge check").first ?? element(app, "Merge check")
        bring(app, merge, between: 180, and: 560, "p7-merge-check")
        press(merge)
        settle(1.5)
        // The editor holds the command and its budget (section 5): Times out after … seconds.
        let timeout = element(app, "Times out after")
        if waitFor(app, "Times out after", 10, "p7-merge-check-timeout") {
            bring(app, timeout, between: 200, and: 700, "p7-merge-check-timeout")
            settle(1.5)
        }
        note("merge check timeout field: exists=\(app.textFields["start-merge-check-timeout"].exists)")
        XCTAssertTrue(app.textFields["start-merge-check-timeout"].exists, "the Merge check editor has its timeout field")
        shot(app, "05-setting-open")

        // The Automatic sentence under the settings rows (section 5).
        let sentence = element(app, "Automatic is on by default")
        if waitFor(app, "Automatic is on by default", 10, "p7-automatic-sentence") {
            bring(app, sentence, between: 200, and: 700, "p7-automatic-sentence")
            settle(1.5)
        }
        shot(app, "05c-automatic-sentence")
    }

    /// The coordinator's request opened from the project's own page (RequestedStartProjectSheet):
    /// the same review, and no Chat about this, since no composer is under it (section 6).
    func test4ProjectPageRequestedReview() {
        let app = open(project: "SHOTS_P7_PROJECT", "p7-project-page")
        guard waitFor(app, "Review and start", 120, "project-page-start-row") else { return }
        settle(2)
        shot(app, "08a-project-page-start-row")
        press(app.buttons["Review and start"].firstMatch.exists ? app.buttons["Review and start"].firstMatch
              : element(app, "Review and start"))
        guard waitFor(app, "FROM ORBIT", 30, "project-page-review") else { return }
        settle(3)
        let chat = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Chat about this")).count
        let start = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Start the project")).count
        note("project-page review: Chat about this buttons=\(chat), Start the project buttons=\(start)")
        XCTAssertEqual(chat, 0, "a review opened outside the conversation has no Chat about this")
        XCTAssertGreaterThan(start, 0)
        shot(app, "08-project-page-requested-review")
    }

    /// The 21-task plan: the fixed-height preview at its frontier, and the full-screen graph it opens.
    func test2TwentyOneTaskPlan() {
        let app = open(session: "SHOTS_P21_SESSION", "p21")
        guard waitFor(app, "View details & act", 120, "p21-preview") else { return }
        bring(app, element(app, "View details & act"), between: 200, and: 760, "p21-preview")
        press(element(app, "View details & act"))
        guard waitFor(app, "FROM ORBIT", 30, "p21-review") else { return }
        settle(3)
        let tap = element(app, "Open the whole graph")
        guard waitFor(app, "Open the whole graph", 20, "p21-plan") else {
            write(app.debugDescription, "missing-p21-tap.txt"); return
        }
        bring(app, tap, between: 330, and: 730, "p21-plan")
        settle(1.5)
        shot(app, "04-plan-21-preview")

        press(tap)
        if waitFor(app, "Done", 20, "p21-full-screen") {
            settle(2)
            shot(app, "04b-plan-21-full-screen")
        }
    }

    /// A request that stops standing while its card is on screen: a task is added to the plan, the
    /// review re-reads as it opens, and both it and the preview say so.
    func test3StaleRequest() {
        let app = open(session: "SHOTS_STALE_SESSION", "stale")
        guard waitFor(app, "View details & act", 120, "stale-preview") else { return }
        bring(app, element(app, "View details & act"), between: 200, and: 760, "stale-preview")
        shot(app, "06a-live-preview-before")
        addTaskToTheStaleProject()
        settle(2)
        // The card can be redrawn under the press as the console hears the plan moved (run 46651557992
        // pressed it mid-redraw and no sheet came up): press again until the review is up.
        var opened = false
        for attempt in 1...4 where !opened {
            press(buttons(app, beginning: "Start this project").first ?? element(app, "View details"))
            opened = element(app, "FROM ORBIT").waitForExistence(timeout: 10)
            note("stale-review: press \(attempt) -> \(opened ? "open" : "not open")")
        }
        guard waitFor(app, "FROM ORBIT", 20, "stale-review") else { return }
        if !waitFor(app, "The plan changed after the coordinator asked", 30, "stale-reason") {
            write(app.debugDescription, "missing-stale-reason.txt")
        }
        settle(2)
        shot(app, "07-stale-review")
        let start = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Start the project")).firstMatch
        note("stale Start: exists=\(start.exists) enabled=\(start.exists && start.isEnabled)")
        XCTAssertFalse(start.exists && start.isEnabled, "Start is dead on a stale request")

        let close = app.buttons["Close"].firstMatch
        if close.exists { press(close) }
        if waitFor(app, "View details", 20, "stale-preview-after") {
            bring(app, element(app, "View details"), between: 200, and: 760, "stale-preview-after")
            settle(1.5)
            shot(app, "06-stale-preview")
        }
    }

    // MARK: the server

    private func seeded(_ key: String) -> String {
        guard let value = env[key], !value.isEmpty else {
            XCTFail("\(key) is not set: run.sh passes the seed as TEST_RUNNER_\(key)")
            return ""
        }
        return value
    }

    /// The owner adds a task to the stale project at the real door, which moves the plan's digest.
    private func addTaskToTheStaleProject() {
        let server = seeded("SHOTS_SERVER")
        var request = URLRequest(url: URL(string: "\(server)/api/tasks")!)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.setValue("Bearer \(seeded("SHOTS_TOKEN"))", forHTTPHeaderField: "authorization")
        let body: [String: Any] = [
            "title": "T4 · Keep the sweep's count in the machine log",
            "description": "Added while the start card was on screen.",
            "projectId": seeded("SHOTS_STALE_PROJECT"),
            "assigneeId": seeded("SHOTS_WORKSPACE"),
            "acceptanceCriteria": "The change is merged with a test.",
            "completionCriterion": "EVIDENCE_JUDGMENT",
        ]
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        let done = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: request) { data, response, error in
            let status = (response as? HTTPURLResponse)?.statusCode ?? -1
            self.note("POST /api/tasks -> \(status) \(error.map { "\($0)" } ?? "") "
                      + (data.flatMap { String(data: $0, encoding: .utf8) }?.prefix(300) ?? ""))
            done.signal()
        }.resume()
        _ = done.wait(timeout: .now() + 20)
    }

    // MARK: driving

    /// Opened on a project's own page (its sessions page) rather than on a conversation.
    private func open(project key: String, _ name: String) -> XCUIApplication {
        open(session: "SHOTS_P7_SESSION", name, extra: ["-shots.project", seeded(key)])
    }

    private func open(session key: String, _ name: String, extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = extra + ["-shots.server", seeded("SHOTS_SERVER"), "-shots.email", seeded("SHOTS_EMAIL"),
                               "-shots.password", seeded("SHOTS_PASSWORD"), "-shots.session", seeded(key),
                               "-shots.agent", seeded("SHOTS_WORKSPACE"),
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        note("\(name): launched on \(seeded(key))")
        return app
    }

    private func element(_ app: XCUIApplication, _ words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    private func buttons(_ app: XCUIApplication, beginning words: String) -> [XCUIElement] {
        let all = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", words)).allElementsBoundByIndex
        return all.filter { $0.exists && $0.isHittable } + all.filter { !($0.exists && $0.isHittable) }
    }

    @discardableResult
    private func waitFor(_ app: XCUIApplication, _ words: String, _ timeout: TimeInterval, _ name: String) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            if element(app, words).exists { return true }
            Thread.sleep(forTimeInterval: 0.5)
        } while Date() < deadline
        note("\(name): \(words) never showed")
        write(app.debugDescription, "missing-\(name).txt")
        shot(app, "missing-\(name)")
        XCTFail("\(name): \(words) never showed")
        return false
    }

    private func press(_ element: XCUIElement) {
        if element.exists { element.tap() } else { note("press: no \(element)") }
    }

    /// Drag until `element` sits between `top` and `bottom`, in points from the window's top.
    private func bring(_ app: XCUIApplication, _ element: XCUIElement, between top: CGFloat, and bottom: CGFloat,
                       _ name: String) {
        let window = app.windows.firstMatch
        for attempt in 1...24 {
            let exists = element.exists
            let frame = exists ? element.frame : .zero
            if exists, frame.minY >= top, frame.maxY <= bottom {
                note("\(name): in view after \(attempt - 1) move(s) at \(frame)")
                return
            }
            let below = exists ? frame.maxY > bottom : true
            let distance = exists ? (below ? frame.maxY - bottom : top - frame.minY) : 300
            let step = Swift.max(60, Swift.min(300, distance + 20))
            // In the left gutter (outside the plan's cards, which are buttons: a drag that starts on one
            // can open its task), and away from the sheet's grabber and the pinned footer.
            let start = window.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: below ? 0.6 : 0.35))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: below ? -step : step)),
                        withVelocity: .slow, thenHoldForDuration: 0.6)
            settle(0.6)
        }
        note("\(name): never between \(top) and \(bottom); last frame \(element.exists ? element.frame : .zero)")
        write(app.debugDescription, "missing-band-\(name).txt")
    }

    // MARK: recording

    private func settle(_ seconds: TimeInterval = 0.8) {
        Thread.sleep(forTimeInterval: seconds)
    }

    private func note(_ line: String) {
        notes.append(line)
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        write(app.debugDescription, "tree-\(name).txt")
        guard let dir = env["SHOTS_DIR"] else { return }
        try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    private func write(_ text: String, _ file: String) {
        let attachment = XCTAttachment(string: text)
        attachment.name = file
        attachment.lifetime = .keepAlways
        add(attachment)
        guard let dir = env["SHOTS_DIR"] else { return }
        try? text.write(to: URL(fileURLWithPath: dir).appendingPathComponent(file), atomically: true, encoding: .utf8)
    }
}
