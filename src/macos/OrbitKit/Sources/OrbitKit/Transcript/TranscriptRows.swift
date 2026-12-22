import Foundation

// The transcript's rows, flattened.
//
// The console draws from five independently-updating sources — history items, local `/status`
// cards, pending approvals, the working indicator, queued sends — and the view used to assemble
// them with an inline `if` and a nested `ForEach` INSIDE `ForEach(state.items)`, so a single
// `ForEach` element could yield 0, 1 or N rows and that count changed while other rows were
// inserted in the same update. SwiftUI's `List` is UICollectionView-backed on iOS, and that shape
// made its batch update miscount: NSInternalInconsistencyException out of
// `_endItemAnimationsWithInvalidationContext` ("invalid number of items in section") — the two
// TestFlight crashes on 0.1.2 (1299), one on the animated update path and one on the non-animated
// one, i.e. the row set itself was inconsistent, not the animation.
//
// Building the rows here gives the List a diff it can always reconcile — one row per element, from
// one consistent snapshot, every id unique — and makes the ordering unit-testable off-device.

/// A local-only command result rendered inline with the conversation. It deliberately stays out of
/// `TranscriptState`: `/status` never reaches the runner and therefore has no durable server event.
/// A card a page's chat hangs under one of the conversation's turns — a Drive chat's change group or overwrite
/// question (board drive-chat 02 ② ③, the web's `useDriveChatCards`): drawn after the last item of its turn, or under
/// the conversation when its turn is not among the items loaded. The transcript only places it; the page that hosts
/// the conversation draws it, by its id.
public struct TranscriptChatCard: Identifiable, Equatable, Sendable {
    public let id: String
    /// The turn it belongs to: the `turnId` the turn's opening message carries.
    public let turnId: String

    public init(id: String, turnId: String) {
        self.id = id
        self.turnId = turnId
    }
}

public struct LocalStatusCard: Identifiable, Equatable, Sendable {
    public let id: UUID
    public let rows: [ComposerStatusRow]
    /// The transcript item that was last when the command ran. Rendering after this stable id keeps
    /// later runner messages below the card instead of moving an old local result back to the tail.
    public let afterItemID: String?

    public init(id: UUID = UUID(), rows: [ComposerStatusRow], afterItemID: String? = nil) {
        self.id = id
        self.rows = rows
        self.afterItemID = afterItemID
    }
}

