import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
import OrbitKit
@testable import OrbitApp

/// POST /sessions answered 201; records every create's JSON body.
private final class CreateRecordingURLProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    private static var bodies: [[String: Any]] = []

    static func reset() { lock.lock(); bodies = []; lock.unlock() }
    static var creates: [[String: Any]] { lock.lock(); defer { lock.unlock() }; return bodies }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard request.httpMethod == "POST", request.url!.path.hasSuffix("/sessions") else { return respond(404, "") }
        let body = (try? JSONSerialization.jsonObject(with: Self.body(of: request)) as? [String: Any]) ?? [:]
        Self.lock.lock(); Self.bodies.append(body); Self.lock.unlock()
        respond(201, #"""
        {"id":"S9","title":"New","status":"PENDING","runStatus":"PENDING","sessionState":"PENDING","lifecycleState":"OPEN",
         "filingState":"OPEN","agentId":"a1","assignedRunnerId":"hpc","engine":"claude","provider":"claude",
         "model":"claude-opus-5-5","permissionMode":"default","createdAt":"2026-12-20T10:00:00.000Z",
         "updatedAt":"2026-12-20T10:00:00.000Z","pendingApprovals":0,"tags":[],"source":"USER"}
        """#)
    }

    override func stopLoading() {}

    private func respond(_ status: Int, _ body: String) {
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    private static func body(of request: URLRequest) -> Data {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let read = stream.read(&buffer, maxLength: buffer.count)
            guard read > 0 else { break }
            data.append(buffer, count: read)
        }
        return data
    }
}

/// A video picked from Photos is a staged chip like any video's while it goes up to Drive, and the message
/// carries its Drive path in its text (`ConsoleModel.attachDriveVideo`).
@MainActor
final class DriveVideoChipTests: XCTestCase {
    private func draft() throws -> ConsoleModel {
        let agent = try JSONDecoder().decode(Agent.self, from: Data(#"""
        {"id":"a1","name":"orbit-ws01","provider":"claude","runnerId":"hpc","enabled":true,"enableWorktree":false,
         "effort":"","workDir":"/root/orbit","appendSystemPrompt":"","workDirExists":true,"workDirIsGit":true}
        """#.utf8))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CreateRecordingURLProtocol.self]
        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        CreateRecordingURLProtocol.reset()
        return ConsoleModel(draftFor: agent, defaultModel: "claude-opus-5-5", baseURL: baseURL, tokenStore: tokens,
                            attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
                            session: URLSession(configuration: configuration))
    }

    /// A picker's staged copy: the bytes don't need to be a playable video for what's tested here.
    private func pickedFile() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString)/IMG_5766.MOV")
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(repeating: 1, count: 4096).write(to: url)
        return url
    }

    private func settle(until done: () -> Bool) async {
        for _ in 0..<100 where !done() { try? await Task.sleep(nanoseconds: 20_000_000) }
    }

    func testTheChipUploadsThenTheMessageCarriesItsDrivePath() async throws {
        let console = try draft()
        console.attachDriveVideo(file: try pickedFile()) { _ in
            try? await Task.sleep(nanoseconds: 200_000_000)
            return "/mnt/drive/IMG_5766.MOV"
        }
        let chip = try XCTUnwrap(console.pendingAttachments.first)
        XCTAssertEqual(chip.filename, "IMG_5766.MOV")
        XCTAssertTrue(chip.isUploading, "a spinner until Drive has it")
        XCTAssertEqual(console.composerText, "", "the draft's words stay the owner's: no path typed into them")

        // Sent mid-upload: the send waits for it, as it does for an image's.
        console.composerText = "Look at this bug"
        await console.send()

        let body = try XCTUnwrap(CreateRecordingURLProtocol.creates.first)
        XCTAssertEqual(body["prompt"] as? String, "Look at this bug /mnt/drive/IMG_5766.MOV")
        XCTAssertEqual((body["attachmentIds"] as? [String]) ?? [], [], "it's no attachment of the turn")
        XCTAssertTrue(console.pendingAttachments.isEmpty)
    }

    func testAVideoAloneSendsItsPath() async throws {
        let console = try draft()
        console.attachDriveVideo(file: try pickedFile()) { _ in "/mnt/drive/IMG_5766.MOV" }
        await settle { console.pendingAttachments.first?.drivePath != nil }
        await console.send()
        XCTAssertEqual(CreateRecordingURLProtocol.creates.first?["prompt"] as? String, "/mnt/drive/IMG_5766.MOV")
    }

    func testARemovedChipLeavesItsPathOut() async throws {
        let console = try draft()
        console.attachDriveVideo(file: try pickedFile()) { _ in "/mnt/drive/IMG_5766.MOV" }
        await settle { console.pendingAttachments.first?.drivePath != nil }
        console.removeAttachment(try XCTUnwrap(console.pendingAttachments.first))
        console.composerText = "Never mind the video"
        await console.send()
        XCTAssertEqual(CreateRecordingURLProtocol.creates.first?["prompt"] as? String, "Never mind the video")
    }

    func testAFailedUploadDropsTheChipAndSaysSo() async throws {
        let console = try draft()
        console.attachDriveVideo(file: try pickedFile()) { _ in nil }
        await settle { console.pendingAttachments.isEmpty }
        XCTAssertTrue(console.pendingAttachments.isEmpty)
        XCTAssertEqual(console.statusMessage, "Couldn\u{2019}t upload IMG_5766.MOV to Drive")
    }
}
