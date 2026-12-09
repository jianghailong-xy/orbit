import XCTest

// TEMPORARY evidence probe (task 3504rqYd0etdB6vBq0Sby, never merged). Drives the guest view of the iPhone app and
// the Mac app (the real shells and shared sources) signed in to a real apiserver as the guest the seed made, the way
// a person would: reads the idle composer, types a draft, presses ✦ Optimize (the stub DeepSeek answers through the
// guest route), uses it, quotes a message with Reply, and in the second session meets the day's ✦ limit (the real
// route's 429). Each step is an XCTAttachment screenshot; each check is a PASS/FAIL line in the notes.
final class GuestShotTests: XCTestCase {
    var notes: [String] = []
    var app: XCUIApplication!
    let env = ProcessInfo.processInfo.environment

    override func setUp() { continueAfterFailure = true }

    override func tearDown() {
        let attachment = XCTAttachment(string: notes.joined(separator: "\n"))
        attachment.name = "notes-\(name.components(separatedBy: CharacterSet.alphanumerics.inverted).joined())"
        attachment.lifetime = .keepAlways
        add(attachment)
        app?.terminate()
    }

    func note(_ line: String) {
        notes.append(line)
        NSLog("GUESTSHOT-TEST %@", line)
    }

    func check(_ what: String, _ ok: Bool) {
        note("\(ok ? "PASS" : "FAIL") \(what)")
        if !ok { XCTFail(what) }
    }

    func launch(session: String) {
        app = XCUIApplication()
        app.launchArguments = ["-probe.server", env["GUESTSHOT_SERVER"] ?? "http://127.0.0.1:38080",
                               "-probe.email", env["GUESTSHOT_EMAIL"] ?? "",
                               "-probe.password", env["GUESTSHOT_PASSWORD"] ?? "",
                               "-probe.session", session,
                               "-ApplePersistenceIgnoreState", "YES",
                               // The first test's sign-in leaves orbit.wasSignedIn behind; with no token in the
                               // probe's in-memory store a warm launch would sign itself out. Start cold every time.
                               "-orbit.wasSignedIn", "NO",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        #if os(macOS)
        app.launchArguments += ["-shell.sidebarVisible", "NO"]
        #endif
        app.launch()
        #if os(macOS)
        if !waitUntil(15, { self.app.windows.count > 0 }) { app.typeKey("n", modifierFlags: .command) }
        #endif
    }

    func shot(_ name: String, settle: Double = 1.5) {
        Thread.sleep(forTimeInterval: settle)
        #if os(macOS)
        let picture = app.windows.firstMatch.exists ? app.windows.firstMatch.screenshot() : XCUIScreen.main.screenshot()
        #else
        let picture = XCUIScreen.main.screenshot()
        #endif
        let attachment = XCTAttachment(screenshot: picture)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        note("shot \(name)")
    }

    func dump(_ name: String) {
        let attachment = XCTAttachment(string: app.debugDescription)
        attachment.name = "tree-\(name)"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func waitUntil(_ timeout: TimeInterval, _ condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            if condition() { return true }
            Thread.sleep(forTimeInterval: 0.5)
        } while Date() < deadline
        return false
    }

    /// Any element whose label (or, on a Mac, value) contains these words.
    func text(_ words: String) -> XCUIElement {
        let byLabel = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
        #if os(macOS)
        if !byLabel.exists {
            let byValue = app.staticTexts.matching(NSPredicate(format: "value CONTAINS %@", words)).firstMatch
            if byValue.exists { return byValue }
        }
        #endif
        return byLabel
    }

    @discardableResult
    func shows(_ words: String, timeout: TimeInterval = 30) -> Bool {
        let ok = waitUntil(timeout) { self.text(words).exists }
        if !ok { dump("missing-\(words.prefix(20).filter { $0.isLetter })") }
        return ok
    }

    func byID(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

    /// The guest's box: a vertical TextField, a text view on iOS and a text field on a Mac.
    var box: XCUIElement {
        let field = app.textFields["Message"].firstMatch
        if field.exists { return field }
        let view = app.textViews["Message"].firstMatch
        return view.exists ? view : app.textViews.allElementsBoundByIndex.last ?? field
    }

    func type(_ words: String) {
        let field = box
        #if os(macOS)
        field.click()
        #else
        field.tap()
        #endif
        field.typeText(words)
    }

    func press(_ element: XCUIElement) {
        #if os(macOS)
        element.click()
        #else
        element.tap()
        #endif
    }

    // MARK: the walks

    func testSharedSessionComposer() {
        let session = env["GUESTSHOT_SESSION_A"] ?? ""
        launch(session: session)
        check("the guest view opened on the shared session", shows("Could you also check the PDF export", timeout: 60))
        check("the read-only limits line reads the owner's limits",
              shows("Lin Wei\u{2019}s agent \u{00B7} Auto \u{00B7} Lin Wei approves risky steps"))
        for owner in ["Permission mode", "Model", "Stop", "Plan usage", "Context"] {
            check("no \(owner) control in the guest composer", !app.buttons[owner].exists)
        }
        check("the guest's own message reads You", shows("You", timeout: 5))
        shot("01-idle")

        type("fix the pdf one the same way and rerun both")
        let optimize = byID("composer.optimize")
        check("✦ Optimize is offered on a draft", waitUntil(10) { optimize.exists })
        shot("02a-draft-with-optimize")
        press(optimize)
        check("the ✦ card came back from the guest route", shows("Optimized prompt", timeout: 40))
        check("its words are the optimizer's", shows("make its test wait", timeout: 5))
        shot("02-optimize-card")

        let use = app.buttons["Use"].firstMatch
        if waitUntil(5, { use.exists }) { press(use) } else { note("MISSING Use"); dump("no-use") }
        check("Use put the optimized prompt in the box and offers Undo", shows("Undo", timeout: 10))
        shot("02b-used")

        let replies = app.descendants(matching: .any).matching(identifier: "guest-reply").allElementsBoundByIndex
        note("reply buttons: \(replies.count)")
        check("Reply is offered on the conversation's messages", !replies.isEmpty)
        if let last = replies.last(where: { $0.isHittable }) ?? replies.last {
            press(last)
            // The iPhone's transcript builds only the rows on screen, so the last Reply found may be an earlier
            // message's: any message's quote above the box is the behaviour under test.
            check("the quote sits above the box", shows("Replying to: \"", timeout: 10))
        }
        shot("03-reply-to")
    }

    func testDailyLimit() {
        let session = env["GUESTSHOT_SESSION_B"] ?? ""
        launch(session: session)
        check("the second shared session opened", shows("Here is a first draft", timeout: 60))
        check("its limits line reads its own mode",
              shows("Lin Wei\u{2019}s agent \u{00B7} Accept edits \u{00B7} Lin Wei approves risky steps"))
        type("tighten the fixes section")
        let optimize = byID("composer.optimize")
        if waitUntil(10, { optimize.exists }) { press(optimize) } else { note("MISSING ✦"); dump("no-optimize") }
        check("past the day's 100 the server's sentence shows", shows("100 drafts in this conversation today", timeout: 30))
        shot("04-daily-limit")
    }
}