/// A standing question a project puts to its owner, delivered into the conversation it belongs to:
/// the held weakening proposal, the settlement confirmation, and the decision on one revision of a
/// task's completion evidence. None is an `Approval` and none stops a turn, so none can be rendered
/// at the tail the way a pending approval is — they sit where they arrived and later messages push
/// them up, which is exactly why the cross-session "needs you" bar now also points DOWN at them
/// inside their own session. The one exception, and why it is one, is `DeliveryAnchor`.
///
/// It carries an address and never any content: what the card shows is re-derived from the server
/// on every render (see OrbitKit's `CriteriaDecision.swift` and `EvidenceDecision.swift`), and a
/// copy kept here would be the one thing that design is buying its way out of.
public struct DeliveredDecisionCard: Identifiable, Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        /// One held loosening proposal, by the address the pending read publishes.
        case criteriaDecision(intentID: String)
        /// One answer to such a proposal, as the same read publishes it under `settled`.
        ///
        /// The row carries the answer ITSELF and not its address, unlike the question above it. A
        /// question is re-derived from the read on every render, because what a reader may do with
        /// it depends on what the project's ruler says now; an answer is a committed fact that
        /// cannot change, and the read carries only the most recent handful — a record that
        /// disappeared because the read's window slid would be the same defect as one that never
        /// survived a relaunch.
        case criteriaDecisionReceipt(settled: SettledCriteriaDecision)
        /// The one confirmation question a project has. There is never more than one.
        case acceptanceConfirmation
        /// "Start this project?" — asked of a project nobody has started, by the coordinator's
        /// request to start it (`START_REQUEST`), whose open item is the address: a new request is a
        /// new question, with its own suggestions, and replaces the card drawn for the old one.
        case startProject(itemID: String)
        /// "Is this project done?" — the coordinator asked its owner to record the project done
        /// (`DONE_REQUEST`), or its row says Record as done… — and, once the project is recorded
        /// done, that card's receipt. One per project, re-derived from the reads on every render
        /// (`ProjectDone.swift`): a request the coordinator filed again is this same card with the
        /// new request in it, as the browser's single card is.
        case projectDone
        /// "Why is this project not done?" — an OPEN project the projection does not call done, and
        /// nobody has asked to record it. One per project; it gives way to `projectDone` once a
        /// request arrives, the way the browser's card does.
        case projectNotDone
        /// "Confirm the new criteria?" — a started project whose criteria moved since the owner
        /// confirmed them. One per project, like the confirmation it re-asks, and re-derived from the
        /// confirmation read on every render: it lists what moved in the version standing NOW.
        case criteriaChange
        /// One recorded confirmation of a project's standard set, drawn where it was made. Not a
        /// question: nothing on it is pressable, and it stays for as long as the read publishes the
        /// record — the version somebody signed, which is not always the version standing now.
        ///
        /// The row carries the record ITSELF and not its address, like `criteriaDecisionReceipt`
        /// beside it and for the same reason: a question is re-derived from the read on every render
        /// because what a reader may do with it depends on what the ruler says now, while an answer
        /// is a committed fact that cannot change.
        case acceptanceConfirmationReceipt(confirmed: RecordedStandardSetConfirmation)
        /// One revision of one task's completion evidence. The revision is part of the address
        /// because the door's compare-and-set is against it: a newer revision is its own card. A
        /// revision waiting for a paused coordinator, or handed to it since, keeps this same card,
        /// anchored the same way — the card draws it folded, or as one line
        /// (`EvidenceDecisions.standing`).
        case evidenceDecision(taskID: String, evidenceRevision: String)
        /// One OWNER_CONFIRMED task's run waiting on its owner, by the report the door's
        /// compare-and-set is against: a later report is its own card, and the earlier one becomes a
        /// receipt (`OwnerConfirmation.swift`).
        case ownerConfirmation(taskID: String, requestID: String)
        /// A recorded owner decision, drawn where it was made. Not a question: nothing on it is
        /// pressable, and it stays for as long as the read publishes the decision.
        case ownerDecisionReceipt(taskID: String, decisionID: String)
        /// One answer to such a revision, as the same read publishes it under `decided`. Carries
        /// the answer itself, for the reason `criteriaDecisionReceipt` gives.
        case evidenceDecisionReceipt(decided: RecordedEvidenceDecision)
        /// The merge this project's branch is waiting to make into main, by the candidate the owner
        /// is being asked about (§3.6). The candidate is the address because a new one is a new
        /// question: the tasks it carries and the tree it was checked on are both different.
        case promotionApproval(promotionID: String)
        /// A merge this project has already MADE, drawn where it happened (§3.6) — the record the
        /// conversation it was made in is left with, which is not the candidate on offer above
        /// (`PromotionCards.receipts`).
        ///
        /// The row carries the merge ITSELF and not its address, like `criteriaDecisionReceipt` and
        /// for the same reason: a candidate is re-derived from the read on every render because what
        /// the branch is offering moves on, while a merge that has happened is terminal and
        /// immutable (`project_promotion_terminal_guard`) and carries its own `mergedSha`/`mergedAt`.
        /// The read serves the newest twenty of them, and a record falling out of that window is not
        /// a reason to take it out of the conversation it happened in.
        case promotionReceipt(promotion: ProjectPromotionView)
        /// One question the project's coordinator put to its owner (§5.2 R7), by the item the
        /// answer door takes — the same address the push payload and the Needs-you bar carry.
        case coordinatorQuestion(itemID: String)
        /// The record such a question became once it ended — answered, here or at another end, or
        /// withdrawn (§5.2 R10, R12; `CoordinatorQuestions.receipts`): drawn where it ended, in
        /// place of the question's card. Carries the record itself, for `criteriaDecisionReceipt`'s
        /// reason: the read serves the newest fifty, and one falling out of that window is not a
        /// reason to take it out of the conversation it was asked in.
        case coordinatorQuestionRecord(record: ProjectClosedQuestion)
        /// One exception that became the owner's without anybody asking, by the item the
        /// hand-back door takes (§7.5, mock 5's right column). The same address the push payload
        /// and the Needs-you banner carry, so a press that names the item lands on this row.
        case escalatedItem(itemID: String)
        /// The pause on the coordinator, by the item the resume door takes (§6.3 F-T4, mock 6 ①).
        case fusePause(itemID: String)
        /// One owner request this conversation filed (`OwnerRequests`), by its id: the whole card
        /// while it is pending, its one line once it has ended — drawn where it was asked, by its own
        /// `createdAt`, and re-read from the account's requests on every render.
        case ownerRequest(requestID: String)
        /// One batch of cross-project requests into the project this conversation coordinates
        /// (`CrossingBatches`), by its id (`crossing-batch-<first row>`): placed at its first row's
        /// `requestedAt` and re-read from the project's handoffs on every render, live or answered.
        case crossingBatch(batchID: String)
        /// A scheduled task's card this conversation asked (docs/scheduled-tasks-design.md §8.1, §4): the create
        /// card or an envelope card, by its request id, placed at its own `createdAt` and re-read from the
        /// conversation's `GET /sessions/:id/schedule-cards` on every render.
        case scheduleCard(requestID: String)
        /// The record a change inside the envelope left here (§4): "Changed Codex stable check: time 10:00 →
        /// 09:00 · Undo", placed at its own `createdAt`.
        case scheduleRecord(scheduleID: String, revision: Int)
        /// What that run reported, after its last event: placed at the run's end and gated on `!detached`.
        case scheduleRunReport(runID: String)
        /// A line recording a change of the session's permission mode, or a correction Claude refused
        /// (`PermissionModeLine.lines`), placed at its moment.
        case permissionModeLine(PermissionModeLine)

        /// Historical records obey the conversation's creation boundary when placed by moment.
        /// A promotion approval placed by moment is a blocked candidate's record; a `projectDone`
        /// placed by moment is a recorded done receipt.
        public var isRecord: Bool {
            switch self {
            case .criteriaDecisionReceipt, .evidenceDecisionReceipt,
                 .acceptanceConfirmationReceipt, .ownerDecisionReceipt, .promotionReceipt,
                 .coordinatorQuestionRecord, .promotionApproval, .projectDone, .permissionModeLine:
                return true
            default:
                return false
            }
        }

        /// Whether this card kind can represent a live actionable mid-stream blocker placed by
        /// moment (`escalatedItem`, `fusePause`, pending `ownerRequest`, pending `scheduleCard`,
        /// live `crossingBatch`). When its timestamp predates the loaded window while
        /// `canPageOlder == true`, a live blocker is routed to the dedicated reachable fallback
        /// slot rather than being stranded above `.loadOlder` or silently withheld. When settled
        /// (absent from `liveBlockerIDs`), it obeys `conversationCreatedAt` clean-start filtering.
        public var canBeLiveBlocker: Bool {
            switch self {
            case .escalatedItem, .fusePause, .ownerRequest, .scheduleCard, .crossingBatch:
                return true
            default:
                return false
            }
        }
    }

    /// Where this row belongs, which is the whole difference between a question and a record.
    public enum Placement: Equatable, Sendable {
        /// What a card delivered LIVE gets: after the transcript item that was last when it ARRIVED
        /// — the same anchoring `LocalStatusCard` uses, and for the same reason: a question
        /// delivered an hour ago must not walk back down to the tail every time somebody says
        /// something. Nil is not "unknown": it is a card that FOLLOWS the tail, which `build` renders
        /// below every item there is. `DeliveryAnchor` says which kind gets which, and why one does.
        case onArrival(afterItemID: String?)
        /// What a RECORD of something that happened gets: the door's own clock, which `build`
        /// resolves against the rows loaded AT RENDER TIME (`ReceiptAnchor.place`). A record has no
        /// arrival of its own on a device that was not there, so there is nothing to freeze at
        /// delivery: the same moment answers "which row" on every console, and answers it again
        /// when the window has moved.
        ///
        /// A record since conversation creation but older than every loaded row leads at the HEAD
        /// of the window — as close to where it happened as this device can get, and it walks into
        /// place as older pages arrive. NOT at the tail: that is where what is true NOW goes, and
        /// it is where these records used to pile up (`ReceiptAnchor.place` has the whole story).
        case at(String)
    }

    private final class Storage: Sendable {
        let kind: Kind
        let placement: Placement

        init(kind: Kind, placement: Placement) {
            self.kind = kind
            self.placement = placement
        }
    }

    private let storage: Storage

    public var kind: Kind { storage.kind }
    public var placement: Placement { storage.placement }

    public init(kind: Kind, placement: Placement) {
        self.storage = Storage(kind: kind, placement: placement)
    }

    /// The id-only spellings below want a row as a NAME (`Receipt.id`), not a placed one.
    public init(kind: Kind) {
        self.init(kind: kind, placement: .onArrival(afterItemID: nil))
    }

    public static func == (lhs: DeliveredDecisionCard, rhs: DeliveredDecisionCard) -> Bool {
        lhs.storage === rhs.storage
            || (lhs.storage.kind == rhs.storage.kind && lhs.storage.placement == rhs.storage.placement)
    }

    public var id: String {
        switch kind {
        // The web card's DOM id, in the same spelling, because both clients are pointed at it by
        // something else on screen and one vocabulary is cheaper than two.
        case .criteriaDecision(let intentID): return "criteria-decision-\(intentID)"
        // Beside the question's id rather than equal to it: for one intent both rows can be on
        // screen at once while the question is being let go of, and a duplicate id costs the List
        // its diff.
        case .criteriaDecisionReceipt(let settled):
            return "criteria-decision-receipt-\(settled.intentId)"
        case .acceptanceConfirmation:         return "acceptance-confirmation"
        case .startProject(let itemID):       return "start-project-\(itemID)"
        case .projectDone:                    return "project-done"
        case .projectNotDone:                 return "project-not-done"
        case .criteriaChange:                 return "criteria-change"
        // Beside the question's id rather than equal to it for `criteriaDecisionReceipt`'s reason:
        // for one confirmation both rows can be on screen at once — the record of the version that
        // was signed, and the card asking about the version standing now — and a duplicate id costs
        // the List its diff. Web's `ACCEPTANCE_RECEIPT_ID`, in the same spelling.
        case .acceptanceConfirmationReceipt:
            return "acceptance-confirmation-receipt"
        // The web evidence card's `decisionRowKey` spelling, taskId@evidenceRevision.
        case .evidenceDecision(let taskID, let evidenceRevision):
            return "evidence-decision-\(taskID)@\(evidenceRevision)"
        // The web confirmation card's `data-owner-confirmation` spelling, plus the task it belongs
        // to: two tasks can each have a card on screen in their own run's session, and the request
        // alone would still collide with a sibling window's.
        case .ownerConfirmation(let taskID, let requestID):
            return "owner-confirmation-\(taskID)@\(requestID)"
        // The web receipt's element key, `owner-decision-receipt:${decided.id}`.
        case .ownerDecisionReceipt(let taskID, let decisionID):
            return "owner-decision-receipt-\(taskID)@\(decisionID)"
        case .evidenceDecisionReceipt(let decided):
            return "evidence-decision-receipt-\(decided.id)"
        // The two owner cards, in the web's own DOM spelling (`question-<itemId>`), because the bar
        // above the transcript and the push that opens it both point at these by id.
        case .promotionApproval(let promotionID): return "promotion-\(promotionID)"
        // The web receipt's element id, `promotion-receipt-${promotion.promotionId}` — beside the
        // live card's id rather than equal to it: for one merge both rows can be on screen at once
        // while the card is being let go of, and a duplicate id costs the List its diff.
        case .promotionReceipt(let promotion):
            return "promotion-receipt-\(promotion.promotionId)"
        case .coordinatorQuestion(let itemID):    return "question-\(itemID)"
        case .coordinatorQuestionRecord(let record):
            return CoordinatorQuestions.Receipt(record: record).id
        // The exception cards' ids, in the web's own spelling too: `open-item-<itemId>` is what
        // `ProjectProgressStatus.tsx` gives the two exception cards, and `fuse-<itemId>` is what
        // the pause card gives itself.
        case .escalatedItem(let itemID):          return "open-item-\(itemID)"
        case .fusePause(let itemID):              return "fuse-\(itemID)"
        // The web card's DOM id, `owner-request-<id>`.
        case .ownerRequest(let requestID):        return "owner-request-\(PublicID.storageKey(requestID))"
        case .crossingBatch(let batchID):         return batchID
        case .scheduleCard(let requestID):        return "schedule-card-\(PublicID.storageKey(requestID))"
        case .scheduleRecord(let scheduleID, let revision):
            return "schedule-record-\(PublicID.storageKey(scheduleID))@\(revision)"
        case .scheduleRunReport(let runID):       return "schedule-run-report-\(PublicID.storageKey(runID))"
        case .permissionModeLine(let line):       return line.id
        }
    }
}

