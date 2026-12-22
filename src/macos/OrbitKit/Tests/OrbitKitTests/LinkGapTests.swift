import XCTest
@testable import OrbitKit

final class LinkGapTests: XCTestCase {
    func testAWordBesideTheLinkNeedsRoom() {
        for neighbour: Character in ["入", "𠮷", "a", "é", "7"] {
            XCTAssertTrue(LinkGap.isNeeded(beside: neighbour), "\(neighbour)")
        }
    }

    func testASpaceAMarkOrNothingDoesNot() {
        for neighbour: Character in [" ", "\u{2028}", "\n", "，", "。", "；", ";", "(", "）"] {
            XCTAssertFalse(LinkGap.isNeeded(beside: neighbour), "\(neighbour)")
        }
        XCTAssertFalse(LinkGap.isNeeded(beside: nil))
    }
}
