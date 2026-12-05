import XCTest

// T10 real-stack walk: the NEW build's How it runs, start card, merge card, receipt and started card,
// against the isolated stack. Every frame asserts no "Automatic" switch and keeps the visible text.
final class RealStackShotTests: ProbeCase {

    #if os(iOS)
    private let platform = "ios"
    private let startProject = "359dZa3iZW0tyhZ0lvGvM"   // T10 Start from iPhone
    private let startName = "T10 Start from iPhone"
    #else
    private let platform = "mac"
    private let startProject = "359dZa78AhguAFXxsuEVo"   // T10 Start from Mac
    private let startName = "T10 Start from Mac"
    #endif
    private let clean = "359dZwd90Wgqa5VlUUW6C"
    private let cleanCoordinator = "359dZwetm6Lcogh9ocHod"
    private let mainLine = "359dZwn5M4ydpIehcWjkf"
    private let noCheck = "359dZav2b9CPUErcyViIz"

    private let appearances: [(dark: Bool, name: String)] = [(false, "light"), (true, "dark")]

    private func expect(_ app: XCUIApplication, _ words: String, _ name: String, timeout: TimeInterval = 15) {
        if appears(app, words, timeout: timeout) {
            note("\(name): FOUND \(words.debugDescription)")
        } else {
            write(app.debugDescription, "missing-\(name).txt")
            note("\(name): MISSING \(words.debugDescription)")
            XCTFail("\(name): \(words.debugDescription) never showed")
        }
    }

    /// Soft: recorded, not failed (for alternatives).
    @discardableResult
    private func seen(_ app: XCUIApplication, _ words: String, _ name: String, timeout: TimeInterval = 3) -> Bool {
        let ok = appears(app, words, timeout: timeout)
        note("\(name): \(ok ? "FOUND" : "absent") \(words.debugDescription)")
        return ok
    }

    private func noAutomaticSwitch(_ app: XCUIApplication, _ name: String) {
        let named = NSPredicate(format: "label == %@", "Automatic")
        let toggles = app.switches.matching(named).count + app.checkBoxes.matching(named).count
            + app.staticTexts.matching(named).count
        if toggles > 0 {
            write(app.debugDescription, "switch-\(name).txt")
            XCTFail("\(name): \(toggles) element(s) named Automatic")
        } else {
            note("\(name): no Automatic switch/checkbox/text (\(app.switches.count) switch(es), \(app.checkBoxes.count) checkbox(es) on screen)")
        }
    }

    private func bring(_ app: XCUIApplication, _ words: String, between top: CGFloat, and bottom: CGFloat,
                       _ name: String) {
        bring(app, element(app, containing: words), between: top, and: bottom, name)
    }

    private func scrollSheetToEnd(_ app: XCUIApplication) {
        #if os(macOS)
        let form = app.sheets.firstMatch.scrollViews.firstMatch
        if form.exists { form.scroll(byDeltaX: 0, deltaY: -2000); settle(1) }
        #endif
    }