public extension TranscriptItem {
    /// The runner's clock on this row, when it carries one.
    ///
    /// Reasoning is stamped at both ends (`ThinkingBlock.startedTs`/`finishedTs`) and a closed one
    /// reads as when it FINISHED — the moment its row's words stopped being written. Nothing else
    /// carries a clock: an interrupt or an error row has no time of its own, which is why
    /// `ReceiptAnchor` takes the last row that HAS one rather than the row beside the moment.
    var clock: String? {
        switch self {
        case .user(let bubble):              return bubble.ts
        case .assistant(let bubble):         return bubble.ts
        case .thinking(let block):           return block.finishedTs ?? block.startedTs
        case .toolCall(let card):            return card.ts
        case .interrupt(_, _, _, _, let ts): return ts
        case .error(_, _, let ts):           return ts
        case .authError(_, _, let ts):       return ts
        case .autoRetry(let notice):         return notice.rawTs
        case .notice(_, _, _, let ts):       return ts
        case .diagnostic(let notice):        return notice.ts
        case .mainCheckout(let item):        return item.ts
        }
    }
}

/// Where a record that arrived from a READ — not from the stream — belongs in the conversation.
///
/// A card delivered live anchors to the item that was last when it ARRIVED. A record has no arrival
/// of its own on a device that was not there: the five records (`CriteriaDecisions.receipts`,
/// `EvidenceDecisions.receipts`, `AcceptanceConfirmations.receipt`, `OwnerConfirmations.receipts`,
/// `PromotionCards.receipts`) are derived from what the server publishes, on every console open and
/// every reload, so they are placed by the door's own clock against the rows' clocks instead. One
/// function, because two ends of one rule is how a phone and a browser come to disagree about where
/// the same answer happened.
///
/// ASKED AT RENDER TIME, NOT ONCE AT ADOPTION. What this answers is where the moment sits among the
/// rows THIS console holds RIGHT NOW — and the window moves: the caller keeps the newest
/// `maxWindowItems` rows and trims their head, so a row that was loaded when the read landed is
/// gone a day of conversation later. Freezing that row's id at adoption is what put the account
/// owner's `Decision recorded` cards at the bottom of a conversation they long predated (the iOS
/// report of 2026-09-22: this session, 3217 rows, the confirmation 1316 rows above the tail — the
/// row it was pinned to had been trimmed 316 rows earlier, and an anchor that cannot be placed
/// trails at the tail). Asking again every render makes the answer follow the window instead of
/// outliving it.
public enum ReceiptAnchor {
    /// Where a record belongs among the rows loaded right now.
    public enum Placement: Equatable, Sendable {
        /// After this row: the last row whose own clock is at or before the moment.
        case after(String)
        /// Since conversation creation but older than every loaded row. Drawn at the HEAD of
        /// the window once page 1 is loaded (`!canPageOlder`), or withheld/routed while older
        /// pages remain (`canPageOlder == true`).
        case beforeWindow
        /// Strictly newer than the newest loaded row while the window is detached (`newerCursor != nil`).
        /// Suppressed until the window pages forward past this moment.
        case afterWindow
        /// Older than the conversation itself. This record belongs to the previous conversation.
        case beforeConversation
        /// A stamp nothing can parse: a record nobody can place is not drawn in the wrong one.
        case unplaceable
    }

    /// The rows' own clocks, read ONCE for every record placed against them.
    ///
    /// Reading a clock is what this rule costs — an `ISO8601DateFormatter` parse, microseconds on a
    /// phone — and a render places every record against every row. Read per record, a coordinator's
    /// nineteen records over a full window (1,000 rows) were 19,000 parses on each update of the
    /// console — 2.8 s a render with that session's own tail replayed on Linux — and the account
    /// owner's iOS console froze on open (2026-09-23). Read once, it is one parse a row.
    ///
    /// A console keeps one per published state (`ConsoleModel.receiptClocks`) and hands it to
    /// `TranscriptRows.build`, so the rows are read once per update rather than once per body.
    public struct Clocks {
        fileprivate let rows: [(id: String, at: Date)]
        fileprivate let newestAt: Date?

        public init(_ items: [TranscriptItem]) {
            var list: [(id: String, at: Date)] = []
            list.reserveCapacity(items.count)
            var maxAt: Date?
            for item in items {
                guard let own = item.clock, let at = ThinkingSummary.date(own) else { continue }
                list.append((item.id, at))
                if let current = maxAt {
                    if at > current { maxAt = at }
                } else {
                    maxAt = at
                }
            }
            rows = list
            newestAt = maxAt
        }
    }

    /// Where `stamp` sits among the rows `clocks` was read from — the whole rule, and the only place
    /// it is stated.
    ///
    /// While `detached == true` (a middle `?at=` window with `newerCursor != nil`), moments
    /// strictly newer than the newest loaded item's clock return `.afterWindow` so future records
    /// do not stack at the bottom of the middle window.
    public static func place(_ clocks: Clocks, at stamp: String,
                             since createdAt: String? = nil,
                             detached: Bool = false) -> Placement {
        guard let at = ThinkingSummary.date(stamp) else { return .unplaceable }
        if let createdAt, let start = ThinkingSummary.date(createdAt), at < start {
            return .beforeConversation
        }
        if detached, let newestAt = clocks.newestAt, at > newestAt {
            return .afterWindow
        }
        var anchor: String?
        for row in clocks.rows where row.at <= at {
            anchor = row.id
        }
        guard let anchor else { return .beforeWindow }
        return .after(anchor)
    }

    /// The moment one record carries, for ordering the ones that are all above the window: the head
    /// of the transcript reads top-down oldest-first, like the conversation it is the head of.
    public static func ascending(_ a: String, _ b: String) -> Bool {
        ascending(ThinkingSummary.date(a), ThinkingSummary.date(b))
    }

    /// The same order over moments already read, for a sort that reads each one once rather than
    /// twice per comparison. A moment that cannot be read is ordered before nothing.
    public static func ascending(_ x: Date?, _ y: Date?) -> Bool {
        guard let x, let y else { return false }
        return x < y
    }
}

