import Foundation

/// Failures a runtime reports as ordinary assistant text, and what may be done about them.
///
/// A spent quota, an overloaded provider and a content-filtered request all arrive as a plain
/// `assistant` message with a `success` result — nothing upstream marks the turn as failed — so a
/// transcript that renders them verbatim shows the agent apparently answering "API Error: 529".
/// Telling them apart is what lets the reply become an error line (an error to read) or an
/// auto-retry card (a pause that fixes itself).
///
/// Keep in sync with `isApiErrorText` / `isRetryableApiErrorText` / `isUsageLimitErrorText` in
/// @orbit/shared (src/shared/src/events.ts) and the retry timing in src/shared/src/retry.ts — the
/// card promises what the server's sweeper will actually do, so the two must agree. The constants
/// below are read back out of events.ts by `EngineErrorsParityTests`, which is what keeps that
/// "keep in sync" from being a wish — which is also why they are internal rather than private.
public enum EngineErrors {

    /// Does this text carry an API error (content filtering, a 4xx/5xx)? Keys on the stable
    /// `API Error:` prefix Claude Code uses. Heuristic, intentionally narrow.
    public static func isApiErrorText(_ text: String?) -> Bool {
        guard let text else { return false }
        return text.drop(while: { $0.isWhitespace }).hasPrefix("API Error")
    }

    /// HTTP statuses an `API Error:` line may carry that describe the *provider*, not this request:
    /// 529 is Anthropic's "overloaded", 500/502/503/504 the generic upstream failures, 408/429 mean
    /// the call was early rather than wrong. Every one succeeds on a plain re-send once the far side
    /// recovers. Deliberately absent: 400 (context overflow / content filtering), 401/403 and 404 —
    /// facts about the request that a re-send reproduces exactly.
    static let retryableStatuses: Set<Int> = [408, 429, 500, 502, 503, 504, 529]

    /// Transport-level phrasings that carry no status code — the call never reached a response to
    /// have one. Only wording actually observed is listed: a missing entry costs a manual retry,
    /// a guessed one costs a silent retry loop.
    static let retryableMarkers = [
        "mid-response", "mid-stream",     // the stream died between request and reply
        "connection error", "timed out", "timeout",
        "internal server error",          // a 500 in prose, when there was no response to read a status off
        "overloaded",                     // likewise a 529
        "empty or malformed response",    // the runtime's non-streaming retry of a dead stream failed too
    ]

    /// A status arrives in two shapes, tried in this order: the raw dump the runtime prints when it
    /// has a response to read one off ("API Error: 429 …"), and its friendlier wrapper for a request
    /// the API turned away, which puts the status in parentheses after prose ("API Error: Request
    /// rejected (429) · This request would exceed your account's rate limit. Please try again
    /// later."). The wrapper needs its own pattern: none of the codeless markers appear in that
    /// sentence, so without it a rate limit reads as an error we cannot place.
    static let statusPatterns = [
        "^\\s*api error:?\\s*(\\d{3})\\b",
        "^\\s*api error:?\\s*request rejected \\((\\d{3})\\)",
    ].compactMap { try? NSRegularExpression(pattern: $0) }

