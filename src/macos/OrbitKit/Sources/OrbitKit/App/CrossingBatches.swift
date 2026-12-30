import Foundation

/* ─────────────────────────────────────────────────────────────────────────────────────────────
   CROSS-PROJECT REQUESTS AS A DECISION CARD IN THE TARGET PROJECT'S COORDINATOR CONVERSATION
   ─────────────────────────────────────────────────────────────────────────────────────────────

   The crossings `GET /projects/:id/handoffs` lists (`ProjectCrossings`) that ask THIS project —
   the target end — to take work in: moves, filings and dependencies. The conversation that
   coordinates the project draws them as one card per batch, built like the criteria decision card
   (board `docs/mocks/handoff-in-chat/01-board.html`, ③–⑤; spec of task 34vT0PEhdlq1lILqsg2WG).

   A move that names no target (`toProjectId == nil`) leaves this project instead of joining one.
   It is answered in the SOURCE project's coordinator conversation, so that conversation batches it
   too — apart from the batches moving work in, even from the same source and of the same kind. No
   other project's conversation draws it.

   A batch is what one agent asked in one go: rows from the same source project, of the same kind,
   asked while the batch was still open. One press answers every row of it still pending — one
   decision POST each, each with its own crossing key — through the project page's door.
   ───────────────────────────────────────────────────────────────────────────────────────────── */

/// One batch of crossings into this project: same source, same kind, asked while still open.
public struct CrossingBatch: Equatable, Sendable, Identifiable {
    /// How a fully answered batch went.
    public enum Verdict: Equatable, Sendable {
        case approved, refused, mixed
    }

    /// `crossing-batch-` + the first row's id — the card's id too.
    public let id: String
    public let kind: String
    /// The rows, oldest first. Never empty.
    public let rows: [ProjectCrossing]
    /// Whether this card is drawn in the conversation that answers it (the TARGET project's, or for
    /// a move out the source's). False in the session that asked: there "here" is not the project
    /// the work goes into, and the copy names it instead.
    public let inTarget: Bool
    /// A batch of moves that take their tasks out of the source project, answered in the source
    /// project's coordinator conversation. False for work moving into a project.
    public let out: Bool

    public init(id: String, kind: String, rows: [ProjectCrossing], inTarget: Bool = true, out: Bool = false) {
        self.id = id
        self.kind = kind
        self.rows = rows
        self.inTarget = inTarget
        self.out = out
    }

    /// Where the card is placed in the transcript: when the first row was asked.
    public var moment: String { rows.first?.requestedAt ?? "" }
    public var pending: [ProjectCrossing] { rows.filter { ProjectCrossings.isAnswerable($0.state) } }
    public var answered: Bool { pending.isEmpty }
    public var isLive: Bool { !answered }

    /// Nil while some row still waits.
    public var verdict: Verdict? {
        guard answered else { return nil }
        if rows.allSatisfy({ $0.state == "APPROVED" || $0.state == "APPLIED" }) { return .approved }
        if rows.allSatisfy({ $0.state == "DENIED" }) { return .refused }
        return .mixed
    }

    /// The latest answer's clock.
    public var decidedAt: String? {
        rows.compactMap(\.decidedAt).max { CrossingBatches.isEarlier($0, $1) }
    }

    /// Who gave that latest answer.
    public var decidedBy: String? {
        decidedAt.flatMap { at in rows.first { $0.decidedAt == at }?.decidedByUserId }
    }

    /// The source project, by name only.
    public var sourceTitle: String { sourceTitle(OrbitL10n(.en)) }
    public func sourceTitle(_ l10n: OrbitL10n) -> String {
        rows.first?.fromProject?.title ?? ProjectCrossings.Words(l10n).unnamedProject
    }
}

public enum CrossingBatches {

    public static let fileKind = "FILE_TASK"
    public static let dependKind = "DEPEND_ON_TASK"
    public static let idPrefix = "crossing-batch-"

    // MARK: the batches

