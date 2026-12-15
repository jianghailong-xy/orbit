import XCTest

// The built iPhone composer's Send disc, empty and with a draft, for board composer-send-size. Takes the
// harness's class name, so its scheme runs it unchanged. Nothing is sent.
final class RegionShotTests: ProbeCase {
    func testSendDisc() {
        resetStub()
        let app = XCUIApplication()
        app.launchArguments = ["-orbit.instance", "http://127.0.0.1:8765", "-ApplePersistenceIgnoreState", "YES",
                               "-probe.fresh", "-probe.session", "S1", "-AppleLanguages", "(en)",
                               "-AppleLocale", "en_GB"]
        app.launch()
        guard appears(app, "neither test sleeps", timeout: 90) else {
            write(app.debugDescription, "missing-transcript.txt")
            return XCTFail("the transcript never showed")
        }
        settle(2)
        shot("ios-send-empty")
        let box = app.textViews.firstMatch
        box.tap()
        box.typeText("Deploy it")
        settle(1)
        let send = app.buttons["Send"].firstMatch
        XCTAssertTrue(send.exists, "no button labelled Send")
        note("Send frame \(send.frame)")
        write(app.debugDescription, "draft-tree.txt")
        shot("ios-send-draft")
    }
}
