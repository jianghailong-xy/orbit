import Foundation

// The render model the reducer produces. UI-free and Equatable so it can be asserted in
// tests and diffed cheaply by a SwiftUI view layer.

/// One renderable row in the conversation.
/// `Codable` so a whole reducer snapshot can be persisted to disk and rehydrated (see
/// `FileTranscriptStore`).
public enum TranscriptItem: Identifiable, Equatable, Sendable, Codable {
    case user(UserBubble)
    case assistant(AssistantBubble)
    case thinking(ThinkingBlock)
    case toolCall(ToolCard)
    /// A turn stopped short. `runnerRestart`: nobody pressed Stop — the runner restarted under the
    /// turn and cut it off (`TranscriptReducer.cutByRunnerRestart`), so the row says that instead.
    /// `runnerUpdate`: the owner's Update Now cut it (`reason: runner_update`), and the row names the
    /// release it updated to (`TranscriptReducer.cutByRunnerUpdate`).
    case interrupt(id: String, seq: Int, runnerRestart: Bool = false, runnerUpdate: RunnerUpdateCut? = nil)
    case error(id: String, message: String)
    /// A sign-in failure, rendered as a remedy card rather than an error line: the runtime reports
    /// it as ordinary assistant text (or an `error` event, when the engine never got to spawn), but
    /// the fix is a human action — so the transcript offers the sign-in instead of a diagnosis.
    case authError(id: String, message: String)
    /// A failure that fixes itself — a spent quota, or the provider briefly unable to answer. Also
    /// plain assistant text, but neither an error to act on nor a reply: a pause, with a retry the
    /// server has already armed.
    case autoRetry(AutoRetryNotice)
    /// A heads-up carried on a `system` event (`payload.notice`): the turn worked, but something
    /// about it needs saying — the session moved to another account in its pool, fell back to the
    /// runner's own login, left edits in the shared checkout. A calm note, not an error: nothing is
    /// broken (web parity: `NoticeNode`). `accountSwitch`: the session moved to another account
    /// (`noticeKind: pool-member-switched`), a line `TranscriptSettlement` mutes once it is history.
    case notice(id: String, message: String, accountSwitch: Bool = false)
    /// A runtime diagnostic its runner marked recoverable: an auxiliary path degraded while the turn
    /// went on (Codex failing to refresh its model catalog, say). Quieter than a notice, as web's
    /// `.chat-notice.chat-diagnostic` draws it: only the mark keeps the warning tone.
    case diagnostic(DiagnosticNotice)
    /// A main checkout line (docs/main-checkout-git-contract.md §7): the card for files that appeared in
    /// the main checkout during a worktree turn, or one action's result. Read from a `system` event's
    /// `noticeKind`, so it never falls back to the generic notice row.
    case mainCheckout(MainCheckoutNoticeItem)

    public var id: String {
        switch self {
        case .user(let b): return b.id
        case .assistant(let b): return b.id
        case .thinking(let b): return b.id
        case .toolCall(let c): return c.id
        case .interrupt(let id, _, _, _): return id
        case .error(let id, _): return id
        case .authError(let id, _): return id
        case .autoRetry(let n): return n.id
        case .notice(let id, _, _): return id
        case .diagnostic(let d): return d.id
        case .mainCheckout(let m): return m.id
        }
    }
}

/// One `main-checkout-changed` or `main-checkout-action-result` event, decoded.
public struct MainCheckoutNoticeItem: Equatable, Sendable, Codable, Identifiable {
    public static let changedKind = "main-checkout-changed"
    public static let resultKind = "main-checkout-action-result"

    public let id: String
    public let seq: Int
    /// The event's own sentence, for anywhere that draws only text.
    public let notice: String
    /// Set for the card.
    public let changed: MainCheckoutChangedNotice?
    /// Set for a result line.
    public let result: MainCheckoutActionResult?
    /// GIT_IDENTITY_MISSING only: the refused action, sent again once set_identity is done.
    public var retry: MainCheckoutRetry? = nil
    /// The event's `ts`: when the card was written, which decides whether the heartbeat can speak for it.
    public var ts: String? = nil

    public init(id: String, seq: Int, notice: String, changed: MainCheckoutChangedNotice? = nil,
                result: MainCheckoutActionResult? = nil, retry: MainCheckoutRetry? = nil, ts: String? = nil) {
        self.id = id
        self.seq = seq
        self.notice = notice
        self.changed = changed
        self.result = result
        self.retry = retry
        self.ts = ts
    }
}

/// What an interrupt row knows of the owner's Update Now that cut its turn: the release the runner
/// updated to, nil when the runner did not name it.
public struct RunnerUpdateCut: Equatable, Sendable, Codable {
    public let targetVersion: String?
    public init(targetVersion: String?) { self.targetVersion = targetVersion }
}