/// Where a card being delivered RIGHT NOW belongs — the other half of the rule `ReceiptAnchor`
/// states for a record that has a moment of its own.
///
/// Nearly every delivered card anchors to the item that was last when it arrived, and must: a
/// question delivered an hour ago walking back down to the tail every time somebody says something
/// is the thing the "needs you" bar points UP at. The owner-confirmation QUESTION is the one that
/// cannot be placed that way, because its arrival is not its own. It is delivered by a read the
/// CONTROL PLANE triggers — `adoptServerSnapshot` re-reads the moment the run's row moves — and
/// that snapshot reaches the device before this turn's own transcript rows do, so the item that was
/// last at delivery is the owner's question rather than the reply being asked about. Anchored
/// there, the card was drawn ABOVE the report it quotes: the account owner's beta v0.1.2-beta.77
/// screenshot, 2026-09-16 — `↑ Your question …`, the card, and only then the run's report.
///
/// It follows the tail instead, which is where the browser has always drawn it: a fixed slot after
/// the transcript (`WorkspaceView.tsx`'s `SessionOwnerConfirmationCard`), re-derived on every render
/// rather than frozen at delivery. That is the same guarantee, not a second one — the card sits
/// below its own report however late the report arrives.
///
/// An ANSWERED card is not this. It is a receipt: a record of a decision, which keeps the place it
/// was given (`adoptReceipts`) so a read coming round again cannot walk it down the conversation.
public enum DeliveryAnchor {
    /// The id `kind` anchors to, against the transcript as it stands this instant. Nil is a card
    /// that trails: `TranscriptRows.build` draws an unanchored question below every item.
    public static func onArrival(of kind: DeliveredDecisionCard.Kind,
                                 items: [TranscriptItem]) -> String? {
        switch kind {
        // Live open standing questions follow the tail (trailingDecisions, below recap and above
        // pending approvals), matching Web and Android. Once settled, they transition to `.at(...)`
        // timeline receipts anchored to their recorded moment.
        case .ownerConfirmation,
             .criteriaDecision,
             .evidenceDecision,
             .coordinatorQuestion,
             .startProject,
             .criteriaChange,
             .acceptanceConfirmation,
             .projectDone,
             .promotionApproval:
            return nil
        // Exhaustive rather than defaulted: a card added later has to say which of the two it is.
        // Mid-stream timestamped blockers (exceptions, owner requests, crossings, schedule cards)
        // and historical records are normally placed via `.at(moment)`; their arm here is the
        // fallback when a stamp cannot be parsed.
        case .criteriaDecisionReceipt, .projectNotDone,
             .acceptanceConfirmationReceipt,
             .ownerDecisionReceipt, .evidenceDecisionReceipt,
             .promotionReceipt,
             .coordinatorQuestionRecord, .escalatedItem, .fusePause, .ownerRequest, .crossingBatch,
             .scheduleCard, .scheduleRecord, .scheduleRunReport,
             .permissionModeLine:
            return items.last?.id
        }
    }

    /// Where an exception card belongs — the escalation that became the owner's, and the pause they
    /// are the only one who can lift: at its OWN moment, the point in the conversation it happened
    /// at.
    ///
    /// These two carry a clock the way the five records do (`ExceptionCards.moment`), and they are
    /// placed the same way, by `ReceiptAnchor` — because arrival is not theirs. A task failed, a
    /// clock ran out, and the read that publishes the item runs later still: anchored by arrival, a
    /// card that escalated thirty-four minutes ago landed wherever the reader happened to be when
    /// that read came back, which on a cold open is the tail. There it read `waiting 34m` under the
    /// newest message in the conversation — one card telling two different stories about when it
    /// happened. The account owner's iOS screenshot, 2026-09-22, is what that looks like; its
    /// counterpart for the records is `ReceiptAnchor`'s own note.
    ///
    /// Arrival stays the fallback for a stamp nothing can parse (see `onArrival`): unlike a record,
    /// which has a row of its own to be read from, this card is the only pressable thing here.
    public static func exception(_ row: ProjectOpenItemRow,
                                 items: [TranscriptItem]) -> DeliveredDecisionCard.Placement {
        let moment = ExceptionCards.moment(row)
        guard ThinkingSummary.date(moment) != nil else {
            return .onArrival(afterItemID: items.last?.id)
        }
        return .at(moment)
    }

    /// Where the merge card belongs — at the moment a check blocked the candidate, or wherever a
    /// question delivered right now goes (`onArrival`), which is the fallback this shares with
    /// `exception`.
    ///
    /// ONE OF THE FOUR STATES IS NOT A QUESTION. A candidate a check blocked is state D: nothing on
    /// the card is pressable, and what it says is what already happened and what happens next.
    /// Anchored by arrival it landed wherever the reader happened to be when the read came back —
    /// which, on a conversation opened afterwards, is the tail. The owner read
    /// `orbit/runner-web-714027 can’t merge into main yet` under the newest message of a
    /// conversation whose block had happened nine hours earlier and eleven messages before
    /// (2026-09-24), which is the same report the merge's record was fixed for on 2026-09-21 and the
    /// exceptions' on 2026-09-22.
    ///
    /// The moment is the row's own (`decided_at`), the instant the check refused it, and a candidate
    /// with no stamp this build can read trails the tail rather than being dropped — `blockedAt` is
    /// nil for every other state, so a candidate still asking is delivered the ordinary way.
    public static func promotion(_ view: ProjectPromotionView,
                                 items: [TranscriptItem]) -> DeliveredDecisionCard.Placement {
        guard let moment = PromotionCards.blockedAt(view),
              ThinkingSummary.date(moment) != nil else {
            return .onArrival(afterItemID: onArrival(of: .promotionApproval(promotionID: view.promotionId),
                                                     items: items))
        }
        return .at(moment)
    }
}

/// One rendered transcript row, whatever it was assembled from.
public enum TranscriptRow: Identifiable, Equatable, Sendable {
    /// What this conversation made as it started (`CreatedWorkspaceLine`): its first line.
    case createdWorkspace(CreatedWorkspaceLine)
    /// A successor coordinator's handoff from the one before it (board 02 ③): the note card and
    /// the waits that moved here, at the top of the conversation it opened.
    case handoffReceived(SessionCoordinatorHandoffReceived)
    /// A scheduled task's change conversation opening (§8.2, board 03-change): explicit prologue
    /// row shown only once page 1 is loaded (`!canPageOlder`).
    case scheduleChangeOpening
    /// A scheduled task's run strip (and optional not-started status card) at the head of its run
    /// session (§7.4): explicit prologue row shown only once page 1 is loaded (`!canPageOlder`).
    case scheduleRunStrip(runID: String)
    case loadOlder(cursor: Int, hiddenRecords: Int = 0)
    /// Section header introducing live actionable mid-stream blockers whose timestamp predates the
    /// loaded window while `canPageOlder == true`, keeping them reachable at the tail instead of
    /// stranding them above `.loadOlder`.
    case earlierBlockersHeader(count: Int)
    case item(TranscriptItem)
    /// How long a turn worked, or has been working: drawn under the message that opened it and over
    /// everything the turn wrote (`TurnHead`).
    case turnHead(TurnHeadLine)
    /// A stretch of work between two replies — settled thinking and tool calls — folded into one
    /// steps line (see `TranscriptRows.groupToolRuns`, `StepsSummary`).
    case steps([TranscriptItem])
    /// Two or more Agents (`mcp__orbit__delegate`) started one after another with nothing between them,
    /// drawn as one group (`SubagentGroup`, `TranscriptRows.groupAgents`).
    case agents([ToolCard])
    /// An agent's run of Drive transfers — `documents_put` or `documents_get` calls with nothing but settled
    /// thinking between them — drawn as one card with a bar, the speed and a row per file
    /// (`DriveTransfer`, `TranscriptRows.groupTransfers`; web parity: the `drive` item of `groupToolRuns`).
    case transfer(DriveTransfer.Kind, [ToolCard])
    /// Turns Orbit opened, each with everything drawn under it, folded into one row — a run of them
    /// into one group row (`OrbitExchangeFold`; web parity: `OrbitExchangeSolo` / `OrbitExchangeGroup`).
    case exchanges([OrbitExchange])
    case statusCard(LocalStatusCard)
    /// A card the hosting page's chat hangs under a turn (`TranscriptChatCard`).
    case chatCard(TranscriptChatCard)
    case decisionCard(DeliveredDecisionCard)
    case approval(PendingApproval)
    /// The conversation's last row while it is at rest (`RecapCard`): its recap, whole.
    case recap(RecapCard)
    case working
    case queued(UserBubble)
    case bottom

