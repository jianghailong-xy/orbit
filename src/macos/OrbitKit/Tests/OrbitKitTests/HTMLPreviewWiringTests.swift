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

        let markdown = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/MarkdownView.swift")
        XCTAssertTrue(markdown.contains("previewKind: textPreview?.kind ?? .plain"))

        let attachments = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/AttachmentViews.swift")
        XCTAssertTrue(attachments.contains("TextFilePreview(data: data, fileName: resolvedName, mime: resolvedMime)"))
        XCTAssertTrue(attachments.contains("previewKind: textPreview?.kind ?? .plain"))

        let selectable = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/SelectableText.swift")
        XCTAssertTrue(selectable.contains("openTextFilePreview"))
        XCTAssertTrue(selectable.contains("TextFilePreview(data: data, fileName: fileName)"))

        let console = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        XCTAssertTrue(console.contains(".environment(\\.openTextFilePreview"))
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
