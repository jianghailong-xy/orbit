import Foundation
import XCTest

/// Verifies that the native iOS/macOS HTML preview wires stay connected and sandboxed, matching
/// web's conversation (`sandbox="allow-scripts"`) and Drive (`sandbox=""`) HTML previews.
final class HTMLPreviewWiringTests: XCTestCase {

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "HTMLPreviewWiringTests", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "Missing \(relative)"])
    }

    func testHTMLPreviewWebViewIsSandboxedAndIsolated() throws {
        let webView = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/HTMLPreviewWebView.swift")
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
        let viewer = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/MonospaceOutputViewer.swift")
        XCTAssertTrue(viewer.contains("previewKind == .html && !showingSource"))
        XCTAssertTrue(viewer.contains("HTMLPreviewWebView(html: text, allowsScripts: true)"))

        XCTAssertTrue(viewer.contains("previewKind: file?.preview.kind ?? .plain"))

        // A chip and a file link hand the file to the transcript's one presenter, which no recycled row can take
        // down, and present it themselves only where there is none.
        let markdown = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/MarkdownView.swift")
        let attachments = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/AttachmentViews.swift")
        for view in [markdown, attachments] {
            XCTAssertTrue(view.contains("TextFilePreview(data: file.data, fileName: file.name, mime: file.mime)"))
            XCTAssertTrue(view.contains("@Environment(\\.openTextFilePreview) private var openTextFilePreview"))
            XCTAssertTrue(view.contains("openTextFilePreview(target)\n                } else {\n                    fallbackPreview = target"))
            XCTAssertTrue(view.contains(".textFilePreview($fallbackPreview, app: app)"))
            XCTAssertTrue(view.contains("store.resolveAttachmentFile("))
            XCTAssertFalse(view.contains(".monospaceOutputViewer("))
        }

        let selectable = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/SelectableText.swift")
        XCTAssertTrue(selectable.contains("openTextFilePreview"))
        XCTAssertTrue(selectable.contains("TextFilePreview(data: data, fileName: fileName)"))

        let host = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/TranscriptHost.swift")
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
            let sheet = try source("src/macos/OrbitApp/Sources/OrbitApp/" + path)
            XCTAssertTrue(sheet.contains(".environment(\\.openTextFilePreview, nil)"), path)
        }
    }

    func testDrivePreviewsRenderHTMLWithScriptsDisabled() throws {
        let iosDrive = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/DrivePhoneViews.swift")
        XCTAssertTrue(iosDrive.contains("case .html:"))
        XCTAssertTrue(iosDrive.contains("HTMLPreviewWebView(html: String(decoding: data, as: UTF8.self), allowsScripts: false)"))

        let macDrive = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/DriveViews.swift")
        XCTAssertTrue(macDrive.contains("case .html:"))
        XCTAssertTrue(macDrive.contains("HTMLPreviewWebView(html: String(decoding: data, as: UTF8.self), allowsScripts: false)"))
    }
}
