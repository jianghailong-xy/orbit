import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Whether the composer can send, and whether the message will run now or queue. Queue-while-
/// running is allowed (the durable PENDING turn), so a send during a live turn is accepted and
/// queued rather than blocked.
public enum SendAvailability: Equatable, Sendable {
    case sendNow        // session parked/resumable → starts (or resumes) immediately
    case queue          // a turn is in flight, or the session is still queued → message queues
    case blocked        // nothing actionable
}

public enum ComposerLogic {
    /// Hard cap on a single prompt, in characters. An oversized message freezes SwiftUI's
    /// synchronous text layout, so the composer clamps input to this and the server rejects
    /// anything larger. Very large content belongs in an uploaded file, not a prompt.
    public static let maxPromptChars = 50_000

    /// The decision behind a task run whose model smart selection picked, while the composer still
    /// shows that model (docs/model-routing-design.md §9): it marks the model chip ✦ and opens its
    /// menu on why. A model changed here is this run's own, a session opened by hand has no route,
    /// and a run on an Agent without smart selection has one that was not applied — all three keep
    /// the chip as it always was (web parity: `smartRoute` in WorkspaceView.tsx). So does every run
    /// while the account's switch (`UserPreferences.smartModelSelection`) is off, the default.
    public static func smartRoute(taskID: String?, route: TaskRunRoute?, modelID: String,
                                  smartSelection: Bool) -> TaskRunRoute? {
        guard smartSelection, let taskID, !taskID.isEmpty, let route, route.applied,
              let level = route.level, !level.isEmpty, route.model == modelID else { return nil }
        return route
    }

    /// A short paragraph's sentences, each with its full stop — what an iOS menu shows as items of
    /// their own, since it cuts one item off at its third line.
    public static func sentences(_ text: String) -> [String] {
        let parts = text.components(separatedBy: ". ")
        return parts.enumerated().map { index, part in index < parts.count - 1 ? part + "." : part }
    }

    /// As `sentences`, with a sentence too long for an item's three lines on a phone also broken at its
    /// last comma: Cursor CLI's Auto note, whose "…no effort or context to set" ran into a fourth line.
    public static func clauses(_ text: String, maxCharacters: Int = 72) -> [String] {
        sentences(text).flatMap { sentence -> [String] in
            guard sentence.count > maxCharacters, let comma = sentence.range(of: ", ", options: .backwards) else {
                return [sentence]
            }
            return [String(sentence[..<comma.lowerBound]) + ",", String(sentence[comma.upperBound...])]
        }
    }

    /// A sentence as a Mac menu can show it — the lines of a paragraph, each its own item, since an
    /// NSMenu draws an item on one line however long. Breaks at spaces; a run with none (a long id,
    /// a CJK sentence, whose characters count double) breaks where it fills the line. Past
    /// `maxLines` the last line ends on `…`: the whole of it is in the task's Why.
    public static func menuLines(_ text: String, columns: Int = 64, maxLines: Int = 4) -> [String] {
        func width(_ c: Character) -> Int { (c.unicodeScalars.first?.value ?? 0) >= 0x1100 ? 2 : 1 }
        var lines: [String] = []
        var line = ""
        var used = 0
        for word in text.split(whereSeparator: { $0.isWhitespace }) {
            let w = word.reduce(0) { $0 + width($1) }
            if used > 0, used + 1 + w <= columns {
                line += " " + String(word)
                used += 1 + w
                continue
            }
            if used > 0 {
                lines.append(line)
                line = ""
                used = 0
            }
            for c in word {
                if used + width(c) > columns {
                    lines.append(line)
                    line = ""
                    used = 0
                }
                line.append(c)
                used += width(c)
            }
        }
        if !line.isEmpty { lines.append(line) }
        if lines.count > maxLines {
            lines = Array(lines.prefix(maxLines))
            lines[maxLines - 1] += "…"
        }
        return lines
    }

    /// Whether a Completed-session composer should explain that sending will return it to Open.
    /// A missing capability keeps the legacy optimistic presentation, but an explicit server
    /// denial is authoritative and must leave only the more useful blocked-reason copy visible.
    public static func showsCompletedResumeNotice(lifecycleState: SessionLifecycleState,
                                                   capabilities: SessionCapabilities?) -> Bool {
        lifecycleState == .completed && capabilities?.canResume != false
    }

    /// Map session status → send availability. Terminal statuses are `sendNow` because a send
    /// revives them via `--resume` (full context preserved).
    public static func availability(status: RunStatus) -> SendAvailability {
        switch status {
        case .awaitingInput, .interrupted: return .sendNow
        case .running, .pending: return .queue
        case .succeeded, .failed, .cancelled: return .sendNow
        // A status word this build does not know is never treated as running: send, and let the
        // server's capabilities and answer decide.
        case .unknown: return .sendNow
        }
    }

