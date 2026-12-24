import Foundation

/// The three owner cards this client draws, as pure logic: what each says, when each is answerable,
/// and what a press sends (contract §7.5, mocks 4, 5 and 6 ①).
///
/// WHY THE WORDS ARE HERE AND NOT IN THE VIEW. They are the web's words, and the two clients must
/// not drift: a person who reads "Approve merge to main" in a banner, opens the card and finds a
/// third paraphrase of it has been told the same fact three ways. Every string below names the web
/// export it copies (`CoordinatorQuestionCard.tsx`, mock 4), and the tests read them rather than
/// reading a view — which is also what makes them testable on Linux, where no SwiftUI exists.
///
/// WHY A STANDING RATHER THAN A ROW. Same rule as `CriteriaDecision.swift`: a card is delivered
/// once and then re-derived from the read on every render, and "the read has not answered yet" is
/// a third state that must never be drawn as "the question went away". A card whose question is
/// gone says so and stops being counted; it does not vanish.

// MARK: - the coordinator's question

/// What the read says about one question right now.
public enum CoordinatorQuestionStanding: Equatable, Sendable {
    /// No read has come back. The card draws with dead buttons rather than claiming anything.
    case unread
    /// The question, as the owner's own read publishes it.
    case open(ProjectOpenItemRow)
    /// It has ended — answered, here or elsewhere, or withdrawn — and the read says how: the card
    /// is drawn as that record (`closedQuestions`, §5.2 R10, R12).
    case closed(ProjectClosedQuestion)
    /// The read came back and this question is in neither group: a server that predates the
    /// records, or one too old for the read's 50. The card stays on screen saying so — it is the
    /// only thing that can explain it.
    case gone
}

/// Which row the owner settled on: one of the coordinator's options, or this card's own Other row,
/// where the words in the box are the answer rather than a note on one of them. Nothing chosen is
/// `nil`, which only a question that recommended none of its options starts out as — the browser's
/// `number | 'other' | null`, so the two cards can be read against each other.
public enum CoordinatorQuestionChoice: Equatable, Sendable {
    case option(Int)
    case other
}

public enum CoordinatorQuestions {
    /// The heading, the provenance mark and the button, in the web card's own spelling.
    public static let heading = "The coordinator has a question"
    public static let provenance = "FROM COORDINATOR"
    public static let provenanceTitle =
        "Orbit filed this question on behalf of the conversation coordinating this project. "
        + "It is not something an agent turn wrote into this page."
    public static let sendAnswer = "Send answer"
    public static let recommended = "Recommended"
    public static let answeredHeading = "Answered"
    public static let deliveredToCoordinator = "Delivered to the current coordinator"
    public static let waitingForCoordinator = "Waiting for this project’s next coordinator"
    /// An answer on the queue behind the turn its coordinator is running: told, but not read yet — what
    /// the question's card says while the turn handing it over waits (`OwnerAnswer.record`).
    public static let queuedForCoordinator = "Queued — the coordinator reads it when its current turn ends"
    /// What a card whose question the read no longer carries says about itself.
    public static let gone = "This question is no longer open."
    public static let unreadable = "Couldn’t read this question — pull to retry."
    /// The box beside the options, and the row after them, in the web's own words: the placeholder
    /// says what the text will be, and the last row is the one that means it is the answer.
    public static let freeAnswerPrompt = "Your answer"
    public static let notePrompt = "Add a note (optional)"
    public static let ownAnswerPrompt = "Or type your own answer…"
    public static let otherOption = "Other — say it in my own words"

    /// The questions on a project's open items: the owner's group only. A question is filed with
    /// the OWNER on it, so one in the coordinator's group would be a row this card cannot answer.
    public static func open(_ items: ProjectOpenItemsView?) -> [ProjectOpenItemRow] {
        (items?.needsYou ?? []).filter { $0.kind == .coordinatorQuestion && $0.question != nil }
    }

    /// Where one question stands, by the address the card was delivered under.
    public static func standing(items: ProjectOpenItemsView?, itemId: String) -> CoordinatorQuestionStanding {
        guard let items else { return .unread }
        if let row = open(items).first(where: { $0.itemId == itemId }) { return .open(row) }
        if let record = items.closedQuestions.first(where: { $0.itemId == itemId }) { return .closed(record) }
        return .gone
    }

    /// Whether this card is still a question waiting on the reader — what the "open questions
    /// below" bar counts. An unreadable standing is NOT counted: pointing somebody at a card that
    /// cannot say what it is asking is worse than saying nothing.
    public static func isOpen(_ standing: CoordinatorQuestionStanding) -> Bool {
        if case .open = standing { return true }
        return false
    }

    /// The option an answer names, or nil when the answer is words alone — the Other row, or a
    /// question asked without any options at all.
    public static func optionIndex(_ chosen: CoordinatorQuestionChoice?) -> Int? {
        if case .option(let index) = chosen { return index }
        return nil
    }

    /// Whether the words in the box are the answer rather than a note on a chosen option.
    public static func isOther(_ chosen: CoordinatorQuestionChoice?) -> Bool {
        chosen == .other
    }

    /// What the box takes, said by the box itself: the answer, where there are no options to note
    /// on; a note, where an option is chosen; the words alone, otherwise.
    public static func answerPrompt(question: CoordinatorQuestion,
                                    chosen: CoordinatorQuestionChoice?,
                                    l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if question.options.isEmpty { return l10n.t(OrbitL10n.Sessions.ownerRequestYourAnswer) }
        return l10n.t(optionIndex(chosen) != nil ? OrbitL10n.Sessions.ownerRequestAddNote : OrbitL10n.Sessions.ownerRequestOwnAnswer)
    }

    /// Whether the press may be made: an option chosen, or any non-empty text — the door's own rule
    /// (`answerOpenItem`), so a button that is live is a button whose press the server will take.
    public static func sendable(question: CoordinatorQuestion, chosen: CoordinatorQuestionChoice?,
                                text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return optionIndex(chosen) != nil || !trimmed.isEmpty
    }

