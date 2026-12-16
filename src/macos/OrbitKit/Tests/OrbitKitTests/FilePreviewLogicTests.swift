import Foundation
import XCTest
@testable import OrbitKit

final class FilePreviewLogicTests: XCTestCase {

    /// Matches web `HtmlFilePanel.test.tsx` `says which stylesheets a page links but was not attached with`.
    func testNamesStylesheetsAPageWasNotAttachedWith() {
        let page = "<!doctype html><head><link rel=\"stylesheet\" href=\"board.css\"><link rel=stylesheet href='../kit/kit.css?v=2'>" +
            "<link rel=\"stylesheet\" href=\"https://cdn.example/x.css\"><link rel=\"alternate stylesheet\" href=\"dark.css\">" +
            "<!-- <link rel=\"stylesheet\" href=\"old.css\"> --></head><h1>Board</h1>"
        XCTAssertEqual(FilePreviewLogic.unattachedStylesheets(html: page), ["board.css", "kit.css"])
        XCTAssertEqual(FilePreviewLogic.missingStylesNote(names: ["board.css", "kit.css"]),
                       "This page may be missing styles: board.css and kit.css weren't attached with it.")
        XCTAssertEqual(FilePreviewLogic.missingStylesNote(names: ["board.css"]),
                       "This page may be missing styles: board.css wasn't attached with it.")
        XCTAssertEqual(FilePreviewLogic.unattachedStylesheets(html: "<style>h1{color:red}</style><h1>Board</h1>"), [])
        XCTAssertEqual(FilePreviewLogic.unattachedStylesheets(
            html: "<base href=\"https://example.com/\"><link rel=\"stylesheet\" href=\"board.css\">"), [])
        XCTAssertNil(FilePreviewLogic.missingStylesNote(names: []))
    }

