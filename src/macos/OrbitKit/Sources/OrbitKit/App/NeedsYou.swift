import Foundation

/// What the cross-session "needs you" banner renders, and where a tap on it goes.
///
/// A session blocked on an approval is *stopped work*, not an unread message: there are rarely more
/// than one or two, and the user's job is to unblock it and get back out. So the banner carries a
/// destination rather than a trail of counts to follow down a tree — it names the workspace when
/// exactly one thing is waiting (the name is what lets you decide whether to go now; "1" tells you
/// nothing), counts when several are, and sends you straight to the one that has waited longest.
///
/// Two lines (the owner, 2026-10-21, board `docs/mocks/needs-you-capsule`): WHAT is waiting, and
/// WHERE. One line put the two in a row, and the "where" — the part that decides whether to go now —
/// was what the truncation took ("Question from coordinator · 落地会话：每次…").
public struct NeedsYouBanner: Equatable, Sendable {
    /// How many sessions are waiting. Never 0 — `NeedsYouLogic.banner` answers nil instead, so the
    /// bar is absent from the layout entirely rather than present at zero height.
    public let count: Int
    /// Where a tap goes: the session blocked the longest. Clearing it leaves the banner pointing at
    /// the next one, which is what makes this an inbox rather than a notification.
    public let target: Session
    /// The bar's first line, what is waiting: one of the five by its word, or the sentence for a
    /// blocked session ("wikova-develop needs you", "2 sessions need you").
    public let text: String
    /// The second line, where: the project an owner item stops, or the conversation a press opens.
    /// Nil when nothing names it — a conversation with no project, or one whose title the first
    /// line has already said.
    public let detail: String?
    /// Since when the thing the first line names has waited (ISO-8601): an owner item's own `since`,
    /// or the conversation's last state move, which is when it stopped to ask.
    public let since: String?
    /// The owner item the line is about, when the oldest thing waiting is one of the five (§7.6
    /// V13): the merge to confirm, the coordinator's question, the exception that became yours, the
    /// pause to lift, the work that reached main without your confirmation. Carried rather than re-derived so the press lands on the CARD — the target
    /// conversation is where it is drawn, and this is which one it is. Nil when the oldest thing
    /// waiting is an ordinary blocked tool call, which is the bar as it always was.
    public let ownerItem: SessionOwnerItem?

    public init(count: Int, target: Session, text: String, detail: String? = nil, since: String? = nil,
                ownerItem: SessionOwnerItem? = nil) {
        self.count = count
        self.target = target
        self.text = text
        self.detail = detail
        self.since = since
        self.ownerItem = ownerItem
    }

    /// The mark the bar draws for what it names: the owner item's kind, or the raised hand of a
    /// blocked tool call.
    public var glyph: NeedsYouGlyph { ownerItem.map { NeedsYouGlyph($0.kind) } ?? .hand }

    /// How many other conversations are waiting behind the one the bar names — its "+2". None when
    /// the first line is itself the count ("2 sessions need you"), which would say it twice.
    public var more: Int { ownerItem == nil ? 0 : max(0, count - 1) }
}

/// Which mark the needs-you bar draws in its circle: one per owner item kind, so they read apart at
/// a glance — work that landed without the owner's confirmation shares the merge's — and the raised
/// hand for a blocked tool call. In the conversation on screen, the
/// question's mark while the card a press goes to is a question, and the warning's while it is an
/// exception the reader answers by pressing.
public enum NeedsYouGlyph: Equatable, Sendable {
    case merge
    case question
    case warning
    case pause
    case hand

    init(_ kind: OwnerItemKind) {
        switch kind {
        // Work that reached main without the owner's confirmation is a merge that already happened:
        // the merge's mark, as Android draws it.
        case .promotionApproval, .landedWithoutConfirmation: self = .merge
        case .coordinatorQuestion: self = .question
        case .escalated: self = .warning
        case .fusePaused: self = .pause
        case .unknown: self = .hand
        }
    }
}

