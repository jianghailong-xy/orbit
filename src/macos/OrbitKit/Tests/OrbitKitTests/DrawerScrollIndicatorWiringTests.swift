import Foundation
import XCTest

/// iPhone drawer: the content card hides its scroll indicators while it is pushed off the leading
/// edge. Pushed right, the card's overhang past the window's trailing edge counts as trailing safe
/// area, and a list that laid out then kept its indicator about a third of the way across the page
/// after the drawer closed (the owner's iPhone, 2026-12-03). SwiftUI is not compiled on Linux, so
/// the wiring is asserted over the source, as `ListHeaderEdgeWiringTests` does.
final class DrawerScrollIndicatorWiringTests: XCTestCase {

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(relative) not found")
        return ""
    }

    func testTheContentCardHidesItsIndicatorsWhileOffTheLeadingEdge() throws {
        let shell = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/CompactShell.swift")
        guard let start = shell.range(of: "CompactSections(openDrawer: openDrawer)"),
              let end = shell.range(of: ".offset(x: x)", range: start.upperBound..<shell.endIndex) else {
            return XCTFail("the content card's modifiers not found; move this check with the code rather than delete it")
        }
        let card = shell[start.lowerBound..<end.lowerBound]
        XCTAssertTrue(card.contains(".scrollIndicators(x > 0 ? .hidden : .automatic)"))
    }
}
