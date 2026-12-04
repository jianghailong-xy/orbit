import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
import OrbitKit
@testable import OrbitApp

/// POST /attachments, answered after a short wait so a chip can still be uploading when its draft is
/// refiled: with an id, or with a 500 while `fails`.
private final class SlowUploadURLProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    private static var failing = false
    static var fails: Bool {
        get { lock.lock(); defer { lock.unlock() }; return failing }
        set { lock.lock(); defer { lock.unlock() }; failing = newValue }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard request.httpMethod == "POST", request.url!.path.hasSuffix("/attachments") else {
            return respond(404, "")
        }
        let fails = Self.fails
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.3) {
            fails ? self.respond(500, #"{"statusCode":500,"message":"disk full"}"#)
                  : self.respond(201, #"{"id":"att-1"}"#)
        }
    }

    override func stopLoading() {}

    private func respond(_ status: Int, _ body: String) {
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

/// Picking another folder or workspace from the new-session draft's place pill opens a new draft; the
/// files staged in the one left go with it (an iPhone report, 2026-12-04: a shared .ips file was gone
/// once the folder was picked).
@MainActor
final class DraftRefileAttachmentsTests: XCTestCase {
    private func draft() throws -> ConsoleModel {
        let agent = try JSONDecoder().decode(Agent.self, from: Data(#"""
        {"id":"a1","name":"orbit-ws01","provider":"claude","runnerId":"hpc","enabled":true,"enableWorktree":false,
         "effort":"","workDir":"/root/orbit","appendSystemPrompt":"","workDirExists":true,"workDirIsGit":true}
        """#.utf8))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [SlowUploadURLProtocol.self]
        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        return ConsoleModel(draftFor: agent, defaultModel: "claude-opus-5-5", baseURL: baseURL, tokenStore: tokens,
                            attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
                            session: URLSession(configuration: configuration))
    }

    private func settle(_ console: ConsoleModel, until done: () -> Bool) async {
        for _ in 0..<100 where !done() { try? await Task.sleep(nanoseconds: 50_000_000) }
    }

    private func stage(_ console: ConsoleModel) {
        console.attach(filename: "Orbit-2026-12-04-011124.ips", mimeType: "application/octet-stream",
                       data: Data(repeating: 7, count: 31_000))
    }

    func testAnUploadedChipComesAlongWithItsId() async throws {
        SlowUploadURLProtocol.fails = false
        let left = try draft()
        stage(left)
        await settle(left) { left.pendingAttachments.first?.remoteID != nil }

        let next = try draft()
        next.adoptStagedAttachments(from: left)

        XCTAssertEqual(next.pendingAttachments.map(\.filename), ["Orbit-2026-12-04-011124.ips"])
        XCTAssertEqual(next.pendingAttachments.first?.remoteID, "att-1")
    }

    func testAChipStillUploadingTakesItsIdWhenTheUploadAnswers() async throws {
        SlowUploadURLProtocol.fails = false
        let left = try draft()
        stage(left)

        let next = try draft()
        next.adoptStagedAttachments(from: left)
        XCTAssertEqual(next.pendingAttachments.count, 1, "the chip shows at once")
        XCTAssertNil(next.pendingAttachments.first?.remoteID)

        await settle(next) { next.pendingAttachments.first?.remoteID != nil }
        XCTAssertEqual(next.pendingAttachments.first?.remoteID, "att-1")
    }

    func testAChipWhoseUploadFailsIsDroppedWithTheReason() async throws {
        SlowUploadURLProtocol.fails = true
        let left = try draft()
        stage(left)

        let next = try draft()
        next.adoptStagedAttachments(from: left)
        await settle(next) { next.pendingAttachments.isEmpty }

        XCTAssertTrue(next.pendingAttachments.isEmpty)
        XCTAssertEqual(next.statusMessage?.hasPrefix("Upload failed — Orbit-2026-12-04-011124.ips"), true)
    }
}
