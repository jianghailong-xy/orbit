import Observation
import XCTest
import OrbitKit
@testable import OrbitApp

/// A session switch must redraw only the row losing the highlight and the row gaining it. Each row
/// used to read `selectedAgentSessionID`, so every row in the list redrew on every switch, and on
/// any other change to the navigation stack.
@MainActor
final class RowHighlightObservationTests: XCTestCase {
    /// Row `id`'s highlight, keyed as the row keys it (a short id like "s1" is Base62 too).
    private func lit(_ app: AppModel, _ id: String) -> Bool {
        app.isHighlightedRow(storageKey: PublicID.storageKey(id))
    }

    /// Whether reading row `id`'s highlight is invalidated by `change`.
    private func notifies(_ app: AppModel, row id: String, on change: () -> Void) -> Bool {
        var fired = false
        withObservationTracking { _ = lit(app, id) } onChange: { fired = true }
        change()
        return fired
    }

    func testASwitchNotifiesOnlyTheTwoRowsThatChange() {
        let app = AppModel()
        app.selectedAgentSessionID = "s1"
        XCTAssertTrue(lit(app, "s1"))
        XCTAssertFalse(lit(app, "s2"))

        XCTAssertTrue(notifies(app, row: "s1") { app.selectedAgentSessionID = "s2" }, "the row losing it redraws")
        XCTAssertTrue(notifies(app, row: "s3") { app.selectedAgentSessionID = "s3" }, "the row gaining it redraws")
        XCTAssertFalse(notifies(app, row: "s1") { app.selectedAgentSessionID = "s2" }, "a bystander row does not")

        XCTAssertFalse(lit(app, "s1"))
        XCTAssertFalse(lit(app, "s3"))
        XCTAssertTrue(lit(app, "s2"))
    }

    func testClearingTheSelectionUnlightsTheRow() {
        let app = AppModel()
        app.selectedAgentSessionID = "s1"
        XCTAssertTrue(notifies(app, row: "s1") { app.selectedAgentSessionID = nil })
        XCTAssertFalse(lit(app, "s1"))
    }
}