    /// Whether `row` asks `projectID` — the target end — rather than being asked by it.
    public static func targets(_ row: ProjectCrossing, projectID: String) -> Bool {
        row.toProjectId == projectID || row.toProjectPublicId == projectID
    }

    /// Whether `row` takes its task out of `projectID` — the source end of a `MOVE_TASK` that names
    /// no target. Such a row is answered in the source project's coordinator conversation.
    public static func leaves(_ row: ProjectCrossing, projectID: String) -> Bool {
        row.isToNoProject && row.kind == ProjectCrossings.moveKind
            && (row.fromProjectId == projectID || row.fromProjectPublicId == projectID)
    }

    /// The batches this project's coordinator conversation draws, oldest first: the crossings into
    /// it and the moves out of it.
    ///
    /// Rows are grouped by direction, source project and kind; within a group, oldest first, a row
    /// joins the batch before it while that batch is still open at the row's `requestedAt` — some
    /// member not yet answered, or answered after the row was asked. Otherwise the row starts a new
    /// batch. The direction is part of the key, so a move out never joins a move in from the same
    /// source.
    public static func batches(_ rows: [ProjectCrossing], projectID: String) -> [CrossingBatch] {
        var groups: [String: [ProjectCrossing]] = [:]
        var groupOrder: [String] = []
        for row in rows {
            let direction: String
            if targets(row, projectID: projectID) {
                direction = "in"
            } else if leaves(row, projectID: projectID) {
                direction = "out"
            } else {
                continue
            }
            // The move card is answered through the session's batch door, which takes one asker's
            // moves out of one project into another; grouping by asker keeps one card = one answer.
            let asker = row.kind == ProjectCrossings.moveKind ? (row.requestedBySession?.id ?? "") : ""
            let key = "\(direction)\u{1F}\(row.fromProjectId)\u{1F}\(row.kind)\u{1F}\(asker)"
            if groups[key] == nil { groupOrder.append(key) }
            groups[key, default: []].append(row)
        }
        var batches: [CrossingBatch] = []
        for key in groupOrder {
            let isOut = key.hasPrefix("out\u{1F}")
            let sorted = groups[key, default: []].enumerated()
                .sorted { isEarlier($0.element.requestedAt, $1.element.requestedAt)
                    || ($0.element.requestedAt == $1.element.requestedAt && $0.offset < $1.offset) }
                .map(\.element)
            var current: [ProjectCrossing] = []
            for row in sorted {
                let open = current.contains { member in
                    guard let decided = member.decidedAt else { return true }
                    return isEarlier(row.requestedAt, decided)
                }
                if current.isEmpty || open {
                    current.append(row)
                } else {
                    batches.append(batch(current, out: isOut))
                    current = [row]
                }
            }
            if !current.isEmpty { batches.append(batch(current, out: isOut)) }
        }
        return batches.enumerated()
            .sorted { isEarlier($0.element.moment, $1.element.moment)
                || ($0.element.moment == $1.element.moment && $0.offset < $1.offset) }
            .map(\.element)
    }

    /// The same card for a batch a session is served directly (`GET /sessions/:id/task-moves`):
    /// the moves it asked for, or the moves into a project it coordinates. Nil for a read with no
    /// rows, and for a batch that is not a move.
    ///
    /// The id is the first row's door, the same spelling the project read gives the same batch, so
    /// the two reads draw ONE card when a session is both ends of it.
    public static func batch(from read: TaskMoveBatch,
                             inTarget: Bool = true) -> CrossingBatch? {
        guard let first = read.moves.first, first.kind == ProjectCrossings.moveKind else { return nil }
        let rows = read.moves.enumerated()
            .sorted { isEarlier($0.element.requestedAt, $1.element.requestedAt)
                || ($0.element.requestedAt == $1.element.requestedAt && $0.offset < $1.offset) }
            .map(\.element)
        return CrossingBatch(id: idPrefix + ProjectCrossings.doorID(first), kind: first.kind,
                             rows: rows, inTarget: inTarget, out: first.isToNoProject)
    }