/// One recoverable diagnostic, with the repeats of it folded into its row (web parity: `DiagnosticNode`).
public struct DiagnosticNotice: Equatable, Sendable, Codable, Identifiable {
    public let id: String
    /// What it is about, as web labels it: "model_catalog · timeout",
    /// "Startup · model_catalog · token_invalidated". Empty when the diagnostic names none of it.
    public let label: String
    /// The engine's words: the logged line without the stamp, level and module a logger opens it
    /// with (web's `parseEngineLogLine`), or the whole line when it has no such preamble.
    public let text: String
    /// The line as the engine logged it the first time, preamble included.
    public let message: String
    /// How many reports folded into this row; 1 when it was seen once.
    public var repeats: Int
    /// The diagnostic's own component and code, when it gave them: `sandbox` and `bubblewrap_missing`
    /// are the one the transcript can act on (docs/mocks/codex-sandbox-fix-with-agent). Optional so a
    /// snapshot written before these were kept still decodes.
    public let component: String?
    public let code: String?

    public init(id: String, label: String, text: String, message: String, repeats: Int = 1,
                component: String? = nil, code: String? = nil) {
        self.id = id
        self.label = label
        self.text = text
        self.message = message
        self.repeats = repeats
        self.component = component
        self.code = code
    }

    /// Whether this is Codex's missing system bubblewrap: the row that offers Fix with an agent.
    public var isSandboxMissing: Bool { component == "sandbox" && code == "bubblewrap_missing" }
}

/// The transcript's record of one self-healing outage. What the *card* then shows depends on the
/// session's live retry state (see `AutoRetryLogic`), which is not transcript history and so is
/// read from the session detail at render time.
public struct AutoRetryNotice: Equatable, Sendable, Codable, Identifiable {
    /// Which self-healing failure this is. They differ only in wording and in how long the server
    /// keeps trying; everything else about the card is identical.
    public enum Variant: String, Equatable, Sendable, Codable { case quota, apiError }

    public let id: String
    /// The runtime's own sentence, verbatim.
    public let message: String
    public let variant: Variant
    public let seq: Int
    /// This outage is over: the session went on afterwards (any user message, whoever sent it —
    /// the retry firing, a manual retry, or the user typing something else). Only the newest card
    /// describes a live situation; the ones above it are history and must not show a countdown or
    /// offer to disarm a retry that belongs to a later failure.
    public var stale: Bool
    /// The user bubble the retry would re-send sits directly above this card, so quoting it inside
    /// the card would be the same sentence twice.
    public var afterUserMsg: Bool
    /// Event timestamp, used to anchor relative reset durations like "Resets in 40m27s.".
    public let ts: Date?

    public init(id: String, message: String, variant: Variant, seq: Int,
                stale: Bool = false, afterUserMsg: Bool = false, ts: Date? = nil) {
        self.id = id
        self.message = message
        self.variant = variant
        self.seq = seq
        self.stale = stale
        self.afterUserMsg = afterUserMsg
        self.ts = ts
    }
}

/// One attachment ref carried on a user turn (`{id, mime, name}`). The durable `user` event echoes
/// these so the bubble can render image thumbnails / file chips after a reload — mirroring the web,
/// which reads `ev.payload.attachments`. The bytes are fetched on demand via GET /attachments/:id.
public struct TurnAttachment: Equatable, Sendable, Codable, Identifiable {
    public let id: String
    public let mime: String?
    public let name: String?
    public init(id: String, mime: String? = nil, name: String? = nil) {
        self.id = id
        self.mime = mime
        self.name = name
    }
    /// Inline-renderable image. An unknown mime (optimistic bubble, before the durable event lands)
    /// is treated as an image — the common case (the composer's primary attach path) — and the
    /// loader falls back to a file chip if the bytes don't decode.
    public var isImage: Bool { mime.map { $0.hasPrefix("image/") } ?? true }
}