    /// The same transient failure in a runtime's own words, with no `API Error` prefix to key on —
    /// Codex reports what it gives up on as the turn's error (an `error` event) and words it itself.
    /// Matched at the start of the text: the runtime's sentence is the whole message, and a reply
    /// that merely mentions one is not one.
    static let retryableEngineErrorPrefixes = [
        "selected model is at capacity",  // Codex's serverOverloaded: OpenAI shedding load on one model
        // Codex's rate-limit retry budget: "exceeded retry limit, last status: 429 Too Many Requests".
        "exceeded retry limit, last status: 429 too many requests",
        // Antigravity losing the connection to Google before the model answered (droppedConnectionErrorPrefix).
        "agent executor error: generating and executing: request failed: ",
        // Antigravity giving up a turn after the model's reply failed to generate on every attempt.
        "agent executor error: generating and executing: a response attempt was discarded due to a generation error",
        // Antigravity refusing to start on a model and effort Google's model list briefly did not offer.
        "invalid model selection (",
        // Antigravity's own sentence for a request to Google that failed (networkIssueErrorPrefix).
        "there was a network issue connecting to the server",
        // Antigravity unable to reach Google to verify its saved Google sign-in (googleSignInUnreachableErrorPrefix).
        "antigravity could not check its google sign-in: ",
        // Antigravity exiting abnormally mid-turn or during ACP startup handshake (antigravityExitedErrorPrefixes).
        "antigravity exited ",
        "antigravity signal: ",
        "failed to start antigravity: initialize agy acp: ",
        "failed to start antigravity: authenticate agy acp: ",
        "failed to start antigravity: session/new: ",
        "failed to start antigravity: session/resume: ",
        "failed to start antigravity: session/set_mode(",
        "failed to start antigravity: session/set_model: ",
        "failed to start antigravity: agy acp returned no sessionid",
        "failed to start antigravity: prepare the private gemini directory: ",
        "failed to start antigravity: remove legacy approval hook: ",
        "failed to start antigravity: remove the approval hook a mode that asked left behind: ",
        "send prompt to antigravity: ",
        // Runner filesystem error while inspecting the checkout before starting (checkoutInspectErrorPrefix).
        "cannot safely inspect ",
    ]

    /// Antigravity's wrapper around a model request whose connection broke before Google answered
    /// (web `DROPPED_CONNECTION_ERROR_PREFIX`): nothing ran, so it is retried, and the card says the
    /// connection dropped rather than that the provider's API could not answer.
    static let droppedConnectionErrorPrefix = "agent executor error: generating and executing: request failed: "

    /// Is this a request the runner's own connection dropped before the provider answered?
    static func isDroppedConnectionErrorText(_ text: String?) -> Bool {
        guard let text else { return false }
        return text.drop(while: { $0.isWhitespace }).lowercased().hasPrefix(droppedConnectionErrorPrefix)
    }

    /// Antigravity's other sentence for a request to Google that failed (web `NETWORK_ISSUE_ERROR_PREFIX`):
    /// "There was a network issue connecting to the server, please try again." Retried, and the card names the
    /// runner reaching Google — without the dropped connection's promise that nothing ran, which it doesn't make.
    static let networkIssueErrorPrefix = "there was a network issue connecting to the server"
    static let googleSignInUnreachableErrorPrefix = "antigravity could not check its google sign-in: "

    /// Is this Antigravity saying it could not reach Google's server?
    static func isNetworkIssueErrorText(_ text: String?) -> Bool {
        guard let text else { return false }
        let opening = text.drop(while: { $0.isWhitespace }).lowercased()
        return opening.hasPrefix(networkIssueErrorPrefix)
            || opening.hasPrefix(googleSignInUnreachableErrorPrefix)
    }

    /// Antigravity (`agy`) exiting abnormally mid-turn or during ACP startup handshake
    /// (web `ANTIGRAVITY_EXITED_ERROR_PREFIXES`).
    static let antigravityExitedErrorPrefixes = [
        "antigravity exited ",
        "antigravity signal: ",
        "failed to start antigravity: initialize agy acp: ",
        "failed to start antigravity: authenticate agy acp: ",
        "failed to start antigravity: session/new: ",
        "failed to start antigravity: session/resume: ",
        "failed to start antigravity: session/set_mode(",
        "failed to start antigravity: session/set_model: ",
        "failed to start antigravity: agy acp returned no sessionid",
        "failed to start antigravity: prepare the private gemini directory: ",
        "failed to start antigravity: remove legacy approval hook: ",
        "failed to start antigravity: remove the approval hook a mode that asked left behind: ",
        "send prompt to antigravity: ",
    ]

    /// Is this Antigravity exiting abnormally mid-turn or during ACP startup handshake?
    static func isAntigravityExitedErrorText(_ text: String?) -> Bool {
        guard let text else { return false }
        let opening = text.drop(while: { $0.isWhitespace }).lowercased()
        return antigravityExitedErrorPrefixes.contains { opening.hasPrefix($0) }
    }