    /// What to send: the option, the text, or both — the web card's own `send`. The Other row sends
    /// the words with no option in front of them, which is how the owner says none of them is
    /// theirs.
    public static func request(question: CoordinatorQuestion, chosen: CoordinatorQuestionChoice?,
                               text: String) -> OwnerAnswerRequest? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard sendable(question: question, chosen: chosen, text: trimmed) else { return nil }
        return OwnerAnswerRequest(option: optionIndex(chosen), text: trimmed.isEmpty ? nil : trimmed)
    }

    /// `asked 2h ago`, the card's footnote — the web's `ago`, so the two agree on the rounding.
    public static func askedLine(since: String, now: Date = Date()) -> String {
        "asked \(RelativeTime.ago(since, now: now) ?? "just now")"
    }

    // MARK: the record a question becomes (§5.2 R10, R12; `docs/mocks/coordinator-question-answered/`)

    public static let withdrawnHeading = "Withdrawn"
    /// The record's sheet footer, first line, before its time.
    public static let answeredByYou = "Answered by you"
    public static let withdrawnByCoordinator = "Withdrawn by the coordinator"
    public static let withdrawnByYou = "Withdrawn by you"
    /// The withdrawn card's line above its reason.
    public static let coordinatorWithdrew = "The coordinator withdrew it"
    public static let youWithdrew = "You withdrew it"
    /// Over the words the owner wrote beside the option they chose.
    public static let yourNote = "Your note"
    /// The card's last row.
    public static let viewDetails = "View details"
    /// The expanded card's last row, folding it back (board card-ui-polish ③).
    public static let hideDetails = "Hide details"

    /// The records the read carries, as the conversation draws them: each at the moment it ended.
    public struct Receipt: Equatable, Sendable, Identifiable {
        public let record: ProjectClosedQuestion

        public init(record: ProjectClosedQuestion) {
            self.record = record
        }

        /// The moment it was answered or withdrawn — where the record is drawn
        /// (`ReceiptAnchor.place`), the same rule as every other record in the conversation.
        public var moment: String { record.resolvedAt }

        /// Beside the question card's id rather than equal to it (`question-<itemId>`): while the
        /// question is being let go of both rows can be on screen, and a duplicate id costs the List
        /// its diff.
        public var id: String { "question-record-\(record.itemId)" }
    }

    /// Oldest first — the read is newest first — because records that ended between the same two
    /// rows are drawn after the same row in the order they are adopted, and read top-down in the
    /// order they happened.
    public static func receipts(_ items: ProjectOpenItemsView?) -> [Receipt] {
        let oldestFirst = (items?.closedQuestions ?? []).reversed().enumerated()
            .map { (offset: $0.offset, record: $0.element, at: ThinkingSummary.date($0.element.resolvedAt)) }
        return oldestFirst
            .sorted { a, b in
                if ReceiptAnchor.ascending(a.at, b.at) { return true }
                if ReceiptAnchor.ascending(b.at, a.at) { return false }
                return a.offset < b.offset
            }
            .map { Receipt(record: $0.record) }
    }

    /// The ended questions a conversation holds, by item key (`OwnerAnswer.itemKey`): the records it
    /// draws — which keep one the read has since let go of, and the copy drawn from a press here until
    /// the read has it — else the read's, as `ConsoleModel.questionRecord` reads them. What a turn
    /// handing one's answer to the coordinator is drawn as (`OwnerAnswer.record`).
    public static func held(drawn: [DeliveredDecisionCard],
                            read: ProjectOpenItemsView?) -> [String: ProjectClosedQuestion] {
        var held: [String: ProjectClosedQuestion] = [:]
        for record in read?.closedQuestions ?? [] { held[OwnerAnswer.itemKey(record.itemId)] = record }
        for card in drawn {
            if case .coordinatorQuestionRecord(let record) = card.kind {
                held[OwnerAnswer.itemKey(record.itemId)] = record
            }
        }
        return held
    }

    /// The answer THIS device just sent, as the record the read will publish: what was asked, what
    /// was chosen and written, and where the door says it went — drawn from the press until the read
    /// comes back, so the card never stands empty in between.
    public static func answeredHere(row: ProjectOpenItemRow, question: CoordinatorQuestion,
                                    request: OwnerAnswerRequest, receipt: OwnerAnswerReceipt,
                                    at: Date = Date()) -> ProjectClosedQuestion {
        let moment = RelativeTime.isoString(from: at)
        return ProjectClosedQuestion(
            itemId: row.itemId, question: question, askedAt: row.waitingSince,
            resolution: "ANSWERED", resolvedBy: "USER", resolvedAt: moment,
            answer: .init(option: request.option, text: request.text),
            delivery: receipt.delivery.map { .init(sessionId: $0.sessionId, at: moment) })
    }

    /// The record's heading.
    public static func recordHeading(_ record: ProjectClosedQuestion, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(record.withdrawn ? OrbitL10n.Sessions.approvalCoordinatorWithdrawn : OrbitL10n.Sessions.approvalCoordinatorAnswered)
    }

    /// The question's opening as one run of plain text — the Markdown's marks gone, its lines
    /// joined — which the card cuts at two lines. The browser's `markdownToPlainText`. A table's
    /// rows are dropped: flattened they read as `| A | 9 | |---|`, and a preview cannot hold one.
    /// A linked file is named (`linkingFiles`) first: flattened, a bare `orbit-attachment:<id>`
    /// would be the preview's words, and an id is nothing a reader can open.
    public static func lead(_ question: CoordinatorQuestion, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        OwnerConfirmations.plainText(linkingFiles(asked: question.question, l10n: l10n)
            .replacingOccurrences(of: "(?m)^[ \\t]*\\|.*$", with: "", options: .regularExpression))
            .replacingOccurrences(of: "(?m)^[ \\t]*(?:•|[0-9]{1,9}[.)])[ \\t]+", with: "",
                                  options: .regularExpression)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// A file the question links rather than draws: `[name](orbit-attachment:<id> "title")`.
    private static let attachmentLink = try! NSRegularExpression(
        pattern: #"\[([^\]]*)\]\(\s*<?orbit-attachment:([0-9a-zA-Z-]+)>?(?:\s+(?:"([^"]*)"|'([^']*)'))?\s*\)"#)
    /// An id written as bare prose — not a link's target, not inside code (the browser's
    /// `BARE_ATTACHMENT`).
    private static let bareAttachment = try! NSRegularExpression(
        pattern: #"(^|[^(<`\w:/-])orbit-attachment:([0-9a-zA-Z-]+)"#)

    /// The files a question links, each turned into the `[name](orbit-attachment:<id>)` link the
    /// Markdown renderer draws as the file card (`MarkdownFileRef`). A coordinator often writes the
    /// id bare, and a translation may flatten `[the report](orbit-attachment:…)` into prose —
    /// `shown` then differs from `asked` — and either way an id is nothing a person can open. The
    /// name is read from the question as asked, as the pictures are on the web card: the link's
    /// title, else its text, else "Attached file" (the browser's `linkQuestionFiles`). Ids inside
    /// inline code and links that are still links are left alone.
    public static func linkingFiles(asked: String, shown: String? = nil,
                                    l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let shown = shown ?? asked
        var names: [String: String] = [:]
        let askedRange = NSRange(asked.startIndex..<asked.endIndex, in: asked)
        for match in attachmentLink.matches(in: asked, range: askedRange) {
            guard let idRange = Range(match.range(at: 2), in: asked) else { continue }
            let name = [3, 4, 1].lazy
                .compactMap { Range(match.range(at: $0), in: asked).map { String(asked[$0]) } }
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .first { !$0.isEmpty }
            let id = String(asked[idRange])
            if let name, names[id] == nil { names[id] = name }
        }
        let full = NSRange(shown.startIndex..<shown.endIndex, in: shown)
        var result = shown
        for match in bareAttachment.matches(in: shown, range: full).reversed() {
            guard let whole = Range(match.range(at: 0), in: shown),
                  let leadRange = Range(match.range(at: 1), in: shown),
                  let idRange = Range(match.range(at: 2), in: shown) else { continue }
            let id = String(shown[idRange])
            // A bracket or a backslash in the name would end the link's text early.
            let name = (names[id] ?? l10n.t(OrbitL10n.Sessions.approvalCoordinatorAttachedFile))
                .reduce(into: "") { $0.append("[]\\".contains($1) ? "\\\($1)" : String($1)) }
            result.replaceSubrange(whole, with: "\(shown[leadRange])[\(name)](orbit-attachment:\(id))")
        }
        return result
    }

    /// The option the owner chose, when it is one the question offered.
    public static func chosenOption(_ record: ProjectClosedQuestion) -> Int? {
        guard let option = record.answer?.option, record.question.options.indices.contains(option)
        else { return nil }
        return option
    }

    /// What the owner wrote, trimmed; nil when they wrote nothing.
    static func words(_ record: ProjectClosedQuestion) -> String? {
        guard let text = record.answer?.text?.trimmingCharacters(in: .whitespacesAndNewlines),
              !text.isEmpty else { return nil }
        return text
    }

    /// The card's answer line: the option's label — or, when no option was chosen (the Other row,
    /// or a question asked without options), the owner's own words in quotes. Nil when withdrawn.
    public static func answerLine(_ record: ProjectClosedQuestion) -> String? {
        if record.withdrawn { return nil }
        if let option = chosenOption(record) { return record.question.options[option].label }
        return words(record).map { "“\($0)”" }
    }

    /// The note under the answer line, in quotes: what the owner wrote beside the option they chose.
    public static func noteLine(_ record: ProjectClosedQuestion) -> String? {
        guard !record.withdrawn, chosenOption(record) != nil, let note = words(record) else { return nil }
        return "“\(note)”"
    }

    /// The orange line an answer carries while no coordinator has had it (R11).
    public static func waitingLine(_ record: ProjectClosedQuestion, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        record.withdrawn || record.delivery != nil ? nil : l10n.t(OrbitL10n.Sessions.approvalCoordinatorWaiting)
    }

    /// The withdrawn card's line above its reason: who took the question back.
    public static func withdrewLine(_ record: ProjectClosedQuestion, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard record.withdrawn else { return nil }
        return l10n.t(record.resolvedBy == "USER" ? OrbitL10n.Sessions.approvalCoordinatorYouWithdrew : OrbitL10n.Sessions.approvalCoordinatorItWithdrew)
    }

    /// The reason a question was withdrawn with, in quotes.
    public static func withdrawReasonLine(_ record: ProjectClosedQuestion) -> String? {
        guard record.withdrawn,
              let reason = record.withdrawReason?.trimmingCharacters(in: .whitespacesAndNewlines),
              !reason.isEmpty else { return nil }
        return "“\(reason)”"
    }

    /// When it ended, on the card's heading row: the clock on the day, the date as well after — the
    /// receipts' own rule (`OwnerConfirmations.receiptTime`).
    public static func time(_ record: ProjectClosedQuestion, now: Date = Date()) -> String? {
        OwnerConfirmations.receiptTime(record.resolvedAt, now: now)
    }

    /// The sheet's line beside FROM COORDINATOR: `asked 08:10`.
    public static func askedAtLine(_ record: ProjectClosedQuestion, now: Date = Date(),
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        OwnerConfirmations.receiptTime(record.askedAt, now: now).map {
            l10n.t(OrbitL10n.Sessions.approvalCoordinatorAskedAt, ["time": .text($0)])
        }
    }

    /// Whether the sheet ticks the Other row: words alone, on a question that offered options.
    public static func choseOther(_ record: ProjectClosedQuestion) -> Bool {
        !record.withdrawn && !record.question.options.isEmpty && chosenOption(record) == nil
            && words(record) != nil
    }

    /// The note the sheet puts inside the chosen option, under `Your note`.
    public static func note(_ record: ProjectClosedQuestion) -> String? {
        chosenOption(record) != nil && !record.withdrawn ? words(record) : nil
    }

    /// The words the sheet puts under the ticked Other row, or in the read-only `Your answer` box of
    /// a question asked without options.
    public static func ownWords(_ record: ProjectClosedQuestion) -> String? {
        chosenOption(record) == nil && !record.withdrawn ? words(record) : nil
    }

    /// The sheet footer's first line, where Send answer was: who ended it, and when.
    public static func footerLine(_ record: ProjectClosedQuestion, now: Date = Date(),
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let who = l10n.t(record.withdrawn
            ? (record.resolvedBy == "USER" ? OrbitL10n.Sessions.approvalCoordinatorWithdrawnByYou
                : OrbitL10n.Sessions.approvalCoordinatorWithdrawnByCoordinator)
            : OrbitL10n.Sessions.approvalCoordinatorAnsweredByYou)
        return time(record, now: now).map { "\(who) · \($0)" } ?? who
    }

    /// The footer's second line: where the answer went, or the reason it was withdrawn with.
    public static func footerDetail(_ record: ProjectClosedQuestion, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if record.withdrawn { return withdrawReasonLine(record) }
        return l10n.t(record.delivery != nil ? OrbitL10n.Sessions.approvalCoordinatorDelivered : OrbitL10n.Sessions.approvalCoordinatorWaiting)
    }
}

// MARK: - the merge into main

/// Which of the confirmation card's four states a candidate is in (mock 4, §7.5).
public enum PromotionStage: Equatable, Sendable {
    /// A: checks passed, waiting for the owner.
    case askingYou
    /// B: confirmed, and landing on its own — possibly re-checking because the upstream moved.
    case merging
    /// C: merged. The card becomes the receipt.
    case merged
    /// D: it cannot merge yet, and the coordinator is on it.
    case blocked
}

/// The merge into main's words are the shared catalog's (`projects.merge…`, `projects.promote…`, and the
/// approval card's `sessions.approvalMerge…`), in the UI language a caller passes — English by default,
/// which the statics keep.
public enum PromotionCards {
    typealias P = OrbitL10n.Projects

    /// The card's fixed words in one UI language (web `projectMergeCopy(t)` and `ProjectPromotionCard`'s).
    public struct Words: Sendable {
        let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var notNow: String { l10n.t(OrbitL10n.Sessions.ownerRequestNotNow) }
        public var merging: String { l10n.t(OrbitL10n.Sessions.transcriptBandMerging) }
        public var cancel: String { l10n.t(OrbitL10n.Common.cancel) }
        public var openCoordinator: String { l10n.t(P.projectOpenCoordinator) }
        public var provenance: String { l10n.t(P.projectFromOrbit) }
        public var byOrbit: String { l10n.t(P.promoteByOrbit) }
        public var supersededTitle: String { l10n.t(P.mergeNoLongerOnOffer) }
        public var superseded: String { l10n.t(P.mergeSupersededBody) }
        public var nothingToDo: String { l10n.t(P.promoteNothingToDo) }
        public var blockedByLabel: String { l10n.t(P.mergeBlockedBy) }
        public var resolving: String { l10n.t(P.promoteResolving) }
        public var itIsYours: String { l10n.t(P.promoteYours) }
        public var review: String { l10n.t(P.mergeReview) }
        public var needsYouBadge: String { l10n.t(OrbitL10n.Common.needsYou) }
        public var details: String { l10n.t(P.mergeDetails) }
        public var pageNothingToDo: String { l10n.t(P.mergeNothingToDo) }
        public var onPassMerges: String { l10n.t(P.mergeOnPassMerges) }
        public var onPassAsks: String { l10n.t(P.mergeOnPassAsks) }
        public var cancellingTheMerge: String { l10n.t(P.mergeCancelling) }
        public var cancelStopsSoon: String { l10n.t(P.mergeCancelStopsSoon) }
        public var tooLateToCancel: String { l10n.t(P.mergeTooLateToCancel) }
        public var cancelMayStillMerge: String { l10n.t(P.mergeCancelMayStillMerge) }
        public var cancelRequestedLabel: String { l10n.t(P.mergeCancelRequested) }
        public var stopRequestedClause: String { l10n.t(P.mergeStopRequested) }
        public var rerunTheCheck: String { l10n.t(P.mergeRerunCheck) }
        public var abandon: String { l10n.t(P.mergeAbandon) }
        public var rerunFailed: String { l10n.t(P.landingPageRerunFailed) }
        public var abandonFailed: String { l10n.t(P.landingPageAbandonFailed) }
        public var letAgentPushInstead: String { l10n.t(P.promoteLetAgentPush) }
        public var seeTheException: String { l10n.t(P.promoteSeeException) }
        public var byYou: String { l10n.t(P.mergeByYou) }
        public var automatically: String { l10n.t(P.mergeAutomatically) }
    }
    private static let en = Words(OrbitL10n(.en))

    public static let mergeToMain: String = mergeTo("main")
    /// The same press, said of the branch the candidate merges into: the project's main branch, by
    /// name — web's `mergeTo`.
    public static func mergeTo(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.approvalMergeTo, ["branch": .text(main)])
    }
    public static let notNow = en.notNow
    public static let merging = en.merging
    public static let cancel = en.cancel
    public static let openCoordinator = en.openCoordinator
    /// §7.5's provenance mark — the same one the exception and blocker cards carry.
    public static let provenance = en.provenance
    public static let mergedHeading: String = mergedHeading("main", l10n: OrbitL10n(.en))
    /// C's heading when nobody pressed Merge — web's `MERGED_AUTOMATICALLY_HEADING`. The receipt is
    /// the only place the owner learns Orbit merged it by itself (§3.3 M-T11), so it says so first.
    public static let mergedAutomaticallyHeading: String = mergedAutomaticallyHeading("main", l10n: OrbitL10n(.en))
    /// The two headings above, said of the branch the candidate merged into.
    public static func mergedHeading(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.mergePageMerged, ["branch": .text(main)])
    }
    public static func mergedAutomaticallyHeading(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.mergePageMergedAuto, ["branch": .text(main)])
    }
    /// Who merged it, where a pressed merge says "by you" — web's `BY_ORBIT`
    /// (docs/mocks/all-projects-automatic ⑤).
    public static let byOrbit = en.byOrbit
    /// What a card whose candidate the read no longer publishes says about itself: a newer
    /// candidate replaced it, or it was answered at another end. It stays on screen saying so —
    /// a card that vanished would leave the reader wondering what they had been about to press.
    public static let supersededTitle = en.supersededTitle
    public static let superseded = en.superseded
    /// B's second row, verbatim from mock 4: the whole point is that the reader may walk away.
    public static let nothingToDo = en.nothingToDo

    /// Which card to draw, or nil while there is nothing to say: a candidate still being checked
    /// is not a question yet, and one that was declined, cancelled or superseded is not one any
    /// more. Both are the ordinary case, and neither is a card.
    public static func stage(_ view: ProjectPromotionView?) -> PromotionStage? {
        switch view?.state {
        case .ready: return .askingYou
        case .confirmed, .rechecking: return .merging
        case .merged: return .merged
        case .blocked: return .blocked
        default: return nil
        }
    }

    /// When a check blocked this candidate, or nil for one in any other state.
    ///
    /// State D's own moment, `project_promotion.decided_at` on the wire, and the half of web's
    /// `promotionRecordMoment` this client reads: a merge's moment is `merged.at`, which `Receipt`
    /// carries. The conversation draws the card at it instead of at the tail
    /// (`DeliveryAnchor.promotion`), so both ends put the same card in the same place.
    public static func blockedAt(_ view: ProjectPromotionView) -> String? {
        stage(view) == .blocked ? view.decidedAt : nil
    }

    /// Only a READY candidate may be confirmed (§3.3): a blocked one's checks did not pass, and a
    /// confirmed one is already landing.
    public static func confirmable(_ view: ProjectPromotionView?) -> Bool {
        view?.state == .ready
    }

    /// The card's heading, per state.
    public static func title(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let args: [String: OrbitL10n.Argument] = ["source": .text(shortRef(view.sourceRef)),
                                                  "branch": .text(RunSettings.mainBranchName(view.upstreamRef))]
        let into = RunSettings.mainBranchName(view.upstreamRef)
        switch stage(view) {
        case .merging:
            if view.execution?.state == "QUEUED" { return l10n.t(P.promoteHeadingQueued, args) }
            if view.execution?.state != "RUNNING" { return l10n.t(P.promoteHeadingConfirmed, args) }
            if view.execution?.phase == "CHECK" { return l10n.t(P.promoteHeadingRechecking, args) }
            return l10n.t(P.promoteHeadingMerging, args)
        case .merged:
            return view.merged?.automatic == true ? mergedAutomaticallyHeading(into, l10n: l10n) : mergedHeading(into, l10n: l10n)
        case .blocked: return l10n.t(P.promoteHeadingBlocked, args)
        default: return l10n.t(P.promoteHeadingAsk, args)
        }
    }

    /// The transcript preview keeps the branch on its own line, outside the heading.
    public static func previewTitle(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let into = RunSettings.mainBranchName(view.upstreamRef)
        switch stage(view) {
        case .askingYou: return mergeTo(into, l10n: l10n)
        case .merging: return "\(mergingActionLabel(view, l10n: l10n)) · \(into)"
        case .blocked: return l10n.t(OrbitL10n.Sessions.approvalMergeBlocked, ["branch": .text(into)])
        case .merged: return title(view, l10n: l10n)
        case .none: return Words(l10n).supersededTitle
        }
    }

    public static func previewCounts(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let taskCount = taskCount(view, l10n: l10n)
        guard let commits = view.commitsAhead else { return taskCount }
        return "\(l10n.t(P.branchCommits, ["count": .number(commits)])) · \(taskCount)"
    }

    /// No commands in the preview, but every recorded check contributes to its verdict.
    public static func previewChecks(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard !view.checks.isEmpty else { return l10n.t(P.mergeNoChecks) }
        if view.checks.contains(where: { $0.timedOut == true }) { return l10n.t(P.mergeChecksTimedOut) }
        return l10n.t(view.checks.allSatisfy(\.passed) ? P.mergeChecksPassed : P.mergeChecksFailed)
    }

    /// `project/bg-jobs · 7 commits ahead of main` — mock 4's Branch row.
    public static func branchLine(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let branch = shortRef(view.sourceRef)
        guard let ahead = view.commitsAhead else { return branch }
        let into = RunSettings.mainBranchName(view.upstreamRef)
        return "\(branch) · \(l10n.t(P.mergeCommitsAhead, ["count": .number(ahead), "branch": .text(into)]))"
    }

    /// `4 landed on the branch` — how much this merge would carry.
    public static func tasksLine(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.promoteTasksLanded, ["count": .text(String(view.taskIds.count))])
    }

    /// `✓ Passed on the combined tree · <command> · 6m 12s`, or what failed instead. The check the
    /// owner is being asked to trust, named by the command that ran and how long it took.
    public static func checksLine(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard !view.checks.isEmpty else { return l10n.t(P.mergeChecksNoneRecorded) }
        return view.checks.map { check in
            let elapsed = check.durationMs.map { " · \(duration(ms: $0))" } ?? ""
            let verdict = l10n.t(check.passed ? P.promoteChecksPassed
                                 : (check.timedOut == true ? P.mergeCheckTimedOutOnTree : P.mergeCheckFailedOnTree))
            return "\(verdict) · \(check.command)\(elapsed)"
        }.joined(separator: "\n\n")
    }

    /// The upstream row: whether this candidate conflicts with it, and — on a re-check — that it
    /// moved. `no conflicts` is the fact the owner is deciding on.
    public static func upstreamLine(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard view.conflicts.isEmpty else {
            let into = RunSettings.mainBranchName(view.upstreamRef)
            return l10n.t(P.mergeFilesConflictWith, ["count": .number(view.conflicts.count), "branch": .text(into)])
        }
        return l10n.t(P.mergeNoConflicts)
    }

    /// `3 of 6 met on this branch — merging does not close the project`, from the criteria the
    /// console already read for the confirmation card. Nil when it has not read them: a card that
    /// invented "0 of 0 met" would be saying something about the project that nobody checked.
    public static func criteriaLine(met: Int, of total: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard total > 0 else { return nil }
        return l10n.t(P.promoteCriteriaMet, ["met": .text(String(met)), "total": .text(String(total))])
    }

    /// `exactly the tested tree 58f3a47 · as a merge commit` — what M-S3 promises.
    public static func landsLine(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let sha = String(view.sourceSha.prefix(7))
        let how = l10n.t(view.landsAs == "FAST_FORWARD" ? P.mergeLandsFastForward : P.promoteAsMergeCommit)
        return "\(l10n.t(P.promoteTestedTree, ["sha": .text(sha)])) · \(how)"
    }

    /// B's status row: the upstream moved after the check, so the combined tree is being checked
    /// again — and nobody has to press anything for that.
    public static func mergingStatusLine(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let into: [String: OrbitL10n.Argument] = ["branch": .text(RunSettings.mainBranchName(view.upstreamRef))]
        if view.execution?.state == "QUEUED" { return l10n.t(P.mergeStatusQueued, into) }
        guard view.execution?.state == "RUNNING" else { return l10n.t(P.mergeStatusWaiting) }
        switch view.execution?.phase {
        case "CHECK":
            return view.state == .rechecking
                ? l10n.t(P.mergeStatusMovedRechecking, into)
                : l10n.t(P.mergeStatusRechecking)
        case "FETCH": return l10n.t(P.mergeStatusFetching)
        case "MAIN_SYNC": return l10n.t(P.mergeStatusSyncing)
        case "REBASE": return l10n.t(P.mergeStatusRebasing)
        case "MERGE": return l10n.t(P.mergeStatusPreparing)
        case "VERIFY": return l10n.t(P.mergeStatusVerifying)
        case "PUSH": return l10n.t(P.mergeStatusPublishing, into)
        default: return l10n.t(P.mergeStatusStarting)
        }
    }

    public static func mergingActionLabel(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if view.execution?.state == "QUEUED" { return l10n.t(OrbitL10n.Sessions.displayQueued) }
        if view.execution?.state != "RUNNING" { return l10n.t(OrbitL10n.Sessions.ownerRequestConfirmed) }
        return view.execution?.phase == "CHECK" ? l10n.t(P.promoteRechecking) : Words(l10n).merging
    }

    /// C's commit row: what landed, who merged it, and when.
    public static func mergedLine(_ view: ProjectPromotionView, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let merged = view.merged else { return l10n.t(P.promoteStateMerged) }
        let when = RelativeTime.elapsed(merged.at, now: now).map { " · \($0)" } ?? ""
        let who = merged.automatic == true ? Words(l10n).byOrbit : Words(l10n).byYou
        let of = l10n.t(P.promoteMergeOf, ["source": .text(shortRef(view.sourceRef))])
        return "\(String(merged.sha.prefix(7))) · \(of) · \(who)\(when)"
    }

    /// C's undo row, on a merge Orbit made by itself: the one command that takes it back out
    /// of main. Nil on a pressed merge, whose receipt is what it always was — the owner chose that
    /// one and watched it happen; this one happened without them.
    public static func revertLine(_ view: ProjectPromotionView) -> String? {
        guard let merged = view.merged, merged.automatic == true else { return nil }
        return merged.revert
    }

    /// The word the card prints before `blockedByLine`'s sentence. Web's `BLOCKED_BY`.
    public static let blockedByLabel = en.blockedByLabel

    /// WHO IS IN FRONT OF THIS MERGE, when the project's own line is busy — the sentence that turns
    /// "Coordinator is resolving it" into an answer.
    ///
    /// A blocked candidate says why IT cannot merge (`blockedLine`); this says what the platform is
    /// doing about the branch until it can. The landings a project has in flight are the project's own
    /// read (`ProjectIntegrationView.landTasks`), and one of them is holding the line this merge has
    /// to go through — it targets either the branch the candidate merges FROM or the branch it merges
    /// INTO. Its `blockingReason` is the server's sentence about what holds THAT landing, and it names
    /// the job or the task in front of it, so the chain is read off two rows rather than inferred
    /// here: nothing in this function looks at a clock, a heartbeat or a task status.
    ///
    /// Nil when the line is doing nothing on those branches: a card with nothing to name says
    /// nothing, rather than inventing a step to point at. Web's `promotionBlockedBy`.
    public static func blockedByLine(_ view: ProjectPromotionView, landings: [ProjectLandTask],
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let holding = landings.first(where: { landing in
            guard let job = landing.landTask, job.state == "QUEUED" || job.state == "RUNNING" else {
                return false
            }
            // `refs/heads/x` and `x` are the same branch, and which spelling arrives is the server's.
            return shortRef(job.targetRef) == shortRef(view.sourceRef)
                || shortRef(job.targetRef) == shortRef(view.upstreamRef)
        }), let job = holding.landTask else { return nil }
        let phases = ProjectPage.integrationPhaseWords(RunSettings.mainBranchName(view.upstreamRef), l10n: l10n)
        let state = job.state == "RUNNING" ? (job.phase.flatMap { phases[$0] } ?? l10n.t(P.mergeInFrontRunning))
            : l10n.t(P.mergeInFrontQueued)
        let parts = [l10n.t(P.mergeInFrontLanding, ["task": .text(holding.taskTitle)]), state,
                     job.blockingReason?.summary].compactMap { $0 }
        return parts.joined(separator: " · ")
    }

    /// D's first row: why it cannot merge, in the files that say so.
    ///
    /// The reason the job gave comes first (`blockedReason`, migration 0409): a candidate whose
    /// branch is already on main, and one whose job errored, are blocked with no checks and no
    /// conflicts, and reading those two arrays said a check had failed when none had run. A block
    /// recorded before the reason was is read off the arrays as it always was. Web's
    /// `promotionBlockedLine`.
    public static func blockedLine(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let into = RunSettings.mainBranchName(view.upstreamRef)
        if view.blockedReason == "ALREADY_LANDED" {
            return l10n.t(P.mergeNothingAlreadyOn, ["source": .text(shortRef(view.sourceRef)), "branch": .text(into)])
        }
        if view.blockedReason == "ERROR" { return l10n.t(P.mergeStoppedOnError) }
        guard !view.conflicts.isEmpty else { return l10n.t(P.mergeTreeDidNotPass) }
        let n = view.conflicts.count
        let files = view.conflicts.prefix(3).joined(separator: l10n.t(P.checkoutPathsSeparator))
        return n > 3
            ? l10n.t(P.mergeFilesConflictMore, ["count": .number(n), "branch": .text(into), "files": .text(files),
                                                "more": .text(String(n - 3))])
            : l10n.t(P.mergeFilesConflictNamed, ["count": .number(n), "branch": .text(into), "files": .text(files)])
    }

    /// D's press, which reads rather than acts: who has the branch, and for how long. It moved onto
    /// the button from the body's `Who` row (owner decision 2026-09-24) because the grey
    /// `Merge to main` it used to say reads as "you cannot press this" — the opposite of what state
    /// D means, which is that the reader does not have to. Web's `RESOLVING`.
    public static let resolving = en.resolving
    /// The same press when the clock has handed the item to the reader: the `Who` row's other
    /// holder, carried so that moving the sentence onto the button loses nothing. Web's
    /// `IT_IS_YOURS`.
    public static let itIsYours = en.itIsYours

    /// Who holds a blocked candidate, off the project's open items (both groups): `.unread` until
    /// the read has come back, the item that names this candidate, or `.gone` when the read came
    /// back without one.
    ///
    /// Gone is nobody. The coordinator closed the exception and nothing else holds the branch — on
    /// 2026-10-09 because the work was already on main (project 34b78EQPNkVF8kM3ki7Ch) — and a
    /// press that said "Coordinator is resolving it" then, with its mark turning, named somebody who
    /// was not there.
    public static func holder(of promotionID: String, in items: ProjectOpenItemsView?) -> OwnerItemStanding {
        guard let items else { return .unread }
        let row = (items.needsYou + items.withCoordinator).first { $0.promotionId == promotionID }
        return row.map(OwnerItemStanding.open) ?? .gone
    }

    /// D's press, as one line: `Coordinator is resolving it · 2h` — or, once the item is the
    /// reader's own, `It is yours · waiting 2h`. An item that has not been read, or whose instant
    /// cannot be read, says who state D means and stops, exactly as the row did without one. Nil
    /// when nobody holds it (`.gone`): the press is not drawn, rather than naming somebody.
    public static func resolvingLine(_ holder: OwnerItemStanding, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let row: ProjectOpenItemRow?
        switch holder {
        case .gone: return nil
        case .unread: row = nil
        case .open(let held): row = held
        }
        let waited = row.flatMap { RelativeTime.parse($0.waitingSince) }
            .map { RelativeTime.span(now.timeIntervalSince($0)) }
        let words = Words(l10n)
        guard row?.assignee == .owner else { return words.resolving + (waited.map { " · \($0)" } ?? "") }
        return words.itIsYours + (waited.map { " · " + l10n.t(P.promoteWaiting, ["span": .text($0)]) } ?? "")
    }

    /// Whether the mark over that press turns. It is the card's one moving part, and it says
    /// somebody else is working on the branch — so it has no business turning over work that is
    /// waiting on the reader, nor over a press nobody holds.
    public static func resolvingSpins(_ holder: OwnerItemStanding) -> Bool {
        switch holder {
        case .gone: return false
        case .unread: return true
        case .open(let row): return row.assignee != .owner
        }
    }

    /// Whether that press is the reader's own: the item the clock handed them.
    public static func resolvingIsYours(_ holder: OwnerItemStanding) -> Bool {
        if case .open(let row) = holder { return row.assignee == .owner }
        return false
    }

    /// `asked 2h 10m ago`, A's footnote.
    public static func askedLine(_ view: ProjectPromotionView, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let askedAt = view.askedAt, let ago = RelativeTime.ago(askedAt, now: now) else {
            return nil
        }
        return l10n.t(P.mergeAsked, ["ago": .text(ago)])
    }

    /// How long a check took, to the second: "48s", "6m 12s", "1h 4m". Finer than the spans the
    /// rest of the card uses, because this is the number that says whether the tree was really
    /// exercised — mock 4 writes it out, and "6m" would lose that.
    static func duration(ms: Int) -> String {
        let total = Swift.max(0, ms) / 1_000
        if total < 60 { return "\(total)s" }
        let minutes = total / 60, seconds = total % 60
        if minutes < 60 { return seconds == 0 ? "\(minutes)m" : "\(minutes)m \(seconds)s" }
        let hours = minutes / 60, rest = minutes % 60
        return rest == 0 ? "\(hours)h" : "\(hours)h \(rest)m"
    }

    /// `refs/heads/x` → `x`, the way every ref is shown to a person here.
    public static func shortRef(_ ref: String) -> String {
        ref.hasPrefix("refs/heads/") ? String(ref.dropFirst("refs/heads/".count)) : ref
    }

    // MARK: the record a merge leaves

    /// One merge this conversation draws as a record.
    public struct Receipt: Equatable, Sendable, Identifiable {
        public let promotion: ProjectPromotionView
        /// The merge's own clock — the other four records read theirs off their payload, and this
        /// one has to carry it: a promotion with no `merged` is a candidate on offer, not a record,
        /// and `init?` is what keeps that from becoming a receipt nobody could place.
        public let moment: String

        public init?(promotion: ProjectPromotionView) {
            guard let at = promotion.merged?.at else { return nil }
            self.promotion = promotion
            self.moment = at
        }

        /// The row this record is drawn in — the card's own address rather than a second spelling of
        /// it, so the id the console dedupes on and the id the transcript draws cannot drift.
        public var id: String {
            DeliveredDecisionCard(kind: .promotionReceipt(promotion: promotion)).id
        }
    }

    /// The receipts this conversation draws, each where its merge HAPPENED — the fifth of the five
    /// records placed that way, beside the criteria decision's, the evidence decision's, the owner
    /// decision's and the standard set's confirmation.
    ///
    /// WHERE THIS USED TO BE DRAWN. A merge was drawn by the conversation's card strip, off
    /// `GET /projects/:id/promotions/current` — the candidate the branch is offering NOW. That row
    /// moves on to the next candidate the branch produces, so the receipt for a merge sat at the
    /// bottom of the pane for the life of the project: under every later message, in conversations
    /// started long afterwards, and after the project was done. The account owner's report,
    /// 2026-09-21, on this client: `✓ Merged into main · df444ca · merge of project/34ODo… · 41m`,
    /// fixed at the bottom of a conversation the merge was not the last thing in. Web was fixed the
    /// same way and from a read of its own (`GET /projects/:id/promotions/merged`, `mergedAt` as the
    /// anchor — `ProjectPromotionReceipt`); this is that read, and this is that anchor.
    ///
    /// A merge older than everything this console holds is still drawn: the record carries the
    /// merge's own `merged.at`, and the row it belongs in is resolved against the rows loaded at
    /// render time (`ReceiptAnchor.Placement`) — where it happened when that row is loaded, the head
    /// of the window when the moment is above it.
    public static func receipts(merged: [ProjectPromotionView]) -> [Receipt] {
        merged.compactMap(Receipt.init)
    }

    // MARK: the project's sessions page, and the conversation's one line

    /// The merge card's heading on the project's sessions page (owner decision 2026-10-06: the
    /// merge lives there, not in the coordinator's conversation). The branch is the line under it —
    /// the page is the project's own, so the heading says only what is being asked of main. Web's
    /// `promotionPageTitle`.
    public static func pageTitle(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let into: [String: OrbitL10n.Argument] = ["branch": .text(RunSettings.mainBranchName(view.upstreamRef))]
        switch stage(view) {
        case .askingYou: return l10n.t(P.mergePageAsk, into)
        case .merging:
            if view.execution?.state == "QUEUED" { return l10n.t(P.mergePageQueued, into) }
            if view.execution?.state != "RUNNING" { return l10n.t(P.mergePageConfirmed, into) }
            if view.execution?.phase == "CHECK" { return l10n.t(P.mergePageRechecking, into) }
            return l10n.t(P.mergePageMerging, into)
        case .merged: return title(view, l10n: l10n)
        case .blocked: return l10n.t(P.mergePageBlocked, into)
        case .none: return Words(l10n).supersededTitle
        }
    }

    /// `2 tasks · 10 files` — what the card carries, under the branch line that already says how
    /// many commits.
    public static func pageCounts(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let tasks = taskCount(view, l10n: l10n)
        guard let files = view.filesChanged else { return tasks }
        return "\(tasks) · \(l10n.t(P.checkoutFiles, ["count": .number(files)]))"
    }

    /// The titles of the tasks a candidate carries, at most `limit` of them, and how many more
    /// there are. A task the read did not name (a server older than `tasks`) is still counted in
    /// `more`, so the card never says it carries less than it does.
    public static func taskTitles(_ view: ProjectPromotionView, limit: Int = 3) -> (shown: [String], more: Int) {
        let shown = view.tasks.prefix(Swift.max(0, limit)).map(\.title)
        return (shown, Swift.max(view.taskIds.count, view.tasks.count) - shown.count)
    }

    /// `+2 more`, under the titles — nil when they were all named.
    public static func moreTasks(_ more: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        more > 0 ? l10n.t(P.mergeMoreTasks, ["count": .text(String(more))]) : nil
    }

    /// The trailing word on the conversation's line while the candidate is asking.
    public static let review = en.review
    /// The page card's badge while it asks — the compact card's own word for the same state.
    public static let needsYouBadge = en.needsYouBadge
    /// The page card's way into the full review.
    public static let details = en.details
    /// B's sentence on the page card, where it stands alone rather than as the `You` row's value.
    public static let pageNothingToDo = en.pageNothingToDo
    /// The checking card's last line, under the merge job's row, when Orbit will merge a passing
    /// check into main itself — no card asks anything. Web's
    /// `ON_PASS_MERGES`.
    public static let onPassMerges = en.onPassMerges
    /// The same line when a passing check becomes the orange "Merge into main?" card. Web's
    /// `ON_PASS_ASKS`.
    public static let onPassAsks = en.onPassAsks
    /// A confirmed merge the owner has asked to stop, before the push (§3.3 M-T10) — the card's
    /// title and its one status line. Web's `CANCELLING_THE_MERGE` / `CANCEL_STOPS_SOON`.
    public static let cancellingTheMerge = en.cancellingTheMerge
    public static let cancelStopsSoon = en.cancelStopsSoon
    /// The ask that came after the push boundary: the push is the fact now.
    public static let tooLateToCancel = en.tooLateToCancel
    /// And that a pre-push cancel is not yet an outcome.
    public static let cancelMayStillMerge = en.cancelMayStillMerge
    /// The cancelled-in-progress card's press, which is no longer a press.
    public static let cancelRequestedLabel = en.cancelRequestedLabel
    /// The head's clause while a stop has been asked for and the runner has not answered.
    public static let stopRequestedClause = en.stopRequestedClause
    /// The timed-out card's two doors (revision 16 / J-T10). Web's `RERUN_THE_CHECK` / `ABANDON`.
    public static let rerunTheCheck = en.rerunTheCheck
    public static let abandon = en.abandon
    public static let rerunCheckReason = "Re-run the timed-out check from the merge card."
    public static let rerunFailed = en.rerunFailed
    public static let abandonFailed = en.abandonFailed

    /// What a passing check leads to, said while the check still runs: the reader learns now whether
    /// to wait for a question or walk away (owner decision 2026-10-15, on the 2026-10-06 board
    /// docs/mocks/project-merge-sessions-page/02-card-states.html). Nil unless the candidate is being
    /// checked and the server said which — a server older than `onPass` says nothing, and neither
    /// does the card. Web's `promotionOnPassLine`.
    public static func onPassLine(_ view: ProjectPromotionView?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let view, view.state == .checking else { return nil }
        switch view.onPass {
        case "MERGE": return Words(l10n).onPassMerges
        case "ASK": return Words(l10n).onPassAsks
        default: return nil
        }
    }

    /// Why a merge into main asks (owner decision 2026-11-10): the project lands directly on main,
    /// Orbit lands its work, and no merge happens there by itself — the line's rule. Nil unless the
    /// candidate is asking (READY) and both facts are read and say so — a fact not loaded draws no
    /// line. The press under it opens How it runs (`letAgentPushInstead`).
    public static func askReason(_ view: ProjectPromotionView?, line: IntegrationLine?,
                                 deliveryMode: DeliveryMode?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let view, view.state == .ready, line == .main, deliveryMode == .platform
        else { return nil }
        return askReason(RunSettings.mainBranchName(view.upstreamRef), l10n: l10n)
    }
    public static func askReason(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.promoteAsksBecauseMain, ["branch": .text(main)])
    }
    public static let letAgentPushInstead = en.letAgentPushInstead

    // MARK: chat about a blocked merge

    /// D's way to where its handling is drawn, inside the conversation that handles it — web's `SEE_THE_EXCEPTION`.
    public static let seeTheException = en.seeTheException
    public static let chatPrefix = "About this merge: "
    public static func chatBanner(_ view: ProjectPromotionView) -> String { chatPrefix + title(view) }

    /// What D's Chat about this carries ahead of the reader's message, as web's `promotionChatContext`: the merge and
    /// why it cannot happen, the item holding it and where that stands, with the ids. It confirms nothing.
    public static func chatContext(projectTitle: String?, view: ProjectPromotionView, item: ProjectOpenItemRow?,
                                   now: Date = Date()) -> String {
        let into = RunSettings.mainBranchName(view.upstreamRef)
        let inProject = projectTitle.map { " in “\($0)”" } ?? ""
        var lines = ["About the merge of \(shortRef(view.sourceRef)) into \(into)\(inProject), which can’t happen yet:", "",
                     "Why: \(blockedLine(view))"]
        if let item { lines.append("Exception: \(item.title)" + (item.detailLine.isEmpty ? "" : " — \(item.detailLine)")) }
        let stands = item.flatMap { resolvingLine(.open($0), now: now) }
        lines.append("Where it stands: \(stands ?? "no exception item has been filed for it yet")")
        let ids = ["promotion \(view.promotionId)", item.map { "open item \($0.itemId)" },
                   view.decidedAt.map { "blocked at \($0)" }].compactMap { $0 }
        return (lines + ["", "(\(ids.joined(separator: " · ")))"]).joined(separator: "\n")
    }

    /// How the conversation's line is drawn: orange only while it waits on the reader, which is
    /// the one state the needs-you bar counts.
    public enum EventTone: Equatable, Sendable { case needsYou, working, blocked, quiet }

    /// The coordinator conversation's one line for a candidate, in place of the card it used to
    /// draw there. Same states, same words as the page's card, so the line and the card cannot say
    /// two things about one merge. Web's `promotionEventLine`.
    public static func eventLine(_ view: ProjectPromotionView?, l10n: OrbitL10n = OrbitL10n(.en)) -> (text: String, tone: EventTone) {
        guard let view, let stage = stage(view) else { return (Words(l10n).supersededTitle, .quiet) }
        switch stage {
        case .askingYou:
            return (l10n.t(P.mergeWaitingForYou, ["branch": .text(RunSettings.mainBranchName(view.upstreamRef))]), .needsYou)
        case .merging: return (pageTitle(view, l10n: l10n), .working)
        case .blocked: return ("\(pageTitle(view, l10n: l10n)) · \(blockedReason(view, l10n: l10n))", .blocked)
        case .merged: return (receiptLine(view, l10n: l10n), .quiet)
        }
    }

    /// D's reason in a few words, for a line too short for the files: `2 files conflict`, or
    /// `checks failed` — the job's own reason first, as in `blockedLine`. Web's
    /// `promotionBlockedReason`.
    public static func blockedReason(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if view.blockedReason == "ALREADY_LANDED" { return l10n.t(P.mergeReasonNothing) }
        if view.blockedReason == "ERROR" { return l10n.t(P.mergeReasonErrored) }
        guard !view.conflicts.isEmpty else { return l10n.t(P.mergeReasonChecksFailed) }
        return l10n.t(P.mergeReasonConflict, ["count": .number(view.conflicts.count)])
    }

    /// The record's one line in the conversation: `✓ Merged into main · 8d5a868 · 2 tasks`, and
    /// ` · automatically` when nobody pressed Merge — the receipt is still the only place that says
    /// so (§3.3 M-T11).
    public static func receiptLine(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts = [mergedHeading(RunSettings.mainBranchName(view.upstreamRef), l10n: l10n)]
        if let sha = view.merged?.sha { parts.append(String(sha.prefix(7))) }
        parts.append(taskCount(view, l10n: l10n))
        if view.merged?.automatic == true { parts.append(Words(l10n).automatically) }
        return parts.joined(separator: " · ")
    }

    /// The timeline row's heading on the sessions page. The check mark is the row's icon there.
    public static func timelineTitle(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.mergeMergedInto, ["branch": .text(RunSettings.mainBranchName(view.upstreamRef))])
    }

    /// The timeline row's second line: `8d5a868 · 2 tasks · by you`, or `· automatically`.
    public static func timelineDetail(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let who = view.merged?.automatic == true ? Words(l10n).automatically : Words(l10n).byYou
        return [view.merged.map { String($0.sha.prefix(7)) }, taskCount(view, l10n: l10n), who]
            .compactMap { $0 }.joined(separator: " · ")
    }

    /// The receipt's `Now on main` row. The request's `4 landed on the branch` answered "how much
    /// would this carry"; read on a receipt it said nothing about what is now on main.
    public static func nowOnMainLine(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        taskCount(view, l10n: l10n)
    }

    /// That row's label: the branch the candidate merged into, by name — `Now on main` for a
    /// project on main.
    public static func nowOnLabel(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.promoteNowOn, ["branch": .text(RunSettings.mainBranchName(view.upstreamRef))])
    }

    /// `5 commits · 10 files` — the receipt's size row, nil when the read gave neither.
    public static func changesLine(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let parts = [view.commitsAhead.map { l10n.t(P.branchCommits, ["count": .number($0)]) },
                     view.filesChanged.map { l10n.t(P.checkoutFiles, ["count": .number($0)]) }].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    static func taskCount(_ view: ProjectPromotionView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.mergeTaskCount, ["count": .number(view.taskIds.count)])
    }
}