/// One notice that something has just started waiting on the reader (the owner, 2026-11-15,
/// `docs/mocks/needs-you-capsule/12-once`): shown once, as a toast, naming what waits and on what.
/// How many wait is the lists' to say, never this.
///
/// Two things are announced this way: a conversation (the session and its owner item) and a terminal
/// asking to be approved (the owner, 2026-11-16: the resident needs-you bar is gone, so a terminal
/// request is a one-time toast too). A terminal notice names no conversation — its press goes to
/// that machine's pending section on the machine page — so `target` is nil for it.
public struct NeedsYouToast: Equatable, Sendable, Identifiable {
    /// The wait it announces: `NeedsYouLogic.waitKey` for a conversation, the request's own id for a
    /// terminal, which is what makes it once per request.
    public let id: String
    /// The conversation that waits; nil for a terminal request.
    public let target: Session?
    /// Line one: the conversation, or "Approve a terminal".
    public let title: String
    /// Line two: what it waits on and the workspace, or the machine and the code it shows.
    public let line: String
    /// The owner item it waits on, so a press lands on that card; nil for a blocked tool call.
    public let ownerItem: SessionOwnerItem?

    public init(id: String, target: Session?, title: String, line: String,
                ownerItem: SessionOwnerItem?) {
        self.id = id
        self.target = target
        self.title = title
        self.line = line
        self.ownerItem = ownerItem
    }

    public var glyph: NeedsYouGlyph {
        ownerItem.map { NeedsYouGlyph($0.kind) } ?? .hand
    }
}

/// What is waiting in the conversation ON SCREEN, and where in it: a count, the row to scroll to,
/// and the one line the bar says.
///
/// The bar was cross-session only, and the reason it excluded the session you were looking at was
/// that "its own approval card is already at the tail of its transcript, so a bar pointing at it
/// would point at itself". That reason holds for an APPROVAL — it stops the turn, so nothing can
/// arrive below it — and it does not hold for the cards a project's ruler is decided from
/// (`DeliveredDecisionCard`) or for an exception the owner has to press: those stop nothing, the
/// conversation goes on underneath them, and one delivered forty messages ago is off-screen and
/// unfindable. So the bar stays, changes what it says, and points DOWN instead of away.
public struct WaitingBelow: Equatable, Sendable {
    public let count: Int
    /// The row to scroll to — the first of them in flow order, which is the oldest.
    public let rowID: String
    /// The one line the bar shows.
    public let text: String
    /// Which way that row lies, when anything knows — the same answer the line's direction word is
    /// built from, carried so the bar's chevron can point the same way the words do. Nil is "not
    /// known", which is also when the line carries no direction word at all.
    public let side: ReaderSide?
    /// The mark for the row a press goes to: a question's, or an exception's.
    public let glyph: NeedsYouGlyph
    /// When the waiting card lies outside the currently loaded page window (e.g. a pre-window
    /// open exception or owner request), the canonical `?around=<markerId>` target to jump to
    /// via `GET /sessions/:id/events/page?around=`. Nil when the row is rendered in this window.
    public let aroundTarget: String?

    public init(count: Int, rowID: String, text: String, side: ReaderSide? = nil,
                glyph: NeedsYouGlyph = .question, aroundTarget: String? = nil) {
        self.count = count
        self.rowID = rowID
        self.text = text
        self.side = side
        self.glyph = glyph
        self.aroundTarget = aroundTarget
    }
}

/// One row waiting below the fold, and whether it is a QUESTION — the only thing the bar's words
/// turn on.
///
/// It is a question when the reader answers it by replying or choosing: a proposal, an evidence
/// revision, a standard set, a confirmation, a merge, the coordinator's own question. It is not when
/// the reader answers it by PRESSING: an exception that became theirs and a pause only they can lift
/// are cards with doors, and calling those questions told the reader to look for something to say
/// (see `below`).
public struct BelowRow: Equatable, Sendable {
    public let rowID: String
    public let isQuestion: Bool
    /// The capsule's mark when this row is the one a press goes to, where it is neither a question's
    /// nor an exception's: a landing waiting for Merge into main carries the merge's.
    public let glyph: NeedsYouGlyph?
    /// Optional `?around=<markerId>` target when this card lies outside the loaded transcript window.
    public let aroundTarget: String?

    public init(rowID: String, isQuestion: Bool, glyph: NeedsYouGlyph? = nil,
                aroundTarget: String? = nil) {
        self.rowID = rowID
        self.isQuestion = isQuestion
        self.glyph = glyph
        self.aroundTarget = aroundTarget
    }
}

/// Which way the reader has to look for the rows the bar counts, relative to what they can see.
///
/// The bar is drawn above the transcript and its press scrolls to the card, so the word only says
/// where the card IS — and that is a fact about the reader's own scroll position, which only the
/// transcript has. The bar was written when every card it counts sat below the reader (a question
/// arrived at the tail and walked up the conversation as later messages landed), so its line said
/// `below` and was always true. A card placed by its own moment (`DeliveryAnchor.exception`) can be
/// anywhere in the conversation, including above the reader — for whom the tail is the ordinary
/// place to be — and a line pointing the wrong way is worse than no line at all.
public enum ReaderSide: Equatable, Sendable {
    case above
    case below
    /// The target card is currently visible on screen (at least `NeedsYouLogic.onScreenMinPoints`
    /// or half its height inside the transcript viewport, matching web `DecisionRail.tsx`).
    case here
}

