#if os(macOS)
import AppKit
import XCTest
import OrbitKit
@testable import OrbitApp

/// ⌘V of a file copied in Finder or WeChat attaches it; it used to type the file's path.
@MainActor
final class PastedFilesTests: XCTestCase {
    private var dir: URL!
    private var pasteboard: NSPasteboard!

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        pasteboard = NSPasteboard.withUniqueName()
    }

    override func tearDown() async throws {
        pasteboard.releaseGlobally()
        try? FileManager.default.removeItem(at: dir)
    }

    private func file(_ name: String, _ data: Data = Data("bytes".utf8)) throws -> URL {
        let url = dir.appendingPathComponent(name)
        try data.write(to: url)
        return url
    }

    private func copy(_ urls: [URL]) {
        pasteboard.clearContents()
        pasteboard.writeObjects(urls as [NSURL])
    }

    func testCopiedFilesAreRead() throws {
        let urls = [try file("clip.mp4"), try file("notes.pdf")]
        copy(urls)
        XCTAssertEqual(pasteboard.orbitPastedFiles().map(\.lastPathComponent), ["clip.mp4", "notes.pdf"])
    }

    func testTextLinksAndFoldersStillPasteAsText() throws {
        pasteboard.clearContents()
        pasteboard.setString("/Users/me/clip.mp4", forType: .string)
        XCTAssertEqual(pasteboard.orbitPastedFiles(), [])
        copy([URL(string: "https://example.com/clip.mp4")!])
        XCTAssertEqual(pasteboard.orbitPastedFiles(), [])
        copy([dir])
        XCTAssertEqual(pasteboard.orbitPastedFiles(), [])
    }

    func testPastedFilesAreStagedUnderTheirNames() async throws {
        let agent = try JSONDecoder().decode(Agent.self, from: Data(#"""
        {"id":"a1","name":"orbit","provider":"claude","runnerId":"r1","enabled":true,"enableWorktree":false,
         "effort":"","workDir":"/root/orbit","appendSystemPrompt":"","workDirExists":true,"workDirIsGit":true}
        """#.utf8))
        let baseURL = URL(string: "http://127.0.0.1:9")!
        let tokens = InMemoryTokenStore()
        let console = ConsoleModel(draftFor: agent, defaultModel: "claude-opus-5-6", baseURL: baseURL,
                                   tokenStore: tokens,
                                   attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens))
        let pixel = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")!
        await console.attachPastedFiles([try file("clip.mp4"), try file("shot.png", pixel)])
        XCTAssertEqual(console.pendingAttachments.map(\.filename), ["clip.mp4", "shot.png"])
        XCTAssertEqual(console.pendingAttachments.map(\.mimeType), ["video/mp4", "image/png"])
    }
}
#endif