    /// Runner filesystem error while inspecting the checkout's `.agents` or project MCP configuration
    /// before starting the engine (web `CHECKOUT_INSPECT_ERROR_PREFIX`).
    static let checkoutInspectErrorPrefix = "cannot safely inspect "

    /// Is this the runner failing to read the checkout's `.agents` or project MCP configuration?
    static func isCheckoutInspectErrorText(_ text: String?) -> Bool {
        guard let text else { return false }
        return text.drop(while: { $0.isWhitespace }).lowercased().hasPrefix(checkoutInspectErrorPrefix)
    }

    /// Wording of a failure in the *connection* to the API rather than a credential it rejected:
    /// Cloudflare's block page at the edge, and a socket the request died on. Claude Code wraps both
    /// in "Failed to authenticate", so without one the failure reads as a sign-in and the session is
    /// moved off an account whose credentials are intact. Every marker of a group must appear.
    static let edgeBlockMarkers = ["attention required", "cloudflare"]
    static let connectionDroppedMarkers = ["econnreset"]
    /// A provider's gateway that timed out on its own upstream and passed Go's transport error on under a 406 (DashScope).
    static let connectionTimedOutMarkers = ["read: connection timed out"]

    static let connectionFailureMarkers = [edgeBlockMarkers, connectionDroppedMarkers, connectionTimedOutMarkers]

    /// The connection's answer, not the request's: it clears on its own, so the text is retried
    /// rather than handed to a human as a sign-in. Anchored at the start, like the other
    /// classifications: a reply that merely quotes one is an ordinary reply. Mirrors
    /// `isConnectionFailureText` in @orbit/shared and the runner's `isConnectionFailure`.
    public static func isConnectionFailureText(_ text: String?) -> Bool {
        guard let text else { return false }
        let opening = text.drop(while: { $0.isWhitespace }).lowercased()
        guard opening.hasPrefix("failed to authenticate") || opening.hasPrefix("api error") else { return false }
        return connectionFailureMarkers.contains { markers in markers.allSatisfy { opening.contains($0) } }
    }

    /// Is this the transient kind — the provider briefly unable to answer, rather than anything
    /// about the message? Such a failure says nothing about the work, which is what makes it safe to
    /// re-send on the user's behalf. Default is NOT retryable: guessing wrong means an automatic
    /// loop re-sending into a wall.
    public static func isRetryableApiErrorText(_ text: String?) -> Bool {
        guard let text else { return false }
        let opening = text.drop(while: { $0.isWhitespace }).lowercased()
        if retryableEngineErrorPrefixes.contains(where: { opening.hasPrefix($0) }) { return true }
        // A failure of the connection is the one 403 a re-send does fix; a credential 403 below
        // stays non-retryable.
        if isConnectionFailureText(text) { return true }
        guard isApiErrorText(text) else { return false }
        let lower = text.lowercased()
        // The status, when there is one, is authoritative: a 400 whose message happens to contain
        // the word "timeout" is still a 400.
        if let status = statusPatterns.lazy.compactMap({ re -> Int? in
            let range = NSRange(lower.startIndex..., in: lower)
            guard let m = re.firstMatch(in: lower, range: range), m.numberOfRanges > 1,
                  let r = Range(m.range(at: 1), in: lower) else { return nil }
            return Int(lower[r])
        }).first {
            return retryableStatuses.contains(status)
        }
        return retryableMarkers.contains { lower.contains($0) }
    }

    /// Wording, in the provider's own words, marking a run killed by an exhausted account quota.
    /// Only messages observed in the wild are listed — add one when a new runtime's shows up rather
    /// than guessing at its phrasing.
    static let usageLimitMarkers = [
        "hit your usage limit",     // Codex app-server
        "hit your session limit",   // Claude Code, rolling 5-hour window
        "hit your 5-hour limit",    // Claude Code 2.1.312+, the same window renamed
        "hit your weekly limit",    // Claude Code, 7-day window
        "limit · resets",           // Claude Code, one model's own limit ("hit your Fable limit · resets …")
        "individual quota reached", // Antigravity CLI (agy), Google-account individual quota
        "agent executor error: generating and executing: error 429, message: you exceeded your current quota", // Antigravity CLI (agy), Gemini API-key 429
    ]