    /// A history row keeps its bare item id — that's what `scrollTo` targets (the prepend anchor,
    /// the sticky header's jump-back) and what `AnchorRow` reports as the top anchor. Every other
    /// kind is namespaced, so no two rows can collide however the sources move.
    ///
    /// A group takes the bare id of its first call rather than a namespaced one, and can do so
    /// without risking a collision because it *replaces* that call's own row. It has to: a prepend
    /// anchor is the id of the window's first item, which may well be a tool call, and a
    /// `scrollTo` at an id no row carries is a silent no-op — the reader's place, lost.
    public var id: String {
        switch self {
        case .createdWorkspace:      return "created-workspace"
        case .handoffReceived:       return "coordinator-handoff-received"
        case .scheduleChangeOpening: return "schedule-change-opening"
        case .scheduleRunStrip(let runID): return "schedule-run-strip-\(PublicID.storageKey(runID))"
        case .loadOlder(let cursor, _): return "load-older-\(cursor)"
        case .earlierBlockersHeader:    return "earlier-blockers-header"
        case .item(let item):        return item.id
        case .turnHead(let line):    return "turn-head-\(line.bubbleID)"
        case .steps(let items):      return items.first?.id ?? "steps-empty"
        // The bare id of its first call, for the steps line's reason.
        case .agents(let cards):     return cards.first?.id ?? "agents-empty"
        // The bare id of its first call, for the same reason.
        case .transfer(_, let cards): return cards.first?.id ?? "transfer-empty"
        // The bare id of the first turn's opening bubble, for `.steps`' reason: it replaces that
        // bubble's own row, and a scroll aimed at it must still land somewhere.
        case .exchanges(let turns):  return turns.first?.id ?? "exchanges-empty"
        case .statusCard(let card):  return "local-status-\(card.id)"
        case .chatCard(let card):    return "chat-card-\(card.id)"
        case .decisionCard(let card): return card.id
        case .approval(let appr):    return "approval-\(appr.id)"
        case .recap:                 return "session-recap"
        case .working:               return "working-indicator"
        case .queued(let bubble):    return "queued-\(bubble.id)"
        case .bottom:                return "transcript-bottom"
        }
    }

    /// Whether this row is a content row that participates in viewport tracking (`AnchorRow`:
    /// top-edge anchor + on-screen visibility). Excludes sentinel/chrome rows (`.loadOlder`,
    /// `.working`, `.bottom`) so spinners never claim the top anchor.
    public var tracksViewport: Bool {
        switch self {
        case .loadOlder, .working, .bottom:
            return false
        case .createdWorkspace, .handoffReceived, .scheduleChangeOpening, .scheduleRunStrip,
             .earlierBlockersHeader, .item, .turnHead,
             .steps, .agents, .transfer, .exchanges, .statusCard, .chatCard, .decisionCard,
             .approval, .recap, .queued:
            return true
        }
    }

    /// Whether this row directly represents `targetID` or folds it inside `.steps`, `.agents`,
    /// `.transfer`, or `.exchanges`. Used to resolve a pre-prepend anchor when boundary items
    /// merge into a folded row after an older history page arrives above them.
    public func containsRowOrItem(id targetID: String) -> Bool {
        if id == targetID { return true }
        switch self {
        case .steps(let items):
            return items.contains { $0.id == targetID }
        case .agents(let cards):
            return cards.contains { $0.id == targetID }
        case .transfer(_, let cards):
            return cards.contains { $0.id == targetID }
        case .exchanges(let turns):
            return turns.contains { $0.itemIDs.contains(targetID) }
        default:
            return false
        }
    }
}

public enum TranscriptRows {
    /// Flatten one snapshot into the rows to render, in web's order: history and the accepted head
    /// at its end, the Recap card of a conversation at rest, then pending approvals, then the
    /// working indicator, then queued sends, then the scroll-to-bottom target.
    ///
    /// `recap` is the caller's to decide (`RecapCard.make`, and whether it has stepped aside for
    /// this visit): this only places it — under everything the conversation said, and above the
    /// questions still trailing at the tail, which stay nearest the composer (web parity: the card
    /// is drawn after the transcript and before the cards that ask the owner something).
    ///
    /// `running` is whether the session's turn is running now, which is when the newest turn's head
    /// counts up (`TurnHead.label`).
    ///
    /// `createdWorkspace` is the conversation's first line, so it is above everything — and only once
    /// the first page is loaded: first means first, not the top of a window that starts later.
    /// `handoffReceived` (a successor coordinator's note card) follows it, by the same rule.
    /// Subtle muted label on the `.loadOlder` row when earlier historical records are withheld
    /// while older pages remain (`canPageOlder == true`).
    public static func hiddenRecordsLabel(_ count: Int) -> String? {
        guard count > 0 else { return nil }
        return count == 1 ? "1 earlier record" : "\(count) earlier records"
    }

    /// Section label introducing pre-window live actionable blockers routed to the reachable tail
    /// fallback slot while `canPageOlder == true`.
    public static func earlierBlockersLabel(_ count: Int) -> String {
        count == 1 ? "Earlier · still waiting on you" : "Earlier · \(count) still waiting on you"
    }

    /// Resolve a pre-prepend anchor ID to a rendered row ID in `rows`: returns `anchorID` directly
    /// when it kept its own row, or the enclosing `.steps` / `.agents` / `.transfer` / `.exchanges`
    /// row's `id` when a boundary item folded into a group row after older items joined ahead of it.
    public static func resolveAnchor(_ anchorID: String, in rows: [TranscriptRow]) -> String? {
        if rows.contains(where: { $0.id == anchorID }) { return anchorID }
        return rows.first(where: { $0.containsRowOrItem(id: anchorID) })?.id
    }

    private static func isLiveBlocker(_ card: DeliveredDecisionCard,
                                      liveBlockerIDs: Set<String>?) -> Bool {
        guard card.kind.canBeLiveBlocker else { return false }
        guard let liveBlockerIDs else { return true }
        return liveBlockerIDs.contains(card.id)
    }

    /// Whether a moment-placed card must obey `conversationCreatedAt` clean-start filtering:
    /// always true for historical records (including recorded `projectDone` and blocked
    /// `promotionApproval`), and true for terminal/settled states of dual-mode cards
    /// (`escalatedItem`, `fusePause`, `ownerRequest`, `scheduleCard`, `crossingBatch`) when
    /// `liveBlockerIDs` excludes them.
    public static func obeysConversationStart(_ card: DeliveredDecisionCard,
                                              liveBlockerIDs: Set<String>?) -> Bool {
        if card.kind.isRecord { return true }
        guard card.kind.canBeLiveBlocker, let liveBlockerIDs else { return false }
        return !liveBlockerIDs.contains(card.id)
    }

