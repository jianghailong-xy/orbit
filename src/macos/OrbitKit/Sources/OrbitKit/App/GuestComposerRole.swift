import Foundation

// The guest role of the composer (project 3504qZwKVUy7ccEQYo3HR, decisions D1–D5 of 2026-11-19): the
// tools for saying what you want are the owner's — ✦ Optimize, reply-to quote, ↑ recall of the guest's
// own messages, queue/steer/cancel of the guest's own queued message — and the controls that set
// limits (mode, model, effort, account, shell, `/` commands, Stop, meters) are never drawn. One
// read-only line says whose agent it is, its permission mode in words, and who approves. Everything
// here is the web's (src/web/src/pages/GuestSessionPage.tsx, `SessionComposer` with `role="guest"`,
// PromptOptimizer.tsx's guest target), in the web's words.

/// The guest composer's words and the rules that decide them.
public enum GuestComposerRole {
    // MARK: D3 — the read-only limits line

    /// The permission mode in words (web `GUEST_MODE_WORDS`).
    public static let modeWords: [String: String] = [
        "default": "Default",
        "plan": "Plan",
        "acceptEdits": "Accept edits",
        "auto": "Auto",
        "dontAsk": "Don\u{2019}t ask",
        "bypassPermissions": "Bypass",
    ]

    /// "<Owner>'s agent · <mode word> · <Owner> approves risky steps" (web `guestLimitsLine`). An unknown
    /// mode is shown as the server spelled it; no mode leaves its word out. No model, account or cost.
    public static func limitsLine(owner: String, permissionMode: String?) -> String {
        var parts = ["\(owner)\u{2019}s agent"]
        if let mode = permissionMode?.trimmingCharacters(in: .whitespacesAndNewlines), !mode.isEmpty {
            parts.append(modeWords[mode] ?? mode)
        }
        parts.append("\(owner) approves risky steps")
        return parts.joined(separator: " \u{00B7} ")
    }

    /// The mode the limits line names after a head was read: the head's own, or — a stream head that
    /// does not carry one — the last one known (the web keeps it the same way).
    public static func permissionMode(after head: GuestSessionState, known: String?) -> String? {
        head.permissionMode ?? known
    }

    // MARK: reply-to

    public static let reply = "Reply"
    public static let replyAccessibility = "Reply to message"
    public static let cancelReply = "Cancel reply"

    /// The single line above the box while a message is quoted (web `replyQuoteBanner`).
    public static func replyBanner(_ text: String) -> String {
        let compact = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        let preview = compact.count > 100 ? String(compact.prefix(99)) + "\u{2026}" : compact
        return "Replying to: \"\(preview)\""
    }

    /// The quoted message as a Markdown blockquote ahead of the guest's reply (web `formatQuotedMessage`).
    public static func quoted(_ quote: String, body: String) -> String {
        let lines = quote.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(separator: "\n", omittingEmptySubsequences: false)
            .map { "> \($0)" }
            .joined(separator: "\n")
        return body.isEmpty ? lines : "\(lines)\n\n\(body)"
    }

