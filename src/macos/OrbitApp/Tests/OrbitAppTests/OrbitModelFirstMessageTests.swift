import SwiftUI
import XCTest
import OrbitKit
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

/// The server behind a new session of someone with no model: what GET /free-model-trial answers, whether the free
/// credit is given, and every write it received.
final class OrbitOfferServer: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    private static var offer = ""
    private static var creditStatus = 201
    private static var providers = "[]"
    private static var machine = runner
    private static var written: [(path: String, body: [String: Any])] = []

    static func set(eligible: Bool = true, accepted: Bool = false, off: Bool = false, creditStatus: Int = 201,
                    providers: String = "[]", machine: String = OrbitOfferServer.runner, clear: Bool = false) {
        lock.lock(); defer { lock.unlock() }
        let orbit = off ? "" : """
        ,"orbitModels":{"eligible":\(eligible),"reason":\(eligible ? "null" : "\"HAS_MODEL\""),"accepted":\(accepted),
        "provider":"orbit-models","defaultModel":"deepseek-flash",
        "models":[{"value":"deepseek-flash","label":"DeepSeek V4.1 Flash","contextWindow":1000000}]}
        """
        offer = "{\"eligible\":false,\"reason\":\"CLOUD_OFF\",\"consented\":false,\"models\":[],\"defaultModel\":\"x\"\(orbit)}"
        self.creditStatus = creditStatus
        self.providers = providers
        self.machine = machine
        if clear { written = [] }
    }
    static var creates: [[String: Any]] {
        lock.lock(); defer { lock.unlock() }
        return written.filter { $0.path.hasSuffix("/sessions") }.map(\.body)
    }
    static var credits: Int {
        lock.lock(); defer { lock.unlock() }
        return written.filter { $0.path.hasSuffix("/orbit-models/credit") }.count
    }

    static let runner = #"""
    {"id":"cloud","name":"Orbit Cloud","online":true,"engines":[
      {"engine":"claude","installed":true,"auth":"no"},{"engine":"codex","installed":true,"auth":"no"},
      {"engine":"opencode","installed":true,"auth":"unknown"}]}
    """#
    /// The same machine once Claude Code is signed in on it.
    static let signedInRunner = runner.replacingOccurrences(
        of: #""engine":"claude","installed":true,"auth":"no""#, with: #""engine":"claude","installed":true,"auth":"yes""#)
    private static let made = #"""
    {"id":"S9","title":"New","status":"PENDING","engine":"opencode","provider":"orbit-models","model":"deepseek-flash",
     "createdAt":"2026-12-30T10:00:00.000Z","updatedAt":"2026-12-30T10:00:00.000Z"}
    """#

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let path = request.url!.path
        Self.lock.lock()
        if request.httpMethod == "POST" { Self.written.append((path, Self.body(of: request))) }
        let answer: (Int, String)
        switch (request.httpMethod, path) {
        case ("POST", _) where path.hasSuffix("/sessions"): answer = (201, Self.made)
        case ("POST", _) where path.hasSuffix("/orbit-models/credit"):
            answer = (Self.creditStatus, Self.creditStatus == 201 ? #"{"currency":"USD"}"# : #"{"message":"Try again later"}"#)
        case (_, _) where path.hasSuffix("/free-model-trial"): answer = (200, Self.offer)
        case (_, _) where path.hasSuffix("/providers"): answer = (200, Self.providers)
        case (_, _) where path.hasSuffix("/runners"): answer = (200, "[\(Self.machine)]")
        default: answer = (404, "{}")
        }
        Self.lock.unlock()
        let response = HTTPURLResponse(url: request.url!, statusCode: answer.0, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(answer.1.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    private static func body(of request: URLRequest) -> [String: Any] {
        var data = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 4096)
            while case let read = stream.read(&buffer, maxLength: buffer.count), read > 0 { data.append(buffer, count: read) }
        }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    }

    @MainActor static func draft() throws -> ConsoleModel {
        let agent = try JSONDecoder().decode(Agent.self, from: Data(#"""
        {"id":"a1","name":"my-app","provider":"claude","runnerId":"cloud","enabled":true}
        """#.utf8))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [OrbitOfferServer.self]
        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        let console = ConsoleModel(draftFor: agent, defaultModel: "claude-opus-5-5", configuredProvidersLoaded: true,
                                   baseURL: baseURL, tokenStore: tokens,
                                   attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
                                   session: URLSession(configuration: configuration))
        console.adoptRunnerSnapshot(try JSONDecoder().decode(Runner.self, from: Data(runner.utf8)))
        return console
    }
}

/// A first message with no model connected waits under Orbit's own (docs/orbit-models-design.md §3; web
/// `WorkspaceView.freeModelTrial.test.tsx`).
@MainActor
final class OrbitModelFirstMessageTests: XCTestCase {
    private func send(_ console: ConsoleModel) async {
        console.composerText = "Fix the build"
        await console.send()
    }

    /// A draft whose first message is held under the card.
    private func held() async throws -> ConsoleModel {
        OrbitOfferServer.set(clear: true)
        let console = try OrbitOfferServer.draft()
        await console.refreshOrbitOffer()
        await send(console)
        XCTAssertTrue(console.orbitHeld)
        return console
    }

    func testAFirstMessageWithNoModelIsHeldUnderTheOffer() async throws {
        OrbitOfferServer.set(clear: true)
        let console = try OrbitOfferServer.draft()
        console.composerText = "Fix the build"
        XCTAssertFalse(console.canSend, "nothing here runs it before the offer is read")
        await console.refreshOrbitOffer()
        XCTAssertEqual(console.orbitOffer?.model.label, "DeepSeek V4.1 Flash")
        XCTAssertTrue(console.canSend)
        XCTAssertFalse(console.draftCantRun)

        await console.send()

        XCTAssertTrue(console.orbitHeld)
        XCTAssertEqual(console.draftPendingBubble?.awaitingModel, true)
        XCTAssertEqual(console.draftPendingBubble?.text, "Fix the build")
        XCTAssertEqual(OrbitOfferServer.creates.count, 0)
        XCTAssertEqual(OrbitOfferServer.credits, 0, "nothing is accepted for them")
    }

    func testStartFreeAcceptsAndSendsTheMessageOnce() async throws {
        let console = try await held()

        async let first: Void = console.startOnOrbitModel()
        async let second: Void = console.startOnOrbitModel()
        _ = await (first, second)
        OrbitOfferServer.set(accepted: true)
        await console.refreshOrbitOffer()
        await console.startOnOrbitModel()

        XCTAssertEqual(OrbitOfferServer.credits, 1)
        XCTAssertEqual(OrbitOfferServer.creates.count, 1)
        let body = try XCTUnwrap(OrbitOfferServer.creates.first)
        XCTAssertEqual(body["prompt"] as? String, "Fix the build")
        XCTAssertEqual(body["engine"] as? String, "opencode")
        XCTAssertEqual(body["provider"] as? String, "orbit-models")
        XCTAssertEqual(body["model"] as? String, "deepseek-flash")
        XCTAssertNotNil(body["clientRequestId"])
        XCTAssertNil(console.draftPendingBubble)
    }

    func testARefusedAcceptanceLeavesTheMessageHeldAndSaysWhy() async throws {
        let console = try await held()
        OrbitOfferServer.set(creditStatus: 409)

        await console.startOnOrbitModel()

        XCTAssertTrue(console.orbitHeld)
        XCTAssertEqual(console.orbitStartError, "Try again later")
        XCTAssertEqual(OrbitOfferServer.creates.count, 0)
    }

    func testConnectYourOwnKeepsTheMessageHeldUntilASignInSendsItThere() async throws {
        let console = try await held()

        console.orbitConnecting = true
        await console.refreshOrbitOffer()
        XCTAssertTrue(console.orbitHeld, "looking at the ways to connect sends nothing")
        XCTAssertEqual(OrbitOfferServer.creates.count, 0)

        await console.sendHeldMessage(on: .codex)
        XCTAssertEqual(OrbitOfferServer.credits, 0)
        XCTAssertEqual(OrbitOfferServer.creates.count, 1)
        let body = try XCTUnwrap(OrbitOfferServer.creates.first)
        XCTAssertEqual(body["engine"] as? String, "codex")
        XCTAssertEqual(body["provider"] as? String, "codex")
        XCTAssertNotEqual(body["model"] as? String, "deepseek-flash")
    }

    func testAKeyAddedElsewhereSendsTheHeldMessageOnIt() async throws {
        let console = try await held()
        console.orbitConnecting = true
        OrbitOfferServer.set(eligible: false, providers: #"""
        [{"slug":"mine","label":"Mine","runtime":"claude","engines":["claude"],
          "models":[{"value":"m1","label":"M1"}],"defaultModel":"m1"}]
        """#)

        await console.refreshOrbitOffer()

        XCTAssertEqual(OrbitOfferServer.credits, 0)
        XCTAssertEqual(OrbitOfferServer.creates.count, 1)
        let body = try XCTUnwrap(OrbitOfferServer.creates.first)
        XCTAssertEqual(body["engine"] as? String, "claude")
        XCTAssertEqual(body["provider"] as? String, "mine")
        XCTAssertEqual(body["model"] as? String, "m1")
    }

    /// The machine's row read again by the app after a sign-in on another page (`adoptDraftRunner`).
    private func signInElsewhere() throws -> Runner {
        OrbitOfferServer.set(eligible: false, machine: OrbitOfferServer.signedInRunner)
        return try JSONDecoder().decode(Runner.self, from: Data(OrbitOfferServer.signedInRunner.utf8))
    }

    /// What was sent, once, and that it was left to the workspace's own engine: nothing of Orbit's, nothing accepted.
    private func assertSentOnceOnTheSignIn(_ console: ConsoleModel, line: UInt = #line) {
        XCTAssertEqual(OrbitOfferServer.credits, 0, line: line)
        XCTAssertEqual(OrbitOfferServer.creates.count, 1, line: line)
        let body = OrbitOfferServer.creates.first ?? [:]
        XCTAssertEqual(body["prompt"] as? String, "Fix the build", line: line)
        XCTAssertNotEqual(body["engine"] as? String, "opencode", line: line)
        XCTAssertNotEqual(body["provider"] as? String, "orbit-models", line: line)
        XCTAssertNotEqual(body["model"] as? String, "deepseek-flash", line: line)
        XCTAssertFalse(console.orbitHeld, line: line)
        XCTAssertNil(console.draftPendingBubble, line: line)
    }

    func testASignInMadeElsewhereSendsTheHeldMessageThereOnce() async throws {
        let console = try await held()

        console.adoptDraftRunner(try signInElsewhere())
        XCTAssertTrue(console.orbitHeld)
        XCTAssertFalse(console.canSend, "the held message is the draft's only one")
        XCTAssertEqual(OrbitOfferServer.creates.count, 0, "the row alone sends nothing")
        // The page reads the offer again for the new engines, and again on the way back to the app.
        async let engines: Void = console.refreshOrbitOffer()
        async let active: Void = console.refreshOrbitOffer()
        _ = await (engines, active)
        await console.startOnOrbitModel()

        assertSentOnceOnTheSignIn(console)
    }

    func testStartFreeAfterASignInElsewhereGoesOnThatSignIn() async throws {
        let console = try await held()
        _ = try signInElsewhere()

        await console.startOnOrbitModel()

        assertSentOnceOnTheSignIn(console)
    }

    func testAKeyAddedOnTheWebKeepsTheSendOpenOnceTheOfferIsGone() async throws {
        OrbitOfferServer.set(clear: true)
        let console = try OrbitOfferServer.draft()
        await console.refreshOrbitOffer()
        console.composerText = "Fix the build"
        XCTAssertTrue(console.canSend)
        OrbitOfferServer.set(eligible: false, providers: #"""
        [{"slug":"mine","label":"Mine","runtime":"claude","engines":["claude"],
          "models":[{"value":"m1","label":"M1"}],"defaultModel":"m1"}]
        """#)

        await console.refreshOrbitOffer()

        XCTAssertNil(console.orbitOffer)
        XCTAssertFalse(console.draftCantRun)
        XCTAssertTrue(console.canSend)
        await console.send()
        XCTAssertFalse(console.orbitHeld)
        XCTAssertEqual(OrbitOfferServer.creates.count, 1)
        XCTAssertEqual(OrbitOfferServer.creates.first?["provider"] as? String, "mine")
    }

    func testSomeoneWithAModelIsNeverOfferedIt() async throws {
        for off in [false, true] {
            OrbitOfferServer.set(eligible: false, off: off, clear: true)
            let console = try OrbitOfferServer.draft()
            await console.refreshOrbitOffer()
            XCTAssertNil(console.orbitOffer)
            XCTAssertFalse(console.configuredProviders.contains { $0.slug == "orbit-models" })
            XCTAssertEqual(console.provider, "claude")
            console.pickDraft(engine: "codex", provider: "codex")
            await send(console)
            XCTAssertFalse(console.orbitHeld)
            XCTAssertEqual(OrbitOfferServer.creates.first?["provider"] as? String, "codex")
        }
    }

    func testOnceAcceptedTheNextFirstMessageGoesStraightOntoIt() async throws {
        OrbitOfferServer.set(accepted: true, clear: true)
        let console = try OrbitOfferServer.draft()
        await console.refreshOrbitOffer()
        XCTAssertNil(console.orbitOffer)
        await send(console)
        XCTAssertFalse(console.orbitHeld)
        XCTAssertEqual(OrbitOfferServer.credits, 0)
        XCTAssertEqual(OrbitOfferServer.creates.first?["provider"] as? String, "orbit-models")
        XCTAssertEqual(OrbitOfferServer.creates.first?["model"] as? String, "deepseek-flash")
    }

    func testAnotherProviderPickedForTheDraftWinsOverTheOffer() async throws {
        OrbitOfferServer.set(clear: true)
        let console = try OrbitOfferServer.draft()
        await console.refreshOrbitOffer()
        console.pickDraft(engine: "opencode", provider: "opencode")
        XCTAssertNil(console.orbitOffer)
        await send(console)
        XCTAssertFalse(console.orbitHeld)
        XCTAssertEqual(OrbitOfferServer.creates.first?["provider"] as? String, "opencode")
    }
}