    public static func build(state: TranscriptState,
                             statusCards: [LocalStatusCard],
                             canPageOlder: Bool,
                             showWorkingIndicator: Bool,
                             running: Bool = false,
                             decisionCards: [DeliveredDecisionCard] = [],
                             clocks known: ReceiptAnchor.Clocks? = nil,
                             detached: Bool = false,
                             liveBlockerIDs: Set<String>? = nil,
                             conversationCreatedAt: String? = nil,
                             recap: RecapCard? = nil,
                             foldExchanges: Bool = true,
                             watchName: ((WatchWake, WatchWakeTarget) -> String?)? = nil,
                             handoffReceived: SessionCoordinatorHandoffReceived? = nil,
                             createdWorkspace: CreatedWorkspaceLine? = nil,
                             scheduleChangeOpening: Bool = false,
                             scheduleRunStripID: String? = nil,
                             undeliveredRetry: UserBubble? = nil,
                             replacedAcceptedID: String? = nil,
                             chatCards: [TranscriptChatCard] = []) -> [TranscriptRow] {
        var rows: [TranscriptRow] = []
        rows.reserveCapacity(max(16, state.items.count / 4 + 8))
        if let createdWorkspace, !canPageOlder { rows.append(.createdWorkspace(createdWorkspace)) }
        // The note the conversation opened with, by the same rule: first, once the first page is in.
        if let handoffReceived, !canPageOlder { rows.append(.handoffReceived(handoffReceived)) }
        // Schedule conversation prologues: explicit `!canPageOlder` prologue rows, never `.at(...)` cards.
        if scheduleChangeOpening, !canPageOlder { rows.append(.scheduleChangeOpening) }
        if let scheduleRunStripID, !canPageOlder { rows.append(.scheduleRunStrip(runID: scheduleRunStripID)) }
        // A command run before the first transcript event belongs above events that arrive later;
        // the rest are placed after the item that was last at invocation time.
        var anchored: [String: [LocalStatusCard]] = [:]
        if !statusCards.isEmpty {
            for card in statusCards {
                guard let anchor = card.afterItemID else { rows.append(.statusCard(card)); continue }
                anchored[anchor, default: []].append(card)
            }
        }
        // A delivered decision card follows `placement`: a QUESTION sits where it arrived — and one
        // whose row it cannot place trails at the TAIL rather than being lost, because it is still
        // waiting on somebody. A RECORD is resolved against the rows loaded right now:
        // - When `!canPageOlder` (page 1 loaded), `.beforeWindow` records lead at the HEAD.
        // - When `canPageOlder == true`, historical `.beforeWindow` records are withheld (never
        //   piled above `.loadOlder`), while live actionable mid-stream blockers route to a
        //   dedicated reachable fallback section at the tail until their page is loaded.
        // - When `detached == true` (a middle `?at=` window), `.at(moment)` placements strictly
        //   newer than the newest loaded item's clock (`.afterWindow`) are suppressed.
        var anchoredDecisions: [String: [DeliveredDecisionCard]] = [:]
        var trailingDecisions: [DeliveredDecisionCard] = []
        var headRecords: [DeliveredDecisionCard] = []
        var earlierLiveBlockers: [DeliveredDecisionCard] = []
        var seenEarlierBlockerIDs: Set<String> = []
        var seenHiddenRecordIDs: Set<String> = []
        var cards: [DeliveredDecisionCard] = []
        if !decisionCards.isEmpty {
            // Every record is placed against the same rows, so their clocks are read once — and only
            // when there is a record to place (`ReceiptAnchor.Clocks`) and the caller has not read them.
            var clocks: ReceiptAnchor.Clocks? = known
            // A question's record that a turn of this conversation draws itself — the turn handing the
            // owner's answer to the coordinator is that question's card, where the coordinator was told
            // (`OwnerAnswer.handedOver`) — is not drawn a second time at the moment it was answered.
            // Likewise, a project-start confirmation receipt (`startedWith != nil`) is folded into the
            // conversation's `ProjectStartedCard` turn when one is present (`ProjectStarted.hasConfirmationStart`).
            var handedOver: Set<String>?
            var startHandedOver: Bool?
            cards = decisionCards.filter { card in
                switch card.kind {
                case .coordinatorQuestionRecord(let record):
                    let keys = handedOver ?? OwnerAnswer.handedOver(state)
                    handedOver = keys
                    return !keys.contains(OwnerAnswer.itemKey(record.itemId))
                case .acceptanceConfirmationReceipt(let confirmed):
                    guard confirmed.startedWith != nil else { return true }
                    let started = startHandedOver ?? ProjectStarted.hasConfirmationStart(state)
                    startHandedOver = started
                    return !started
                default:
                    return true
                }
            }
            for card in cards {
                // Schedule run reports are epilogues and never render inside a detached middle window.
                if case .scheduleRunReport = card.kind, detached { continue }
                switch card.placement {
                case .onArrival(nil):
                    trailingDecisions.append(card)
                case .onArrival(let anchor?):
                    anchoredDecisions[anchor, default: []].append(card)
                case .at(let moment):
                    let read = clocks ?? ReceiptAnchor.Clocks(state.items)
                    clocks = read
                    let since = Self.obeysConversationStart(card, liveBlockerIDs: liveBlockerIDs)
                        ? conversationCreatedAt : nil
                    switch ReceiptAnchor.place(read, at: moment,
                                               since: since,
                                               detached: detached) {
                    case .after(let anchor):
                        anchoredDecisions[anchor, default: []].append(card)
                    case .beforeWindow:
                        if !canPageOlder {
                            headRecords.append(card)
                        } else if Self.isLiveBlocker(card, liveBlockerIDs: liveBlockerIDs) {
                            if seenEarlierBlockerIDs.insert(card.id).inserted {
                                earlierLiveBlockers.append(card)
                            }
                        } else {
                            seenHiddenRecordIDs.insert(card.id)
                        }
                    case .afterWindow, .beforeConversation, .unplaceable:
                        break
                    }
                }
            }
        }
        // Oldest first: once page 1 is loaded (`!canPageOlder`), records between conversation
        // creation and the first event lead at the head of the transcript.
        // Each moment is read once, before the sort, not twice per comparison inside it.
        if !headRecords.isEmpty {
            let headMoments: [(card: DeliveredDecisionCard, at: Date?)] = headRecords.map { card in
                guard case .at(let moment) = card.placement else { return (card, nil) }
                return (card, ThinkingSummary.date(moment))
            }
            rows.append(contentsOf: headMoments
                .sorted { ReceiptAnchor.ascending($0.at, $1.at) }
                .map { TranscriptRow.decisionCard($0.card) })
        }
        // While older pages remain, `.loadOlder` leads without historical records piled above it,
        // carrying the count of earlier records withheld from the head.
        if canPageOlder {
            rows.append(.loadOlder(cursor: state.oldestSeq ?? 0, hiddenRecords: seenHiddenRecordIDs.count))
        }
        // A chat's cards go after the last item of their turn: a turn runs from the message that opened it (the one
        // carrying its `turnId`) to the next one that opens another.
        var anchoredChat: [String: [TranscriptChatCard]] = [:]
        var trailingChat: [TranscriptChatCard] = []
        if !chatCards.isEmpty {
            var lastOfTurn: [String: String] = [:]
            var turn: String?
            for item in state.items {
                if case .user(let bubble) = item, let id = bubble.turnId { turn = PublicID.storageKey(id) }
                if let turn { lastOfTurn[turn] = item.id }
            }
            for card in chatCards {
                if let anchor = lastOfTurn[PublicID.storageKey(card.turnId)] {
                    anchoredChat[anchor, default: []].append(card)
                } else {
                    trailingChat.append(card)
                }
            }
        }
        let turnHeads = TurnHead.lines(state)
        let hasPendingApprovals = !state.pendingApprovals.isEmpty
        // Fold runs of steps inline while walking `state.items` — identical to calling
        // `groupToolRuns(rows)` afterwards, without materializing thousands of intermediate
        // `.item` rows only to collapse them in a second pass. Track whether any Drive transfers,
        // multiple SubAgent delegate calls, or potential Orbit-opened turns were emitted so the
        // follow-up passes can be skipped entirely when absent.
        var stepRun: [TranscriptItem] = []
        var deferredAfterSteps: [TranscriptRow] = []
        var hasDriveTransfer = false
        var delegateCount = 0
        var hasPotentialOrbitTurn = false

        @inline(__always)
        func flushSteps() {
            if !stepRun.isEmpty {
                rows.append(.steps(stepRun))
                stepRun.removeAll(keepingCapacity: true)
            }
            if !deferredAfterSteps.isEmpty {
                rows.append(contentsOf: deferredAfterSteps)
                deferredAfterSteps.removeAll(keepingCapacity: true)
            }
        }

        let undeliveredInsertAt = undeliveredRetry != nil ? UndeliveredRetry.insertionIndex(in: state) : nil
        var emittedUndelivered = false
        for (index, item) in state.items.enumerated() {
            if let undeliveredRetry, index == undeliveredInsertAt {
                flushSteps()
                rows.append(.item(.user(undeliveredRetry)))
                emittedUndelivered = true
            }
            // An AskUserQuestion / ExitPlanMode tool card duplicates the live interactive approval
            // rendered below while the prompt still awaits an answer — show only the interactive
            // card until it resolves, after which this one is the historical record (web parity:
            // Transcript.tsx hides the read-only copy while `live && !result`).
            // A SubAgent's end turn draws nothing: its card is the end (`SubagentCardEnd`). Its turn's
            // head still follows, as it follows every turn that opened one.
            // So does a background job's end, new output or stall (board C1): the job is one card from
            // start to end (`BgJobCard`). The runner's launch pair for that job is the Background list's,
            // not the transcript's: the bg_run call is the card.
            switch item {
            case .user(let bubble):
                // The note is read for a SubAgent's end once, for both checks.
                let hidden: Bool
                if bubble.note != nil {
                    let subagent = SubagentFinishedText.parse(bubble.note)
                    hidden = SubagentCardEnd.drawsNothing(bubble, delivered: subagent)
                        || BgJobCard.drawsNothing(bubble, subagent: subagent)
                } else {
                    hidden = false
                }
                if !hidden {
                    flushSteps()
                    rows.append(.item(item))
                    if foldExchanges && !hasPotentialOrbitTurn && OrbitExchangeFold.mayFold(bubble) {
                        hasPotentialOrbitTurn = true
                    }
                }
                // Only a head with something to say gets a row: an empty one would still hold its insets.
                if !turnHeads.isEmpty, let line = turnHeads[bubble.id],
                   TurnHead.hasLabel(line, running: running) {
                    flushSteps()
                    rows.append(.turnHead(line))
                }
            case .toolCall(let card):
                if !BgJobCard.isRunnerJobLaunch(card)
                    && (!hasPendingApprovals || !Approvals.duplicatesPendingApproval(item, pendingApprovals: state.pendingApprovals)) {
                    if isGroupable(card) {
                        stepRun.append(item)
                    } else {
                        flushSteps()
                        rows.append(.item(item))
                        if DriveTransfer.kind(card.name) != nil {
                            hasDriveTransfer = true
                        } else if card.name == SubagentBlock.toolName {
                            delegateCount += 1
                        }
                    }
                }
            case .thinking(let block):
                if block.isFinalized {
                    stepRun.append(item)
                } else {
                    flushSteps()
                    rows.append(.item(item))
                }
            default:
                flushSteps()
                rows.append(.item(item))
            }

            if !anchored.isEmpty, let cards = anchored.removeValue(forKey: item.id) {
                flushSteps()
                for card in cards { rows.append(.statusCard(card)) }
            }
            if !anchoredDecisions.isEmpty, let cards = anchoredDecisions.removeValue(forKey: item.id) {
                let ordered: [DeliveredDecisionCard]
                if cards.count > 1 {
                    // Sort timed `.at(moment)` cards chronologically in place while keeping
                    // `.onArrival` cards in their original slots (e.g., an `.onArrival` question
                    // stays ahead of a later `.at(moment)` receipt anchored to the same item).
                    var sorted = cards
                    var timedSlots: [Int] = []
                    var timedEntries: [(card: DeliveredDecisionCard, at: Date, offset: Int)] = []
                    for (offset, card) in cards.enumerated() {
                        if case .at(let moment) = card.placement, let parsed = ThinkingSummary.date(moment) {
                            timedSlots.append(offset)
                            timedEntries.append((card, parsed, offset))
                        }
                    }
                    if timedEntries.count > 1 {
                        timedEntries.sort { ($0.at, $0.offset) < ($1.at, $1.offset) }
                        for (slot, entry) in zip(timedSlots, timedEntries) {
                            sorted[slot] = entry.card
                        }
                    }
                    ordered = sorted
                } else {
                    ordered = cards
                }
                if stepRun.isEmpty {
                    for card in ordered { rows.append(.decisionCard(card)) }
                } else {
                    for card in ordered { deferredAfterSteps.append(.decisionCard(card)) }
                }
            }
            if !anchoredChat.isEmpty, let cards = anchoredChat.removeValue(forKey: item.id) {
                flushSteps()
                for card in cards { rows.append(.chatCard(card)) }
            }
        }
        flushSteps()
        if let undeliveredRetry, !emittedUndelivered {
            rows.append(.item(.user(undeliveredRetry)))
        }
        // The accepted head waiting on its echo, drawn where that echo will land — after every item —
        // and as the transcript draws a user turn, so with no Cancel: the runner has it. Its row
        // carries the id the echo takes over (`appendUser`), so the echo replaces it in place rather
        // than removing one row and inserting another (web parity: `acceptedUserTurnEvent`, appended
        // after the last event).
        if !state.accepted.isEmpty {
            // The failed message's own head gives way to its undelivered bubble (`UndeliveredRetry`).
            for bubble in state.accepted where bubble.id != replacedAcceptedID {
                let subagent = SubagentFinishedText.parse(bubble.note)
                guard !SubagentCardEnd.drawsNothing(bubble, queued: true),
                      !SubagentCardEnd.drawsNothing(bubble, delivered: subagent),
                      !BgJobCard.drawsNothing(bubble, queued: true),
                      !BgJobCard.drawsNothing(bubble, subagent: subagent) else { continue }
                rows.append(.item(.user(bubble)))
                if foldExchanges && !hasPotentialOrbitTurn && OrbitExchangeFold.mayFold(bubble) {
                    hasPotentialOrbitTurn = true
                }
            }
        }
        // An anchor no longer in the window (its item was dropped — e.g. an optimistic bubble whose
        // send failed) would otherwise take the card down with it. Trail those instead of losing them.
        if !anchored.isEmpty {
            for card in statusCards where card.afterItemID.map({ anchored[$0] != nil }) == true {
                rows.append(.statusCard(card))
            }
        }
        // Same for a QUESTION whose anchor has been paged out of the window: it is still waiting on
        // somebody, so it is shown at the tail rather than dropped with the item it arrived after.
        // Only a question: a record's own moment was resolved against the rows above, and the two
        // other answers it can give — the head of the window, or nothing at all — are already told.
        if !anchoredDecisions.isEmpty {
            for card in cards {
                guard case .onArrival(let anchor?) = card.placement,
                      anchoredDecisions[anchor] != nil else { continue }
                trailingDecisions.append(card)
            }
        }
        // Only under a conversation there is something of: a window with nothing loaded yet has
        // nothing for the recap to sum up.
        if let recap, !state.items.isEmpty { rows.append(.recap(recap)) }
        // A chat's card whose turn is not among the items loaded: under the conversation, oldest first.
        if !trailingChat.isEmpty { rows.append(contentsOf: trailingChat.map(TranscriptRow.chatCard)) }
        // Live actionable blockers whose moment predates the loaded window while older pages remain:
        // surfaced in a clearly labeled reachable section at the tail until their page is loaded.
        if !earlierLiveBlockers.isEmpty {
            let blockerMoments: [(card: DeliveredDecisionCard, at: Date?)] = earlierLiveBlockers.map { card in
                guard case .at(let moment) = card.placement else { return (card, nil) }
                return (card, ThinkingSummary.date(moment))
            }
            rows.append(.earlierBlockersHeader(count: earlierLiveBlockers.count))
            rows.append(contentsOf: blockerMoments
                .sorted { ReceiptAnchor.ascending($0.at, $1.at) }
                .map { TranscriptRow.decisionCard($0.card) })
        }
        if !trailingDecisions.isEmpty { rows.append(contentsOf: trailingDecisions.map(TranscriptRow.decisionCard)) }

        // Approvals render as the agent's latest turn (web's AgentView puts the panel right after
        // the messages), the working indicator belongs to the RUNNING turn, and queued sends wait
        // behind it.
        if !state.pendingApprovals.isEmpty { rows.append(contentsOf: state.pendingApprovals.map(TranscriptRow.approval)) }
        if showWorkingIndicator { rows.append(.working) }
        // …except the reader's own messages still on their way, which the tray above the composer
        // holds instead (`PendingTray.holds`); what Orbit queued keeps its card here — but a SubAgent's
        // end waits on its own card (`SubagentCardEnd.queuedWake`), so the tail draws nothing for it, and
        // so does a background job's news, whose card says it waits (`BgJobCard.queuedWake`, board E1),
        // and an owner request's ending, whose request's card says where it stands
        // (`OwnerRequests.resolutionTurns`), unless it settled undelivered.
        if !state.queued.isEmpty {
            for bubble in state.queued {
                guard !PendingTray.holds(bubble),
                      !SubagentCardEnd.drawsNothing(bubble, queued: true),
                      !BgJobCard.drawsNothing(bubble, queued: true),
                      bubble.undelivered || OwnerRequests.resolutionTurnRequestId(bubble.text) == nil else { continue }
                rows.append(.queued(bubble))
            }
        }
        // Zero-height tail row: a stable `scrollTo` target that always sits below the last message
        // (the last item's own id moves as it streams).
        rows.append(.bottom)

        if hasDriveTransfer { rows = groupTransfers(rows) }
        if delegateCount > 1 { rows = groupAgents(rows) }
        // The turns Orbit opened, folded with their answers (`OrbitExchangeFold`), unless the caller
        // draws every row as it is — a static export, a sub-agent's own transcript.
        if foldExchanges && hasPotentialOrbitTurn { rows = OrbitExchangeFold.fold(rows, watchName: watchName) }

        // Ids are unique by construction above; a repeat could only come from a malformed stream
        // (two events sharing a tool_use id). Drop it rather than hand the List a diff that aborts.
        var seen = Set<String>(minimumCapacity: rows.count)
        var firstDuplicate: Int?
        for (index, row) in rows.enumerated() {
            if !seen.insert(row.id).inserted {
                firstDuplicate = index
                break
            }
        }
        guard let firstDuplicate else { return rows }
        var unique: [TranscriptRow] = []
        unique.reserveCapacity(rows.count - 1)
        unique.append(contentsOf: rows[..<firstDuplicate])
        for row in rows[(firstDuplicate + 1)...] where seen.insert(row.id).inserted {
            unique.append(row)
        }
        return unique
    }

