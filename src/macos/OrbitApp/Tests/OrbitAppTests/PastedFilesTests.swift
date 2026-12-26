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

    private func draft() throws -> ConsoleModel {
        let agent = try JSONDecoder().decode(Agent.self, from: Data(#"""
        {"id":"a1","name":"orbit","provider":"claude","runnerId":"r1","enabled":true,"enableWorktree":false,
         "effort":"","workDir":"/root/orbit","appendSystemPrompt":"","workDirExists":true,"workDirIsGit":true}
        """#.utf8))
        let baseURL = URL(string: "http://127.0.0.1:9")!
        let tokens = InMemoryTokenStore()
        return ConsoleModel(draftFor: agent, defaultModel: "claude-opus-5-6", baseURL: baseURL,
                            tokenStore: tokens,
                            attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens))
    }

    /// A file of `size` bytes, sparse: only its size is read here.
    private func file(_ name: String, size: Int) throws -> URL {
        let url = try file(name)
        let handle = try FileHandle(forWritingTo: url)
        try handle.truncate(atOffset: UInt64(size))
        try handle.close()
        return url
    }

    func testAFilePastTheCapGoesToDriveAndStaysOnTheMac() async throws {
        let console = try draft()
        let big = [try file("clip.mp4", size: Attachments.maxFileBytes + 1),
                   try file("logs.zip", size: Attachments.maxFileBytes + 1)]
        let small = try file("small.mp4", size: 1024)
        var sent: [String] = []
        await console.attachPastedFiles(big + [small]) { url in
            sent.append(url.lastPathComponent)
            return "/mnt/drive/" + url.lastPathComponent
        }
        for _ in 0..<100 where console.pendingAttachments.filter({ $0.drivePath != nil }).count < 2 {
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(sent.sorted(), ["clip.mp4", "logs.zip"])
        XCTAssertEqual(console.pendingAttachments.filter(\.inDrive).map(\.filename), ["clip.mp4", "logs.zip"],
                       "a chip says it goes to Drive; the small one doesn't")
        XCTAssertEqual(console.pendingAttachments.compactMap(\.drivePath),
                       ["/mnt/drive/clip.mp4", "/mnt/drive/logs.zip"])
        for chip in console.pendingAttachments { console.removeAttachment(chip) }
        XCTAssertTrue(big.allSatisfy { FileManager.default.fileExists(atPath: $0.path) })
    }

    func testWithoutDriveAFilePastTheCapIsRefused() async throws {
        let console = try draft()
        await console.attachPastedFiles([try file("clip.mp4", size: Attachments.maxFileBytes + 1)])
        XCTAssertTrue(console.pendingAttachments.isEmpty)
        XCTAssertEqual(console.statusMessage, "File exceeds the 25MB limit")
    }

    func testPastedFilesAreStagedUnderTheirNames() async throws {
        let console = try draft()
        let pixel = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")!
        await console.attachPastedFiles([try file("clip.mp4"), try file("shot.png", pixel)])
        XCTAssertEqual(console.pendingAttachments.map(\.filename), ["clip.mp4", "shot.png"])
        XCTAssertEqual(console.pendingAttachments.map(\.mimeType), ["video/mp4", "image/png"])
    }
}
#endif
