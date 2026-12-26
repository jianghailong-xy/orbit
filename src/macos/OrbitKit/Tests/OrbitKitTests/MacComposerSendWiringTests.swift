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
        XCTAssertTrue(controls.contains(".accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerStop))"), "macOS stop shape must carry an accessibility label")
        XCTAssertFalse(controls.contains("sendGlyphFont"),
                       "sendControls must not draw macOS stop/stop-and-send glyphs at sendGlyphFont (.title2)")
        XCTAssertTrue(controls.contains(".overlay(Circle().strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))"),
                      "macOS stop-and-send must match the 32pt disc geometry")
    }

    /// iOS draws the same 32pt disc (board docs/mocks/composer-send-size B), not the ~28pt
    /// `arrow.up.circle.fill` symbol, and its Send and Stop take a 44pt tap area that lays out at 32pt.
    func testIOSSendAndStopDrawThe32ptDiscWithA44ptTarget() throws {
        let composer = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")

        let send = try slice(composer, from: "@ViewBuilder private var sendGlyph: some View {", to: "@ViewBuilder private var stopGlyph")
        let sendIOS = try slice(send, from: "#else", to: "#endif")
        XCTAssertTrue(sendIOS.contains(".frame(width: 32, height: 32)"), "iOS send disc must be 32pt")
        XCTAssertTrue(sendIOS.contains(".background(Circle().fill("), "iOS send must be a filled disc")
        XCTAssertFalse(sendIOS.contains("arrow.up.circle.fill"), "iOS send must not fall back to the smaller SF Symbol circle")

        let stop = try slice(composer, from: "@ViewBuilder private var stopGlyph: some View {", to: "private var sendControls: some View {")
        let stopIOS = try slice(stop, from: "#else", to: "#endif")
        XCTAssertTrue(stopIOS.contains(".frame(width: 32, height: 32)"), "iOS stop disc must be 32pt")
        XCTAssertFalse(stopIOS.contains("stop.circle.fill"), "iOS stop must not fall back to the smaller SF Symbol circle")

        let controls = try slice(composer, from: "private var sendControls: some View {", to: "private var queueOffered: Bool {")
        XCTAssertEqual(controls.components(separatedBy: ".padding(-6)").count - 1, 2,
                       "iOS Send and Stop each lay a 44pt target out at 32pt")
        XCTAssertTrue(controls.contains(".frame(width: 44, height: 44)"), "iOS send/stop tap area must be 44pt")
    }
}
