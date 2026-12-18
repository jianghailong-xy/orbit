import XCTest

// TEMPORARY evidence probe (never merged): the iPhone project sessions page's landing card awaiting the
// owner at default, Accessibility Medium and Accessibility XL text sizes. Asserts the card and both
// owner buttons stay inside the 402 pt screen; the default layout keeps the seal on its own line above
// both buttons on one row.
final class LandingCardAccessibilityTests: ProbeCase {
    private let titleText = "Ready to merge into main"
    private let declineLabel = "Decline…"
    private let approveLabel = "Merge into main"
    private let sealText = "checks done on tree"

    private func open(_ name: String, category: String?) -> XCUIApplication {
        resetStub()
        let app = XCUIApplication()
        var args = ["-orbit.instance", "http://127.0.0.1:8765", "-probe.page", "sessions",
                    "-probe.fresh", "-ApplePersistenceIgnoreState", "YES",
                    "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        if let category { args += ["-UIPreferredContentSizeCategoryName", category] }
        app.launchArguments = args
        app.launch()
        dismissSystemPrompts()
        if !waitUntil(45, {
            self.element(app, containing: "Runner hardening").exists || self.element(app, containing: self.titleText).exists
        }) {
            write(app.debugDescription, "missing-project-\(name).txt")
            XCTFail("\(name): project sessions page never loaded")
        }
        if !element(app, containing: titleText).exists {
            for _ in 0..<14 {
                let window = app.windows.firstMatch
                let start = window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
                start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -200)),
                            withVelocity: .slow, thenHoldForDuration: 0.5)
                settle(1)
                if element(app, containing: titleText).exists { break }
            }
        }
        if !appears(app, titleText, timeout: 20) {
            write(app.debugDescription, "missing-card-\(name).txt")
            XCTFail("\(name): landing card never showed")
        }
        settle(3)
        return app
    }

    private func height(_ app: XCUIApplication) -> CGFloat { app.windows.firstMatch.frame.height }

    private func cardElement(_ app: XCUIApplication, inner: Bool) -> XCUIElement {
        let id = inner ? "landing-candidate-card-LC1" : "inline-landing-candidate-card"
        return app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func button(_ app: XCUIApplication, label: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    private func check(_ app: XCUIApplication, name: String, file: String) {
        let card = cardElement(app, inner: true)
        let outer = cardElement(app, inner: false)
        let decline = button(app, label: declineLabel)
        let approve = button(app, label: approveLabel)
        let seal = element(app, containing: sealText)
        let title = element(app, containing: titleText)

        // Top of the card for the main screenshot.
        if title.exists { bring(app, title, between: 80, and: height(app) - 180, "\(name)-title") }
        settle(1)
        note("\(name): card exists=\(card.exists) frame=\(card.exists ? "\(card.frame)" : "none")")
        note("\(name): outer card exists=\(outer.exists) frame=\(outer.exists ? "\(outer.frame)" : "none")")
        note("\(name): title frame=\(title.exists ? "\(title.frame)" : "none")")
        shot(app, file)

        // Scroll to the owner buttons for the footer screenshot and measurements.
        if approve.exists {
            bring(app, approve, between: 180, and: height(app) - 140, "\(name)-approve")
        } else {
            for _ in 0..<10 {
                let window = app.windows.firstMatch
                let start = window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
                start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -200)),
                            withVelocity: .slow, thenHoldForDuration: 0.5)
                settle(1)
                if approve.exists { break }
            }
        }
        settle(1)
        let screenWidth = app.windows.firstMatch.frame.width
        note("\(name): screen \(app.windows.firstMatch.frame) width=\(screenWidth)")
        note("\(name): card frame=\(card.exists ? "\(card.frame)" : "none")")
        note("\(name): outer card frame=\(outer.exists ? "\(outer.frame)" : "none")")
        note("\(name): seal exists=\(seal.exists) label=\(seal.exists ? seal.label : "none") frame=\(seal.exists ? "\(seal.frame)" : "none")")
        note("\(name): decline exists=\(decline.exists) hittable=\(decline.exists ? "\(decline.isHittable)" : "none") label=\(decline.exists ? decline.label : "none") frame=\(decline.exists ? "\(decline.frame)" : "none")")
        note("\(name): approve exists=\(approve.exists) hittable=\(approve.exists ? "\(approve.isHittable)" : "none") label=\(approve.exists ? approve.label : "none") frame=\(approve.exists ? "\(approve.frame)" : "none")")
        write(app.debugDescription, "\(name)-tree.txt")
        shot(app, "\(name)-footer")

        let width = screenWidth > 0 ? screenWidth : 402
        for (label, element) in [("outer card", outer), ("card", card)] {
            if element.exists {
                XCTAssertGreaterThanOrEqual(element.frame.minX, -0.5, "\(name): \(label) starts inside the screen")
                XCTAssertLessThanOrEqual(element.frame.maxX, width + 0.5, "\(name): \(label) ends inside the screen")
            } else if label == "outer card" {
                XCTFail("\(name): card element not found")
            }
        }
        for (label, button) in [("Decline", decline), ("Merge", approve)] {
            guard button.exists else { XCTFail("\(name): \(label) button missing"); continue }
            note("\(name): \(label) label '\(button.label)'")
            XCTAssertGreaterThanOrEqual(button.frame.minX, -0.5, "\(name): \(label) starts inside the screen")
            XCTAssertLessThanOrEqual(button.frame.maxX, width + 0.5, "\(name): \(label) ends inside the screen")
            XCTAssertTrue(button.isHittable, "\(name): \(label) is hittable/not clipped")
        }
        XCTAssertEqual(decline.exists ? decline.label : "", declineLabel, "\(name): Decline label intact")
        XCTAssertEqual(approve.exists ? approve.label : "", approveLabel, "\(name): Merge label intact")
        if seal.exists {
            XCTAssertGreaterThanOrEqual(seal.frame.minX, -0.5, "\(name): seal starts inside the screen")
            XCTAssertLessThanOrEqual(seal.frame.maxX, width + 0.5, "\(name): seal ends inside the screen")
        } else {
            XCTFail("\(name): seal missing")
        }
        if name == "ios-default" {
            XCTAssertTrue(seal.exists && decline.exists && approve.exists, "default: seal and buttons exist")
            if seal.exists, decline.exists, approve.exists {
                XCTAssertLessThanOrEqual(seal.frame.maxY, min(decline.frame.minY, approve.frame.minY) + 2,
                                         "default: seal on its own line above both buttons")
                XCTAssertLessThan(abs(decline.frame.midY - approve.frame.midY), 2,
                                  "default: Decline and Merge on one row")
                XCTAssertLessThan(decline.frame.maxX, approve.frame.minX,
                                  "default: Decline left of Merge")
            }
        }
    }

    func testDefault() {
        let app = open("ios-default", category: nil)
        check(app, name: "ios-default", file: "ios-default-landing-card")
        app.terminate()
    }

    func testAccessibilityMedium() {
        let app = open("ios-ax-medium", category: "UICTContentSizeCategoryAccessibilityM")
        check(app, name: "ios-ax-medium", file: "ios-ax-medium-landing-card")
        app.terminate()
    }

    func testAccessibilityXL() {
        let app = open("ios-ax-xl", category: "UICTContentSizeCategoryAccessibilityXL")
        check(app, name: "ios-ax-xl", file: "ios-ax-xl-landing-card")
        app.terminate()
    }
}