public struct UserBubble: Equatable, Sendable, Codable {
    public let id: String
    public var text: String
    /// Image/file attachments sent with this turn (web parity: rendered above the text).
    public var attachments: [TurnAttachment]
    /// Wall-clock of the source `user` event (ISO-8601), shown as a relative time under the bubble.
    /// Nil on the optimistic bubble until the durable event reconciles it.
    public var ts: String?
    public var clientTurnId: String?
    /// Server-assigned turn id, learned from the POST /turns (or /resume) response. The durable
    /// `user` event echoes this on `ev.turnId` — not `clientTurnId` — so it's the key that
    /// reconciles the optimistic bubble (web parity). Nil until that response lands.
    public var turnId: String?
    /// Optimistically shown before the server's `user` event confirms it.
    public var pending: Bool
    /// True when this turn was sent while another was already in flight, so it's waiting its turn
    /// rather than being delivered immediately — drives a "Queued" indicator instead of "Sending…"
    /// (web parity). Captured once at send time; only read while `pending`.
    public var queued: Bool
    /// The run ended before this message was ever handed to the agent, so it never will be — the
    /// server drains still-queued turns when a session settles terminal, and says so with no event
    /// of its own. Replaces the "Sending…"/"Queued" indicator with "Not delivered" instead of
    /// leaving a message that is going nowhere looking like it is still on its way.
    public var undelivered: Bool
    /// What the apiserver recorded, when it stored this message's `user` event, as appended at
    /// delivery (`controlPlaneNote`), trimmed — see `splitRecordedNote`. Already out of `text`: it
    /// alone says where the person's words end. Nil when the event carried no note, and then the
    /// bubble is exactly what the runner echoed — nothing is read out of the text.
    public var note: String?
    /// An exception item's delivery, when the control plane recorded the item's own fields beside
    /// this turn's echo (`openItemDelivery`, see `OpenItemDelivery.parse`). This turn is nobody's
    /// message: the console draws the card instead of the bubble, with `text` — the paragraph
    /// written for the agent — folded inside it. Nil for every ordinary message, and for every
    /// delivery stored before the payload existed, which keeps the reading it has always had.
    public var itemCard: OpenItemDelivery?
    /// The owner's answer handed to the coordinator, when the control plane recorded which item and
    /// when this conversation was told beside the echo (`ownerAnswer`, see `OwnerAnswer.parse`). Nobody
    /// typed it either: the console draws the question's own Answered card where it holds that
    /// question's record (`OwnerAnswer.record`), and otherwise one line, "Sent to the coordinator ·
    /// 08:29" — each opening to `text`, the words written for the agent. Nil for every other turn, and
    /// for every answer stored before the payload existed, which keeps the reading it has always had.
    public var ownerAnswer: OwnerAnswer?
    /// A fact told to this session — a coordinator told of a committed fact, or a session the answer to
    /// its criteria proposal — when the control plane recorded what the line says and when it was sent
    /// beside the echo (`coordinatorDelivery`, see `CoordinatorDelivery.parse`). Nobody typed it either:
    /// the console draws one line, "Evidence revision 1 submitted: <task> · Sent to the coordinator ·
    /// 07:30 PM", that opens to `text` — the words written for the agent. Nil for every other turn, and
    /// for every delivery stored before the payload existed, which keeps the reading it has always had.
    public var coordinatorDelivery: CoordinatorDelivery?
    /// The turn that starts a task's run, when the control plane recorded the task its brief was built
    /// from beside the echo (`taskStart`, see `TaskStart.parse`). Nobody typed this turn either: the
    /// console draws the task as a card instead of the bubble, with `text` — the brief written for the
    /// agent — folded inside it. Nil for every other turn, and for every brief stored before the
    /// payload existed, which keeps the reading it has always had.
    public var taskStart: TaskStart?
    /// The message telling the coordinator its project was started, when the control plane recorded
    /// the facts beside this turn's echo (`projectStarted`, see `ProjectStarted.parse`). Nobody's
    /// message either: the console draws the card, with `text` folded inside it.
    public var startedCard: ProjectStarted?
    /// Another Orbit session's message, when the control plane recorded which session sent it beside
    /// this turn's echo (`sessionMessage`, see `SessionMessage.parse`). Somebody's words, but not the
    /// reader's: the console draws "From [that session]" instead of the owner's bubble. Nil for every
    /// turn the owner typed, and for every message stored before the payload existed.
    public var sessionMessage: SessionMessage?
    /// Somebody outside Orbit sent it — a connected Feishu group's member — as the control plane
    /// recorded beside the echo (`externalSender`, see `ExternalSender.parse`): still a bubble, headed
    /// `From Feishu · <name>` so it does not read as the owner's own. Nil for every other turn.
    public var externalSender: ExternalMessageFrom?
    /// The outcomes of this session's own requests the turn handed back, when the control plane
    /// recorded them beside the echo (`sessionReplies`, see `SessionReply.parse`). Nobody typed them:
    /// the console draws a reply card per outcome. Nil for every other turn.
    public var sessionReplies: [SessionReply]?
    /// A confirmation request handed to this conversation to review, and a reviewer's return handed
    /// to the run, when the control plane recorded them beside the echo (`confirmationReviewRequest`
    /// / `confirmationReturn`, see `ConfirmationReviewTurns.swift`). Orbit's turns, drawn as their
    /// cards. Nil for every other turn.
    public var reviewRequest: ConfirmationReviewRequestCard?
    public var reviewReturn: ConfirmationReturnCard?
    /// The owner's answers handed to this reviewer once they confirmed (`confirmationAnswers`, §7 Q5):
    /// drawn as `You confirmed`. Nil for every other turn.
    public var reviewAnswers: ConfirmationAnswersCard?
    /// Five more of Orbit's own turns (`OrbitTurnCards.swift`): a revision handed to the session that
    /// dispatched its task, a send-back's note handed to the run, a task run's question and its notify
    /// handed to the coordinator, and the opening of a session Orbit opened. Nil for every other turn.
    public var evidenceReview: EvidenceReviewCard?
    public var evidenceSendBack: EvidenceSendBackCard?
    public var runQuestion: RunQuestionCard?
    public var runNotice: RunNoticeCard?
    public var taskFailure: TaskFailureCard?
    public var sessionOpening: SessionOpeningCard?
    /// A scheduled run's opening turn, when the control plane recorded the run's card beside the echo
    /// (`scheduledRun`, `ScheduledRunCard.parse`): the `<scheduled-run>` block and the prompt, drawn as
    /// the run they start rather than as the owner's bubble. Nil for every other turn.
    public var scheduledRun: ScheduledRunCard?
    /// The control plane wrote this queued turn itself (`QueuedTurnInfo.authoredByOrbit`), so nobody
    /// typed it: taken off the queue unrun, it hands nothing back to the composer.
    public var authoredByOrbit: Bool
    /// Filed by the server as a steer: written into the turn that was already running rather than
    /// queued behind it. Not a variety of `queued` — the opposite of it: this message is not
    /// waiting for a turn of its own, and it can be taken back only until the engine reads it
    /// (`withdrawable`). Since it is answered by the turn it joined rather than by one of its own,
    /// `delivery` below is the only report it ever gets, so the indicator is shown for a steer
    /// where an ordinary message shows nothing. Learned from the POST response, and re-learned from
    /// the durable `user` event after a reload.
    public var steer: Bool
    /// How far this message got into the engine's conversation: the state its `user` event opened
    /// with, amended by each `user_delivery` after it (`SteerDelivery`). Nil for a transcript
    /// recorded before the runner reported delivery at all, and on every runtime that does not.
    public var delivery: String?
    /// The runner's word, on a steer's own `user` event, that its engine can drop it unread
    /// (claude's CLI can take a message back out of its queue and say whether it did) — so the
    /// bubble may offer to take it back while it waits (`SteerDelivery.offersWithdraw`). False on
    /// every other message, on an engine that cannot, and from a runner that predates it.
    public var withdrawable: Bool
    /// A `!cmd` still waiting on the queue (the send's own `shell`, or the listing's `kind`): it runs
    /// on the runner beside the engine, so it has no turn to be sent into (`PendingTray`'s Steer).
    /// False on every echo — the runner runs one as a Bash card, never as a user turn.
    public var shell: Bool
    /// All there is of this message is the server's durable receipt: written into a running turn, it
    /// was refused or stranded before any runner echoed it, so GET …/turns?view=active lists how it
    /// came out (`delivery`) and nothing in the transcript carries it. The queued tail draws it with
    /// why it did not land, and putting its words back discards the receipt
    /// (`ConsoleModel.putBack`). False on every other message.
    public var receipt: Bool
    /// The receipt's own code and reason, said in the sender's words by
    /// `SteerDelivery.failureExplanation`.
    public var deliveryCode: String?
    public var deliveryReason: String?
    /// This message opened a turn (`TurnOpening`), so the turn's head row is drawn under it. nil on
    /// a steer, an optimistic bubble not yet echoed, and every message read from a sub-agent.
    public var opensTurn: TurnOpening?
    /// Settings › Translation: what the owner typed and how far its translation got, `text` being
    /// the English the engine got (or, while held, the same words). Nil on every message translation
    /// was not involved in.
    public var translation: TurnTranslation?
    /// The session's opening prompt, while no runner has echoed it yet (`QueuedTurnInfo.opening`).
    /// The server keeps it, so neither the held tag (`HeldCancel.offers`) nor a failed translation's
    /// line (`SessionTranslation.offersCancel`) offers Cancel under it. False on every other message.
    public var opening: Bool = false
    /// Sent from here and not taken: the server refused it, or did not answer in time
    /// (`UserBubble.answerTimeout`). The bubble stays, `Not sent`, and this is why — the server's own
    /// words, or the timeout's. Nil on every other message, and cleared by Retry until the next answer
    /// (docs/mocks/composer-sending-bubble, board 04-native-parity; web `pending.state === 'notSent'`).
    public var notSentReason: String? = nil

