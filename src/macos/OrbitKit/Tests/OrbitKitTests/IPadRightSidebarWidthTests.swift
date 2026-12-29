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

    func testTheEdgeSwipeStartsAtTheRightEdgeAndGoesLeft() {
        XCTAssertTrue(IPadRightSidebarEdgeSwipe.starts(x: 1270, paneWidth: 1280))
        XCTAssertFalse(IPadRightSidebarEdgeSwipe.starts(x: 1200, paneWidth: 1280), "mid-pane is the transcript's")
        XCTAssertFalse(IPadRightSidebarEdgeSwipe.starts(x: 1290, paneWidth: 1280))
        XCTAssertTrue(IPadRightSidebarEdgeSwipe.begins(velocityX: -300, velocityY: 100))
        XCTAssertFalse(IPadRightSidebarEdgeSwipe.begins(velocityX: -100, velocityY: 300), "a scroll")
        XCTAssertFalse(IPadRightSidebarEdgeSwipe.begins(velocityX: 300, velocityY: 0))
    }
}