/// What the project's sessions page draws under its progress card about main: the candidate's own
/// card while it asks, merges or is blocked, and the merge check's live line before any of that.
/// Nothing at all when none of them applies — the page is then what it was before (§ owner
/// decision 2026-10-06).
public enum ProjectMergeCard {
    public enum Shape: Equatable, Sendable {
        /// The merge check is running on the combined tree; nobody is being asked anything yet.
        case checking
        case asking
        case merging
        case blocked
    }

    /// The two job kinds that are about main. Their live line belongs to the merge card; a task
    /// landing on the project branch keeps the progress card's line.
    public static let mergeJobKinds: Set<String> = ["CHECK_PROMOTION", "LAND_PROMOTION"]

    public static func isMergeJob(_ inFlight: ProjectIntegrationInFlight?) -> Bool {
        inFlight?.kind.map(mergeJobKinds.contains) == true
    }

    public static func shape(promotion: ProjectPromotionView?,
                             integration: ProjectIntegrationView?) -> Shape? {
        switch promotion.flatMap(PromotionCards.stage) {
        case .askingYou: return .asking
        case .merging: return .merging
        case .blocked: return .blocked
        case .merged, .none:
            return isMergeJob(integration?.inFlight) ? .checking : nil
        }
    }

    /// The merge job's live line, for the merge card — nil when the job in flight is not one.
    public static func mergeLandingLine(_ view: ProjectIntegrationView, now: Date = Date(),
                                        updatedAt: Date? = nil,
                                        refreshFailed: Bool = false) -> ProjectPage.LandingLine? {
        guard isMergeJob(view.inFlight) else { return nil }
        return ProjectPage.landingLine(view, now: now, updatedAt: updatedAt, refreshFailed: refreshFailed)
    }
}

// MARK: - an exception that became the owner's

/// Where one open item stands right now, as the owner's own read publishes it.
///
/// The same three states the question card has, and for the same reason: a card is delivered once
/// and then re-derived from the read on every render, and "the read has not come back yet" is a
/// third state that must never be drawn as "the item went away".
public enum OwnerItemStanding: Equatable, Sendable {
    /// No read has come back. The card draws with dead buttons rather than claiming anything.
    case unread
    /// The item, as the owner's read publishes it.
    case open(ProjectOpenItemRow)
    /// The read came back and this item is not in it: resolved here, resolved elsewhere (the
    /// coordinator closed it, the task moved on), or handed back to the coordinator by this press.
    case gone
}

/// The exception that became the owner's without anybody asking, and the pause they are the only
/// one who can lift (contract §7.5, mock 5's right column and mock 6 ①).
///
/// WHY IT EXISTS AT ALL. The server counts these two among the four owner items and lands the count
/// on the project's coordinator conversation, so the session list, the console header and the
/// needs-you banner all light up on it. On the web the card is drawn in that same conversation
/// (`ProjectExceptionCards` in `WorkspaceView.tsx`) — and on this client it was not, for a while:
/// a row said "Waiting for approval", the banner said "Escalated to you", and pressing either
/// opened a conversation with nothing in it to press. A badge that opens nothing is worse than a
/// dark one, which is the rule the server's own counting read is written under.
///
/// WHY ONLY THE OWNER'S GROUP. `ExceptionCards.cards` reads the same group the question card does
/// (`needsYou`), not everything the project has open: an item still with the coordinator is
/// somebody's work in progress, and a second copy of that work on the owner's phone would be the
/// same list drawn twice.
public enum ExceptionCards {
    typealias P = OrbitL10n.Projects
    typealias S = OrbitL10n.Sessions
    typealias C = OrbitL10n.Common

