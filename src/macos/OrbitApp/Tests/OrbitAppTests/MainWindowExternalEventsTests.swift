import XCTest

/// An `orbit://` link must land in the open session window. A `WindowGroup` with no
/// `handlesExternalEvents` answers every URL with a new window, and each one is a full copy of the
/// view tree that keeps redrawing: 24 links left beta.14 at 3.5 GB with its main thread pinned.
/// SwiftUI routes these events itself, so this reads the scene's source, as the wiring tests do.
final class MainWindowExternalEventsTests: XCTestCase {
    private func appSource() throws -> String {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/OrbitApp/OrbitApp.swift")
        return try String(contentsOf: file, encoding: .utf8)
    }

    func testTheSessionWindowTakesEveryLink() throws {
        let source = try appSource()
        let main = try XCTUnwrap(source.range(of: "WindowGroup(id: Self.mainWindowID)"))
        let next = try XCTUnwrap(source.range(of: "WindowGroup(", range: main.upperBound..<source.endIndex))
        let mainScene = source[main.upperBound..<next.lowerBound]
        XCTAssertTrue(mainScene.contains(#".handlesExternalEvents(preferring: ["*"], allowing: ["*"])"#),
                      "the session window must claim incoming links, or each one opens a new window")
    }

    func testReviewWindowsNeverOpenForALink() throws {
        let source = try appSource()
        let main = try XCTUnwrap(source.range(of: "WindowGroup(id: Self.mainWindowID)"))
        let rest = source[main.upperBound...]
        XCTAssertEqual(rest.components(separatedBy: "WindowGroup(").count - 1, 2, "review groups changed; update this test")
        XCTAssertEqual(rest.components(separatedBy: ".handlesExternalEvents(matching: [])").count - 1, 2,
                       "each review WindowGroup must refuse links")
        XCTAssertTrue(source.contains(".handlesExternalEvents(preferring: [], allowing: [])"),
                      "a key review window must pass links on to the session window")
    }
}
