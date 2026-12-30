import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import OrbitKit

/// Stands in for the owner-request doors: records what reached it and answers as the server does.
private final class OwnerRequestURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: (@Sendable (URLRequest) -> (status: Int, data: Data))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let handler = Self.handler else {
            client?.urlProtocol(self, didFailWithError: APIError.invalidResponse)
            return
        }
        let answer = handler(request)
        let response = HTTPURLResponse(url: request.url!, statusCode: answer.status,
                                       httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: answer.data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private func sentBody(_ request: URLRequest) -> Data {
    if let body = request.httpBody { return body }
    guard let stream = request.httpBodyStream else { return Data() }
    stream.open()
    defer { stream.close() }
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while stream.hasBytesAvailable {
        let read = stream.read(&buffer, maxLength: buffer.count)
        if read <= 0 { break }
        data.append(contentsOf: buffer[0..<read])
    }
    return data
}

private final class Sent: @unchecked Sendable {
    private let lock = NSLock()
    private var rows: [(method: String, path: String, body: [String: Any], query: String?)] = []
    func add(_ request: URLRequest) {
        let body = (try? JSONSerialization.jsonObject(with: sentBody(request))) as? [String: Any] ?? [:]
        lock.lock()
        rows.append((request.httpMethod ?? "", request.url?.path ?? "", body, request.url?.query))
        lock.unlock()
    }
    var all: [(method: String, path: String, body: [String: Any], query: String?)] {
        lock.lock(); defer { lock.unlock() }; return rows
    }
}

final class OwnerRequestsTests: XCTestCase {
    private let requestID = "0195f3a2-0000-7000-8000-000000000001"
    private let sessionID = "0195f3a2-0000-7000-8000-0000000000aa"
    private let now = ISO8601DateFormatter().date(from: "2026-11-07T10:55:00Z")!

    func testCompleteCountsOnlyTheSessionsUnexpiredPendingQuestions() throws {
        let pending = json("DECISION", extra: #","id":"pending""#)
        let noDeadline = json("CONFIRM", extra: #","id":"no-deadline","expiresAt":null"#)
        let boundary = json("MANUAL_STEP", extra: #","id":"expired","expiresAt":"2026-11-07T10:55:00Z""#)
        let elsewhere = json("SECRET", extra: #","id":"other","askedBySessionId":"another-session""#)
        let ignored = ["SCHEDULE_FAILED", "SCHEDULE_HELD", "SCHEDULE_APPROVAL", "SCHEDULE_WIDEN",
                       "CONDITION_UNKNOWN", "CONDITION_STILL_WAITING"].map { json($0) }
        let rows = [pending, noDeadline, boundary, elsewhere, json("DECISION", state: "DONE")] + ignored
        let list = try JSONDecoder().decode(OwnerRequestList.self,
                                           from: Data("{\"requests\":[\(rows.joined(separator: ","))]}".utf8))

        let questions = OwnerRequests.questionsCompleteEnds(list.requests, sessionID: sessionID, now: now)
        XCTAssertEqual(questions.map(\.id), ["pending", "no-deadline"])
    }

    override func tearDown() {
        OwnerRequestURLProtocol.handler = nil
        super.tearDown()
    }

    private func client() -> APIClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [OwnerRequestURLProtocol.self]
        return APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                         session: URLSession(configuration: configuration))
    }

    // MARK: fixtures — the mockup's requests, as the server serves them

    /// One row as the server serves it; `extra` replaces keys of the base row (JSON gives the first of two
    /// equal keys, so they are swapped in rather than appended).
    private func json(_ kind: String, state: String = "PENDING", extra: String = "") -> String {
        var row = try! JSONSerialization.jsonObject(with: Data(base(kind, state: state).utf8)) as! [String: Any]
        if !extra.isEmpty {
            let more = try! JSONSerialization.jsonObject(with: Data("{\(extra.dropFirst())}".utf8)) as! [String: Any]
            row.merge(more) { _, new in new }
        }
        return String(decoding: try! JSONSerialization.data(withJSONObject: row), as: UTF8.self)
    }

    private func base(_ kind: String, state: String) -> String {
        """
        {"id":"\(requestID)","kind":"\(kind)","state":"\(state)","title":"Provide a DeepSeek API key",
         "why":"Experiment 2 calls the DeepSeek model.","blocksTaskIds":["t1"],
         "ifUnanswered":"experiment 2 does not start","options":null,"recommendedOption":null,
         "steps":null,"secretSpec":null,"secretGrant":null,"verifyHint":null,
         "expiresAt":"2026-11-10T10:53:00Z","askedBySessionId":"\(sessionID)","projectId":null,
         "resolvedAt":null,"resolvedByUserId":null,"resolvedBySessionId":null,"resolutionNote":null,
         "answer":null,"createdAt":"2026-11-07T10:53:00Z"}
        """
    }

    private func secret(state: OwnerRequestState = .pending, file: Bool = false,
                        grant: OwnerRequestSecretGrant? = nil) -> OwnerRequest {
        OwnerRequest(id: requestID, kind: .secret, state: state, title: "Provide a DeepSeek API key",
                     why: "Experiment 2 calls the DeepSeek model.", blocksTaskIds: ["t1"],
                     ifUnanswered: "experiment 2 does not start; experiment 1 finishes on its own.",
                     secretSpec: OwnerRequestSecretSpec(name: "API key", runnerId: "r1",
                                                        envVar: file ? nil : "DEEPSEEK_API_KEY",
                                                        filePath: file ? "~/.config/deepseek/key" : nil),
                     secretScope: "TASK", secretGrant: grant, expiresAt: "2026-11-10T10:53:00Z",
                     askedBySessionId: sessionID, resolvedAt: state == .pending ? nil : "2026-11-07T10:58:00Z",
                     resolvedByUserId: state == .pending ? nil : "u1", createdAt: "2026-11-07T10:53:00Z")
    }

    private func steps() -> OwnerRequest {
        OwnerRequest(id: "s2", kind: .manualStep, title: "Reboot the GPU node after driver install",
                     why: "hostd rollout", blocksTaskIds: ["a", "b"],
                     steps: [OwnerRequestStep(text: "Sign in to the node's BMC console", link: "https://bmc.gpu-03.lab/"),
                             OwnerRequestStep(text: "Power-cycle the machine and wait for it to come back"),
                             OwnerRequestStep(text: "Confirm the driver loaded",
                                              command: "nvidia-smi --query-gpu=driver_version --format=csv")],
                     verifyHint: "runner gpu-03 reconnects", askedBySessionId: sessionID,
                     createdAt: "2026-11-06T09:00:00Z")
    }

    private func decision() -> OwnerRequest {
        OwnerRequest(id: "d3", kind: .decision, title: "Which branch lands first: auth or billing?",
                     why: "Both touch the session table.",
                     options: [OwnerRequestOption(label: "auth"), OwnerRequestOption(label: "billing")],
                     recommendedOption: 0, askedBySessionId: "other", createdAt: "2026-11-07T07:55:00Z")
    }

    private func confirm() -> OwnerRequest {
        OwnerRequest(id: "c4", kind: .confirm, title: "Confirm the release notes", why: "They go out at noon.",
                     askedBySessionId: sessionID, createdAt: "2026-11-07T10:00:00Z")
    }

    // MARK: each kind's card

    func testEachKindDecodesFromTheServersShape() throws {
        let list = """
        {"requests":[\(json("SECRET", extra: #","secretSpec":{"name":"API key","runnerId":"r1","envVar":"DEEPSEEK_API_KEY"},"secretScope":"TASK","secretGrant":{"state":"ACTIVE","endReason":null,"exposure":"ENV","expiresAt":"2026-11-14T10:58:00Z","deliveredAt":"2026-11-07T10:58:00Z","removedAt":null,"removalNote":null,"runnerOnline":true,"runnerLastSeenAt":null}"#)),
          \(json("MANUAL_STEP", extra: #","steps":[{"text":"Sign in","link":"https://bmc/"}]"#)),
          \(json("DECISION", extra: #","options":[{"label":"auth"},{"label":"billing","description":"later"}],"recommendedOption":0"#)),
          \(json("CONFIRM")),
          {"id":"bad","kind":"SOMETHING_NEW"}]}
        """
        let decoded = try JSONDecoder().decode(OwnerRequestList.self, from: Data(list.utf8)).requests
        // A row of a kind this build does not know is dropped, never the list.
        XCTAssertEqual(decoded.map(\.kind), [.secret, .manualStep, .decision, .confirm])
        XCTAssertEqual(decoded[0].secretSpec?.envVar, "DEEPSEEK_API_KEY")
        XCTAssertEqual(decoded[0].secretGrant?.state, .active)
        XCTAssertEqual(decoded[1].steps?.first?.link, "https://bmc/")
        XCTAssertEqual(decoded[2].options?[1].description, "later")
        XCTAssertEqual(decoded[2].recommendedOption, 0)
    }

    func testEachKindsCardSaysWhatItAsksFor() {
        XCTAssertEqual(OwnerRequestKind.allCases.map { OwnerRequests.kindTag($0) }, ["DECISION", "SECRET", "STEPS", "CONFIRM", "WIKI", "SETTINGS", "SIGN IN", "SETTING", "REOPEN", "GIT", "LANDING POLICY", "PUBLIC PREVIEW"])
        XCTAssertEqual(OwnerRequestKind.allCases.map { OwnerRequests.primaryLabel($0) },
                       ["Send answer", "Provide key", "Mark done", "Confirm", "Create wiki", "Save changes", "Open browser", "Apply", "Reopen", "Save and continue", "Confirm policy update", "Make public"])
        XCTAssertEqual(OwnerRequestKind.allCases.map { OwnerRequests.declineLabel($0) },
                       ["Decline…", "Decline…", "Can’t do this…", "Decline…", "Decline…", "Decline…", "Decline…", "Decline…", "Decline…", "Decline…", "Decline…", "Decline…"])
        XCTAssertEqual(OwnerRequests.askedLine(secret(), now: now), "Asked 2m ago · expires in 2d 23h")
        XCTAssertEqual(OwnerRequests.removedText(secret()), "When the task ends, or after 7 days")
    }

    /// BROWSER_SIGN_IN (Orbit Cloud browser): the site, runner and asking session's title are read; the card's words are
    /// the web's `BROWSER_SIGN_IN_COPY`; Open browser goes to the runner's browser tab; Not now reads as Not now.
    func testBrowserSignInCardReadsItsFieldsAndSaysWhatTheWebSays() throws {
        let json = #"{"id":"b1","kind":"BROWSER_SIGN_IN","state":"PENDING","title":"Sign in to github.com","why":"Needs to push the release notes","askedBySessionId":"s1","browserSite":"github.com","browserRunnerId":"runner-1","askedBySessionTitle":"Release notes","createdAt":"2026-11-19T00:00:00.000Z"}"#
        let request = try JSONDecoder().decode(OwnerRequest.self, from: Data(json.utf8))
        XCTAssertEqual(request.kind, .browserSignIn)
        XCTAssertEqual(request.browserSite, "github.com")
        XCTAssertEqual(request.browserRunnerId, "runner-1")
        XCTAssertEqual(request.askedBySessionTitle, "Release notes")
        XCTAssertEqual(Notifications.ownerRequestCategory(.browserSignIn), "ORBIT_OWNER_REQUEST_BROWSER_SIGN_IN")
        XCTAssertTrue(OwnerRequests.canSubmit(request, draft: .init(spec: nil), option: nil, text: "", now: now))

        let en = OrbitL10n(.en)
        XCTAssertEqual(en.t(OrbitL10n.Sessions.ownerRequestSignInEyebrow), "Sign in needed · Orbit Cloud browser")
        XCTAssertEqual(BrowserSignInCopy.fromSessionLine(request), "From session Release notes")
        XCTAssertEqual(en.t(OrbitL10n.Sessions.ownerRequestSignInNote),
                       "You sign in yourself; Orbit never sees your password. The login stays on this runner, and every agent on it can use it.")
        XCTAssertEqual([OwnerRequests.primaryLabel(.browserSignIn), en.t(OrbitL10n.Sessions.ownerRequestImSignedIn), BrowserSignInCopy.notNow],
                       ["Open browser", "I’m signed in", "Not now"])
        XCTAssertEqual(BrowserSignInCopy.browserURL(baseURL: URL(string: "https://orbit.example.com/")!, runnerId: "runner-1")?.absoluteString,
                       "https://orbit.example.com/runners/runner-1/browser?control=1")
        XCTAssertNil(BrowserSignInCopy.browserURL(baseURL: URL(string: "https://orbit.example.com")!, runnerId: nil))

        let untitled = OwnerRequest(id: "b2", kind: .browserSignIn, title: "Sign in to github.com", why: "w",
                                    askedBySessionTitle: " ", askedBySessionId: sessionID, createdAt: "2026-11-19T00:00:00Z")
        XCTAssertNil(BrowserSignInCopy.fromSessionLine(untitled))
        let old = try JSONDecoder().decode(OwnerRequest.self, from: Data(#"{"id":"b3","kind":"BROWSER_SIGN_IN","state":"PENDING","title":"t","askedBySessionId":"s1","createdAt":"2026-11-19T00:00:00Z"}"#.utf8))
        XCTAssertNil(old.browserSite)
        XCTAssertNil(old.askedBySessionTitle)

        let done = OwnerRequest(id: "b4", kind: .browserSignIn, state: .done, title: "t", why: "", browserSite: "github.com",
                                askedBySessionId: sessionID, createdAt: "2026-11-19T00:00:00Z")
        XCTAssertEqual(OwnerRequests.outcomeLine(done, runner: ""), "Signed in to github.com")
        let declined = OwnerRequest(id: "b5", kind: .browserSignIn, state: .declined, title: "t", why: "",
                                    browserSite: "github.com", askedBySessionId: sessionID, resolutionNote: "Not now",
                                    createdAt: "2026-11-19T00:00:00Z")
        XCTAssertEqual(OwnerRequests.outcomeLine(declined, runner: ""), "Not now")
    }

    /// The web's `ownerRequestChatContext` and composer copy, word for word.
    func testChatAboutThisNamesTheRequestAndSaysItIsStillOpen() {
        XCTAssertEqual(OwnerRequests.chatPrefix, "About your request: ")
        XCTAssertEqual(OwnerRequests.chatPlaceholder, "Ask about this request…")
        XCTAssertEqual(OwnerRequests.chatContext(steps()),
                       "The owner pressed Chat about this on your request “Reboot the GPU node after driver install” "
                           + "(owner request s2). It is still open: not marked done and not declined. Their message:")
    }

    func testSecretCardWordingIsTheDesignsNotTheMockups() {
        let env = OwnerRequests.secretNotice(secret().secretSpec!, runner: "HPC")
        XCTAssertEqual(env, "Goes straight to HPC. Orbit keeps it out of this conversation and away from the agent; only commands the agent runs with it can use it. Use a key you can revoke.")
        XCTAssertFalse(env.contains("never appears"))
        let file = OwnerRequests.secretNotice(secret(file: true).secretSpec!, runner: "HPC")
        XCTAssertTrue(file.hasPrefix("Goes straight to HPC as a file."))
        XCTAssertTrue(file.hasSuffix("Use a key you can revoke."))
        XCTAssertEqual(OwnerRequests.destination(secret().secretSpec!, runner: "HPC"), "Runner HPC as DEEPSEEK_API_KEY")
        XCTAssertEqual(OwnerRequests.destination(secret(file: true).secretSpec!, runner: "HPC"),
                       "Runner HPC at ~/.config/deepseek/key")
    }

    func testSecretDraftStartsUnsavedAndSendsOnlyWhatWasTyped() {
        var draft = OwnerRequests.SecretDraft(spec: secret().secretSpec)
        // "Save to my account secrets" is unchecked by default (owner decision, design §9 #3).
        XCTAssertFalse(draft.save)
        XCTAssertNil(draft.body)
        XCTAssertFalse(OwnerRequests.canSubmit(secret(), draft: draft, option: nil, text: "", now: now))
        draft.value = "sk-123"
        XCTAssertTrue(OwnerRequests.canSubmit(secret(), draft: draft, option: nil, text: "", now: now))
        draft.save = true
        draft.saveAs = "  "
        XCTAssertNil(draft.body, "saving needs a name")
        draft.saveAs = "DeepSeek"
        guard case .value("sk-123", saveAs: "DeepSeek")? = draft.body else { return XCTFail("\(String(describing: draft.body))") }
        draft.savedID = "saved1"
        guard case .saved(id: "saved1")? = draft.body else { return XCTFail() }
    }

    // MARK: a request asking for several keys (docs/mocks/owner-request-multi-secret)

    private func keyPair(state: OwnerRequestState = .pending, grant: OwnerRequestSecretGrant? = nil,
                         translation: OwnerCardTranslation? = nil) -> OwnerRequest {
        OwnerRequest(id: requestID, kind: .secret, state: state, title: "Cloudflare R2 keys for the backup bucket",
                     why: "The nightly backup uploads to R2.",
                     secretSpec: OwnerRequestSecretSpec(name: "Access key ID", runnerId: "r1", envVar: "R2_ACCESS_KEY_ID"),
                     secretSpecs: [OwnerRequestSecretKey(name: "Access key ID", envVar: "R2_ACCESS_KEY_ID"),
                                   OwnerRequestSecretKey(name: "Secret access key", envVar: "R2_SECRET_ACCESS_KEY")],
                     secretGrant: grant, expiresAt: "2026-11-10T10:53:00Z", askedBySessionId: sessionID,
                     createdAt: "2026-11-07T10:53:00Z", translation: translation)
    }

    func testAKeyPairIsOneCardWhoseProvideWaitsForEveryKey() throws {
        let pair = keyPair()
        let keys = try XCTUnwrap(OwnerRequests.multiSecretKeys(pair))
        XCTAssertEqual(keys.map(\.envVar), ["R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"])
        XCTAssertNil(OwnerRequests.multiSecretKeys(secret()), "a single-key request keeps its own card")
        XCTAssertEqual(OwnerRequests.provideKeys(keys.count), "Provide 2 keys")
        XCTAssertEqual(OwnerRequests.keysDestination(keys, runner: "HPC"), "Runner HPC as R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY")
        XCTAssertEqual(OwnerRequests.secretKeysNotice(keys, runner: "HPC"),
                       "Goes straight to HPC. Orbit keeps these keys out of this conversation and away from the agent; only commands the agent runs with them can use them. Use keys you can revoke.")

        var drafts = keys.map { OwnerRequests.SecretDraft(name: $0.name) }
        let empty = OwnerRequests.SecretDraft(spec: nil)
        XCTAssertFalse(OwnerRequests.canSubmit(pair, draft: empty, option: nil, text: "", keyDrafts: drafts, now: now))
        drafts[0].value = "AKIA-canary"
        XCTAssertFalse(OwnerRequests.canSubmit(pair, draft: empty, option: nil, text: "", keyDrafts: drafts, now: now),
                       "one key filled is not enough")
        drafts[1].savedID = "saved2"
        XCTAssertTrue(OwnerRequests.canSubmit(pair, draft: empty, option: nil, text: "", keyDrafts: drafts, now: now))
        guard case let .keys(parts)? = OwnerRequests.keysBody(keys, drafts: drafts) else { return XCTFail() }
        XCTAssertEqual(parts, [OwnerRequestSecretKeyBody(name: "Access key ID", value: "AKIA-canary"),
                               OwnerRequestSecretKeyBody(name: "Secret access key", savedSecretId: "saved2")])
        let encoded = try XCTUnwrap(String(data: JSONEncoder().encode(OwnerRequests.keysBody(keys, drafts: drafts)!), encoding: .utf8))
        XCTAssertTrue(encoded.hasPrefix(#"{"keys":["#), encoded)
        drafts[1].savedID = nil
        drafts[1].value = "secret"
        drafts[1].save = true
        drafts[1].saveAs = " "
        XCTAssertNil(OwnerRequests.keysBody(keys, drafts: drafts), "saving a key needs a name")
    }

    func testAKeyPairSaysOnItsWayFailedAndDeliveredInThePlural() throws {
        let keys = try XCTUnwrap(OwnerRequests.multiSecretKeys(keyPair()))
        XCTAssertEqual(OwnerRequests.keysOnItsWay(2, runner: "HPC"), "2 keys are on their way to HPC.")
        let failed = OwnerRequestSecretGrant(state: .removed, endReason: "DELIVERY_FAILED", expiresAt: "2026-11-14T10:55:00Z",
                                             removalNote: "The runner could not hold the key.", keyCount: 2,
                                             failedKey: "R2_SECRET_ACCESS_KEY")
        XCTAssertEqual(OwnerRequests.keysDeliveryFailed(failed.failedKey, runner: "HPC", count: 2),
                       "R2_SECRET_ACCESS_KEY did not reach HPC, so neither key was delivered")
        XCTAssertEqual(OwnerRequests.keysDeliveryFailedDetail(failed, count: 2), "The runner could not hold the key. Enter both again.")
        XCTAssertEqual(OwnerRequests.keysDeliveryFailedWhileRemoving(failed, runner: "HPC", count: 2),
                       "The runner could not hold the key. You can enter both again once HPC confirms the one it received is gone.")
        let done = keyPair(state: .done, grant: OwnerRequestSecretGrant(state: .active, expiresAt: "2026-11-14T10:55:00Z", keyCount: 2))
        XCTAssertEqual(OwnerRequests.outcomeLine(done, runner: "HPC"), "Delivered to HPC as R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY")
        XCTAssertTrue(OwnerRequests.grantLine(done.secretGrant!, runner: "HPC", now: now)!.hasPrefix("Keys are in · expires"))
        XCTAssertEqual(OwnerRequests.keysDelivered(keys + [OwnerRequestSecretKey(name: "CA", filePath: "~/r2/ca.pem")], runner: "HPC"),
                       "Delivered to HPC as R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and at ~/r2/ca.pem")
    }

    func testAKeyPairDecodesFromTheServerAndDrawsTranslatedLabels() throws {
        let row = json("SECRET", extra: #","secretSpec":{"name":"Access key ID","runnerId":"r1","envVar":"R2_ACCESS_KEY_ID"},"secretSpecs":[{"name":"Access key ID","envVar":"R2_ACCESS_KEY_ID"},{"name":"Secret access key","envVar":"R2_SECRET_ACCESS_KEY"}],"secretGrant":{"state":"PENDING_DELIVERY","endReason":null,"exposure":"ENV","expiresAt":"2026-11-14T10:55:00Z","deliveredAt":null,"removedAt":null,"removalNote":null,"runnerOnline":true,"runnerLastSeenAt":null,"taskScoped":true,"keyCount":2,"failedKey":null},"translation":{"lang":"fr","secretKeys":[{"name":"ID de clé"},{"name":"Clé secrète"}]}"#)
        let request = try JSONDecoder().decode(OwnerRequest.self, from: Data(row.utf8))
        XCTAssertEqual(request.secretSpecs?.count, 2)
        XCTAssertEqual(request.secretGrant?.keyCount, 2)
        let shown = request.shown(owner: .fr, showOriginal: false)
        XCTAssertEqual(shown.secretSpecs?.map(\.name), ["ID de clé", "Clé secrète"])
        XCTAssertEqual(request.secretSpecs?.map(\.name), ["Access key ID", "Secret access key"], "a press sends the filed names")
    }

    func testDecisionNeedsAnOptionOrWordsAndTheOthersOnlyAPress() {
        let empty = OwnerRequests.SecretDraft(spec: nil)
        XCTAssertFalse(OwnerRequests.canSubmit(decision(), draft: empty, option: nil, text: "  ", now: now))
        XCTAssertTrue(OwnerRequests.canSubmit(decision(), draft: empty, option: 1, text: "", now: now))
        XCTAssertTrue(OwnerRequests.canSubmit(decision(), draft: empty, option: nil, text: "billing", now: now))
        XCTAssertTrue(OwnerRequests.canSubmit(steps(), draft: empty, option: nil, text: "", now: now))
        XCTAssertTrue(OwnerRequests.canSubmit(confirm(), draft: empty, option: nil, text: "", now: now))
        // Past its deadline nothing is pressable: the door would refuse it.
        let late = ISO8601DateFormatter().date(from: "2026-11-11T00:00:00Z")!
        XCTAssertFalse(OwnerRequests.canSubmit(secret(), draft: empty, option: nil, text: "", now: late))
        XCTAssertEqual(OwnerRequests.doneBody(decision(), option: 0, text: " ship it "),
                       OwnerRequestDoneBody(option: 0, text: "ship it"))
        XCTAssertEqual(OwnerRequests.doneBody(steps(), option: 3, text: "x"), OwnerRequestDoneBody())
    }

    func testStepsOnlyOpenWebLinks() {
        XCTAssertNotNil(OwnerRequests.openableLink("https://bmc.gpu-03.lab/"))
        XCTAssertNil(OwnerRequests.openableLink("file:///etc/passwd"))
        XCTAssertNil(OwnerRequests.openableLink("javascript:alert(1)"))
    }

    // MARK: resolving a request

    func testResolvingSendsEachDoorAndReadsTheEndedRequestBack() async throws {
        let sent = Sent()
        let done = json("MANUAL_STEP", state: "DONE")
        OwnerRequestURLProtocol.handler = { request in
            sent.add(request)
            return (200, Data(done.utf8))
        }
        let api = client()
        let ended = try await api.completeOwnerRequest(requestID, OwnerRequestDoneBody())
        XCTAssertEqual(ended.state, .done)
        _ = try await api.completeOwnerRequest(requestID, OwnerRequestDoneBody(option: 1, text: "billing"))
        _ = try await api.declineOwnerRequest(requestID, reason: "Not this week")
        _ = try await api.submitOwnerSecret(requestID, .value("sk-secret", saveAs: nil))
        _ = try await api.submitOwnerSecret(requestID, .saved(id: "saved1"))
        _ = try await api.cancelOwnerSecret(requestID)
        _ = try await api.revokeOwnerSecret(requestID)

        let rows = sent.all
        XCTAssertEqual(rows.map(\.method), Array(repeating: "POST", count: 7))
        XCTAssertEqual(rows.map(\.path), [
            "/api/owner-requests/\(requestID)/done", "/api/owner-requests/\(requestID)/done",
            "/api/owner-requests/\(requestID)/decline", "/api/owner-requests/\(requestID)/secret",
            "/api/owner-requests/\(requestID)/secret", "/api/owner-requests/\(requestID)/secret/cancel",
            "/api/owner-requests/\(requestID)/secret/revoke",
        ])
        XCTAssertTrue(rows[0].body.isEmpty)
        XCTAssertEqual(rows[1].body["option"] as? Int, 1)
        XCTAssertEqual(rows[1].body["text"] as? String, "billing")
        XCTAssertEqual(rows[2].body["reason"] as? String, "Not this week")
        // The key travels in the body, never in the address, and nothing else rides with it.
        XCTAssertEqual(rows[3].body as NSDictionary, ["value": "sk-secret"] as NSDictionary)
        XCTAssertFalse(rows.contains { $0.path.contains("sk-secret") || ($0.query ?? "").contains("sk-secret") })
        XCTAssertEqual(rows[4].body as NSDictionary, ["savedSecretId": "saved1"] as NSDictionary)
    }

    func testTheListsAreReadByState() async throws {
        let sent = Sent()
        let list = "{\"requests\":[\(json("CONFIRM"))]}"
        OwnerRequestURLProtocol.handler = { request in
            sent.add(request)
            return (200, Data(list.utf8))
        }
        let read = try await client().ownerRequests(state: "declined")
        XCTAssertEqual(read.requests.count, 1)
        XCTAssertEqual(sent.all.first?.path, "/api/owner-requests")
        XCTAssertEqual(sent.all.first?.query, "state=declined")
    }

    /// In a team only whoever answered reads "by you"; everybody else reads that member's name (docs/team-design.md §5).
    func testInATeamTheResolvedLineNamesTheMemberWhoAnswered() {
        func answered(by person: String?, _ state: OwnerRequestState = .done) -> OwnerRequest {
            OwnerRequest(id: "x", kind: .confirm, state: state, title: "t", why: "", askedBySessionId: sessionID,
                         resolvedByUserId: person, createdAt: "2026-11-07T10:00:00Z")
        }
        let members = AccountMembers(members: [AccountMember(userId: "me", role: .admin, name: "Hailong"),
                                               AccountMember(userId: "mei", role: .member, name: "Mei")])
        func by(_ request: OwnerRequest, _ reader: String, _ known: AccountMembers?) -> String {
            OwnerRequests.byLine(request, reader: TeamAccounts.Reader(userID: reader, teamName: "Acme", members: known), now: now)
        }
        XCTAssertEqual(by(answered(by: "mei"), "mei", members), "by you")
        XCTAssertEqual(by(answered(by: "mei"), "me", members), "by Mei")
        XCTAssertEqual(by(answered(by: "gone"), "me", members), "by a former member")
        XCTAssertEqual(by(answered(by: "mei"), "me", nil), "by another member", "before the members are read")
        XCTAssertEqual(by(answered(by: nil), "me", members), "by the session that asked")
        XCTAssertEqual(by(answered(by: "mei", .expired), "me", members), "")
        XCTAssertEqual(OwnerRequests.byLine(answered(by: "mei"), reader: nil, now: now), "by you", "a person's own account")
        XCTAssertNil(OwnerRequests.byAnother(answered(by: "mei"), reader: nil))
    }

    func testTheResolvedLineSaysHowWhoAndWhen() {
        let done = secret(state: .done, grant: OwnerRequestSecretGrant(
            state: .active, expiresAt: "2026-11-14T10:58:00Z", deliveredAt: "2026-11-07T10:58:00Z"))
        XCTAssertEqual(OwnerRequests.outcomeLine(done, runner: "HPC"), "Delivered to HPC as DEEPSEEK_API_KEY")
        XCTAssertEqual(OwnerRequests.byLine(done, reader: nil, now: now).hasPrefix("by you · "), true)
        XCTAssertNotNil(OwnerRequests.resolvedGrant(done))
        XCTAssertTrue(OwnerRequests.grantLine(done.secretGrant!, runner: "HPC", now: now)!.hasPrefix("Key is in · expires "))

        let declined = OwnerRequest(id: "x", kind: .manualStep, state: .declined, title: "t", why: "",
                                    askedBySessionId: sessionID, resolvedAt: "2026-11-07T10:58:00Z",
                                    resolvedByUserId: "u1", resolutionNote: "No access to the BMC",
                                    createdAt: "2026-11-07T10:00:00Z")
        XCTAssertEqual(OwnerRequests.outcomeLine(declined, runner: ""), "Declined: “No access to the BMC”")
        let answered = OwnerRequest(id: "y", kind: .decision, state: .done, title: "t", why: "",
                                    options: [OwnerRequestOption(label: "auth")], askedBySessionId: sessionID,
                                    answer: OwnerRequestAnswer(option: 0, text: "go"), createdAt: "2026-11-07T10:00:00Z")
        XCTAssertEqual(OwnerRequests.outcomeLine(answered, runner: ""), "auth: “go”")
        let expired = OwnerRequest(id: "z", kind: .confirm, state: .expired, title: "t", why: "",
                                   askedBySessionId: sessionID, createdAt: "2026-11-07T10:00:00Z")
        XCTAssertEqual(OwnerRequests.outcomeLine(expired, runner: ""), "Expired before anyone answered")
        XCTAssertEqual(OwnerRequests.byLine(expired, reader: nil, now: now), "")
        XCTAssertEqual(OwnerRequests.deviceLabel("ios"), "via iPhone")
        let removing = OwnerRequestSecretGrant(state: .removing, expiresAt: "2026-11-14T10:58:00Z",
                                               runnerOnline: false, runnerLastSeenAt: "2026-11-07T09:00:00Z")
        XCTAssertTrue(OwnerRequests.removalToTell(removing))
        XCTAssertTrue(OwnerRequests.grantLine(removing, runner: "HPC", now: now)!
            .hasPrefix("Removal pending: HPC has not been online since"))
    }

    // MARK: the account's reads

    func testTheAccountReadsMergeFindAndNarrowToASession() {
        let open = [secret(), steps(), decision()]
        XCTAssertEqual(OwnerRequests.forSession(open + [confirm()], sessionID: sessionID).map(\.id),
                       ["s2", "c4", requestID])
        let read = OwnerRequests.merged([secret()], [secret(state: .done)])
        XCTAssertEqual(read.count, 1)
        XCTAssertEqual(read.first?.state, .done)
        XCTAssertEqual(OwnerRequests.find(PublicID.toPublic(requestID), in: open)?.kind, .secret)
        XCTAssertEqual(open.first?.askedBySessionId, sessionID)
    }

    /// A press on a session's needs-you notice opens the oldest request it asked that is still
    /// pending: not one that ended, and not another session's.
    func testANoticeOpensTheSessionsOldestPendingRequest() {
        let ended = OwnerRequest(id: "old", kind: .manualStep, state: .withdrawn, title: "Earlier steps", why: "",
                                 blocksTaskIds: [], askedBySessionId: sessionID, createdAt: "2026-11-05T09:00:00Z")
        let read = [ended, secret(), decision(), confirm()]
        XCTAssertEqual(OwnerRequests.oldestPending(read, sessionID: sessionID)?.id, "c4")
        XCTAssertNil(OwnerRequests.oldestPending([ended, decision()], sessionID: sessionID))
    }

    func testSnoozesLiveOnThisDeviceAndLapse() {
        let defaults = UserDefaults(suiteName: "owner-request-snoozes-\(UUID().uuidString)")!
        let store = OwnerRequestSnoozes(defaults: defaults)
        store.snooze(requestID, until: now.addingTimeInterval(3_600), now: now)
        XCTAssertEqual(store.all(now: now)[PublicID.storageKey(requestID)], now.addingTimeInterval(3_600))
        XCTAssertTrue(store.all(now: now.addingTimeInterval(3_601)).isEmpty, "a reminder that came due is gone")
        store.wake(requestID, now: now)
        XCTAssertTrue(store.all(now: now).isEmpty)
        XCTAssertEqual(OwnerRequests.snoozeChoices(secret(), now: now).map(\.label), ["In 1 hour", "In 4 hours", "Tomorrow"])
        let soon = ISO8601DateFormatter().date(from: "2026-11-10T08:00:00Z")!
        XCTAssertEqual(OwnerRequests.snoozeChoices(secret(), now: soon).map(\.label), ["In 1 hour"])
    }

    // MARK: the push actions and their deep link

    func testPushActionsOpenTheCardOrPutItOff() {
        let info = ["sessionID": sessionID, "kind": "owner-request", "ownerRequestID": requestID,
                    "ownerRequestKind": "SECRET"]
        XCTAssertEqual(Notifications.intent(actionId: Notifications.actionOwnerRequestOpen, userInfo: info),
                       .openOwnerRequest(requestID: requestID))
        XCTAssertEqual(Notifications.intent(actionId: Notifications.actionOwnerRequestLater, userInfo: info),
                       .snoozeOwnerRequest(requestID: requestID))
        // A plain tap opens the conversation that asked, on the same card — it names the request,
        // which is what the app turns into `askedBySessionId`.
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier", userInfo: info),
                       .openOwnerRequest(requestID: requestID))
        // The server's categories, one per kind, and the first action's words on each.
        XCTAssertEqual(OwnerRequestKind.allCases.map(Notifications.ownerRequestCategory), [
            "ORBIT_OWNER_REQUEST_DECISION", "ORBIT_OWNER_REQUEST_SECRET",
            "ORBIT_OWNER_REQUEST_MANUAL_STEP", "ORBIT_OWNER_REQUEST_CONFIRM", "ORBIT_OWNER_REQUEST_WIKI_CREATE",
            "ORBIT_OWNER_REQUEST_SETTINGS_CHANGE",
            "ORBIT_OWNER_REQUEST_BROWSER_SIGN_IN",
            "ORBIT_OWNER_REQUEST_CHANGE",
            "ORBIT_OWNER_REQUEST_PROJECT_REOPEN",
            "ORBIT_OWNER_REQUEST_GIT_IDENTITY",
            "ORBIT_OWNER_REQUEST_LANDING_POLICY_CHANGE",
            "ORBIT_OWNER_REQUEST_PUBLIC_PREVIEW",
        ])
        XCTAssertEqual(OwnerRequestKind.allCases.map(Notifications.ownerRequestActionTitle),
                       ["Answer", "Provide key", "Mark done", "Review", "Review", "Review", "Sign in", "Review", "Review", "Review", "Review", "Review"])
        XCTAssertEqual(Notifications.ownerRequestLaterTitle, "Later")
        let reminder = Notifications.ownerRequestReminder(requestID: requestID, kind: .secret,
                                                          title: "Provide a DeepSeek API key", sessionID: sessionID)
        XCTAssertEqual(reminder.categoryIdentifier, "ORBIT_OWNER_REQUEST_SECRET")
        XCTAssertEqual(reminder.userInfo["ownerRequestID"], requestID)
        XCTAssertEqual(Notifications.intent(actionId: Notifications.actionOwnerRequestOpen, userInfo: reminder.userInfo),
                       .openOwnerRequest(requestID: requestID))
        // The Later reminder's own tap is the same door: the conversation that asked, on the card.
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                            userInfo: reminder.userInfo),
                       .openOwnerRequest(requestID: requestID))
    }

    func testDeepLinkNamesTheRequestWhoseSessionOpens() throws {
        let url = OwnerRequestLink.url(requestID)
        XCTAssertEqual(url.absoluteString, "orbit://owner-request/\(PublicID.toPublic(requestID))")
        XCTAssertEqual(OwnerRequestLink.parse(url), PublicID.toPublic(requestID))
        XCTAssertNil(OwnerRequestLink.parse(URL(string: "orbit://owner-request/not-an-id")!))
        XCTAssertNil(OwnerRequestLink.parse(URL(string: "orbit://session/\(requestID)")!))
        // Not a `Route`: the app's route door leaves it alone, and the owner-request door reads
        // the request it names for `askedBySessionId` before it navigates.
        XCTAssertNil(DeepLink.parse(url))
        XCTAssertEqual(secret().askedBySessionId, sessionID)
    }

    func testTheCardIsPlacedWhereItWasAsked() {
        let card = DeliveredDecisionCard(kind: .ownerRequest(requestID: requestID),
                                         placement: .afterSeq(.seq(5), at: "2026-11-07T10:53:00Z"))
        XCTAssertEqual(card.id, "owner-request-\(PublicID.storageKey(requestID))")
        XCTAssertEqual(DeliveredDecisionCard(kind: .ownerRequest(requestID: PublicID.toPublic(requestID))).id, card.id)
    }

    /// The turn Orbit queues when a request ends is a divider, not the owner's bubble (web: `resolutionTurnLabel`).
    func testResolutionTurnIsADividerNotTheOwnersBubble() {
        let turn = { (head: String) in
            [head, "", OwnerRequests.resolutionMark + " The request is final and will not wake this session again.",
             "", "```json", "{}", "```"].joined(separator: "\n")
        }
        let done = turn("Orbit owner request 34uabc (MANUAL_STEP) ended DONE: the owner did what was asked.")
        XCTAssertEqual(OwnerRequests.resolutionTurnLabel(done), "Owner action resolved · turn started automatically")
        XCTAssertEqual(OwnerRequests.resolutionTurnLabel(turn("Orbit owner request 34uabc (CONFIRM) ended DECLINED: x.")),
                       "Owner declined the request · turn started automatically")
        XCTAssertEqual(OwnerRequests.resolutionTurnLabel(turn("Orbit owner request 34uabc (WIKI_CREATE) ended DONE. The owner created the wiki w.")),
                       "Owner action resolved · turn started automatically")
        XCTAssertNil(OwnerRequests.resolutionTurnLabel("Orbit owner request 34uabc (SECRET) ended DONE: looks wrong to me"))
        XCTAssertNil(OwnerRequests.resolutionTurnLabel("hello"))
        // And which request it tells the session about, in the public spelling the card holds.
        XCTAssertEqual(OwnerRequests.resolutionTurnRequestId(done), "34uabc")
        XCTAssertNil(OwnerRequests.resolutionTurnRequestId("Orbit owner request 34uabc (SECRET) ended DONE: looks wrong to me"))
    }

    func testLocalizedDisplayTitleForSystemKinds() {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)

        let settingsOne = OwnerRequest(
            id: "1", kind: .settingsChange, title: "Change 1 setting?", why: "w", askedBySessionId: "s",
            createdAt: "2026-12-21T00:00:00Z",
            payload: .object(["changes": .array([.object(["key": .string("theme")])])])
        )
        XCTAssertEqual(OwnerRequests.displayTitle(settingsOne, l10n: en), "Change 1 setting?")
        XCTAssertEqual(OwnerRequests.displayTitle(settingsOne, l10n: zh), "更改 1 项设置？")

        let settingsMany = OwnerRequest(
            id: "2", kind: .settingsChange, title: "Change 2 settings?", why: "w", askedBySessionId: "s",
            createdAt: "2026-12-21T00:00:00Z",
            payload: .object(["changes": .array([.object(["key": .string("theme")]), .object(["key": .string("recaps")])])])
        )
        XCTAssertEqual(OwnerRequests.displayTitle(settingsMany, l10n: en), "Change 2 settings?")
        XCTAssertEqual(OwnerRequests.displayTitle(settingsMany, l10n: zh), "更改 2 项设置？")

        let signIn = OwnerRequest(
            id: "3", kind: .browserSignIn, title: "Sign in to github.com", why: "w",
            browserSite: "github.com", askedBySessionId: "s", createdAt: "2026-12-21T00:00:00Z"
        )
        XCTAssertEqual(OwnerRequests.displayTitle(signIn, l10n: en), "Sign in to github.com")
        XCTAssertEqual(OwnerRequests.displayTitle(signIn, l10n: zh), "登录 github.com")

        let wiki = OwnerRequest(
            id: "4", kind: .wikiCreate, title: "Create a wiki for lfs-builder?", why: "w",
            repoUrlNorm: "github.com/acme/lfs-builder", askedBySessionId: "s", createdAt: "2026-12-21T00:00:00Z"
        )
        XCTAssertEqual(OwnerRequests.displayTitle(wiki, l10n: en), "Create a wiki for lfs-builder?")
        XCTAssertEqual(OwnerRequests.displayTitle(wiki, l10n: zh), "要为 lfs-builder 创建 Wiki 吗？")

        let git = OwnerRequest(
            id: "5", kind: .gitIdentity, title: "Git on build-box needs a name and email for orbit", why: "w",
            askedBySessionId: "s", createdAt: "2026-12-21T00:00:00Z",
            payload: .object(["runnerName": .string("build-box"), "root": .string("/root/orbit")])
        )
        XCTAssertEqual(OwnerRequests.displayTitle(git, l10n: en), "Git on build-box needs a name and email for orbit")
        XCTAssertEqual(OwnerRequests.displayTitle(git, l10n: zh), "build-box 上的 Git 需要为 orbit 设置姓名和邮箱")

        let reopen = OwnerRequest(
            id: "6", kind: .projectReopen, title: "Reopen project “Language switching”?", why: "w",
            askedBySessionId: "s", createdAt: "2026-12-21T00:00:00Z",
            payload: .object(["projectId": .string("p1"), "projectTitle": .string("Language switching")])
        )
        XCTAssertEqual(OwnerRequests.displayTitle(reopen, l10n: en), "Reopen project “Language switching”?")
        XCTAssertEqual(OwnerRequests.displayTitle(reopen, l10n: zh), "要重新打开项目“Language switching”吗？")

        let reopenLegacy = OwnerRequest(
            id: "6b", kind: .projectReopen, title: "Reopen project “Legacy”?", why: "w",
            askedBySessionId: "s", createdAt: "2026-12-21T00:00:00Z",
            payload: .object(["projectId": .string("p1")])
        )
        XCTAssertEqual(OwnerRequests.displayTitle(reopenLegacy, l10n: zh), "要重新打开项目“Legacy”吗？")

        let landing = OwnerRequest(
            id: "7", kind: .landingPolicyChange, title: "Update landing policy for “Language switching”?", why: "w",
            askedBySessionId: "s", createdAt: "2026-12-21T00:00:00Z",
            payload: .object(["projectId": .string("p1"), "projectTitle": .string("Language switching")])
        )
        XCTAssertEqual(OwnerRequests.displayTitle(landing, l10n: en), "Update landing policy for “Language switching”?")
        XCTAssertEqual(OwnerRequests.displayTitle(landing, l10n: zh), "要更新“Language switching”的合入策略吗？")

        let decision = OwnerRequest(
            id: "8", kind: .decision, title: "Pick a database", why: "w",
            askedBySessionId: "s", createdAt: "2026-12-21T00:00:00Z"
        )
        XCTAssertEqual(OwnerRequests.displayTitle(decision, l10n: zh), "Pick a database")
    }
}
