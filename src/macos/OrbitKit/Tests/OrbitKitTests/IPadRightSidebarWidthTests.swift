import XCTest
@testable import OrbitKit

final class IPadRightSidebarWidthTests: XCTestCase {
    func testTheConversationKeeps480AndTheSidebarAtMostHalf() {
        XCTAssertEqual(IPadRightSidebarWidth.range(detailWidth: 1280, fallback: 320), 260...640)
        XCTAssertEqual(IPadRightSidebarWidth.range(detailWidth: 900, fallback: 320), 260...419)
        XCTAssertEqual(IPadRightSidebarWidth.range(detailWidth: 700, fallback: 380), 260...380,
                       "the width it has undragged always fits")
    }

    func testADraggedWidthIsHeldToWhatThePaneAllowsNow() {
        XCTAssertEqual(IPadRightSidebarWidth.width(stored: 0, detailWidth: 1280, fallback: 320), 320)
        XCTAssertEqual(IPadRightSidebarWidth.width(stored: 500, detailWidth: 1280, fallback: 320), 500)
        XCTAssertEqual(IPadRightSidebarWidth.width(stored: 500, detailWidth: 900, fallback: 320), 419)
        XCTAssertEqual(IPadRightSidebarWidth.width(stored: 100, detailWidth: 1280, fallback: 320), 260)
        XCTAssertEqual(IPadRightSidebarWidth.width(stored: 500, detailWidth: 0, fallback: 320), 500,
                       "before the pane is measured")
    }
}