    /// Capability-aware send availability. A new server is authoritative about whether this
    /// exact session can accept another message; nil preserves the old status-only behavior.
    ///
    /// `canSend` is the umbrella and the ONLY gate: the server already folds "terminal but not
    /// resumable" into it (`canSend = !trashed && !ending && (!terminal || canResume)`), so a
    /// terminal session whose context is gone / whose runner is offline is blocked here too. The
    /// one case where `canSend` is true while `canResume` is false is NOT_TERMINAL — the server
    /// saying the session is *live*, i.e. that our terminal belief is the stale one. Blocking on
    /// that used to wedge the composer permanently: the stream latches terminal (a `turn_end`
    /// with status FAILED), the un-replayable live→terminal→live transitions never come back, and
    /// `reconcileStatus` only ever moves *toward* terminal — so nothing could clear the belief and
    /// every send was refused with "this session is still active". Web has no such latch (it
    /// dispatches straight off the fetched record — `sessionSendDispositionOf`), which is why the
    /// same session kept working there. Send normally instead; `shouldResume` already routes it to
    /// POST /turns, and the turn's own events re-sync the stream status.
    public static func availability(status: RunStatus,
                                    capabilities: SessionCapabilities?) -> SendAvailability {
        guard let capabilities else { return availability(status: status) }
        guard capabilities.canSend else { return .blocked }
        return availability(status: status)
    }

    /// True when a terminal-but-resumable session should be revived via POST /resume rather
    /// than POST /turns.
    public static func shouldResume(status: RunStatus, released: Bool? = nil) -> Bool {
        released ?? status.isTerminal
    }

    /// Server capability wins when present, but execution state still chooses the endpoint:
    /// terminal + resumable uses `/resume`; a live send always uses `/turns`.
    public static func shouldResume(status: RunStatus, released: Bool? = nil,
                                    capabilities: SessionCapabilities?) -> Bool {
        guard shouldResume(status: status, released: released) else { return false }
        guard let capabilities else { return true }
        return capabilities.canSend && capabilities.canResume
    }

    /// User-facing explanation for a send that capabilities prohibit. nil means it is safe to
    /// proceed (or no capability object was supplied, so the legacy status inference applies).
    /// Keyed on `canSend` for the same reason `availability` is: a NOT_TERMINAL denial is the
    /// server telling us the session is fine, not a reason to stop the user sending — and showing
    /// it as a standing banner made a recoverable disagreement look like a dead session.
    public static func blockedMessage(status: RunStatus, released: Bool? = nil,
                                      capabilities: SessionCapabilities?) -> String? {
        guard let capabilities, !capabilities.canSend else { return nil }
        // Resume-flavoured copy while the session looks terminal to us ("…cannot be resumed"),
        // send-flavoured while it looks live ("…cannot accept messages").
        if shouldResume(status: status, released: released) {
            return resumeBlockedMessage(reason: capabilities.resumeBlockedReason)
                ?? "This session cannot be resumed right now."
        }
        return sendBlockedMessage(reason: capabilities.resumeBlockedReason)
    }

    /// Detailed explanation for why an existing runner context cannot be resumed.
    public static func resumeBlockedMessage(reason: SessionResumeBlockedReason?) -> String? {
        switch reason {
        case .trashed:        return "Move this session to Open before resuming."
        case .ending:         return "This session is ending. Try again when it finishes."
        case .notTerminal:    return "This session is still active and does not need to be resumed."
        case .notStarted:     return "This session never started, so there is no context to resume."
        case .missingContext: return "The previous session context is no longer available."
        case .noRunner:       return "No runner is assigned to this session."
        case .runnerOffline:  return "The assigned runner is offline."
        case .unknown, .none: return nil
        }
    }

    /// Send-specific copy for a live row whose authoritative capability temporarily says no.
    public static func sendBlockedMessage(reason: SessionResumeBlockedReason?) -> String {
        switch reason {
        case .trashed:       return "Move this session to Open before sending a message."
        case .ending:        return "This session is ending and cannot accept messages right now."
        case .noRunner:      return "This session has no assigned runner and cannot accept messages."
        case .runnerOffline: return "The assigned runner is offline, so this session cannot accept messages."
        default:             return "This session cannot accept messages right now."
        }
    }

    /// Reconcile the stream-derived status with the server's REST status for the send decision.
    ///
    /// The SSE stream is authoritative for *live* transitions, but the *terminal* one
    /// (SUCCEEDED / CANCELLED / FAILED) is broadcast live-only — that event never lands
    /// in the replayed durable log, so a client that opens (or reconnects to) an already-ended
    /// session never learns it ended and keeps the last live status. POST /turns then 409s with
    /// "the session has ended" instead of reviving via POST /resume. The REST status IS
    /// authoritative for the lifecycle, so trust it when it says the session ended but the stream
    /// still looks live. Only upgrades *toward* terminal: a stale terminal snapshot must never
    /// override a freshly-live stream (e.g. right after a resume re-spawns the session).
    public static func reconcileStatus(stream: RunStatus, server: RunStatus?) -> RunStatus {
        guard let server, shouldResume(status: server), !shouldResume(status: stream) else {
            return stream
        }
        return server
    }

