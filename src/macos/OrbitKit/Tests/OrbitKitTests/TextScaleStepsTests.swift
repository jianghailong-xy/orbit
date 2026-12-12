import XCTest
@testable import OrbitKit

final class TextScaleStepsTests: XCTestCase {
    func testBiggerAndSmallerWalkTheLadder() {
        XCTAssertEqual(TextScaleSteps.larger(than: 1), 1.1)
        XCTAssertEqual(TextScaleSteps.smaller(than: 1), 0.9)
        XCTAssertEqual(TextScaleSteps.larger(than: 1.75), 2)
    }

    func testEndsOfTheLadderStop() {
        XCTAssertNil(TextScaleSteps.larger(than: 2))
        XCTAssertNil(TextScaleSteps.smaller(than: 0.75))
    }

    func testRestoredSnapsToAStep() {
        XCTAssertEqual(TextScaleSteps.restored(nil), 1)
        XCTAssertEqual(TextScaleSteps.restored(0), 1)
        XCTAssertEqual(TextScaleSteps.restored(.nan), 1)
        XCTAssertEqual(TextScaleSteps.restored(1.24), 1.25)
        XCTAssertEqual(TextScaleSteps.restored(9), 2)
    }
}