    /// How far in the quota sentence may begin. Every phrasing leads with "You've " and nothing
    /// else, so this is an allowance for a variant lead-in, not a search window: past it the marker
    /// is the model *quoting* a quota error, and rendering that reply as the provider refusing to
    /// answer replaces it with a card saying the opposite of what it says.
    static let usageLimitMaxOffset = 40

    /// The model a usage limit is about ("Fable"), or nil when it is about the account as a whole —
    /// web's `quotaLimitModel` (`@orbit/shared` events.ts). Another model still runs, so the card
    /// says so and arms nothing for the reset.
    public static func quotaLimitModel(_ text: String?) -> String? {
        guard let text, isUsageLimitErrorText(text) else { return nil }
        guard let m = text.range(of: "hit your (.{1,30}?) limit · resets", options: [.regularExpression, .caseInsensitive])
        else { return nil }
        let name = text[m].dropFirst("hit your ".count).dropLast(" limit · resets".count)
            .trimmingCharacters(in: .whitespaces)
        if name.isEmpty || ["usage", "session", "5-hour", "weekly"].contains(name.lowercased()) { return nil }
        return name
    }

    /// Was this run killed by the account's quota running out? The reply must *open* with the
    /// provider's sentence, not merely contain it.
    public static func isUsageLimitErrorText(_ text: String?) -> Bool {
        guard let text else { return false }
        let lower = text.drop(while: { $0.isWhitespace }).lowercased()
        return usageLimitMarkers.contains { marker in
            guard let r = lower.range(of: marker) else { return false }
            return lower.distance(from: lower.startIndex, to: r.lowerBound) <= usageLimitMaxOffset
        }
    }

    /// How long to wait before re-sending a message a transient provider error killed, indexed by
    /// attempts already spent. Seconds, not the quota's minutes: an overloaded API is usually back
    /// within one, and a failure the user is watching should not sit visibly idle longer than the
    /// thing it waits on. The length is also the cap.
    private static let apiErrorBackoff: [TimeInterval] = [30, 2 * 60, 5 * 60]

    /// How many auto-retries a transient provider error gets before it is handed back.
    public static var maxApiErrorRetries: Int { apiErrorBackoff.count }

    /// When a re-send after a transient provider error would fire, or nil once the attempts are
    /// spent. The jitter is the same precaution the server takes: an overload is a fact about the
    /// provider, so every session that hit it comes due at once, and releasing them in lockstep
    /// reproduces it.
    public static func apiErrorRetryAt(attempts: Int, now: Date,
                                       rand: () -> Double = { .random(in: 0..<1) }) -> Date? {
        guard attempts >= 0, attempts < apiErrorBackoff.count else { return nil }
        let step = apiErrorBackoff[attempts]
        return now.addingTimeInterval(step + (rand() * step * 0.25).rounded(.down))
    }

    /// Claude Code's own rendering of when the quota comes back:
    ///   "You've hit your session limit · resets 6:20pm (Europe/Berlin)"
    ///   "You've hit your weekly limit · resets Aug 3, 1pm (Europe/Berlin)"
    /// The date appears only when the reset is not today; the parenthesised zone is an IANA name.
    private static let resetsAt = try? NSRegularExpression(
        pattern: "resets\\s+(?:([A-Za-z]{3})[a-z]*\\.?\\s+(\\d{1,2}),\\s*)?(\\d{1,2})(?::(\\d{2}))?\\s*([ap])\\.?m\\.?\\s*\\(([^)]+)\\)",
        options: [.caseInsensitive])

    /// Antigravity CLI's relative wait ("Resets in 40m27s.", "Resets in 1d 2h 30m.").
    private static let resetsIn = try? NSRegularExpression(
        pattern: "\\bresets\\s+in\\s+((?:\\d+(?:\\.\\d+)?\\s*[dhms]\\s*)+)(?:[^a-zA-Z]|$)",
        options: [.caseInsensitive])
    private static let durationPart = try? NSRegularExpression(
        pattern: "(\\d+(?:\\.\\d+)?)\\s*([dhms])",
        options: [.caseInsensitive])
    /// Google RPC RetryInfo delay in agy's API-key 429 error ("retryDelay:40s").
    private static let retryDelaySeconds = try? NSRegularExpression(
        pattern: "\\bretryDelay:(\\d+(?:\\.\\d+)?)s\\b",
        options: [.caseInsensitive])