    /// True while the session is non-terminal (mirrors web's `!TERMINAL`): composer config
    /// edits (model / permission / effort) apply immediately via PATCH /config. Terminal-but-
    /// resumable sessions instead carry the local pick on the next resume.
    public static func isLive(status: RunStatus) -> Bool {
        !shouldResume(status: status)
    }

    /// Whether the composer's single primary button shows STOP (interrupt the turn) instead of SEND.
    /// A 1:1 port of web's `showStop`: there is something to stop — see `hasSomethingToStop` — *and*
    /// nothing staged to send (empty text, no attachments, not replying to a question), so the moment
    /// the user types a follow-up the button morphs back to Send and can still queue mid-turn.
    ///
    /// The stop check keys off the session's AUTHORITATIVE record (`session` — the live control-plane
    /// row the nav-bar title and the status glyph also read, web's `selectedSession ?? selected`),
    /// NOT the stream-derived reducer status: that never reliably reaches `.running` on a cold open of
    /// an already-running session (no durable "running" event is replayed — only `turn_end`/`status`
    /// transitions move it), so the button used to never appear there. `stream` is the fallback only
    /// when no session record is loaded yet (a fresh deep link), where nothing but its status is known.
    public static func showsInterrupt(session: Session?, stream: RunStatus,
                                      hasText: Bool, hasAttachments: Bool, replying: Bool) -> Bool {
        guard !hasText, !hasAttachments, !replying else { return false }
        return hasSomethingToStop(session: session, stream: stream)
    }

    /// The engine's guess at the next message (`TranscriptState.promptSuggestion`), if the composer
    /// offers it: as the grey line of an empty box, with Use (docs/prompt-suggestions-design.md §4.4).
    /// A port of web's `offeredPromptSuggestion` (src/web/src/lib/promptSuggestion.ts).
    ///
    /// Only into a box with nothing typed, staged or armed; with no card waiting on the reader (the
    /// card is what to answer); in a conversation that can take a message; and while no turn is in
    /// flight. That last one reads the AUTHORITATIVE record where it is loaded, as `showsInterrupt`
    /// does — `generating` included, for a turn the engine started on its own while parked — and the
    /// stream only until it is. Not after a run that failed either: its own card says what next.
    /// Nor while a message already sent waits in the tail (`heldTurns`: the accepted head or the
    /// queue): one held for a full runner leaves the session parked and lands no `user` event yet.
    public static func offeredPromptSuggestion(_ suggestion: String?, session: SessionRunState?,
                                               generating: Bool, stream: RunStatus,
                                               hasText: Bool, hasAttachments: Bool, replying: Bool,
                                               waitingOnReader: Bool, sendable: Bool,
                                               heldTurns: Bool) -> String? {
        guard let suggestion, !suggestion.isEmpty, !generating, !heldTurns,
              !hasText, !hasAttachments, !replying, !waitingOnReader, sendable else { return nil }
        let parked: Bool
        if let session {
            switch session {
            case .awaitingInput, .interrupted, .succeeded, .ended: parked = true
            case .queued, .running, .failed, .unknown:              parked = false
            }
        } else {
            parked = stream == .awaitingInput || stream == .interrupted
        }
        return parked ? suggestion : nil
    }

    /// Whether the session has something for the composer's Stop to interrupt: it is generating —
    /// the dispatched turn, or one the engine started for itself — or it still has work it started
    /// running behind a parked turn. The first clause of web's `showStop`
    /// (`isGenerating(...) || outlivingSessionWork(...) !== null`), shared by Stop and "Stop & send"
    /// so the two controls can never disagree about whether there is anything to stop.
    ///
    /// A turn the engine started for itself (`Session.isGenerating`: AWAITING_INPUT with
    /// `engineTurnActive`) is exactly the case the runner asks the engine to interrupt for
    /// unconditionally — "those are the ones somebody reaches for stop over", and gating on the
    /// runtime's own phase would leave them unstoppable (src/runner-go/session.go, the `interrupt`
    /// control request). Reading the raw `.running` status alone, as this did, left those turns with
    /// no way to reach them at all.
    ///
    /// Counting work that outlives a parked turn is DELIBERATE, not an oversight: a session parked
    /// with a sub-agent, workflow or background process still at work also gets a Stop (the owner's
    /// call). Making the press stop that work too is separate, later work; until it lands the stop
    /// still reaches the engine and what it found is written into the transcript. Do not narrow this
    /// back to "generating".
    public static func hasSomethingToStop(session: Session?, stream: RunStatus) -> Bool {
        guard let session else { return stream == .running }
        return session.isGenerating || session.hasOutlivingWork
    }

