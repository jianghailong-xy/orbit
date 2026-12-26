import Foundation
import XCTest
@testable import OrbitKit
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

private final class GuestRoleURLProtocol: URLProtocol, @unchecked Sendable {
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

private final class GuestRoleRecorder: @unchecked Sendable {
    struct Sent: Equatable {
        let method: String
        let path: String
        let body: [String: JSONValue]
    }
    private let lock = NSLock()
    private var requests: [Sent] = []
    var sent: [Sent] { lock.withLock { requests } }

    func append(_ request: URLRequest) {
        var data = request.httpBody ?? Data()
        if data.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let read = stream.read(&buffer, maxLength: buffer.count)
                if read <= 0 { break }
                data.append(contentsOf: buffer[0..<read])
            }
            stream.close()
        }
        var body: [String: JSONValue] = [:]
        if !data.isEmpty, case .object(let object)? = try? JSONDecoder().decode(JSONValue.self, from: data) {
            body = object
        }
        let entry = Sent(method: request.httpMethod ?? "", path: request.url?.path ?? "", body: body)
        lock.withLock { requests.append(entry) }
    }
}

/// The composer's guest role on iOS and macOS (project 3504qZwKVUy7ccEQYo3HR, D1–D5; web
/// `SessionComposer role="guest"`): ✦ Optimize through the guest door with its daily-limit and 404
/// answers, the reply quote, ↑ recall of the guest's own messages only, queue/steer/cancel of the
/// guest's own queued message, the read-only limits line, and no control that sets a limit.
final class GuestComposerRoleTests: XCTestCase {

    override func tearDown() {
        GuestRoleURLProtocol.handler = nil
        super.tearDown()
    }