    /// Matches web `HtmlFilePanel.test.tsx` `classifies previewable vs download-only files`.
    func testClassifiesPreviewableVsDownloadOnlyFiles() {
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "board.html"), .html)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "index.HTM"), .html)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "README.md"), .markdown)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "notes.markdown"), .markdown)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "spec.pdf"), .pdf)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "subagent_concurrency_test.go"), .text)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "SessionSettingsSheet.swift"), .text)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "go.mod"), .text)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: ".gitignore"), .text)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "Makefile"), .text)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "Dockerfile"), .text)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "Untitled file", mime: "text/plain"), .text)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "blob", mime: "application/json; charset=utf-8"), .text)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "blob", mime: "text/html"), .html)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "blob", mime: "text/markdown"), .markdown)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "blob", mime: "application/pdf"), .pdf)
        XCTAssertNil(FilePreviewLogic.previewKind(name: "archive.zip"))
        XCTAssertNil(FilePreviewLogic.previewKind(name: "diagram.svg", mime: "image/svg+xml"))
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "photo.png", mime: "image/png"), .image)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "board-1.png"), .image)
        XCTAssertEqual(FilePreviewLogic.previewKind(name: "Attached file", mime: "image/png"), .image)
    }

    func testContentDispositionAndAttachmentNameResolution() {
        XCTAssertEqual(
            FilePreviewLogic.contentDispositionFileName(#"attachment; filename="board.html""#),
            "board.html"
        )
        XCTAssertEqual(
            FilePreviewLogic.contentDispositionFileName(#"attachment; filename="r_sum_.html"; filename*=UTF-8''r%C3%A9sum%C3%A9.html"#),
            "résumé.html"
        )
        XCTAssertNil(FilePreviewLogic.contentDispositionFileName("inline"))
        XCTAssertNil(FilePreviewLogic.contentDispositionFileName(nil))

        XCTAssertFalse(FilePreviewLogic.hasFileExtension("Attached file"))
        XCTAssertTrue(FilePreviewLogic.hasFileExtension("board.html"))
        XCTAssertTrue(FilePreviewLogic.hasFileExtension("bundle.zip"))

        XCTAssertEqual(
            FilePreviewLogic.resolveAttachmentName(label: "Attached file", headerFileName: "board.html"),
            "board.html"
        )
        XCTAssertEqual(
            FilePreviewLogic.resolveAttachmentName(label: "Attached file", headerFileName: "attachment"),
            "Attached file"
        )
        XCTAssertEqual(
            FilePreviewLogic.resolveAttachmentName(label: "Design board", headerFileName: "board.html"),
            "board.html"
        )
        XCTAssertEqual(
            FilePreviewLogic.resolveAttachmentName(label: "Attached file", headerFileName: nil),
            "Attached file"
        )
    }

    func testHeaderSubtitlesMatchWeb() {
        XCTAssertEqual(
            FilePreviewLogic.subtitle(name: "board.html", path: "docs/mocks/task-link-card/board.html"),
            "HTML · docs/mocks/task-link-card/board.html"
        )
        XCTAssertEqual(
            FilePreviewLogic.subtitle(name: "board.html", path: nil),
            "HTML · Attached to this conversation"
        )
        XCTAssertEqual(
            FilePreviewLogic.subtitle(name: "subagent_concurrency_test.go", path: nil),
            "Go · Attached to this conversation"
        )
        XCTAssertEqual(
            FilePreviewLogic.subtitle(name: "build.log", path: "build.log"),
            "Log file · build.log"
        )
        XCTAssertEqual(
            FilePreviewLogic.subtitle(name: "README.md", path: "docs/README.md"),
            "Markdown · docs/README.md"
        )
        XCTAssertEqual(
            FilePreviewLogic.subtitle(name: "spec.pdf", path: nil),
            "PDF document · Attached to this conversation"
        )
        XCTAssertEqual(
            FilePreviewLogic.subtitle(name: "Attached file", path: nil, mime: "image/png"),
            "Image · Attached to this conversation"
        )
        XCTAssertEqual(
            FilePreviewLogic.subtitle(name: "board-1.png", path: nil),
            "Image · Attached to this conversation"
        )
    }

    func testDecodeTextPreviewTruncatesOverOneMegabyte() {
        let small = Data("package main\n".utf8)
        let smallDecoded = FilePreviewLogic.decodeTextPreview(data: small)
        XCTAssertEqual(smallDecoded.text, "package main\n")
        XCTAssertFalse(smallDecoded.truncated)
        XCTAssertEqual(smallDecoded.totalBytes, small.count)

        let huge = Data(repeating: UInt8(ascii: "a"), count: FilePreviewLogic.textPreviewBytes + 2048)
        let hugeDecoded = FilePreviewLogic.decodeTextPreview(data: huge)
        XCTAssertTrue(hugeDecoded.truncated)
        XCTAssertEqual(hugeDecoded.text.count, FilePreviewLogic.textPreviewBytes)
        XCTAssertEqual(hugeDecoded.totalBytes, huge.count)
        XCTAssertTrue(
            FilePreviewLogic.truncatedNote(totalBytes: hugeDecoded.totalBytes)
                .hasPrefix("Showing the first 1 MB of ")
        )
    }

    func testHtmlFitScaleMatchesWeb() {
        XCTAssertEqual(FilePreviewLogic.htmlFitScale(panelWidth: 720, zoom: .fit), 0.5, accuracy: 0.0001)
        XCTAssertEqual(FilePreviewLogic.htmlFitScale(panelWidth: 1440, zoom: .fit), 1.0, accuracy: 0.0001)
        XCTAssertEqual(FilePreviewLogic.htmlFitScale(panelWidth: 1600, zoom: .fit), 1.0, accuracy: 0.0001)
        XCTAssertEqual(FilePreviewLogic.htmlFitScale(panelWidth: 720, zoom: .actual), 1.0, accuracy: 0.0001)
    }

    func testPanelLayoutDockedAndCrowdedOverlay() {
        // Wide detail pane: docks side-by-side at saved width (700), maxDocked = 1200 - 360 - 8 = 832
        let wide = FilePreviewLogic.panelLayout(availableDetailWidth: 1200, savedWidth: 700, gap: 8)
        XCTAssertFalse(wide.crowds)
        XCTAssertEqual(wide.width, 700, accuracy: 0.001)
        XCTAssertEqual(wide.maxDockedWidth, 832, accuracy: 0.001)

        // Medium detail pane: docks but clamps width to keep 360pt conversation (900 - 360 - 8 = 532)
        let medium = FilePreviewLogic.panelLayout(availableDetailWidth: 900, savedWidth: 700, gap: 8)
        XCTAssertFalse(medium.crowds)
        XCTAssertEqual(medium.width, 532, accuracy: 0.001)
        XCTAssertEqual(medium.maxDockedWidth, 532, accuracy: 0.001)

        // Narrow detail pane: 650 - 360 - 8 = 282 < 360 -> floats as overlay up to detail width
        let narrow = FilePreviewLogic.panelLayout(availableDetailWidth: 650, savedWidth: 700, gap: 8)
        XCTAssertTrue(narrow.crowds)
        XCTAssertEqual(narrow.width, 650, accuracy: 0.001)

        // Saved width smaller than detail width while crowded -> keeps saved width
        let narrowSmall = FilePreviewLogic.panelLayout(availableDetailWidth: 650, savedWidth: 420, gap: 8)
        XCTAssertTrue(narrowSmall.crowds)
        XCTAssertEqual(narrowSmall.width, 420, accuracy: 0.001)
    }

    func testCheckoutRelativeFilePath() {
        XCTAssertEqual(
            AttachmentLink.checkoutRelativeFilePath("docs/mocks/task-link-card/board.html"),
            "docs/mocks/task-link-card/board.html"
        )
        XCTAssertEqual(
            AttachmentLink.checkoutRelativeFilePath("./src/macos/OrbitApp/Sources/OrbitApp/Views/SessionSettingsSheet.swift:42-60"),
            "src/macos/OrbitApp/Sources/OrbitApp/Views/SessionSettingsSheet.swift"
        )
        XCTAssertNil(AttachmentLink.checkoutRelativeFilePath("https://example.com/a.html"))
        XCTAssertNil(AttachmentLink.checkoutRelativeFilePath("orbit-attachment:abc"))
        XCTAssertNil(AttachmentLink.checkoutRelativeFilePath("/root/.orbit/worktrees/s/a.swift"))
        XCTAssertNil(AttachmentLink.checkoutRelativeFilePath("../secret.txt"))
        XCTAssertNil(AttachmentLink.checkoutRelativeFilePath(".git/config"))
        XCTAssertNil(AttachmentLink.checkoutRelativeFilePath("docs/readme"))
    }
}
