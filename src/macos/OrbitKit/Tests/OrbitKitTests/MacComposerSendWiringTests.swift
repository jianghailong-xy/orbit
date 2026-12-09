import Foundation
import XCTest

/// Regression guards for macOS composer send/stop button sizing parity with the web client
/// (`.composer-send`, 32px disc in both Send and Stop states):
///
/// 1. `sendGlyph` and `stopGlyph` both draw a 32pt brand disc on macOS so morphing between Send
///    and Stop while a turn runs never shrinks the button down to an SF Symbol at `.title2`.
/// 2. The macOS `interruptAndSend` ("Stop and send") button beside Send also sits in a 32pt
///    circle instead of `.title2`.
final class MacComposerSendWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String { "\(path) wasn't found above this test." }
    }

    private func repoSource(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    private func slice(_ text: String, from start: String, to end: String,
                       file: StaticString = #filePath, line: UInt = #line) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`", file: file, line: line)
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`", file: file, line: line)
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    func testMacSendAndStopBothDrawThe32ptBrandDisc() throws {
        let composer = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")

        let send = try slice(composer, from: "@ViewBuilder private var sendGlyph: some View {", to: "@ViewBuilder private var stopGlyph")
        let sendMac = try slice(send, from: "#if os(macOS)", to: "#else")
        XCTAssertTrue(sendMac.contains(".frame(width: 32, height: 32)"), "macOS send disc must be 32pt")
        XCTAssertTrue(sendMac.contains("Circle().fill(console.canSend ? OrbitTokens.Palette.brand : OrbitTokens.Palette.border)"))

        let stop = try slice(composer, from: "@ViewBuilder private var stopGlyph: some View {", to: "private var sendControls: some View {")
        let stopMac = try slice(stop, from: "#if os(macOS)", to: "#else")
        XCTAssertTrue(stopMac.contains("RoundedRectangle(cornerRadius: 2.4, style: .continuous)"),
                      "macOS stop disc must draw the white rounded square (web StopSquareIcon)")
        XCTAssertTrue(stopMac.contains(".fill(.white)"))
        XCTAssertTrue(stopMac.contains(".frame(width: 32, height: 32)"), "macOS stop disc must be 32pt")
        XCTAssertTrue(stopMac.contains(".background(Circle().fill(OrbitTokens.Palette.brand))"),
                      "macOS stop disc must match Send's brand fill")
        XCTAssertFalse(stopMac.contains("stop.circle.fill"),
                       "macOS stop button must not fall back to the smaller SF Symbol circle")

        let controls = try slice(composer, from: "private var sendControls: some View {", to: "private var queueOffered: Bool {")
        XCTAssertTrue(controls.contains("stopGlyph"), "showsInterrupt must render stopGlyph")
        XCTAssertTrue(controls.contains(".accessibilityLabel(\"Stop\")"), "macOS stop shape must carry an accessibility label")
        XCTAssertFalse(controls.contains("sendGlyphFont"),
                       "sendControls must not draw macOS stop/stop-and-send glyphs at sendGlyphFont (.title2)")
        XCTAssertTrue(controls.contains(".overlay(Circle().strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))"),
                      "macOS stop-and-send must match the 32pt disc geometry")
    }
}