    /// The words a transcript row quotes, or nil for a row that offers no Reply: the guest quotes a
    /// person's message or the agent's finished reply as it is shown, never a card, a tool call, a
    /// reply still being written, or a message not delivered yet.
    public static func quote(of item: TranscriptItem) -> String? {
        let words: String
        switch item {
        case .user(let bubble):
            guard !bubble.pending, !bubble.queued else { return nil }
            words = SessionTranslation.shownUserText(bubble.text, bubble.translation, flipped: false)
        case .assistant(let bubble):
            guard bubble.streamingText.isEmpty else { return nil }
            words = SessionTranslation.shownReplyText(bubble.text, bubble.translation, flipped: false)
        default:
            return nil
        }
        let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    // MARK: ↑ recall of the guest's own messages

    /// What ↑ walks back through: only this guest's own earlier messages — the conversation's bubbles
    /// headed as the reader's, in the words they wrote, then what this device sent here — never the
    /// owner's or another guest's. Consecutive repeats count once (web `recallHistory`).
    public static func recallHistory(items: [TranscriptItem], sentHere: [String]) -> [String] {
        var out: [String] = []
        func append(_ raw: String) {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, out.last != trimmed else { return }
            out.append(trimmed)
        }
        for item in items {
            guard case .user(let bubble) = item,
                  bubble.externalSender?.source == ExternalSender.readerSource else { continue }
            append(SessionTranslation.shownUserText(bubble.text, bubble.translation, flipped: false))
        }
        for entry in sentHere { append(entry) }
        return out
    }

    /// What this device sent in one guest session, kept per account and session so ↑ reaches it after
    /// a relaunch (web `orbit.guestComposerHistory:<user>:<session>` in localStorage), newest last,
    /// at most `historyLimit`. Never the owner's composer history.
    public static let historyLimit = 100

    public static func historyKey(userID: String, sessionID: String) -> String {
        "orbit.guestComposerHistory:\(userID):\(sessionID)"
    }

    public static func loadHistory(_ defaults: UserDefaults, userID: String?, sessionID: String) -> [String] {
        guard let userID else { return [] }
        return defaults.stringArray(forKey: historyKey(userID: userID, sessionID: sessionID)) ?? []
    }

    public static func pushHistory(_ defaults: UserDefaults, userID: String?, sessionID: String, entry: String) {
        guard let userID else { return }
        let trimmed = entry.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        var list = loadHistory(defaults, userID: userID, sessionID: sessionID)
        guard list.last != trimmed else { return }
        list.append(trimmed)
        if list.count > historyLimit { list.removeFirst(list.count - historyLimit) }
        defaults.set(list, forKey: historyKey(userID: userID, sessionID: sessionID))
    }

    // MARK: queue / steer

    /// Whether a message sent now goes into the turn running now, with Queue offered beside Send (web
    /// `queueOffered` / `defaultSendIntent: CURRENT_WORK`): the session is live and its agent working.
    public static func sendsIntoRunningTurn(_ state: GuestSessionState) -> Bool {
        guard state.live, !state.completed else { return false }
        if let phase = state.phase { return phase == .running }
        return state.resolvedRunState == .running
    }

    public static let sendIntoTurn = "Add to current work"
    public static let queue = "Queue"
    public static let queueHelp = "Queue it for the next turn"
    public static let steer = "Steer"
    public static let steerHelp = "Send it into the turn running now"

    /// The line under the composer when a Steer could not join the running turn (web `steerQueued`).
    public static func steerRefusal(_ error: Error) -> String {
        if APIClient.refusalCode(error) == "CURRENT_WORK_UNAVAILABLE" {
            return APIClient.refusalString(error, "reason") == "STEER_UNSUPPORTED"
                ? "This agent can\u{2019}t take a message mid-turn. It stays queued for the next turn."
                : "The turn is over or being stopped. It stays queued for the next turn."
        }
        return "Couldn\u{2019}t send it into this turn \u{2014} \(APIClient.failureReason(error))."
    }

    // MARK: ✦ Optimize through the guest door

    /// How a guest's ✦ press ended in failure.
    public enum OptimizeFailure: Equatable, Sendable {
        /// 404: the invitation is gone (removed, left, Trash): the card closes and the page says so.
        case gone
        /// 429 `PROMPT_OPTIMIZER_DAILY_LIMIT`: the day's uses are spent; the server's sentence, if any.
        case limited(String?)
        /// Anything else: the owner's "Couldn't optimize this draft. Try again".
        case failed
    }

    public static let dailyLimitCode = "PROMPT_OPTIMIZER_DAILY_LIMIT"

    /// Read a refusal of `POST /guest-sessions/:id/prompt-optimizations` (web PromptOptimizer.tsx).
    public static func optimizeFailure(_ error: Error) -> OptimizeFailure {
        guard case APIError.http(let status, let body) = error else { return .failed }
        if status == 404 { return .gone }
        if status == 429 || APIClient.refusalCode(error) == dailyLimitCode {
            return .limited(ComposerLogic.serverMessage(body))
        }
        return .failed
    }
}

/// ↑/↓ through the guest's own earlier messages (web `histIdx` / `histDraft`): ↑ steps back from the
/// newest, saving what was being written; ↓ steps forward and, past the newest, puts that draft back.
/// Typing anything else leaves recall, so the next ↑ starts from the newest again.
public struct GuestComposerRecall: Equatable, Sendable {
    /// The entry shown, as an index into the history; nil when not recalling.
    public private(set) var index: Int?
    /// What the box held before the first ↑.
    public private(set) var saved = ""
    /// The text recall put in the box, to tell a recall from typing.
    private var shown: String?

    public init() {}

    /// ↑: the next older message, or nil when there is none (the key then does what it always does).
    public mutating func up(_ history: [String], current: String) -> String? {
        guard !history.isEmpty else { return nil }
        if index == nil { saved = current }
        let next = index.map { max(0, $0 - 1) } ?? history.count - 1
        index = next
        shown = history[next]
        return history[next]
    }

    /// ↓ while recalling: the next newer message, or the saved draft past the newest; nil when not recalling.
    public mutating func down(_ history: [String]) -> String? {
        guard let i = index else { return nil }
        if i < history.count - 1 {
            index = i + 1
            shown = history[i + 1]
            return history[i + 1]
        }
        let draft = saved
        reset()
        return draft
    }

    /// The box changed: unless it is what recall just put there, recall ends.
    public mutating func typed(_ text: String) {
        guard index != nil, text != shown else { return }
        reset()
    }

    public mutating func reset() {
        index = nil
        saved = ""
        shown = nil
    }
}
