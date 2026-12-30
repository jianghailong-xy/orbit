import Foundation

/// A failed turn whose message never received a durable `user` echo from the runner — rendered as
/// Orbit's existing amber `Not delivered` + `Put back in the composer` bubble using the failed
/// turn's original `displayPrompt` and attachments from `GET /sessions/:id/retry-message`.
public enum UndeliveredRetry {
    /// Stable item id for the synthetic undelivered bubble; distinct from any server/optimistic id.
    public static let bubbleID = "undelivered-retry"

    /// Identity key for one failed pre-echo turn so `Put back in the composer` dismisses only that
    /// exact turn and never hides a subsequent failed turn.
    public static func dismissalKey(turnId: String?, displayPrompt: String,
                                    attachments: [TurnAttachment]) -> String {
        let tid = turnId.map(PublicID.storageKey) ?? ""
        let attIDs = attachments.map(\.id).joined(separator: ",")
        return "\(tid)|\(displayPrompt)|\(attIDs)"
    }

    /// The newest message the runner echoed that opened a turn: a steer joined one, so it opened none.
    public static func newestEcho(in state: TranscriptState) -> UserBubble? {
        for item in state.items.reversed() {
            if case .user(let b) = item, !b.pending, !b.undelivered, !b.steer { return b }
        }
        return nil
    }

    /// Whether the window itself says what a failed session failed on (web `failureIsOfNewestEcho`): its
    /// newest echoed turn is still open and the session's error is the one failure after it. Otherwise a
    /// later message may have failed before its echo, and only the server knows that message.
    public static func failureIsOfNewestEcho(in state: TranscriptState, error: String?) -> Bool {
        guard let echo = newestEcho(in: state),
              let at = state.items.lastIndex(where: {
                  if case .user(let b) = $0 { return b.id == echo.id }
                  return false
              }) else { return false }
        if let seq = echo.opensTurn?.seq ?? echo.seq, state.turnEnds.contains(where: { $0.seq > seq }) { return false }
        let said = error?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if said.isEmpty { return true }
        var failures: [String] = []
        for item in state.items[(at + 1)...] {
            switch item {
            case .error(_, let message, _), .authError(_, let message, _): failures.append(message)
            case .autoRetry(let notice): failures += Array(repeating: notice.message, count: notice.times ?? 1)
            case .orbitModelsStop(let notice): failures.append(notice.message)
            default: break
            }
        }
        return failures.count == 1 && failures[0].trimmingCharacters(in: .whitespacesAndNewlines) == said
    }

    /// Whether `turnId`, the turn the server would re-send, was sent after a turn that never wrote its
    /// end (its runner went away) and was lost before its own echo: the newest echo is another turn's.
    public static func followsCrashedTurn(in state: TranscriptState, turnId: String?) -> Bool {
        guard let key = turnId.map(PublicID.storageKey),
              let newest = newestEcho(in: state)?.turnId.map(PublicID.storageKey), newest != key,
              state.agentTurnId.map(PublicID.storageKey) != key else { return false }
        return !state.items.contains {
            if case .user(let b) = $0 { return b.turnId.map(PublicID.storageKey) == key }
            return false
        }
    }

    /// The accepted head that is the failed message itself: the server lists a failed turn no runner
    /// echoed as `accepted`. Matched by turn id, or as the opening when no turn was made for it (it is
    /// then listed under an id of its own). Nil when another accepted turn stands beside it: that one
    /// supersedes the failure.
    public static func failedPlaceholder(in state: TranscriptState, retryMessage: RetryMessage?) -> UserBubble? {
        guard let retryMessage, state.accepted.count == 1, let head = state.accepted.first else { return nil }
        if let turnId = retryMessage.turnId {
            return head.turnId.map(PublicID.storageKey) == PublicID.storageKey(turnId) ? head : nil
        }
        return head.opening ? head : nil
    }

