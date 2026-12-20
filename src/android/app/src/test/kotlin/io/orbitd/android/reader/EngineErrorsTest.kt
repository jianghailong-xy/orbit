package io.orbitd.android.reader

import io.orbitd.android.core.realtime.RunEvent
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Test

/** OrbitKit's EngineErrorsTests, case for case: which prose-shaped failures fix themselves. */
class EngineErrorsTest {
    @Test fun apiErrorTextKeysOnThePrefix() {
        assertTrue(EngineErrors.isApiErrorText("API Error: 500 Internal server error"))
        assertTrue("leading whitespace is still the prefix", EngineErrors.isApiErrorText("  API Error: 529"))
        assertFalse("a reply that mentions one is an ordinary reply", EngineErrors.isApiErrorText("The API Error you asked about is a 500"))
        assertFalse(EngineErrors.isApiErrorText(null))
        assertFalse(EngineErrors.isApiErrorText(""))
    }

    @Test fun retryableOnlyForTheProvidersFaults() {
        assertTrue(EngineErrors.isRetryableApiErrorText("API Error: 529 {\"type\":\"overloaded_error\"}"))
        assertTrue(EngineErrors.isRetryableApiErrorText("API Error: 500 Internal server error"))
        assertTrue(EngineErrors.isRetryableApiErrorText("API Error: 429 rate limited"))
        assertFalse(EngineErrors.isRetryableApiErrorText("API Error: 400 prompt is too long — timeout"))
        assertFalse(EngineErrors.isRetryableApiErrorText("API Error: 401 invalid x-api-key"))
        assertFalse(EngineErrors.isRetryableApiErrorText("API Error: 404 model not found"))
    }

    @Test fun retryableReadsTheStatusOutOfTheRejectionWrapper() {
        assertTrue(EngineErrors.isRetryableApiErrorText("API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later."))
        assertFalse("being phrased as a rejection is not what makes it retryable",
            EngineErrors.isRetryableApiErrorText("API Error: Request rejected (400) · Output blocked by content filtering policy"))
    }

    /** Cloudflare's block page and a dropped socket, verbatim from FAILED sessions on 2026-11-13. Claude Code
     * wraps both in "Failed to authenticate", so the prefix alone reads as a credential rejection; the page, or
     * the socket, is what says the connection clears on its own. A credential 403 with neither is still no re-send. */
    @Test fun retryableForAFailureOfTheConnection() {
        val blocked = "Failed to authenticate. API Error: 403 Attention Required! | Cloudflare"
        val reset = "Failed to authenticate. API Error: 403 ECONNRESET: The socket connection was closed unexpectedly. " +
            "For more information, pass `verbose: true` in the second argument to fetch()"
        // DashScope's gateway timing out on its upstream, under a 406 that is not about the request.
        val timedOut = "API Error: 406 Post \"https://dashscope-intl.aliyuncs.com/apps/anthropic/v1/messages\": read tcp " +
            "[fdbd:dc53:2a:630::37]:38248->[64:ff9b::2fec:75bf]:443: read: connection timed out"
        assertTrue(EngineErrors.isConnectionFailureText(timedOut))
        assertTrue(EngineErrors.isRetryableApiErrorText(timedOut))
        assertFalse(EngineErrors.isRetryableApiErrorText("API Error: 406 Not Acceptable"))
        for (text in listOf(blocked, reset)) {
            assertTrue(EngineErrors.isConnectionFailureText(text))
            assertTrue(EngineErrors.isRetryableApiErrorText(text))
            assertFalse("the runtime's sign-in prefix is not what decides", EngineAuth.isAuthErrorText(text))
        }
        assertFalse(EngineErrors.isRetryableApiErrorText("Failed to authenticate. API Error: 403 Request not allowed"))
        assertFalse("every marker of a group has to appear", EngineErrors.isConnectionFailureText("API Error: 403 Attention Required!"))
        // Anchored like the other classifications: a reply that merely quotes one is an ordinary reply.
        for (quoted in listOf("The run died on \"$blocked\" — retrying.", "The run died on \"$reset\" — retrying.")) {
            assertFalse(EngineErrors.isConnectionFailureText(quoted))
            assertFalse(EngineErrors.isRetryableApiErrorText(quoted))
        }
    }