    public init(id: String, text: String, attachments: [TurnAttachment] = [], ts: String? = nil,
                clientTurnId: String? = nil, turnId: String? = nil, pending: Bool, queued: Bool = false,
                undelivered: Bool = false, note: String? = nil,
                steer: Bool = false, delivery: String? = nil, withdrawable: Bool = false,
                itemCard: OpenItemDelivery? = nil,
                ownerAnswer: OwnerAnswer? = nil, coordinatorDelivery: CoordinatorDelivery? = nil,
                taskStart: TaskStart? = nil,
                startedCard: ProjectStarted? = nil, sessionMessage: SessionMessage? = nil,
                externalSender: ExternalMessageFrom? = nil,
                sessionReplies: [SessionReply]? = nil,
                authoredByOrbit: Bool = false,
                reviewRequest: ConfirmationReviewRequestCard? = nil,
                reviewReturn: ConfirmationReturnCard? = nil,
                reviewAnswers: ConfirmationAnswersCard? = nil,
                evidenceReview: EvidenceReviewCard? = nil,
                evidenceSendBack: EvidenceSendBackCard? = nil,
                runQuestion: RunQuestionCard? = nil,
                runNotice: RunNoticeCard? = nil,
                taskFailure: TaskFailureCard? = nil,
                sessionOpening: SessionOpeningCard? = nil,
                scheduledRun: ScheduledRunCard? = nil,
                shell: Bool = false, receipt: Bool = false,
                deliveryCode: String? = nil, deliveryReason: String? = nil,
                opensTurn: TurnOpening? = nil, translation: TurnTranslation? = nil) {
        self.translation = translation
        self.id = id
        self.text = text
        self.attachments = attachments
        self.ts = ts
        self.clientTurnId = clientTurnId
        self.turnId = turnId
        self.pending = pending
        self.queued = queued
        self.undelivered = undelivered
        self.note = note
        self.steer = steer
        self.delivery = delivery
        self.withdrawable = withdrawable
        self.itemCard = itemCard
        self.ownerAnswer = ownerAnswer
        self.coordinatorDelivery = coordinatorDelivery
        self.taskStart = taskStart
        self.startedCard = startedCard
        self.sessionMessage = sessionMessage
        self.externalSender = externalSender
        self.sessionReplies = sessionReplies
        self.authoredByOrbit = authoredByOrbit
        self.reviewRequest = reviewRequest
        self.reviewReturn = reviewReturn
        self.reviewAnswers = reviewAnswers
        self.evidenceReview = evidenceReview
        self.evidenceSendBack = evidenceSendBack
        self.runQuestion = runQuestion
        self.runNotice = runNotice
        self.taskFailure = taskFailure
        self.sessionOpening = sessionOpening
        self.scheduledRun = scheduledRun
        self.shell = shell
        self.receipt = receipt
        self.deliveryCode = deliveryCode
        self.deliveryReason = deliveryReason
        self.opensTurn = opensTurn
    }