/// One candidate open card paired with its optional timeline moment for ordering against assembled
/// `[TranscriptRow]` indices (`NeedsYouLogic.orderBelowRows`).
public struct BelowRowCandidate: Equatable, Sendable {
    public let row: BelowRow
    public let moment: Date?

    public init(row: BelowRow, moment: Date? = nil) {
        self.row = row
        self.moment = moment
    }
}

/// Pure logic behind the "needs you" surfaces, derived from the cross-agent Open snapshot the
/// clients already hold (every row carries `pendingApprovals` under the same rule the server's
/// `GET /sessions/counts` applies) — so neither surface costs a request.
public enum NeedsYouLogic {

    /// The bar for what is waiting in THIS conversation, or nil when nothing is.
    ///
    /// `rows` are the delivered cards that are still open, oldest in the CONVERSATION first, so the
    /// destination is the one that has been waiting longest — the same FIFO the cross-session bar
    /// picks its target by. (Oldest in the conversation, not oldest delivered: a card placed by its
    /// own moment can be delivered after one it happened before, which is why the console orders
    /// these by where they are drawn rather than by when it appended them.)
    ///
    /// It reports what is ON SCREEN rather than what the server has pending: a card the reader dismissed
    /// with "Not yet" is not below them any more, and a bar that counted it would be pointing at
    /// nothing.
    ///
    /// THE EXCEPTIONS ARE IN HERE, and they are why the words are not simply "questions". A card the
    /// owner answers by pressing — an escalation that became theirs, a pause only they can lift — is
    /// as capable of leaving the screen as a proposal is, and it was excluded on the argument that
    /// the browser's rail points at decisions rather than at items. What that argument missed is the
    /// reader: inside a project's coordinator conversation there is no other surface at all (the
    /// needs-you bar excludes the session on screen), so an exception that scrolled away had nothing
    /// pointing at it (the account owner's report, 2026-09-22). So they are counted, and the bar says
    /// which kind of thing it is pointing at rather than calling every one of them a question.
    /// `side` is which way the FIRST row — the one the press goes to — sits relative to what the
    /// reader can see, or nil when nothing has reported where the reader is. A bar that does not
    /// know which way to point says the count and stops there rather than guessing: the press
    /// scrolls to the card either way, and a wrong direction sends the reader looking the wrong way
    /// first.
    public static func below(rows: [BelowRow], side: ReaderSide?, l10n: OrbitL10n = OrbitL10n(.en)) -> WaitingBelow? {
        guard let first = rows.first else { return nil }
        return WaitingBelow(count: rows.count, rowID: first.rowID,
                            text: belowText(count: rows.count,
                                            allQuestions: rows.allSatisfy(\.isQuestion),
                                            side: side, l10n: l10n),
                            side: side,
                            glyph: first.glyph ?? (first.isQuestion ? .question : .warning),
                            aroundTarget: first.aroundTarget)
    }

    /// What the conversation's own capsule says (the owner, 2026-11-15,
    /// `docs/mocks/needs-you-capsule/07-console-one-capsule`, B): the cards waiting in it — `below`'s
    /// rows — and then its own approvals, which wait at its tail (`approval-<id>` rows), so they lie
    /// below wherever the reader is. Only this conversation: what waits elsewhere is the lists' to say.
    public static func here(rows: [BelowRow], approvalIDs: [String], side: ReaderSide?, l10n: OrbitL10n = OrbitL10n(.en)) -> WaitingBelow? {
        let approvals = approvalIDs.map { BelowRow(rowID: "approval-\($0)", isQuestion: false) }
        guard let said = below(rows: rows + approvals, side: rows.isEmpty ? (side ?? .below) : side, l10n: l10n) else { return nil }
        return WaitingBelow(count: said.count, rowID: said.rowID, text: said.text, side: said.side,
                            glyph: rows.isEmpty ? .hand : said.glyph,
                            aroundTarget: said.aroundTarget)
    }

    /// How much of a row (in points) has to show in the viewport for it to count as on screen
    /// (web `DecisionRail.tsx`: `ON_SCREEN_MIN_PX = 48`).
    public static let onScreenMinPoints: Double = 48

