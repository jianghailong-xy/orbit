import Foundation
import XCTest

/// Guards macOS transcript font sizes (`StepsRowView`, `ToolCardView`, `ThinkingView`,
/// `MonospaceOutputViewer`, diffs, and result labels) against drifting below `src/web/src/index.css`.
/// A missing web or macOS source file throws rather than calling `XCTSkip`.
final class MacTranscriptTypographyParityTests: XCTestCase {

    private enum ParityError: Error, CustomStringConvertible {
        case missing(String)
        var description: String {
            switch self {
            case .missing(let path):
                return "\(path) was not found above this test file; move this check with the file rather than skipping it."
            }
        }
    }

    private func repoFile(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.missing(relative)
    }

    /// Reads the first `font-size: Npx` inside a CSS rule whose selector block starts with `selector`.
    private func cssFontSize(_ selector: String, in css: String) throws -> String {
        let escaped = NSRegularExpression.escapedPattern(for: selector)
        let pattern = "(?m)^" + escaped + "\\s*\\{[^}]*?font-size:\\s*([0-9.]+)px;"
        let regex = try NSRegularExpression(pattern: pattern, options: [.dotMatchesLineSeparators])
        let range = NSRange(css.startIndex..<css.endIndex, in: css)
        let match = try XCTUnwrap(regex.firstMatch(in: css, range: range), "missing font-size for \(selector) in index.css")
        let sizeRange = try XCTUnwrap(Range(match.range(at: 1), in: css))
        return String(css[sizeRange])
    }

    func testMacOSTranscriptTokensMatchWebCSS() throws {
        let css = try repoFile("src/web/src/index.css")
        let tokens = try repoFile("src/macos/OrbitApp/Sources/OrbitApp/Views/OrbitTokens.swift")
        let typography = try repoFile("src/macos/OrbitApp/Sources/OrbitApp/Views/Typography.swift")
        let macBlockStart = try XCTUnwrap(typography.range(of: "#else"), "missing macOS branch in Typography.swift")
        let macTypography = String(typography[macBlockStart.upperBound...])

        let stepsLive = try cssFontSize(".chat-steps-live", in: css)
        let stepsLiveCmd = try cssFontSize(".chat-steps-live-cmd", in: css)
        let toolRow = try cssFontSize(".chat-tool-row", in: css)
        let toolSummary = try cssFontSize(".chat-tool-summary", in: css)
        let toolSummaryMono = try cssFontSize(".chat-tool-summary.mono", in: css)
        let toolMeta = try cssFontSize(".chat-tool-meta", in: css)
        let toolLive = try cssFontSize(".chat-tool-live", in: css)
        let pre = try cssFontSize(".chat-pre", in: css)
        let diff = try cssFontSize(".chat-diff", in: css)
        let diffLn = try cssFontSize(".diff-ln", in: css)
        let thinkHead = try cssFontSize(".chat-think-head", in: css)
        let thinkBody = try cssFontSize(".chat-think-body .md", in: css)
        let toolPrompt = try cssFontSize(".chat-tool-prompt", in: css)
        let resultLabel = try cssFontSize(".chat-result-label", in: css)

        // Web itself stays consistent across each shared family.
        XCTAssertEqual(toolRow, pre)
        XCTAssertEqual(toolRow, diff)
        XCTAssertEqual(toolRow, toolSummary)
        XCTAssertEqual(toolRow, thinkHead)
        XCTAssertEqual(stepsLiveCmd, toolSummaryMono)
        XCTAssertEqual(toolMeta, toolLive)
        XCTAssertEqual(toolMeta, diffLn)
        XCTAssertEqual(thinkBody, toolPrompt)

        // macOS token definitions match those exact web CSS pixel values (at the default app text size:
        // every macOS token scales through `OrbitTextScale.points`, ⌘+ / ⌘−).
        XCTAssertTrue(tokens.contains("static let mono: CGFloat = \(pre)"),
                      "OrbitTokens.TypeSize.mono should equal web .chat-pre (\(pre)px)")
        XCTAssertTrue(macTypography.contains("static var orbitProseAside: Font { .system(size: OrbitTextScale.points(\(thinkBody))) }"),
                      "orbitProseAside should equal web .chat-think-body .md (\(thinkBody)px)")
        XCTAssertTrue(macTypography.contains("static var orbitStepLive: Font { .system(size: OrbitTextScale.points(\(stepsLive))) }"),
                      "orbitStepLive should equal web .chat-steps-live (\(stepsLive)px)")
        XCTAssertTrue(macTypography.contains("static var orbitStepLiveMono: Font { .system(size: OrbitTextScale.points(\(stepsLive)), design: .monospaced) }"),
                      "orbitStepLiveMono should equal web .chat-steps-live (\(stepsLive)px)")
        XCTAssertTrue(macTypography.contains("static var orbitMono: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.mono), design: .monospaced) }"),
                      "orbitMono should track OrbitTokens.TypeSize.mono (\(pre)px)")
        XCTAssertTrue(macTypography.contains("static var orbitMonoCompact: Font { .system(size: OrbitTextScale.points(\(stepsLiveCmd)), design: .monospaced) }"),
                      "orbitMonoCompact should equal web .chat-steps-live-cmd (\(stepsLiveCmd)px)")
        XCTAssertTrue(macTypography.contains("static var orbitDiffLine: Font { .system(size: OrbitTextScale.points(OrbitTokens.TypeSize.mono), design: .monospaced) }"),
                      "orbitDiffLine should track OrbitTokens.TypeSize.mono (\(diff)px)")
        XCTAssertTrue(macTypography.contains("static var orbitMonoFine: Font { .system(size: OrbitTextScale.points(\(toolMeta)), design: .monospaced) }"),
                      "orbitMonoFine should equal web .chat-tool-meta / .diff-ln (\(toolMeta)px)")
        XCTAssertTrue(macTypography.contains("static var orbitSectionLabel: Font { .system(size: OrbitTextScale.points(\(resultLabel))) }"),
                      "orbitSectionLabel should equal web .chat-result-label (\(resultLabel)px)")
        XCTAssertTrue(macTypography.contains("static var orbitNote: Font { .system(size: OrbitTextScale.points(\(thinkHead))) }"),
                      "orbitNote should equal web .chat-think-head / .chat-tool-summary (\(thinkHead)px)")
    }

    func testMacOSViewsWireWebAlignedTokens() throws {
        let toolCards = try repoFile("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ToolCards.swift")
        let bubbles = try repoFile("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/MessageBubbles.swift")
        let viewer = try repoFile("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/MonospaceOutputViewer.swift")

        XCTAssertTrue(toolCards.contains("private func liveTitleFont(mono: Bool) -> Font { mono ? .orbitStepLiveMono : .orbitStepLive }"))
        XCTAssertTrue(toolCards.contains("private var liveCommandFont: Font { .orbitMonoCompact }"))
        XCTAssertTrue(toolCards.contains("d.summaryMono ? .orbitMonoCompact : .orbitNote"))
        XCTAssertTrue(bubbles.contains("private var rowLabelFont: Font { .orbitNote }"))
        XCTAssertTrue(viewer.contains("NSFont.monospacedSystemFont(ofSize: OrbitTextScale.points(OrbitTokens.TypeSize.mono), weight: .regular)"))
    }
}