    private static func batch(_ rows: [ProjectCrossing], out: Bool) -> CrossingBatch {
        CrossingBatch(id: idPrefix + ProjectCrossings.doorID(rows[0]), kind: rows[0].kind, rows: rows,
                      out: out)
    }

    /// `a` before `b`: by the instant when both parse, by the ISO string otherwise.
    public static func isEarlier(_ a: String, _ b: String) -> Bool {
        if let x = ThinkingSummary.date(a), let y = ThinkingSummary.date(b) { return x < y }
        return a < b
    }

    // MARK: where the card stands

    /// What the card is right now for this client.
    public enum Standing: Equatable, Sendable {
        /// At least one row still waits: answerable.
        case live
        /// Fully answered, and this client pressed it — or never saw it waiting (only the owner
        /// answers): `Decision recorded · ✓ Approved by you at <time>`.
        case recorded(verdict: CrossingBatch.Verdict, at: String?)
        /// This client saw it waiting, did not press, and it is answered now.
        case elsewhere(verdict: CrossingBatch.Verdict)
    }

    /// `sawLive`: this process saw the batch pending. `pressedAt`: when this process pressed it.
    public static func standing(_ batch: CrossingBatch, sawLive: Bool, pressedAt: Date?) -> Standing {
        guard let verdict = batch.verdict else { return .live }
        if sawLive && pressedAt == nil { return .elsewhere(verdict: verdict) }
        return .recorded(verdict: verdict, at: batch.decidedAt ?? pressedAt.map(isoStamp))
    }