    /// Every fixed sentence this card draws, in one UI language. The statics below are the English
    /// ones, which the parity tests and the English-only callers keep reading.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        func w(_ key: String) -> String { l10n.t(key) }

        public var escalatedTitle: String { w(S.lineEscalated) }
        public var pauseTitle: String { w(S.linePaused) }
        public var landedTitle: String { w(S.lineLandedUnconfirmed) }
        public var provenance: String { w(P.projectFromOrbit) }
        public var provenanceTitle: String { w(P.projectFromOrbitTitle) }
        public var askCoordinatorAgain: String { w(P.projectActionAskAgain) }
        public var resume: String { w(P.projectActionResume) }
        public var chatPlaceholder: String { w(S.composerReplyCoordinator) }
        public var gone: String { w(P.projectExceptionGone) }
        public var unreadable: String { w(P.projectExceptionUnreadable) }
        public var returned: String { w(P.projectExceptionReturned) }
        public var resumed: String { w(S.projectResumedTitle) }
        public var notResumed: String { w(P.projectNotResumed) }
        public var notReturned: String { w(P.projectExceptionNotReturned) }
        public var showLess: String { w(C.showLess) }
        public var landingFactLabel: String { w(P.projectFactLanding) }
        public var runnerFactLabel: String { w(P.projectFactRunner) }
        public var stepFactLabel: String { w(P.projectFactStep) }
        public var theRunnerWord: String { w(P.projectLeaseTheRunner) }
        public var taskLabel: String { w(P.projectFactTask) }
        public var intoLabel: String { w(P.projectFactInto) }
        public var filesLabel: String { w(P.projectFactFiles) }
        public var afterAFixLabel: String { w(P.projectFactAfterFix) }
        public var checkLabel: String { w(P.projectFactCheck) }
        public var branchLabel: String { w(P.projectFactBranch) }
        public var howLabel: String { w(P.projectFactHow) }
        public var retriesLabel: String { w(P.projectFactRetries) }
        public var errorLabel: String { w(P.projectFactError) }
        public var nothingLandedWord: String { w(P.projectFactNothingLanded) }
        public var afterAFix: String { w(P.projectFactAfterFixBody) }
        public var branchUnchanged: String { w(P.projectBranchUnchanged) }
        public var openTaskSession: String { w(P.projectActionOpenTaskSession) }
        public var openLanding: String { w(P.projectActionOpenLanding) }
        public var abandon: String { w(P.projectActionAbandon) }
        public var accept: String { w(P.projectActionAccept) }
        public var observeAgain: String { w(P.projectActionObserve) }
        public var retry: String { w(C.retry) }
        public var rerunCheck: String { w(P.projectActionRerunCheck) }
        public var abandonMayHavePushed: String { w(P.projectWhyAbandonMayHavePushed) }
        public var abandonFailed: String { w(P.projectAbandonFailed) }
        public var promotionRetryConsequence: String { w(P.projectWhyPromotionRetry) }
        public var taskRunAgainConsequence: String { w(P.projectWhyTaskRunAgain) }
        public var markHandledConsequence: String { w(P.projectWhyMarkHandled) }
        public var markHandled: String { w(P.projectMarkHandled) }
        public var markHandledTitle: String { w(P.projectMarkHandledTitle) }
        public var markHandledBody: String { w(P.projectMarkHandledBody) }
        public var markHandledReason: String { w(P.projectWhyNoLongerOpen) }
        public var notMarkedHandled: String { w(P.projectItemNotClosed) }
        public var notRerunCheck: String { w(P.projectCheckNotRerun) }
        public var notRetriedLanding: String { w(P.projectIntegrationNotRetried) }
        public var notRunAgain: String { w(P.projectTaskNotRunAgain) }
        public var handled: String { w(P.projectExceptionMarkedHandled) }
        public var notAccepted: String { w(P.projectAcceptFailed) }
        public var accepted: String { w(P.taskEvidenceAccepted) }
        public var observeTitle: String { w(P.projectObserveTitle) }
        public var observeBody: String { w(P.projectObserveBody) }
        public var observeReason: String { w(P.projectObserveReason) }
        public var notObserved: String { w(P.projectObserveFailed) }
        public var handlingLabel: String { w(P.projectTagHandling) }
        public var reasonLabel: String { w(P.projectFactReason) }
        public var escalatedUnreachableHeading: String { w(P.projectYoursUnreachable) }
        public var escalatedReachableHeading: String { w(P.projectYoursReachable) }
        public var coordinatorEndedHeading: String { w(P.projectYoursEnded) }
        public var handedOverHeading: String { w(P.projectYoursHandedOver) }
        public var noCoordinatorHeading: String { w(P.projectYoursNoCoordinator) }
        public var noReportHeading: String { w(P.projectYoursNoReport) }
        public var chainLimitHeading: String { w(P.projectYoursChain) }
        public var requiredActionFallback: String { w(P.projectRequiredActionFallback) }
        public var fixingTag: String { w(P.projectTagFixing) }
        public var beingFixedIn: String { w(P.projectBeingFixedIn) }
        public var fixingNothingForYou: String { w(P.projectFixingNothing) }
        public var whoFixesItLabel: String { w(P.projectWhoFixes) }
        public var whoFixesCoordinator: String { w(P.projectWhoCoordinator) }
        public var whoFixesYou: String { w(P.projectWhoYou) }
        public var fixItMyself: String { w(P.projectFixMyself) }
        public var startNewCoordinator: String { w(S.composerNewCoordinator) }
        public var setUpCoordinator: String { w(P.projectSetUpCoordinator) }
        public var chatFirstLink: String { w(P.projectChatFirst) }
        public var askAgainOnceBack: String { w(P.projectAskAgainOnceBack) }
        public var runnerDownSentence: String { w(P.projectWhoRunnerDown) }
        public var coordinatorEndedSentence: String { w(P.projectWhoEnded) }
        public var noCoordinatorSentence: String { w(P.projectWhoNone) }
        public var handedOverSentence: String { w(P.projectWhoHandedOver) }
        public var handoverNoteCaption: String { w(P.projectHandoverCaption) }
        public var closesByItselfLine: String { w(P.projectClosesByItself) }
        public var alreadySettled: String { w(P.projectAlreadySettled) }
        public var markHandledSettledConsequence: String { w(P.projectMarkHandledSettled) }
        public var handledTag: String { w(P.projectTagHandled) }
        public var supersededTag: String { w(P.projectTagSuperseded) }
        public var seeTheNewItem: String { w(P.projectSeeNewItem) }
        public var cancelTaskTitle: String { w(P.projectCancelTaskTitle) }
        public var cancelTaskOK: String { w(P.projectActionCancelTask) }
        public var cancelTaskBody: String { w(P.projectCancelTaskBody) }
        public var taskNotCancelled: String { w(P.projectTaskNotCancelled) }
        public var cancelTaskSettledConsequence: String { w(P.projectCancelTaskSettled) }
        public var detailsLabel: String { w(P.projectDetailsLabel) }
        public var cameToYouLabel: String { w(P.projectCameToYouLabel) }
        public var fixItMyselfConflict: String { w(P.projectFixMyselfConflict) }
        public var fixItMyselfCheck: String { w(P.projectFixMyselfCheck) }
        public var fixItMyselfDefault: String { w(P.projectFixMyselfDefault) }
        /// The browser's own fallbacks: a wait no clock could read, and a moment it could not.
        public var aWhile: String { w(P.projectAWhile) }
        public var unknown: String { w(C.unknown) }
    }
    static let en = Words(OrbitL10n(.en))

    /// The card's header, in the words the needs-you banner uses for the same kind, so a person who
    /// pressed the banner finds the card saying what the banner said. `OwnerItemCardsTests` holds
    /// both to `NeedsYouLogic.ownerItemWord` — the banner and the card are the same fact.
    public static let escalatedTitle = en.escalatedTitle
    public static let pauseTitle = en.pauseTitle
    /// Work that reached main without the owner's confirmation (§10.7) is the owner's from birth and
    /// never escalated, so its card wears its own kind word — the banner's, and Android's header.
    public static let landedTitle = en.landedTitle

    /// The header a card wears: the pause's, the fifth kind's, or the escalation's — by the item it
    /// was last read as (nil before the first read, which is drawn as an escalation, as every card
    /// that is not a pause always was).
    public static func title(_ kind: ProjectOpenItemKind?, isPause: Bool,
                             l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let w = Words(l10n)
        if isPause { return w.pauseTitle }
        return kind == .landedWithoutConfirmation ? w.landedTitle : w.escalatedTitle
    }

    /// Whether a row is drawn as the landed card (the browser's `LandedItemCard`): work that reached
    /// the branch without the owner's confirmation, theirs, with no repair task on it.
    public static func landedCardHere(_ row: ProjectOpenItemRow) -> Bool {
        row.kind == .landedWithoutConfirmation && row.assignee == .owner && !fixing(row)
    }

    /// Where the landed card's `Open task session` link goes, or nil when the row offers no session.
    public static func landedSessionLink(_ row: ProjectOpenItemRow) -> URL? {
        presses(row).contains { $0.action == .openTaskSession } ? openTaskSessionLink(row) : nil
    }

    /// Whether the landed card draws Accept: the server listed it and the row carries its address.
    public static func landedAcceptable(_ row: ProjectOpenItemRow) -> Bool {
        presses(row).contains { $0.action == .accept } && addressed(row, .accept)
    }

    /// A `LANDED_WITHOUT_CONFIRMATION` title — `Reached <branch> without your confirmation: <work>` —
    /// as its card's two lines: the status, and the work it is about. A title that does not read
    /// that way keeps whole as the heading under the kind word. The browser's `landedTitleParts`.
    public static func landedTitleParts(_ title: String, l10n: OrbitL10n = OrbitL10n(.en))
        -> (status: String, subject: String) {
        let prefix = "Reached "
        let marker = " without your confirmation: "
        guard title.hasPrefix(prefix), let range = title.range(of: marker),
              range.lowerBound > title.index(title.startIndex, offsetBy: prefix.count),
              range.upperBound < title.endIndex else {
            return (Words(l10n).landedTitle, title)
        }
        return (String(title[..<range.lowerBound]) + " without your confirmation",
                String(title[range.upperBound...]))
    }
    /// §7.5's provenance mark, the same one the merge and question cards carry.
    public static let provenance = en.provenance
    public static let provenanceTitle = en.provenanceTitle
    /// Mock 5's press: the item goes back to the conversation that should have had it (§4.7).
    /// Nothing is retried and nothing ends — what the coordinator does about it is the coordinator's.
    public static let askCoordinatorAgain = en.askCoordinatorAgain
    /// Mock 6 ①'s press (§6.3 F-T4): the coordinator stops being paused and starts working again.
    public static let resume = en.resume
    /// What the composer's bar says the reply is about, and what the empty composer asks for —
    /// `Approvals.chatAction` is the button, these are what arming it says (`ComposerView`).
    ///
    /// Two prefixes because the two cards are two things: a pause is not an exception, and a
    /// coordinator reading "About this exception: The coordinator paused itself" would be told the
    /// wrong noun by the card that knows better.
    public static let chatPrefix = "About this exception: "
    public static let pauseChatPrefix = "About this pause: "
    /// What the armed composer asks for. A message, not an answer: no door is waiting on it.
    public static let chatPlaceholder = en.chatPlaceholder

    /// The bar's one line, for one row: the card's own word for what this is, then the item — one
    /// catalog sentence per noun (`composerReplyAboutException` / `…AboutPause`), which the two
    /// prefixes above are the English halves of.
    public static func chatBanner(_ row: ProjectOpenItemRow, isPause: Bool,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(isPause ? S.composerReplyAboutPause : S.composerReplyAboutException,
               ["title": .text(row.title)])
    }
    /// What a card whose item the read no longer carries says about itself. Native-only copy, and
    /// deliberately so: the browser re-derives its cards from the read on every render and the card
    /// simply goes, which leaves a reader who just pressed something with nothing to read.
    public static let gone = en.gone
    /// The read did not come back. Native-only, like the question card's `unreadable`.
    public static let unreadable = en.unreadable
    /// The receipts, drawn only for a press made on THIS screen: what it sent, and where. All three
    /// are native-only words, and deliberately so — the browser re-derives its cards from the read
    /// and the card simply goes, which leaves a reader who just pressed something with nothing to
    /// read.
    public static let returned = en.returned
    public static let resumed = en.resumed
    /// `Owner: you · waiting 2h 10m` — the browser's `ownerLine`, owner arm.
    public static let ownerPrefix = "Owner: you"
    /// What a refused resume says, in the browser's headline (`FusePauseCard`'s alert).
    public static let notResumed = en.notResumed
    /// What a refused hand-back says. Native-only: the browser draws the server's own sentence.
    public static let notReturned = en.notReturned

    /// The items this client draws a card for: the owner's group, minus the two kinds that have
    /// cards of their own (`CoordinatorQuestions.open`, `PromotionCards.stage`). Mirrors the web's
    /// `ItemAsCard`, which draws nothing for those two for the same reason — one question, answered
    /// in one place.
    public static func cards(_ items: ProjectOpenItemsView?) -> [ProjectOpenItemRow] {
        (items?.needsYou ?? []).filter {
            $0.kind != .coordinatorQuestion && $0.kind != .promotionApproval
        }
    }

    /// The owner's exceptions whose handling has ended — what the browser keeps a card for
    /// (`SettledItemCard`). One the owner never held is not theirs to be told about.
    public static func settled(_ items: ProjectOpenItemsView?) -> [ProjectOpenItemRow] {
        (items?.settled ?? []).filter {
            $0.assignee == .owner && $0.outcome != nil && $0.kind != .fusePaused
                && $0.kind != .coordinatorQuestion && $0.kind != .promotionApproval
        }
    }

    /// Where one item stands, by the address the card was delivered under.
    public static func standing(items: ProjectOpenItemsView?,
                                itemId: String) -> OwnerItemStanding {
        guard let items else { return .unread }
        guard let row = cards(items).first(where: { $0.itemId == itemId }) else { return .gone }
        return .open(row)
    }

    /// Whether this card is still something waiting on the reader — what the console's in-session
    /// bar counts (`ConsoleModel.openBelowRows`). The browser's pinned line points at the same cards
    /// (`isOwnerExceptionCard` in `ProjectProgressStatus.tsx`).
    public static func isOpen(_ standing: OwnerItemStanding) -> Bool {
        if case .open = standing { return true }
        return false
    }

    /// Whether the pause may be lifted: the server lists `RESUME` only while there is an episode to
    /// resume, and the door takes the episode by id — so a card missing either is a card whose press
    /// the server would refuse.
    public static func resumable(_ row: ProjectOpenItemRow) -> Bool {
        row.fuseEpisodeId != nil && row.actions.contains(.resume)
    }

    /// Whether the item may be sent back. The server lists `ASK_COORDINATOR_AGAIN` only while a live
    /// coordinator conversation exists to hand it to (`askable`, §4.7), so a project with nobody
    /// coordinating it draws no button rather than a button whose only answer is a refusal.
    public static func askable(_ row: ProjectOpenItemRow) -> Bool {
        row.actions.contains(.askCoordinatorAgain)
    }

    // MARK: - the fact block (§7.5, mock 5)

    /// One row of the card's fact block: a label, its value, and how each run of that value is
    /// drawn — the two faces the browser's own rows wear (its `project-open-item-mono` and
    /// `project-open-item-bad` spans).
    ///
    /// The VALUE is the browser's own string, character for character, and nothing here composes one
    /// of its own: the block is a reading of the item's payload, and a second reading of the same
    /// fact is the thing free to disagree with the row beside it. What this end adds is the FACES —
    /// which run of a sentence is the machine's own text, and which is a check's verdict — because
    /// SwiftUI has no spans: a row of one string could only be all one font and all one colour, and
    /// the browser sets a failed check's command in the mono face and its verdict in red
    /// (`ItemFactRows`).
    public struct FactRow: Equatable, Sendable {
        /// How one run of a row's value is drawn.
        public enum Face: String, Equatable, Sendable {
            /// The card's own prose.
            case plain
            /// The browser's mono face: a command, a ref, a list of paths — the machine's own words.
            case mono
            /// The browser's alert colour: a check's verdict, which is the fact that disagrees.
            case bad
        }

        public struct Run: Equatable, Sendable {
            public let text: String
            public let face: Face

            public init(text: String, face: Face = .plain) {
                self.text = text
                self.face = face
            }
        }

        public let label: String
        /// The value in the runs it is drawn in. Joining them is `value`, which is what every
        /// reader that only wants the sentence reads.
        public let runs: [Run]
        /// The failed check's own log, hung off the row it belongs to — the browser draws it
        /// directly under the Check row, between that row and whatever follows
        /// (`ItemFactRows`' own fragment), and a block that drew it after every row put the log
        /// under the wrong fact.
        public let logTail: CheckTail?

        public init(label: String, runs: [Run], logTail: CheckTail? = nil) {
            self.label = label
            self.runs = runs
            self.logTail = logTail
        }

        /// The whole value as one string, with its faces off.
        public init(label: String, value: String, mono: Bool = false, logTail: CheckTail? = nil) {
            self.init(label: label, runs: [Run(text: value, face: mono ? .mono : .plain)],
                      logTail: logTail)
        }

        /// The value, faces off — the one sentence this row says.
        public var value: String { runs.map(\.text).joined() }
    }

    /// What a failed check printed, folded from the END (mock 5) — which is where the reason a check
    /// is red always is. The browser's `CheckOutputTail`: the last `foldedLines` lines are what is
    /// drawn while folded, and the rest is offered.
    public struct CheckTail: Equatable, Sendable {
        /// The browser's `CHECK_TAIL_LINES`.
        public static let foldedLines = 6
        public static let less = ExceptionCards.en.showLess

        /// Every line the check printed, with its ANSI colour codes stripped — the browser's
        /// `stripAnsi`, because those codes are invisible in a native `Text` and what would show is
        /// literal "[41m" garbage.
        public let lines: [String]
        /// How many lines the fold keeps back. Zero when the whole tail fits.
        public let hidden: Int

        /// The lines drawn while folded: the last of them, or all of them when they fit.
        public var shown: [String] {
            hidden == 0 ? lines : Array(lines.suffix(Self.foldedLines))
        }
        /// "Show 3 more lines", or nil when every line is already on screen.
        public var more: String? { more(OrbitL10n(.en)) }
        public func more(_ l10n: OrbitL10n) -> String? {
            hidden > 0 ? l10n.t(OrbitL10n.Projects.projectShowMoreLines, ["count": .number(hidden)]) : nil
        }

        /// The tail as the card draws it, or nil when the check printed nothing (which is what the
        /// browser's `outputTail.trim() !== ''` decides too).
        public static func of(_ outputTail: String?) -> CheckTail? {
            guard let outputTail else { return nil }
            let cleaned = strippingAnsi(outputTail)
            guard !cleaned.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            let lines = cleaned.components(separatedBy: "\n")
            return CheckTail(lines: lines, hidden: Swift.max(0, lines.count - foldedLines))
        }

        /// The browser's `stripAnsi` (`src/web/src/lib/ansi.ts`): real ESC-prefixed CSI sequences
        /// only, so a literal "arr[0]" someone printed is left alone.
        static func strippingAnsi(_ text: String) -> String {
            guard text.contains("\u{1B}") else { return text }
            guard let re = try? NSRegularExpression(pattern: "\u{1B}\\[[0-9;?]*[ -/]*[@-~]") else {
                return text
            }
            return re.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text),
                                               withTemplate: "")
        }
    }

    /// What the card draws where a payload was read: the rows, in the order the browser draws them.
    public struct FactBlock: Equatable, Sendable {
        public let rows: [FactRow]

        public init(rows: [FactRow]) {
            self.rows = rows
        }

        /// The failed check's log, wherever its row is: the tail rides on the row it explains, so a
        /// reader that only wants the log (a test, a chat about the item) asks the block rather than
        /// hunting for which row carried it.
        public var logTail: CheckTail? { rows.compactMap(\.logTail).first }
    }

    /// What a card draws in place of the item's sentence. `detailLine` is what every card drew
    /// before the rows existed, and it is what a row with no readable payload still draws — the
    /// server's own sentence, never a card with blanks in it.
    public enum ItemFacts: Equatable, Sendable {
        case detailLine(String)
        case rows(FactBlock)
    }

    /// The fact block of §7.5, from the payload the row carries — the browser's `ItemFactRows`,
    /// field for field (`ProjectProgressStatus.tsx`). The one place the two may differ is the font a
    /// row is drawn in; the rows, their order and every word in them are the same.
    /// `review` adds what a delivery review declared, which the browser and the Mac draw.
    public static func facts(_ row: ProjectOpenItemRow, review: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> ItemFacts {
        let w = Words(l10n)
        if let baseline = row.baseline {
            let check = LandingCheckCopy.Words(l10n)
            return .rows(FactBlock(rows: [
                FactRow(label: "", value: check.baselineBody),
                FactRow(label: check.held, value: String(row.heldTaskIds.count)),
                FactRow(label: check.upstream, value: baseline.upstreamSha, mono: true),
                FactRow(label: check.tip, value: baseline.targetSha, mono: true),
                FactRow(label: check.baseline, value: baseline.mergeTreeSha, mono: true),
                FactRow(label: check.label, value: baseline.check.command ?? "", mono: true),
                FactRow(label: "", value: check.resumes),
            ]))
        }
        // §4.6 X-E5 draws the claim it is about in three rows (board v4 06 c) instead of the
        // item's sentence: which landing, on which runner and since when, and where the runner had
        // got to. An item an older build opened carries no lease and keeps the sentence it always
        // did. Web: `LeaseFacts`.
        if row.kind == .landingLeaseExpired, let lease = row.lease {
            return .rows(FactBlock(rows: leaseFacts(row, lease, l10n: l10n)))
        }
        guard let facts = row.facts else { return .detailLine(row.detailLine) }
        var rows: [FactRow] = []
        if let task = facts.task { rows.append(FactRow(label: w.taskLabel, value: task.title)) }
        if let targetRef = facts.targetRef {
            // The branch by its name: `refs/heads/main` is the server's spelling, not a person's.
            var into = targetRef.hasPrefix("refs/heads/")
                ? String(targetRef.dropFirst("refs/heads/".count)) : targetRef
            if let sha = facts.targetSha {
                into += " " + l10n.t(P.projectFactAt, ["sha": .text(String(sha.prefix(7)))])
            }
            if facts.nothingLanded { into += " · " + w.nothingLandedWord }
            rows.append(FactRow(label: w.intoLabel, value: into))
        }
        if !facts.files.isEmpty {
            rows.append(FactRow(label: w.filesLabel, value: facts.files.joined(separator: " · "),
                                mono: true))
        }
        let asked = review ? facts.review : nil
        if let asked { rows.append(reviewRow(asked, l10n: l10n)) }
        // Only where the item is about a task: the press this sentence describes is a push to that
        // task's branch, and a promotion's failure has no task branch to push to.
        if facts.task != nil && !facts.files.isEmpty && asked == nil {
            rows.append(FactRow(label: w.afterAFixLabel, value: w.afterAFix))
        }
        if let check = facts.check {
            // The browser's own three runs of this row: the command in its mono face, the verdict in
            // its alert colour, and the measurement between them in prose.
            rows.append(FactRow(label: w.checkLabel,
                                runs: [.init(text: check.command, face: .mono),
                                       .init(text: " · "),
                                       .init(text: checkVerdict(check, l10n: l10n), face: .bad),
                                       .init(text: " " + checkAfter(check, l10n: l10n))],
                                logTail: CheckTail.of(check.outputTail)))
        }
        if facts.branchUnchanged {
            rows.append(FactRow(label: w.branchLabel, value: facts.branchLine ?? w.branchUnchanged))
        }
        if let failure = facts.failure {
            rows.append(FactRow(label: w.howLabel, value: howFailed(failure, l10n: l10n)))
            if let standing = chainStanding(failure, l10n: l10n) {
                rows.append(FactRow(label: w.retriesLabel, value: standing))
            }
        }
        if let errorCode = facts.errorCode {
            rows.append(FactRow(label: w.errorLabel, value: errorCode, mono: true))
        }
        return .rows(FactBlock(rows: rows))
    }

    /// `after 48s` — how long the check ran, in the reader's words (web's `projectFactAfter` with
    /// `spanWords`), which is the last run of the Check row.
    static func checkAfter(_ check: IntegrationCheckResult, l10n: OrbitL10n) -> String {
        l10n.t(P.projectFactAfter,
               ["span": .text(l10n.spanWords(checkDuration(check.durationMs ?? 0)))])
    }

    /// The X-E5 claim's three rows (web `LeaseFacts`): the landing and its generation, the runner
    /// and the two instants on the reader's own clock, and where the runner had got to.
    static func leaseFacts(_ row: ProjectOpenItemRow,
                           _ lease: ProjectOpenItemRow.OpenItemLease,
                           l10n: OrbitL10n = OrbitL10n(.en)) -> [FactRow] {
        let w = Words(l10n)
        var rows: [FactRow] = []
        let generation = lease.generation
            .map { l10n.t(P.projectLeaseGeneration, ["generation": .text(String($0))]) }
        let taskTitle = row.facts?.task?.title
        let landing = [taskTitle, generation].compactMap { $0 }.joined(separator: " · ")
        if !landing.isEmpty {
            rows.append(FactRow(label: w.landingFactLabel, value: landing))
        }
        let reported = lease.lastReportAt.flatMap(RelativeTime.parse)
            .map { ProjectPage.landingClockTime($0) }
        let expired = lease.leaseExpiredAt.flatMap(RelativeTime.parse)
            .map { ProjectPage.landingClockTime($0) }
        let runner = [lease.runner ?? w.theRunnerWord,
                      reported.map { l10n.t(P.projectLeaseLastReport, ["time": .text($0)]) },
                      expired.map { l10n.t(P.projectLeaseExpired, ["time": .text($0)]) }]
            .compactMap { $0 }.joined(separator: " · ")
        if !runner.isEmpty { rows.append(FactRow(label: w.runnerFactLabel, value: runner)) }
        let phases = ProjectPage.integrationPhaseWords(RunSettings.defaultMainBranch, l10n: l10n)
        let step = lease.phase.flatMap { phases[$0] } ?? lease.step
        // The M is the job kind's most rounds per claim (§7.2 V6), never `checkCount`.
        let round = lease.round.map {
            ProjectPage.landingRoundClause($0, kind: lease.jobKind, l10n: l10n)
        }
        let stepRow = [step,
                       lease.claimGeneration.map {
                           l10n.t(P.projectLivenessClaim, ["claim": .text(String($0))])
                       },
                       round].compactMap { $0 }.joined(separator: " · ")
        if !stepRow.isEmpty { rows.append(FactRow(label: w.stepFactLabel, value: stepRow)) }
        return rows
    }

    /// The lease block's own words, held to the web's `LeaseFacts` by `LandingCopyParityTests`.
    public static let landingFactLabel = en.landingFactLabel
    public static let runnerFactLabel = en.runnerFactLabel
    public static let stepFactLabel = en.stepFactLabel
    /// The English halves of `projectLeaseGeneration`, `…LastReport` and `…Expired`, which
    /// `leaseFacts` draws as whole catalog sentences; the word lists are compared by these.
    public static let generationWord = "generation"
    public static let lastReportWord = "last report"
    public static let leaseExpiredWord = "lease expired"
    public static let theRunnerWord = en.theRunnerWord

    /// The block's labels, in mock 5's words.
    public static let taskLabel = en.taskLabel
    public static let intoLabel = en.intoLabel
    public static let filesLabel = en.filesLabel
    public static let afterAFixLabel = en.afterAFixLabel
    public static let checkLabel = en.checkLabel
    public static let branchLabel = en.branchLabel
    public static let howLabel = en.howLabel
    public static let retriesLabel = en.retriesLabel
    public static let errorLabel = en.errorLabel
    /// What a conflict's target-branch row says about the branch it could not move — the separator
    /// and `projectFactNothingLanded`, which is what the row composes.
    public static let nothingLanded = " · " + en.nothingLandedWord
    /// What a fix is expected to do, and the one thing it does not ask the reader to do.
    public static let afterAFix = en.afterAFix
    /// The whole sentence of a check that failed only combined with the task's own branch: a task's
    /// landing. The server writes `branchLine` by the job the check failed in, and this is what a
    /// server older than that field leaves the card to say.
    public static let branchUnchanged = en.branchUnchanged

    /// How a check ended, in the words the mock uses for it: the code it returned, or that its budget
    /// ran out while it was still running.
    public static func checkVerdict(_ check: IntegrationCheckResult,
                                    l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let exitCode = check.exitCode {
            return l10n.t(P.projectCheckExit, ["code": .text(String(exitCode))])
        }
        return l10n.t(check.timedOut == true ? P.projectCheckTimedOut : P.projectCheckNoExit)
    }

    /// How long a check took, as the browser's `checkDuration` measures it
    /// (`src/web/src/lib/checkDuration.ts`): `48s`, `6m 12s`, `1h 4m`.
    ///
    /// Deliberately not `PromotionCards.duration`, which floors the same measurement where the web
    /// rounds: the merge card has floored it since before this card existed, and one client
    /// disagreeing with the other by a second is not this card's to fix.
    public static func checkDuration(_ ms: Int) -> String {
        let seconds = Swift.max(0, Int((Double(ms) / 1_000).rounded()))
        let h = seconds / 3_600, m = (seconds % 3_600) / 60, s = seconds % 60
        if h > 0 { return m > 0 ? "\(h)h \(m)m" : "\(h)h" }
        if m > 0 { return s > 0 ? "\(m)m \(s)s" : "\(m)m" }
        return "\(s)s"
    }

    /// Why an attempt failed, in the browser's `howFailed` words — the same sentence whether or not
    /// it knows the reason, because a card that went blank on an unknown one would say less than the
    /// row beside it.
    public static let howFailedKeys: [String: String] = [
        "ACCEPTANCE_EXIT_MISMATCH": P.projectFailedAcceptance,
        "RUN_FAILED": P.projectFailedTurn,
        "RUNNER_FINALIZED_FAILED": P.projectFailedFinalized,
        "REAPED_API_ERROR": P.projectFailedReaped,
        "ATTEMPT_LOST_RUNNER_OFFLINE": P.projectFailedOffline,
        "ATTEMPT_LOST_RUNTIME_NOT_INITIALIZED": P.projectFailedRuntime,
        "REPORTED_FAILED": P.projectFailedReported,
    ]

    public static func howFailed(_ failure: OpenItemFacts.Failure,
                                 l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let said = l10n.t(failure.how.flatMap { howFailedKeys[$0] } ?? P.projectFailedDefault)
        guard let exitCode = failure.exitCode else { return said }
        return l10n.t(P.projectFailedExit,
                      ["how": .text(said), "code": .text(String(exitCode)),
                       "expected": .text(String(failure.expectedExitCode ?? 0))])
    }

    /// Where the attempt's chain stands (§4.5): how many failures it has had, and that the last one
    /// is the owner's rather than the coordinator's. Nil when the payload carried no counts — the
    /// browser's row needs both, and a card that guessed "attempt 1 of 3" would be describing a
    /// chain nobody read.
    public static func chainStanding(_ failure: OpenItemFacts.Failure,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let attempt = failure.attempt, let limit = failure.limit else { return nil }
        let counts: [String: OrbitL10n.Argument] = ["attempt": .text(String(attempt)),
                                                    "limit": .text(String(limit))]
        if attempt >= limit { return l10n.t(P.projectChainOwners, counts) }
        var args = counts
        args["nth"] = .text(ordinal(limit, l10n: l10n))
        return l10n.t(P.projectChainStraightToOwner, args)
    }

    /// `3rd`, `1st`, `12th` — the mock counts the failure that stops being the coordinator's.
    public static func ordinal(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let arg: [String: OrbitL10n.Argument] = ["n": .text(String(n))]
        let teens = n % 100
        if teens >= 11 && teens <= 13 { return l10n.t(P.projectOrdinalTh, arg) }
        switch n % 10 {
        case 1: return l10n.t(P.projectOrdinalSt, arg)
        case 2: return l10n.t(P.projectOrdinalNd, arg)
        case 3: return l10n.t(P.projectOrdinalRd, arg)
        default: return l10n.t(P.projectOrdinalTh, arg)
        }
    }

    // MARK: - the card's three weights (mock 7, 方案 B)

    /// The three weights a card's presses are drawn in: the press this kind of exception is asking
    /// for, the other way to take that step, and — behind both — the doors that only look or only
    /// stop, drawn quiet so they stop competing with the press.
    public enum PressTier: String, Equatable, Sendable {
        case primary
        case secondary
        case link
    }

    /// One press of a card, by the action the server named and the weight the card gave it — and
    /// the two sentences the card draws with it: what the press is called, and the one line under
    /// it saying what pressing it does (§7.5's doors, each with its consequence).
    ///
    /// Both strings are composed HERE rather than in the view, so the browser's own answer cannot
    /// be re-derived a second time on the way to the screen: a label a card made up would be a
    /// door named differently from the one the row beside it wears.
    public struct CardPress: Equatable, Sendable {
        public let action: ProjectOpenItemAction
        public let tier: PressTier
        public let label: String
        public let consequence: String

        public init(action: ProjectOpenItemAction, tier: PressTier, label: String,
                    consequence: String) {
            self.action = action
            self.tier = tier
            self.label = label
            self.consequence = consequence
        }
    }

    /// The doors a card may LEAD with: go onto the work, run the task again, hand the item back.
    /// The rest of an item's list is a way to LOOK (`Open coordinator`) or to STOP (`Cancel task`),
    /// which the mock demotes to quiet links (mock 7's rule 2).
    static let leadingActions: Set<ProjectOpenItemAction> = [
        .openTaskSession, .retry, .askCoordinatorAgain,
    ]

    /// What the way onto the work is called, in the browser's `ACTION_LABEL` spelling. The other
    /// doors of that map are drawn by cards this one is not: the pause's `Resume`, the merge's
    /// `Review`, and the two the owner's card reaches through its own controls.
    public static let openTaskSession = en.openTaskSession
    /// The two landing doors' words (board v4 06, §4.6 X-E5): the way into the landing this item is
    /// about, and the press that ends a timed-out attempt.
    public static let openLanding = en.openLanding
    public static let abandon = en.abandon
    /// Revision 29's two doors (§10.8): the owner's answer to work that reached main without their
    /// confirmation, and a look at the project's line once more.
    public static let accept = en.accept
    public static let observeAgain = en.observeAgain
    /// The door that runs the work again, and the same door said of a candidate's check — the
    /// browser's `RETRY_ACTION_LABEL` and `RERUN_CHECK_ACTION_LABEL`. Which of the two a press
    /// wears depends on what it reruns: a row that names a merge candidate re-runs that candidate's
    /// check, and one that names no candidate retries a task's landing (`actionLabel`).
    public static let retry = en.retry
    public static let rerunCheck = en.rerunCheck
    /// The label every door of the browser's `ACTION_LABEL` map wears, this client's spelling of it.
    /// A door the map has no label for is not drawn at all on either end.
    static let actionLabelKeys: [ProjectOpenItemAction: String] = [
        .review: P.projectActionReview,
        .answer: P.projectActionAnswer,
        .resume: P.projectActionResume,
        .openCoordinator: P.projectOpenCoordinator,
        .openTaskSession: P.projectActionOpenTaskSession,
        .retry: C.retry,
        .cancelTask: P.projectActionCancelTask,
        .askCoordinatorAgain: P.projectActionAskAgain,
        .openLanding: P.projectActionOpenLanding,
        .abandon: P.projectActionAbandon,
        .accept: P.projectActionAccept,
        .observe: P.projectActionObserve,
    ]
    /// The same map in English, which the parity tests and the English-only callers read.
    static let actionLabels: [ProjectOpenItemAction: String] =
        actionLabelKeys.mapValues { OrbitL10n(.en).t($0) }

    /// One line per door saying what pressing it does — the browser's `ACTION_CONSEQUENCES`, and the
    /// reason a door is never a bare word on either end: a reader weighing "Cancel task" against
    /// "Retry" is being asked to know what each one leaves behind.
    static let actionConsequenceKeys: [ProjectOpenItemAction: String] = [
        .review: P.projectWhyReview,
        .answer: P.projectWhyAnswer,
        .resume: P.projectWhyResume,
        .openCoordinator: P.projectWhyOpenCoordinator,
        .openTaskSession: P.projectWhyOpenTaskSession,
        .retry: P.projectWhyRetry,
        .cancelTask: P.projectWhyCancelTask,
        .askCoordinatorAgain: P.projectWhyAskAgain,
        .openLanding: P.projectWhyOpenLanding,
        .abandon: P.projectWhyAbandon,
        .accept: P.projectWhyAccept,
        .observe: P.projectWhyObserve,
    ]
    /// The same map in English, which the parity tests and the English-only callers read.
    static let actionConsequences: [ProjectOpenItemAction: String] =
        actionConsequenceKeys.mapValues { OrbitL10n(.en).t($0) }
    /// J12's other half, for a claim Orbit cannot prove never pushed (a legacy claim, a v2 one that
    /// recorded a push, or a row that predates the facts) — the browser's
    /// `ABANDON_MAY_HAVE_PUSHED`.
    public static let abandonMayHavePushed = en.abandonMayHavePushed
    /// What a refused Abandon says — the browser's `ABANDON_FAILED`.
    public static let abandonFailed = en.abandonFailed
    /// The same press said of a candidate's check: a re-run re-checks the CURRENT candidate with
    /// the reason the reader gives — the browser's `PROMOTION_RETRY_CONSEQUENCE`.
    public static let promotionRetryConsequence = en.promotionRetryConsequence
    /// What a RETRY on a failed task does — the run-again door, not an integration rerun: the task
    /// starts a new run and the item closes with that fact (`taskFailureDoors`, §4.7) — the
    /// browser's `TASK_RUN_AGAIN_CONSEQUENCE`.
    public static let taskRunAgainConsequence = en.taskRunAgainConsequence
    /// What a RETRY press carries as its reason when the row has no `requiredAction` of its own —
    /// the browser's `RETRY_REASON_FALLBACK`. The door requires a reason (`RetryIntegrationDto`), so
    /// a press never travels empty.
    public static let retryReasonFallback = "Retry the integration after the failed check."
    /// The line under the owner's own ending, in the browser's map.
    public static let markHandledConsequence = en.markHandledConsequence

    /// What one door is called: the map above, and — for a RETRY on a row that names a merge
    /// candidate — the re-check wording rather than the task-retry one, which is the same door
    /// wearing the words for what it actually re-runs (the browser's `actionLabel`). Nil for a door
    /// the browser has no label for, which `drawn` leaves undrawn.
    public static func actionLabel(_ row: ProjectOpenItemRow,
                                   _ action: ProjectOpenItemAction,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if action == .retry, row.promotionId != nil { return Words(l10n).rerunCheck }
        return actionLabelKeys[action].map { l10n.t($0) }
    }

    /// What that door's one line under it says: the map above, the candidate wording for a RETRY
    /// that names one, and the run-again wording on a failed task — the browser's own reading
    /// (`actionConsequence`). One word covers three doors; the line is what says which step the
    /// press is. Empty for a door with no label, which is never drawn with a line either.
    public static func actionConsequence(_ row: ProjectOpenItemRow,
                                         _ action: ProjectOpenItemAction,
                                         l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let w = Words(l10n)
        if action == .retry {
            if row.promotionId != nil { return w.promotionRetryConsequence }
            if row.kind == .taskFailed { return w.taskRunAgainConsequence }
        }
        // J12 decides the push half of the sentence, from the claim's own two facts — a check never
        // pushes, and a v2 claim that recorded no push proves nothing was pushed. Everything else
        // may have been, and the card says so rather than the softer sentence.
        if action == .abandon {
            return pushIsImpossible(row.lease) ? l10n.t(P.projectWhyAbandon)
                : w.abandonMayHavePushed
        }
        return actionConsequenceKeys[action].map { l10n.t($0) } ?? ""
    }

    /// J12's rule, read off the claim's own record (§4.6 revision 23 E1): a `CHECK_PROMOTION` never
    /// pushes, and a v2 claim that never recorded a PUSH proves none happened. A legacy claim
    /// reports only between steps, so its silence proves nothing — nor does a row without facts.
    public static func pushIsImpossible(_ lease: ProjectOpenItemRow.OpenItemLease?) -> Bool {
        if lease?.jobKind == "CHECK_PROMOTION" { return true }
        return lease?.progressProtocol == "v2" && lease?.pushReported == false
    }

    /// The way into the landing this item is about (§2.9 LS6), or nil for a row an older build
    /// opened — the door is then not drawn at all rather than pointed at nothing.
    public static func landingLink(_ row: ProjectOpenItemRow) -> URL? {
        guard let id = row.landingSessionId, !id.isEmpty else { return nil }
        return URL(string: "orbit-session:\(PublicID.toPublic(id))")
    }

    /// What a RETRY press carries: the item's own `requiredAction` when the server named one, and
    /// the standing sentence for a failed check when it did not — the browser's own reading
    /// (`RetryPress`). Trimmed, because the door takes a reason and the sentence is not a blank.
    public static func retryReason(_ row: ProjectOpenItemRow) -> String {
        let said = row.requiredAction?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return said.isEmpty ? retryReasonFallback : said
    }

    /// What the next step is for a kind of exception, where the design names one (mock 7 ①②③). A
    /// conflict and a failed combined-tree check both want the branch fixed, so the way onto that
    /// branch leads; a task that failed wants another run. A kind this map has no answer for keeps
    /// the server's own order rather than being handed a step nobody asked for.
    static let kindNextStep: [ProjectOpenItemKind: ProjectOpenItemAction] = [
        .integrationConflict: .openTaskSession,
        .integrationCheckFailed: .openTaskSession,
        .taskFailed: .retry,
    ]

    /// The kinds an owner closes by hand (§4.7's "标记已处理"): the exceptions, which are the ones a
    /// person sometimes answers in a way the platform cannot read. A question is the owner's to
    /// ANSWER rather than to close, and a merge approval and a paused project each have a press of
    /// their own — the server's own door refuses all three.
    static let handClosableKinds: Set<ProjectOpenItemKind> = [
        .integrationConflict, .integrationCheckFailed, .integrationError, .taskFailed,
        .deliveryReview,
        // §4.6 X-E5: the owner's own ending for a claim whose job may already be gone — the
        // silence is theirs to judge as dealt with, and the server's `HAND_CLOSABLE_RESOLUTIONS`
        // takes the same kind.
        .landingLeaseExpired,
    ]

    /// Whether this row carries the address a press would need, in the shape the browser's
    /// `actionHref` / `writeTarget` answer it. A press the row cannot reach is not drawn, never
    /// drawn and refused: the two task presses act on the task the item is about, and the rest are
    /// about the item itself.
    ///
    /// `mergeCard` is the web's `currentPromotionId`: the merge candidate whose card THIS page has
    /// delivered, for the one door that scrolls to it (`Review`). Nil is "the card is not here",
    /// and then the door is not drawn — a Review pointing at a card that was never mounted is the
    /// dead link the account owner found on 2026-10-02.
    public static func addressed(_ row: ProjectOpenItemRow, _ action: ProjectOpenItemAction,
                                 mergeCard: String? = nil) -> Bool {
        switch action {
        // Accept answers the item itself (§10.8); Observe again is the project's door — it looks at
        // the line the card's project names — so it needs nothing from the row but the row.
        case .askCoordinatorAgain, .answer, .accept, .observe: return true
        // A RETRY is three doors under one name (§4.7, `open-item-doors.ts` integration-retry-task /
        // -promotion / task-start): a landing retry needs the task, a check re-run needs the
        // candidate, the run again a FAILED task answers needs the task too, and the row carries
        // whichever it is about.
        case .retry: return row.taskId != nil || row.promotionId != nil
        case .cancelTask: return row.taskId != nil
        case .review: return row.promotionId != nil && row.promotionId == mergeCard
        case .openCoordinator: return row.delivery?.sessionId != nil
        case .openTaskSession: return row.sessionId != nil || row.taskId != nil
        case .resume: return true
        // A reading door: the landing this item is about, which a row an older build opened names
        // nowhere — then the door is not drawn rather than pointed at nothing.
        case .openLanding: return row.landingSessionId != nil && !(row.landingSessionId ?? "").isEmpty
        // The one job the item is about; a row that names none draws no Abandon.
        case .abandon: return row.integrationJobId != nil && !(row.integrationJobId ?? "").isEmpty
        case .unknown: return false
        }
    }

    /// The presses a card draws: the same list the server serves, minus what this build cannot draw
    /// and minus the doors this row carries no address for. Never more than the server listed, so a
    /// card cannot come to offer something no door answers.
    public static func drawn(_ row: ProjectOpenItemRow,
                             mergeCard: String? = nil) -> [ProjectOpenItemAction] {
        row.actions.filter {
            $0 != .unknown && actionLabel(row, $0) != nil && addressed(row, $0, mergeCard: mergeCard)
        }
    }

    /// The presses a card leads with, in the order it draws them: the step this kind of exception is
    /// asking for, then the same step taken another way — the browser's `leadingDoors`, from the
    /// server's own list, so a card never offers a door that is not there.
    public static func leadingDoors(_ row: ProjectOpenItemRow,
                                    _ actions: [ProjectOpenItemAction]) -> [ProjectOpenItemAction] {
        // §4.6 X-E5 is escalated at birth with ABANDON as its lead: a server that sends no
        // primaryAction (an older build) still leads with the one press that ends the attempt, and
        // with nothing else.
        if row.kind == .landingLeaseExpired {
            let ending = actions.filter { $0 == .abandon }
            if !ending.isEmpty { return ending + actions.filter { $0 != .abandon } }
        }
        // T9's `primaryAction` is the server's own decision about the first door, and the browser
        // leads with it whenever the row carries one. The kind fallback below is for rows from a
        // server that predates the field.
        if let primary = row.primaryAction, actions.contains(primary) {
            return [primary] + actions.filter { $0 != primary }
        }
        let leading = actions.filter { leadingActions.contains($0) }
        // An item that has become the owner's leads with the way back to the coordinator that should
        // have had it (§4.7): the work is not the owner's to run again, and the server lists no
        // RETRY for one.
        let next = row.assignee == .owner ? ProjectOpenItemAction.askCoordinatorAgain
                                          : kindNextStep[row.kind]
        guard let next, leading.contains(next) else { return leading }
        return [next] + leading.filter { $0 != next }
    }

    /// The card's whole action row, in the weights of mock 7 方案 B: the pair it leads with in their
    /// own order, then the rest of the server's list — so a card reads left to right as what to do,
    /// what else would do it, and the ways in and out. Each press carries its own label and its one
    /// line of consequence, both the browser's.
    ///
    /// `quiet` is a repair task already on the item (board card-ui-polish ①, D1 = A): every door is
    /// a quiet link and none of them is the reader's next step, so no door carries a consequence line.
    ///
    /// `Mark as handled` is NOT one of these: see `markable`.
    public static func presses(_ row: ProjectOpenItemRow,
                               mergeCard: String? = nil,
                               quiet: Bool = false,
                               l10n: OrbitL10n = OrbitL10n(.en)) -> [CardPress] {
        let actions = drawn(row, mergeCard: mergeCard)
        let leading = leadingDoors(row, actions)
        let primary = leading.first
        let secondary = leading.dropFirst().first
        return (leading + actions.filter { !leading.contains($0) }).map { action in
            CardPress(action: action,
                      tier: quiet ? .link : action == primary ? .primary : action == secondary ? .secondary : .link,
                      label: actionLabel(row, action, l10n: l10n) ?? action.rawValue,
                      consequence: quiet ? "" : actionConsequence(row, action, l10n: l10n))
        }
    }

    // MARK: - the owner's own ending (§4.7, mock 7 方案 B)

    /// The press the card wears, and the dialog it opens. The browser's `MARK_HANDLED` and its two
    /// sentences, verbatim: what the press ends, and why the reason is required.
    public static let markHandled = en.markHandled
    public static let markHandledTitle = en.markHandledTitle
    public static let markHandledBody = en.markHandledBody
    /// What the field asks for, in the browser's own label.
    public static let markHandledReason = en.markHandledReason
    /// What a refused ending says, in the browser's own headline.
    public static let notMarkedHandled = en.notMarkedHandled
    /// What a refused rerun says, in the browser's own headline — three of them, because the three
    /// routes are three different things to have failed to do.
    public static let notRerunCheck = en.notRerunCheck
    public static let notRetriedLanding = en.notRetriedLanding
    /// The third: the run-again press on a failed task (the browser's `TASK_RUN_AGAIN_ERROR`).
    public static let notRunAgain = en.notRunAgain
    /// What the receipt says, for a press made on this screen. Native-only, like the hand-back's:
    /// the browser re-derives its cards from the read and the card simply goes.
    public static let handled = en.handled
    /// The door's own ceiling (`MAX_OPEN_ITEM_RESOLUTION_NOTE`), so the field stops where the
    /// server's validation would.
    public static let markHandledMaxLength = 2_000

    /// Whether the owner may close this item themselves, in the browser's own rule: the item is
    /// theirs, and its kind is one the door closes by hand (`HAND_CLOSABLE_KINDS`, which names the
    /// same set as the server's `HAND_CLOSABLE_RESOLUTIONS`). Offered on the owner's card only —
    /// an item still with the coordinator is the coordinator's to close (§4.7).
    public static func markable(_ row: ProjectOpenItemRow) -> Bool {
        row.assignee == .owner && handClosableKinds.contains(row.kind)
    }

    /// What the press sends, or nil when it may not be made: the door requires the reason
    /// (`ResolveOpenItemDto.note`), so an empty one is not a press at all. Trimmed, exactly as the
    /// browser trims before it asks.
    public static func markHandledRequest(_ note: String) -> OpenItemResolveRequest? {
        let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        return OpenItemResolveRequest(note: trimmed)
    }

    // MARK: - Accept and Observe again (§10.8)

    /// What a refused Accept says, over the server's own words — the browser's `ACCEPT_FAILED`.
    public static let notAccepted = en.notAccepted
    /// The receipt, for an Accept made on this screen. Native-only, like `handled`.
    public static let accepted = en.accepted
    /// Observe again's panel — the browser's dialog, asked in place as `Mark as handled` is: the door
    /// requires a reason, and the panel says what the observation does before anything is sent.
    public static let observeTitle = en.observeTitle
    public static let observeBody = en.observeBody
    public static let observeReason = en.observeReason
    /// What a refused Observe again says, over the server's own words — the browser's
    /// `OBSERVE_FAILED`.
    public static let notObserved = en.notObserved
    /// The door's own ceiling, so the field stops where the server's validation would.
    public static let observeMaxLength = 2_000

    /// What Observe again sends, or nil when it may not be sent: the reason, trimmed, which the door
    /// requires — the browser's `trimmed === ''` holds the same line.
    public static func observeRequest(_ reason: String) -> IntegrationObserveRequest? {
        let trimmed = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        return IntegrationObserveRequest(reason: trimmed)
    }

    // MARK: - the handling rows (§4.7 H1, §10.8)

    /// The label the in-flight rerun's row wears — the browser's `HANDLING_TAG`.
    public static let handlingLabel = en.handlingLabel
    /// The row under it: the reason it was asked for, as it was asked.
    public static let reasonLabel = en.reasonLabel

    /// The line a card says while an observation is in flight (§10.8): "Observing main…" — its own
    /// words rather than a rerun's, because an observation lands nothing and re-runs nothing. The
    /// browser's `observingLine`.
    public static func observingLine(_ branch: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.projectObserving, ["branch": .text(branch)])
    }

    /// What the rerun is, in the card's words: a task's landing, or a candidate's check of the merge
    /// into `main` — the browser's `rerunOf`.
    static func rerunOf(_ row: ProjectOpenItemRow, jobKind: String?, main: String,
                        l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let check = jobKind.map { $0 == "CHECK_PROMOTION" } ?? (row.promotionId != nil)
        return check ? l10n.t(P.projectRerunMerge, ["branch": .text(main)])
            : l10n.t(P.projectRerunLanding)
    }

    /// §4.7 H1 in one line: which rerun, which generation, where it is, and since when it was asked —
    /// or, for an observation (§10.8), "Observing main… — queued · asked 2m ago": an observation is no
    /// rerun, and its generation is the project's count of looks. The browser's `handlingLine`; `main`
    /// is the project's main branch by name, which is the only line an observation looks at.
    public static func handlingLine(_ row: ProjectOpenItemRow, _ handling: OpenItemHandling,
                                    now: Date = Date(), main: String = RunSettings.defaultMainBranch,
                                    l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let running = handling.state == "RUNNING"
        let asked = RelativeTime.ago(handling.startedAt, now: now).map { l10n.agoWords($0) }
            ?? Words(l10n).unknown
        if handling.jobKind == "OBSERVE_LANDING" {
            return l10n.t(running ? P.projectHandlingObservingRunning : P.projectHandlingObservingQueued,
                          ["line": .text(observingLine(main, l10n: l10n)), "ago": .text(asked)])
        }
        return l10n.t(running ? P.projectHandlingRunning : P.projectHandlingQueued,
                      ["rerun": .text(rerunOf(row, jobKind: handling.jobKind, main: main, l10n: l10n)),
                       "generation": .text(handling.generation.map(String.init) ?? "?"),
                       "ago": .text(asked)])
    }

    /// The card's rows about the rerun or observation handling it, while that is in flight — the
    /// handling half of the browser's `ItemHandlingRows`: `Handling` and its line, then the reason it
    /// was asked with. None for an item nobody is handling.
    public static func handlingRows(_ row: ProjectOpenItemRow, now: Date = Date(),
                                    main: String = RunSettings.defaultMainBranch,
                                    l10n: OrbitL10n = OrbitL10n(.en)) -> [FactRow] {
        guard let handling = row.handling else { return [] }
        let w = Words(l10n)
        var rows = [FactRow(label: w.handlingLabel,
                            value: handlingLine(row, handling, now: now, main: main, l10n: l10n))]
        let reason = handling.reason.trimmingCharacters(in: .whitespacesAndNewlines)
        if !reason.isEmpty { rows.append(FactRow(label: w.reasonLabel, value: handling.reason)) }
        return rows
    }

    // MARK: - a settled item (§4.7 H5)

    public static let handledTag = en.handledTag
    public static let supersededTag = en.supersededTag
    public static let seeTheNewItem = en.seeTheNewItem

    /// What a settled card is headed by: what failed, no longer how it became the owner's. The
    /// browser's `itemHeading`.
    public static func settledHeading(_ row: ProjectOpenItemRow, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if row.baseline != nil { return headingLine(row, l10n: l10n) }
        switch row.kind {
        case .integrationConflict: return l10n.t(P.projectItemConflict)
        case .integrationCheckFailed: return l10n.t(P.projectItemChecksFailed)
        case .integrationError: return l10n.t(P.projectItemIntegrationError)
        case .taskFailed: return l10n.t(P.projectItemTaskFailed)
        case .deliveryReview: return row.facts?.review.flatMap { reviewHeading($0.reason, l10n: l10n) } ?? row.title
        default: return row.title
        }
    }

    /// What a delivery review was asked over: the task's own reason, or what it declared.
    private static func reviewRow(_ review: OpenItemFacts.Review, l10n: OrbitL10n = OrbitL10n(.en)) -> FactRow {
        if review.reason == "CRITERION_EXEMPTION_ARGUED" {
            return FactRow(label: l10n.t(P.projectFactItsReason), value: review.argument ?? "")
        }
        return FactRow(label: l10n.t(P.projectFactDeclared), value: review.declaredPaths.isEmpty
                           ? l10n.t(P.projectFactNoPaths) : review.declaredPaths.joined(separator: " · "), mono: true)
    }

    /// What a delivery review asks about, by its reason. The browser's `REVIEW_HEADING`.
    private static func reviewHeading(_ reason: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch reason {
        case "CRITERION_EXEMPTION_ARGUED": return l10n.t(P.projectReviewExemption)
        case "OUTSIDE_DECLARED_SCOPE": return l10n.t(P.projectBlockerOutsideScope)
        case "MERGE_REFUSED_BY_GIT": return l10n.t(P.projectBlockerGitRefused)
        default: return nil
        }
    }

    /// The browser's heading for an open card: how it became the owner's, or what failed.
    public static func webHeading(_ row: ProjectOpenItemRow, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        heading(row, now: now, l10n: l10n) ?? settledHeading(row, l10n: l10n)
    }

    /// How the handling ended, then the coordinator's reason — the browser's `outcomeLine` and the
    /// settled half of its `ItemHandlingRows`.
    public static func outcomeRows(_ row: ProjectOpenItemRow,
                                   main: String = RunSettings.defaultMainBranch,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> [FactRow] {
        guard let outcome = row.outcome else { return [] }
        let w = Words(l10n)
        let said: String
        if outcome.superseded {
            said = l10n.t(P.projectOutcomeFailedAgain, ["rerun": .text(rerunOf(row, jobKind: nil, main: main, l10n: l10n))])
        } else if outcome.jobId == nil {
            said = l10n.t(P.projectOutcomeClosed)
        } else {
            said = row.promotionId != nil
                ? l10n.t(P.projectOutcomeMergePassed, ["branch": .text(main)])
                : l10n.t(P.projectOutcomeLanded)
        }
        var rows = [FactRow(label: outcome.superseded ? w.supersededTag : w.handledTag, value: said)]
        if let note = outcome.note, !note.isEmpty { rows.append(FactRow(label: w.reasonLabel, value: note)) }
        return rows
    }

    /// A settled card's footer — the browser's `settledLine`.
    public static func settledLine(_ row: ProjectOpenItemRow, now: Date = Date(),
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let when = row.outcome?.resolvedAt.flatMap { RelativeTime.ago($0, now: now).map { l10n.agoWords($0) } }
            ?? l10n.t(OrbitL10n.Common.unknown)
        return l10n.t(row.outcome?.superseded == true ? P.projectSettledSuperseded : P.projectSettledHandled,
                      ["ago": .text(when)])
    }

    /// Why "Chat about this" cannot be had — the browser's `CHAT_REFUSAL_LABEL`. Nil when it can.
    public static func chatRefusal(_ row: ProjectOpenItemRow, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch row.chat?.refusal {
        case nil: return nil
        case "NO_COORDINATOR": return l10n.t(P.projectChatNoCoordinator)
        case "SUPERSEDED": return l10n.t(P.projectChatSuperseded)
        default: return l10n.t(P.projectChatUnavailable)
        }
    }

    // MARK: - Cancel task

    /// The question a Cancel task press asks first — the browser's `CANCEL_TASK_MODAL_*`.
    public static let cancelTaskTitle = en.cancelTaskTitle
    public static let cancelTaskOK = en.cancelTaskOK
    public static let cancelTaskBody = en.cancelTaskBody
    public static let taskNotCancelled = en.taskNotCancelled
    /// The browser's `CANCEL_TASK_SETTLED_CONSEQUENCE`, under "Already settled?".
    public static let cancelTaskSettledConsequence = en.cancelTaskSettledConsequence

    /// The task this item is about, as the app's own `orbit-task:` door — what the `Open task
    /// session` press reaches when the attempt that opened the item has no session left. Nil when
    /// the item is about no task, or when the id cannot name one.
    public static func taskLink(_ row: ProjectOpenItemRow) -> URL? {
        link(row.taskId, scheme: "orbit-task")
    }

    /// The attempt that opened the item, for the reader who wants the run itself.
    public static func sessionLink(_ row: ProjectOpenItemRow) -> URL? {
        link(row.sessionId, scheme: "orbit-session")
    }

    /// Where `Open task session` goes, in the browser's own order: the attempt that opened the item
    /// when there is one, the task when there is not.
    public static func openTaskSessionLink(_ row: ProjectOpenItemRow) -> URL? {
        sessionLink(row) ?? taskLink(row)
    }

    private static func link(_ id: String?, scheme: String) -> URL? {
        guard let id, PublicID.toUUID(id) != nil else { return nil }
        return URL(string: "\(scheme):\(id)")
    }


    /// The moment this item became the owner's — what its card is placed in the conversation by
    /// (`DeliveryAnchor.exception`, `ReceiptAnchor`).
    ///
    /// `escalatedAt` where the read says when the clock handed it over, and `waitingSince` where it
    /// does not: an item that was never the coordinator's has no escalation instant (a project with
    /// no coordinator lands one straight on the owner), and every item has this one. The two fields
    /// the card's own heading and footer already read, so where the card sits in the conversation
    /// and how long it says it has waited are never two different stories.
    ///
    /// A read that says neither, or says something no clock can parse, is not a moment: the caller
    /// falls back to where the card arrived rather than placing it by a guess.
    public static func moment(_ row: ProjectOpenItemRow) -> String {
        row.escalatedAt ?? row.waitingSince
    }

    /// An escalated item's heading while its coordinator cannot be reached — the browser's
    /// `ESCALATED_UNREACHABLE_HEADING` and the push's title, verbatim.
    public static let escalatedUnreachableHeading = en.escalatedUnreachableHeading
    /// The same item while its coordinator can be asked again: the clock moved it, and the heading
    /// says so without a number — the card's one clock is the total wait at its top right (board
    /// owner-exception-who-fixes, D3 = A), and how long the coordinator had it is in Details. The
    /// browser's `ESCALATED_REACHABLE_HEADING`.
    public static let escalatedReachableHeading = en.escalatedReachableHeading
    public static let coordinatorEndedHeading = en.coordinatorEndedHeading
    public static let handedOverHeading = en.handedOverHeading
    public static let noCoordinatorHeading = en.noCoordinatorHeading

    /// §7.5's heading for an item that BECAME the owner's, one per way it happened — the browser's
    /// `escalationHeading`, verbatim. Nil for an item that was the owner's from the start, which is
    /// every other kind this card draws and says so in its own title.
    public static func heading(_ row: ProjectOpenItemRow, now: Date = Date(),
                               l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let w = Words(l10n)
        if row.baseline != nil {
            return LandingCheckCopy.Words(l10n).title(
                row.facts?.targetRef?.replacingOccurrences(of: "refs/heads/", with: "")
                    ?? l10n.t(P.landingFixTheProjectBranch))
        }
        // §4.6 X-E5 (revision 23): the item is escalated at birth, so `waitedBeforeEscalation`
        // would only ever say "1s". Its heading is the fact it is about — how long the claim has
        // been silent, counted from the last report the runner made and the moment the clock opened
        // the item (owner 2026-10-19, board v4 06).
        if row.kind == .landingLeaseExpired {
            guard let silent = leaseSilentMinutes(row) else { return w.noReportHeading }
            return l10n.t(P.projectYoursNoReportFor, ["count": .text(String(silent))])
        }
        switch row.assigneeReason {
        case .escalated:
            // The clock moved it, but with no coordinator to ask or message — the server's reading,
            // which the doors below already show — "no one acted" would point at somebody who cannot.
            return row.coordinatorUnreachable ? w.escalatedUnreachableHeading : w.escalatedReachableHeading
        case .coordinatorEnded:
            return w.coordinatorEndedHeading
        case .chainLimit:
            return w.chainLimitHeading
        case .handedOver:
            return w.handedOverHeading
        case .noCoordinator:
            return w.noCoordinatorHeading
        case .defaultReason, .unknown:
            return nil
        }
    }

    /// The card's first line: why it is the owner's, or — for an item that carries no escalation
    /// reason — its own title, which is what the browser's plain `OpenItemCard` puts in the heading
    /// slot. One line either way, so the card never opens with a blank.
    public static func headingLine(_ row: ProjectOpenItemRow, now: Date = Date(),
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        heading(row, now: now, l10n: l10n) ?? row.title
    }

    /// What escalated, under the heading the browser draws it above, for the kinds whose heading is
    /// no longer the item's title. Nil when the heading IS the title, which would print it twice.
    public static func subject(_ row: ProjectOpenItemRow, now: Date = Date()) -> String? {
        heading(row, now: now) == nil ? nil : row.title
    }

    /// The sentence a card opens its body with: what has to happen next, in the server's own words
    /// (§7.5, T9's `requiredAction`) — the whole point of the card being a decision rather than a
    /// status. The two fallbacks are the browser's own chain: an item whose payload predates the
    /// field still has its `detailLine` (the fact that opened it), and one with neither gets the
    /// standing sentence rather than a blank line.
    public static let requiredActionFallback = en.requiredActionFallback

    public static func requiredAction(_ row: ProjectOpenItemRow,
                                      l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let said = row.requiredAction { return said }
        return row.detailLine.isEmpty ? Words(l10n).requiredActionFallback : row.detailLine
    }

    // MARK: - a live repair task (board card-ui-polish ①)

    /// The tag an item wears while a repair task filed for it is still live — the browser's
    /// `FIXING_TAG`, in the same tone the Handling tag has.
    public static let fixingTag = en.fixingTag
    /// The one line that replaces the server's sentence and the handled-by sentences: the task and
    /// where its title goes, with nothing for the reader to do under it.
    public static let beingFixedIn = en.beingFixedIn
    public static let fixingNothingForYou = en.fixingNothingForYou

    /// The repair tasks still working on an item: any whose state is not DONE or CANCELLED — the
    /// server's own test (`openItemRequiredAction`'s `hasLiveFix`), so the card and the sentence it
    /// replaces agree.
    public static func liveRepairs(_ row: ProjectOpenItemRow) -> [OpenItemFixTask] {
        (row.handledBy ?? []).filter { $0.state != "DONE" && $0.state != "CANCELLED" }
    }

    public static func fixing(_ row: ProjectOpenItemRow) -> Bool {
        !liveRepairs(row).isEmpty
    }

    /// Where a repair task's title leads: the app's own `orbit-task:` door, or nil for an id that
    /// names no task — the title is then drawn as plain words rather than as a link that goes nowhere.
    public static func repairLink(_ task: OpenItemFixTask) -> URL? {
        link(task.taskId, scheme: "orbit-task")
    }

    /// What the card says about the tasks filed as this item's fixes (§4.7): one sentence per task,
    /// so a reader knows somebody is already on it before weighing a press. Nil when none is
    /// linked — the browser draws the line only where there is one to draw.
    public static func handledByLine(_ row: ProjectOpenItemRow,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let tasks = row.handledBy, !tasks.isEmpty else { return nil }
        return tasks.map { l10n.t(P.projectCoordinatorFixing, ["title": .text($0.title)]) }
            .joined(separator: " · ")
    }

    /// The minutes the claim had been silent when the item was opened — the server's own count, off
    /// the two instants the row carries. Nil when the row predates the facts.
    public static func leaseSilentMinutes(_ row: ProjectOpenItemRow) -> Int? {
        guard let reported = row.lease?.lastReportAt.flatMap(RelativeTime.parse),
              let opened = (row.escalatedAt ?? row.waitingSince).flatMap(RelativeTime.parse)
        else { return nil }
        return max(1, Int((opened.timeIntervalSince(reported) / 60).rounded(.down)))
    }

    /// How long the coordinator had it before the clock took it away — the window the project set,
    /// read off the two instants rather than off the setting, so a window that was changed
    /// afterwards cannot make this sentence lie about what happened. `a while` when the read does
    /// not say when it escalated, which is the browser's own fallback.
    public static func waitedBeforeEscalation(_ row: ProjectOpenItemRow,
                                              l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let escalated = row.escalatedAt.flatMap(RelativeTime.parse),
              let since = RelativeTime.parse(row.waitingSince) else { return Words(l10n).aWhile }
        return l10n.spanWords(RelativeTime.span(escalated.timeIntervalSince(since)))
    }

    /// How long it has been waiting: `2h 10m`, in the browser's `formatSpan` words.
    public static func waited(_ row: ProjectOpenItemRow, now: Date = Date(),
                              l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let since = RelativeTime.parse(row.waitingSince) else { return Words(l10n).aWhile }
        return l10n.spanWords(RelativeTime.span(now.timeIntervalSince(since)))
    }

    /// What an escalated row's footer adds after the wait: WHEN the clock handed it over, in the
    /// words of the coordinator's own footer — the browser's `ownerLine`, owner arm. Without it the
    /// line said only that the item had been waiting, which the heading above it already said.
    public static let cameToOwnerAt = " · came to the owner at "

    /// §7.5's footer: who owes an answer, and for how long. The owner arm of the browser's
    /// `ownerLine` — the coordinator arm belongs to the rows this client does not draw.
    ///
    /// An item a clock already moved says when it moved: the wait it had BEFORE that is the fact
    /// the escalation heading is about, and the two ends write the same sentence (`ExceptionCardsTests`
    /// reads the browser's own).
    public static func ownerLine(_ row: ProjectOpenItemRow, now: Date = Date(),
                                 l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let waiting = l10n.t(P.projectWaited, ["span": .text(waited(row, now: now, l10n: l10n))])
        // §4.6 X-E5 is escalated at birth: there is no window it waited the coordinator through,
        // so the footer says the wait alone — the heading above it says the fact it is about.
        if row.kind == .landingLeaseExpired || row.escalatedAt == nil {
            return l10n.t(P.projectOwnerYou, ["waited": .text(waiting)])
        }
        return l10n.t(P.projectOwnerYouCameAt,
                      ["waited": .text(waiting),
                       "span": .text(waitedBeforeEscalation(row, l10n: l10n))])
    }

    /// What the next send carries ahead of the typed sentence: the item as it stands.
    ///
    /// `chatBanner` says which item in the bar; this is what the COORDINATOR is told, and it needs
    /// more: the conversation it is about to be read in may not have seen this item since it went
    /// quiet, and the item is not in that transcript — it is a row in the project's own list. So the
    /// title, the server's sentence and the item's id ride with the message, and the id is there so
    /// an answer about an item that has since moved can be told apart from one about this one (the
    /// same reason the plan's seal rides with `planChangeContext`).
    public static func chatContext(projectTitle: String?, row: ProjectOpenItemRow,
                                   isPause: Bool, now: Date = Date()) -> String {
        // Work that reached main without the owner's confirmation never escalated: it was the
        // owner's from birth, and saying nobody acted on it would be a lie about why it is theirs.
        let landed = !isPause && row.kind == .landedWithoutConfirmation
        let what = isPause ? "pause" : landed ? "work" : "exception"
        var out = "About the \(what)"
        if let projectTitle { out += " in “\(projectTitle)”" }
        out += isPause
            ? " — the coordinator stopped itself, and only the owner can lift it:"
            : landed
                ? " that reached main without the owner's confirmation — waiting on the owner for "
                    + "\(waited(row, now: now)):"
                : row.outcome != nil
                    ? " whose handling has ended — \(settledLine(row, now: now)):"
                    : " that is the owner's now — no one acted on it for \(waitedBeforeEscalation(row)):"
        out += "\n\n\(row.title)"
        if !row.detailLine.isEmpty { out += "\n\(row.detailLine)" }
        out += "\n\n(open item \(row.itemId), waiting since \(row.waitingSince))"
        return out
    }
}

