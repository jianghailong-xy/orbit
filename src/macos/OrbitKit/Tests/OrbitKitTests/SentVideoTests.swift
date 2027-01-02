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

    func testSentDriveVideoPathsAreExtractedAndTrailingOnesStripped() {
        let sent = DriveLogic.sentVideos(
            in: "是否可以像图 3 一样，在处理的时候更新下状态，请思考下这里的设计 /home/orbit/Drive/6682.mov"
        )
        XCTAssertEqual(sent.videos, [DriveLogic.SentVideo(path: "/6682.mov", name: "6682.mov")])
        XCTAssertEqual(sent.text, "是否可以像图 3 一样，在处理的时候更新下状态，请思考下这里的设计")

        let alone = DriveLogic.sentVideos(in: "/home/orbit/Drive/IMG_5766.MOV")
        XCTAssertEqual(alone.videos, [DriveLogic.SentVideo(path: "/IMG_5766.MOV", name: "IMG_5766.MOV")])
        XCTAssertEqual(alone.text, "")

        let spaced = DriveLogic.sentVideos(
            in: "Check /home/orbit/Drive/notes.md and /home/orbit/Drive/Orbit UI/Screen Recording (2).mov /home/orbit/Drive/clip.mp4 "
        )
        XCTAssertEqual(spaced.videos, [
            DriveLogic.SentVideo(path: "/Orbit UI/Screen Recording (2).mov", name: "Screen Recording (2).mov"),
            DriveLogic.SentVideo(path: "/clip.mp4", name: "clip.mp4"),
        ])
        XCTAssertEqual(spaced.text, "Check /home/orbit/Drive/notes.md and")

        let mid = DriveLogic.sentVideos(in: "Watch ~/Drive/6682.mov for the transition")
        XCTAssertEqual(mid.videos, [DriveLogic.SentVideo(path: "/6682.mov", name: "6682.mov")])
        XCTAssertEqual(mid.text, "Watch ~/Drive/6682.mov for the transition")

        XCTAssertEqual(DriveLogic.sentVideos(in: "!ffprobe /home/orbit/Drive/6682.mov").videos, [])
        XCTAssertEqual(DriveLogic.sentVideos(in: "`/home/orbit/Drive/6682.mov`").videos, [])
        XCTAssertEqual(DriveLogic.sentVideos(in: "[clip](/home/orbit/Drive/6682.mov)").videos, [])
    }

    func testBubbleAndComposerWireDriveVideosAndDirectAttachmentCap() throws {
        let bubble = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/MessageBubbles.swift")
        XCTAssertTrue(bubble.contains("ForEach(driveVideos) { ChatDriveVideo(video: $0) }"))
        let composer = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")
        XCTAssertTrue(composer.contains("if size > 0, size <= Attachments.maxFileBytes {\n            defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }\n            await console.attachFile(url: file)"))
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
