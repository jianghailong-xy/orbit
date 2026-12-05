import XCTest

// TEMPORARY evidence probe (see ../README.md). Drives the real shared sources against stub.py — a
// server that sends no `coordinatorEnabled` and no `automatic` — and photographs, light and dark, the
// frames of docs/mocks/all-projects-automatic the iPhone and the Mac draw: How it runs with its summary
// headline and a Coordinator row in place of the Automatic switch (① ②), the start card with no switch
// row, opening on the coordinator's sentence, asked and not asked (③), and the amber no-merge-check
// warning (④). Every state a picture is meant to show is asserted, and so is the switch's absence; what
// Start sent is read back from the stub, and must carry no `automatic`.
final class AutoOffShotTests: ProbeCase {

    #if os(iOS)
    private let platform = "ios"
    #else
    private let platform = "mac"
    #endif

    private let appearances: [(dark: Bool, name: String)] = [(false, "light"), (true, "dark")]

    // MARK: helpers

    /// Words that must be on screen for the picture about to be taken.
    private func expect(_ app: XCUIApplication, _ words: String, _ name: String, timeout: TimeInterval = 15) {
        if appears(app, words, timeout: timeout) {
            note("\(name): shows \(words.debugDescription)")
        } else {
            write(app.debugDescription, "missing-\(name).txt")
            XCTFail("\(name): \(words.debugDescription) never showed")
        }
    }

    /// Words that must NOT be on screen.
    private func expectNo(_ app: XCUIApplication, _ words: String, _ name: String) {
        if element(app, containing: words).exists {
            write(app.debugDescription, "unexpected-\(name).txt")
            XCTFail("\(name): \(words.debugDescription) is on screen")
        } else {
            note("\(name): no \(words.debugDescription)")
        }
    }

    /// No surface offers the switch: no toggle named Automatic (a switch on the phone, a checkbox to
    /// the Mac's accessibility), and no row whose label is the word alone.
    private func noAutomaticSwitch(_ app: XCUIApplication, _ name: String) {
        let named = NSPredicate(format: "label == %@", "Automatic")
        let toggles = app.switches.matching(named).count + app.checkBoxes.matching(named).count
            + app.staticTexts.matching(named).count
        if toggles > 0 {
            write(app.debugDescription, "switch-\(name).txt")
            XCTFail("\(name): \(toggles) element(s) named Automatic")
        } else {
            note("\(name): no Automatic switch (\(app.switches.count) switch(es), \(app.checkBoxes.count) checkbox(es) on screen)")
        }
    }

    /// Scroll until these words sit between `top` and `bottom`.
    private func bring(_ app: XCUIApplication, _ words: String, between top: CGFloat, and bottom: CGFloat,
                       _ name: String) {
        bring(app, element(app, containing: words), between: top, and: bottom, name)
    }

    /// Scroll a Mac sheet's form to its end: the window-level scroll `bring` uses does not reach the
    /// sheet's own scroll view (run 47485179057's footnote frames were the sheet's top).
    private func scrollSheetToEnd(_ app: XCUIApplication) {
        #if os(macOS)
        let form = app.sheets.firstMatch.scrollViews.firstMatch
        if form.exists {
            form.scroll(byDeltaX: 0, deltaY: -2000)
            settle(1)
        } else {
            note("no sheet scroll view to scroll")
        }
        #endif
    }

    /// A picture of what is up: the window on the phone, the whole screen on the Mac (a sheet is a
    /// window of its own there).
    private func picture(_ app: XCUIApplication, _ name: String, dark: Bool) {
        let file = "\(platform)-\(name)-\(dark ? "dark" : "light")"
        #if os(iOS)
        shot(app, file)
        #else
        screen(file)
        #endif
    }

    /// The first button whose label begins with these words, brought between `top` and `bottom`.
    private func button(_ app: XCUIApplication, _ words: String, between top: CGFloat = 140,
                        and bottom: CGFloat = 640, _ name: String) -> XCUIElement? {
        guard waitUntil(20, { !buttons(app, beginning: words).isEmpty }),
              let found = buttons(app, beginning: words).first else {
            write(app.debugDescription, "no-button-\(name).txt")
            XCTFail("\(name): no button beginning \(words.debugDescription)")
            return nil
        }
        bring(app, found, between: top, and: bottom, name)
        return found
    }

    /// The decoded bodies the stub was sent at this door.
    private func bodies(_ door: String) -> [String] {
        requestsLog().split(separator: "\n").map(String.init).filter { $0.contains("BODY \(door)") }
    }

    // MARK: ① ② — How it runs on a started project branch with a merge check

    func test0HowItRunsHasACoordinatorRowAndTheSummaryHeadline() throws {
        for (dark, look) in appearances {
            let name = "01-\(look)"
            let app = launch("P1", until: "Payments gateway rollout", dark: dark, name)
            expect(app, "The coordinator runs it for you", name, timeout: 30)
            bring(app, "A project branch ·", between: 120, and: 360, name)
            expect(app, "tasks at a time", name)
            expect(app, "Coordinator", name)
            expect(app, "The coordinator runs it for you", name)
            noAutomaticSwitch(app, name)
            picture(app, "01-how-it-runs-project-branch", dark: dark)
            app.terminate()
        }
    }

    // MARK: ① ② — directly into master: the headline is the line, the sentence the main line's

