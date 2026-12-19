import Foundation
import XCTest
@testable import OrbitKit

/// Unit and source-wiring tests for inline HTML preview chips (`AttachmentLink`, `MarkdownFileRef`,
/// `MarkdownView`, `ConsoleView`, `AppModel`) and hardened `MacHtmlFileView` inside `FilePreviewPanel`.
final class HtmlPreviewPanelTests: XCTestCase {

    func testLooksLikeHTMLMatchesExtensionsAndMime() {
        for path in [
            "01-board.html",
            "docs/mocks/subagent/BOARD.HTML",
            "index.htm",
            "docs/mocks/board.html:12-20",
            "preview.html?v=1#top",
        ] {
            XCTAssertTrue(AttachmentLink.looksLikeHTML(path: path), path)
        }
        XCTAssertTrue(AttachmentLink.looksLikeHTML(path: "Untitled file", mime: "text/html"))
        XCTAssertTrue(AttachmentLink.looksLikeHTML(path: "Untitled file", mime: "Text/HTML; charset=utf-8"))

        for path in ["README.md", "notes.txt", "vector.svg", "script.js", "photo.png", "no-extension"] {
            XCTAssertFalse(AttachmentLink.looksLikeHTML(path: path), path)
            XCTAssertFalse(AttachmentLink.looksLikeHTML(path: path, mime: "text/plain"), path)
        }
    }

    func testHtmlPreviewLinkRoundTripsAndStaysInApp() throws {
        let url = try XCTUnwrap(AttachmentLink.htmlPreviewLinkURL(href: "orbit-attachment:att-123", name: "01-board.html"))
        XCTAssertEqual(url.scheme, AttachmentLink.htmlPreviewScheme)
        XCTAssertFalse(ExternalLink.mayLeaveTheApp(url))
        XCTAssertFalse(ExternalLink.isDead(url))
        let parsed = try XCTUnwrap(AttachmentLink.parseHtmlPreviewLink(url))
        XCTAssertEqual(parsed.href, "orbit-attachment:att-123")
        XCTAssertEqual(parsed.name, "01-board.html")
        XCTAssertNil(AttachmentLink.parseHtmlPreviewLink(URL(string: "https://example.com/01-board.html")!))
    }

    func testMarkdownFileRefRecognizesHTML() throws {
        let match = try XCTUnwrap(MarkdownFileRef.matches(in: "See [01-board.html](orbit-attachment:att-1 \"01-board.html\").").first)
        XCTAssertTrue(match.ref.isHTML)
        XCTAssertFalse(match.ref.isImage)
        let md = try XCTUnwrap(MarkdownFileRef.matches(in: "See [README.md](docs/README.md).").first)
        XCTAssertFalse(md.ref.isHTML)
    }

    // MARK: - Source wiring guards

    private func appSource(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp")
                .appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "HtmlPreviewPanelTests", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "Missing OrbitApp/\(relative)"])
    }

    func testFilePreviewPanelHardensMacHtmlFileView() throws {
        let panel = try appSource("Views/FilePreviewPanel.swift")
        XCTAssertTrue(panel.contains("config.websiteDataStore = .nonPersistent()"))
        XCTAssertTrue(panel.contains("config.defaultWebpagePreferences.allowsContentJavaScript = true"))
        XCTAssertTrue(panel.contains("webView.underPageBackgroundColor = .white"))
        XCTAssertTrue(panel.contains("webView.allowsMagnification = false"))
        XCTAssertTrue(panel.contains("webViewWebContentProcessDidTerminate"))
        XCTAssertTrue(panel.contains("runJavaScriptAlertPanelWithMessage"))
        XCTAssertTrue(panel.contains("FilePreviewLogic.htmlFitScale("))
        XCTAssertFalse(panel.contains("addScriptMessageHandler"), "untrusted HTML preview must expose no native JS bridge")
    }

    func testInlineHtmlChipsRouteToFilePreviewPanel() throws {
        let markdown = try appSource("Views/MarkdownView.swift")
        XCTAssertTrue(markdown.contains("match.ref.isHTML"))
        XCTAssertTrue(markdown.contains("AttachmentLink.htmlPreviewLinkURL("))

        let host = try appSource("Views/Console/TranscriptHost.swift")
        XCTAssertTrue(host.contains("appModel.openHtmlPreviewLink(url, sessionID: console.sessionID)"))

        let appModel = try appSource("AppModel.swift")
        XCTAssertTrue(appModel.contains("func openHtmlPreviewLink(_ url: URL, sessionID: String) -> Bool"))
    }
}
