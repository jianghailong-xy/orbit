import Foundation
import OrbitKit
import XCTest

final class SessionDraftsTests: XCTestCase {
    func testFormatIgnoresEmptyAndWhitespaceDrafts() {
        XCTAssertNil(SessionDraftPreview.format(text: nil))
        XCTAssertNil(SessionDraftPreview.format(text: ""))
        XCTAssertNil(SessionDraftPreview.format(text: "   \n\t  "))
    }

    func testFormatFlattensMultilineTextAndPrefersTextOverAttachments() {
        let preview = SessionDraftPreview.format(
            text: "  Merge into main\n  to   upgrade  ",
            attachmentMimeTypes: ["image/png"]
        )
        XCTAssertEqual(preview, SessionDraftPreview(text: "Merge into main to upgrade", attachmentOnly: false))
        XCTAssertEqual(preview?.hint, "Draft: Merge into main to upgrade")
    }

    func testFormatSummarizesAttachmentOnlyDrafts() {
        XCTAssertEqual(
            SessionDraftPreview.format(text: "", attachmentMimeTypes: ["image/jpeg"]),
            SessionDraftPreview(text: "1 image", attachmentOnly: true)
        )
        XCTAssertEqual(
            SessionDraftPreview.format(text: "  ", attachmentMimeTypes: ["image/png", "image/webp"]),
            SessionDraftPreview(text: "2 images", attachmentOnly: true)
        )
        XCTAssertEqual(
            SessionDraftPreview.format(text: nil, attachmentMimeTypes: ["application/pdf"]),
            SessionDraftPreview(text: "1 file", attachmentOnly: true)
        )
        XCTAssertEqual(
            SessionDraftPreview.format(text: nil, attachmentMimeTypes: ["text/plain", "application/json"]),
            SessionDraftPreview(text: "2 files", attachmentOnly: true)
        )
        XCTAssertEqual(
            SessionDraftPreview.format(text: nil, attachmentMimeTypes: ["image/png", "application/pdf"]),
            SessionDraftPreview(text: "2 attachments", attachmentOnly: true)
        )
    }

    func testDefaultsStorePersistsNormalizesAndClearsPerServer() throws {
        let suite = "SessionDraftsTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let urlA = URL(string: "https://a.example.com")!
        let urlB = URL(string: "https://b.example.com")!
        let storeA = SessionDraftDefaultsStore(baseURL: urlA, defaults: defaults)
        let storeB = SessionDraftDefaultsStore(baseURL: urlB, defaults: defaults)

        storeA.setText("Merge into main\nto upgrade", for: "sess-1")
        XCTAssertEqual(storeA.text(for: "sess-1"), "Merge into main\nto upgrade")
        XCTAssertNil(storeB.text(for: "sess-1"))

        storeA.setText("   \n ", for: "sess-1")
        XCTAssertNil(storeA.text(for: "sess-1"))
        XCTAssertTrue(storeA.loadAll().isEmpty)
    }

    func testSessionRowWiringShowsDraftPillThroughObservedCell() throws {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var root: URL?
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/ConsoleRegistry.swift")
            if FileManager.default.fileExists(atPath: candidate.path) {
                root = dir
                break
            }
            dir.deleteLastPathComponent()
        }
        let repo = try XCTUnwrap(root)
        let registry = try String(contentsOf: repo.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/ConsoleRegistry.swift"), encoding: .utf8)
        let agents = try String(contentsOf: repo.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/Views/AgentsView.swift"), encoding: .utf8)
        let pills = try String(contentsOf: repo.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionMarkPills.swift"), encoding: .utf8)

        XCTAssertTrue(registry.contains("ObservedDraftCell"), "Draft observation must be isolated per session ID")
        XCTAssertTrue(registry.contains("func draftPreview(for sessionID: String) -> SessionDraftPreview?"))
        XCTAssertTrue(pills.contains("struct SessionDraftPillView: View"))
        XCTAssertTrue(agents.contains("SessionDraftPillView()"))
        XCTAssertTrue(agents.contains("app.consoleRegistry?.draftPreview(for: session.id)"))
        XCTAssertTrue(
            agents.contains("deleted || app.isHighlightedRow(storageKey: PublicID.storageKey(session.id))"),
            "Active session row must hide the Draft pill until the user switches sessions"
        )
    }
}