    /// Whether to offer "Stop & send" beside Send — the macOS-only second control (web has no
    /// equivalent; its composer keeps the single morphing button).
    ///
    /// While a turn generates, Send steers — the message joins the turn that is running. "Stop this
    /// and do THIS instead" is the other intent people have at that moment, and there is no way to
    /// express it by typing, so it needs its own control. Offered BESIDE Send, never instead of it.
    ///
    /// It offers nothing Send itself would refuse (`canSend` carries an empty composer, a mid-flight
    /// upload, an offline runner), and it stays out of the way of a reply to a blocking question. A
    /// `!cmd` runs on the runner beside the engine, so it is not something the engine is stopped
    /// for — and this path can only send message text.
    ///
    /// It reads the same `hasSomethingToStop` as Stop itself — engine-driven turns and outliving
    /// work included — so the desktop's two interrupt controls agree with the primary button.
    public static func offersInterruptAndSend(session: Session?, stream: RunStatus,
                                              canSend: Bool, ordinaryDraft: Bool,
                                              replying: Bool, busy: Bool) -> Bool {
        guard canSend, ordinaryDraft, !replying, !busy else { return false }
        return hasSomethingToStop(session: session, stream: stream)
    }

    /// Whether an outgoing send will be **queued** behind an in-flight turn (→ a "Queued" bubble the
    /// user can withdraw) rather than delivered immediately (→ "Sending…"). Reads the AUTHORITATIVE
    /// control-plane status when the session record is loaded — the same source and precedence as
    /// `showsInterrupt`, so the Stop button and the queued label always agree — and falls back to the
    /// stream-reconciled status only until that record lands (a fresh deep link).
    ///
    /// Keying off the reconciled stream status alone (as the caller once did) mislabeled a mid-turn
    /// send as "Sending…": `state.status` never reliably reaches `.running` on a cold open of an
    /// already-running session (no durable "running" event is replayed), so `availability` saw the
    /// stale prior `.awaitingInput` and the bubble was appended inline — splitting the streaming
    /// reply — instead of held in the queue.
    public static func willQueue(authoritative: RunStatus?, reconciled: RunStatus) -> Bool {
        availability(status: authoritative ?? reconciled) == .queue
    }

    /// Whether a message the server queued goes into the turn ahead of it once that turn runs (web
    /// parity: `WorkspaceView`'s `steerWhenStarted`). A message sent while no turn was running yet —
    /// the one before it accepted, its turn still starting — is meant for that turn; the server had
    /// none to write it into, so it queued it. One sent while a turn ran was placed by the server
    /// already, and one queued from Send's menu (`queueForNextTurn`) waits on purpose.
    public static func steersWhenTurnStarts(queueForNextTurn: Bool, shell: Bool, runningAtSend: Bool,
                                            placement: String?, kind: String?) -> Bool {
        !queueForNextTurn && !shell && !runningAtSend && placement == "queued" && kind == "message"
    }

    /// Backoff before each replay of a transiently-failed send, in milliseconds. Three tries over
    /// ~7s ride out the usual cause — the gateway answering 503 with an empty body while the
    /// apiserver restarts — without parking the user on a spinner for a failure that won't clear.
    public static let sendRetryDelaysMs: [UInt64] = [800, 2000, 4000]

    /// Whether a failed send is worth replaying verbatim.
    ///
    /// Replaying is safe because the request carries a `clientTurnId` the server is idempotent on:
    /// POST /turns and /resume both return the turn an earlier attempt already queued rather than
    /// queueing a second one, so a lost response can never become a duplicate message.
    ///
    /// Only connection-level failures qualify — a 5xx (the message never reached the app: gateway
    /// blip, apiserver restarting) or a URLSession transport error, both of which a mobile client
    /// hits routinely. Every 4xx is a verdict on this particular message (409 the session ended,
    /// 413 too large) and must surface at once; `.unauthorized` already survived the client's own
    /// refresh-and-retry.
    public static func isRetriableSendFailure(_ error: Error) -> Bool {
        if let apiError = error as? APIError {
            switch apiError {
            case .http(let status, _):          return status >= 500
            case .invalidResponse:              return true
            case .unauthorized, .notConfigured: return false
            }
        }
        switch (error as? URLError)?.code {
        case .timedOut, .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed,
             .networkConnectionLost, .notConnectedToInternet, .badServerResponse:
            return true
        default:
            return false
        }
    }

    /// User-facing text for a send that failed for good — shown in the line above the composer,
    /// which is also where the message itself has just been put back. The reason comes from
    /// `APIClient.failureReason` rather than the raw error, which reads as a crash log.
    public static func sendFailureMessage(_ error: Error) -> String {
        "\(sendFailurePrefix)\(APIClient.failureReason(error)). Your message is back in the composer."
    }

    private static let sendFailurePrefix = "Couldn't send — "

    /// The line above the composer once a later send has gone through. That line stays until its ✕,
    /// and a send failure's said the message had not gone out and was back in the composer — which
    /// the accepted send has just made false, so it went on reading "Couldn't send" above a message
    /// on its way. Only that line goes: an error about anything else is still true.
    public static func statusAfterAcceptedSend(_ status: String?) -> String? {
        status?.hasPrefix(sendFailurePrefix) == true ? nil : status
    }