    // Tolerant decode so transcript snapshots written before `attachments`/`ts` existed still
    // rehydrate (those keys just default) instead of discarding the whole cached session.
    enum CodingKeys: String, CodingKey {
        case id, text, attachments, ts, clientTurnId, turnId, pending, queued, undelivered
        case note, steer, delivery, itemCard, ownerAnswer, coordinatorDelivery, taskStart, startedCard
        case sessionMessage, externalSender, sessionReplies
        case authoredByOrbit, reviewRequest, reviewReturn, reviewAnswers, withdrawable, shell
        case evidenceReview, evidenceSendBack, runQuestion, runNotice, taskFailure, sessionOpening, scheduledRun
        case receipt, deliveryCode, deliveryReason, opensTurn, translation, opening, notSentReason
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        text = try c.decode(String.self, forKey: .text)
        attachments = (try? c.decodeIfPresent([TurnAttachment].self, forKey: .attachments)) ?? []
        ts = try? c.decodeIfPresent(String.self, forKey: .ts)
        clientTurnId = try? c.decodeIfPresent(String.self, forKey: .clientTurnId)
        turnId = try? c.decodeIfPresent(String.self, forKey: .turnId)
        pending = (try? c.decodeIfPresent(Bool.self, forKey: .pending)) ?? false
        queued = (try? c.decodeIfPresent(Bool.self, forKey: .queued)) ?? false
        undelivered = (try? c.decodeIfPresent(Bool.self, forKey: .undelivered)) ?? false
        note = try? c.decodeIfPresent(String.self, forKey: .note)
        steer = (try? c.decodeIfPresent(Bool.self, forKey: .steer)) ?? false
        delivery = try? c.decodeIfPresent(String.self, forKey: .delivery)
        withdrawable = (try? c.decodeIfPresent(Bool.self, forKey: .withdrawable)) ?? false
        // A snapshot written before the delivery card existed has no such key, and its turns are
        // exactly the deliveries that keep their old reading — a bubble.
        itemCard = try? c.decodeIfPresent(OpenItemDelivery.self, forKey: .itemCard)
        // And for the owner's answer handed to the coordinator: a snapshot from before it existed keeps
        // the bubble.
        ownerAnswer = try? c.decodeIfPresent(OwnerAnswer.self, forKey: .ownerAnswer)
        // And for a fact told to this session: a snapshot from before it existed keeps the bubble.
        coordinatorDelivery = try? c.decodeIfPresent(CoordinatorDelivery.self, forKey: .coordinatorDelivery)
        // Same for the task-start card: a snapshot from before it existed keeps the bubble.
        taskStart = try? c.decodeIfPresent(TaskStart.self, forKey: .taskStart)
        startedCard = try? c.decodeIfPresent(ProjectStarted.self, forKey: .startedCard)
        // And for who sent a message: a snapshot from before it existed keeps the bubble.
        sessionMessage = try? c.decodeIfPresent(SessionMessage.self, forKey: .sessionMessage)
        externalSender = try? c.decodeIfPresent(ExternalMessageFrom.self, forKey: .externalSender)
        // And for the outcomes a turn handed back: a snapshot from before they existed keeps its reading.
        sessionReplies = try? c.decodeIfPresent([SessionReply].self, forKey: .sessionReplies)
        authoredByOrbit = (try? c.decodeIfPresent(Bool.self, forKey: .authoredByOrbit)) ?? false
        // And for a review's two turns: a snapshot from before they existed keeps its reading.
        reviewRequest = try? c.decodeIfPresent(ConfirmationReviewRequestCard.self, forKey: .reviewRequest)
        reviewReturn = try? c.decodeIfPresent(ConfirmationReturnCard.self, forKey: .reviewReturn)
        reviewAnswers = try? c.decodeIfPresent(ConfirmationAnswersCard.self, forKey: .reviewAnswers)
        // And for the five Orbit turns after it: a snapshot from before they existed keeps its reading.
        evidenceReview = try? c.decodeIfPresent(EvidenceReviewCard.self, forKey: .evidenceReview)
        evidenceSendBack = try? c.decodeIfPresent(EvidenceSendBackCard.self, forKey: .evidenceSendBack)
        runQuestion = try? c.decodeIfPresent(RunQuestionCard.self, forKey: .runQuestion)
        runNotice = try? c.decodeIfPresent(RunNoticeCard.self, forKey: .runNotice)
        taskFailure = try? c.decodeIfPresent(TaskFailureCard.self, forKey: .taskFailure)
        sessionOpening = try? c.decodeIfPresent(SessionOpeningCard.self, forKey: .sessionOpening)
        // And for a scheduled run's opening turn: a snapshot from before it existed keeps the bubble.
        scheduledRun = try? c.decodeIfPresent(ScheduledRunCard.self, forKey: .scheduledRun)
        shell = (try? c.decodeIfPresent(Bool.self, forKey: .shell)) ?? false
        // A snapshot from before receipts were drawn held none.
        receipt = (try? c.decodeIfPresent(Bool.self, forKey: .receipt)) ?? false
        deliveryCode = try? c.decodeIfPresent(String.self, forKey: .deliveryCode)
        deliveryReason = try? c.decodeIfPresent(String.self, forKey: .deliveryReason)
        // A snapshot from before turn heads existed draws none until the window is re-read.
        opensTurn = try? c.decodeIfPresent(TurnOpening.self, forKey: .opensTurn)
        translation = try? c.decodeIfPresent(TurnTranslation.self, forKey: .translation)
        opening = (try? c.decodeIfPresent(Bool.self, forKey: .opening)) ?? false
        notSentReason = try? c.decodeIfPresent(String.self, forKey: .notSentReason)
    }
}

