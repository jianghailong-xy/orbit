import XCTest

// TEMPORARY evidence probe (never merged): the iPhone app's own conversation on a long, still-running session
// (.bh-probe/stub.py) goes to the background with the composer focused, as the two TestFlight 0.1.261 (17217)
// watchdog kills did (0x8BADF00D scene-update, 12-02 00:53 and 09:38). The app's MainStallWatch posts every
// main-thread stall to the stub; at each `host` mark run.sh samples the app's process from the Mac (sample(1)),
// and at `flip` it also switches the simulator's appearance while the app is away, as iOS does for snapshots.
final class BackgroundHangTests: ProbeCase {
    /// Tell run.sh (through the stub's marks.log) what the test is about to do.
    private func host(_ what: String) {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:8765/__host")!)
        request.httpMethod = "POST"
        request.httpBody = "\(Date().timeIntervalSince1970) \(what)".data(using: .utf8)
        let answered = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: request) { _, _, _ in answered.signal() }.resume()
        _ = answered.wait(timeout: .now() + 10)
    }

    private func grow(_ on: Bool) {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:8765/__grow")!)
        request.httpMethod = "POST"
        request.httpBody = (on ? "on" : "off").data(using: .utf8)
        let answered = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: request) { _, _, _ in answered.signal() }.resume()
        _ = answered.wait(timeout: .now() + 10)
    }

    func test1BackgroundWithTheComposerFocused() {
        resetStub()
        let app = XCUIApplication()
        app.launchArguments = ["-orbit.instance", "http://127.0.0.1:8765", "-probe.session", "S1",
                               "-ApplePersistenceIgnoreState", "YES", "-probe.fresh",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        if !appears(app, "Round", timeout: 90) {
            write(app.debugDescription, "missing-transcript.txt")
            shot("00-no-transcript")
            XCTFail("the transcript never showed — the app did not render the stub's session")
            return
        }
        settle(5)
        shot("01-open")
        host("fg-quiet")            // 20 s of the foreground with nothing arriving
        settle(22)
        grow(true)                  // a busy agent from here on: a round every second
        host("fg-busy")             // 20 s of the foreground while rounds arrive
        settle(22)

        // The busy app answers no UI query in time (round 2: "Timed out while evaluating UI query"): stop the growth and
        // let it settle before looking for the composer, then start it again before Home.
        grow(false)
        host("calm")
        settle(15)
        // The composer: the lowest text input on screen, tapped by its centre (a transcript row updated
        // under the query has no activation point, so no element is asked whether it is hittable).
        let inputs = app.textViews.allElementsBoundByIndex.filter { $0.exists && !$0.frame.isEmpty }
        if let composer = inputs.max(by: { $0.frame.minY < $1.frame.minY }) {
            let frame = composer.frame
            note("composer frame: \(frame)")
            app.coordinate(withNormalizedOffset: .zero)
                .withOffset(CGVector(dx: frame.midX, dy: frame.midY)).tap()
            settle(1)
            app.typeText("A draft left in the box")
        } else {
            note("no composer found")
            tree(app, "no-composer")
        }
        settle(2)
        shot("02-composer-focused")

        grow(true)
        settle(8)
        host("home")                // run.sh samples the next 20 s
        XCUIDevice.shared.press(.home)
        settle(25)

        host("flip")                // run.sh flips the appearance twice while the app is away, sampling
        settle(30)

        host("back")
        app.activate()
        settle(10)
        shot("03-back")
        host("done")
    }
}