    /// Whether a row spanning `[minY, maxY]` in global coordinates is visible inside
    /// `[viewportMinY, viewportMaxY]`, matching Web's `DecisionRail.tsx` threshold
    /// (`shown >= min(48, height / 2)`).
    public static func isRowOnScreen(minY: Double, maxY: Double,
                                     viewportMinY: Double, viewportMaxY: Double) -> Bool {
        let viewportHeight = viewportMaxY - viewportMinY
        let rowHeight = maxY - minY
        guard viewportHeight > 0, rowHeight > 0 else { return false }
        let shown = min(maxY, viewportMaxY) - max(minY, viewportMinY)
        return shown > 0 && shown >= min(onScreenMinPoints, rowHeight / 2)
    }

    /// Order open waiting cards against assembled `[TranscriptRow]` indices. Cards rendered in the
    /// current window order by row index (breaking ties by chronological `moment` then delivery
    /// offset). Off-window live cards carrying `aroundTarget` while older/newer pages exist
    /// (`canPageOlder || detached`) are preserved so the waiting capsule can jump to them via
    /// `GET /sessions/:id/events/page?around=<markerId>` — pre-window cards (`canPageOlder && !detached`)
    /// precede in-window rows in chronological conversation order.
    public static func orderBelowRows(_ candidates: [BelowRowCandidate],
                                      rowIndices: [String: Int],
                                      canPageOlder: Bool = false,
                                      detached: Bool = false) -> [BelowRow] {
        var preWindow: [(row: BelowRow, moment: Date, offset: Int)] = []
        var placed: [(row: BelowRow, index: Int, moment: Date, offset: Int)] = []
        var offWindowDetached: [(row: BelowRow, moment: Date, offset: Int)] = []
        placed.reserveCapacity(candidates.count)
        for (offset, candidate) in candidates.enumerated() {
            if let index = rowIndices[candidate.row.rowID] {
                // Rendered in this window: drop aroundTarget so a tap scrolls directly to the row.
                let inWindowRow = BelowRow(rowID: candidate.row.rowID,
                                           isQuestion: candidate.row.isQuestion,
                                           glyph: candidate.row.glyph,
                                           aroundTarget: nil)
                placed.append((inWindowRow, index, candidate.moment ?? Date.distantFuture, offset))
            } else if candidate.row.aroundTarget != nil {
                if canPageOlder && !detached {
                    preWindow.append((candidate.row, candidate.moment ?? Date.distantFuture, offset))
                } else if detached {
                    offWindowDetached.append((candidate.row, candidate.moment ?? Date.distantFuture, offset))
                }
            }
        }
        let sortedPre = preWindow
            .sorted { ($0.moment, $0.offset) < ($1.moment, $1.offset) }
            .map(\.row)
        let sortedIn = placed
            .sorted { ($0.index, $0.moment, $0.offset) < ($1.index, $1.moment, $1.offset) }
            .map(\.row)
        let sortedDetached = offWindowDetached
            .sorted { ($0.moment, $0.offset) < ($1.moment, $1.offset) }
            .map(\.row)
        return sortedPre + sortedIn + sortedDetached
    }

    /// Where `rowID` lies relative to the reader's current viewport in assembled `[TranscriptRow]`
    /// order: `.here` when the row is on screen, `.above` when before the first on-screen row (or
    /// top-straddling row), `.below` when after it, or `nil` when either `rowID` is unrendered or
    /// the viewport has not reported any visible row yet. When `aroundTarget` is non-nil and the
    /// row is not rendered in `rowIDs`, a pre-window card (`canPageOlder && !detached`) reports
    /// `.above` so the capsule points upward toward `?around=`.
    public static func side(ofRow rowID: String,
                            rowIDs: [String],
                            topVisibleRowID: String?,
                            onScreenRowIDs: Set<String>,
                            aroundTarget: String? = nil,
                            canPageOlder: Bool = false,
                            detached: Bool = false) -> ReaderSide? {
        guard let targetIndex = rowIDs.firstIndex(of: rowID) else {
            if aroundTarget != nil && canPageOlder && !detached { return .above }
            return nil
        }
        if onScreenRowIDs.contains(rowID) { return .here }
        if let firstVisibleIndex = rowIDs.firstIndex(where: { onScreenRowIDs.contains($0) }) {
            return targetIndex < firstVisibleIndex ? .above : .below
        }
        guard let topVisibleRowID, let topIndex = rowIDs.firstIndex(of: topVisibleRowID) else { return nil }
        return targetIndex < topIndex ? .above : .below
    }