// MARK: - "Who fixes it?" (board docs/mocks/owner-exception-who-fixes, D1–D4 = A)

/// Why the coordinator can or cannot take an item right now — board part 6's rows, the browser's
/// `CoordinatorCause`.
public enum CoordinatorCause: String, Equatable, Sendable, CaseIterable {
    case workspaceDisabled = "WORKSPACE_DISABLED"
    case workspaceTrashed = "WORKSPACE_TRASHED"
    case workspaceUnbound = "WORKSPACE_UNBOUND"
    case runnerDown = "RUNNER_DOWN"
    case coordinatorEnded = "COORDINATOR_ENDED"
    case noCoordinator = "NO_COORDINATOR"
    case escalated = "ESCALATED"
    case handedOver = "HANDED_OVER"
}

/// The live cause, with the workspace the coordinator is bound to as the status read named it —
/// the browser's `CoordinatorReading`.
public struct CoordinatorReading: Equatable, Sendable {
    public let cause: CoordinatorCause
    public let workspaceId: String?
    public let workspaceName: String?

    public init(cause: CoordinatorCause, workspaceId: String? = nil, workspaceName: String? = nil) {
        self.cause = cause
        self.workspaceId = workspaceId
        self.workspaceName = workspaceName
    }
}

/// The two facts of the coordinator's workspace a LIVE status does not carry (a live coordinator in
/// a workspace disabled underneath it still reads LIVE), from the workspace itself — the browser's
/// `CoordinatorWorkspaceFacts`.
public struct CoordinatorWorkspaceFacts: Equatable, Sendable {
    public let enabled: Bool?
    public let runnerId: String?