    private func client() -> APIClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [GuestRoleURLProtocol.self]
        return APIClient(baseURL: URL(string: "https://orbit.test")!,
                         tokenStore: InMemoryTokenStore(),
                         session: URLSession(configuration: configuration))
    }

    private func answer(_ json: String, status: Int = 200) -> GuestRoleRecorder {
        let recorder = GuestRoleRecorder()
        GuestRoleURLProtocol.handler = { request in
            recorder.append(request)
            return (status, Data(json.utf8))
        }
        return recorder
    }

    private static let optimization = #"""
    {"segments":[{"text":"Please add a CSV export to the report page.","added":false}],
     "text":"Please add a CSV export to the report page.","language":"en",
     "contextUsed":[{"kind":"TURNS","count":4}]}
    """#

    // MARK: D3 — the read-only limits line

    func testTheLimitsLineSaysWhoseAgentTheModeInWordsAndWhoApproves() {
        XCTAssertEqual(GuestComposerRole.limitsLine(owner: "Lin Wei", permissionMode: "auto"),
                       "Lin Wei\u{2019}s agent \u{00B7} Auto \u{00B7} Lin Wei approves risky steps")
        XCTAssertEqual(GuestComposerRole.limitsLine(owner: "Ana", permissionMode: "acceptEdits"),
                       "Ana\u{2019}s agent \u{00B7} Accept edits \u{00B7} Ana approves risky steps")
        XCTAssertEqual(GuestComposerRole.limitsLine(owner: "Ana", permissionMode: "bypassPermissions"),
                       "Ana\u{2019}s agent \u{00B7} Bypass \u{00B7} Ana approves risky steps")
    }

    func testEveryWebModeHasItsWord() {
        XCTAssertEqual(GuestComposerRole.modeWords, [
            "default": "Default", "plan": "Plan", "acceptEdits": "Accept edits", "auto": "Auto",
            "dontAsk": "Don\u{2019}t ask", "bypassPermissions": "Bypass",
        ])
    }

    func testNoModeLeavesItsWordOutAndAnUnknownModeIsShownAsSpelled() {
        XCTAssertEqual(GuestComposerRole.limitsLine(owner: "Ana", permissionMode: nil),
                       "Ana\u{2019}s agent \u{00B7} Ana approves risky steps")
        XCTAssertEqual(GuestComposerRole.limitsLine(owner: "Ana", permissionMode: "  "),
                       "Ana\u{2019}s agent \u{00B7} Ana approves risky steps")
        XCTAssertEqual(GuestComposerRole.limitsLine(owner: "Ana", permissionMode: "yolo"),
                       "Ana\u{2019}s agent \u{00B7} yolo \u{00B7} Ana approves risky steps")
    }

    func testTheLimitsLineNamesNoModelAccountOrCost() {
        let line = GuestComposerRole.limitsLine(owner: "Ana", permissionMode: "auto").lowercased()
        for word in ["model", "opus", "sonnet", "account", "cost", "$", "effort", "budget"] {
            XCTAssertFalse(line.contains(word), "the limits line says nothing about \(word)")
        }
    }

    func testTheGuestHeadCarriesThePermissionModeAndAStreamHeadWithoutItKeepsTheLastKnown() throws {
        let session = try JSONDecoder().decode(GuestSession.self, from: Data(#"""
        {"title":"Fix the export","ownerName":"Lin Wei","runState":"RUNNING","permissionMode":"auto",
         "events":[],"hasMore":false}
        """#.utf8))
        XCTAssertEqual(session.state.permissionMode, "auto")
        let now = try JSONDecoder().decode(GuestSessionNow.self, from: Data(#"""
        {"runState":"RUNNING","permissionMode":"plan","events":[],"after":null}
        """#.utf8))
        XCTAssertEqual(now.state.permissionMode, "plan")
        let bare = try JSONDecoder().decode(GuestSessionHead.self, from: Data(#"{"runState":"RUNNING"}"#.utf8))
        XCTAssertNil(bare.state.permissionMode)
        XCTAssertEqual(GuestComposerRole.permissionMode(after: bare.state, known: "auto"), "auto")
        XCTAssertEqual(GuestComposerRole.permissionMode(after: now.state, known: "auto"), "plan")
        let wrongType = try JSONDecoder().decode(GuestSessionHead.self,
                                                 from: Data(#"{"permissionMode":3}"#.utf8))
        XCTAssertNil(wrongType.state.permissionMode, "a field of the wrong type never fails the head")
    }

    // MARK: reply-to

    func testTheReplyBannerIsOneLineAndClipsAtAHundred() {
        XCTAssertEqual(GuestComposerRole.replyBanner("Ship it\n  on   Friday"), "Replying to: \"Ship it on Friday\"")
        let long = String(repeating: "a", count: 150)
        XCTAssertEqual(GuestComposerRole.replyBanner(long),
                       "Replying to: \"\(String(repeating: "a", count: 99))\u{2026}\"")
    }

    func testAReplyGoesAsABlockquoteAheadOfTheGuestsWords() {
        XCTAssertEqual(GuestComposerRole.quoted("Line one\nLine two", body: "Yes, do it"),
                       "> Line one\n> Line two\n\nYes, do it")
        XCTAssertEqual(GuestComposerRole.quoted("  Just this  ", body: ""), "> Just this")
    }

    private func items(_ events: [RunEvent]) -> [TranscriptItem] {
        var reducer = TranscriptReducer()
        reducer.applyTailPage(EventPage(events: events, hasMore: false))
        return reducer.state.items
    }

    private func user(_ seq: Int, _ text: String, sender: JSONValue? = nil, translation: JSONValue? = nil) -> RunEvent {
        var payload: [String: JSONValue] = ["text": .string(text)]
        if let sender { payload["externalSender"] = sender }
        if let translation { payload["translation"] = translation }
        return RunEvent(seq: seq, type: .user, turnId: "t\(seq)", payload: .object(payload))
    }

    private static let me: JSONValue = .object(["source": .string(ExternalSender.readerSource)])
    private static let otherGuest: JSONValue = .object(["source": .string(ExternalSender.guestSource),
                                                        "name": .string("Ravi")])

    func testAMessageOrAFinishedReplyOffersReplyAndNothingElseDoes() {
        let rows = items([
            user(1, "Can you add a CSV export?"),
            RunEvent(seq: 2, type: .assistant, turnId: "t1", payload: .object(["text": .string("Done: the report page has it.")])),
        ])
        let quotes = rows.map(GuestComposerRole.quote(of:))
        XCTAssertEqual(quotes.compactMap { $0 }, ["Can you add a CSV export?", "Done: the report page has it."])
        let tool = items([RunEvent(seq: 3, type: .toolUse, turnId: "t1",
                                   payload: .object(["toolUseId": .string("c1"), "name": .string("Bash"),
                                                     "input": .object(["command": .string("ls")])]))])
        XCTAssertFalse(tool.isEmpty)
        XCTAssertTrue(tool.allSatisfy { GuestComposerRole.quote(of: $0) == nil }, "a tool card offers no Reply")
    }

    func testAMessageNotDeliveredYetOffersNoReply() throws {
        var rows = items([user(1, "Still on its way")])
        guard case .user(var bubble) = try XCTUnwrap(rows.first) else { return XCTFail("a user row") }
        bubble.pending = true
        rows[0] = .user(bubble)
        XCTAssertNil(GuestComposerRole.quote(of: rows[0]))
    }

    func testATranslatedMessageIsQuotedInTheWordsShown() {
        let translation: JSONValue = .object(["state": .string("DONE"), "from": .string("zh-Hans"),
                                              "original": .string("请加一个导出")])
        let rows = items([user(1, "Please add an export", translation: translation)])
        XCTAssertEqual(rows.compactMap(GuestComposerRole.quote(of:)), ["请加一个导出"])
    }

    // MARK: ↑ recall — the guest's own messages only

    func testRecallWalksOnlyTheGuestsOwnMessages() {
        let rows = items([
            user(1, "The owner's own message"),
            user(2, "Mine: first", sender: Self.me),
            user(3, "Ravi's message", sender: Self.otherGuest),
            user(4, "Mine: second", sender: Self.me),
            user(5, "Mine: second", sender: Self.me),
        ])
        XCTAssertEqual(GuestComposerRole.recallHistory(items: rows, sentHere: ["Mine: second", "Sent here"]),
                       ["Mine: first", "Mine: second", "Sent here"],
                       "never the owner's or another guest's, and a repeat counts once")
    }

    func testRecallUpStepsBackAndDownPutsTheDraftBack() {
        var recall = GuestComposerRecall()
        let history = ["one", "two", "three"]
        XCTAssertEqual(recall.up(history, current: "half-written"), "three")
        XCTAssertEqual(recall.up(history, current: "three"), "two")
        XCTAssertEqual(recall.up(history, current: "two"), "one")
        XCTAssertEqual(recall.up(history, current: "one"), "one", "the oldest stays")
        XCTAssertEqual(recall.down(history), "two")
        XCTAssertEqual(recall.down(history), "three")
        XCTAssertEqual(recall.down(history), "half-written", "past the newest the draft comes back")
        XCTAssertNil(recall.index)
        XCTAssertNil(recall.down(history), "↓ does nothing when not recalling")
    }

    func testNoHistoryLeavesTheKeyAloneAndTypingLeavesRecall() {
        var recall = GuestComposerRecall()
        XCTAssertNil(recall.up([], current: ""))
        XCTAssertEqual(recall.up(["one", "two"], current: ""), "two")
        recall.typed("two")
        XCTAssertEqual(recall.index, 1, "the recalled text itself is not typing")
        recall.typed("two!")
        XCTAssertNil(recall.index)
        XCTAssertEqual(recall.up(["one", "two"], current: "two!"), "two", "the next ↑ starts from the newest")
    }

    func testWhatThisDeviceSentIsKeptPerAccountAndSessionAndCapped() throws {
        let suite = "guest-composer-history-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        GuestComposerRole.pushHistory(defaults, userID: "U1", sessionID: "S1", entry: "  first  ")
        GuestComposerRole.pushHistory(defaults, userID: "U1", sessionID: "S1", entry: "first")
        GuestComposerRole.pushHistory(defaults, userID: "U1", sessionID: "S1", entry: "   ")
        GuestComposerRole.pushHistory(defaults, userID: "U1", sessionID: "S2", entry: "elsewhere")
        GuestComposerRole.pushHistory(defaults, userID: nil, sessionID: "S1", entry: "nobody")
        XCTAssertEqual(GuestComposerRole.loadHistory(defaults, userID: "U1", sessionID: "S1"), ["first"])
        XCTAssertEqual(GuestComposerRole.loadHistory(defaults, userID: "U2", sessionID: "S1"), [])
        XCTAssertEqual(GuestComposerRole.historyKey(userID: "U1", sessionID: "S1"), "orbit.guestComposerHistory:U1:S1")
        for i in 0..<120 { GuestComposerRole.pushHistory(defaults, userID: "U1", sessionID: "S1", entry: "m\(i)") }
        let list = GuestComposerRole.loadHistory(defaults, userID: "U1", sessionID: "S1")
        XCTAssertEqual(list.count, GuestComposerRole.historyLimit)
        XCTAssertEqual(list.last, "m119")
    }

    // MARK: queue / steer / cancel of the guest's own message

    private func state(_ run: SessionRunState, phase: SessionPhase? = nil, lifecycle: String? = nil) -> GuestSessionState {
        GuestSessionState(runState: run, runStatus: nil, sessionState: nil, lifecycleState: lifecycle,
                          waitingOnOwner: false, phase: phase)
    }

    func testSendGoesIntoARunningTurnAndQueueIsOfferedOnlyThen() {
        XCTAssertTrue(GuestComposerRole.sendsIntoRunningTurn(state(.running)))
        XCTAssertTrue(GuestComposerRole.sendsIntoRunningTurn(state(.running, phase: .running)))
        XCTAssertFalse(GuestComposerRole.sendsIntoRunningTurn(state(.awaitingInput, phase: .idle)))
        XCTAssertFalse(GuestComposerRole.sendsIntoRunningTurn(state(.ended)))
        XCTAssertFalse(GuestComposerRole.sendsIntoRunningTurn(state(.running, lifecycle: "COMPLETED")))
    }

    func testASteeredMessageReadsSendingAndCannotBeCancelled() {
        var sent = GuestSentTurns()
        let key = sent.draw("Also export as CSV")
        sent.accepted(key, turnId: "T9", placement: "queued")
        XCTAssertEqual(sent.queued(turnId: "T9"), GuestSentTurns.Queued(turnId: "T9", steer: false))
        sent.steered(turnId: "T9", placement: "steer")
        XCTAssertEqual(sent.queued(turnId: "T9"), GuestSentTurns.Queued(turnId: "T9", steer: true))
        sent.steered(turnId: "unknown")
        XCTAssertEqual(sent.queued(turnId: "T9")?.steer, true)
    }

    func testAQueueSendNamesNextTurnAndAPlainSendNamesNoIntent() async throws {
        let recorder = answer(#"{"turnId":"T1","revived":false,"placement":"queued"}"#)
        let api = client()
        _ = try await api.sendGuestTurn("34A", clientTurnId: "c1", content: "Later, please", nextTurn: true)
        _ = try await api.sendGuestTurn("34A", clientTurnId: "c2", content: "Now, please")
        XCTAssertEqual(recorder.sent.map(\.path), ["/api/guest-sessions/34A/turns", "/api/guest-sessions/34A/turns"])
        XCTAssertEqual(recorder.sent[0].body["intent"], .string("NEXT_TURN"))
        XCTAssertNil(recorder.sent[1].body["intent"], "a plain send lets the server join the running turn")
        for sent in recorder.sent {
            for field in ["model", "permissionMode", "effort", "provider", "engine", "fastMode"] {
                XCTAssertNil(sent.body[field], "a guest's send carries no \(field)")
            }
            XCTAssertNil(sent.body["skipTranslation"])
            XCTAssertNil(sent.body["optimizedTranslation"])
        }
    }

    func testAnUneditedOptimizedSendCarriesItsTranslationAsTheOwnersDoes() async throws {
        let recorder = answer(#"{"turnId":"T1","revived":false}"#)
        let api = client()
        _ = try await api.sendGuestTurn("34A", clientTurnId: "c1", content: "Add CSV", skipTranslation: true)
        _ = try await api.sendGuestTurn("34A", clientTurnId: "c2", content: "加 CSV", optimizedTranslation: "Add CSV")
        XCTAssertEqual(recorder.sent[0].body["skipTranslation"], .bool(true))
        XCTAssertEqual(recorder.sent[1].body["optimizedTranslation"], .string("Add CSV"))
        XCTAssertNil(recorder.sent[1].body["skipTranslation"])
    }

    func testSteerGoesToTheGuestDoorsOwnRoute() async throws {
        let recorder = answer(#"{"turnId":"T9","seq":40,"kind":"steer","placement":"steer"}"#)
        let answer = try await client().steerGuestTurn("34A", turnId: "T9")
        XCTAssertEqual(answer.placement, "steer")
        XCTAssertEqual(recorder.sent.map { "\($0.method) \($0.path)" }, ["POST /api/guest-sessions/34A/turns/T9/steer"])
    }

    func testASteerWithNoTurnToJoinSaysItStaysQueued() async {
        _ = answer(#"{"statusCode":409,"code":"CURRENT_WORK_UNAVAILABLE","reason":"STEER_UNSUPPORTED"}"#, status: 409)
        do {
            _ = try await client().steerGuestTurn("34A", turnId: "T9")
            XCTFail("a 409 must throw")
        } catch {
            XCTAssertEqual(GuestComposerRole.steerRefusal(error),
                           "This agent can\u{2019}t take a message mid-turn. It stays queued for the next turn.")
        }
        let over = APIError.http(status: 409, body: #"{"code":"CURRENT_WORK_UNAVAILABLE","reason":"TURN_ENDED"}"#)
        XCTAssertEqual(GuestComposerRole.steerRefusal(over),
                       "The turn is over or being stopped. It stays queued for the next turn.")
        let other = APIError.http(status: 500, body: #"{"message":"boom"}"#)
        XCTAssertEqual(GuestComposerRole.steerRefusal(other), "Couldn\u{2019}t send it into this turn \u{2014} boom.")
    }

    // MARK: ✦ Optimize through the guest door

    func testOptimizeGoesToTheGuestRouteWithTheDraftAlone() async throws {
        let recorder = answer(Self.optimization)
        let result = try await client().optimizeGuestPrompt("34A", draft: "csv export pls")
        XCTAssertEqual(result.text, "Please add a CSV export to the report page.")
        XCTAssertEqual(result.chips, ["this session's last 4 turns"])
        XCTAssertEqual(recorder.sent.map(\.path), ["/api/guest-sessions/34A/prompt-optimizations"])
        XCTAssertEqual(recorder.sent.first?.body, ["draft": .string("csv export pls")],
                       "no session, workspace or reply context: the server reads the shared turns itself")
    }

    func testThe404ClosesTheCardAsNoLongerShared() async {
        _ = answer(#"{"statusCode":404,"message":"Not Found"}"#, status: 404)
        do {
            _ = try await client().optimizeGuestPrompt("34A", draft: "x")
            XCTFail("a 404 must throw")
        } catch {
            XCTAssertEqual(GuestComposerRole.optimizeFailure(error), .gone)
        }
    }

    func testTheDailyLimitShowsTheServersSentence() async {
        let sentence = "You\u{2019}ve optimized 100 drafts in this conversation today, the most a guest can. Try again after midnight UTC."
        _ = answer(#"{"statusCode":429,"code":"PROMPT_OPTIMIZER_DAILY_LIMIT","message":"\#(sentence)"}"#, status: 429)
        do {
            _ = try await client().optimizeGuestPrompt("34A", draft: "x")
            XCTFail("a 429 must throw")
        } catch {
            XCTAssertEqual(GuestComposerRole.optimizeFailure(error), .limited(sentence))
        }
        XCTAssertEqual(GuestComposerRole.optimizeFailure(APIError.http(status: 429, body: nil)), .limited(nil))
        XCTAssertEqual(GuestComposerRole.optimizeFailure(APIError.http(status: 422, body: #"{"code":"PROMPT_OPTIMIZATION_FAILED"}"#)),
                       .failed)
        XCTAssertEqual(GuestComposerRole.optimizeFailure(URLError(.timedOut)), .failed)
    }

    func testTheLimitedCardHasNoTryAgainAndDismissesLikeTheFailureLine() {
        var optimizer = PromptOptimizerState()
        optimizer.start(draft: "csv")
        optimizer.limitedNow(message: "Today's limit is reached.")
        XCTAssertEqual(optimizer.limitMessage, "Today's limit is reached.")
        XCTAssertFalse(optimizer.failed)
        XCTAssertFalse(optimizer.isOptimizing)
        XCTAssertNil(optimizer.suggestion)
        optimizer.dismiss(current: "csv")
        XCTAssertNil(optimizer.limitMessage)
        XCTAssertEqual(optimizer.phase, .idle)

        var blank = PromptOptimizerState()
        blank.start(draft: "csv")
        blank.limitedNow(message: "  ")
        XCTAssertEqual(blank.limitMessage, PromptOptimizerCopy.dailyLimitFallback)
        XCTAssertEqual(PromptOptimizerCopy.dailyLimitFallback, "You've reached today's limit for \u{2726} Optimize.")

        var idle = PromptOptimizerState()
        idle.limitedNow(message: "late")
        XCTAssertNil(idle.limitMessage, "an answer to a press already cancelled changes nothing")
    }

    // MARK: the views (SwiftUI does not build on Linux; these hold the source to the role)

    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String { "\(path) wasn't found above this test. If it moved, point this check at its new home." }
    }

    private func appSource(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let path = "src/macos/OrbitApp/Sources/OrbitApp/\(relative)"
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(path)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: path)
    }

    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") && !$0.trimmingCharacters(in: .whitespaces).hasPrefix("///") }
            .joined(separator: "\n")
    }

    func testTheGuestViewDrawsTheIntentToolsInTheOwnersOwnViews() throws {
        let view = code(try appSource("Views/GuestSessionView.swift"))
        for piece in [
            "PromptOptimizeButton(",            // ✦ Optimize, the owner's button
            "PromptOptimizationCard(",          // the owner's card on a Mac
            "PromptOptimizationSheet(",         // the owner's sheet on a phone
            "PromptOptimizationFailureLine(",
            "PromptOptimizationLimitLine(",     // the daily limit (D4)
            "PromptOptimizationUndoToast",
            "api.optimizeGuestPrompt(",         // through the guest door, never /prompt-optimizations
            "GuestComposerRole.replyBanner(",   // reply-to
            "conversation.reply(to:",
            "conversation.recallOlder()",       // ↑ recall
            "conversation.recallNewer()",
            "api.steerGuestTurn(",              // steer
            "conversation.cancelQueued(",       // cancel
            "send(nextTurn: true)",             // queue
            "conversation.limitsLine",          // the read-only limits line (D3)
        ] {
            XCTAssertTrue(view.contains(piece), "the guest composer draws \(piece)")
        }
        XCTAssertFalse(view.contains("api.optimizePrompt("), "a guest's ✦ never takes the owner's route")
    }

    func testTheGuestViewDrawsNoControlThatSetsALimit() throws {
        let view = code(try appSource("Views/GuestSessionView.swift"))
        for control in [
            "modeMenu", "modelMenu", "ModeCapsule", "MacComposerModeMenuView", "PlanUsageIndicator",
            "ContextWindowIndicator", "interrupt(", "Stop the current turn", "composerStopTurn", "slashMenu", "parseShell",
            "addMenu", "showDrivePicker", "fileImporter", "ComposerView(",
        ] {
            XCTAssertFalse(view.contains(control), "the guest role has no \(control)")
        }
    }

    func testTheOwnersComposerHasNoGuestRole() throws {
        let owner = code(try appSource("Views/ComposerView.swift"))
        for guestOnly in ["GuestComposerRole", "optimizeGuestPrompt", "steerGuestTurn", "limitsLine"] {
            XCTAssertFalse(owner.contains(guestOnly), "the owner's composer is unchanged by the guest role: \(guestOnly)")
        }
    }
}
