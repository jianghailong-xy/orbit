import Foundation
import XCTest
@testable import OrbitKit

/// Unit and source-wiring tests for inline HTML preview chips (`AttachmentLink`, `MarkdownFileRef`,
/// `MarkdownView`, `ConsoleView`, `AppModel`) and hardened `MacHtmlFileView` inside `FilePreviewPanel`.
final class HtmlPreviewPanelTests: XCTestCase, WiringTestCase {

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

    func testHTMLPreviewWebViewIsSandboxedAndIsolated() throws {
        let webView = try appSource("Views/HTMLPreviewWebView.swift")
        XCTAssertTrue(webView.contains("websiteDataStore = .nonPersistent()"),
                      "HTML preview must use a non-persistent data store")
        XCTAssertTrue(webView.contains("loadHTMLString(html, baseURL: nil)"),
                      "HTML preview must load with an opaque baseURL")
        XCTAssertTrue(webView.contains("HTMLPreviewPolicy.allowsNavigation("),
                      "HTML preview must enforce HTMLPreviewPolicy on navigation")
        XCTAssertTrue(webView.contains("preferences.allowsContentJavaScript = allowsScripts"),
                      "HTML preview must enforce script permission per navigation")
        XCTAssertTrue(webView.contains("createWebViewWith configuration"),
                      "HTML preview must block window.open/target=_blank popups")
        XCTAssertFalse(webView.contains("addScriptMessageHandler"),
                       "HTML preview must not expose a native script bridge")
    }

    func testConversationViewersRenderHTMLWithScriptsEnabled() throws {
        let viewer = try appSource("Views/Console/MonospaceOutputViewer.swift")
        XCTAssertTrue(viewer.contains("previewKind == .html && !showingSource"))
        XCTAssertTrue(viewer.contains("HTMLPreviewWebView(html: text, allowsScripts: true)"))

        XCTAssertTrue(viewer.contains("previewKind: file?.preview.kind ?? .plain"))

        // A chip and a file link hand the file to the transcript's one presenter, which no recycled row can take
        // down, and present it themselves only where there is none.
        let markdown = try appSource("Views/MarkdownView.swift")
        let attachments = try appSource("Views/Console/AttachmentViews.swift")
        for view in [markdown, attachments] {
            XCTAssertTrue(view.contains("TextFilePreview(data: file.data, fileName: file.name, mime: file.mime)"))
            XCTAssertTrue(view.contains("@Environment(\\.openTextFilePreview) private var openTextFilePreview"))
            XCTAssertTrue(view.contains("openTextFilePreview(target)\n                } else {\n                    fallbackPreview = target"))
            XCTAssertTrue(view.contains(".textFilePreview($fallbackPreview, app: app)"))
            XCTAssertTrue(view.contains("store.resolveAttachmentFile("))
            XCTAssertFalse(view.contains(".monospaceOutputViewer("))
        }

        let selectable = try appSource("Views/Console/SelectableText.swift")
        XCTAssertTrue(selectable.contains("openTextFilePreview"))
        XCTAssertTrue(selectable.contains("TextFilePreview(data: data, fileName: fileName)"))

        let host = try appSource("Views/Console/TranscriptHost.swift")
        XCTAssertTrue(host.contains(".environment(\\.openTextFilePreview"))
        XCTAssertTrue(host.contains(".textFilePreview($filePreview, app: appModel)"))
        XCTAssertFalse(host.contains(".monospaceOutputViewer("))
        XCTAssertTrue(host.contains("target.sessionPreview = sessionPreview"),
                      "a previewed Markdown file can no longer fetch the images it names by path")
    }

    /// A sheet over the transcript inherits the host's `openTextFilePreview`, whose viewer would open under that
    /// sheet: a view presents one sheet at a time. Each one that draws Markdown opens its files itself.
    func testSheetsOverTheTranscriptOpenTheirOwnFiles() throws {
        for path in ["Views/ApprovalReview.swift", "Views/Console/WorkflowBlockViews.swift", "Views/FilePreviewPanel.swift"] {
            let sheet = try appSource("" + path)
            XCTAssertTrue(sheet.contains(".environment(\\.openTextFilePreview, nil)"), path)
        }
    }

    func testDrivePreviewsRenderHTMLWithScriptsDisabled() throws {
        let iosDrive = try appSource("Views/DrivePhoneViews.swift")
        XCTAssertTrue(iosDrive.contains("case .html:"))
        XCTAssertTrue(iosDrive.contains("HTMLPreviewWebView(html: String(decoding: data, as: UTF8.self), allowsScripts: false)"))

        let macDrive = try appSource("Views/DriveViews.swift")
        XCTAssertTrue(macDrive.contains("case .html:"))
        XCTAssertTrue(macDrive.contains("HTMLPreviewWebView(html: String(decoding: data, as: UTF8.self), allowsScripts: false)"))
    }
}