public struct AssistantBubble: Equatable, Sendable, Codable {
    public let id: String
    /// Finalized text (set by the durable `assistant` event or flushed at turn end).
    public var text: String
    /// Live-streaming buffer accumulated from `text_delta` (animation only, pre-finalize).
    public var streamingText: String
    public var seq: Int?
    public var turnId: String?
    /// The runner's clock on the event this row came from (`RunEvent.ts`), where the stream carried
    /// one. Kept so a row can say WHEN it happened rather than only that it did: a receipt drawn
    /// from a read long after the fact (a criteria decision answered in another window) is placed
    /// by comparing its own clock against the rows', the way web's `decisionReceiptAnchor` does.
    /// Nil while the bubble is still streaming, and on transcripts recorded before this existed.
    public var ts: String?
    /// Settings › Translation: this reply in the owner's language, or that its translation failed —
    /// from the event's own payload, or folded in from the live `translation` event.
    public var translation: ReplyTranslation? = nil
    /// The turn it answers was opened by a message the owner wrote with translation on, so a reply
    /// with no `translation` yet is waiting for it ("Translates when the reply is done", 2A).
    public var awaitsTranslation: Bool? = nil
    public var isFinalized: Bool { seq != nil }
    /// What the UI renders: finalized text if present, else the live buffer.
    public var displayText: String { text.isEmpty ? streamingText : text }
}

public struct ThinkingBlock: Equatable, Sendable, Codable {
    public let id: String
    public var text: String
    public var streamingText: String
    public var seq: Int?
    /// How many adjacent blocks are folded into this one row. A provider closes a block per tool
    /// call — a DeepSeek turn closes 10 at the median, 51 at p90 — and a row each was a stack of
    /// identical lines rather than a record.
    public var blocks: Int
    /// The runner's clock on this stretch's first `thinking_delta` and on the durable event that
    /// closed it, so the folded row can say how long it took (`ThinkingSummary`). Absent on a
    /// stretch whose start this client never saw, and on transcripts recorded before these existed.
    public var startedTs: String?
    public var finishedTs: String?
    /// How long the runner timed the stretch, as stored on the durable event that closed it
    /// (`thinkingMs`), and summed when blocks fold. Unlike the two stamps above it survives a
    /// reload, so the row prefers it. Absent on a block an older runner stored.
    public var thinkingMs: Int?
    public var isFinalized: Bool { seq != nil }
    public var displayText: String { text.isEmpty ? streamingText : text }

    public init(id: String, text: String, streamingText: String, seq: Int?,
                blocks: Int = 1, startedTs: String? = nil, finishedTs: String? = nil, thinkingMs: Int? = nil) {
        self.id = id
        self.text = text
        self.streamingText = streamingText
        self.seq = seq
        self.blocks = blocks
        self.startedTs = startedTs
        self.finishedTs = finishedTs
        self.thinkingMs = thinkingMs
    }