    /// Fold everything a turn does between two things it says — its settled thinking and its tool
    /// calls, however few — into one steps line ("Thought for 15s, ran 2 shell commands"), so the
    /// replies read as one thread and the work between them as a sentence (web parity:
    /// `groupToolRuns` / `StepsLine` in Transcript.tsx).
    ///
    /// Anything that isn't a step ends the run, so a status card, a sentence, or an approval between
    /// two calls keeps them apart, exactly as the reader saw them happen. Thinking still being
    /// written is not a step yet: it keeps its own open row until it settles, then joins the line.
    static func groupToolRuns(_ rows: [TranscriptRow]) -> [TranscriptRow] {
        var out: [TranscriptRow] = []
        var run: [TranscriptItem] = []
        func flush() {
            if !run.isEmpty { out.append(.steps(run)) }
            run.removeAll()
        }
        for row in rows {
            if case .item(let item) = row, isStep(item) {
                run.append(item)
            } else {
                flush()
                out.append(row)
            }
        }
        flush()
        return out
    }

    /// Fold an agent's Drive transfers into one card: consecutive `documents_put` (or `documents_get`) calls, which
    /// `isGroupable` keeps out of the steps lines, with nothing between them but steps lines of settled thinking. That
    /// thinking is drawn under the card, so the calls stay together; anything else between two calls — a sentence, a
    /// shell command — starts a new card (web parity: `groupToolRuns`' `drive` item).
    static func groupTransfers(_ rows: [TranscriptRow]) -> [TranscriptRow] {
        var out: [TranscriptRow] = []
        out.reserveCapacity(rows.count)
        var kind: DriveTransfer.Kind?
        var run: [ToolCard] = []
        var held: [TranscriptRow] = []
        func flush() {
            if let kind, !run.isEmpty { out.append(.transfer(kind, run)) }
            out.append(contentsOf: held)
            kind = nil
            run.removeAll()
            held.removeAll()
        }
        for row in rows {
            if case .item(.toolCall(let card)) = row, let next = DriveTransfer.kind(card.name) {
                if next != kind { flush() }
                kind = next
                run.append(card)
            } else if !run.isEmpty, case .steps(let items) = row,
                      items.allSatisfy({ if case .thinking = $0 { return true } else { return false } }) {
                held.append(row)
            } else {
                flush()
                out.append(row)
            }
        }
        flush()
        return out
    }