    /// "1 open question below" while every card below is a question — the words this bar has always
    /// used, unchanged for the case it was built for. Anything else says "2 waiting below": never a
    /// bare number (the count is the useful part here, unlike the cross-session bar, where "1" told
    /// you nothing and the workspace name told you everything), and never a noun that is wrong about
    /// what the press will scroll to — a card reading "Escalated to you" under a line calling it a
    /// question is the same lie as "Waiting for approval" over an escalation.
    /// The direction word is dropped rather than guessed when `side` is nil or `.here` (see `below`).
    static func belowText(count: Int, allQuestions: Bool, side: ReaderSide?,
                          l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        typealias K = OrbitL10n.Sessions
        let key: String
        switch side {
        case .above: key = allQuestions ? K.lineOpenQuestionsAbove : K.lineWaitingAbove
        case .below: key = allQuestions ? K.lineOpenQuestionsBelow : K.lineWaitingBelow
        case .here, nil: key = allQuestions ? K.lineOpenQuestions : K.lineWaitingCount
        }
        return l10n.t(key, ["count": .number(count)])
    }
    /// agentID → how many of that agent's sessions are blocked on an approval, for the drawer's
    /// per-agent badge. Agents with nothing waiting are absent rather than zero, so a lookup that
    /// misses means "nothing" without the caller filtering. The agent id is read the way
    /// `SessionFilter.forAgent` reads it — nested `agent.id` first, flat `agentId` as the fallback.
    /// A project ready to start is left out here as it is from the bar
    /// (`SessionGrouping.countsOnlyAStart`).
    public static func byAgent(_ sessions: [Session]) -> [String: Int] {
        var counts: [String: Int] = [:]
        for s in sessions where isCounted(s) {
            guard let id = s.agent?.id ?? s.agentId else { continue }
            counts[id, default: 0] += 1
        }
        return counts
    }

    /// Whether one session counts toward a navigation row's number: the drawer's per-agent badge
    /// above, and a folder row's (`SessionFolderGrouping`), so the two can't count a session
    /// differently.
    static func isCounted(_ s: Session) -> Bool {
        (s.pendingApprovals ?? 0) > 0 && !SessionGrouping.countsOnlyAStart(s)
    }

    /// The banner for a screen showing `focused`, or nil when nothing elsewhere is waiting.
    ///
    /// - Parameters:
    ///   - waiting: the blocked sessions — `SessionGrouping.group(...).needsYou`.
    ///   - focused: the session on screen, excluded from the count. Its APPROVAL card already
    ///     renders inline at the tail of its own transcript — an approval stops the turn, so
    ///     nothing can arrive below it — and a bar pointing at that would point at itself. Pass nil
    ///     from a list, which shows no single session. What this exclusion does NOT cover is a
    ///     question that stops no turn and can therefore be pushed out of view by the messages
    ///     after it: that one is `below(rows:)`, which points down into this same conversation.
    public static func banner(waiting: [Session], excluding focused: String? = nil,
                              l10n: OrbitL10n = OrbitL10n(.en)) -> NeedsYouBanner? {
        let elsewhere = waiting.filter { $0.id != focused }
        // An owner item wins when there is one, whatever else is waiting: the other rows are a
        // blocked tool call, which the drawer's badge and every list already say, while these five
        // are the things that stop a whole project and have nowhere else to be seen from here. The
        // oldest one is the one named, by the instant the server says it has been waiting since —
        // the same FIFO the session target below uses, and the same one the project page sorts by.
        if let oldest = oldestOwnerItem(elsewhere) {
            return NeedsYouBanner(count: elsewhere.count, target: oldest.session,
                                  text: ownerItemWord(oldest.item, l10n: l10n),
                                  detail: named(oldest.session.projectTitle),
                                  since: oldest.item.since,
                                  ownerItem: oldest.item)
        }
        // Longest-waiting first (FIFO). Ordered on the same parsed recency key Recents uses rather
        // than on the server's array order, so a re-sorted or locally-upserted snapshot can't
        // quietly change which session a tap opens.
        guard let target = elsewhere.min(by: { RecentsLogic.recency($0) < RecentsLogic.recency($1) })
        else { return nil }
        return NeedsYouBanner(count: elsewhere.count, target: target,
                              text: text(count: elsewhere.count, target: target, l10n: l10n),
                              detail: detail(count: elsewhere.count, target: target),
                              since: target.lastTurnAt ?? target.updatedAt ?? target.createdAt)
    }