    /// The human sentence out of a Nest error body (`{"message": "…"}`, or an array of them for a
    /// validation failure); the raw body when it isn't one, nil when there's nothing to show. A page
    /// of markup is nothing to show: what a proxy in front of the server answers a 502 with is a whole
    /// HTML document, and the project's sessions page once drew every line of it.
    public static func serverMessage(_ body: String?) -> String? {
        let trimmed = body?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !trimmed.isEmpty, !trimmed.hasPrefix("<") else { return nil }
        guard let data = trimmed.data(using: .utf8),
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return trimmed
        }
        if let message = json["message"] as? String, !message.isEmpty { return message }
        if let messages = json["message"] as? [String], !messages.isEmpty {
            return messages.joined(separator: "\n")
        }
        if let error = json["error"] as? String, !error.isEmpty { return error }
        return trimmed
    }

    /// `queueForNextTurn` sends it the other way while a turn runs — queued for the next turn
    /// instead of into this one (the Send button's menu, decided 2026-10-16). Otherwise no intent
    /// goes out and the server places the message as it always has.
    public static func makeTurn(clientTurnId: String, text: String, shell: Bool,
                                attachmentIds: [String], queueForNextTurn: Bool = false,
                                wikiContext: WikiChatContext? = nil,
                                driveContext: DriveChatContext? = nil,
                                context: SchedulePageChatContext? = nil,
                                skipTranslation: Bool = false,
                                optimizedTranslation: String? = nil) -> SessionTurnRequest {
        SessionTurnRequest(clientTurnId: clientTurnId,
                           content: text,
                           kind: shell ? "shell" : "message",
                           attachmentIds: attachmentIds.isEmpty ? nil : attachmentIds,
                           intent: queueForNextTurn ? "NEXT_TURN" : nil,
                           wikiContext: wikiContext,
                           driveContext: driveContext,
                           context: context,
                           // Only ever `true` or absent: a body without it is what every send was.
                           skipTranslation: skipTranslation ? true : nil,
                           optimizedTranslation: optimizedTranslation)
    }

    /// Split a composer draft into the text to send and whether it's a raw shell command. A
    /// leading `!` (the web composer's convention) routes the remainder to the runner shell,
    /// bypassing claude; the result is trimmed and a bare `!` yields empty text (a no-op send).
    public static func parseShell(_ raw: String) -> (text: String, shell: Bool) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("!") else { return (trimmed, false) }
        return (String(trimmed.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines), true)
    }

    /// What a queued turn hands back to the composer when it comes off the queue unrun — withdrawn,
    /// or dropped by a Stop: the words the reader typed, trimmed. Nil for a turn nobody typed: one the
    /// control plane says it wrote (`authoredByOrbit` — an acceptance round, a task's brief, a
    /// coordinator's delivery …), and the ones the queue draws as their card rather than as a message
    /// (`ConsoleView`'s queued row), which say so by their shape where the server predates that flag:
    /// a watch's wake, the control plane's wake for a background job or a wakeup coming due, an
    /// exception item's delivery, a project's start. Nil too for another Orbit session's message
    /// (`sessionMessage`): somebody typed that, but not the reader. Handed back, those put text written
    /// for the agent — or by another one — in the composer as though the reader had typed it, one tap
    /// from being sent again under their name. Web: `returnsToComposer`
    /// (src/web/src/lib/queuedTurnRestore.ts). Nil, too, for a fact told to this session
    /// (`coordinatorDelivery`), whose echo carries no `authoredByOrbit`: undelivered, it offers nothing
    /// to put back (`SteerDelivery.offersPutBack`), as the browser's line offers nothing.
    public static func restorableText(of bubble: UserBubble) -> String? {
        guard !bubble.authoredByOrbit, bubble.itemCard == nil, bubble.coordinatorDelivery == nil,
              bubble.startedCard == nil,
              bubble.sessionMessage == nil,
              WatchWakeText.parse(bubble.text) == nil,
              BackgroundWakeText.parse(bubble.text) == nil,
              SubagentFinishedText.parse(bubble.text) == nil,
              OwnerRequests.resolutionTurnRequestId(bubble.text) == nil else { return nil }
        let body = bubble.text.trimmingCharacters(in: .whitespacesAndNewlines)
        return body.isEmpty ? nil : body
    }

    /// What Withdraw hands back to the composer: the words the reader wrote, not the English a
    /// translated message delivered (Settings › Translation), as the tray row shows them
    /// (`PendingTray.text(of:)`). Nil wherever `restorableText` is.
    public static func withdrawnText(of bubble: UserBubble) -> String? {
        guard let delivered = restorableText(of: bubble) else { return nil }
        let typed = SessionTranslation.shownUserText(bubble.text, bubble.translation, flipped: false)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return typed.isEmpty ? delivered : typed
    }
}

