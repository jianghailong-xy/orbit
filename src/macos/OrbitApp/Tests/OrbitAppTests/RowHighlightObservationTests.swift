import Observation
import XCTest
@testable import OrbitApp

/// A session switch must redraw only the row losing the highlight and the row gaining it. Each row
/// used to read `selectedAgentSessionID`, so every row in the list redrew on every switch, and on
/// any other change to the navigation stack.
@MainActor
final class RowHighlightObservationTests: XCTestCase {
    /// Whether reading row `key`'s highlight is invalidated by `change`.
    private func notifies(_ app: AppModel, row key: String, on change: () -> Void) -> Bool {
        var fired = false
        withObservationTracking { _ = app.isHighlightedRow(storageKey: key) } onChange: { fired = true }
        change()
        return fired
    }

    func testASwitchNotifiesOnlyTheTwoRowsThatChange() {
        let app = AppModel()
        app.selectedAgentSessionID = "s1"
        XCTAssertTrue(app.isHighlightedRow(storageKey: "s1"))
        XCTAssertFalse(app.isHighlightedRow(storageKey: "s2"))

        XCTAssertTrue(notifies(app, row: "s1") { app.selectedAgentSessionID = "s2" }, "the row losing it redraws")
        XCTAssertTrue(notifies(app, row: "s3") { app.selectedAgentSessionID = "s3" }, "the row gaining it redraws")
        XCTAssertFalse(notifies(app, row: "s1") { app.selectedAgentSessionID = "s2" }, "a bystander row does not")

        XCTAssertFalse(app.isHighlightedRow(storageKey: "s1"))
        XCTAssertFalse(app.isHighlightedRow(storageKey: "s3"))
        XCTAssertTrue(app.isHighlightedRow(storageKey: "s2"))
    }

    func testClearingTheSelectionUnlightsTheRow() {
        let app = AppModel()
        app.selectedAgentSessionID = "s1"
        XCTAssertTrue(notifies(app, row: "s1") { app.selectedAgentSessionID = nil })
        XCTAssertFalse(app.isHighlightedRow(storageKey: "s1"))
    }
}