    // Tolerant decode, like `UserBubble` above: a snapshot written before these keys existed still
    // rehydrates (they default) instead of discarding the whole cached session.
    enum CodingKeys: String, CodingKey {
        case id, text, streamingText, seq, blocks, startedTs, finishedTs, thinkingMs
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        text = try c.decode(String.self, forKey: .text)
        streamingText = (try? c.decodeIfPresent(String.self, forKey: .streamingText)) ?? ""
        seq = try? c.decodeIfPresent(Int.self, forKey: .seq)
        blocks = (try? c.decodeIfPresent(Int.self, forKey: .blocks)) ?? 1
        startedTs = try? c.decodeIfPresent(String.self, forKey: .startedTs)
        finishedTs = try? c.decodeIfPresent(String.self, forKey: .finishedTs)
        thinkingMs = try? c.decodeIfPresent(Int.self, forKey: .thinkingMs)
    }
}

public enum ToolStatus: String, Equatable, Sendable, Codable {
    case running
    case ok
    case error
}

public struct ToolCard: Equatable, Sendable, Codable {
    public let id: String        // toolUseId
    public var name: String
    public var input: JSONValue
    public var result: String?
    /// Inline images carried by the tool_result — e.g. `Read` on a .png, or an MCP tool returning a
    /// screenshot. The reducer decodes each `image` content block's base64 payload into bytes here;
    /// the view turns them into a `PlatformImage`. Empty for the common text-only result. Web parity:
    /// the web transcript renders the same blocks inline via `resultImages()`.
    public var resultImages: [Data]
    /// Whether the result carried an image block at all — true even when `resultImages` is empty
    /// because the server dropped an oversized image's bytes (`MAX_IMAGE_PAYLOAD`). The card has a
    /// picture to open on because of this, and opening is what refetches it. Web parity: `hasResultImage`.
    public var resultHasImage: Bool
    public var status: ToolStatus
    /// seq of the `tool_use` event, and whether the server clipped its `input` to a preview.
    /// Expanding the card refetches the call whole (`APIClient.eventFull`).
    public var inputSeq: Int
    public var inputTruncated: Bool
    /// The same pair for the `tool_result` — a different event with its own seq.
    public var resultSeq: Int?
    public var resultTruncated: Bool
    /// The runner's clock on this call's `tool_use` event (`RunEvent.ts`), for the same reason
    /// `AssistantBubble.ts` is kept: a receipt arrives from a read rather than from the stream and
    /// is placed by comparing clocks.
    public var ts: String?
    /// The runner's clock on the `tool_result`: with `ts`, how long a Drive transfer took (`DriveTransfer`).
    public var resultTs: String?

    public init(id: String, name: String, input: JSONValue, result: String?,
                resultImages: [Data] = [], resultHasImage: Bool = false, status: ToolStatus,
                inputSeq: Int = 0, inputTruncated: Bool = false,
                resultSeq: Int? = nil, resultTruncated: Bool = false,
                ts: String? = nil) {
        self.id = id
        self.name = name
        self.input = input
        self.result = result
        self.resultImages = resultImages
        self.resultHasImage = resultHasImage
        self.status = status
        self.inputSeq = inputSeq
        self.inputTruncated = inputTruncated
        self.resultSeq = resultSeq
        self.resultTruncated = resultTruncated
        self.ts = ts
    }

    // Tolerant decode so transcript snapshots written before `resultImages` existed still rehydrate
    // (the key just defaults to empty) instead of discarding the whole cached session.
    enum CodingKeys: String, CodingKey {
        case id, name, input, result, resultImages, resultHasImage, status, inputSeq, inputTruncated, resultSeq, resultTruncated, ts,
             resultTs
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        input = try c.decode(JSONValue.self, forKey: .input)
        result = try c.decodeIfPresent(String.self, forKey: .result)
        resultImages = (try? c.decodeIfPresent([Data].self, forKey: .resultImages)) ?? []
        // A snapshot written before this key existed falls back to what it can still see: bytes
        // present ⇒ an image was there.
        resultHasImage = (try? c.decodeIfPresent(Bool.self, forKey: .resultHasImage)) ?? !resultImages.isEmpty
        status = try c.decode(ToolStatus.self, forKey: .status)
        inputSeq = (try? c.decodeIfPresent(Int.self, forKey: .inputSeq)) ?? 0
        inputTruncated = (try? c.decodeIfPresent(Bool.self, forKey: .inputTruncated)) ?? false
        resultSeq = try? c.decodeIfPresent(Int.self, forKey: .resultSeq)
        resultTruncated = (try? c.decodeIfPresent(Bool.self, forKey: .resultTruncated)) ?? false
        ts = try? c.decodeIfPresent(String.self, forKey: .ts)
        resultTs = try? c.decodeIfPresent(String.self, forKey: .resultTs)
    }
}