    @Test fun retryableFromWordingWhenThereIsNoStatus() {
        assertTrue(EngineErrors.isRetryableApiErrorText("API Error: Connection error."))
        assertTrue(EngineErrors.isRetryableApiErrorText("API Error: connection closed mid-response"))
        assertTrue(EngineErrors.isRetryableApiErrorText("API Error: Overloaded"))
        assertFalse("an error we cannot place is not retried", EngineErrors.isRetryableApiErrorText("API Error: content filtered"))
        assertFalse("not an API error at all", EngineErrors.isRetryableApiErrorText("Connection error."))
    }

    @Test fun retryableWhenTheFallbackAfterADeadStreamFailsToo() {
        assertTrue(EngineErrors.isRetryableApiErrorText("API Error: API returned an empty or malformed response (HTTP 200) — check for a proxy or " +
            "gateway intercepting the request. This was the non-streaming retry of streaming request (no Anthropic request-id), " +
            "which failed with: watchdog; 0 stream events received."))
    }

    @Test fun retryableInARuntimesOwnWords() {
        assertTrue(EngineErrors.isRetryableApiErrorText("Selected model is at capacity. Please try a different model."))
        assertTrue(EngineErrors.isRetryableApiErrorText("  Selected model is at capacity. Please try a different model."))
        assertFalse(EngineErrors.isRetryableApiErrorText("The run died on \"Selected model is at capacity\" — retrying."))
    }

    /** A06-2 (iOS 13da1fcde): Codex giving up on a rate limit is a transient error like the others. */
    @Test fun retryableAfterCodexGivesUpOnARateLimit() {
        val rateLimit = "exceeded retry limit, last status: 429 Too Many Requests"
        assertTrue(EngineErrors.isRetryableApiErrorText("$rateLimit, request id: 95e00d6c-68cc-4d64-b4da-01a6252260c2"))
        assertTrue(EngineErrors.isRetryableApiErrorText(rateLimit))
        assertTrue(EngineErrors.isRetryableApiErrorText("  \n" + rateLimit.uppercase()))
        assertFalse("a rate limit is not a spent quota", EngineErrors.isUsageLimitErrorText(rateLimit))
        assertFalse(EngineErrors.isRetryableApiErrorText("The run failed with \"$rateLimit\"."))
        assertFalse(EngineErrors.isRetryableApiErrorText("exceeded retry limit, last status: 401 Unauthorized"))
        assertFalse(EngineErrors.isRetryableApiErrorText("exceeded retry limit, last status: 400 Bad Request"))
        assertFalse(EngineErrors.isRetryableApiErrorText("exceeded retry limit"))
    }

    @Test fun usageLimitMustOpenTheReply() {
        assertTrue(EngineErrors.isUsageLimitErrorText("You've hit your session limit · resets 6:20pm (Europe/Berlin)"))
        assertTrue(EngineErrors.isUsageLimitErrorText("You've hit your 5-hour limit · resets 1:30pm (America/Los_Angeles)"))
        assertTrue(EngineErrors.isUsageLimitErrorText("You've hit your weekly limit · resets 1pm (UTC)"))
        assertTrue(EngineErrors.isUsageLimitErrorText("You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage"))
        assertTrue(EngineErrors.isUsageLimitErrorText("Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 40m27s."))
        assertTrue(EngineErrors.isUsageLimitErrorText("agent executor error: generating and executing: Error 429, Message: You exceeded your current quota, Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:40s]]"))
        assertFalse(EngineErrors.isUsageLimitErrorText("I checked the logs and the run failed because the account had hit your usage limit yesterday."))
        assertFalse(EngineErrors.isUsageLimitErrorText("The previous run hit Google quota limits and printed this exact warning line: \"Individual quota reached. Please upgrade your subscription.\""))
    }