public struct ComposerStatusSnapshot: Equatable, Sendable {
    public let surface: String
    public let sessionTitle: String?
    public let sessionStatus: String?
    public let agentName: String?
    /// The CLI the session runs on, by its name.
    public let engine: String?
    /// The credential it spends — a key on any of the engines that run it, an engine's own sign-in.
    public let provider: String?
    public let model: String?
    public let permissionMode: String?
    public let effort: String?
    /// Whether the session is in the runtime's fast lane. Nil and false both draw no row: off is
    /// what every session without a lane also reads as, so the readout names the lane only when it
    /// is on (see `statusRows`).
    public let fastMode: Bool?
    public let contextTokens: Int?
    public let contextWindow: Int?
    public let planUsageLabel: String?
    public let planUsagePercent: Int?

    public init(surface: String, sessionTitle: String? = nil, sessionStatus: String? = nil,
                agentName: String? = nil, engine: String? = nil, provider: String? = nil, model: String? = nil,
                permissionMode: String? = nil, effort: String? = nil, fastMode: Bool? = nil,
                contextTokens: Int? = nil, contextWindow: Int? = nil,
                planUsageLabel: String? = nil, planUsagePercent: Int? = nil) {
        self.surface = surface
        self.sessionTitle = sessionTitle
        self.sessionStatus = sessionStatus
        self.agentName = agentName
        self.engine = engine
        self.provider = provider
        self.model = model
        self.permissionMode = permissionMode
        self.effort = effort
        self.fastMode = fastMode
        self.contextTokens = contextTokens
        self.contextWindow = contextWindow
        self.planUsageLabel = planUsageLabel
        self.planUsagePercent = planUsagePercent
    }
}

public struct ComposerStatusRow: Equatable, Sendable {
    public let label: String
    public let value: String
    public init(label: String, value: String) {
        self.label = label
        self.value = value
    }
}

public enum ComposerHostCommand {
    public static let status = "status"
    public static let slashItems = [
        SlashCommandInfo(name: status, description: "Show local session status", type: "local")
    ]

    /// A command name is a single bare word: commands and skills are discovered from filenames
    /// (`commands/<name>.md`, `skills/<name>/SKILL.md`), so a separator can never appear inside
    /// one. Text that merely starts with a slash — an absolute path (`/tmp/foo 删掉吧`), a
    /// comment (`// TODO`), a regex — is prose, and must send as-is instead of tripping the
    /// unsupported-command guard. A bare `/` still reports the empty name so the guard can ask
    /// for a command to be picked. Mirrors `slashCommandName` in the web composer.
    public static func commandName(in text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("/") else { return nil }
        guard let first = trimmed.split(maxSplits: 1, whereSeparator: { $0.isWhitespace }).first else { return "" }
        let name = first.dropFirst()
        if name.isEmpty { return "" }
        func isNameChar(_ c: Character) -> Bool {
            c.isASCII && (c.isLetter || c.isNumber || "_.:-".contains(c))
        }
        guard let head = name.first, head.isASCII, head.isLetter || head.isNumber,
              name.allSatisfy(isNameChar) else { return nil }
        return String(name)
    }

    public static func isLocal(_ name: String) -> Bool {
        slashItems.contains { $0.name.caseInsensitiveCompare(name) == .orderedSame }
    }

    public static func statusRows(_ s: ComposerStatusSnapshot) -> [ComposerStatusRow] {
        var rows = [ComposerStatusRow(label: "Surface", value: s.surface)]
        if let title = s.sessionTitle, !title.isEmpty {
            rows.append(ComposerStatusRow(label: "Session",
                                          value: s.sessionStatus.map { "\(title) (\($0))" } ?? title))
        } else {
            rows.append(ComposerStatusRow(label: "Session", value: "New session draft"))
        }
        if let agent = s.agentName, !agent.isEmpty {
            rows.append(ComposerStatusRow(label: "Workspace", value: agent))
        }
        if let engine = s.engine, !engine.isEmpty {
            rows.append(ComposerStatusRow(label: "Engine", value: engine))
        }
        if let provider = s.provider, !provider.isEmpty {
            rows.append(ComposerStatusRow(label: "Provider", value: provider))
        }
        if let model = s.model, !model.isEmpty {
            rows.append(ComposerStatusRow(label: "Model", value: model))
        }
        if let permission = s.permissionMode, !permission.isEmpty {
            rows.append(ComposerStatusRow(label: "Permission", value: permission))
        }
        let effort = s.effort ?? ""
        rows.append(ComposerStatusRow(label: "Reasoning", value: effort.isEmpty ? "Default" : effort))
        // Only when it is on. Off is what every session that has no fast lane at all also reads
        // as, so a row saying so would appear on Kimi and on every Claude model without one — a
        // setting named where it does not exist. Web parity (`localStatusRows`).
        if s.fastMode == true {
            rows.append(ComposerStatusRow(label: "Fast mode", value: "on"))
        }
        if let tokens = s.contextTokens, tokens > 0, let window = s.contextWindow, window > 0 {
            let pct = min(100, Int((Double(tokens) / Double(window) * 100).rounded()))
            rows.append(ComposerStatusRow(label: "Context",
                                          value: "\(pct)% (\(fmtTokens(tokens)) / \(fmtTokens(window)) tokens)"))
        } else if let tokens = s.contextTokens, tokens > 0 {
            // Occupancy without a window: the count is measured and worth showing, the percentage
            // would be against a number nobody reported (web parity).
            rows.append(ComposerStatusRow(label: "Context",
                                          value: "\(fmtTokens(tokens)) tokens (window not reported)"))
        } else {
            rows.append(ComposerStatusRow(label: "Context", value: "not reported yet"))
        }
        if let percent = s.planUsagePercent {
            rows.append(ComposerStatusRow(label: "Plan usage",
                                          value: "\(s.planUsageLabel ?? "Primary limit") \(percent)%"))
        } else {
            rows.append(ComposerStatusRow(label: "Plan usage", value: "not reported"))
        }
        return rows
    }

