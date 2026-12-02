import XCTest

// TEMPORARY probe (never merged): the approve sheet an `/enroll?code=…` link opens (AddRunnerSheet with an
// enrollCode), in its expired, pending and name-taken states, against stub.py's /api/runners/device/:code.
final class RegionShotTests: ProbeCase {
    private func open(_ code: String, dark: Bool = false, until words: String, _ name: String) -> XCUIApplication {
        resetStub()
        let app = XCUIApplication()
        app.launchArguments = ["-probe.enroll", code, "-orbit.instance", "http://127.0.0.1:8765",
                               "-ApplePersistenceIgnoreState", "YES", "-probe.fresh",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_GB"] + (dark ? ["-dark"] : [])
        app.launch()
        if !appears(app, words, timeout: 60) {
            note("\(name): \(words) never showed")
            write(app.debugDescription, "missing-\(name).txt")
            shot("\(name)-failed")
            XCTFail("\(name): \(words) never showed")
        }
        settle(3)
        write(app.debugDescription, "\(name)-tree.txt")
        return app
    }

    private func scrolled(_ app: XCUIApplication, _ name: String) {
        let window = app.windows.firstMatch
        let start = window.coordinate(withNormalizedOffset: CGVector(dx: 0.04, dy: 0.75))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -420)),
                    withVelocity: .slow, thenHoldForDuration: 0.6)
        settle(2)
        shot(name)
        write(app.debugDescription, "\(name)-tree.txt")
    }

    func test01ExpiredLight() { _ = open("EXPRD-12345", until: "This link has expired", "expired"); shot("ios-enroll-expired") }
    func test02ExpiredDark() { _ = open("EXPRD-12345", dark: true, until: "This link has expired", "expired-dark"); shot("ios-enroll-expired-dark") }
    func test03PendingLight() {
        let app = open("PENDG-12345", until: "Approve this machine?", "pending")
        shot("ios-enroll-pending")
        scrolled(app, "ios-enroll-pending-scrolled")
    }
    func test04PendingDark() { _ = open("PENDG-12345", dark: true, until: "Approve this machine?", "pending-dark"); shot("ios-enroll-pending-dark") }
    func test05ConflictLight() {
        let app = open("CONFL-12345", until: "Re-register this machine?", "conflict")
        shot("ios-enroll-conflict")
        scrolled(app, "ios-enroll-conflict-scrolled")
    }
}
