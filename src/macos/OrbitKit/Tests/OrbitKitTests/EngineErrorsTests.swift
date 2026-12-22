import XCTest
@testable import OrbitKit

/// Telling the three prose-shaped failures apart. Each arrives as an ordinary assistant reply with
/// a `success` result, so this classification is the only thing standing between the user and a
/// transcript where the agent appears to answer "API Error: 529". Kept in step with the same
/// predicates in @orbit/shared (events.ts / retry.ts).
final class EngineErrorsTests: XCTestCase {

    func testApiErrorTextKeysOnThePrefix() {
        XCTAssertTrue(EngineErrors.isApiErrorText("API Error: 500 Internal server error"))
        XCTAssertTrue(EngineErrors.isApiErrorText("  API Error: 529"), "leading whitespace is still the prefix")
        XCTAssertFalse(EngineErrors.isApiErrorText("The API Error you asked about is a 500"),
                       "a reply that mentions one is an ordinary reply")
        XCTAssertFalse(EngineErrors.isApiErrorText(nil))
        XCTAssertFalse(EngineErrors.isApiErrorText(""))
    }

    /// The status, when there is one, is authoritative: a 400 whose message happens to contain the
    /// word "timeout" is still a 400, and re-sending it burns quota reproducing the same failure.
    func testRetryableOnlyForTheProviderSFaults() {
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText("API Error: 529 {\"type\":\"overloaded_error\"}"))
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText("API Error: 500 Internal server error"))
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText("API Error: 429 rate limited"))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText("API Error: 400 prompt is too long — timeout"))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText("API Error: 401 invalid x-api-key"))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText("API Error: 404 model not found"))
    }

    /// Cloudflare's block page and a dropped socket, verbatim from FAILED sessions on 2026-11-13.
    /// Claude Code wraps both in "Failed to authenticate", so the prefix alone reads as a credential
    /// rejection; the page, or the socket, is what says the connection clears on its own. A
    /// credential 403 with neither is still no re-send.
    func testRetryableForAFailureOfTheConnection() {
        let blocked = "Failed to authenticate. API Error: 403 Attention Required! | Cloudflare"
        let reset = "Failed to authenticate. API Error: 403 ECONNRESET: The socket connection was closed unexpectedly. "
            + "For more information, pass `verbose: true` in the second argument to fetch()"
        // DashScope's gateway timing out on its upstream, under a 406 that is not about the request.
        let timedOut = "API Error: 406 Post \"https://dashscope-intl.aliyuncs.com/apps/anthropic/v1/messages\": read tcp "
            + "[fdbd:dc53:2a:630::37]:38248->[64:ff9b::2fec:75bf]:443: read: connection timed out"
        XCTAssertTrue(EngineErrors.isConnectionFailureText(timedOut))
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText(timedOut))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText("API Error: 406 Not Acceptable"))
        for text in [blocked, reset] {
            XCTAssertTrue(EngineErrors.isConnectionFailureText(text))
            XCTAssertTrue(EngineErrors.isRetryableApiErrorText(text))
            XCTAssertFalse(EngineAuth.isAuthErrorText(text))
        }
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText("Failed to authenticate. API Error: 403 Request not allowed"))
        // Antigravity losing the connection to Google before the model answered is retried; Google's own
        // refusal, which carries a status, is not.
        let dropped = "agent executor error: generating and executing: request failed: Post \"https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse\": write tcp 198.18.0.1:51987->198.18.14.125:443: write: broken pipe"
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText(dropped))
        XCTAssertTrue(EngineErrors.isDroppedConnectionErrorText("  " + dropped))
        XCTAssertTrue(EngineErrors.retryableEngineErrorPrefixes.contains(EngineErrors.droppedConnectionErrorPrefix))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText("agent executor error: generating and executing: Error 400, Message: API key not valid."))
        XCTAssertFalse(EngineErrors.isDroppedConnectionErrorText("The run failed with \"" + dropped + "\"."))
        XCTAssertFalse(EngineErrors.isDroppedConnectionErrorText(nil))
        // Antigravity's own sentence for a request to Google that failed is retried, as its own kind.
        let issue = "There was a network issue connecting to the server, please try again."
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText(issue))
        XCTAssertTrue(EngineErrors.isNetworkIssueErrorText("  " + issue))
        XCTAssertFalse(EngineErrors.isDroppedConnectionErrorText(issue))
        XCTAssertTrue(EngineErrors.retryableEngineErrorPrefixes.contains(EngineErrors.networkIssueErrorPrefix))
        let googleCheck = "Antigravity could not check its Google sign-in: agy could not reach Google (a network error)."
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText(googleCheck))
        XCTAssertTrue(EngineErrors.isNetworkIssueErrorText(googleCheck))
        XCTAssertFalse(EngineErrors.isDroppedConnectionErrorText(googleCheck))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText("agy said \"" + issue + "\" twice."))
        XCTAssertFalse(EngineErrors.isNetworkIssueErrorText(nil))
        // Antigravity exiting abnormally mid-turn or during ACP handshake is retried.
        for exited in [
            "Antigravity exited with code 2 before finishing the turn",
            "Antigravity exited before finishing the turn",
            "Antigravity signal: killed before finishing the turn",
            "failed to start Antigravity: initialize agy acp: Antigravity exited with code 2 before finishing the turn",
            "failed to start Antigravity: authenticate agy acp: context deadline exceeded",
            "failed to start Antigravity: session/new: context deadline exceeded",
            "failed to start Antigravity: session/resume: Antigravity exited with code 2 before finishing the turn",
            "failed to start Antigravity: session/set_mode(accept-edits): context deadline exceeded",
            "failed to start Antigravity: session/set_model: context deadline exceeded",
            "failed to start Antigravity: agy acp returned no sessionId",
            "failed to start Antigravity: prepare the private Gemini directory: input/output error",
            "send prompt to Antigravity: write |1: broken pipe",
        ] {
            XCTAssertTrue(EngineErrors.isRetryableApiErrorText(exited))
            XCTAssertTrue(EngineErrors.isAntigravityExitedErrorText("  " + exited))
        }
        for prefix in EngineErrors.antigravityExitedErrorPrefixes {
            XCTAssertTrue(EngineErrors.retryableEngineErrorPrefixes.contains(prefix))
        }
        XCTAssertFalse(EngineErrors.isAntigravityExitedErrorText("failed to start Antigravity: Antigravity CLI (\"agy\") not found"))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText("failed to start Antigravity: Antigravity CLI (\"agy\") not found"))
        XCTAssertFalse(EngineErrors.isAntigravityExitedErrorText("Antigravity requires a newer Orbit runner; update this runner first"))
        XCTAssertFalse(EngineErrors.isAntigravityExitedErrorText(nil))
        // Checkout .agents / MCP filesystem inspection error is retried; deliberate policy refusal is not.
        let inspectErr = "cannot safely inspect the checkout's .agents configuration: inspect \"/home/orbit/orbit/.git\": stat /home/orbit/orbit/.git: input/output error"
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText(inspectErr))
        XCTAssertTrue(EngineErrors.isCheckoutInspectErrorText("  " + inspectErr))
        XCTAssertTrue(EngineErrors.retryableEngineErrorPrefixes.contains(EngineErrors.checkoutInspectErrorPrefix))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText("refusing to start Antigravity: the checkout's /repo/.agents/hooks.json may run commands outside Orbit's permission policy"))
        XCTAssertFalse(EngineErrors.isCheckoutInspectErrorText(nil))
        // Antigravity refusing a model and effort Google's model list briefly left out is retried.
        let refusedEffort = "invalid model selection (--model \"gemini-4-neon\" --effort \"high\"): --effort is not supported for model \"gemini-4-neon\""
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText(refusedEffort))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText("The run failed with \"" + refusedEffort + "\"."))
        // Antigravity giving up after the model's reply failed to generate (owner, 2026-12-13) is retried.
        let generation = "agent executor error: generating and executing: A response attempt was discarded due to a generation error Output retries exhausted after 4 attempts"
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText(generation))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText("The run failed with \"" + generation + "\"."))
        XCTAssertFalse(EngineErrors.isConnectionFailureText("API Error: 403 Attention Required!"),
                       "every marker of a group has to appear")
        // Anchored like the other classifications: a reply that merely quotes one is an ordinary
        // reply, and re-sending it would send the user's message twice.
        for quoted in ["The run died on \"\(blocked)\" — retrying.", "The run died on \"\(reset)\" — retrying."] {
            XCTAssertFalse(EngineErrors.isConnectionFailureText(quoted))
            XCTAssertFalse(EngineErrors.isRetryableApiErrorText(quoted))
        }
    }

    /// The runtime has a second shape for a request the API turned away — prose first, the status in
    /// parentheses. The status inside it still decides, so the wrapper is read for one rather than
    /// trusted or ignored wholesale. Without this the commonest one, a rate limit, matches no marker
    /// and becomes a dead-end red line while the server is already re-sending.
    func testRetryableReadsTheStatusOutOfTheRejectionWrapper() {
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText(
            "API Error: Request rejected (429) · This request would exceed your account's rate limit. "
            + "Please try again later."))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText(
            "API Error: Request rejected (400) · Output blocked by content filtering policy"),
                       "being phrased as a rejection is not what makes it retryable")
    }

    /// A transport failure never reached a response to have a status, so its wording is all there is.
    func testRetryableFromWordingWhenThereIsNoStatus() {
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText("API Error: Connection error."))
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText("API Error: connection closed mid-response"))
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText("API Error: Overloaded"))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText("API Error: content filtered"),
                       "an error we cannot place is not retried — the default is a plain error line")
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText("Connection error."),
                       "not an API error at all")
    }

    /// The runtime's non-streaming retry of a dead stream failing too — verbatim from a DeepSeek
    /// session. Its "(HTTP 200)" is the fallback's status, not a leading one, so it decides nothing.
    func testRetryableWhenTheFallbackAfterADeadStreamFailsToo() {
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText(
            "API Error: API returned an empty or malformed response (HTTP 200) — check for a proxy or "
            + "gateway intercepting the request. Response: content-type json, body is JSON but not a "
            + "Message, size unknown, request-id absent, server other, intermediary headers "
            + "content-encoding transfer-encoding via x-amz-* x-cache. This was the non-streaming "
            + "retry of streaming request (no Anthropic request-id), which failed with: watchdog; "
            + "0 stream events received."))
    }

    /// Codex words its own overload and reports it as the turn's error, with no `API Error` prefix.
    /// Only the whole message counts: a reply quoting it mid-sentence is an ordinary reply.
    func testRetryableInARuntimeSOwnWords() {
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText(
            "Selected model is at capacity. Please try a different model."))
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText(
            "  Selected model is at capacity. Please try a different model."))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText(
            "The run died on \"Selected model is at capacity\" — retrying."))
    }

    func testRetryableAfterCodexGivesUpOnARateLimit() {
        let rateLimit = "exceeded retry limit, last status: 429 Too Many Requests"
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText(
            rateLimit + ", request id: 95e00d6c-68cc-4d64-b4da-01a6252260c2"))
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText(rateLimit))
        XCTAssertTrue(EngineErrors.isRetryableApiErrorText("  \n" + rateLimit.uppercased()))
        XCTAssertFalse(EngineErrors.isUsageLimitErrorText(rateLimit), "a rate limit is not a spent quota")
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText("The run failed with \"" + rateLimit + "\"."))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText(
            "exceeded retry limit, last status: 401 Unauthorized"))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText(
            "exceeded retry limit, last status: 400 Bad Request"))
        XCTAssertFalse(EngineErrors.isRetryableApiErrorText("exceeded retry limit"))
    }

    /// The reply must OPEN with the provider's sentence. An answer that investigates a quota quotes
    /// one mid-paragraph, and rendering that as the provider refusing to answer would replace the
    /// reply with a card saying the opposite of what it says.
    func testUsageLimitMustOpenTheReply() {
        XCTAssertTrue(EngineErrors.isUsageLimitErrorText(
            "You've hit your session limit · resets 6:20pm (Europe/Berlin)"))
        XCTAssertTrue(EngineErrors.isUsageLimitErrorText(
            "You've hit your 5-hour limit · resets 1:30pm (America/Los_Angeles)"))
        XCTAssertTrue(EngineErrors.isUsageLimitErrorText("You've hit your weekly limit · resets 1pm (UTC)"))
        XCTAssertTrue(EngineErrors.isUsageLimitErrorText(
            "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage"))
        XCTAssertTrue(EngineErrors.isUsageLimitErrorText(
            "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 40m27s."))
        XCTAssertTrue(EngineErrors.isUsageLimitErrorText(
            "agent executor error: generating and executing: Error 429, Message: You exceeded your current quota, Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:40s]]"))
        XCTAssertFalse(EngineErrors.isUsageLimitErrorText(
            "I checked the logs and the run failed because the account had hit your usage limit yesterday."))
        XCTAssertFalse(EngineErrors.isUsageLimitErrorText(
            "The previous run hit Google quota limits and printed this exact warning line: \"Individual quota reached. Please upgrade your subscription.\""))
    }

    /// Three spaced attempts, then the session goes back to the user rather than spending more of
    /// their quota on an error that clearly is not the transient kind.
    func testApiErrorBackoffLadderThenGivesUp() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        let noJitter = { 0.0 }
        XCTAssertEqual(EngineErrors.apiErrorRetryAt(attempts: 0, now: now, rand: noJitter),
                       now.addingTimeInterval(30))
        XCTAssertEqual(EngineErrors.apiErrorRetryAt(attempts: 1, now: now, rand: noJitter),
                       now.addingTimeInterval(120))
        XCTAssertEqual(EngineErrors.apiErrorRetryAt(attempts: 2, now: now, rand: noJitter),
                       now.addingTimeInterval(300))
        XCTAssertNil(EngineErrors.apiErrorRetryAt(attempts: 3, now: now, rand: noJitter))
        XCTAssertEqual(EngineErrors.maxApiErrorRetries, 3)
    }

    /// The jitter spreads sessions that all came due at once — an overload is a fact about the
    /// provider, so releasing every session that hit it in lockstep reproduces it.
    func testApiErrorRetryJitterStaysInsideItsStep() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        let at = EngineErrors.apiErrorRetryAt(attempts: 0, now: now, rand: { 0.99 })
        let delay = at!.timeIntervalSince(now)
        XCTAssertGreaterThanOrEqual(delay, 30)
        XCTAssertLessThanOrEqual(delay, 30 * 1.25)
    }

    private func berlin(_ y: Int, _ mo: Int, _ d: Int, _ h: Int, _ mi: Int) -> Date {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Europe/Berlin")!
        return cal.date(from: DateComponents(year: y, month: mo, day: d, hour: h, minute: mi))!
    }

    /// A bare time is today's in the runtime's zone…
    func testQuotaResetParsesABareTimeToday() {
        let now = berlin(2026, 8, 12, 14, 0)
        let at = EngineErrors.parseQuotaResetAt(
            "You've hit your session limit · resets 6:20pm (Europe/Berlin)", now: now)
        XCTAssertEqual(at, berlin(2026, 8, 12, 18, 20))
    }

    /// …unless it already passed there, which means tomorrow (the runtime omits the date when the
    /// reset is today, so a time in the past can only be the next day's).
    func testQuotaResetRollsToTomorrowWhenTheTimeHasPassed() {
        let now = berlin(2026, 8, 12, 22, 0)
        let at = EngineErrors.parseQuotaResetAt(
            "You've hit your session limit · resets 6:20pm (Europe/Berlin)", now: now)
        XCTAssertEqual(at, berlin(2026, 8, 13, 18, 20))
    }

    /// The date appears only when the reset is not today; the year is never printed.
    func testQuotaResetParsesADatedReset() {
        let now = berlin(2026, 8, 1, 9, 0)
        let at = EngineErrors.parseQuotaResetAt(
            "You've hit your weekly limit · resets Aug 3, 1pm (Europe/Berlin)", now: now)
        XCTAssertEqual(at, berlin(2026, 8, 3, 13, 0))
    }

    /// No zone, no instant. Codex names none ("try again at Aug 9th, 2026 1:26 PM"), so its card
    /// offers no re-arm rather than one pinned to a guess.
    func testQuotaResetGivesUpWithoutAParsableZone() {
        let now = berlin(2026, 8, 12, 14, 0)
        XCTAssertNil(EngineErrors.parseQuotaResetAt(
            "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase "
            + "more credits or try again at Aug 9th, 2026 1:26 PM.", now: now))
        XCTAssertNil(EngineErrors.parseQuotaResetAt("resets 6:20pm (Mars/Olympus)", now: now))
        XCTAssertNil(EngineErrors.parseQuotaResetAt(nil, now: now))
    }
}