    public init(enabled: Bool? = nil, runnerId: String? = nil) {
        self.enabled = enabled
        self.runnerId = runnerId
    }
}

/// One press of the coordinator row (board part 6, third column), with its weight — the browser's
/// `CoordinatorRowPress`.
public enum CoordinatorRowPress: Equatable, Sendable {
    case askAgain(ExceptionCards.PressTier)
    /// "or Chat about this first": a plain link, drawn only where a message can go (D2 = A).
    case chatFirst
    /// Enable / Restore / Bind the workspace: the repair the coordinator needs, and nothing else
    /// (D1 = A).
    case fix(label: String, detail: CoordinatorCause)
    case changeWorkspace(ExceptionCards.PressTier)
    case startNewCoordinator
    case setUpCoordinator

    /// What the press says, in English.
    public var label: String { label(OrbitL10n(.en)) }

    /// What the press says, in the reader's language. A `fix` carries the label it was built with
    /// (`coordinatorFixLabel`), which is already in that language.
    public func label(_ l10n: OrbitL10n) -> String {
        let w = ExceptionCards.Words(l10n)
        switch self {
        case .askAgain: return w.askCoordinatorAgain
        case .chatFirst: return w.chatFirstLink
        case .fix(let label, _): return label
        case .changeWorkspace: return CoordinatorChangeCopy.Words(l10n).button
        case .startNewCoordinator: return w.startNewCoordinator
        case .setUpCoordinator: return w.setUpCoordinator
        }
    }