    /** Antigravity losing the connection to Google before the model answered is retried; Google's own refusal, with a status, is not. */
    @Test fun aDroppedAntigravityConnectionIsRetried() {
        val dropped = "agent executor error: generating and executing: request failed: Post \"https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse\": write tcp 198.18.0.1:51987->198.18.14.125:443: write: broken pipe"
        assertTrue(EngineErrors.isRetryableApiErrorText(dropped))
        assertTrue(EngineErrors.isDroppedConnectionErrorText("  $dropped"))
        assertTrue(EngineErrors.retryableEngineErrorPrefixes.contains(EngineErrors.droppedConnectionErrorPrefix))
        assertFalse(EngineErrors.isRetryableApiErrorText("agent executor error: generating and executing: Error 400, Message: API key not valid."))
        assertFalse(EngineErrors.isDroppedConnectionErrorText("The run failed with \"$dropped\"."))
        assertFalse(EngineErrors.isDroppedConnectionErrorText(null))
    }

    /** Antigravity's own sentence for a request to Google that failed (a user's session, 2026-12-16) is retried, as its own kind. */
    @Test fun antigravitysNetworkIssueIsRetried() {
        val issue = "There was a network issue connecting to the server, please try again."
        assertTrue(EngineErrors.isRetryableApiErrorText(issue))
        assertTrue(EngineErrors.isNetworkIssueErrorText("  $issue"))
        assertFalse(EngineErrors.isDroppedConnectionErrorText(issue))
        assertTrue(EngineErrors.retryableEngineErrorPrefixes.contains(EngineErrors.networkIssueErrorPrefix))
        val googleCheck = "Antigravity could not check its Google sign-in: agy could not reach Google (a network error)."
        assertTrue(EngineErrors.isRetryableApiErrorText(googleCheck))
        assertTrue(EngineErrors.isNetworkIssueErrorText(googleCheck))
        assertFalse(EngineErrors.isDroppedConnectionErrorText(googleCheck))
        assertFalse(EngineErrors.isRetryableApiErrorText("agy said \"$issue\" twice."))
        assertFalse(EngineErrors.isNetworkIssueErrorText(null))
    }

    /** Antigravity exiting abnormally mid-turn or during ACP handshake is retried (production 2026-12-18). */
    @Test fun antigravityAbnormalExitIsRetried() {
        for (exited in listOf(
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
        )) {
            assertTrue(EngineErrors.isRetryableApiErrorText(exited))
            assertTrue(EngineErrors.isAntigravityExitedErrorText("  $exited"))
        }
        assertTrue(EngineErrors.retryableEngineErrorPrefixes.containsAll(EngineErrors.antigravityExitedErrorPrefixes))
        assertFalse(EngineErrors.isAntigravityExitedErrorText("failed to start Antigravity: Antigravity CLI (\"agy\") not found"))
        assertFalse(EngineErrors.isRetryableApiErrorText("failed to start Antigravity: Antigravity CLI (\"agy\") not found"))
        assertFalse(EngineErrors.isAntigravityExitedErrorText("Antigravity requires a newer Orbit runner; update this runner first"))
        assertFalse(EngineErrors.isAntigravityExitedErrorText(null))
    }

    /** Runner filesystem error while inspecting the checkout's .agents or project MCP configuration is retried (production 2026-12-18). */
    @Test fun checkoutInspectionErrorIsRetried() {
        val inspectErr = "cannot safely inspect the checkout's .agents configuration: inspect \"/home/orbit/orbit/.git\": stat /home/orbit/orbit/.git: input/output error"
        assertTrue(EngineErrors.isRetryableApiErrorText(inspectErr))
        assertTrue(EngineErrors.isCheckoutInspectErrorText("  $inspectErr"))
        assertTrue(EngineErrors.retryableEngineErrorPrefixes.contains(EngineErrors.checkoutInspectErrorPrefix))
        assertFalse(EngineErrors.isRetryableApiErrorText("refusing to start Antigravity: the checkout's /repo/.agents/hooks.json may run commands outside Orbit's permission policy"))
        assertFalse(EngineErrors.isCheckoutInspectErrorText(null))
    }