    /// One conversation's wait, keyed by the instant it began — its oldest owner item's, or its last
    /// turn's — so the same wait reads as the same key on every snapshot, and the conversation stopping
    /// again reads as a new one.
    ///
    /// A wait the server names a kind for (an owner request, a confirmation, …) is keyed by that kind
    /// instead: it stops no turn, so the conversation goes on taking turns while it waits, and keying
    /// it by its last turn announced the same request again after every one of them (the account
    /// owner's report, 2026-11-18: one MANUAL_STEP request, a notice per wake).
    public static func waitKey(_ session: Session) -> String {
        if let since = oldestOwnerItem([session])?.item.since { return "\(session.id)|\(since)" }
        if let kind = session.waitingKind, kind != .unknown { return "\(session.id)|\(kind.rawValue)" }
        let since = session.lastTurnAt ?? session.updatedAt ?? session.createdAt ?? ""
        return "\(session.id)|\(since)"
    }

    /// The notices for what has started waiting since `seen` (the keys of the last look), oldest
    /// first, leaving out the conversation on screen — its own card is in front of the reader. Each
    /// names the conversation and what it waits on: an owner item's word, or a reply to a tool call,
    /// then the workspace.
    ///
    /// `announced` holds the conversations already noticed once: a conversation is announced the
    /// first time it waits on the reader and never again (the owner, 2026-12-03: "it should only pop
    /// up the first time"). A conversation that asks for one approval after another, or whose
    /// `lastTurnAt` the server rewrites while it waits, toasted on every one; its row and the ☰
    /// count still say it waits.
    public static func newlyWaiting(_ waiting: [Session], seen: Set<String>,
                                    excluding focused: String? = nil,
                                    announced: Set<String> = [],
                                    l10n: OrbitL10n = OrbitL10n(.en)) -> [NeedsYouToast] {
        entries(waiting: waiting, excluding: focused, l10n: l10n).compactMap { entry in
            let key = waitKey(entry.target)
            guard !seen.contains(key), !announced.contains(entry.target.id) else { return nil }
            let session = entry.target
            let what = entry.ownerItem.map { ownerItemWord($0, l10n: l10n) } ?? noticeWord(session, l10n: l10n)
            let line = [what, named(session.agent?.name)].compactMap { $0 }.joined(separator: " · ")
            return NeedsYouToast(id: key, target: session,
                                 title: named(session.title) ?? named(session.agent?.name)
                                    ?? l10n.t(OrbitL10n.Sessions.listASession),
                                 line: line, ownerItem: entry.ownerItem)
        }
    }

    /// The keys a waiting conversation's approvals are known by: its count of approvals, and each owner item. A
    /// blocked tool call carries no instant of its own, so a second one reads as a new count. The web's
    /// `approvalKeys` (src/web/src/lib/approvalLanding.ts), key for key.
    public static func approvalKeys(_ session: Session) -> Set<String> {
        var keys: Set<String> = ["\(session.id)@\(session.pendingApprovals ?? 0)"]
        for item in session.ownerItems ?? [] { keys.insert("\(session.id)#\(item.itemId)") }
        return keys
    }

    /// The approvals waiting in workspace `agentID` as the reader leaves it, for ``arrivedSinceLeft``.
    public static func seenApprovals(_ waiting: [Session], agentID: String) -> Set<String> {
        inWorkspace(waiting, agentID: agentID).reduce(into: Set<String>()) { $0.formUnion(approvalKeys($1)) }
    }

    /// Entering workspace `agentID` opens an approval that came in after the reader last left it (the owner,
    /// 2026-12-16, as the web does): the first in the bar's order (``entries``) with a key not in `seen`. One
    /// already waiting when they left opens nothing. With nothing seen — the workspace not left yet this
    /// run — any approval waiting there counts.
    public static func arrivedSinceLeft(_ waiting: [Session], agentID: String, seen: Set<String>?) -> Session? {
        entries(waiting: inWorkspace(waiting, agentID: agentID)).map(\.target)
            .first { seen == nil || !approvalKeys($0).isSubset(of: seen!) }
    }

    /// The conversations waiting on an approval in one workspace, a project ready to start left out (``isCounted``).
    private static func inWorkspace(_ waiting: [Session], agentID: String) -> [Session] {
        waiting.filter { isCounted($0) && ($0.agent?.id ?? $0.agentId) == agentID }
    }

