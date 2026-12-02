import XCTest
@testable import OrbitKit

/// The cross-client pins of the start card's shared numbers: the table in
/// `docs/design/start-card-system.md`, section 7. The browser's `startCardSystem.parity.test.ts` and
/// Android's `StartCardSystemParityTest` assert the same values; change all three with the table.
final class StartCardSystemParityTests: XCTestCase {
    func testSharedNumbersAreTheSpecTable() {
        XCTAssertEqual(StartProject.reviewCompactBelow, 720)
        XCTAssertEqual(StartProject.reviewWideFrom, 1100)
        XCTAssertEqual(StartProject.reviewPlanColumn, 680)
        XCTAssertEqual(StartProject.planGraphMinFit, 0.7)
        XCTAssertEqual(StartProject.planGraphReadableScale, 0.75)
        XCTAssertEqual(StartProject.planPreviewHeight, 260)
    }
}