    /// Build the undelivered bubble to render above a pre-echo failure card, or nil when nothing
    /// qualifies (running/queued session, retry already in flight, echo already landed, or buried
    /// turn outside the loaded tail window).
    public static func bubble(status: RunStatus,
                              sourceState: String?,
                              numTurns: Int?,
                              state: TranscriptState,
                              retryMessage: RetryMessage?,
                              sending: Bool = false,
                              retryInFlight: Bool = false,
                              dismissedKey: String? = nil) -> UserBubble? {
        guard status == .failed || sourceState == SessionRunStart.refusedState else { return nil }
        guard !sending, !retryInFlight else { return nil }
        guard state.accepted.isEmpty || failedPlaceholder(in: state, retryMessage: retryMessage) != nil
        else { return nil }
        if state.items.contains(where: {
            if case .user(let b) = $0 { return b.pending && !b.undelivered }
            return false
        }) {
            return nil
        }
        if state.queued.contains(where: { !$0.undelivered && !$0.receipt }) {
            return nil
        }
        guard let retryMessage, retryMessage.nothingToResend != true else { return nil }
        let prompt = retryMessage.effectiveDisplayPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let attachments = retryMessage.attachments ?? []
        guard !prompt.isEmpty || !attachments.isEmpty else { return nil }
        guard !CoordinatorContextActions.isHandoffPrompt(prompt) else { return nil }
        let key = dismissalKey(turnId: retryMessage.turnId, displayPrompt: prompt, attachments: attachments)
        guard dismissedKey != key else { return nil }

        let retryTurnKey = retryMessage.turnId.map { PublicID.storageKey($0) }
        var echoedUsers: [UserBubble] = []
        for item in state.items {
            if case .user(let b) = item {
                echoedUsers.append(b)
                if let retryTurnKey, let turnId = b.turnId, PublicID.storageKey(turnId) == retryTurnKey {
                    return nil
                }
            }
        }
        if let retryTurnKey, state.queued.contains(where: {
            $0.turnId.map(PublicID.storageKey) == retryTurnKey
        }) {
            return nil
        }

        let isPreEchoOpening = echoedUsers.isEmpty && !state.hasMoreOlder && (numTurns ?? 0) == 0
        let isPreInboxFollowUp = retryTurnKey != nil
            && state.agentTurnId.map(PublicID.storageKey) != retryTurnKey
            && (state.latestUserTurnEnded || state.failureFollowsAnsweredMessage
                || followsCrashedTurn(in: state, turnId: retryMessage.turnId))
        guard isPreEchoOpening || isPreInboxFollowUp else { return nil }

        let candidate = UserBubble(id: bubbleID,
                                   text: prompt,
                                   attachments: attachments,
                                   turnId: retryMessage.turnId,
                                   pending: false,
                                   queued: false,
                                   undelivered: true,
                                   delivery: "failed",
                                   sessionMessage: retryMessage.sessionMessage)
        if candidate.sessionMessage == nil && !SteerDelivery.isReadersOwn(candidate) {
            return nil
        }
        return candidate
    }

    /// Index in `state.items` where the undelivered bubble belongs so it sits directly above the
    /// failure card it belongs to (turn-1 `AutoRetryCard` / `AuthErrorCard` / repair card, or a
    /// trailing follow-up failure card after the prior turn's reply).
    public static func insertionIndex(in state: TranscriptState) -> Int {
        let hasSettledUser = state.items.contains {
            if case .user(let b) = $0 { return !b.pending }
            return false
        }
        if !hasSettledUser {
            return state.items.firstIndex { isFailureCard($0) } ?? state.items.endIndex
        }
        var index = state.items.endIndex
        while index > 0 && isFailureCard(state.items[index - 1]) {
            index -= 1
        }
        return index
    }

    private static func isFailureCard(_ item: TranscriptItem) -> Bool {
        switch item {
        case .autoRetry, .authError, .error, .orbitModelsStop:
            return true
        default:
            return false
        }
    }
}