    public static func statusSummary(_ s: ComposerStatusSnapshot) -> String {
        statusRows(s).map { "\($0.label): \($0.value)" }.joined(separator: " | ")
    }

    private static func fmtTokens(_ n: Int) -> String {
        if n >= 1_000_000 { return "\(n / 1_000_000)M" }
        if n >= 1000 { return "\(Int((Double(n) / 1000).rounded()))k" }
        return "\(n)"
    }
}

/// `/`-autocomplete for the composer, mirroring the web composer. The runner reports its on-disk
/// slash commands and skills (they ride the GET /runners payload as `commands` / `skills`); the
/// composer pops a hint menu while the cursor sits on a `/token` at the start of input or right
/// after whitespace, and the `+` menu opens it scoped to one asset kind.
public enum ComposerSlash {
    /// The `/token` the cursor word is on — i.e. the trailing run of non-whitespace must start
    /// with `/`. Mirrors the web regex `(?:^|\s)\/(\S*)$`. Returns the part after `/` (may be "").
    public static func token(in text: String) -> String? {
        let word = String(text.reversed().prefix { !$0.isWhitespace }.reversed())
        guard word.first == "/" else { return nil }
        return String(word.dropFirst())
    }

    /// Restrict the runner-reported items to those usable here: host-level assets (no `agentId`)
    /// plus the ones owned by this session's agent. Mirrors the web `slashItems` scoping.
    public static func scoped(items: [SlashCommandInfo], agentID: String?) -> [SlashCommandInfo] {
        items.filter { ($0.agentId ?? "").isEmpty || $0.agentId == agentID }
    }

    /// Restrict runtime-owned slash assets to the session's engine — the item's `provider` is the
    /// engine that owns it, as the runner reports it. Older runners omit it for Claude entries, so nil
    /// remains Claude Code's. Codex, OpenCode, Antigravity and DeepSeek Harness take slash-prefixed text
    /// as runtime input and have no slash registry (agy is started with `--disable-slash-commands`,
    /// since its own command handler ends a stream-json session), so they keep only Orbit's local
    /// commands; local commands are available on every engine. Asked of the session's engine, never of
    /// its provider: a key on Codex's protocol runs on Codex, and a DeepSeek key on Claude Code has
    /// Claude Code's commands (web `slashAssetMatchesEngine`). Kimi Code and Cursor CLI list their own,
    /// which the runner reports as the CLI announces them over ACP (Cursor's `available_commands_update`),
    /// tagged with the engine: a session on either sees only its own engine's.
    public static func forEngine(items: [SlashCommandInfo], engine: String?) -> [SlashCommandInfo] {
        items.filter { item in
            if item.type == "local" { return true }
            switch engine {
            case "codex", "opencode", "antigravity", "dsh": return false
            case "kimi", CursorRuntime.engine: return item.provider == engine
            default:      return item.provider == nil || item.provider == "claude"
            }
        }
    }

    /// Items matching the active token, optionally narrowed to one `type` ("command"/"skill"),
    /// sorted prefix-matches-first then alphabetically and capped at 50 — web parity.
    public static func matches(items: [SlashCommandInfo], token: String?,
                               scope: String?) -> [SlashCommandInfo] {
        guard let token else { return [] }
        let q = token.lowercased()
        return items
            // `String.contains("")` is false in Swift (unlike JS `.includes('')`); an empty token
            // (just-typed `/`) must match everything.
            .filter { (scope == nil || $0.type == scope) && (q.isEmpty || $0.name.lowercased().contains(q)) }
            .sorted { a, b in
                let pa = a.name.lowercased().hasPrefix(q) ? 0 : 1
                let pb = b.name.lowercased().hasPrefix(q) ? 0 : 1
                if pa != pb { return pa < pb }
                // The CLI's own registry is large (40+ built-ins); keep the user's commands
                // and skills on top so a bare `/` still opens on what they wrote.
                let ba = (a.builtin ?? false) ? 1 : 0
                let bb = (b.builtin ?? false) ? 1 : 0
                if ba != bb { return ba < bb }
                return a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending
            }
            .prefix(50)
            .map { $0 }
    }

    /// Replace the trailing `/token` with `/name ` (the trailing space drops the token so the menu
    /// auto-hides), preserving any text before the token. Mirrors the web `pickSlash`.
    public static func pick(text: String, name: String) -> String {
        let wordLen = text.reversed().prefix { !$0.isWhitespace }.count
        guard wordLen > 0, text.suffix(wordLen).first == "/" else { return text }
        return String(text.dropLast(wordLen)) + "/\(name) "
    }