    private static let months = ["jan", "feb", "mar", "apr", "may", "jun",
                                 "jul", "aug", "sep", "oct", "nov", "dec"]

    private static func parseRelativeQuotaResetSeconds(_ text: String) -> TimeInterval? {
        let range = NSRange(text.startIndex..., in: text)
        if let re = resetsIn, let partRe = durationPart,
           let m = re.firstMatch(in: text, range: range),
           let r = Range(m.range(at: 1), in: text) {
            let chunk = String(text[r])
            let chunkRange = NSRange(chunk.startIndex..., in: chunk)
            var total: Double = 0
            for part in partRe.matches(in: chunk, range: chunkRange) {
                guard let vr = Range(part.range(at: 1), in: chunk),
                      let ur = Range(part.range(at: 2), in: chunk),
                      let val = Double(chunk[vr]) else { return nil }
                switch chunk[ur].lowercased() {
                case "d": total += val * 86_400
                case "h": total += val * 3_600
                case "m": total += val * 60
                case "s": total += val
                default: break
                }
            }
            return total > 0 ? total : nil
        }
        if let re = retryDelaySeconds,
           let m = re.firstMatch(in: text, range: range),
           let r = Range(m.range(at: 1), in: text),
           let seconds = Double(text[r]), seconds > 0 {
            return seconds
        }
        return nil
    }

    /// When the quota comes back, read out of the runtime's own message. Nil when the text carries
    /// no parsable reset time — including every Codex phrasing, which names no time zone
    /// ("try again at Aug 9th, 2026 1:26 PM") and so cannot be pinned to an instant.
    ///
    /// This is the *fallback* source, used to re-derive the moment a re-armed retry should fire.
    /// The authoritative one is the server's own armed `retryAt`; this exists because cancelling
    /// drops the server's copy, so putting the switch back needs the instant computed again.
    ///
    /// The runtime omits the date when the reset is today, so a bare time already past in its zone
    /// means tomorrow. A dated one already past means next year (the year is never printed).
    public static func parseQuotaResetAt(_ text: String?, now: Date) -> Date? {
        guard let text else { return nil }
        guard let re = resetsAt,
              let m = re.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else {
            if let seconds = parseRelativeQuotaResetSeconds(text) {
                return now.addingTimeInterval(seconds)
            }
            return nil
        }
        func group(_ i: Int) -> String? {
            guard let r = Range(m.range(at: i), in: text) else { return nil }
            return String(text[r])
        }
        guard let hourStr = group(3), let meridiem = group(5), let zoneName = group(6),
              let zone = TimeZone(identifier: zoneName),   // unknown IANA zone: no guessing
              let hour12 = Int(hourStr), (1...12).contains(hour12) else { return nil }
        let hour = (hour12 % 12) + (meridiem.lowercased() == "p" ? 12 : 0)
        let minute = group(4).flatMap { Int($0) } ?? 0
        guard minute <= 59 else { return nil }

        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = zone
        func at(year: Int, month: Int, day: Int) -> Date? {
            cal.date(from: DateComponents(year: year, month: month, day: day,
                                          hour: hour, minute: minute, second: 0))
        }
        if let monName = group(1), let dayStr = group(2), let day = Int(dayStr) {
            guard let month = months.firstIndex(of: monName.lowercased()) else { return nil }
            let year = cal.component(.year, from: now)
            guard let dated = at(year: year, month: month + 1, day: day) else { return nil }
            // A printed date that already passed is next year's — the runtime never prints one.
            return dated >= now ? dated : at(year: year + 1, month: month + 1, day: day)
        }
        let today = cal.dateComponents([.year, .month, .day], from: now)
        guard let y = today.year, let mo = today.month, let d = today.day,
              let bare = at(year: y, month: mo, day: d) else { return nil }
        return bare > now ? bare : cal.date(byAdding: .day, value: 1, to: bare)
    }
}
