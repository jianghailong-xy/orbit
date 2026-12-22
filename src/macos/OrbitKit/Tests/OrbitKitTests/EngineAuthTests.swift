import XCTest
@testable import OrbitKit

/// A sign-in failure has to become a remedy card, not another line of prose: the transcript keys on
/// the runtime's own `Failed to authenticate` prefix, folds the repeat a re-dispatch produces, and
/// the card asks for the right remedy for the session's provider.
final class EngineAuthTests: XCTestCase {

    private let expired = "Failed to authenticate: OAuth session expired and could not be refreshed"
    private let signedOut =
        "Failed to authenticate: Claude Code is installed on this runner but not signed in — sign in from here, or run `claude auth login` on that machine."

    // MARK: recognizing one

    func testRecognizesTheRuntimesOwnPrefix() {
        XCTAssertTrue(EngineAuth.isAuthErrorText(expired))
        XCTAssertTrue(EngineAuth.isAuthErrorText(signedOut))
        XCTAssertTrue(EngineAuth.isAuthErrorText("  Failed to authenticate: invalid API key"))
        XCTAssertFalse(EngineAuth.isAuthErrorText("API Error: 500"))
        XCTAssertFalse(EngineAuth.isAuthErrorText("all good"))
        XCTAssertFalse(EngineAuth.isAuthErrorText(nil))
    }

    /// A failure of the connection — Cloudflare's block page, a dropped socket — is dressed in the
    /// runtime's sign-in prefix but is not a sign-in failure: the credentials are intact and it
    /// clears on its own. Reading it as one offers a remedy that does nothing and moves the session
    /// off the account it never left.
    func testAConnectionFailureIsNotASignInFailure() {
        XCTAssertFalse(EngineAuth.isAuthErrorText(
            "Failed to authenticate. API Error: 403 Attention Required! | Cloudflare"))
        XCTAssertFalse(EngineAuth.isAuthErrorText(
            "Failed to authenticate. API Error: 403 ECONNRESET: The socket connection was closed unexpectedly. "
                + "For more information, pass `verbose: true` in the second argument to fetch()"))
    }

    // MARK: what to do about it

    func testRemedyPerProvider() {
        XCTAssertEqual(EngineAuth.remedy(forProvider: "claude"), .signIn(.claude))
        XCTAssertEqual(EngineAuth.remedy(forProvider: "codex"), .signIn(.codex))
        XCTAssertEqual(EngineAuth.remedy(forProvider: "kimi"), .signIn(.kimi))
        // OpenCode's login picks its provider interactively, so it can't be relayed from here.
        XCTAssertEqual(EngineAuth.remedy(forProvider: "opencode"), .runCommand("opencode auth login"))
        // Pi's own configuration has no sign-in to drive: the card says to pick or add a key (web's same card).
        XCTAssertEqual(EngineAuth.remedy(forProvider: "pi"), .piOwnConfig)
        XCTAssertEqual(EngineAuth.piNoKeyTitle(runnerName: "box"), "Pi has no API key on “box”")
        XCTAssertEqual(EngineAuth.piNoKeyTitle(runnerName: nil), "Pi has no API key")
        // Antigravity connects the encrypted Gemini key in Providers.
        XCTAssertEqual(EngineAuth.remedy(forProvider: "antigravity"), .connectGemini)
        // Any other slug is a control-plane–configured provider, i.e. a key to fix.
        XCTAssertEqual(EngineAuth.remedy(forProvider: "my-vendor"), .apiKey(slug: "my-vendor"))
    }

    func testAntigravityRepairsRecognizeQueueAndRuntimeFailures() {
        XCTAssertEqual(EngineAuth.antigravityRepair("Antigravity requires a newer Orbit runner; update this runner first"), .updateRunner)
        XCTAssertEqual(EngineAuth.antigravityRepair("Antigravity CLI isn't installed on workstation"), .notInstalled)
        XCTAssertEqual(EngineAuth.antigravityRepair("Antigravity CLI (\"agy\") not found on this runner's PATH — run `orbit doctor` on the runner to install it and sign in."), .notInstalled)
        XCTAssertNil(EngineAuth.antigravityRepair("Codex CLI isn't installed"))
        XCTAssertNil(EngineAuth.antigravityRepair(nil))
    }

