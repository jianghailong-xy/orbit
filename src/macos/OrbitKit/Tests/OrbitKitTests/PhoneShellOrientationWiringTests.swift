import Foundation
import XCTest

/// An iPhone keeps the phone shell when it turns. A Plus or Pro Max in landscape reports a regular width, and
/// choosing the shell by width alone swapped it for the iPad's split there: a video or picture open on Drive's stack
/// landed in the split's middle column, half the screen, beside an empty detail.
///
/// SwiftUI doesn't exist on Linux, so this reads the iOS root's source.
final class PhoneShellOrientationWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "\(path) wasn't found above this test. If it moved, point this check at its new home — "
                + "don't delete the check."
        }
    }

    /// Found by walking up from this file; never a skip, so the check can't go quiet when a file moves.
    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    func testAnIPhoneKeepsThePhoneShellInLandscape() throws {
        let root = try source("src/ios/Sources/OrbitiOSApp.swift")
        let phone = try XCTUnwrap(root.range(of: "if UIDevice.current.userInterfaceIdiom == .phone {"),
                                  "the shell is chosen by device first")
        let width = try XCTUnwrap(root.range(of: "else if hSize == .compact { CompactShell() } else { MainView() }"),
                                  "an iPad still chooses by width")
        XCTAssertLessThan(phone.lowerBound, width.lowerBound, "the iPhone check comes before the width check")
        XCTAssertTrue(root[phone.upperBound..<width.lowerBound]
                        .contains("CompactShell().environment(\\.horizontalSizeClass, .compact)"),
                      "an iPhone gets the phone shell, and its pages read a compact width as in portrait")
    }
}