    /// The weight it is drawn in: primary = borderedProminent, secondary = bordered, link = plain.
    public var tier: ExceptionCards.PressTier {
        switch self {
        case .askAgain(let tier), .changeWorkspace(let tier): return tier
        case .chatFirst: return .link
        case .fix, .startNewCoordinator, .setUpCoordinator: return .primary
        }
    }
}

/// The owner exception card organised around the owner's first question (board
/// owner-exception-who-fixes ②, D1–D4 = A): the heading is the live cause, a subline says what it
/// is, then WHO FIXES IT? — the coordinator and you — then how it ends, the facts folded into
/// Details, and after a divider the way to end it without fixing it. One clock: the total wait at
/// the top right. Every word and rule is the browser's (`ProjectProgressStatus.tsx`, the section
/// that starts `"Who fixes it?"`), held to it by `ExceptionCardsTests`.
extension ExceptionCards {
    /// The browser's `WHO_FIXES_IT`, `WHO_FIXES_COORDINATOR`, `WHO_FIXES_YOU`.
    public static let whoFixesItLabel = en.whoFixesItLabel
    public static let whoFixesCoordinator = en.whoFixesCoordinator
    public static let whoFixesYou = en.whoFixesYou
    public static let fixItMyself = en.fixItMyself
    public static let startNewCoordinator = en.startNewCoordinator
    public static let setUpCoordinator = en.setUpCoordinator
    public static let chatFirstLink = en.chatFirstLink
    public static let askAgainOnceBack = en.askAgainOnceBack
    public static let runnerDownSentence = en.runnerDownSentence
    public static let coordinatorEndedSentence = en.coordinatorEndedSentence
    public static let noCoordinatorSentence = en.noCoordinatorSentence
    public static let handedOverSentence = en.handedOverSentence
    /// The browser's `HANDOVER_NOTE_CAPTION`: the caption over the coordinator's hand-over note.
    public static let handoverNoteCaption = en.handoverNoteCaption
    /// The browser's `CLOSES_BY_ITSELF`: the green line, in place of the old "After a fix" row.
    public static let closesByItselfLine = en.closesByItselfLine
    public static let alreadySettled = en.alreadySettled
    public static let markHandledSettledConsequence = en.markHandledSettledConsequence
    public static let detailsLabel = en.detailsLabel
    /// The English tail of `projectWhyOpenLanding`, which the Open landing door draws whole.
    public static let openLandingDetail = "every attempt, step by step"
    /// How many files Details lists before "and N more" — the browser's `DETAIL_FILES_SHOWN`.
    public static let detailFilesShown = 5
    /// The Details row that says how long the coordinator had it.
    public static let cameToYouLabel = en.cameToYouLabel