    /// What a blocked tool call waits on, in the push's own words.
    public static var replyWord: String { OrbitL10n(.en).t(OrbitL10n.Sessions.lineNeedsReply) }

    /// What a conversation with no owner item waits on: the row's own words for a wait the server
    /// names a kind for (an owner request's "Waiting on you", a confirmation's "Waiting for your
    /// confirmation", …), and the push's for a blocked tool call. "Needs your reply" over a wait with
    /// nothing to reply to sent the reader looking for a card that was not there.
    static func noticeWord(_ session: Session, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let kind = session.waitingKind, kind != .unknown else { return l10n.t(OrbitL10n.Sessions.lineNeedsReply) }
        return SessionHeader.waitingWord(for: session, l10n: l10n)
    }

    /// At most this many capsules unfolded (the owner, 2026-11-13); the last says "+N" for the rest.
    public static let unfoldedLimit = 5

    /// The bar unfolded: one line per waiting conversation, in the order the folded bar picks its
    /// target by, so the first is always the one the folded bar names (the owner, 2026-11-13, option
    /// B of `docs/mocks/needs-you-capsule/03-expand.html`). The conversations waiting on an owner
    /// item come first, oldest item first, each named by its own oldest item; then the blocked tool
    /// calls, longest-waiting first. Each line is a bar for one conversation (`count` 1, no "+N").
    public static func entries(waiting: [Session], excluding focused: String? = nil,
                               l10n: OrbitL10n = OrbitL10n(.en)) -> [NeedsYouBanner] {
        let elsewhere = waiting.filter { $0.id != focused }
        var owned: [(banner: NeedsYouBanner, at: Date, index: Int)] = []
        var plain: [(session: Session, index: Int)] = []
        for (index, session) in elsewhere.enumerated() {
            if let item = oldestOwnerItem([session])?.item {
                owned.append((NeedsYouBanner(count: 1, target: session, text: ownerItemWord(item, l10n: l10n),
                                             detail: named(session.projectTitle), since: item.since,
                                             ownerItem: item),
                              RelativeTime.parse(item.since) ?? Date.distantFuture, index))
            } else {
                plain.append((session, index))
            }
        }
        // Ties keep the snapshot's order, as the folded bar's first-found minimum does.
        let items = owned.sorted { ($0.at, $0.index) < ($1.at, $1.index) }.map(\.banner)
        let sessions = plain.sorted {
            (RecentsLogic.recency($0.session), $0.index) < (RecentsLogic.recency($1.session), $1.index)
        }.map { entry in
            let s = entry.session
            return NeedsYouBanner(count: 1, target: s, text: text(count: 1, target: s, l10n: l10n),
                                  detail: detail(count: 1, target: s),
                                  since: s.lastTurnAt ?? s.updatedAt ?? s.createdAt)
        }
        return items + sessions
    }

    /// The owner item that has waited longest across these conversations, with the one it is on.
    ///
    /// A kind this build does not know is skipped rather than named: the count already includes it
    /// (the server counted it), and a bar reading "needs you ·" with nothing after it would be
    /// worse than the bar the older wording gives.
    ///
    /// Public because a session ROW's own press asks it too: the row that says which item is
    /// waiting lands on that item's card (`AppModel`'s row press → `ConsoleModel.focus(ownerItem:)`),
    /// and picking a different item there than the banner does would send the reader to a card the
    /// line above them was not about.
    public static func oldestOwnerItem(_ sessions: [Session]) -> (session: Session, item: SessionOwnerItem)? {
        var oldest: (session: Session, item: SessionOwnerItem, at: Date)?
        for session in sessions {
            for item in session.ownerItems ?? [] where item.kind != .unknown {
                // An unparseable instant sorts last rather than first: it must not beat an item
                // whose wait is known, and it is still named when it is the only one.
                let at = RelativeTime.parse(item.since) ?? Date.distantFuture
                if oldest == nil || at < oldest!.at { oldest = (session, item, at) }
            }
        }
        guard let found = oldest else { return nil }
        return (found.session, found.item)
    }

    /// What the bar's first line says about one owner item: which of the five (§7.6 V13), its merge
    /// named by the main branch the item carries. The project goes on the second line — and not the
    /// item's own title, because the title is a sentence written for a card ("Coordinator asks:
    /// should the migration keep the old column?") and the bar has to answer "is this mine to go and
    /// do now" at a glance.
    static func ownerItemWord(_ item: SessionOwnerItem, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        kindWord(item.kind, main: RunSettings.mainBranchName(item.mainBranch), l10n: l10n)
            ?? l10n.t(OrbitL10n.Common.needsYou)
    }

