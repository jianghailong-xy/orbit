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
    case interrupt(id: String, seq: Int, runnerRestart: Bool = false, runnerUpdate: RunnerUpdateCut? = nil, ts: String? = nil)
    case error(id: String, message: String, ts: String? = nil)
    /// A sign-in failure, rendered as a remedy card rather than an error line: the runtime reports
    /// it as ordinary assistant text (or an `error` event, when the engine never got to spawn), but
    /// the fix is a human action — so the transcript offers the sign-in instead of a diagnosis.
    case authError(id: String, message: String, ts: String? = nil)
    /// A failure that fixes itself — a spent quota, or the provider briefly unable to answer. Also
    /// plain assistant text, but neither an error to act on nor a reply: a pause, with a retry the
    /// server has already armed.
    case autoRetry(AutoRetryNotice)
    /// A turn on Orbit's own models that the free use or the day's limit stopped (web `OrbitModelsStopNode`).
    case orbitModelsStop(OrbitModelsStopNotice)
    /// A heads-up carried on a `system` event (`payload.notice`): the turn worked, but something
    /// about it needs saying — the session moved to another account in its pool, fell back to the
    /// runner's own login, left edits in the shared checkout, or Antigravity ended the turn with
    /// steps still in progress. A calm note, not an error: nothing is broken (web parity:
    /// `NoticeNode`). `accountSwitch`: a notice `TranscriptSettlement` mutes once the conversation
    /// moves past it (`pool-member-switched`, `antigravity-steps-incomplete`).
    case notice(id: String, message: String, accountSwitch: Bool = false, ts: String? = nil)
    /// A runtime diagnostic its runner marked recoverable: an auxiliary path degraded while the turn
    /// went on (Codex failing to refresh its model catalog, say). Quieter than a notice, as web's
    /// `.chat-notice.chat-diagnostic` draws it: only the mark keeps the warning tone.
    case diagnostic(DiagnosticNotice)
    /// A main checkout line (docs/main-checkout-git-contract.md §7): the card for files that appeared in
    /// the main checkout during a worktree turn, or one action's result. Read from a `system` event's
    /// `noticeKind`, so it never falls back to the generic notice row.
    case mainCheckout(MainCheckoutNoticeItem)
    /// The session went on from here on another engine: plain text, for nothing is wrong.
    case engineSwitch(EngineSwitchLine)

    public var id: String {
        switch self {
        case .user(let b): return b.id
        case .assistant(let b): return b.id
        case .thinking(let b): return b.id
        case .toolCall(let c): return c.id
        case .interrupt(let id, _, _, _, _): return id
        case .error(let id, _, _): return id
        case .authError(let id, _, _): return id
        case .autoRetry(let n): return n.id
        case .orbitModelsStop(let n): return n.id
        case .notice(let id, _, _, _): return id
        case .diagnostic(let d): return d.id
        case .mainCheckout(let m): return m.id
        case .engineSwitch(let line): return line.id
        }
    }
}

/// One `main-checkout-changed` or `main-checkout-action-result` event, decoded.
///
/// Copy-on-Write backed by a single heap box (`Storage`) so `TranscriptItem` stays compact instead
/// of padding every item to the size of its largest optional notice structs.
public struct MainCheckoutNoticeItem: Equatable, Sendable, Codable, Identifiable {
    public static let changedKind = "main-checkout-changed"
    public static let resultKind = "main-checkout-action-result"

    private final class Storage: @unchecked Sendable {
        var fields: Fields
        init(_ fields: Fields) { self.fields = fields }
    }

    private struct Fields: Equatable, Sendable, Codable {
        let id: String
        let seq: Int
        let notice: String
        let changed: MainCheckoutChangedNotice?
        let result: MainCheckoutActionResult?
        var retry: MainCheckoutRetry? = nil
        var ts: String? = nil
    }

    private var storage: Storage

    private mutating func ensureUnique() {
        if !isKnownUniquelyReferenced(&storage) {
            storage = Storage(storage.fields)
        }
    }

    public var id: String { storage.fields.id }
    public var seq: Int { storage.fields.seq }
    /// The event's own sentence, for anywhere that draws only text.
    public var notice: String { storage.fields.notice }
    /// Set for the card.
    public var changed: MainCheckoutChangedNotice? { storage.fields.changed }
    /// Set for a result line.
    public var result: MainCheckoutActionResult? { storage.fields.result }
    /// GIT_IDENTITY_MISSING only: the refused action, sent again once set_identity is done.
    public var retry: MainCheckoutRetry? {
        get { storage.fields.retry }
        set { ensureUnique(); storage.fields.retry = newValue }
    }
    /// The event's `ts`: when the card was written, which decides whether the heartbeat can speak for it.
    public var ts: String? {
        get { storage.fields.ts }
        set { ensureUnique(); storage.fields.ts = newValue }
    }

    public init(id: String, seq: Int, notice: String, changed: MainCheckoutChangedNotice? = nil,
                result: MainCheckoutActionResult? = nil, retry: MainCheckoutRetry? = nil, ts: String? = nil) {
        self.storage = Storage(Fields(id: id, seq: seq, notice: notice, changed: changed,
                                      result: result, retry: retry, ts: ts))
    }

    public init(from decoder: Decoder) throws {
        self.storage = Storage(try Fields(from: decoder))
    }

    public func encode(to encoder: Encoder) throws {
        try storage.fields.encode(to: encoder)
    }