    /// Open the menu from the `+` button: append `/` (space-prefixed when mid-message) so a token
    /// becomes active. Mirrors the web `insertSlash`.
    public static func opening(text: String) -> String {
        if text.isEmpty || (text.last?.isWhitespace ?? false) { return text + "/" }
        return text + " /"
    }
}

/// One row of the composer's `+` menu, shared by macOS and iOS so both platforms draw the web
/// composer's exact top-to-bottom order, copy, icons and availability gates (`WorkspaceView.tsx`).
public struct ComposerAddMenuRow: Equatable, Sendable {
    public enum Kind: String, Equatable, Sendable {
        case file
        case image
        case drive
        case pasteImage
        case separator
        case shell
        case skill
        case command
    }

    public let kind: Kind
    public let title: String
    public let systemImage: String
    public let disabled: Bool

    public init(kind: Kind, title: String, systemImage: String, disabled: Bool = false) {
        self.kind = kind
        self.title = title
        self.systemImage = systemImage
        self.disabled = disabled
    }
}

/// Top-to-bottom layout of the composer's `+` menu, matching the web composer (`WorkspaceView.tsx`):
/// attachments first (`File`, `Image`, optional `Drive`, iOS-only `Paste image`), a rule, then the
/// command group nearest the `+` (`Shell`, `Skill`, `Command`).
public enum ComposerAddMenu {
    public static func rows(
        driveShown: Bool,
        pasteImageShown: Bool = false,
        shellUnavailable: Bool = false,
        skillsEnabled: Bool = true,
        commandsEnabled: Bool = true
    ) -> [ComposerAddMenuRow] {
        var items: [ComposerAddMenuRow] = [
            ComposerAddMenuRow(kind: .file, title: "File", systemImage: "paperclip"),
            ComposerAddMenuRow(kind: .image, title: "Image", systemImage: "photo"),
        ]
        if driveShown {
            items.append(ComposerAddMenuRow(kind: .drive, title: DriveLogic.fromDrive, systemImage: "folder"))
        }
        if pasteImageShown {
            items.append(ComposerAddMenuRow(kind: .pasteImage, title: "Paste image", systemImage: "doc.on.clipboard"))
        }
        items.append(ComposerAddMenuRow(kind: .separator, title: "", systemImage: ""))
        items.append(ComposerAddMenuRow(
            kind: .shell,
            title: shellUnavailable ? "Shell (session unavailable)" : "Shell",
            systemImage: "terminal",
            disabled: shellUnavailable
        ))
        items.append(ComposerAddMenuRow(
            kind: .skill,
            title: "Skill",
            systemImage: "bolt",
            disabled: !skillsEnabled
        ))
        items.append(ComposerAddMenuRow(
            kind: .command,
            title: "Command",
            systemImage: "chevron.left.forwardslash.chevron.right",
            disabled: !commandsEnabled
        ))
        return items
    }
}

/// Attachment size/kind rules, mirrored from the web composer (`addImage`). Inline-image types get
/// a 5 MB cap; everything else uploads to the worktree under a 25 MB cap.
public enum Attachments {
    public static let allowedImageTypes = ["image/png", "image/jpeg", "image/webp", "image/gif"]
    public static let maxImageBytes = 5 * 1024 * 1024
    public static let maxFileBytes = 25 * 1024 * 1024

    public static func isInlineImage(mimeType: String) -> Bool { allowedImageTypes.contains(mimeType) }
    public static func cap(mimeType: String) -> Int {
        isInlineImage(mimeType: mimeType) ? maxImageBytes : maxFileBytes
    }

    /// `nil` ⇒ OK to upload; otherwise a user-facing reason it was rejected.
    public static func rejectReason(mimeType: String, byteCount: Int) -> String? {
        if byteCount <= 0 { return "File is empty" }
        if byteCount > cap(mimeType: mimeType) {
            return isInlineImage(mimeType: mimeType) ? "Image exceeds the 5MB limit"
                                                     : "File exceeds the 25MB limit"
        }
        return nil
    }
}

/// Builds a `multipart/form-data` body for attachment upload (POST /attachments). Kept pure so
/// the byte layout is unit-testable without a network round-trip.
public enum Multipart {
    public static func boundary(seed: Int) -> String { "orbit.boundary.\(seed)" }

    public static func body(boundary: String, fieldName: String, filename: String,
                            mimeType: String, fileData: Data) -> Data {
        var body = Data()
        func append(_ s: String) { body.append(Data(s.utf8)) }
        append("--\(boundary)\r\n")
        append("Content-Disposition: form-data; name=\"\(fieldName)\"; filename=\"\(filename)\"\r\n")
        append("Content-Type: \(mimeType)\r\n\r\n")
        body.append(fileData)
        append("\r\n--\(boundary)--\r\n")
        return body
    }
}