    /// Which of the five, in the words the banner and the card share, and nothing else — no project,
    /// no count. Nil for a kind this build does not know, which every caller falls back from rather
    /// than naming (§7.6 V13). The fifth (revision 29, owner 2026-10-28) is the browser's
    /// `OWNER_ITEM_LANDED_WITHOUT_CONFIRMATION`, which all three clients say verbatim.
    ///
    /// Separate from `ownerItemText` because a session ROW says this half alone: a row has one line
    /// and the project it is about is the conversation the row already names. Both readers take the
    /// words from here, so the row above a bar can never spell one of the five differently from the
    /// bar itself. A merge approval names the branch it merges into: `main`, the item's project's
    /// main branch by name (`SessionOwnerItem.mainBranch`).
    public static func kindWord(_ kind: OwnerItemKind,
                                main: String = RunSettings.defaultMainBranch,
                                l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch kind {
        case .promotionApproval: return l10n.t(OrbitL10n.Sessions.lineApproveMerge, ["branch": .text(main)])
        case .coordinatorQuestion: return l10n.t(OrbitL10n.Sessions.lineCoordinatorQuestion)
        case .escalated: return l10n.t(OrbitL10n.Sessions.lineEscalated)
        case .fusePaused: return l10n.t(OrbitL10n.Sessions.linePaused)
        case .landedWithoutConfirmation: return l10n.t(OrbitL10n.Sessions.lineLandedUnconfirmed)
        case .unknown: return nil
        }
    }

    /// What separates the word for a kind from the short reason an escalated item carries — the
    /// browser's `OWNER_ITEM_NEED_SEPARATOR`.
    public static let needSeparator = " · "

    /// The word for the item a row says it is waiting on: the oldest one, which is the same item the
    /// banner names, so the row and the bar above it point at the same card. Nil when nothing on the
    /// row is a kind this build can name.
    ///
    /// An ESCALATED item says its `need` as well — `Escalated to you · the check on the combined
    /// tree failed` — because "Escalated to you" alone names the route and not the thing; the
    /// browser's row does the same and the two ends are held to each other by
    /// `OwnerItemCardsTests`. The other kinds say their word alone — work that landed without the
    /// owner's confirmation carries a `need` in the same words, which is not said twice — and a need
    /// that is absent or blank leaves the row with the word alone rather than trailing a separator.
    public static func oldestItemWord(_ items: [SessionOwnerItem]?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let items else { return nil }
        var oldest: (word: String, at: Date)?
        for item in items {
            let main = RunSettings.mainBranchName(item.mainBranch)
            guard let base = kindWord(item.kind, main: main, l10n: l10n) else { continue }
            let word = itemWord(item, base: base)
            // An unparseable instant sorts last rather than first, exactly as it does for the
            // banner: it must not beat an item whose wait is known.
            let at = RelativeTime.parse(item.since) ?? Date.distantFuture
            if oldest == nil || at < oldest!.at { oldest = (word, at) }
        }
        return oldest?.word
    }

    /// One item's word, in the browser's own reading: the kind's word, and — for the one kind that
    /// carries one — the short reason after it.
    static func itemWord(_ item: SessionOwnerItem, base: String) -> String {
        guard item.kind == .escalated,
              let need = item.need?.trimmingCharacters(in: .whitespacesAndNewlines),
              !need.isEmpty else { return base }
        return base + needSeparator + need
    }

    /// One session names its workspace; several collapse to a count. The workspace name (not the
    /// session title) is the "where" the user navigates by, and it stays short — session titles are
    /// often absent or long enough to truncate away exactly the part that identifies them.
    private static func text(count: Int, target: Session, l10n: OrbitL10n) -> String {
        guard count == 1 else { return l10n.t(OrbitL10n.Sessions.lineSessionsNeedYou, ["count": .number(count)]) }
        let name = target.agent?.name ?? target.title ?? l10n.t(OrbitL10n.Sessions.listASession)
        return l10n.t(OrbitL10n.Sessions.lineSessionNeedsYou, ["name": .text(name)])
    }

    /// The conversation a press opens, by its title — unless the first line already named it by that
    /// title, for a session with no workspace name.
    private static func detail(count: Int, target: Session) -> String? {
        if count == 1, target.agent?.name == nil { return nil }
        return named(target.title)
    }

    /// A name worth a line: nil for none, and for one that is only whitespace.
    private static func named(_ name: String?) -> String? {
        guard let name, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return name
    }
}