    func testAntigravityMissingKeyFailureKeepsItsOriginalRepairAfterSwitchingToGemini() {
        let message = "Failed to authenticate: Antigravity runs on an API key (GEMINI_API_KEY), and neither this session nor the runner has one — set GEMINI_API_KEY in the runner's environment, or give the session a Gemini API key; Google-account sign-in is not supported."
        XCTAssertEqual(EngineAuth.antigravityRepair(message), .needsKey,
                       "the original missing key failure must not become a rejection of the newly connected key")
        XCTAssertEqual(EngineAuth.remedy(forProvider: "gemini"), .apiKey(slug: "gemini"))
        XCTAssertNil(EngineAuth.antigravityRepair("Failed to authenticate: invalid Gemini API key"),
                     "a rejected BYOK key still earns its own key-rejection remedy")
    }

    func testAntigravityCardsNameTheRunnerAndOfferEncryptedKeys() {
        XCTAssertEqual(EngineAuth.antigravityTitle(.needsKey, runnerName: "HPC"), "Antigravity needs authentication")
        XCTAssertEqual(EngineAuth.antigravityBody(.needsKey, runnerName: nil, runnerVersion: nil),
                       "Sign in with Google on this runner, or connect a Gemini API key on the Machines & models page.")
        XCTAssertEqual(EngineAuth.antigravityTitle(.updateRunner, runnerName: "HPC"), "Waiting for a newer runner")
        XCTAssertEqual(EngineAuth.antigravityBody(.updateRunner, runnerName: "HPC", runnerVersion: "0.1.208"),
                       "HPC runs Orbit runner 0.1.208; Antigravity needs 0.1.209 or newer. The runner updates itself when no session is running on it, and this session starts then.")
        XCTAssertEqual(EngineAuth.antigravityTitle(.notInstalled, runnerName: "workstation"),
                       "Antigravity CLI isn't installed on workstation")
        XCTAssertEqual(EngineAuth.antigravityBody(.notInstalled, runnerName: "workstation", runnerVersion: nil),
                       "Install it from the Machines & models page, then send your message again.")
        XCTAssertEqual(EngineAuth.antigravityTitle(.notInstalled, runnerName: nil), "Antigravity CLI isn't installed on this runner")
        XCTAssertTrue(EngineAuth.antigravityBody(.updateRunner, runnerName: "", runnerVersion: "").contains("this runner runs Orbit runner an unknown version"))
    }

    // MARK: the transcript

