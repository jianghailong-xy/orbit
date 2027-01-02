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

    func testLandingPictureLargerThanWindowOpensWholeAboveTheCaption() {
        let g = LightboxGeometry(imageWidth: 1785, imageHeight: 1213, areaWidth: 1000, areaHeight: 650,
                                 visibleBottom: 560, backingScale: 2, fitsWhole: true)
        XCTAssertEqual(g.openingScale, g.fit, accuracy: 0.0001)
        XCTAssertLessThan(g.openingScale, 1)
        let offset = g.openingOffset
        XCTAssertEqual(offset.x, 0, accuracy: 0.001)
        let drawnBottom = 325 + offset.y + (1213 * g.openingScale) / 2
        XCTAssertLessThanOrEqual(drawnBottom, 560.001)
        XCTAssertEqual(g.minScale, g.openingScale, accuracy: 0.0001)
    }

    func testLandingPictureWithTallCaptionFitsAboveVisibleBottom() {
        // Tall caption + controls leaves 380 pt (< 70% of 650 = 455 pt).
        let large = LightboxGeometry(imageWidth: 1785, imageHeight: 1213, areaWidth: 1000, areaHeight: 650,
                                     visibleBottom: 380, backingScale: 2, fitsWhole: true)
        XCTAssertEqual(large.openingScale, 380.0 / 1213.0, accuracy: 0.0001)
        XCTAssertEqual(325 + large.openingOffset.y + (1213 * large.openingScale) / 2, 380, accuracy: 0.001)

        // A picture that would fit in 70% of the area still shrinks to stay above a tall caption.
        let medium = LightboxGeometry(imageWidth: 400, imageHeight: 420, areaWidth: 1000, areaHeight: 650,
                                      visibleBottom: 380, backingScale: 1, fitsWhole: true)
        XCTAssertEqual(medium.openingScale, 380.0 / 420.0, accuracy: 0.0001)
        XCTAssertEqual(325 + medium.openingOffset.y + (420 * medium.openingScale) / 2, 380, accuracy: 0.001)
    }

    func testLandingPictureThatAlreadyFitsKeepsItsOpeningSizeWhenClearOfCaption() {
        let icon = LightboxGeometry(imageWidth: 64, imageHeight: 64, areaWidth: 1000, areaHeight: 650,
                                    visibleBottom: 560, backingScale: 2, fitsWhole: true)
        XCTAssertEqual(icon.openingScale, 2)
        let mid = LightboxGeometry(imageWidth: 600, imageHeight: 300, areaWidth: 1000, areaHeight: 650,
                                   visibleBottom: 560, backingScale: 2, fitsWhole: true)
        XCTAssertEqual(mid.openingScale, 650 * 0.7 / 300, accuracy: 0.0001)
    }
}