    /** Antigravity refusing a model and effort Google's model list briefly left out is retried (production 2026-12-09). */
    @Test fun anAntigravityRefusedEffortIsRetried() {
        val refused = "invalid model selection (--model \"gemini-4-neon\" --effort \"high\"): --effort is not supported for model \"gemini-4-neon\""
        assertTrue(EngineErrors.isRetryableApiErrorText(refused))
        assertFalse(EngineErrors.isRetryableApiErrorText("The run failed with \"$refused\"."))
    }

    /** Antigravity giving up after the model's reply failed to generate (owner, 2026-12-13) is retried. */
    @Test fun anAntigravityGenerationFailureIsRetried() {
        val error = "agent executor error: generating and executing: A response attempt was discarded due to a generation error Output retries exhausted after 4 attempts"
        assertTrue(EngineErrors.isRetryableApiErrorText(error))
        assertFalse(EngineErrors.isRetryableApiErrorText("The run failed with \"$error\"."))
    }

    @Test fun autoRetryRowsAreTitledAsTheCardIs() {
        assertEquals("Provider unavailable", EngineErrors.autoRetryTitle(false, "API Error: 529"))
        assertEquals("Connection dropped", EngineErrors.autoRetryTitle(false, "agent executor error: generating and executing: request failed: Post \"https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse\": write tcp 198.18.0.1:51987->198.18.14.125:443: write: broken pipe"))
        assertEquals("Can’t reach Google", EngineErrors.autoRetryTitle(false, "There was a network issue connecting to the server, please try again."))
        assertEquals("Antigravity exited unexpectedly", EngineErrors.autoRetryTitle(false, "Antigravity exited with code 2 before finishing the turn"))
        assertEquals("Couldn’t read the checkout", EngineErrors.autoRetryTitle(false, "cannot safely inspect the checkout's .agents configuration: input/output error"))
        assertEquals("5-hour limit reached", EngineErrors.autoRetryTitle(true, "You've hit your session limit · resets 6:20pm (Europe/Berlin)"))
        assertEquals("5-hour limit reached", EngineErrors.autoRetryTitle(true, "You've hit your 5-hour limit · resets 1:30pm (America/Los_Angeles)"))
        assertEquals("Weekly limit reached", EngineErrors.autoRetryTitle(true, "You've hit your weekly limit · resets 1pm (UTC)"))
        assertEquals("Usage limit reached", EngineErrors.autoRetryTitle(true, "You've hit your usage limit."))
    }

    @Test fun failureFollowsAnsweredMessageDetectsPreInboxFollowUpFailuresOnly() {
        val preInbox = listOf(
            RunEvent("user", 1, buildJsonObject { put("text", "Summarize the rules.") }),
            RunEvent("assistant", 2, buildJsonObject { put("text", "Here are the rules.") }),
            RunEvent("turn_end", 3, buildJsonObject { put("subtype", "completed") }),
            RunEvent("error", 4, buildJsonObject {
                put("message", "cannot safely inspect the checkout's .agents configuration: input/output error")
            }),
        )
        assertTrue(EngineErrors.failureFollowsAnsweredMessage(preInbox))

        val midTurn = listOf(
            RunEvent("user", 1, buildJsonObject { put("text", "Check the borders.") }),
            RunEvent("assistant", 2, buildJsonObject { put("text", "Locating the section.") }),
            RunEvent("error", 3, buildJsonObject {
                put("message", "Antigravity exited with code 2 before finishing the turn")
            }),
            RunEvent("turn_end", 4, buildJsonObject { put("subtype", "error") }),
        )
        assertFalse(EngineErrors.failureFollowsAnsweredMessage(midTurn))
    }
}
