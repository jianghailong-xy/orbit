import Foundation
import XCTest
@testable import OrbitKit

/// A video sent with a message plays in the bubble (web `AttachmentVideo`) instead of standing as a file card. The
/// player is SwiftUI in OrbitApp, which is not compiled here (`client.yml` compiles it), so its wiring is read from source.
final class SentVideoTests: XCTestCase {
    func testOnlyAKnownVideoTypeIsAVideo() {
        XCTAssertTrue(TurnAttachment(id: "a", mime: "video/mp4").isVideo)
        XCTAssertTrue(TurnAttachment(id: "a", mime: "Video/QuickTime").isVideo)
        XCTAssertFalse(TurnAttachment(id: "a", mime: "image/png").isVideo)
        XCTAssertFalse(TurnAttachment(id: "a", mime: "application/pdf").isVideo)
        // An unknown type is still read as an image, as before.
        XCTAssertFalse(TurnAttachment(id: "a").isVideo)
        XCTAssertTrue(TurnAttachment(id: "a").isImage)
    }

    func testTheBubblePlaysVideosAndKeepsThemOutOfTheFileCards() throws {
        let bubble = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/MessageBubbles.swift")
        XCTAssertTrue(bubble.contains("ForEach(videos) { ChatAttachmentVideo(attachment: $0)"))
        XCTAssertTrue(bubble.contains("bubble.attachments.filter { !$0.isImage && !$0.isVideo }"))
    }

    func testAVideoThatCannotPlayIsTheFileCard() throws {
        let view = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ChatAttachmentVideo.swift")
        XCTAssertTrue(view.contains("if failed {\n                ChatAttachmentFile(attachment: attachment)"))
        XCTAssertTrue(view.contains("guard let data = await store.data(for: attachment.id) else { failed = true; return }"))
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw CocoaError(.fileNoSuchFile)
    }
}