    func testAssistantAuthTextBecomesARemedyCard() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, payload: .object(["text": .string("hi")])))
        r.apply(RunEvent(seq: 2, type: .assistant, payload: .object(["text": .string(expired)])))

        XCTAssertEqual(r.state.items.count, 2)
        guard case .authError(_, let message, _) = r.state.items[1] else {
            return XCTFail("expected an authError item, got \(r.state.items[1])")
        }
        XCTAssertEqual(message, expired)
    }

    /// The failure often streams in as deltas first; finalizing must replace that bubble rather
    /// than leave the same text on screen twice.
    func testStreamedAuthTextLeavesNoAssistantBubbleBehind() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 0, type: .textDelta, payload: .object(["delta": .string(expired)])))
        r.apply(RunEvent(seq: 3, type: .assistant, payload: .object([:])))   // no text of its own

        XCTAssertEqual(r.state.items.count, 1)
        guard case .authError(_, let message, _) = r.state.items[0] else {
            return XCTFail("expected the streaming bubble to become an authError item")
        }
        XCTAssertEqual(message, expired)
    }

    /// The runner reports a signed-out engine as an `error` event — it never got to spawn a model —
    /// but the remedy is the same human action, so it earns the same card.
    func testErrorEventWithAuthTextBecomesTheSameCard() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .error, payload: .object(["message": .string(signedOut)])))

        guard case .authError(_, let message, _) = r.state.items.first else {
            return XCTFail("expected an authError item, got \(String(describing: r.state.items.first))")
        }
        XCTAssertEqual(message, signedOut)
    }

    /// An error a re-send would reproduce: a transient provider failure (a 5xx) is a pause the server
    /// retries, drawn as the auto-retry card rather than as either of these.
    func testOrdinaryErrorsStayErrors() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .error, payload: .object([
            "message": .string("API Error: 400 prompt is too long")])))
        guard case .error = r.state.items.first else {
            return XCTFail("a non-auth error must not become a sign-in card")
        }
    }

    /// A session picked up again reports the identical failure seconds later. Two cards would mean
    /// two live copies of a sign-in there is only one of — two codes to read, two Cancels.
    func testIdenticalRepeatFoldsIntoTheCardAboveIt() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .error, payload: .object(["message": .string(signedOut)])))
        r.apply(RunEvent(seq: 2, type: .error, payload: .object(["message": .string(signedOut)])))
        XCTAssertEqual(r.state.items.count, 1, "the repeat must fold into the card above it")

        // A *different* failure is news, and gets its own card.
        r.apply(RunEvent(seq: 3, type: .assistant, payload: .object(["text": .string(expired)])))
        XCTAssertEqual(r.state.items.count, 2)
    }

    // MARK: the relay's wire shape

    func testLoginStateDecodesAndTolerantOfAnUnknownStatus() throws {
        let awaiting = """
        {"status":"awaiting_code","engine":"claude","url":"https://claude.ai/oauth","userCode":null,"message":null}
        """
        let state = try JSONDecoder().decode(RunnerLoginState.self, from: Data(awaiting.utf8))
        XCTAssertEqual(state.status, .awaitingCode)
        XCTAssertEqual(state.engine, "claude")
        XCTAssertEqual(state.url, "https://claude.ai/oauth")
        XCTAssertTrue(state.status?.inFlight == true)

        let idle = try JSONDecoder().decode(RunnerLoginState.self, from: Data("{\"status\":null}".utf8))
        XCTAssertNil(idle.status)

        // A status this client doesn't know reads as "nothing in flight", never as a throw that
        // would take the whole card down.
        let future = try JSONDecoder().decode(RunnerLoginState.self,
                                              from: Data("{\"status\":\"reticulating\"}".utf8))
        XCTAssertNil(future.status)

        let done = try JSONDecoder().decode(RunnerLoginState.self, from: Data("{\"status\":\"done\"}".utf8))
        XCTAssertEqual(done.status, .done)
        XCTAssertFalse(done.status?.inFlight == true)
    }

    // MARK: the page a sign-in may open

    /// The sign-in link of each engine, in the shape its CLI prints it (runner-go's own login fixtures).
    private static let engineLinks = [
        "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=frcAznfHKdQ3nNYn157q799r9SIaDMeJqq9HqdHD2JQ&code_challenge_method=S256&state=D_hsM6JpU6Uy2Ji8q0WtyOhF_Lq8iTIkuetcNISuRs",
        "https://auth.openai.com/codex/device",
        "https://www.kimi.com/code/authorize_device?user_code=SHG3-0DSI",
        "https://www.kimi.ai/code/authorize_device?user_code=7K06-QP86",
        "https://auth.kimi.com/verify?user_code=WDJB-MJHT",
        "https://accounts.google.com/o/oauth2/auth?response_type=code&state=fixture&code_challenge=fixture",
        "https://cursor.com/loginDeepControl?challenge=Q2hhbGxlbmdl&uuid=7d2e0c1a-0000-4000-8000-000000000001&mode=login&redirectTarget=cli&supportsSelectedTeamLogin=true",
    ]

    /// Addresses no sign-in has: other schemes in the spellings a browser reads as them, and no address at all.
    private static let notHttpsLinks = [
        "javascript:void(0)", "JAVASCRIPT:void(0)", "JaVaScRiPt:void(0)", " javascript:void(0)", "  JaVaScRiPt:void(0)",
        "\tjavascript:void(0)", "\njavascript:void(0)", "\u{01}javascript:void(0)", "java\tscript:void(0)", "java\nscript:void(0)",
        "java\rscript:void(0)", "javascript\t:void(0)",
        "data:text/html,hello", "DATA:text/html,hello", " data:text/html,hello", "data:text/html;base64,aGVsbG8=", "da\tta:text/html,hello",
        "vbscript:msgbox(0)", "VBScript:msgbox(0)", " vbscript:msgbox(0)",
        "http://claude.com/cai/oauth/authorize?code=true", "HTTP://claude.com/", "http://localhost:1455/auth/callback",
        "file:///etc/hosts", "blob:https://orbit.test/1", "about:blank", "ftp://claude.com/", "mailto:someone@example.test", "orbit-task:1",
        "/runners", "claude.com/cai/oauth/authorize", "//claude.com/cai/oauth/authorize", "https:", "https://", "",
    ]

    func testTheSignInPageOfEveryEngineOpensAsItsCLIPrintedIt() {
        for link in Self.engineLinks {
            XCTAssertEqual(RunnerLoginState(status: .awaitingCode, url: link).signInPage?.absoluteString, link)
        }
    }

    func testASignInLinkThatIsNotHttpsIsNotAPage() {
        for link in Self.notHttpsLinks {
            XCTAssertNil(RunnerLoginState(status: .awaitingCode, url: link).signInPage, "\(link.debugDescription)")
        }
        XCTAssertNil(RunnerLoginState(status: .pending).signInPage, "nothing to open before a link is reported")
    }

    /// A fourth engine on a newer server must not fail the decode of the whole runner row.
    func testRunnerEnginesDecodeAndUnknownEngineIsHarmless() throws {
        let json = """
        {"id":"r1","name":"wikova","engines":[
          {"engine":"claude","installed":true,"version":"2.1.220","auth":"yes"},
          {"engine":"codex","installed":true,"auth":"no"},
          {"engine":"someday","installed":true,"auth":"unknown"}]}
        """
        let runner = try JSONDecoder().decode(Runner.self, from: Data(json.utf8))
        XCTAssertEqual(runner.engines?.count, 3)
        XCTAssertEqual(runner.engineHealth(.claude)?.signedIn, true)
        XCTAssertEqual(runner.engineHealth(.codex)?.signedIn, false)
        XCTAssertEqual(runner.engineHealth(.kimi), nil)
    }

    func testPersonalGeminiProviderDecodesItsEditorID() throws {
        let provider = try JSONDecoder().decode(ConfiguredProvider.self, from: Data(#"{"id":"provider-id","slug":"gemini-key","label":"Gemini","runtime":"antigravity","models":[],"presetSlug":"gemini"}"#.utf8))
        XCTAssertEqual(provider.providerID, "provider-id")
        XCTAssertEqual(provider.id, "gemini-key", "the picker still identifies a choice by slug")
    }

    func testInstallRelayRemainsBusyAfterTheRequestReturnsUntilTheRunnerSettlesIt() throws {
        for status in ["pending", "installing"] {
            for engine in ["antigravity", "kimi"] {
                let relay = try JSONDecoder().decode(RunnerInstallState.self,
                                                     from: Data("{\"status\":\"\(status)\",\"engine\":\"\(engine)\"}".utf8))
                XCTAssertTrue(relay.inFlight, "another engine's active install occupies the same runner relay")
            }
        }
        for status in ["done", "failed", "reticulating"] {
            let relay = try JSONDecoder().decode(RunnerInstallState.self,
                                                 from: Data("{\"status\":\"\(status)\"}".utf8))
            XCTAssertFalse(relay.inFlight)
        }
        XCTAssertFalse(try JSONDecoder().decode(RunnerInstallState.self,
                                                from: Data("{\"status\":null}".utf8)).inFlight)
    }

    func testSignInCardCopyAndReauthenticationRulesMatchWeb() throws {
        XCTAssertEqual(EngineAuth.signedInTitle(engine: "claude", runnerName: "Orbit Cloud"),
                       "Signed in to Claude Code on “Orbit Cloud”")
        XCTAssertEqual(EngineAuth.signedInTitle(engine: "codex", accountLabel: "Team", runnerName: "HPC"),
                       "Signed in to Codex (Team) on “HPC”")
        XCTAssertEqual(EngineAuth.signedInBody(continues: false), "This runner is ready.")
        XCTAssertEqual(EngineAuth.signedInBody(continues: true),
                       "This runner is ready — nothing to re-send, so continue where it left off.")

        let doneJSON = #"{"status":"done","engine":"claude","account":null,"at":"2026-12-19T00:35:00.000Z"}"#
        let doneState = try JSONDecoder().decode(RunnerLoginState.self, from: Data(doneJSON.utf8))
        XCTAssertEqual(doneState.at, "2026-12-19T00:35:00.000Z")

        let failedAt = try XCTUnwrap(RelativeTime.parse("2026-12-19T00:30:00.000Z"))
        let now = try XCTUnwrap(RelativeTime.parse("2026-12-19T00:35:10.000Z"))

        // 1. Stale pre-failure `auth == "yes"` with no post-failure login or heartbeat stays unauthenticated.
        XCTAssertFalse(EngineAuth.isReauthenticated(
            failedProvider: "claude", currentProvider: "claude", currentProviderAvailable: true,
            probeAuthState: "yes", failureAt: failedAt,
            errorMessage: "Failed to authenticate: Claude Code is installed on this runner but not signed in",
            loginState: nil, heartbeatAt: nil, now: now))

        // 2. Post-failure `done` relay flips the card to signed-in even while the next heartbeat is within 45 s.
        XCTAssertTrue(EngineAuth.isReauthenticated(
            failedProvider: "claude", currentProvider: "claude", currentProviderAvailable: true,
            targetAccount: "default", probeAuthState: "no", failureAt: failedAt,
            loginState: doneState, now: now))

        // 3. Different account slot on the relay never satisfies this slot's failure.
        let otherSlot = RunnerLoginState(status: .done, engine: "claude", account: "acct-2",
                                         at: "2026-12-19T00:35:00.000Z")
        XCTAssertFalse(EngineAuth.isReauthenticated(
            failedProvider: "claude", currentProvider: "claude", currentProviderAvailable: true,
            targetAccount: "default", probeAuthState: "yes", failureAt: failedAt,
            loginState: otherSlot, now: now))

        // 4. Terminal CLI login picked up by a post-failure heartbeat (> 5 s) on a "not signed in" refusal.
        let laterBeat = try XCTUnwrap(RelativeTime.parse("2026-12-19T00:31:00.000Z"))
        XCTAssertTrue(EngineAuth.isReauthenticated(
            failedProvider: "claude", currentProvider: "claude", currentProviderAvailable: true,
            probeAuthState: "yes", failureAt: failedAt,
            errorMessage: "Failed to authenticate: Claude Code is installed on this runner but not signed in",
            heartbeatAt: laterBeat, now: now))

        // 5. Switching from a signed-out local engine onto an available API key provider satisfies the card.
        XCTAssertTrue(EngineAuth.isReauthenticated(
            failedProvider: "claude", currentProvider: "anthropic-key", currentProviderAvailable: true))
    }

    func testFailureAfterTurnEndDoesNotTreatAnsweredBubbleAsTheFailedTurn() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, ts: "2026-12-18T04:25:00.000Z",
                         payload: .object(["text": .string("First question")])))
        r.apply(RunEvent(seq: 2, type: .assistant, ts: "2026-12-18T04:25:05.000Z",
                         payload: .object(["text": .string("First answer")])))
        r.apply(RunEvent(seq: 3, type: .turnEnd, ts: "2026-12-18T04:25:05.000Z",
                         payload: .object(["subtype": .string("success")])))
        XCTAssertFalse(r.state.failureFollowsAnsweredMessage)

        // Pre-inbox auth refusal on turn 2: no `user` event was echoed for turn 2.
        r.apply(RunEvent(seq: 4, type: .error, ts: "2026-12-19T00:30:00.000Z",
                         payload: .object(["message": .string("Failed to authenticate: not signed in")])))
        XCTAssertTrue(r.state.failureFollowsAnsweredMessage,
                      "turn 1 was already closed by turn_end, so retry-message must supply turn 2")

        // When turn 3 echoes its own user bubble before failing, that bubble IS the unanswered turn.
        r.apply(RunEvent(seq: 5, type: .user, ts: "2026-12-19T00:36:00.000Z",
                         payload: .object(["text": .string("Third question")])))
        r.apply(RunEvent(seq: 6, type: .error, ts: "2026-12-19T00:36:02.000Z",
                         payload: .object(["message": .string("Failed to authenticate: OAuth expired")])))
        XCTAssertFalse(r.state.failureFollowsAnsweredMessage)
    }
}