/// The pieces of a tool card that can make its view need another untrimmed-payload fetch.
///
/// Kept UI-free so the trigger is directly testable: a foreground Shell starts expanded, meaning
/// `expanded` itself does not change when its final result arrives. A newly available truncated
/// result must still produce a different task identity, while live output snapshots (which change
/// only `result`) must not restart the fetch task four times a second.
public struct ToolPayloadResolutionKey: Equatable, Sendable {
    public let inputSeq: Int?
    public let resultSeq: Int?

    public init(card: ToolCard, expanded: Bool, needsWholeInput: Bool = false, needsWholeResult: Bool = false) {
        inputSeq = (expanded || needsWholeInput) && card.inputTruncated ? card.inputSeq : nil
        resultSeq = (expanded || needsWholeResult) && card.resultTruncated ? card.resultSeq : nil
    }
}

/// A background shell the agent launched with Bash(run_in_background).
public struct BackgroundProc: Equatable, Sendable, Identifiable, Codable {
    public let id: String
    /// The raw command that was launched (web parity: `BgShell.command`). When a `description`
    /// supplies the row title, the command surfaces in the row's expanded body instead of being lost.
    public var command: String?
    /// Optional human `description` from the Bash launch — the row title when present (web parity:
    /// `BgShell.description`), which frees `command` to show the real command below it. Defaulted so
    /// snapshots persisted before this field existed still decode (missing optional reads as nil).
    public var description: String? = nil
    public var status: String    // running | completed | failed | killed
    public var outputTail: String
    /// ISO-8601 of the launch (the surfacing tool_result / first background event) — powers the
    /// tray's "5m ago". Optional, so it's nil until an event carrying `ts` lands and old snapshots
    /// still decode (synthesized Codable reads a missing optional as nil). Web parity: `BgShell.startedTs`.
    public var startedAt: String? = nil
    /// What launched it: `shell` (Bash run_in_background), `agent` (an async Agent call) or
    /// `workflow` (a Workflow call). Nil on rows from before this existed and on a row known only
    /// from its end. Web parity: `BgShell.kind`.
    public var kind: String? = nil
    /// The runtime's own id for the task — the shell id, the agent id, the workflow's task id — read
    /// off the launch receipt. It is what a completion that names no tool_use id is matched by.
    public var taskId: String? = nil
    /// ISO-8601 of the end the runtime reported (the terminal background_task's time), nil while it
    /// runs and on rows from before this existed. The folded row shows an ended process until the
    /// person's next message (`BackgroundRowRule`). Web parity: `BgShell.endedAt`.
    public var endedAt: String? = nil
    /// Why a killed one was killed, as its terminal background_task names it: a runner-hosted job's
    /// `requested` (the agent's bg_kill), `stopped_by_owner`, `runner_shutdown`, `session_cancelled`, …
    /// Web parity: `BgShell.reason`.
    public var reason: String? = nil
    /// A runner-hosted job's exit code, as its terminal background_task names it; nil for one killed
    /// before it exited. Web parity: `BgShell.exitCode`.
    public var exitCode: Int? = nil
    /// Whether the session's owner can stop it from the app (POST /sessions/:id/background/jobs/:jobId/stop):
    /// a running `job` whose runner can do it. Stated only by GET /sessions/:id/background; nil reads as
    /// not stoppable. Web parity: `BgShell.stoppable`.
    public var stoppable: Bool? = nil

    public init(id: String, command: String?, description: String? = nil, status: String, outputTail: String,
                startedAt: String? = nil, kind: String? = nil, taskId: String? = nil, endedAt: String? = nil,
                reason: String? = nil, exitCode: Int? = nil, stoppable: Bool? = nil) {
        self.id = id
        self.command = command
        self.description = description
        self.status = status
        self.outputTail = outputTail
        self.startedAt = startedAt
        self.kind = kind
        self.taskId = taskId
        self.endedAt = endedAt
        self.reason = reason
        self.exitCode = exitCode
        self.stoppable = stoppable
    }
}

/// A live tool-permission / question / plan prompt awaiting a human decision.
public struct PendingApproval: Equatable, Sendable, Identifiable, Codable {
    public enum Kind: String, Sendable, Codable { case tool, question, plan }
    public let id: String
    public var kind: Kind
    public var toolName: String?
    public var input: JSONValue?
    /// Settings › Translation (3A): what the card shows in the owner's language. Draw `shownInput`;
    /// `input` stays the English the engine sent.
    public var translation: ApprovalTranslation?
    /// The engine's call it asks about, where the server named it: an answered question's record
    /// keeps the card's translation under it.
    public var toolUseId: String?
    /// `input` as the card shows it — translated where the server translated it.
    public var shownInput: JSONValue? { ApprovalTranslation.shownInput(input, translation) }
    public init(id: String, kind: Kind, toolName: String?, input: JSONValue?,
                translation: ApprovalTranslation? = nil, toolUseId: String? = nil) {
        self.translation = translation
        self.toolUseId = toolUseId
        self.id = id
        self.kind = kind
        self.toolName = toolName
        self.input = input
    }
}
