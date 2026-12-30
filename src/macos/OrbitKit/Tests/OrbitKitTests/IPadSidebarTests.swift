import XCTest
@testable import OrbitKit

final class IPadSidebarTests: XCTestCase {
    func testWithRoomTheRememberedChoiceStands() {
        for temporary in [nil, true, false] {
            XCTAssertTrue(IPadSidebar.shows(wantsFold: false, temporary: temporary, remembered: true))
            XCTAssertFalse(IPadSidebar.shows(wantsFold: false, temporary: temporary, remembered: false))
        }
    }

    func testAWantedFoldHoldsUntilOpenedByHand() {
        for remembered in [true, false] {
            XCTAssertFalse(IPadSidebar.shows(wantsFold: true, temporary: nil, remembered: remembered))
            XCTAssertFalse(IPadSidebar.shows(wantsFold: true, temporary: false, remembered: remembered))
            XCTAssertTrue(IPadSidebar.shows(wantsFold: true, temporary: true, remembered: remembered))
        }
    }

    /// Over the page the column covers the list under it, which asks for 420.
    func testThePortraitOverlayCoversTheListUnderIt() {
        XCTAssertEqual(IPadSidebar.width(portrait: true), 420)
        XCTAssertEqual(IPadSidebar.width(portrait: false), 320)
    }

    /// The bug: with the keyboard up, a portrait 13-inch iPad's shell is 1024 wide and about 950 tall.
    func testTheKeyboardDoesNotTurnPortraitIntoLandscape() {
        XCTAssertTrue(IPadSidebar.isPortrait(width: 1024, height: 1322, horizontalInsets: 0, verticalInsets: 44))
        XCTAssertTrue(IPadSidebar.isPortrait(width: 1024, height: 952, horizontalInsets: 0, verticalInsets: 414))
        XCTAssertFalse(IPadSidebar.isPortrait(width: 1366, height: 980, horizontalInsets: 0, verticalInsets: 44))
        XCTAssertFalse(IPadSidebar.isPortrait(width: 1366, height: 560, horizontalInsets: 0, verticalInsets: 464))
    }
}
