import XCTest
@testable import OrbitKit

final class SentImageGridTests: XCTestCase {
    func testColumnCountsAvoidFourImageOrphan() {
        XCTAssertEqual(SentImageGrid.columns(for: 0), 1)
        XCTAssertEqual(SentImageGrid.columns(for: 1), 1)
        XCTAssertEqual(SentImageGrid.columns(for: 2), 2)
        XCTAssertEqual(SentImageGrid.columns(for: 3), 3)
        XCTAssertEqual(SentImageGrid.columns(for: 4), 2)
        XCTAssertEqual(SentImageGrid.columns(for: 5), 3)
        XCTAssertEqual(SentImageGrid.columns(for: 6), 3)
        XCTAssertEqual(SentImageGrid.columns(for: 9), 3)
    }

    func testEveryIOSGridFitsSmallestPhoneColumn() {
        // 375pt iPhone SE - 32pt horizontal transcript padding - 60pt user-turn gutter = 283pt.
        let narrowestPhoneColumn: CGFloat = 283
        for count in 2...9 {
            let width = SentImageGrid.rowWidth(for: count, isIOS: true)
            XCTAssertLessThanOrEqual(
                width,
                narrowestPhoneColumn,
                "Row width \(width)pt for \(count) images overflows the 283pt iPhone column"
            )
        }
    }

    func testTwoColumnTilesAreLargerThanThreeColumnTiles() {
        XCTAssertGreaterThan(
            SentImageGrid.tileSide(for: 4, isIOS: true),
            SentImageGrid.tileSide(for: 3, isIOS: true)
        )
        XCTAssertGreaterThan(
            SentImageGrid.tileSide(for: 4, isIOS: false),
            SentImageGrid.tileSide(for: 3, isIOS: false)
        )
    }

    func testBubbleAndAttachmentViewsWireTrailingGrid() throws {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // OrbitKitTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // OrbitKit
            .deletingLastPathComponent() // macos
        let bubbles = try String(
            contentsOf: root.appendingPathComponent("OrbitApp/Sources/OrbitApp/Views/Console/MessageBubbles.swift"),
            encoding: .utf8
        )
        let attachments = try String(
            contentsOf: root.appendingPathComponent("OrbitApp/Sources/OrbitApp/Views/Console/AttachmentViews.swift"),
            encoding: .utf8
        )

        XCTAssertTrue(bubbles.contains("SentImageGrid.columns(for: images.count)"))
        XCTAssertTrue(bubbles.contains("SentImageGrid.tileSide(for: images.count, isIOS: isIOS)"))
        XCTAssertTrue(bubbles.contains("FlowLayout(spacing: SentImageGrid.spacing, alignment: .trailing, maxPerRow: columns)"))
        XCTAssertTrue(bubbles.contains("SentImageGrid.bubbleGap"))
        XCTAssertTrue(attachments.contains("var alignment: HorizontalAlignment = .leading"))
        XCTAssertTrue(attachments.contains("var maxPerRow: Int? = nil"))
        XCTAssertTrue(attachments.contains("case .trailing: x = bounds.maxX - row.width"))
    }
}