    private static func isoStamp(_ date: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: date)
    }

    // MARK: the words

    /// The card's fixed words in one UI language, read from the shared catalog (`projects.crossing…`
    /// and the decision words it shares); the static members below are the English ones.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        private func w(_ key: String) -> String { l10n.t(key) }

        /// Who wrote the card, not where the tasks come from: the From/To lines under it say that.
        public var provenance: String { w(OrbitL10n.Projects.crossingProvenance) }
        public var fromLabel: String { w(OrbitL10n.Sessions.messageFrom) }
        public var toLabel: String { w(OrbitL10n.Projects.criteriaMoveTo) }
        public var toThisProject: String { w(OrbitL10n.Projects.crossingThisProject) }
        /// The target end of a batch that takes its tasks out of its project.
        public var toNoProject: String { w(OrbitL10n.Projects.crossingNoProjectEnd) }
        public var approveLabel: String { w(OrbitL10n.Sessions.approvalApprove) }
        public var refuseLabel: String { w(OrbitL10n.Projects.criteriaDecisionRefuse) }
        public var viewDetails: String { w(OrbitL10n.Projects.startViewDetails) }
        public var hideDetails: String { w(OrbitL10n.Sessions.approvalCoordinatorHideDetails) }
        public var takeOutListHead: String { w(OrbitL10n.Projects.crossingListOut) }
        /// The badge an answered move out earns, in place of an into-move's `moved`.
        public var takenOutBadge: String { w(OrbitL10n.Projects.crossingBadgeTakenOut) }
        public var takeOutConsequence: String { w(OrbitL10n.Projects.crossingOutApprove) }
        public var takeOutManyConsequence: String { w(OrbitL10n.Projects.crossingOutManyApprove) }
        public var moveManyApproveConsequence: String { w(OrbitL10n.Projects.crossingMovesApprove) }
        public var recordedHead: String { w(OrbitL10n.Sessions.approvalDecisionRecorded) }
    }

    private static let en = Words(OrbitL10n(.en))

    /// The heading: the question while it asks, what happened once it is answered.
    public static func title(_ batch: CrossingBatch, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let count: OrbitL10n.Argument = .number(batch.rows.count)
        if let verdict = batch.verdict { return answeredTitle(batch, verdict, l10n: l10n) }
        if batch.out { return l10n.t(OrbitL10n.Projects.crossingAskOut, ["count": count]) }
        if batch.kind == ProjectCrossings.moveKind, !batch.inTarget {
            return l10n.t(OrbitL10n.Projects.crossingAskMoveInto,
                          ["count": count, "target": .text(targetTitle(batch, l10n: l10n))])
        }
        switch batch.kind {
        case ProjectCrossings.moveKind: return l10n.t(OrbitL10n.Projects.crossingAskMove, ["count": count])
        case dependKind: return l10n.t(OrbitL10n.Projects.crossingAskDepend, ["count": count])
        default: return l10n.t(OrbitL10n.Projects.crossingAskFile, ["count": count])
        }
    }

    /// An answered card's heading, in the past tense; a mixed answer says only that.
    public static func answeredTitle(_ batch: CrossingBatch, _ verdict: CrossingBatch.Verdict,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let count: [String: OrbitL10n.Argument] = ["count": .number(batch.rows.count)]
        switch verdict {
        case .mixed: return l10n.t(OrbitL10n.Projects.crossingAnswered, count)
        case .refused:
            if batch.out { return l10n.t(OrbitL10n.Projects.crossingKept, count) }
            switch batch.kind {
            case ProjectCrossings.moveKind: return l10n.t(OrbitL10n.Projects.crossingMoveRefused, count)
            case dependKind: return l10n.t(OrbitL10n.Projects.crossingDependRefused, count)
            default: return l10n.t(OrbitL10n.Projects.crossingFilingRefused, count)
            }
        case .approved:
            if batch.out { return l10n.t(OrbitL10n.Projects.crossingTakenOut, count) }
            switch batch.kind {
            case ProjectCrossings.moveKind:
                return batch.inTarget ? l10n.t(OrbitL10n.Projects.crossingMoved, count)
                    : l10n.t(OrbitL10n.Projects.crossingMovedInto,
                             count.merging(["target": .text(targetTitle(batch, l10n: l10n))]) { $1 })
            case dependKind: return l10n.t(OrbitL10n.Projects.crossingDependAllowed, count)
            default: return l10n.t(OrbitL10n.Projects.crossingFiled, count)
            }
        }
    }

    /// The project the batch goes into, by name — what the asking session's card says where the
    /// target's conversation says "this project".
    public static func targetTitle(_ batch: CrossingBatch, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        batch.rows.first?.toProject?.title ?? ProjectCrossings.Words(l10n).unnamedProject
    }

    /// "this project" in the target's conversation; the target's name in the asking session; "No
    /// project" for a move out.
    public static func toText(_ batch: CrossingBatch, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if batch.out { return Words(l10n).toNoProject }
        return batch.inTarget ? Words(l10n).toThisProject : targetTitle(batch, l10n: l10n)
    }

    /// The live badge: what is being asked.
    public static func liveBadge(_ kind: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch kind {
        case ProjectCrossings.moveKind: return l10n.t(OrbitL10n.Projects.crossingBadgeMove)
        case dependKind: return l10n.t(OrbitL10n.Projects.crossingBadgeDepend)
        default: return l10n.t(OrbitL10n.Projects.crossingBadgeFile)
        }
    }

    public static func badge(_ batch: CrossingBatch, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch batch.verdict {
        case nil: return liveBadge(batch.kind, l10n: l10n)
        case .approved?: return batch.out ? Words(l10n).takenOutBadge
            : l10n.t(batch.kind == ProjectCrossings.moveKind ? OrbitL10n.Projects.crossingBadgeMoved
                                                             : OrbitL10n.Projects.crossingBadgeApproved)
        case .refused?: return l10n.t(OrbitL10n.Projects.crossingBadgeRefused)
        case .mixed?: return l10n.t(OrbitL10n.Projects.crossingBadgeAnswered)
        }
    }

    public static func listHead(_ kind: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch kind {
        case ProjectCrossings.moveKind: return l10n.t(OrbitL10n.Projects.crossingListMove)
        case dependKind: return l10n.t(OrbitL10n.Projects.crossingListDepend)
        default: return l10n.t(OrbitL10n.Projects.crossingListFile)
        }
    }

    /// The head over a batch's rows: a move out names what it takes out.
    public static func listHead(for batch: CrossingBatch, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        batch.out ? Words(l10n).takeOutListHead : listHead(batch.kind, l10n: l10n)
    }

    /// `8 tasks from Runner v1 · for criteria 4–11`; a move out says what it takes out and from where.
    /// Criteria are named by their number — the one a person reads on the project page — and a
    /// server too old to send one falls back to the criterion's words, never its opaque key.
    public static func summary(_ batch: CrossingBatch, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let args: [String: OrbitL10n.Argument] = ["count": .number(batch.rows.count),
                                                  "source": .text(batch.sourceTitle(l10n))]
        if batch.out {
            switch batch.verdict {
            case nil: return l10n.t(OrbitL10n.Projects.crossingCountToTakeOut, args)
            case .approved?: return l10n.t(OrbitL10n.Projects.crossingCountTakenOut, args)
            case .refused?: return l10n.t(OrbitL10n.Projects.crossingCountKept, args)
            case .mixed?: return l10n.t(OrbitL10n.Projects.crossingCountTasks, args)
            }
        }
        let head = l10n.t(batch.kind == dependKind ? OrbitL10n.Projects.crossingCountDependencies
                                                   : OrbitL10n.Projects.crossingCountTasks, args)
        var seen = Set<String>()
        let criteria = batch.rows.compactMap(\.requestedCriterion).filter { seen.insert($0.key).inserted }
        let ordinals = criteria.compactMap(\.ordinal)
        let texts = criteria.filter { $0.ordinal == nil }
            .compactMap { criterionName($0, l10n: l10n).map { "“\($0)”" } }
        let named = Set(ordinals).count + texts.count
        guard named > 0 else { return head }
        var parts: [String] = []
        if let range = criteriaRange(ordinals, l10n: l10n) { parts.append(range) }
        parts.append(contentsOf: texts)
        return "\(head) · " + l10n.t(OrbitL10n.Projects.crossingForCriteria, [
            "count": .number(named),
            "criteria": .text(parts.joined(separator: l10n.t(OrbitL10n.Sessions.ownerRequestListSeparator))),
        ])
    }

    /// `4–11` when the numbers are a run, else `4, 6, 9`; nil for none.
    public static func criteriaRange(_ ordinals: [Int], l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let numbers = Array(Set(ordinals)).sorted()
        guard !numbers.isEmpty else { return nil }
        let contiguous = numbers.enumerated().allSatisfy { index, number in
            index == 0 || number == numbers[index - 1] + 1
        }
        if numbers.count > 1, contiguous { return "\(numbers.first!)–\(numbers.last!)" }
        return numbers.map(String.init).joined(separator: l10n.t(OrbitL10n.Sessions.ownerRequestListSeparator))
    }

    /// What a person calls a criterion: `Criterion 4`, or its words from a server that sends no
    /// number. Never its key, which is an opaque id. Nil when it has neither (deleted).
    public static func criterionName(_ criterion: ProjectCrossing.Criterion,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if let ordinal = criterion.ordinal {
            return l10n.t(OrbitL10n.Projects.crossingCriterionName, ["ordinal": .number(ordinal)])
        }
        guard let text = criterion.text?.trimmingCharacters(in: .whitespacesAndNewlines),
              !text.isEmpty else { return nil }
        return text
    }

    /// `move · 8 waiting`, while live.
    public static func waitingLine(_ batch: CrossingBatch, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(liveBadge(batch.kind, l10n: l10n)) · \(ProjectCrossings.Words(l10n).waiting(batch.pending.count))"
    }

    public static var provenance: String { en.provenance }
    public static var fromLabel: String { en.fromLabel }
    public static var toLabel: String { en.toLabel }
    public static var toThisProject: String { en.toThisProject }
    public static var toNoProject: String { en.toNoProject }
    public static var approveLabel: String { en.approveLabel }
    public static var refuseLabel: String { en.refuseLabel }
    public static var viewDetails: String { en.viewDetails }
    public static var hideDetails: String { en.hideDetails }
    public static func viewDetails(l10n: OrbitL10n) -> String { Words(l10n).viewDetails }
    public static func hideDetails(l10n: OrbitL10n) -> String { Words(l10n).hideDetails }
    /// How many rows the card shows before `Show k more`.
    public static let shownRows = 3

    // MARK: a move out of the project

    public static var takeOutTitle: String { OrbitL10n(.en).t(OrbitL10n.Projects.crossingAskOut, ["count": 1]) }
    public static var takeOutManyTitle: String { OrbitL10n(.en).t(OrbitL10n.Projects.crossingAskOut, ["count": 2]) }
    public static var takeOutListHead: String { en.takeOutListHead }
    public static var takeOutApprove: String { OrbitL10n(.en).t(OrbitL10n.Projects.crossingTakeOut, ["count": 1]) }
    public static var takeOutManyApprove: String { OrbitL10n(.en).t(OrbitL10n.Projects.crossingTakeOut, ["count": 2]) }
    public static var takeOutRefuse: String { OrbitL10n(.en).t(OrbitL10n.Projects.crossingKeepHere, ["count": 1]) }
    public static var takeOutManyRefuse: String { OrbitL10n(.en).t(OrbitL10n.Projects.crossingKeepHere, ["count": 2]) }
    public static var takenOutBadge: String { en.takenOutBadge }
    /// The project page's confirm prompt says the same of one task.
    public static var takeOutConsequence: String { en.takeOutConsequence }
    public static var takeOutManyConsequence: String { en.takeOutManyConsequence }

    /// The approve button's words: a move out takes its task(s) out, a batch into the project keeps
    /// `Approve`.
    public static func approveLabel(for batch: CrossingBatch, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard batch.out else { return Words(l10n).approveLabel }
        return l10n.t(OrbitL10n.Projects.crossingTakeOut, ["count": .number(batch.rows.count)])
    }

    /// The refuse button's words: a move out keeps the task(s) here, a batch into the project keeps
    /// `Refuse`.
    public static func refuseLabel(for batch: CrossingBatch, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard batch.out else { return Words(l10n).refuseLabel }
        return l10n.t(OrbitL10n.Projects.crossingKeepHere, ["count": .number(batch.rows.count)])
    }

    public static func showMore(_ hidden: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startStartedShowMore, ["count": .number(hidden)])
    }

    /// What a row is about, by name.
    public static func rowTitle(_ row: ProjectCrossing) -> String {
        row.kind == fileKind ? row.title : ProjectCrossings.subjectTitle(row)
    }

    public static func requestedLine(_ row: ProjectCrossing, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let criterion = row.requestedCriterion else { return nil }
        let words = ProjectCrossings.Words(l10n)
        let name = criterionName(criterion, l10n: l10n) ?? words.moveCriterionGone
        return l10n.t(OrbitL10n.Projects.crossingLabelled,
                      ["label": .text(words.moveRequestedCriterionLabel), "value": .text(name)])
    }

    public static func withdrawnLine(_ row: ProjectCrossing, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let criterion = row.withdrawnCriterion, let name = criterionName(criterion, l10n: l10n) else { return nil }
        return l10n.t(OrbitL10n.Projects.crossingLabelled,
                      ["label": .text(ProjectCrossings.Words(l10n).moveWithdrawnCriterionLabel), "value": .text(name)])
    }

    /// A row already answered names its state; a waiting one names nothing.
    public static func stateLine(_ row: ProjectCrossing, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        ProjectCrossings.isAnswerable(row.state) ? nil : ProjectCrossings.label(row.state, l10n: l10n)
    }

    /// A row's state line in its batch: once every row went the same way the receipt says it, so
    /// only a batch still asking or answered both ways names each row's state.
    public static func stateLine(_ row: ProjectCrossing, in batch: CrossingBatch,
                                 l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch batch.verdict {
        case .approved?, .refused?: return nil
        case nil, .mixed?: return stateLine(row, l10n: l10n)
        }
    }

    /// The label over the quoted reasons: they are the agent's words, under a card Orbit wrote.
    public static func reasonsHead(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.crossingReasonsHead, ["count": .number(count)])
    }

    /// Each distinct reason given, once, quoted, in the order first given.
    public static func reasons(_ batch: CrossingBatch) -> [String] {
        var seen = Set<String>()
        return batch.rows.compactMap { row -> String? in
            guard let reason = row.reason?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !reason.isEmpty, seen.insert(reason).inserted else { return nil }
            return "“\(reason)”"
        }
    }

    public static var moveManyApproveConsequence: String { en.moveManyApproveConsequence }

    /// What approving does.
    public static func consequence(_ batch: CrossingBatch, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = Words(l10n)
        if batch.out { return batch.rows.count == 1 ? words.takeOutConsequence : words.takeOutManyConsequence }
        guard batch.kind == ProjectCrossings.moveKind else { return ProjectCrossings.Words(l10n).fileApproveConsequence }
        return batch.rows.count == 1 ? ProjectCrossings.Words(l10n).moveApproveConsequence
                                     : words.moveManyApproveConsequence
    }

    public static var recordedHead: String { en.recordedHead }

    /// The part after `Decision recorded · `, or the whole line for an answer at another end. Nil
    /// while live.
    /// `by`: the member who answered, nil when the reader did.
    public static func receiptVerdict(_ standing: Standing, l10n: OrbitL10n = OrbitL10n(.en), by: String? = nil) -> String? {
        switch standing {
        case .live: return nil
        case .recorded(let verdict, let at):
            // No time recorded: the untimed sentence, never a dangling "at ".
            guard let at else {
                switch verdict {
                case .approved: return l10n.decided(OrbitL10n.Projects.crossingApprovedByYouUntimed, OrbitL10n.Projects.crossingApprovedByMemberUntimed, by: by)
                case .refused: return l10n.decided(OrbitL10n.Projects.crossingRefusedByYouUntimed, OrbitL10n.Projects.crossingRefusedByMemberUntimed, by: by)
                case .mixed: return l10n.decided(OrbitL10n.Projects.crossingAnsweredByYouUntimed, OrbitL10n.Projects.crossingAnsweredByMemberUntimed, by: by)
                }
            }
            let time: [String: OrbitL10n.Argument] = ["time": .text(CriteriaDecisions.receiptClock(at))]
            switch verdict {
            case .approved: return l10n.decided(OrbitL10n.Projects.criteriaDecisionApprovedByYou, OrbitL10n.Projects.criteriaDecisionApprovedByMember, by: by, time)
            case .refused: return l10n.decided(OrbitL10n.Projects.criteriaDecisionRefusedByYou, OrbitL10n.Projects.criteriaDecisionRefusedByMember, by: by, time)
            case .mixed: return l10n.decided(OrbitL10n.Projects.crossingAnsweredByYou, OrbitL10n.Projects.crossingAnsweredByMember, by: by, time)
            }
        case .elsewhere(let verdict):
            switch verdict {
            case .approved: return l10n.t(OrbitL10n.Projects.crossingApprovedElsewhere)
            case .refused: return l10n.t(OrbitL10n.Projects.crossingRefusedElsewhere)
            case .mixed: return l10n.t(OrbitL10n.Projects.crossingAnsweredElsewhere)
            }
        }
    }

    /// The whole receipt line under an answered card.
    public static func receiptLine(_ standing: Standing, l10n: OrbitL10n = OrbitL10n(.en), by: String? = nil) -> String? {
        guard let verdict = receiptVerdict(standing, l10n: l10n, by: by) else { return nil }
        if case .elsewhere = standing { return verdict }
        return "\(Words(l10n).recordedHead) · \(verdict)"
    }

    /// The card's one line about answers the door refused.
    public static func refusalNote(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard count > 0 else { return nil }
        return l10n.t(OrbitL10n.Projects.crossingAnswersNotRecorded, ["count": .number(count)])
    }

    /// One decision POST body per row still waiting, each with its own crossing key.
    public static func requests(_ batch: CrossingBatch,
                                _ decision: ProjectCrossingDecision) -> [(row: ProjectCrossing, body: ProjectCrossingDecisionRequest)] {
        batch.pending.map { ($0, ProjectCrossings.request($0, decision)) }
    }
}
