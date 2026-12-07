import Foundation
import XCTest

/// Regression guards for macOS transcript, Markdown, and window-chrome performance fixes.
final class MacPerformanceWiringTests: XCTestCase {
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
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    func testConsoleEnvironmentHostsConformToEquatable() throws {
        let translation = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/TranslationViews.swift")
        XCTAssertTrue(translation.contains("struct TranslationActions: Equatable"))
        let bubbles = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/MessageBubbles.swift")
        XCTAssertTrue(bubbles.contains("struct NotSentActions: Equatable"))
        let ownerRequests = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/OwnerRequestViews.swift")
        XCTAssertTrue(ownerRequests.contains("struct ResolutionTurnsHost: Equatable"))
        let jobs = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/JobCardView.swift")
        XCTAssertTrue(jobs.contains("struct JobCardHost: Equatable"))
    }

    func testMarkdownCachesInlineRenderAndGatesProseChipUnderlay() throws {
        let markdown = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MarkdownView.swift")
        XCTAssertTrue(markdown.contains("orbitRenderBlockCache"))
        XCTAssertTrue(markdown.contains("inlineMarkdownCache"))
        XCTAssertTrue(markdown.contains(".proseChipped(active: rendered.hasChips)"))
        let link = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/LinkDetection.swift")
        XCTAssertTrue(link.contains("text.range(of: \"http://\""),
                      "LinkDetection must skip NSDataDetector when no http(s):// substring exists")
    }

    func testMacTranscriptAvoidsMaskAndUnusedStickyHeaderWork() throws {
        let composer = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")
        XCTAssertTrue(composer.contains("overlay(alignment: .bottom)"),
                      "macOS fadesIntoComposerBand uses a bottom gradient overlay instead of full-view .mask")
        let platform = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Platform.swift")
        XCTAssertTrue(platform.contains("private weak var configuredWindow: NSWindow?"))
        XCTAssertTrue(platform.contains("private weak var cachedTable: NSTableView?"))
        let main = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MainView.swift")
        XCTAssertTrue(main.contains(".environment(\\.liveRowCues, model.windowVisible)"))
    }
}