    func test1HowItRunsOnMainSaysTheLine() throws {
        for (dark, look) in appearances {
            let name = "02-\(look)"
            let app = launch("P6", until: "Billing emails", dark: dark, name)
            expect(app, "The coordinator runs it for you", name, timeout: 30)
            bring(app, "Merging into master always asks you", between: 200, and: 600, name)
            expect(app, "Directly into master", name)
            expect(app, "Coordinator", name)
            noAutomaticSwitch(app, name)
            picture(app, "02-how-it-runs-main", dark: dark)
            app.terminate()
        }
    }

    // MARK: ④ — no merge check: the amber warning with nothing about Automatic

    func test2NoMergeCheckIsAmberWithoutTheSwitch() throws {
        for (dark, look) in appearances {
            let name = "04-\(look)"
            let app = launch("P3", until: "Checkout redesign", dark: dark, name)
            expect(app, "The coordinator runs it for you", name, timeout: 30)
            let warning = "No merge check: the branch merges into master with nothing run on the combined tree."
            bring(app, warning, between: 260, and: 700, name)
            expect(app, warning, name)
            noAutomaticSwitch(app, name)
            picture(app, "04-no-merge-check", dark: dark)
            app.terminate()
        }
    }

    // MARK: ② — a project with no repository: "Not code"

    func test3AProjectWithNoRepositorySaysNotCode() throws {
        for (dark, look) in appearances {
            let name = "02b-\(look)"
            let app = launch("P4", until: "Docs site", dark: dark, name)
            expect(app, "The coordinator runs it for you", name, timeout: 30)
            bring(app, "Not code", between: 120, and: 420, name)
            expect(app, "Not code", name)
            noAutomaticSwitch(app, name)
            picture(app, "02b-not-code", dark: dark)
            app.terminate()
        }
    }

    // MARK: ③ — the owner's own Start…, not asked, on a project with no coordinator yet

    func test4TheOwnersStartCardHasNoSwitchRow() throws {
        for (dark, look) in appearances {
            let name = "03-\(look)"
            let app = launch("P2", until: "Refund service", dark: dark, name)
            guard let start = button(app, "Start…", "\(name)-start-row") else { return }
            press(start)
            expect(app, "Tasks land on", name, timeout: 30)
            bring(app, "The coordinator decides when each task is done", between: 140, and: 420, name)
            expect(app, "This project has no coordinator yet.", name)
            // The Mac draws the head upper-cased, and accessibility reads it so: the rows under it.
            expect(app, "you confirm it", name)
            expect(app, "Any change to the criteria", name)
            noAutomaticSwitch(app, name)
            expectNo(app, "You decide when each task is done", name)
            picture(app, "03-start-card-not-asked", dark: dark)
            bring(app, "You can change any of these later on the project page.", between: 200, and: 700, name)
            scrollSheetToEnd(app)
            expect(app, "You can change any of these later on the project page.", name)
            picture(app, "03-start-card-not-asked-footnote", dark: dark)

            // Start: the body carries no `automatic`, and the started record (which has none) draws How it runs.
            guard let go = button(app, "Start the project", between: 100, and: 900, "\(name)-press") else { return }
            press(go)
            settle(3)
            let sent = bodies("/api/projects/P2/start")
            note("start bodies: \(sent)")
            XCTAssertFalse(sent.isEmpty, "\(name): Start sent nothing")
            XCTAssertFalse(sent.contains { $0.contains("automatic") }, "\(name): Start sent automatic: \(sent)")
            expect(app, "The coordinator runs it for you", "\(name)-started", timeout: 30)
            noAutomaticSwitch(app, "\(name)-started")
            picture(app, "03-started", dark: dark)
            app.terminate()
        }
    }

    // MARK: ③ — the coordinator's request, asked: its footnote, and a Start that sends no automatic

    func test5TheCoordinatorsRequestHasNoSwitchRow() throws {
        for (dark, look) in appearances {
            let name = "05-\(look)"
            let app = launch("P5", session: "C5", until: "Start this project?", dark: dark, name)
            let preview = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "View details")).firstMatch
            if preview.waitForExistence(timeout: 20) {
                bring(app, preview, between: 120, and: 760, "\(name)-preview")
                press(preview)
                settle(1.5)
            } else {
                write(app.debugDescription, "no-preview-\(name).txt")
                XCTFail("\(name): the card's preview never showed")
            }
            expect(app, "Tasks land on", name, timeout: 20)
            bring(app, "The coordinator decides when each task is done", between: 140, and: 420, name)
            expectNo(app, "This project has no coordinator yet.", name)
            noAutomaticSwitch(app, name)
            picture(app, "05-coordinator-request", dark: dark)
            let footnote = "These settings are the coordinator’s suggestion. You can change any of them later on the project page."
            bring(app, footnote, between: 200, and: 700, name)
            scrollSheetToEnd(app)
            expect(app, footnote, name)
            picture(app, "05-coordinator-request-footnote", dark: dark)

            guard let go = button(app, "Start the project", between: 100, and: 900, "\(name)-press") else { return }
            press(go)
            settle(3)
            let sent = bodies("/api/projects/P5/start")
            note("start bodies: \(sent)")
            XCTAssertTrue(sent.contains { $0.contains("\"requestId\": \"I5\"") }, "\(name): Start did not answer I5: \(sent)")
            XCTAssertFalse(sent.contains { $0.contains("automatic") }, "\(name): Start sent automatic: \(sent)")
            app.terminate()
        }
    }
}