    public static func == (lhs: MainCheckoutNoticeItem, rhs: MainCheckoutNoticeItem) -> Bool {
        lhs.storage === rhs.storage || lhs.storage.fields == rhs.storage.fields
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
    public let ts: String?

    public init(id: String, label: String, text: String, message: String, repeats: Int = 1,
                component: String? = nil, code: String? = nil, ts: String? = nil) {
        self.id = id
        self.label = label
        self.text = text
        self.message = message
        self.repeats = repeats
        self.component = component
        self.code = code
        self.ts = ts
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
    /// Raw event timestamp string (`RunEvent.ts`) for `TranscriptItem.clock` / `ReceiptAnchor`.
    public let rawTs: String?
    /// How many identical failures in a row this card stands for (web `times`): agy says its network
    /// sentence up to three times a turn, and that is one outage. Nil for one — and for a snapshot
    /// written before the count existed, which decodes without it.
    public var times: Int?

    public init(id: String, message: String, variant: Variant, seq: Int,
                stale: Bool = false, afterUserMsg: Bool = false, ts: Date? = nil, rawTs: String? = nil,
                times: Int? = nil) {
        self.id = id
        self.message = message
        self.variant = variant
        self.seq = seq
        self.stale = stale
        self.afterUserMsg = afterUserMsg
        self.ts = ts
        self.rawTs = rawTs
        self.times = times
    }

    /// The runtime's sentence as the card quotes it: with its count when it came more than once.
    public var shownMessage: String {
        guard let times, times > 1 else { return message }
        return "\(message)  ×\(times)"
    }
}

/// One attachment ref carried on a user turn (`{id, mime, name}`). The durable `user` event echoes
/// these so the bubble can render image thumbnails / file chips after a reload — mirroring the web,
/// which reads `ev.payload.attachments`. The bytes are fetched on demand via GET /attachments/:id.
public struct TurnAttachment: Equatable, Sendable, Codable, Identifiable {
    public let id: String
    public let mime: String?
    public let name: String?
    /// The picture's size in pixels, upright, when the server knows it (an image uploaded since it
    /// was kept). nil on older events, other files and optimistic bubbles.
    public let width: Int?
    public let height: Int?
    public init(id: String, mime: String? = nil, name: String? = nil, width: Int? = nil, height: Int? = nil) {
        self.id = id
        self.mime = mime
        self.name = name
        self.width = width
        self.height = height
    }
    /// `width` × `height`, when both are there and positive.
    public var size: ImageSize? {
        guard let width, let height else { return nil }
        return ImageSize(width: width, height: height)
    }
    /// Inline-renderable image. An unknown mime (optimistic bubble, before the durable event lands)
    /// is treated as an image — the common case (the composer's primary attach path) — and the
    /// loader falls back to a file chip if the bytes don't decode.
    public var isImage: Bool { mime.map { $0.hasPrefix("image/") } ?? true }
    /// A video, which the bubble plays in place (web `AttachmentVideo`). Only a known `video/*` mime
    /// counts: an unknown one is still read as an image, as above.
    public var isVideo: Bool { mime?.lowercased().hasPrefix("video/") == true }
}

/// Copy-on-Write backed by a single heap box (`Storage`), like `Session` and `TaskItem`, so
/// `TranscriptItem` and `TranscriptRow` are not padded to the ~2 KB inline footprint of all 20
/// optional card payloads, array copies stay O(1) pointer retains, and unchanged equality
/// short-circuits in O(1).
public struct UserBubble: Equatable, Sendable, Codable {
    private final class Storage: @unchecked Sendable {
        var fields: Fields
        init(_ fields: Fields) { self.fields = fields }
    }

    private struct Fields: Equatable, Sendable, Codable {
        let id: String
        var text: String
        var attachments: [TurnAttachment]
        var ts: String?
        var clientTurnId: String?
        var turnId: String?
        var pending: Bool
        var queued: Bool
        var undelivered: Bool
        var note: String?
        var itemCard: OpenItemDelivery?
        var ownerAnswer: OwnerAnswer?
        var coordinatorDelivery: CoordinatorDelivery?
        var taskStart: TaskStart?
        var startedCard: ProjectStarted?
        var sessionMessage: SessionMessage?
        var externalSender: ExternalMessageFrom?
        var repliedTo: String?
        var sessionReplies: [SessionReply]?
        var reviewRequest: ConfirmationReviewRequestCard?
        var reviewReturn: ConfirmationReturnCard?
        var reviewAnswers: ConfirmationAnswersCard?
        var evidenceReview: EvidenceReviewCard?
        var evidenceSendBack: EvidenceSendBackCard?
        var runQuestion: RunQuestionCard?
        var runNotice: RunNoticeCard?
        var taskFailure: TaskFailureCard?
        var sessionOpening: SessionOpeningCard?
        var scheduledRun: ScheduledRunCard?
        var authoredByOrbit: Bool
        var steer: Bool
        var delivery: String?
        var withdrawable: Bool
        var shell: Bool
        var receipt: Bool
        var deliveryCode: String?
        var deliveryReason: String?
        var opensTurn: TurnOpening?
        var translation: TurnTranslation?
        var opening: Bool = false
        var notSentReason: String? = nil
        var awaitingModel: Bool = false
        var seq: Int? = nil

        // Tolerant decode so transcript snapshots written before `attachments`/`ts` existed still
        // rehydrate (those keys just default) instead of discarding the whole cached session.
        enum CodingKeys: String, CodingKey {
            case id, text, attachments, ts, clientTurnId, turnId, pending, queued, undelivered
            case note, steer, delivery, itemCard, ownerAnswer, coordinatorDelivery, taskStart, startedCard
            case sessionMessage, externalSender, repliedTo, sessionReplies
            case authoredByOrbit, reviewRequest, reviewReturn, reviewAnswers, withdrawable, shell
            case evidenceReview, evidenceSendBack, runQuestion, runNotice, taskFailure, sessionOpening, scheduledRun
            case receipt, deliveryCode, deliveryReason, opensTurn, translation, opening, notSentReason, seq
        }

        init(id: String, text: String, attachments: [TurnAttachment], ts: String?,
             clientTurnId: String?, turnId: String?, pending: Bool, queued: Bool,
             undelivered: Bool, note: String?, steer: Bool, delivery: String?, withdrawable: Bool,
             itemCard: OpenItemDelivery?, ownerAnswer: OwnerAnswer?,
             coordinatorDelivery: CoordinatorDelivery?, taskStart: TaskStart?,
             startedCard: ProjectStarted?, sessionMessage: SessionMessage?,
             externalSender: ExternalMessageFrom?, repliedTo: String?, sessionReplies: [SessionReply]?,
             authoredByOrbit: Bool, reviewRequest: ConfirmationReviewRequestCard?,
             reviewReturn: ConfirmationReturnCard?, reviewAnswers: ConfirmationAnswersCard?,
             evidenceReview: EvidenceReviewCard?, evidenceSendBack: EvidenceSendBackCard?,
             runQuestion: RunQuestionCard?, runNotice: RunNoticeCard?,
             taskFailure: TaskFailureCard?, sessionOpening: SessionOpeningCard?,
             scheduledRun: ScheduledRunCard?, shell: Bool, receipt: Bool,
             deliveryCode: String?, deliveryReason: String?,
             opensTurn: TurnOpening?, translation: TurnTranslation?,
             seq: Int? = nil) {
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
            self.repliedTo = repliedTo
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
            self.translation = translation
            self.seq = seq
        }

        init(from decoder: Decoder) throws {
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
            repliedTo = try? c.decodeIfPresent(String.self, forKey: .repliedTo)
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
            seq = try? c.decodeIfPresent(Int.self, forKey: .seq)
        }
    }

    private var storage: Storage

    private mutating func ensureUnique() {
        if !isKnownUniquelyReferenced(&storage) {
            storage = Storage(storage.fields)
        }
    }

    public var id: String { storage.fields.id }
    public var text: String {
        get { storage.fields.text }
        set { ensureUnique(); storage.fields.text = newValue }
    }
    /// Image/file attachments sent with this turn (web parity: rendered above the text).
    public var attachments: [TurnAttachment] {
        get { storage.fields.attachments }
        set { ensureUnique(); storage.fields.attachments = newValue }
    }
    /// Wall-clock of the source `user` event (ISO-8601), shown as a relative time under the bubble.
    /// Nil on the optimistic bubble until the durable event reconciles it.
    public var ts: String? {
        get { storage.fields.ts }
        set { ensureUnique(); storage.fields.ts = newValue }
    }
    /// Durable `run_event.seq` of the source `user` event, used to anchor in-session search hits
    /// directly onto this bubble. Nil on optimistic/queued bubbles and pre-existing snapshots.
    public var seq: Int? {
        get { storage.fields.seq }
        set { ensureUnique(); storage.fields.seq = newValue }
    }
    public var clientTurnId: String? {
        get { storage.fields.clientTurnId }
        set { ensureUnique(); storage.fields.clientTurnId = newValue }
    }
    /// Server-assigned turn id, learned from the POST /turns (or /resume) response. The durable
    /// `user` event echoes this on `ev.turnId` — not `clientTurnId` — so it's the key that
    /// reconciles the optimistic bubble (web parity). Nil until that response lands.
    public var turnId: String? {
        get { storage.fields.turnId }
        set { ensureUnique(); storage.fields.turnId = newValue }
    }
    /// Optimistically shown before the server's `user` event confirms it.
    public var pending: Bool {
        get { storage.fields.pending }
        set { ensureUnique(); storage.fields.pending = newValue }
    }
    /// True when this turn was sent while another was already in flight, so it's waiting its turn
    /// rather than being delivered immediately — drives a "Queued" indicator instead of "Sending…"
    /// (web parity). Captured once at send time; only read while `pending`.
    public var queued: Bool {
        get { storage.fields.queued }
        set { ensureUnique(); storage.fields.queued = newValue }
    }
    /// The run ended before this message was ever handed to the agent, so it never will be — the
    /// server drains still-queued turns when a session settles terminal, and says so with no event
    /// of its own. Replaces the "Sending…"/"Queued" indicator with "Not delivered" instead of
    /// leaving a message that is going nowhere looking like it is still on its way.
    public var undelivered: Bool {
        get { storage.fields.undelivered }
        set { ensureUnique(); storage.fields.undelivered = newValue }
    }
    /// What the apiserver recorded, when it stored this message's `user` event, as appended at
    /// delivery (`controlPlaneNote`), trimmed — see `splitRecordedNote`. Already out of `text`: it
    /// alone says where the person's words end. Nil when the event carried no note, and then the
    /// bubble is exactly what the runner echoed — nothing is read out of the text.
    public var note: String? {
        get { storage.fields.note }
        set { ensureUnique(); storage.fields.note = newValue }
    }
    /// An exception item's delivery, when the control plane recorded the item's own fields beside
    /// this turn's echo (`openItemDelivery`, see `OpenItemDelivery.parse`). This turn is nobody's
    /// message: the console draws the card instead of the bubble, with `text` — the paragraph
    /// written for the agent — folded inside it. Nil for every ordinary message, and for every
    /// delivery stored before the payload existed, which keeps the reading it has always had.
    public var itemCard: OpenItemDelivery? {
        get { storage.fields.itemCard }
        set { ensureUnique(); storage.fields.itemCard = newValue }
    }
    /// The owner's answer handed to the coordinator, when the control plane recorded which item and
    /// when this conversation was told beside the echo (`ownerAnswer`, see `OwnerAnswer.parse`). Nobody
    /// typed it either: the console draws the question's own Answered card where it holds that
    /// question's record (`OwnerAnswer.record`), and otherwise one line, "Sent to the coordinator ·
    /// 08:29" — each opening to `text`, the words written for the agent. Nil for every other turn, and
    /// for every answer stored before the payload existed, which keeps the reading it has always had.
    public var ownerAnswer: OwnerAnswer? {
        get { storage.fields.ownerAnswer }
        set { ensureUnique(); storage.fields.ownerAnswer = newValue }
    }
    /// A fact told to this session — a coordinator told of a committed fact, or a session the answer to
    /// its criteria proposal — when the control plane recorded what the line says and when it was sent
    /// beside the echo (`coordinatorDelivery`, see `CoordinatorDelivery.parse`). Nobody typed it either:
    /// the console draws one line, "Evidence revision 1 submitted: <task> · Sent to the coordinator ·
    /// 07:30 PM", that opens to `text` — the words written for the agent. Nil for every other turn, and
    /// for every delivery stored before the payload existed, which keeps the reading it has always had.
    public var coordinatorDelivery: CoordinatorDelivery? {
        get { storage.fields.coordinatorDelivery }
        set { ensureUnique(); storage.fields.coordinatorDelivery = newValue }
    }
    /// The turn that starts a task's run, when the control plane recorded the task its brief was built
    /// from beside the echo (`taskStart`, see `TaskStart.parse`). Nobody typed this turn either: the
    /// console draws the task as a card instead of the bubble, with `text` — the brief written for the
    /// agent — folded inside it. Nil for every other turn, and for every brief stored before the
    /// payload existed, which keeps the reading it has always had.
    public var taskStart: TaskStart? {
        get { storage.fields.taskStart }
        set { ensureUnique(); storage.fields.taskStart = newValue }
    }
    /// The message telling the coordinator its project was started, when the control plane recorded
    /// the facts beside this turn's echo (`projectStarted`, see `ProjectStarted.parse`). Nobody's
    /// message either: the console draws the card, with `text` folded inside it.
    public var startedCard: ProjectStarted? {
        get { storage.fields.startedCard }
        set { ensureUnique(); storage.fields.startedCard = newValue }
    }
    /// Another Orbit session's message, when the control plane recorded which session sent it beside
    /// this turn's echo (`sessionMessage`, see `SessionMessage.parse`). Somebody's words, but not the
    /// reader's: the console draws "From [that session]" instead of the owner's bubble. Nil for every
    /// turn the owner typed, and for every message stored before the payload existed.
    public var sessionMessage: SessionMessage? {
        get { storage.fields.sessionMessage }
        set { ensureUnique(); storage.fields.sessionMessage = newValue }
    }
    /// Somebody outside Orbit sent it — a connected Feishu group's member — as the control plane
    /// recorded beside the echo (`externalSender`, see `ExternalSender.parse`): still a bubble, headed
    /// `From Feishu · <name>` so it does not read as the owner's own. Nil for every other turn.
    public var externalSender: ExternalMessageFrom? {
        get { storage.fields.externalSender }
        set { ensureUnique(); storage.fields.externalSender = newValue }
    }
    /// The start of the message a Feishu reply was made to, as the control plane recorded it beside the echo
    /// (`repliedTo`, see `RepliedTo`): quoted at the top of the bubble. Nil for every other turn.
    public var repliedTo: String? {
        get { storage.fields.repliedTo }
        set { ensureUnique(); storage.fields.repliedTo = newValue }
    }
    /// The outcomes of this session's own requests the turn handed back, when the control plane
    /// recorded them beside the echo (`sessionReplies`, see `SessionReply.parse`). Nobody typed them:
    /// the console draws a reply card per outcome. Nil for every other turn.
    public var sessionReplies: [SessionReply]? {
        get { storage.fields.sessionReplies }
        set { ensureUnique(); storage.fields.sessionReplies = newValue }
    }
    /// A confirmation request handed to this conversation to review, and a reviewer's return handed
    /// to the run, when the control plane recorded them beside the echo (`confirmationReviewRequest`
    /// / `confirmationReturn`, see `ConfirmationReviewTurns.swift`). Orbit's turns, drawn as their
    /// cards. Nil for every other turn.
    public var reviewRequest: ConfirmationReviewRequestCard? {
        get { storage.fields.reviewRequest }
        set { ensureUnique(); storage.fields.reviewRequest = newValue }
    }
    public var reviewReturn: ConfirmationReturnCard? {
        get { storage.fields.reviewReturn }
        set { ensureUnique(); storage.fields.reviewReturn = newValue }
    }
    /// The owner's answers handed to this reviewer once they confirmed (`confirmationAnswers`, §7 Q5):
    /// drawn as `You confirmed`. Nil for every other turn.
    public var reviewAnswers: ConfirmationAnswersCard? {
        get { storage.fields.reviewAnswers }
        set { ensureUnique(); storage.fields.reviewAnswers = newValue }
    }
    /// Five more of Orbit's own turns (`OrbitTurnCards.swift`): a revision handed to the session that
    /// dispatched its task, a send-back's note handed to the run, a task run's question and its notify
    /// handed to the coordinator, and the opening of a session Orbit opened. Nil for every other turn.
    public var evidenceReview: EvidenceReviewCard? {
        get { storage.fields.evidenceReview }
        set { ensureUnique(); storage.fields.evidenceReview = newValue }
    }
    public var evidenceSendBack: EvidenceSendBackCard? {
        get { storage.fields.evidenceSendBack }
        set { ensureUnique(); storage.fields.evidenceSendBack = newValue }
    }
    public var runQuestion: RunQuestionCard? {
        get { storage.fields.runQuestion }
        set { ensureUnique(); storage.fields.runQuestion = newValue }
    }
    public var runNotice: RunNoticeCard? {
        get { storage.fields.runNotice }
        set { ensureUnique(); storage.fields.runNotice = newValue }
    }
    public var taskFailure: TaskFailureCard? {
        get { storage.fields.taskFailure }
        set { ensureUnique(); storage.fields.taskFailure = newValue }
    }
    public var sessionOpening: SessionOpeningCard? {
        get { storage.fields.sessionOpening }
        set { ensureUnique(); storage.fields.sessionOpening = newValue }
    }
    /// A scheduled run's opening turn, when the control plane recorded the run's card beside the echo
    /// (`scheduledRun`, `ScheduledRunCard.parse`): the `<scheduled-run>` block and the prompt, drawn as
    /// the run they start rather than as the owner's bubble. Nil for every other turn.
    public var scheduledRun: ScheduledRunCard? {
        get { storage.fields.scheduledRun }
        set { ensureUnique(); storage.fields.scheduledRun = newValue }
    }
    /// The control plane wrote this queued turn itself (`QueuedTurnInfo.authoredByOrbit`), so nobody
    /// typed it: taken off the queue unrun, it hands nothing back to the composer.
    public var authoredByOrbit: Bool {
        get { storage.fields.authoredByOrbit }
        set { ensureUnique(); storage.fields.authoredByOrbit = newValue }
    }
    /// Filed by the server as a steer: written into the turn that was already running rather than
    /// queued behind it. Not a variety of `queued` — the opposite of it: this message is not
    /// waiting for a turn of its own, and it can be taken back only until the engine reads it
    /// (`withdrawable`). Since it is answered by the turn it joined rather than by one of its own,
    /// `delivery` below is the only report it ever gets, so the indicator is shown for a steer
    /// where an ordinary message shows nothing. Learned from the POST response, and re-learned from
    /// the durable `user` event after a reload.
    public var steer: Bool {
        get { storage.fields.steer }
        set { ensureUnique(); storage.fields.steer = newValue }
    }
    /// How far this message got into the engine's conversation: the state its `user` event opened
    /// with, amended by each `user_delivery` after it (`SteerDelivery`). Nil for a transcript
    /// recorded before the runner reported delivery at all, and on every runtime that does not.
    public var delivery: String? {
        get { storage.fields.delivery }
        set { ensureUnique(); storage.fields.delivery = newValue }
    }
    /// The runner's word, on a steer's own `user` event, that its engine can drop it unread
    /// (claude's CLI can take a message back out of its queue and say whether it did) — so the
    /// bubble may offer to take it back while it waits (`SteerDelivery.offersWithdraw`). False on
    /// every other message, on an engine that cannot, and from a runner that predates it.
    public var withdrawable: Bool {
        get { storage.fields.withdrawable }
        set { ensureUnique(); storage.fields.withdrawable = newValue }
    }
    /// A `!cmd` still waiting on the queue (the send's own `shell`, or the listing's `kind`): it runs
    /// on the runner beside the engine, so it has no turn to be sent into (`PendingTray`'s Steer).
    /// False on every echo — the runner runs one as a Bash card, never as a user turn.
    public var shell: Bool {
        get { storage.fields.shell }
        set { ensureUnique(); storage.fields.shell = newValue }
    }
    /// All there is of this message is the server's durable receipt: written into a running turn, it
    /// was refused or stranded before any runner echoed it, so GET …/turns?view=active lists how it
    /// came out (`delivery`) and nothing in the transcript carries it. The queued tail draws it with
    /// why it did not land, and putting its words back discards the receipt
    /// (`ConsoleModel.putBack`). False on every other message.
    public var receipt: Bool {
        get { storage.fields.receipt }
        set { ensureUnique(); storage.fields.receipt = newValue }
    }
    /// The receipt's own code and reason, said in the sender's words by
    /// `SteerDelivery.failureExplanation`.
    public var deliveryCode: String? {
        get { storage.fields.deliveryCode }
        set { ensureUnique(); storage.fields.deliveryCode = newValue }
    }
    public var deliveryReason: String? {
        get { storage.fields.deliveryReason }
        set { ensureUnique(); storage.fields.deliveryReason = newValue }
    }
    /// This message opened a turn (`TurnOpening`), so the turn's head row is drawn under it. nil on
    /// a steer, an optimistic bubble not yet echoed, and every message read from a sub-agent.
    public var opensTurn: TurnOpening? {
        get { storage.fields.opensTurn }
        set { ensureUnique(); storage.fields.opensTurn = newValue }
    }
    /// Settings › Translation: what the owner typed and how far its translation got, `text` being
    /// the English the engine got (or, while held, the same words). Nil on every message translation
    /// was not involved in.
    public var translation: TurnTranslation? {
        get { storage.fields.translation }
        set { ensureUnique(); storage.fields.translation = newValue }
    }
    /// The session's opening prompt, while no runner has echoed it yet (`QueuedTurnInfo.opening`).
    /// The server keeps it, so neither the held tag (`HeldCancel.offers`) nor a failed translation's
    /// line (`SessionTranslation.offersCancel`) offers Cancel under it. False on every other message.
    public var opening: Bool {
        get { storage.fields.opening }
        set { ensureUnique(); storage.fields.opening = newValue }
    }
    /// Sent from here and not taken: the server refused it, or did not answer in time
    /// (`UserBubble.answerTimeout`). The bubble stays, `Not sent`, and this is why — the server's own
    /// words, or the timeout's. Nil on every other message, and cleared by Retry until the next answer
    /// (docs/mocks/composer-sending-bubble, board 04-native-parity; web `pending.state === 'notSent'`).
    public var notSentReason: String? {
        get { storage.fields.notSentReason }
        set { ensureUnique(); storage.fields.notSentReason = newValue }
    }
    /// A first message held under the offer of a model: `Not sent yet`, until the person chooses one. Only the
    /// new-session page draws it, so no snapshot carries it.
    public var awaitingModel: Bool {
        get { storage.fields.awaitingModel }
        set { ensureUnique(); storage.fields.awaitingModel = newValue }
    }

    public init(id: String, text: String, attachments: [TurnAttachment] = [], ts: String? = nil,
                clientTurnId: String? = nil, turnId: String? = nil, pending: Bool, queued: Bool = false,
                undelivered: Bool = false, note: String? = nil,
                steer: Bool = false, delivery: String? = nil, withdrawable: Bool = false,
                itemCard: OpenItemDelivery? = nil,
                ownerAnswer: OwnerAnswer? = nil, coordinatorDelivery: CoordinatorDelivery? = nil,
                taskStart: TaskStart? = nil,
                startedCard: ProjectStarted? = nil, sessionMessage: SessionMessage? = nil,
                externalSender: ExternalMessageFrom? = nil, repliedTo: String? = nil,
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
                opensTurn: TurnOpening? = nil, translation: TurnTranslation? = nil,
                seq: Int? = nil) {
        self.storage = Storage(Fields(
            id: id, text: text, attachments: attachments, ts: ts,
            clientTurnId: clientTurnId, turnId: turnId, pending: pending, queued: queued,
            undelivered: undelivered, note: note, steer: steer, delivery: delivery,
            withdrawable: withdrawable, itemCard: itemCard, ownerAnswer: ownerAnswer,
            coordinatorDelivery: coordinatorDelivery, taskStart: taskStart,
            startedCard: startedCard, sessionMessage: sessionMessage,
            externalSender: externalSender, repliedTo: repliedTo, sessionReplies: sessionReplies,
            authoredByOrbit: authoredByOrbit, reviewRequest: reviewRequest,
            reviewReturn: reviewReturn, reviewAnswers: reviewAnswers,
            evidenceReview: evidenceReview, evidenceSendBack: evidenceSendBack,
            runQuestion: runQuestion, runNotice: runNotice, taskFailure: taskFailure,
            sessionOpening: sessionOpening, scheduledRun: scheduledRun,
            shell: shell, receipt: receipt, deliveryCode: deliveryCode,
            deliveryReason: deliveryReason, opensTurn: opensTurn, translation: translation,
            seq: seq
        ))
    }

    public init(from decoder: Decoder) throws {
        self.storage = Storage(try Fields(from: decoder))
    }

    public func encode(to encoder: Encoder) throws {
        try storage.fields.encode(to: encoder)
    }

    public static func == (lhs: UserBubble, rhs: UserBubble) -> Bool {
        lhs.storage === rhs.storage || lhs.storage.fields == rhs.storage.fields
    }
}

public struct AssistantBubble: Equatable, Sendable, Codable {
    private final class Storage: @unchecked Sendable {
        var fields: Fields
        init(_ fields: Fields) { self.fields = fields }
    }

    private struct Fields: Equatable, Sendable, Codable {
        let id: String
        var text: String
        var streamingText: String
        var seq: Int?
        var turnId: String?
        var ts: String?
        var translation: ReplyTranslation? = nil
        var awaitsTranslation: Bool? = nil
    }

    private var storage: Storage

    private mutating func ensureUnique() {
        if !isKnownUniquelyReferenced(&storage) {
            storage = Storage(storage.fields)
        }
    }

    public var id: String { storage.fields.id }
    /// Finalized text (set by the durable `assistant` event or flushed at turn end).
    public var text: String {
        get { storage.fields.text }
        set { ensureUnique(); storage.fields.text = newValue }
    }
    /// Live-streaming buffer accumulated from `text_delta` (animation only, pre-finalize).
    public var streamingText: String {
        get { storage.fields.streamingText }
        set { ensureUnique(); storage.fields.streamingText = newValue }
    }
    public var seq: Int? {
        get { storage.fields.seq }
        set { ensureUnique(); storage.fields.seq = newValue }
    }
    public var turnId: String? {
        get { storage.fields.turnId }
        set { ensureUnique(); storage.fields.turnId = newValue }
    }
    /// The runner's clock on the event this row came from (`RunEvent.ts`), where the stream carried
    /// one. Kept so a row can say WHEN it happened rather than only that it did: a receipt drawn
    /// from a read long after the fact (a criteria decision answered in another window) is placed
    /// by comparing its own clock against the rows', the way web's `decisionReceiptAnchor` does.
    /// Nil while the bubble is still streaming, and on transcripts recorded before this existed.
    public var ts: String? {
        get { storage.fields.ts }
        set { ensureUnique(); storage.fields.ts = newValue }
    }
    /// Settings › Translation: this reply in the owner's language, or that its translation failed —
    /// from the event's own payload, or folded in from the live `translation` event.
    public var translation: ReplyTranslation? {
        get { storage.fields.translation }
        set { ensureUnique(); storage.fields.translation = newValue }
    }
    /// The turn it answers was opened by a message the owner wrote with translation on, so a reply
    /// with no `translation` yet is waiting for it ("Translates when the reply is done", 2A).
    public var awaitsTranslation: Bool? {
        get { storage.fields.awaitsTranslation }
        set { ensureUnique(); storage.fields.awaitsTranslation = newValue }
    }
    public var isFinalized: Bool { storage.fields.seq != nil }
    /// What the UI renders: finalized text if present, else the live buffer.
    public var displayText: String {
        let fields = storage.fields
        return fields.text.isEmpty ? fields.streamingText : fields.text
    }

    public init(id: String, text: String, streamingText: String, seq: Int? = nil,
                turnId: String? = nil, ts: String? = nil,
                translation: ReplyTranslation? = nil, awaitsTranslation: Bool? = nil) {
        self.storage = Storage(Fields(id: id, text: text, streamingText: streamingText, seq: seq,
                                      turnId: turnId, ts: ts, translation: translation,
                                      awaitsTranslation: awaitsTranslation))
    }

    public init(from decoder: Decoder) throws {
        self.storage = Storage(try Fields(from: decoder))
    }

    public func encode(to encoder: Encoder) throws {
        try storage.fields.encode(to: encoder)
    }

    public static func == (lhs: AssistantBubble, rhs: AssistantBubble) -> Bool {
        lhs.storage === rhs.storage || lhs.storage.fields == rhs.storage.fields
    }
}

public struct ThinkingBlock: Equatable, Sendable, Codable {
    private final class Storage: @unchecked Sendable {
        var fields: Fields
        init(_ fields: Fields) { self.fields = fields }
    }

    private struct Fields: Equatable, Sendable, Codable {
        let id: String
        var text: String
        var streamingText: String
        var seq: Int?
        var blocks: Int
        var startedTs: String?
        var finishedTs: String?
        var thinkingMs: Int?

        // Tolerant decode, like `UserBubble` above: a snapshot written before these keys existed still
        // rehydrates (they default) instead of discarding the whole cached session.
        enum CodingKeys: String, CodingKey {
            case id, text, streamingText, seq, blocks, startedTs, finishedTs, thinkingMs
        }

        init(id: String, text: String, streamingText: String, seq: Int?,
             blocks: Int, startedTs: String?, finishedTs: String?, thinkingMs: Int?) {
            self.id = id
            self.text = text
            self.streamingText = streamingText
            self.seq = seq
            self.blocks = blocks
            self.startedTs = startedTs
            self.finishedTs = finishedTs
            self.thinkingMs = thinkingMs
        }

        init(from decoder: Decoder) throws {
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

    private var storage: Storage

    private mutating func ensureUnique() {
        if !isKnownUniquelyReferenced(&storage) {
            storage = Storage(storage.fields)
        }
    }

    public var id: String { storage.fields.id }
    public var text: String {
        get { storage.fields.text }
        set { ensureUnique(); storage.fields.text = newValue }
    }
    public var streamingText: String {
        get { storage.fields.streamingText }
        set { ensureUnique(); storage.fields.streamingText = newValue }
    }
    public var seq: Int? {
        get { storage.fields.seq }
        set { ensureUnique(); storage.fields.seq = newValue }
    }
    /// How many adjacent blocks are folded into this one row. A provider closes a block per tool
    /// call — a DeepSeek turn closes 10 at the median, 51 at p90 — and a row each was a stack of
    /// identical lines rather than a record.
    public var blocks: Int {
        get { storage.fields.blocks }
        set { ensureUnique(); storage.fields.blocks = newValue }
    }
    /// The runner's clock on this stretch's first `thinking_delta` and on the durable event that
    /// closed it, so the folded row can say how long it took (`ThinkingSummary`). Absent on a
    /// stretch whose start this client never saw, and on transcripts recorded before these existed.
    public var startedTs: String? {
        get { storage.fields.startedTs }
        set { ensureUnique(); storage.fields.startedTs = newValue }
    }
    public var finishedTs: String? {
        get { storage.fields.finishedTs }
        set { ensureUnique(); storage.fields.finishedTs = newValue }
    }
    /// How long the runner timed the stretch, as stored on the durable event that closed it
    /// (`thinkingMs`), and summed when blocks fold. Unlike the two stamps above it survives a
    /// reload, so the row prefers it. Absent on a block an older runner stored.
    public var thinkingMs: Int? {
        get { storage.fields.thinkingMs }
        set { ensureUnique(); storage.fields.thinkingMs = newValue }
    }
    public var isFinalized: Bool { storage.fields.seq != nil }
    public var displayText: String {
        let fields = storage.fields
        return fields.text.isEmpty ? fields.streamingText : fields.text
    }

    public init(id: String, text: String, streamingText: String, seq: Int?,
                blocks: Int = 1, startedTs: String? = nil, finishedTs: String? = nil, thinkingMs: Int? = nil) {
        self.storage = Storage(Fields(id: id, text: text, streamingText: streamingText, seq: seq,
                                      blocks: blocks, startedTs: startedTs, finishedTs: finishedTs,
                                      thinkingMs: thinkingMs))
    }

    public init(from decoder: Decoder) throws {
        self.storage = Storage(try Fields(from: decoder))
    }

    public func encode(to encoder: Encoder) throws {
        try storage.fields.encode(to: encoder)
    }

    public static func == (lhs: ThinkingBlock, rhs: ThinkingBlock) -> Bool {
        lhs.storage === rhs.storage || lhs.storage.fields == rhs.storage.fields
    }
}

public enum ToolStatus: String, Equatable, Sendable, Codable {
    case running
    case ok
    case error
}

public struct ToolCard: Equatable, Sendable, Codable {
    private final class Storage: @unchecked Sendable {
        var fields: Fields
        init(_ fields: Fields) { self.fields = fields }
    }

    private struct Fields: Equatable, Sendable, Codable {
        let id: String        // toolUseId
        var name: String
        var input: JSONValue
        var result: String?
        var resultImages: [Data]
        var resultHasImage: Bool
        var status: ToolStatus
        var inputSeq: Int
        var inputTruncated: Bool
        var resultSeq: Int?
        var resultTruncated: Bool
        var ts: String?
        var resultTs: String?

        // Tolerant decode so transcript snapshots written before `resultImages` existed still rehydrate
        // (the key just defaults to empty) instead of discarding the whole cached session.
        enum CodingKeys: String, CodingKey {
            case id, name, input, result, resultImages, resultHasImage, status, inputSeq, inputTruncated, resultSeq, resultTruncated, ts,
                 resultTs
        }

        init(id: String, name: String, input: JSONValue, result: String?,
             resultImages: [Data], resultHasImage: Bool, status: ToolStatus,
             inputSeq: Int, inputTruncated: Bool,
             resultSeq: Int?, resultTruncated: Bool,
             ts: String?, resultTs: String? = nil) {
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
            self.resultTs = resultTs
        }

        init(from decoder: Decoder) throws {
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

    private var storage: Storage

    private mutating func ensureUnique() {
        if !isKnownUniquelyReferenced(&storage) {
            storage = Storage(storage.fields)
        }
    }

    public var id: String { storage.fields.id }
    public var name: String {
        get { storage.fields.name }
        set { ensureUnique(); storage.fields.name = newValue }
    }
    public var input: JSONValue {
        get { storage.fields.input }
        set { ensureUnique(); storage.fields.input = newValue }
    }
    public var result: String? {
        get { storage.fields.result }
        set { ensureUnique(); storage.fields.result = newValue }
    }
    /// Inline images carried by the tool_result — e.g. `Read` on a .png, or an MCP tool returning a
    /// screenshot. The reducer decodes each `image` content block's base64 payload into bytes here;
    /// the view turns them into a `PlatformImage`. Empty for the common text-only result. Web parity:
    /// the web transcript renders the same blocks inline via `resultImages()`.
    public var resultImages: [Data] {
        get { storage.fields.resultImages }
        set { ensureUnique(); storage.fields.resultImages = newValue }
    }
    /// Whether the result carried an image block at all — true even when `resultImages` is empty
    /// because the server dropped an oversized image's bytes (`MAX_IMAGE_PAYLOAD`). The card has a
    /// picture to open on because of this, and opening is what refetches it. Web parity: `hasResultImage`.
    public var resultHasImage: Bool {
        get { storage.fields.resultHasImage }
        set { ensureUnique(); storage.fields.resultHasImage = newValue }
    }
    public var status: ToolStatus {
        get { storage.fields.status }
        set { ensureUnique(); storage.fields.status = newValue }
    }
    /// seq of the `tool_use` event, and whether the server clipped its `input` to a preview.
    /// Expanding the card refetches the call whole (`APIClient.eventFull`).
    public var inputSeq: Int {
        get { storage.fields.inputSeq }
        set { ensureUnique(); storage.fields.inputSeq = newValue }
    }
    public var inputTruncated: Bool {
        get { storage.fields.inputTruncated }
        set { ensureUnique(); storage.fields.inputTruncated = newValue }
    }
    /// The same pair for the `tool_result` — a different event with its own seq.
    public var resultSeq: Int? {
        get { storage.fields.resultSeq }
        set { ensureUnique(); storage.fields.resultSeq = newValue }
    }
    public var resultTruncated: Bool {
        get { storage.fields.resultTruncated }
        set { ensureUnique(); storage.fields.resultTruncated = newValue }
    }
    /// The runner's clock on this call's `tool_use` event (`RunEvent.ts`), for the same reason
    /// `AssistantBubble.ts` is kept: a receipt arrives from a read rather than from the stream and
    /// is placed by comparing clocks.
    public var ts: String? {
        get { storage.fields.ts }
        set { ensureUnique(); storage.fields.ts = newValue }
    }
    /// The runner's clock on the `tool_result`: with `ts`, how long a Drive transfer took (`DriveTransfer`).
    public var resultTs: String? {
        get { storage.fields.resultTs }
        set { ensureUnique(); storage.fields.resultTs = newValue }
    }

    public init(id: String, name: String, input: JSONValue, result: String?,
                resultImages: [Data] = [], resultHasImage: Bool = false, status: ToolStatus,
                inputSeq: Int = 0, inputTruncated: Bool = false,
                resultSeq: Int? = nil, resultTruncated: Bool = false,
                ts: String? = nil) {
        self.storage = Storage(Fields(
            id: id, name: name, input: input, result: result,
            resultImages: resultImages, resultHasImage: resultHasImage, status: status,
            inputSeq: inputSeq, inputTruncated: inputTruncated,
            resultSeq: resultSeq, resultTruncated: resultTruncated, ts: ts
        ))
    }

    public init(from decoder: Decoder) throws {
        self.storage = Storage(try Fields(from: decoder))
    }

    public func encode(to encoder: Encoder) throws {
        try storage.fields.encode(to: encoder)
    }

    public static func == (lhs: ToolCard, rhs: ToolCard) -> Bool {
        lhs.storage === rhs.storage || lhs.storage.fields == rhs.storage.fields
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
    /// What launched it: `shell` (Bash run_in_background), `agent` (an async Agent call),
    /// `workflow` (a Workflow call), `job` (a bg_run) or `subagent` (an Orbit SubAgent's run, which
    /// `TranscriptState.backgroundProcesses` leaves out). Nil on rows from before this existed and on a row known only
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
///
/// Copy-on-Write backed by a single heap box (`Storage`) so `TranscriptRow` is not padded to the
/// ~240-byte inline footprint of `ApprovalTranslation`.
public struct PendingApproval: Equatable, Sendable, Identifiable, Codable {
    public enum Kind: String, Sendable, Codable { case tool, question, plan }

    private final class Storage: @unchecked Sendable {
        var fields: Fields
        init(_ fields: Fields) { self.fields = fields }
    }

    private struct Fields: Equatable, Sendable, Codable {
        let id: String
        var kind: Kind
        var toolName: String?
        var input: JSONValue?
        var translation: ApprovalTranslation?
        var toolUseId: String?
        var subagentRunId: String?
        var decider: CardDecider?
    }

    private var storage: Storage

    private mutating func ensureUnique() {
        if !isKnownUniquelyReferenced(&storage) {
            storage = Storage(storage.fields)
        }
    }

    public var id: String { storage.fields.id }
    public var kind: Kind {
        get { storage.fields.kind }
        set { ensureUnique(); storage.fields.kind = newValue }
    }
    public var toolName: String? {
        get { storage.fields.toolName }
        set { ensureUnique(); storage.fields.toolName = newValue }
    }
    public var input: JSONValue? {
        get { storage.fields.input }
        set { ensureUnique(); storage.fields.input = newValue }
    }
    /// Settings › Translation (3A): what the card shows in the owner's language. Draw `shownInput`;
    /// `input` stays the English the engine sent.
    public var translation: ApprovalTranslation? {
        get { storage.fields.translation }
        set { ensureUnique(); storage.fields.translation = newValue }
    }
    /// The engine's call it asks about, where the server named it: an answered question's record
    /// keeps the card's translation under it.
    public var toolUseId: String? {
        get { storage.fields.toolUseId }
        set { ensureUnique(); storage.fields.toolUseId = newValue }
    }
    /// The SubAgent run that asked, or nil for a card the session asked itself.
    public var subagentRunId: String? { storage.fields.subagentRunId }
    /// Who answers it, in a team only. The live event names nobody, so it comes with the REST read.
    public var decider: CardDecider? {
        get { storage.fields.decider }
        set { ensureUnique(); storage.fields.decider = newValue }
    }
    /// `input` as the card shows it — translated where the server translated it.
    public var shownInput: JSONValue? { ApprovalTranslation.shownInput(input, translation) }

    public init(id: String, kind: Kind, toolName: String?, input: JSONValue?,
                translation: ApprovalTranslation? = nil, toolUseId: String? = nil,
                subagentRunId: String? = nil, decider: CardDecider? = nil) {
        self.storage = Storage(Fields(id: id, kind: kind, toolName: toolName, input: input,
                                      translation: translation, toolUseId: toolUseId,
                                      subagentRunId: subagentRunId, decider: decider))
    }

    public init(from decoder: Decoder) throws {
        self.storage = Storage(try Fields(from: decoder))
    }

    public func encode(to encoder: Encoder) throws {
        try storage.fields.encode(to: encoder)
    }

    public static func == (lhs: PendingApproval, rhs: PendingApproval) -> Bool {
        lhs.storage === rhs.storage || lhs.storage.fields == rhs.storage.fields
    }
}
