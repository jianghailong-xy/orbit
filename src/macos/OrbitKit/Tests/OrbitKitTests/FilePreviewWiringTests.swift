import Foundation
import XCTest

/// Verifies the macOS file preview panel wiring matches web (`HtmlFileView.tsx` / `WorkspaceView.tsx`)
/// across `AppModel`, `MainView`, `FilePreviewPanel`, `MarkdownView`, `AttachmentViews`, and `MonospaceOutputViewer`.
final class FilePreviewWiringTests: XCTestCase {

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "FilePreviewWiringTests", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "Missing \(relative)"])
    }

    func testMacPagePanelHostsFilePreviewInRightSlot() throws {
        let main = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/MainView.swift")
        XCTAssertTrue(main.contains("@AppStorage(FilePreviewLogic.columnWidthKey) private var filePreviewColWidth"))
        XCTAssertTrue(main.contains("FilePreviewLogic.panelLayout("))
        XCTAssertTrue(main.contains("FilePreviewPanel("))
        XCTAssertTrue(main.contains("model.closeMacFilePreview()"))
        XCTAssertTrue(main.contains("model.closeMacFilePreviewAndProjectColumn()"))
        XCTAssertTrue(main.contains(".onChange(of: model.selectedAgentSessionID) { _, _ in model.closeMacFilePreview() }"))
        XCTAssertTrue(main.contains(".onChange(of: model.selectedSection) { _, _ in model.closeMacFilePreview() }"))
    }

    func testFilePreviewPanelDownloadsWithQuarantineMarkAndRendersAllKinds() throws {
        let panel = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/FilePreviewPanel.swift")
        XCTAssertTrue(panel.contains("try DownloadMark.write(bytes, to: url)"))
        XCTAssertFalse(panel.contains("bytes.write("))
        XCTAssertFalse(panel.contains("quarantineProperties"))
        XCTAssertTrue(panel.contains("config.websiteDataStore = .nonPersistent()"))
        XCTAssertTrue(panel.contains("FilePreviewLogic.htmlFitScale("))
        XCTAssertTrue(panel.contains("bytes.count > FilePreviewLogic.pdfPreviewBytes"))
        XCTAssertTrue(panel.contains("PDFDocument(data: data)"))
        XCTAssertTrue(panel.contains("MarkdownView(source: decoded.text)"))
        XCTAssertTrue(panel.contains("MacCodeScrollView("))
        XCTAssertTrue(panel.contains("DiffSyntax.language(forPath:"))
        XCTAssertTrue(panel.contains("scrollView.contentView.scroll(to: .zero)"))
    }

    func testTranscriptChipsOpenRightPanelAndFallbackDialog() throws {
        for path in [
            "src/macos/OrbitApp/Sources/OrbitApp/Views/MarkdownView.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/Console/AttachmentViews.swift",
        ] {
            let text = try source(path)
            XCTAssertTrue(text.contains("app?.macFilePreviewPanelAvailable == true"), path)
            XCTAssertTrue(text.contains("app?.openMacFilePreview(request)"), path)
            XCTAssertTrue(text.contains("FilePreviewDialogSheet(file: target)"), path)
            XCTAssertTrue(text.contains("app?.isMacFilePreviewOpen(key: $0.key) == true"), path)
            XCTAssertTrue(text.contains("OrbitTokens.Palette.brandTint"), path)
            XCTAssertTrue(text.contains("OrbitTokens.Palette.brandBorder"), path)
        }
    }

    func testMonospaceOutputViewerUsesMacCodeScrollView() throws {
        let viewer = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/MonospaceOutputViewer.swift")
        XCTAssertTrue(viewer.contains("MacCodeScrollView("))
        XCTAssertTrue(viewer.contains("actions: macActions"))
        XCTAssertFalse(viewer.contains("NSTextView.scrollableTextView()"))
    }
}
