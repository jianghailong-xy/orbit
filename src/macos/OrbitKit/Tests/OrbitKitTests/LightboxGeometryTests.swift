import XCTest
@testable import OrbitKit

final class LightboxGeometryTests: XCTestCase {
    /// A 2x screenshot of a wide page, 3570×2426 pixels, in a 1000×650 preview on a Retina screen.
    private let screenshot = LightboxGeometry(imageWidth: 1785, imageHeight: 1213, areaWidth: 1000, areaHeight: 650,
                                              visibleBottom: 560, backingScale: 2)

    func testALargeScreenshotOpensAtItsActualSizeFromTheTopLeft() {
        XCTAssertEqual(screenshot.openingScale, 1)
        let offset = screenshot.openingOffset
        // Its left edge on the area's left edge, its top edge on the area's top edge.
        XCTAssertEqual(offset.x, 1785 / 2 - 500, accuracy: 0.001)
        XCTAssertEqual(offset.y, 1213 / 2 - 325, accuracy: 0.001)
    }

    func testALargePictureZoomsOutToTheWholePicture() {
        XCTAssertEqual(screenshot.minScale, 650 * 0.7 / 1213, accuracy: 0.0001)
        XCTAssertEqual(screenshot.clampedScale(0.01), screenshot.minScale)
        XCTAssertEqual(screenshot.clampedScale(80), LightboxGeometry.maxScale)
    }

    func testASmallPictureIsEnlargedToTheFitButNeverPastTheBackingScale() {
        let icon = LightboxGeometry(imageWidth: 64, imageHeight: 64, areaWidth: 1000, areaHeight: 650, backingScale: 2)
        XCTAssertEqual(icon.openingScale, 2)
        let mid = LightboxGeometry(imageWidth: 600, imageHeight: 300, areaWidth: 1000, areaHeight: 650, backingScale: 2)
        XCTAssertEqual(mid.openingScale, 650 * 0.7 / 300, accuracy: 0.0001)
        XCTAssertEqual(mid.minScale, 1)
    }

    func testAPictureThatFitsIsCentredAndLiftedClearOfTheControls() {
        let g = LightboxGeometry(imageWidth: 400, imageHeight: 500, areaWidth: 1000, areaHeight: 650,
                                 visibleBottom: 560, backingScale: 1)
        let offset = g.rested(scale: 1, x: 120, y: 80)
        XCTAssertEqual(offset.x, 0)
        // Centred would put its bottom at 575, under the controls at 560: lifted by 15.
        XCTAssertEqual(offset.y, -15, accuracy: 0.001)
    }

    func testAPanIsHeldSoNoGapOpensAtEitherEdge() {
        let right = screenshot.rested(scale: 1, x: -10_000, y: -10_000)
        XCTAssertEqual(right.x, 500 - 1785 / 2, accuracy: 0.001)
        XCTAssertEqual(right.y, 560 - 325 - 1213 / 2, accuracy: 0.001)
    }

    func testZoomKeepsTheCentreWhereItIs() {
        let g = LightboxGeometry(imageWidth: 2000, imageHeight: 2000, areaWidth: 1000, areaHeight: 650, backingScale: 2)
        let offset = g.zoomed(from: 1, to: 2, x: 100, y: -50)
        XCTAssertEqual(offset.x, 200, accuracy: 0.001)
        XCTAssertEqual(offset.y, -100, accuracy: 0.001)
    }
}
