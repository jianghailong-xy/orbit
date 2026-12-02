import XCTest

// The iPad start card against a real apiserver (seed.mjs), turned to each orientation, driven and
// photographed the way a person reads it (docs/design/start-card-system.md, sections 3, 4 and 8):
//
//   portrait  — the sheet is form-style, under 1100 wide: the regular layout, one column, B then C;
//               the 7-task and the 21-task plans drawn whole, the seven-wide plan a fixed-height
//               preview that opens full screen.
//   landscape — the sheet is page-style, 1100 or wider: the wide layout, A across, C left in its
//               680 pt column, B right; the 7-task and 21-task plans drawn whole in the column, the
//               seven-wide plan the pannable graph opened at its frontier, panned, fitted and full
//               screen.
//
// Beside the pictures, each walk notes the frames the layout put things at: the sheet's (from its
// heading's badge and its Close), and where the plan's head sits against the decision's — under it in
// one column, beside it in two. What the run needs reaches the runner as TEST_RUNNER_SHOTS_* (run.sh).
// Adapted from docs/evidence/start-card-iphone/harness/UITests/StartCardShotTests.swift.
final class StartCardIPadShotTests: XCTestCase {
    private var notes: [String] = []
    private let env = ProcessInfo.processInfo.environment

    override func setUp() {
        continueAfterFailure = true
    }

    override func tearDown() {
        let file = name.components(separatedBy: CharacterSet.alphanumerics.inverted).joined()
        write(notes.joined(separator: "\n"), "\(file)-notes.txt")
        XCUIDevice.shared.orientation = .portrait
    }

    // MARK: portrait: the regular layout

    func test1PortraitSevenTaskPlan() {
        guard let app = review("SHOTS_P7_SESSION", "P-p7", .portrait, preview: "P-01-conversation-preview") else { return }
        shot(app, "P-02-review-top")
        assertOneColumn(app, "P-p7", plan: "Plan · 7")
        bring(app, element(app, "Plan · 7"), between: 160, and: 420, "P-p7-plan")
        settle(1.5)
        assertNo(app, ["Open the whole graph", "zoom out for the whole plan"], "P-p7: drawn whole")
        shot(app, "P-03-plan-7-fitted")
    }

    func test2PortraitTwentyOneTaskPlan() {
        guard let app = review("SHOTS_P21_SESSION", "P-p21", .portrait) else { return }
        assertOneColumn(app, "P-p21", plan: "Plan · 21")
        bring(app, element(app, "Plan · 21"), between: 160, and: 420, "P-p21-plan")
        settle(1.5)
        // Four side by side (736 pt) fit the 768 pt plan area at 0.7 or better: drawn whole.
        assertNo(app, ["Open the whole graph", "zoom out for the whole plan"], "P-p21: drawn whole")
        shot(app, "P-04-plan-21-fitted")
        bring(app, element(app, "View tasks"), between: 700, and: 1180, "P-p21-foot")
        settle(1.5)
        shot(app, "P-04b-plan-21-fitted-foot")
    }

    func test3PortraitSevenWidePlan() {
        guard let app = review("SHOTS_PW_SESSION", "P-pw", .portrait) else { return }
        assertOneColumn(app, "P-pw", plan: "Plan · 9")
        guard waitFor(app, "Open the whole graph", 20, "P-pw-preview") else { return }
        bring(app, element(app, "Open the whole graph"), between: 420, and: 1180, "P-pw-preview")
        settle(1.5)
        assertNo(app, ["zoom out for the whole plan"], "P-pw: one column never pans")
        shot(app, "P-05-plan-wide-preview")
        press(element(app, "Open the whole graph"))
        if app.buttons["Done"].firstMatch.waitForExistence(timeout: 20) {
            settle(2)
            shot(app, "P-05b-plan-wide-full-screen")
        } else {
            XCTFail("P-pw: the preview opened no full-screen graph")
        }
    }

    // MARK: landscape: the wide layout

    func test4LandscapeSevenTaskPlan() {
        guard let app = review("SHOTS_P7_SESSION", "L-p7", .landscapeLeft, preview: "L-01-conversation-preview") else { return }
        assertTwoColumns(app, "L-p7", plan: "Plan · 7")
        assertNo(app, ["Open the whole graph", "zoom out for the whole plan"], "L-p7: drawn whole")
        shot(app, "L-02-review-7-fitted")
        // The decision column scrolled to How it runs: the Automatic sentence under the rows (section 5).
        if waitFor(app, "Automatic is on by default", 10, "L-p7-automatic-sentence") {
            bring(app, element(app, "Automatic is on by default"), between: 300, and: 860, "L-p7-automatic-sentence",
                  dx: 0.78)
            settle(1.5)
        }
        shot(app, "L-02b-automatic-sentence")
    }

    func test5LandscapeTwentyOneTaskPlan() {
        guard let app = review("SHOTS_P21_SESSION", "L-p21", .landscapeLeft) else { return }
        assertTwoColumns(app, "L-p21", plan: "Plan · 21")
        // Four side by side fit the 648 pt column at 0.88: drawn whole, the column scrolling.
        assertNo(app, ["Open the whole graph", "zoom out for the whole plan"], "L-p21: drawn whole")
        shot(app, "L-03-review-21-fitted")
    }