    /// The subline's word for what kind of exception this is — the browser's `WHO_FIXES_KIND`.
    public static let whoFixesKindKeys: [ProjectOpenItemKind: String] = [
        .integrationConflict: P.projectBlockerMergeConflict,
        .integrationCheckFailed: P.projectKindChecksFailed,
        .integrationError: P.projectItemIntegrationError,
        .taskFailed: P.projectItemTaskFailed,
        .deliveryReview: P.projectKindDeliveryReview,
    ]
    /// The same map in English, which the parity tests and the English-only callers read.
    public static let whoFixesKind: [ProjectOpenItemKind: String] =
        whoFixesKindKeys.mapValues { OrbitL10n(.en).t($0) }

    /// What "Fix it myself" opens and what the owner does there — the browser's
    /// `FIX_IT_MYSELF_CONSEQUENCE`.
    public static let fixItMyselfConflict = en.fixItMyselfConflict
    public static let fixItMyselfCheck = en.fixItMyselfCheck
    public static let fixItMyselfDefault = en.fixItMyselfDefault

    /// The browser's `COORDINATOR_FIX_LABEL` (`lib/coordinatorWorkspace.ts`): the one fix a broken
    /// coordinator workspace has, by what is wrong with it. Nil for a cause that is not a workspace.
    public static func coordinatorFixLabel(_ cause: CoordinatorCause, workspace: String,
                                           l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let name: [String: OrbitL10n.Argument] = ["workspace": .text(workspace)]
        switch cause {
        case .workspaceDisabled: return l10n.t(P.projectFixEnable, name)
        case .workspaceTrashed: return l10n.t(P.projectFixRestore, name)
        case .workspaceUnbound: return l10n.t(P.projectFixBind, name)
        default: return nil
        }
    }

    /// The kinds the card draws once they are the owner's by escalation, a hand-over, an ended or
    /// missing coordinator. A failed chain's 3rd failure and a silent landing claim keep cards of
    /// their own, and so does a baseline item (`row.baseline`): it is about the project branch with
    /// main, not one task's branch, so its heading, facts, held tasks and resume line are the card.
    static let whoFixesKinds: Set<ProjectOpenItemKind> = [
        .integrationConflict, .integrationCheckFailed, .integrationError, .taskFailed, .deliveryReview,
    ]

    /// Whether this item is drawn as the "Who fixes it?" card — the browser's `whoFixesIt`.
    public static func whoFixesIt(_ row: ProjectOpenItemRow) -> Bool {
        row.assignee == .owner
            && row.baseline == nil
            && whoFixesKinds.contains(row.kind)
            && row.assigneeReason != .chainLimit
            && row.assigneeReason != .defaultReason
    }

    /// The live cause, board part 6 — the browser's `readCoordinatorCause`. Askable first: the
    /// server drew Ask again, so the coordinator can take it — and a hand-over says it gave it back on
    /// purpose. Otherwise what the coordinator status says is wrong: the bound workspace
    /// (UNAVAILABLE's refusal detail, or for a LIVE conversation the workspace itself), no
    /// coordinator ever, a conversation that ended — and, when nothing else is wrong, its run is
    /// down. Without a status read yet, the row's own reading decides.
    public static func readCoordinatorCause(_ row: ProjectOpenItemRow,
                                            status: ProjectCoordinatorStatus? = nil,
                                            workspace: CoordinatorWorkspaceFacts? = nil) -> CoordinatorReading {
        func read(_ cause: CoordinatorCause) -> CoordinatorReading {
            CoordinatorReading(cause: cause, workspaceId: status?.coordination.workspaceId,
                               workspaceName: status?.coordination.workspaceName)
        }
        if row.actions.contains(.askCoordinatorAgain) {
            return read(row.assigneeReason == .handedOver ? .handedOver : .escalated)
        }
        if let status {
            switch status.state {
            case .unavailable:
                switch status.openability.refusalDetail {
                case "WORKSPACE_DISABLED": return read(.workspaceDisabled)
                case "WORKSPACE_TRASHED": return read(.workspaceTrashed)
                case "WORKSPACE_UNBOUND": return read(.workspaceUnbound)
                default: return read(.coordinatorEnded)
                }
            case .neverOpened: return read(.noCoordinator)
            case .trashed: return read(.coordinatorEnded)
            case .live, .unknown: break
            }
            if status.coordination.session?.lifecycleState == .completed { return read(.coordinatorEnded) }
            // It takes a message but cannot be asked: the conversation is over.
            if !row.coordinatorUnreachable { return read(.coordinatorEnded) }
            if workspace?.enabled == false { return read(.workspaceDisabled) }
            if let workspace, workspace.runnerId == nil { return read(.workspaceUnbound) }
            return read(.runnerDown)
        }
        if row.assigneeReason == .noCoordinator || row.chat?.refusal == "NO_COORDINATOR" {
            return read(.noCoordinator)
        }
        if !row.coordinatorUnreachable || row.assigneeReason == .coordinatorEnded {
            return read(.coordinatorEnded)
        }
        return read(.runnerDown)
    }

    /// The card's heading for each cause (board part 6, first column) — the browser's
    /// `whoFixesHeading`.
    public static func whoFixesHeading(_ cause: CoordinatorCause,
                                       l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let w = Words(l10n)
        switch cause {
        case .coordinatorEnded: return w.coordinatorEndedHeading
        case .noCoordinator: return w.noCoordinatorHeading
        case .escalated: return w.escalatedReachableHeading
        case .handedOver: return w.handedOverHeading
        case .workspaceDisabled, .workspaceTrashed, .workspaceUnbound, .runnerDown:
            return w.escalatedUnreachableHeading
        }
    }

    /// The coordinator row's status sentence (board part 6, second column) — the browser's
    /// `coordinatorRowSentence`. The workspace's name is drawn bold (`boldWorkspace`).
    public static func coordinatorRowSentence(_ row: ProjectOpenItemRow,
                                              _ reading: CoordinatorReading,
                                              l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let w = Words(l10n)
        let named = reading.workspaceName
        func say(_ key: String, _ unnamed: String) -> String {
            guard let named else { return l10n.t(unnamed) }
            return l10n.t(key, ["workspace": .text(named)])
        }
        switch reading.cause {
        case .workspaceDisabled: return say(P.projectWhoDisabled, P.projectWhoDisabledUnnamed)
        case .workspaceTrashed: return say(P.projectWhoTrashed, P.projectWhoTrashedUnnamed)
        case .workspaceUnbound: return say(P.projectWhoUnbound, P.projectWhoUnboundUnnamed)
        case .runnerDown: return w.runnerDownSentence
        case .coordinatorEnded: return w.coordinatorEndedSentence
        case .noCoordinator: return w.noCoordinatorSentence
        case .escalated:
            return l10n.t(P.projectWhoEscalated,
                          ["span": .text(waitedBeforeEscalation(row, l10n: l10n))])
        case .handedOver:
            // The coordinator's own note is drawn under its caption (`shownHandoverNote`), not in here.
            return w.handedOverSentence
        }
    }

    /// The sentence split around the workspace's name, for drawing the name bold — the browser's
    /// `BoldWorkspace`. Nil when there is no name, or it is not in the sentence as a word.
    public static func boldWorkspace(_ sentence: String,
                                     name: String?) -> (before: String, name: String, after: String)? {
        guard let name, !name.isEmpty, let range = sentence.range(of: " \(name) ") else { return nil }
        let before = String(sentence[..<range.lowerBound]) + " "
        let after = " " + String(sentence[range.upperBound...])
        return (before, name, after)
    }

    /// The coordinator row's presses (board part 6, third column), in order, with their weight — the
    /// browser's `coordinatorRowPresses`. D1 = A: a repair only repairs the coordinator; Ask again
    /// is drawn only once the server reads it askable again.
    public static func coordinatorRowPresses(_ reading: CoordinatorReading,
                                             l10n: OrbitL10n = OrbitL10n(.en)) -> [CoordinatorRowPress] {
        switch reading.cause {
        case .workspaceDisabled, .workspaceTrashed, .workspaceUnbound:
            if let name = reading.workspaceName,
               let label = coordinatorFixLabel(reading.cause, workspace: name, l10n: l10n) {
                return [.fix(label: label, detail: reading.cause), .changeWorkspace(.link)]
            }
            return [.changeWorkspace(.secondary)]
        case .runnerDown: return [.changeWorkspace(.secondary)]
        case .coordinatorEnded: return [.startNewCoordinator]
        case .noCoordinator: return [.setUpCoordinator]
        case .escalated: return [.askAgain(.primary), .chatFirst]
        // D4 = A: the owner was handed this on purpose, so "Fix it myself" leads and Ask again is
        // the second weight.
        case .handedOver: return [.askAgain(.secondary), .chatFirst]
        }
    }

    /// Ask again's consequence with the project's own escalation window in it — the browser's
    /// `askAgainFreshClock`: "It goes back to the coordinator with a fresh 2h clock."
    public static func askAgainFreshClock(_ escalationSeconds: Int,
                                          l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let span = l10n.spanWords(RelativeTime.span(TimeInterval(escalationSeconds)))
        return l10n.t(P.projectAskAgainClock, ["span": .text(span)])
    }

    /// The line under the coordinator row's presses — the browser's `coordinatorRowNote`.
    /// `escalationSeconds` is the project's window (`exceptionEscalationSeconds`); without one Ask
    /// again keeps its plain consequence.
    public static func coordinatorRowNote(_ row: ProjectOpenItemRow,
                                          _ reading: CoordinatorReading,
                                          escalationSeconds: Int? = nil,
                                          l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch reading.cause {
        case .escalated, .handedOver:
            if let escalationSeconds, escalationSeconds > 0 {
                return askAgainFreshClock(escalationSeconds, l10n: l10n)
            }
            return actionConsequence(row, .askCoordinatorAgain, l10n: l10n)
        case .runnerDown: return nil
        default: return Words(l10n).askAgainOnceBack
        }
    }

    /// D4 = A: a hand-over leads with the owner's own row; everything else with the coordinator's.
    public static func youLead(_ reading: CoordinatorReading) -> Bool {
        reading.cause == .handedOver
    }

    /// "Fix it myself" is the primary press where nothing in the coordinator row is: a hand-over,
    /// and a run that is only down.
    public static func fixItMyselfLeads(_ reading: CoordinatorReading) -> Bool {
        reading.cause == .handedOver || reading.cause == .runnerDown
    }

    /// What "Fix it myself" opens and what the owner does there, by kind.
    public static func fixItMyselfConsequence(_ row: ProjectOpenItemRow,
                                              l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let w = Words(l10n)
        switch row.kind {
        case .integrationConflict: return w.fixItMyselfConflict
        case .integrationCheckFailed: return w.fixItMyselfCheck
        default: return w.fixItMyselfDefault
        }
    }

    /// The owner's other ways onto the work the server listed (a failed task's Retry, say), drawn
    /// in the You row after "Fix it myself": the writing doors in the second weight, the rest as
    /// quiet links — the browser's `youDoors`. Ask again, the task session, Cancel task, the landing
    /// and the coordinator each have their own place on this card.
    public static func youDoors(_ row: ProjectOpenItemRow, mergeCard: String? = nil,
                                l10n: OrbitL10n = OrbitL10n(.en)) -> [CardPress] {
        let placed: Set<ProjectOpenItemAction> = [
            .askCoordinatorAgain, .openTaskSession, .cancelTask, .openLanding, .openCoordinator,
        ]
        let writes: Set<ProjectOpenItemAction> = [.retry, .cancelTask, .askCoordinatorAgain, .abandon,
                                                  .accept, .observe]
        return drawn(row, mergeCard: mergeCard).filter { !placed.contains($0) }.map { action in
            CardPress(action: action,
                      tier: leadingActions.contains(action) || writes.contains(action) ? .secondary : .link,
                      label: actionLabel(row, action, l10n: l10n) ?? action.rawValue,
                      consequence: actionConsequence(row, action, l10n: l10n))
        }
    }

    /// The green line: an integration item with a task branch closes by itself once a fix lands
    /// there. A candidate's failed check has no task branch to push to — the browser's
    /// `closesByItself`.
    public static func closesByItself(_ row: ProjectOpenItemRow) -> Bool {
        (row.kind == .integrationConflict || row.kind == .integrationCheckFailed
            || row.kind == .integrationError)
            && row.taskId != nil
            && row.promotionId == nil
    }

    /// "<kind> · <task title> → <project name>", from what the row carries — the browser's
    /// `whoFixesSubline`. A delivery review is named by its own heading, which this build reads as
    /// the item's title.
    public static func whoFixesSubline(_ row: ProjectOpenItemRow, projectName: String?,
                                       l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let kind = row.kind == .deliveryReview
            ? row.title : (whoFixesKindKeys[row.kind].map { l10n.t($0) } ?? row.title)
        guard let task = row.facts?.task?.title else { return kind }
        if let projectName, !projectName.isEmpty { return "\(kind) · \(task) → \(projectName)" }
        return "\(kind) · \(task)"
    }

    /// The folded Details summary: "Details · 9 files · Open landing" — the browser's
    /// `detailsSummary`.
    public static func detailsSummary(_ row: ProjectOpenItemRow, landing: Bool,
                                      l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let w = Words(l10n)
        let files = row.facts?.files.count ?? 0
        return [w.detailsLabel,
                files > 0 ? l10n.t(P.projectFileCount, ["count": .number(files)]) : nil,
                landing ? w.openLanding : nil].compactMap { $0 }.joined(separator: " · ")
    }

    /// The "Came to you" fact: how long the coordinator had it, which the heading no longer says.
    public static func cameToYouLine(_ row: ProjectOpenItemRow,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard row.escalatedAt != nil else { return nil }
        return l10n.t(P.projectCameToYou, ["span": .text(waitedBeforeEscalation(row, l10n: l10n))])
    }

    /// A target ref as Details draws it: the branch name, its long id cut short — the browser's
    /// `shortRef` in this section (not `PromotionCards.shortRef`, which keeps the whole name).
    public static func detailRef(_ ref: String) -> String {
        let name = ref.hasPrefix("refs/heads/") ? String(ref.dropFirst("refs/heads/".count)) : ref
        return name.count > 18 ? String(name.prefix(16)) + "…" : name
    }

    /// The card's one clock (D3 = A): the total wait, from `waitingSince`.
    public static func whoFixesClock(_ row: ProjectOpenItemRow, now: Date = Date(),
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.projectWaited, ["span": .text(waited(row, now: now, l10n: l10n))])
    }

    /// Details' rows (board ② 4) — the browser's `ItemFactRows` drawn `folded`: the task is
    /// already on the subline, the branch is the project's by name, the files stop at five, "After a
    /// fix" gives way to the card's own line about how the item ends — then how long the
    /// coordinator had it. The landing link is the view's, after these.
    public static func detailRows(_ row: ProjectOpenItemRow, projectName: String?, review: Bool = false,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> [FactRow] {
        let w = Words(l10n)
        var rows: [FactRow] = []
        switch facts(row, review: review, l10n: l10n) {
        case .detailLine(let line):
            if !line.isEmpty { rows.append(FactRow(label: "", value: line)) }
        case .rows:
            guard let payload = row.facts else { break }
            if let targetRef = payload.targetRef {
                var runs: [FactRow.Run] = []
                if let projectName, !projectName.isEmpty {
                    runs.append(.init(text: l10n.t(P.projectFactProjectBranch,
                                                   ["project": .text(projectName)]) + " "))
                }
                runs.append(.init(text: detailRef(targetRef), face: .mono))
                var tail = ""
                if let sha = payload.targetSha {
                    tail += " " + l10n.t(P.projectFactAt, ["sha": .text(String(sha.prefix(7)))])
                }
                if payload.nothingLanded { tail += " · " + w.nothingLandedWord }
                if !tail.isEmpty { runs.append(.init(text: tail)) }
                rows.append(FactRow(label: w.intoLabel, runs: runs))
            }
            if !payload.files.isEmpty {
                var runs: [FactRow.Run] = [
                    .init(text: payload.files.prefix(detailFilesShown).joined(separator: " · "), face: .mono),
                ]
                if payload.files.count > detailFilesShown {
                    runs.append(.init(text: " " + l10n.t(P.projectFactFilesMore,
                                                         ["count": .text(String(payload.files.count - detailFilesShown))])))
                }
                rows.append(FactRow(label: l10n.t(P.projectFactFilesCount,
                                                 ["count": .text(String(payload.files.count))]),
                                    runs: runs))
            }
            if review, let asked = payload.review { rows.append(reviewRow(asked, l10n: l10n)) }
            if let check = payload.check {
                rows.append(FactRow(label: w.checkLabel,
                                    runs: [.init(text: check.command, face: .mono),
                                           .init(text: " · "),
                                           .init(text: checkVerdict(check, l10n: l10n), face: .bad),
                                           .init(text: " " + checkAfter(check, l10n: l10n))],
                                    logTail: CheckTail.of(check.outputTail)))
            }
            if payload.branchUnchanged {
                rows.append(FactRow(label: w.branchLabel, value: payload.branchLine ?? w.branchUnchanged))
            }
            if let failure = payload.failure {
                rows.append(FactRow(label: w.howLabel, value: howFailed(failure, l10n: l10n)))
                if let standing = chainStanding(failure, l10n: l10n) {
                    rows.append(FactRow(label: w.retriesLabel, value: standing))
                }
            }
            if let errorCode = payload.errorCode {
                rows.append(FactRow(label: w.errorLabel, value: errorCode, mono: true))
            }
        }
        if let came = cameToYouLine(row, l10n: l10n) {
            rows.append(FactRow(label: w.cameToYouLabel, value: came))
        }
        return rows
    }
}