    /// Fold Agents started together — two or more `delegate` calls in rows of their own, one after the
    /// other — into one group row. One alone keeps its own row; anything between two of them, a sentence
    /// or a steps line, keeps them apart.
    static func groupAgents(_ rows: [TranscriptRow]) -> [TranscriptRow] {
        var out: [TranscriptRow] = []
        out.reserveCapacity(rows.count)
        var run: [ToolCard] = []
        func flush() {
            if run.count > 1 { out.append(.agents(run)) } else { out.append(contentsOf: run.map { .item(.toolCall($0)) }) }
            run.removeAll()
        }
        for row in rows {
            if case .item(.toolCall(let card)) = row, card.name == SubagentBlock.toolName {
                run.append(card)
            } else {
                flush()
                out.append(row)
            }
        }
        flush()
        return out
    }

    private static func isStep(_ item: TranscriptItem) -> Bool {
        switch item {
        case .thinking(let block): return block.isFinalized
        case .toolCall(let card):  return isGroupable(card)
        default:                   return false
        }
    }

    /// A call a steps line can stand in for: no interactive twin rendered below it (question,
    /// plan), no transcript or card of its own (Task, Workspace, a spawned child session), and not
    /// a `!`-shell command the user ran — that one is the user's own line, not a step.
    ///
    /// A picture folds like any other read (owner, 11-11: an agent reading its own screenshot is a
    /// step, not something to show the reader). Opening the line draws the card folded; opening
    /// the card draws the picture, fetching back bytes the server clipped.
    /// Web parity: `isGroupableTool`.
    /// A sub-agent's own transcript (`TranscriptState.subagentItems`), as the rows its Agent card
    /// draws: the conversation's folding — runs of steps into one line — and nothing else, since a
    /// nested list has no approvals, queue or scroll target of its own (web parity: the
    /// `.chat-subagent` NodeList).
    public static func nested(_ items: [TranscriptItem]) -> [TranscriptRow] {
        var state = TranscriptState()
        state.items = items
        return build(state: state, statusCards: [], canPageOlder: false, showWorkingIndicator: false,
                     foldExchanges: false)
            .filter {
                switch $0 {
                case .item, .steps, .agents, .transfer: return true
                default: return false
                }
            }
    }

    private static func isGroupable(_ card: ToolCard) -> Bool {
        if card.id.hasPrefix("shell-") { return false }
        let name = card.name
        if name.hasPrefix("mcp__orbit__") {
            // The owner's "Chat about this" reply to a card is their message, drawn under the call; folded
            // into a steps line it would vanish behind "Used tool".
            if OwnerChatReply.words(of: card) != nil { return false }
            switch name {
            // Orbit's own SubAgent (`mcp__orbit__delegate`), which draws the child's steps under the same block
            // (docs/subagent-design.md §6.4), an Orbit workflow, whose block counts its calls, and Orbit's task
            // and project creation, drawn as their own card ("Create task …"), never behind a steps line
            // (web: `isGroupableTool` lists the same names).
            case "mcp__orbit__session_create",
                 "mcp__orbit__task_create", "mcp__orbit__task_create_batch", "mcp__orbit__project_create",
                 SubagentBlock.toolName, WorkflowBlock.toolName, BgJobCard.toolName,
                 // An agent's directory sync is its sync's card, live after the turn ends (DriveSyncCard).
                 DriveSyncCard.toolName:
                return false
            default:
                if LandingCandidateCall.isToolName(name) { return false }
                // A Drive transfer is its run's card (`groupTransfers`).
                return DriveTransfer.kind(name) == nil
            }
        }
        switch name {
        // Task/Agent/Workflow: Claude Code's names for a sub-agent and a team of them (the 08-14
        // Agent→Workspace rename had rewritten "Agent" here). Their cards carry work of their own —
        // a nested transcript, progress — and must never fold into a run.
        case "AskUserQuestion", "ExitPlanMode", "Task", "Agent", "Workflow",
             "orbit__landing_submit_candidate", "landing_submit_candidate":
            return false
        default:
            return true
        }
    }
}