    func test6LandscapeSevenWidePlan() {
        guard let app = review("SHOTS_PW_SESSION", "L-pw", .landscapeLeft) else { return }
        assertTwoColumns(app, "L-pw", plan: "Plan · 9")
        guard waitFor(app, "zoom out for the whole plan", 20, "L-pw-pannable") else { return }
        assertNo(app, ["Open the whole graph"], "L-pw: the wide column pans, it does not preview")
        settle(1)
        shot(app, "L-04-review-wide-pannable")

        // Pan: a drag inside the graph moves it, and the decision column stays where it was.
        let chip = element(app, "zoom out for the whole plan")
        let done = element(app, "Done when")
        let doneBefore = done.frame
        let from = app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: chip.frame.minX + 420, dy: chip.frame.maxY + 260))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: -300, dy: -120)),
                   withVelocity: .slow, thenHoldForDuration: 0.5)
        settle(1.5)
        note("L-pw: after the pan, Done when \(doneBefore) -> \(done.frame)")
        shot(app, "L-04b-pannable-panned")

        let fit = app.buttons["Fit the whole plan"].firstMatch
        note("L-pw: fit control exists=\(fit.exists) zoom in=\(app.buttons["Zoom in"].exists) out=\(app.buttons["Zoom out"].exists)")
        press(fit)
        settle(1.5)
        note("L-pw: after fit, chip still says zoom out: \(element(app, "zoom out for the whole plan").exists)")
        shot(app, "L-04c-pannable-fit")

        let full = app.buttons["Task graph"].firstMatch
        press(full)
        if app.buttons["Done"].firstMatch.waitForExistence(timeout: 20) {
            settle(2)
            shot(app, "L-04d-full-screen")
        } else {
            XCTFail("L-pw: the full-screen control opened no graph")
        }
    }

    /// The review open in portrait, then the iPad turned: the sheet is sized over the window again
    /// and the layout follows its new width.
    func test7TurnedWhileOpen() {
        guard let app = review("SHOTS_PW_SESSION", "T-pw", .portrait) else { return }
        assertOneColumn(app, "T-pw-portrait", plan: "Plan · 9")
        XCUIDevice.shared.orientation = .landscapeLeft
        settle(4)
        measure(app, "T-pw-turned")
        shot(app, "T-01-turned-to-landscape")
        let plan = element(app, "Plan · 9"), done = element(app, "Done when")
        note("T-pw turned: plan \(plan.frame) done \(done.frame) pannable=\(element(app, "zoom out for the whole plan").exists)")
        XCUIDevice.shared.orientation = .portrait
        settle(4)
        measure(app, "T-pw-back")
        shot(app, "T-02-turned-back-to-portrait")
    }

    // MARK: the walk

    /// Launches turned to `orientation`, opens the conversation, photographs its preview when asked,
    /// and opens the review: nil when it never came up.
    private func review(_ key: String, _ name: String, _ orientation: UIDeviceOrientation,
                        preview: String? = nil) -> XCUIApplication? {
        XCUIDevice.shared.orientation = orientation
        settle(2)
        let app = open(session: key, name)
        guard waitFor(app, "View details & act", 120, "\(name)-preview") else { return nil }
        bring(app, element(app, "View details & act"), between: 160, and: 900, "\(name)-preview")
        if let preview { shot(app, preview) }
        var opened = false
        for attempt in 1...3 where !opened {
            press(element(app, "View details & act"))
            opened = element(app, "FROM ORBIT").waitForExistence(timeout: 15)
            note("\(name): press \(attempt) -> \(opened ? "open" : "not open")")
        }
        guard waitFor(app, "FROM ORBIT", 20, "\(name)-review") else { return nil }
        settle(3)
        measure(app, name)
        return app
    }

    /// The sheet's frame as the layout sees it: from its heading's badge to its Close.
    private func measure(_ app: XCUIApplication, _ name: String) {
        let window = app.windows.firstMatch.frame
        let badge = element(app, "FROM ORBIT").frame
        let close = app.buttons["Close"].firstMatch
        note("\(name): window \(window) badge \(badge) close \(close.exists ? "\(close.frame)" : "none")")
    }

    /// One column: the plan's head under the decision's, at the same left edge.
    private func assertOneColumn(_ app: XCUIApplication, _ name: String, plan words: String) {
        let done = element(app, "Done when"), plan = element(app, words)
        _ = plan.waitForExistence(timeout: 10)
        note("\(name): Done when \(done.frame) \(words) \(plan.frame)")
        XCTAssertTrue(done.exists && plan.exists, "\(name): both heads are drawn")
        XCTAssertGreaterThan(plan.frame.minY, done.frame.maxY, "\(name): the plan comes after the decision")
        XCTAssertEqual(plan.frame.minX, done.frame.minX, accuracy: 2, "\(name): in the same column")
    }

    /// Two columns: the plan's head at the left, level with the decision's at the right.
    private func assertTwoColumns(_ app: XCUIApplication, _ name: String, plan words: String) {
        let done = element(app, "Done when"), plan = element(app, words)
        _ = plan.waitForExistence(timeout: 10)
        note("\(name): Done when \(done.frame) \(words) \(plan.frame)")
        XCTAssertTrue(done.exists && plan.exists, "\(name): both heads are drawn")
        XCTAssertGreaterThan(done.frame.minX, plan.frame.minX + 600, "\(name): the decision is right of the 680 pt plan column")
        XCTAssertLessThan(plan.frame.minY, done.frame.maxY + 200, "\(name): the plan starts at the top, beside the decision")
    }

    private func assertNo(_ app: XCUIApplication, _ words: [String], _ what: String) {
        for w in words {
            let there = element(app, w).exists
            note("\(what): \(w) \(there ? "SHOWN" : "absent")")
            XCTAssertFalse(there, "\(what): \(w)")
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

    // MARK: driving

    private func open(session key: String, _ name: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-shots.server", seeded("SHOTS_SERVER"), "-shots.email", seeded("SHOTS_EMAIL"),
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
                       _ name: String, dx: CGFloat = 0.5) {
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
            let step = Swift.max(60, Swift.min(400, distance + 20))
            let start = window.coordinate(withNormalizedOffset: CGVector(dx: dx, dy: below ? 0.6 : 0.35))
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