    /// Scroll toward the top (earlier transcript) until the words exist.
    private func scrollUpUntil(_ app: XCUIApplication, _ words: String, _ name: String, tries: Int = 30) {
        for i in 0..<tries {
            if element(app, containing: words).exists { note("\(name): found after \(i) scroll(s) up"); return }
            #if os(iOS)
            let w = app.windows.firstMatch
            let start = w.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 400)),
                        withVelocity: .fast, thenHoldForDuration: 0.2)
            #else
            let p = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: macScrollX, dy: 0.5))
            p.hover(); p.scroll(byDeltaX: 0, deltaY: 800)
            #endif
            settle(0.6)
        }
        note("\(name): \(words.debugDescription) not found scrolling up")
    }

    private func picture(_ app: XCUIApplication, _ name: String, dark: Bool, window: Bool = false) {
        let file = "\(platform)-\(name)-\(dark ? "dark" : "light")"
        write(app.debugDescription, "\(file).txt")
        #if os(iOS)
        shot(app, file)
        #else
        if window { shot(app, file) } else { screen(file) }
        #endif
        note("PICTURE \(file).png")
    }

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

    // 01
    func test01HowItRunsCleanProjectBranch() throws {
        for (dark, look) in appearances {
            let name = "01-\(look)"
            let app = launch(clean, until: "T10 Clean project branch", dark: dark, name)
            seen(app, "Open coordinator", name, timeout: 30)
            bring(app, "A project branch ·", between: 120, and: 360, name)
            expect(app, "A project branch ·", name)
            expect(app, "tasks at a time", name)
            expect(app, "Coordinator", name)
            seen(app, "The coordinator runs it for you", name)
            seen(app, "Merge check", name)
            seen(app, "test -f A11_STACK_NOTES.md", name)
            noAutomaticSwitch(app, name)
            picture(app, "01-how-it-runs-clean", dark: dark, window: true)
            bring(app, "test -f A11_STACK_NOTES.md", between: 200, and: 650, "\(name)-mergecheck")
            seen(app, "test -f A11_STACK_NOTES.md", "\(name)-mergecheck")
            noAutomaticSwitch(app, "\(name)-mergecheck")
            picture(app, "01b-merge-check-row", dark: dark, window: true)
            app.terminate()
        }
    }

    // 02
    func test02HowItRunsMainLine() throws {
        for (dark, look) in appearances {
            let name = "02-\(look)"
            let app = launch(mainLine, until: "T10 Main line", dark: dark, name)
            seen(app, "Open coordinator", name, timeout: 30)
            bring(app, "The agent pushes it", between: 200, and: 650, name)
            expect(app, "Directly into main", name)
            expect(app, "The agent pushes it", name)
            seen(app, "Merging into main always asks you", name)
            noAutomaticSwitch(app, name)
            picture(app, "02-how-it-runs-main-line", dark: dark, window: true)
            app.terminate()
        }
    }

    // 03
    func test03NoMergeCheckWarning() throws {
        for (dark, look) in appearances {
            let name = "03-\(look)"
            let app = launch(noCheck, until: "T10 No merge check", dark: dark, name)
            let warning = "No merge check: the branch merges into main with nothing run on the combined tree."
            seen(app, "Open coordinator", name, timeout: 30)
            bring(app, warning, between: 260, and: 700, name)
            expect(app, warning, name)
            noAutomaticSwitch(app, name)
            picture(app, "03-no-merge-check", dark: dark, window: true)
            app.terminate()
        }
    }

    // 04 + 05 (Start is pressed once, on the dark pass; light 05 is a relaunch afterwards)
    func test04StartCardAndStart() throws {
        for (dark, look) in appearances {
            let name = "04-\(look)"
            let app = launch(startProject, until: startName, dark: dark, name)
            guard let start = button(app, "Start…", "\(name)-start-row") else { return }
            press(start)
            settle(1.5)
            // A workspace choice, if the card asks for one.
            let ws = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "a11-sandbox")).firstMatch
            if ws.exists && !appears(app, "Tasks land on", timeout: 3) { note("\(name): choosing a11-sandbox"); press(ws); settle(1.5) }
            expect(app, "Tasks land on", name, timeout: 30)
            bring(app, "The coordinator decides when each task is done", between: 140, and: 460, name)
            expect(app, "The coordinator decides when each task is done", name)
            seen(app, "This project has no coordinator yet.", name)
            seen(app, "Comes to you", name)
            seen(app, "COMES TO YOU", name)
            seen(app, "you confirm it", name)
            seen(app, "Any change to the criteria", name)
            seen(app, "Opens a coordinator", name)
            seen(app, "opens a coordinator", name)
            noAutomaticSwitch(app, name)
            picture(app, "04-start-card", dark: dark)
            let suggested = "These settings are the coordinator’s suggestion. You can change any of them later on the project page."
            let notAsked = "You can change any of these later on the project page."
            if !element(app, containing: suggested).exists {
                bring(app, notAsked, between: 200, and: 700, name)
            }
            scrollSheetToEnd(app)
            seen(app, suggested, "\(name)-footnote")
            seen(app, notAsked, "\(name)-footnote")
            seen(app, "pening a coordinator", "\(name)-footnote")
            seen(app, "pens a coordinator", "\(name)-footnote")
            noAutomaticSwitch(app, "\(name)-footnote")
            picture(app, "04b-start-card-footnote", dark: dark)
            if !dark { app.terminate(); continue }

            guard let go = button(app, "Start the project", between: 100, and: 900, "\(name)-press") else { return }
            note("\(name): PRESSING Start the project")
            press(go)
            settle(4)
            seen(app, "The coordinator runs it for you", "05-dark", timeout: 30)
            seen(app, "A project branch ·", "05-dark")
            seen(app, "Directly into main", "05-dark")
            noAutomaticSwitch(app, "05-dark")
            picture(app, "05-after-start", dark: true, window: true)
            app.terminate()
        }
        let app = launch(startProject, until: startName, dark: false, "05-light")
        seen(app, "The coordinator runs it for you", "05-light", timeout: 30)
        seen(app, "A project branch ·", "05-light")
        seen(app, "Start…", "05-light")
        noAutomaticSwitch(app, "05-light")
        picture(app, "05-after-start", dark: false, window: true)
        app.terminate()
    }

    // 06
    func test06MainLineMergeCard() throws {
        for (dark, look) in appearances {
            let name = "06-\(look)"
            let app = launch(mainLine, sessions: mainLine, until: "T10 Main line", dark: dark, name)
            let reason = "Asks you because this project lands directly on main, where no merge happens by itself."
            seen(app, "Merge ", name, timeout: 30)
            bring(app, reason, between: 140, and: 700, name)
            expect(app, reason, name, timeout: 20)
            seen(app, "into main?", name)
            seen(app, "Let the agent push instead", name)
            noAutomaticSwitch(app, name)
            picture(app, "06-main-line-merge-card", dark: dark, window: true)
            app.terminate()
        }
    }

    // 07 + 08 + 09 — the clean branch's coordinator conversation
    func test07ReceiptAndStartedCard() throws {
        for (dark, look) in appearances {
            let name = "07-\(look)"
            let app = launch(clean, session: cleanCoordinator, until: "T10 Clean project branch", dark: dark, name)
            settle(3)
            let line = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Merged into main")).firstMatch
            if line.waitForExistence(timeout: 20) {
                note("\(name): receipt line label \(line.label.debugDescription)")
                bring(app, line, between: 140, and: 700, name)
                seen(app, "automatically", name)
                noAutomaticSwitch(app, name)
                picture(app, "07-receipt-line-in-conversation", dark: dark, window: true)
                press(line)
                settle(2)
                expect(app, "Merged into main automatically", "\(name)-sheet")
                expect(app, "by Orbit", "\(name)-sheet")
                seen(app, "FROM ORBIT", "\(name)-sheet")
                seen(app, "From Orbit", "\(name)-sheet")
                noAutomaticSwitch(app, "\(name)-sheet")
                picture(app, "07b-merge-receipt", dark: dark)
                // 09: the receipt's foot opens the round's landing, if it names one.
                let landing = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "landing")).firstMatch
                if landing.exists {
                    note("09-\(look): landing link \(landing.label.debugDescription)")
                    bring(app, landing, between: 100, and: 800, "09-\(look)")
                    press(landing); settle(3)
                    seen(app, "From Orbit", "09-\(look)", timeout: 10)
                    seen(app, "Run by Orbit", "09-\(look)")
                    noAutomaticSwitch(app, "09-\(look)")
                    picture(app, "09-landing-trigger", dark: dark)
                } else {
                    note("09-\(look): the receipt names no landing link")
                }
                app.terminate()
            } else {
                write(app.debugDescription, "no-receipt-\(name).txt")
                XCTFail("\(name): no receipt line in the conversation")
                app.terminate()
            }

            let name8 = "08-\(look)"
            let app2 = launch(clean, session: cleanCoordinator, until: "T10 Clean project branch", dark: dark, name8)
            settle(3)
            scrollUpUntil(app2, "Project started", name8)
            bring(app2, "Project started", between: 140, and: 500, name8)
            expect(app2, "Project started", name8)
            let started = element(app2, containing: "Project started")
            note("\(name8): started label \(started.exists ? started.label.debugDescription : "-")")
            noAutomaticSwitch(app2, name8)
            let anyAutomatic = app2.descendants(matching: .any)
                .matching(NSPredicate(format: "label CONTAINS %@", "Automatic")).allElementsBoundByIndex
                .filter { $0.exists }.map(\.label)
            note("\(name8): labels containing \"Automatic\": \(anyAutomatic)")
            picture(app2, "08-started-card", dark: dark, window: true)
            app2.terminate()
        }
    }
    // 05b — How it runs on the project just started from this client
    func test05bHowItRunsAfterStart() throws {
        for (dark, look) in appearances {
            let name = "05b-\(look)"
            let app = launch(startProject, until: startName, dark: dark, name)
            bring(app, "The coordinator runs it for you", between: 300, and: 800, name)
            expect(app, "The coordinator runs it for you", name)
            seen(app, "Directly into main", name)
            seen(app, "A project branch ·", name)
            seen(app, "Start…", name)
            noAutomaticSwitch(app, name)
            picture(app, "05b-how-it-runs-after-start", dark: dark, window: true)
            app.terminate()
        }
    }

    // 09 — the clean branch's merge round's landing session (the receipt's "Open landing" hands the
    // orbit link to the installed Orbit app, not this probe, so the probe opens the session itself).
    func test09LandingTrigger() throws {
        for (dark, look) in appearances {
            let name = "09-\(look)"
            let app = launch(clean, session: "c60135f1-0cfe-45ac-a420-5df89b6c2c1d", until: "Merge", dark: dark, name)
            settle(4)
            seen(app, "From Orbit", name, timeout: 10)
            seen(app, "FROM ORBIT", name)
            seen(app, "Run by Orbit", name)
            seen(app, "Landing", name)
            seen(app, "automatically", name)
            seen(app, "Merged into", name)
            noAutomaticSwitch(app, name)
            picture(app, "09-landing-session", dark: dark)
            app.terminate()
        }
    }
}
