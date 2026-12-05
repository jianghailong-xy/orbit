import XCTest

// T10, PRE-CHANGE build (0fd4f388ff): How it runs still has the Automatic switch. Turn it off and
// photograph the refusal (the server answers 409 PROJECT_ALWAYS_AUTOMATIC), then the page reopened.
final class OldSwitchOffTests: ProbeCase {
    #if os(iOS)
    private let platform = "ios"
    private let project = "359dZaaBI6cLbA4nPzkXR"
    private let title = "T10 Old iPhone build"
    #else
    private let platform = "mac"
    private let project = "359dZakntS5YaI1DPfbLd"
    private let title = "T10 Old Mac build"
    #endif

    private func picture(_ app: XCUIApplication, _ name: String, dark: Bool) {
        let file = "\(platform)-\(name)-\(dark ? "dark" : "light")"
        write(app.debugDescription, "\(file).txt")
        shot(app, file)
        note("PICTURE \(file).png")
    }

    private func toggle(_ app: XCUIApplication) -> XCUIElement {
        let named = NSPredicate(format: "label == %@", "Automatic")
        #if os(iOS)
        return app.switches.matching(named).firstMatch
        #else
        let sw = app.switches.matching(named).firstMatch
        return sw.exists ? sw : app.checkBoxes.matching(named).firstMatch
        #endif
    }

    private func value(_ e: XCUIElement) -> String { e.exists ? "\(e.value ?? "nil")" : "absent" }

    func testOldSwitchOffIsRefused() throws {
        for (dark, look) in [(false, "light"), (true, "dark")] {
            let name = "10-\(look)"
            let app = launch(project, until: title, dark: dark, name)
            let sw = toggle(app)
            _ = sw.waitForExistence(timeout: 30)
            bring(app, sw, between: 160, and: 560, name)
            note("\(name): Automatic switch value \(value(sw))")
            picture(app, "10-old-switch-on", dark: dark)

            let n11 = "11-\(look)"
            #if os(iOS)
            // A switch's tap lands on its knob side.
            sw.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)).tap()
            #else
            sw.click()
            #endif
            note("\(n11): pressed the switch")
            settle(1)
            note("\(n11): value right after press \(value(sw))")
            settle(3)
            note("\(n11): value after 4s \(value(sw))")
            let notices = app.staticTexts.allElementsBoundByIndex.filter { $0.exists }.map(\.label)
                .filter { $0.localizedCaseInsensitiveContains("automatic") || $0.localizedCaseInsensitiveContains("always")
                    || $0.localizedCaseInsensitiveContains("couldn") || $0.localizedCaseInsensitiveContains("409") }
            note("\(n11): texts mentioning automatic/always/couldn/409: \(notices)")
            picture(app, "11-old-switch-off-refused", dark: dark)
            app.terminate()

            let n12 = "12-\(look)"
            let app2 = launch(project, until: title, dark: dark, n12)
            let sw2 = toggle(app2)
            _ = sw2.waitForExistence(timeout: 30)
            bring(app2, sw2, between: 160, and: 560, n12)
            settle(2)
            note("\(n12): Automatic switch value after reopening \(value(sw2))")
            picture(app2, "12-old-after-reload", dark: dark)
            app2.terminate()
        }
    }
}
