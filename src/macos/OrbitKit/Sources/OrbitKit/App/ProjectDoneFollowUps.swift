import Foundation

/* ─────────────────────────────────────────────────────────────────────────────────────────────
   THE DONE CARD'S FOLLOW-UPS — THIS CLIENT'S HALF OF THE SECOND PART OF WEB'S `lib/projectDone.ts`
   ─────────────────────────────────────────────────────────────────────────────────────────────

   What the decided board (01-done-card-landing) and the follow-up boards
   (docs/mocks/project-done-followups/01–03) added to "Is this project done?" and the project page:

   - NO_BRANCH. Serving work that ran without a branch is its own
     reason — "Ran without a branch", a yellow gap — never "No code to land" and never "not on main".
   - FINDINGS BY CRITERION. What stands in the way (each unmet criterion, naming its open tasks with
     Open, and Move to a follow-up…; then the other refusals), apart from what Orbit cannot prove.
   - CRITERIA MET BY CONFIRMATION. Who confirmed it (the owner, the coordinator, an Agent check),
     when, what they said, and the Confirm sheet; a confirmation of an earlier wording is stale.

   Every word is one of `lib/projectDone.ts`'s named constants, word for word, and
   `ProjectDoneCopyParityTests` reads that file back against the ones below. Every derivation is
   held to the browser's own examples by `ProjectDoneFollowUpsTests`.
   ───────────────────────────────────────────────────────────────────────────────────────────── */

// MARK: - the wire

/// How a criterion is met (migration 0545): by the work filed under it, or by a confirmation.
public enum CriterionSatisfiedBy: String, Codable, Sendable {
    case tasks = "TASKS"
    case confirmation = "CONFIRMATION"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = CriterionSatisfiedBy(rawValue: raw) ?? .tasks
    }
}

/// One confirmation of a criterion met by confirmation (server `CriterionConfirmationView`).
public struct CriterionConfirmationView: Codable, Equatable, Sendable {
    /// `OWNER`, `COORDINATOR` or `AGENT_CHECK`.
    public let confirmerKind: String
    /// `PENDING`, `CONFIRMED` or `FAILED`.
    public let outcome: String
    public let revision: Int
    /// The coordinator conversation that confirmed, or the Agent check's run.
    public let sessionId: String?
    public let checkTaskId: String?
    public let note: String?
    public let attachmentIds: [String]
    public let at: String
    /// The criterion's wording and verification method at `revision`, kept with the confirmation;
    /// nil on an older row. What a stale row's What changed shows.
    public let criterionText: String?
    public let criterionVerificationMethod: String?
    /// Who confirmed it, for `OWNER`.
    public var decidedById: String? = nil

    public init(confirmerKind: String, outcome: String = "CONFIRMED", revision: Int = 1,
                sessionId: String? = nil, checkTaskId: String? = nil, note: String? = nil,
                attachmentIds: [String] = [], at: String, criterionText: String? = nil,
                criterionVerificationMethod: String? = nil) {
        self.confirmerKind = confirmerKind
        self.outcome = outcome
        self.revision = revision
        self.sessionId = sessionId
        self.checkTaskId = checkTaskId
        self.note = note
        self.attachmentIds = attachmentIds
        self.at = at
        self.criterionText = criterionText
        self.criterionVerificationMethod = criterionVerificationMethod
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        confirmerKind = try c.decodeIfPresent(String.self, forKey: .confirmerKind) ?? "OWNER"
        outcome = try c.decodeIfPresent(String.self, forKey: .outcome) ?? "CONFIRMED"
        revision = try c.decodeIfPresent(Int.self, forKey: .revision) ?? 0
        sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId)
        checkTaskId = try c.decodeIfPresent(String.self, forKey: .checkTaskId)
        note = try c.decodeIfPresent(String.self, forKey: .note)
        attachmentIds = (try? c.decodeIfPresent([String].self, forKey: .attachmentIds)) ?? []
        at = try c.decodeIfPresent(String.self, forKey: .at) ?? ""
        criterionText = try c.decodeIfPresent(String.self, forKey: .criterionText)
        criterionVerificationMethod = try c.decodeIfPresent(String.self, forKey: .criterionVerificationMethod)
        decidedById = try c.decodeIfPresent(String.self, forKey: .decidedById)
    }
}

/// Where one criterion met by confirmation stands (server `CriterionConfirmationStanding`).
public struct CriterionConfirmationStanding: Codable, Equatable, Sendable {
    /// `CONFIRMED`, `CHECK_FAILED`, `STALE` or `UNCONFIRMED`.
    public let state: String
    public let current: CriterionConfirmationView?
    public let stale: Bool
    public let checkRunning: CriterionConfirmationView?

    public init(state: String, current: CriterionConfirmationView? = nil, stale: Bool = false,
                checkRunning: CriterionConfirmationView? = nil) {
        self.state = state
        self.current = current
        self.stale = stale
        self.checkRunning = checkRunning
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        state = try c.decodeIfPresent(String.self, forKey: .state) ?? "UNCONFIRMED"
        current = try c.decodeIfPresent(CriterionConfirmationView.self, forKey: .current)
        stale = try c.decodeIfPresent(Bool.self, forKey: .stale) ?? false
        checkRunning = try c.decodeIfPresent(CriterionConfirmationView.self, forKey: .checkRunning)
    }
}

/// Board 02 I: the project a criterion was moved from, and when. Only the owner moves one.
public struct CriterionMovedFrom: Codable, Equatable, Sendable {
    public let fromProjectId: String
    public let fromProjectTitle: String
    public let movedAt: String
    public var movedByUserId: String? = nil

    public init(fromProjectId: String, fromProjectTitle: String, movedAt: String) {
        self.fromProjectId = fromProjectId
        self.fromProjectTitle = fromProjectTitle
        self.movedAt = movedAt
    }
}

/// Board 02 G: one criterion this project moved out to a follow-up.
public struct CriterionMovedOut: Codable, Equatable, Sendable, Identifiable {
    public let criterionKey: String
    public let definitionId: String
    /// Its number on this project's cards when it moved; nil on an older record.
    public let ordinal: Int?
    public let text: String
    public let toProjectId: String
    public let toProjectTitle: String
    public let movedAt: String
    public var movedByUserId: String? = nil

    public var id: String { definitionId }

    public init(criterionKey: String, definitionId: String, ordinal: Int?, text: String,
                toProjectId: String, toProjectTitle: String, movedAt: String) {
        self.criterionKey = criterionKey
        self.definitionId = definitionId
        self.ordinal = ordinal
        self.text = text
        self.toProjectId = toProjectId
        self.toProjectTitle = toProjectTitle
        self.movedAt = movedAt
    }
}

/// `POST /projects/:id/criteria/:criterionKey/move`: exactly one destination.
public struct MoveCriterionBody: Encodable, Equatable, Sendable {
    public struct NewProject: Encodable, Equatable, Sendable {
        public let title: String
        public let goal: String?
    }
    public let toProjectId: String?
    public let newProject: NewProject?

    public static func existing(_ projectID: String) -> MoveCriterionBody {
        MoveCriterionBody(toProjectId: projectID, newProject: nil)
    }

    public static func new(title: String, goal: String?) -> MoveCriterionBody {
        MoveCriterionBody(toProjectId: nil, newProject: NewProject(title: title, goal: goal))
    }
}

/// What a move answers: where the criterion went and what went with it.
public struct MoveCriterionResult: Codable, Equatable, Sendable {
    public let fromProjectId: String
    public let toProjectId: String
    public let createdProject: Bool
    public let criterionKey: String
    public let movedTaskIds: [String]
    public let keptTaskIds: [String]
}

/// `POST /projects/:id/criteria/:criterionId/confirmations` — the owner's Confirm sheet.
public struct ConfirmCriterionBody: Encodable, Equatable, Sendable {
    public let note: String?
    public let revision: Int?
    public let attachmentIds: [String]?

    public init(note: String?, revision: Int?, attachmentIds: [String]?) {
        let trimmed = note?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.note = trimmed?.isEmpty == false ? trimmed : nil
        self.revision = revision
        self.attachmentIds = attachmentIds?.isEmpty == false ? attachmentIds : nil
    }
}

// MARK: - the words

public extension ProjectDone.Words {
    // The follow-up details (boards 02 G/I, 03 Confirm sheet and stale row).
    func movedOutLead(_ ordinal: Int?) -> String {
        guard let ordinal, ordinal > 0 else { return t(OrbitL10n.Projects.criteriaMovedOutUnnumbered) }
        return t(OrbitL10n.Projects.criteriaMovedOutCriterion, ["n": .text(String(ordinal))])
    }
    var movedFrom: String { t(OrbitL10n.Projects.criteriaMovedFrom) }
    var movedByYou: String { t(OrbitL10n.Projects.criteriaMovedByYou) }
    var confirmSheetScreenshot: String { t(OrbitL10n.Projects.confirmSheetScreenshot) }
    var confirmSheetAttach: String { t(OrbitL10n.Projects.confirmSheetAttach) }
    var confirmSheetDrop: String { t(OrbitL10n.Projects.confirmSheetDrop) }
    var confirmSheetNotAnImage: String { t(OrbitL10n.Projects.confirmSheetNotAnImage) }
    var confirmSheetUploading: String { t(OrbitL10n.Projects.confirmSheetUploading) }
    var confirmSheetRemove: String { t(OrbitL10n.Projects.confirmSheetRemove) }
    var confirmSheetNotUploaded: String { t(OrbitL10n.Projects.confirmSheetNotUploaded) }
    func screenshots(_ count: Int) -> String { t(OrbitL10n.Projects.criteriaScreenshots, ["count": .number(count)]) }
    var criterionWhatChanged: String { t(OrbitL10n.Projects.criteriaWhatChanged) }
    var criterionHideChanges: String { t(OrbitL10n.Projects.criteriaHideChanges) }
    func criterionWordingConfirmed(_ revision: Int) -> String {
        t(OrbitL10n.Projects.criteriaWordingConfirmed, ["r": .text(String(revision))])
    }
    func criterionWordingNow(_ revision: Int) -> String {
        t(OrbitL10n.Projects.criteriaWordingNow, ["r": .text(String(revision))])
    }
    var criterionWordingNotKept: String { t(OrbitL10n.Projects.criteriaWordingNotKept) }

    // The done card's findings, grouped by criterion with the unmet ones first (decided board ③ B–D).
    func standsInWay(_ count: Int) -> String { t(OrbitL10n.Projects.doneCardStandsInWay, ["count": .number(count)]) }
    func findingsHeading(_ count: Int) -> String {
        t(OrbitL10n.Projects.doneCardFindingsHeading, ["count": .number(count)])
    }
    func checkUnmetOpenTasks(_ n: Int, count: Int) -> String {
        t(OrbitL10n.Projects.doneCheckUnmetOpenTasks, ["n": .text(String(n)), "count": .number(count)])
    }
    func checkUnmetNoTask(_ n: Int) -> String { t(OrbitL10n.Projects.doneCheckUnmetNoTask, ["n": .text(String(n))]) }
    func checkUnmetUnconfirmed(_ n: Int) -> String {
        t(OrbitL10n.Projects.doneCheckUnmetUnconfirmed, ["n": .text(String(n))])
    }
    func checkNoBranch(_ n: Int, tasks: String, main: String) -> String {
        t(OrbitL10n.Projects.doneCheckNoBranch, ["n": .text(String(n)), "tasks": .text(tasks), "main": .text(main)])
    }
    func tasksCount(_ count: Int) -> String { t(OrbitL10n.Projects.doneCheckTasksCount, ["count": .number(count)]) }
    func checkOnProjectBranch(_ n: Int, main: String) -> String {
        t(OrbitL10n.Projects.doneCheckOnProjectBranch, ["n": .text(String(n)), "main": .text(main)])
    }
    func checkInFlight(_ n: Int, main: String) -> String {
        t(OrbitL10n.Projects.doneCheckInFlight, ["n": .text(String(n)), "main": .text(main)])
    }
    func checkNothingToLand(_ n: Int) -> String { t(OrbitL10n.Projects.doneCheckNothingToLand, ["n": .text(String(n))]) }
    func checkCodeless(_ n: Int) -> String { t(OrbitL10n.Projects.doneCheckCodeless, ["n": .text(String(n))]) }
    var cardOpen: String { t(OrbitL10n.Projects.doneCardOpen) }
    var moveToFollowUp: String { t(OrbitL10n.Projects.doneCardMoveToFollowUp) }
    func moveHint(_ n: Int) -> String { t(OrbitL10n.Projects.doneCardMoveHint, ["n": .text(String(n))]) }
    func anywayKeeps(_ criteria: String) -> String {
        t(OrbitL10n.Projects.doneCardAnywayKeeps, ["criteria": .text(criteria)])
    }
    func cardWaitConfirmation(_ n: Int) -> String {
        t(OrbitL10n.Projects.doneCardWaitConfirmation, ["n": .text(String(n))])
    }
    var landingRanWithoutBranch: String { t(OrbitL10n.Projects.doneLandingRanWithoutBranch) }
    var landingNoCodeToLand: String { t(OrbitL10n.Projects.doneLandingNoCodeToLand) }

    // A criterion met by confirmation (board 03).
    var criterionMetBy: String { t(OrbitL10n.Projects.criteriaMetBy) }
    var criterionMetByTasks: String { t(OrbitL10n.Projects.criteriaMetByTasks) }
    var criterionMetByConfirmation: String { t(OrbitL10n.Projects.criteriaMetByConfirmation) }
    var criterionModeTasks: String { t(OrbitL10n.Projects.criteriaModeTasks) }
    var criterionModeTasksHint: String { t(OrbitL10n.Projects.criteriaModeTasksHint) }
    var criterionModeConfirmation: String { t(OrbitL10n.Projects.criteriaModeConfirmation) }
    var criterionModeConfirmationHint: String { t(OrbitL10n.Projects.criteriaModeConfirmationHint) }
    var criterionModeNotChanged: String { t(OrbitL10n.Projects.criteriaModeNotChanged) }
    var criterionConfirmedByCoordinator: String { t(OrbitL10n.Projects.criteriaConfirmedByCoordinator) }
    var criterionCheckPassed: String { t(OrbitL10n.Projects.criteriaCheckPassed) }
    var criterionCheckFailed: String { t(OrbitL10n.Projects.criteriaCheckFailed) }
    var criterionCheckRunning: String { t(OrbitL10n.Projects.criteriaCheckRunning) }
    var criterionStale: String { t(OrbitL10n.Projects.criteriaStale) }
    func criterionStaleDetail(who: String, revision: Int, date: String) -> String {
        t(OrbitL10n.Projects.criteriaStaleDetail, ["who": .text(who), "r": .text(String(revision)), "date": .text(date)])
    }
    var criterionWaitsConfirmation: String { t(OrbitL10n.Projects.criteriaWaitsConfirmation) }
    func criterionCheckStarted(_ ago: String) -> String { t(OrbitL10n.Projects.criteriaCheckStarted, ["ago": .text(ago)]) }
    func criterionPassNote(_ note: String) -> String { t(OrbitL10n.Projects.criteriaPassNote, ["note": .text(note)]) }
    func criterionFailNote(_ note: String) -> String { t(OrbitL10n.Projects.criteriaFailNote, ["note": .text(note)]) }
    var criterionWhoYou: String { t(OrbitL10n.Projects.criteriaWhoYou) }
    var criterionWhoCoordinator: String { t(OrbitL10n.Projects.criteriaWhoCoordinator) }
    var criterionWhoCheck: String { t(OrbitL10n.Projects.criteriaWhoCheck) }
    var checkItsWork: String { t(OrbitL10n.Projects.doneCheckItsWork) }
    var criterionWithdraw: String { t(OrbitL10n.Projects.criteriaWithdraw) }
    var criterionViewRun: String { t(OrbitL10n.Projects.criteriaViewRun) }
    var criterionOpenConversation: String { t(OrbitL10n.Projects.criteriaOpenConversation) }
    var criterionConfirm: String { t(OrbitL10n.Projects.criteriaConfirm) }
    var criterionConfirmAgain: String { t(OrbitL10n.Projects.criteriaConfirmAgain) }
    var criterionRunCheck: String { t(OrbitL10n.Projects.criteriaRunCheck) }
    var criterionRunCheckAgain: String { t(OrbitL10n.Projects.criteriaRunCheckAgain) }
    var criterionActionFailed: String { t(OrbitL10n.Projects.criteriaActionFailed) }
    func confirmSheetTitle(_ n: Int) -> String { t(OrbitL10n.Projects.confirmSheetTitle, ["n": .text(String(n))]) }
    var confirmSheetHowChecked: String { t(OrbitL10n.Projects.confirmSheetHowChecked) }
    var confirmSheetWhatChecked: String { t(OrbitL10n.Projects.confirmSheetWhatChecked) }
    var confirmSheetOptional: String { t(OrbitL10n.Projects.confirmSheetOptional) }
    var confirmSheetPlaceholder: String { t(OrbitL10n.Projects.confirmSheetPlaceholder) }
    var confirmSheetFootnote: String { t(OrbitL10n.Projects.confirmSheetFootnote) }
    var confirmSheetConfirm: String { t(OrbitL10n.Common.confirm) }
    var confirmSheetCancel: String { t(OrbitL10n.Common.cancel) }
    var confirmSheetNotRecorded: String { t(OrbitL10n.Projects.confirmSheetNotRecorded) }
    var rowMet: String { t(OrbitL10n.Projects.doneRowMet) }
    var rowNotMet: String { t(OrbitL10n.Projects.doneRowNotMet) }
    var rowByCoordinator: String { t(OrbitL10n.Projects.doneRowByCoordinator) }
    var rowCheckPass: String { t(OrbitL10n.Projects.doneRowCheckPass) }
    var rowCheckFailed: String { t(OrbitL10n.Projects.doneRowCheckFailed) }
    var rowWaits: String { t(OrbitL10n.Projects.doneRowWaits) }
    var rowStale: String { t(OrbitL10n.Projects.doneRowStale) }
    var rowChecking: String { t(OrbitL10n.Projects.doneRowChecking) }
    var rowConfirmedByCoordinator: String { t(OrbitL10n.Projects.doneRowConfirmedByCoordinator) }
    var rowConfirmedByCheck: String { t(OrbitL10n.Projects.doneRowConfirmedByCheck) }
    func acceptanceStanding(total: Int, confirmed: Int) -> String {
        t(OrbitL10n.Projects.acceptStandingMixed, ["n": .text(String(total)), "a": .text(String(total - confirmed)),
                                                   "b": .text(String(confirmed))])
    }
    var acceptanceNoteMixed: String { t(OrbitL10n.Projects.acceptNoteMixed) }

    // Move to a follow-up… (board 02 ⑥): one sheet, two steps.
    var moveTitle: String { t(OrbitL10n.Projects.criteriaMoveTitle) }
    var moveMoves: String { t(OrbitL10n.Projects.criteriaMoveMoves) }
    func moveTasksPhrase(_ count: Int) -> String { t(OrbitL10n.Projects.criteriaMoveOpenTasks, ["count": .number(count)]) }
    var moveStays: String { t(OrbitL10n.Projects.criteriaMoveStays) }
    var moveTo: String { t(OrbitL10n.Projects.criteriaMoveTo) }
    var moveNewProject: String { t(OrbitL10n.Projects.criteriaMoveNewProject) }
    var moveExistingProject: String { t(OrbitL10n.Projects.criteriaMoveExistingProject) }
    var moveNewHint: String { t(OrbitL10n.Projects.criteriaMoveNewHint) }
    var moveSearch: String { t(OrbitL10n.Projects.criteriaMoveSearch) }
    var moveOpenOnly: String { t(OrbitL10n.Projects.criteriaMoveOpenOnly) }
    func moveProjectTasks(_ n: Int) -> String { t(OrbitL10n.Projects.criteriaMoveProjectTasks, ["n": .text(String(n))]) }
    var moveNoOpenProjects: String { t(OrbitL10n.Projects.criteriaMoveNoOpenProjects) }
    var moveNext: String { t(OrbitL10n.Projects.criteriaMoveNext) }
    var moveCancel: String { t(OrbitL10n.Common.cancel) }
    var moveBack: String { t(OrbitL10n.Common.back) }
    var moveConfirmRecord: String { t(OrbitL10n.Projects.criteriaMoveConfirmRecord) }
    var moveNotMoved: String { t(OrbitL10n.Projects.criteriaMoveNotMoved) }
}

public extension ProjectDone {
    // The English words, as the callers that draw no language and the tests read them.
    static var movedFrom: String { en.movedFrom }
    static var movedByYou: String { en.movedByYou }
    static var confirmSheetScreenshot: String { en.confirmSheetScreenshot }
    static var confirmSheetAttach: String { en.confirmSheetAttach }
    static var confirmSheetDrop: String { en.confirmSheetDrop }
    static var confirmSheetNotAnImage: String { en.confirmSheetNotAnImage }
    static var confirmSheetUploading: String { en.confirmSheetUploading }
    static var confirmSheetRemove: String { en.confirmSheetRemove }
    static var confirmSheetNotUploaded: String { en.confirmSheetNotUploaded }
    static var criterionWhatChanged: String { en.criterionWhatChanged }
    static var criterionHideChanges: String { en.criterionHideChanges }
    static var criterionWordingNotKept: String { en.criterionWordingNotKept }
    static var cardOpen: String { en.cardOpen }
    static var moveToFollowUp: String { en.moveToFollowUp }
    static var landingRanWithoutBranch: String { en.landingRanWithoutBranch }
    static var landingNoCodeToLand: String { en.landingNoCodeToLand }
    static var criterionMetBy: String { en.criterionMetBy }
    static var criterionMetByTasks: String { en.criterionMetByTasks }
    static var criterionMetByConfirmation: String { en.criterionMetByConfirmation }
    static var criterionModeTasks: String { en.criterionModeTasks }
    static var criterionModeTasksHint: String { en.criterionModeTasksHint }
    static var criterionModeConfirmation: String { en.criterionModeConfirmation }
    static var criterionModeConfirmationHint: String { en.criterionModeConfirmationHint }
    static var criterionModeNotChanged: String { en.criterionModeNotChanged }
    static var checkItsWork: String { en.checkItsWork }
    static var criterionWithdraw: String { en.criterionWithdraw }
    static var criterionViewRun: String { en.criterionViewRun }
    static var criterionOpenConversation: String { en.criterionOpenConversation }
    static var criterionActionFailed: String { en.criterionActionFailed }
    static var confirmSheetHowChecked: String { en.confirmSheetHowChecked }
    static var confirmSheetWhatChecked: String { en.confirmSheetWhatChecked }
    static var confirmSheetOptional: String { en.confirmSheetOptional }
    static var confirmSheetPlaceholder: String { en.confirmSheetPlaceholder }
    static var confirmSheetFootnote: String { en.confirmSheetFootnote }
    static var confirmSheetConfirm: String { en.confirmSheetConfirm }
    static var confirmSheetCancel: String { en.confirmSheetCancel }
    static var confirmSheetNotRecorded: String { en.confirmSheetNotRecorded }
    static var acceptanceNoteMixed: String { en.acceptanceNoteMixed }
    static var moveTitle: String { en.moveTitle }
    static var moveMoves: String { en.moveMoves }
    static var moveStays: String { en.moveStays }
    static var moveTo: String { en.moveTo }
    static var moveNewProject: String { en.moveNewProject }
    static var moveExistingProject: String { en.moveExistingProject }
    static var moveNewHint: String { en.moveNewHint }
    static var moveSearch: String { en.moveSearch }
    static var moveOpenOnly: String { en.moveOpenOnly }
    static var moveNoOpenProjects: String { en.moveNoOpenProjects }
    static var moveNext: String { en.moveNext }
    static var moveCancel: String { en.moveCancel }
    static var moveBack: String { en.moveBack }
    static var moveConfirmRecord: String { en.moveConfirmRecord }
    static var moveNotMoved: String { en.moveNotMoved }
}

// MARK: - the derivations

public extension ProjectDone {
    /// `movedOutLead` — "Criterion 4 moved to", the words before the destination's name.
    static func movedOutLead(_ moved: CriterionMovedOut, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        Words(l10n).movedOutLead(moved.ordinal)
    }

    /// `movedByLine` — "by you · Nov 11, 19:40" (or with the date only), the words after the name.
    static func movedByLine(_ movedAt: String, withTime: Bool = true, timeZone: TimeZone = .current,
                            l10n: OrbitL10n = OrbitL10n(.en), movedByUserId: String? = nil,
                            reader: TeamAccounts.Reader? = nil) -> String {
        let when = withTime ? dateTime(movedAt, timeZone: timeZone, l10n: l10n)
            : date(movedAt, timeZone: timeZone, l10n: l10n)
        let by = l10n.decided(OrbitL10n.Projects.criteriaMovedByYou, OrbitL10n.Projects.criteriaMovedByMember,
                              by: reader?.decidedBy(movedByUserId, l10n: l10n))
        return when.map { "\(by) · \($0)" } ?? by
    }

    /// `screenshotCount` — "1 screenshot", "2 screenshots", or nil for none.
    static func screenshotCount(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        count > 0 ? Words(l10n).screenshots(count) : nil
    }

    /// `criteriaPhrase` — "criterion 4", "criteria 3 and 4", "criteria 2, 3 and 4".
    static func criteriaPhrase(_ ordinals: [Int], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard ordinals.count > 1, let last = ordinals.last else {
            return l10n.t(OrbitL10n.Projects.donePhraseOne, ["n": .text(String(ordinals.first ?? 0))])
        }
        return l10n.t(OrbitL10n.Projects.donePhraseMany,
                      ["head": .text(listed(ordinals.dropLast(), l10n)), "last": .text(String(last))])
    }

    private static func listed(_ ordinals: ArraySlice<Int>, _ l10n: OrbitL10n) -> String {
        ordinals.map(String.init).joined(separator: l10n.t(OrbitL10n.Sessions.ownerRequestListSeparator))
    }

    /// How many criteria met by confirmation are not met yet — the tally's "2 wait for confirmation".
    static func waitingConfirmation(_ derivedDone: ProjectDerivedDone?) -> Int {
        (derivedDone?.criteria ?? []).filter { $0.satisfiedBy == .confirmation && !$0.satisfied }.count
    }

    /// The card's tally for a subject: its counts, and what waits for a confirmation.
    static func cardTally(_ subject: ProjectDoneSubject, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        cardTally(subject.counts, main: subject.main, waitingConfirmation: waitingConfirmation(subject.derivedDone),
                  l10n: l10n)
    }

    /// `doneCriterionRowState`: one criterion's state on the done card's rows — met or not, then,
    /// for a criterion met by confirmation, who confirmed it, or, for one met by its tasks in a
    /// project that reads landing, where its work is. An unmet criterion is "not met" and nothing
    /// more. `warn` is the yellow gap.
    static func criterionRowState(_ criterion: ProjectDoneCriterion,
                                  main: String = RunSettings.defaultMainBranch,
                                  l10n: OrbitL10n = OrbitL10n(.en),
                                  reader: TeamAccounts.Reader? = nil) -> (text: String, warn: Bool) {
        let words = Words(l10n)
        let met = criterion.satisfied ? words.rowMet : words.rowNotMet
        if criterion.satisfiedBy == .confirmation {
            let standing = criterion.confirmation
            if criterion.satisfied {
                let kind = standing?.current?.confirmerKind
                let by = kind == "COORDINATOR" ? words.rowByCoordinator
                    : kind == "AGENT_CHECK" ? words.rowCheckPass
                    : l10n.decided(OrbitL10n.Projects.doneRowByYou, OrbitL10n.Projects.doneRowByMember,
                                   by: reader?.decidedBy(standing?.current?.decidedById, l10n: l10n))
                return ("\(met) · \(by)", false)
            }
            let why = standing?.checkRunning != nil ? words.rowChecking
                : standing?.state == "CHECK_FAILED" ? words.rowCheckFailed
                : standing?.state == "STALE" ? words.rowStale : words.rowWaits
            return ("\(met) · \(why)", standing?.state == "STALE")
        }
        if !criterion.satisfied { return (met, false) }
        return ("\(met) · \(landingReasonLabel(criterion.landingReason, main: main, l10n: l10n))",
                criterion.landingReason == .noBranch
                    || criterion.landingReason == .onProjectBranch
                    || criterion.landingReason == .noReceipt)
    }

    /// `confirmationLine` — the line under a confirmed criterion's row: who confirmed it, when, what
    /// they said, and how many screenshots.
    static func confirmationLine(_ view: CriterionConfirmationView?, timeZone: TimeZone = .current,
                                 l10n: OrbitL10n = OrbitL10n(.en), reader: TeamAccounts.Reader? = nil) -> String? {
        guard let view else { return nil }
        let words = Words(l10n)
        let who = view.confirmerKind == "COORDINATOR" ? words.rowConfirmedByCoordinator
            : view.confirmerKind == "AGENT_CHECK" ? words.rowConfirmedByCheck
            : l10n.decided(OrbitL10n.Projects.doneRowConfirmedByYou, OrbitL10n.Projects.doneRowConfirmedByMember,
                           by: reader?.decidedBy(view.decidedById, l10n: l10n))
        return [who, date(view.at, timeZone: timeZone, l10n: l10n), view.note.map { "“\($0)”" },
                screenshotCount(view.attachmentIds.count, l10n: l10n)]
            .compactMap { $0 }.joined(separator: " · ")
    }

    /// What the check found, grouped the way the decided board ③ draws it: everything that stands
    /// in the way — the unmet criteria by ordinal, then the other refusals — and apart from it what
    /// Orbit cannot prove about where work landed.
    struct Findings: Equatable, Sendable {
        public let unmet: [ProjectDoneFinding]
        public let otherRefusals: [ProjectDoneFinding]
        public let warnings: [ProjectDoneFinding]

        public init(_ findings: [ProjectDoneFinding]) {
            unmet = findings.filter { $0.code == "DONE_CRITERION_UNSATISFIED" }
                .sorted { ($0.criterion?.ordinal ?? 0) < ($1.criterion?.ordinal ?? 0) }
            // A finding from an older server says no severity: every code but the unlanded one refuses.
            otherRefusals = findings.filter {
                $0.code != "DONE_CRITERION_UNSATISFIED"
                    && ($0.severity == "REFUSE" || ($0.severity == nil && $0.code != "DONE_CRITERION_UNLANDED"))
            }
            warnings = findings.filter {
                $0.severity == "WARN" || ($0.severity == nil && $0.code == "DONE_CRITERION_UNLANDED")
            }
        }

        public var blocking: [ProjectDoneFinding] { unmet + otherRefusals }

        /// "1 thing stands in the way", "2 things stand in the way"; nil when nothing does.
        public var blockingHeading: String? { blockingHeading(OrbitL10n(.en)) }
        public func blockingHeading(_ l10n: OrbitL10n) -> String? {
            blocking.isEmpty ? nil : Words(l10n).standsInWay(blocking.count)
        }

        /// "Orbit can’t prove 1 thing", "Orbit can’t prove 2 things"; nil when there is nothing.
        public var warningsHeading: String? { warningsHeading(OrbitL10n(.en)) }
        public func warningsHeading(_ l10n: OrbitL10n) -> String? {
            warnings.isEmpty ? nil : Words(l10n).findingsHeading(warnings.count)
        }

        /// Whether any warning is ON_PROJECT_BRANCH (commits staged on project branch, not on main yet).
        public var hasOnProjectBranchWarnings: Bool {
            warnings.contains { $0.code == "DONE_CRITERION_UNLANDED" && $0.reason == .onProjectBranch }
        }

        /// Collapse 2+ ON_PROJECT_BRANCH warnings into one summary line while preserving other warnings.
        public func summarizedWarningLines(main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
            let onBranch = warnings.filter { $0.code == "DONE_CRITERION_UNLANDED" && $0.reason == .onProjectBranch }
            let others = warnings.filter { !($0.code == "DONE_CRITERION_UNLANDED" && $0.reason == .onProjectBranch) }
            var lines: [String] = []
            if onBranch.count >= 2 {
                let ordinals = onBranch.compactMap { $0.criterion?.ordinal }.filter { $0 > 0 }
                lines.append(Words(l10n).checkOnProjectBranchGroup(
                    ProjectDone.criteriaRangePhrase(ordinals, l10n: l10n), main: main))
            } else {
                for finding in onBranch { lines.append(finding.line(main: main, l10n: l10n)) }
            }
            for finding in others { lines.append(finding.line(main: main, l10n: l10n)) }
            return lines
        }

        /// What pressing anyway keeps: the unmet criteria by number, or the gaps in general.
        public var explanation: String { explanation(OrbitL10n(.en)) }
        public func explanation(_ l10n: OrbitL10n) -> String {
            let words = Words(l10n)
            return unmet.isEmpty ? words.findingsAccepted
                : words.anywayKeeps(ProjectDone.criteriaPhrase(unmet.map { $0.criterion?.ordinal ?? 0 }, l10n: l10n))
        }
    }

    /// Capitalized range phrase for grouped warnings: "Criteria 1–5", "Criteria 1 and 3".
    static func criteriaRangePhrase(_ ordinals: [Int], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let sorted = Array(Set(ordinals.filter { $0 > 0 })).sorted()
        guard let first = sorted.first, let last = sorted.last else { return l10n.t(OrbitL10n.Projects.donePhraseNone) }
        if sorted.count == 1 { return l10n.t(OrbitL10n.Projects.donePhraseCapitalOne, ["n": .text(String(first))]) }
        let contiguous = zip(sorted, sorted.dropFirst()).allSatisfy { $0.1 == $0.0 + 1 }
        if contiguous && sorted.count >= 3 {
            return l10n.t(OrbitL10n.Projects.donePhraseCapitalRange,
                          ["first": .text(String(first)), "last": .text(String(last))])
        }
        return l10n.t(OrbitL10n.Projects.donePhraseCapitalMany,
                      ["head": .text(listed(sorted.dropLast(), l10n)), "last": .text(String(last))])
    }

    /// Whether a finding is about a criterion met by confirmation — its line then says it waits for
    /// one, not that no task serves it.
    static func confirmationMode(_ finding: ProjectDoneFinding, subject: ProjectDoneSubject) -> Bool {
        guard let key = finding.criterion?.key, let item = subject.criterion(key) else { return false }
        return subject.derivedDone?.criteria.first { $0.definitionId == item.id }?.satisfiedBy == .confirmation
    }

    /// "takes criterion 4 and its open tasks out of this project".
    static func moveHint(_ ordinal: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        Words(l10n).moveHint(ordinal)
    }

    /// The Confirm sheet's title: "Confirm criterion 6".
    static func confirmSheetTitle(_ ordinal: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        Words(l10n).confirmSheetTitle(ordinal)
    }

    /// The press on an unmet criterion met by confirmation: Confirm again… on a stale one.
    static func confirmLabel(_ standing: CriterionConfirmationStanding?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        standing?.state == "STALE" ? Words(l10n).criterionConfirmAgain : Words(l10n).criterionConfirm
    }

    // MARK: the acceptance criteria's confirmation rows (board 03 ⑤)

    /// One criterion met by confirmation, as the project page's row says it: the state sentence,
    /// the instant beside it, the line under it, and which presses it offers.
    struct ConfirmationRow: Equatable, Sendable {
        public let sentence: String
        public let met: Bool
        public let stale: Bool
        public let failed: Bool
        public let running: Bool
        /// "Nov 11, 10:42", or "started 2m ago" for a running check.
        public let when: String?
        /// The quoted note, PASS — / FAIL — the check's verdict, or the stale detail.
        public let note: String?
        /// The Agent check's run, or the coordinator's conversation, the row opens.
        public let viewRun: String?
        public let openConversation: String?
        /// The confirmation of an earlier wording, when stale: What changed compares it.
        public let staleConfirmation: CriterionConfirmationView?
        public let screenshots: [String]
    }

    static func confirmationRow(_ standing: CriterionConfirmationStanding?, now: Date = Date(),
                                timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en),
                                reader: TeamAccounts.Reader? = nil) -> ConfirmationRow {
        let words = Words(l10n)
        let current = standing?.current
        let name = reader?.decidedBy(current?.decidedById, l10n: l10n)
        let running = standing?.checkRunning
        let state = standing?.state ?? "UNCONFIRMED"
        var sentence: String
        var met = false
        var note: String?
        if state == "CONFIRMED", let current {
            sentence = current.confirmerKind == "COORDINATOR" ? words.criterionConfirmedByCoordinator
                : current.confirmerKind == "AGENT_CHECK" ? words.criterionCheckPassed
                : l10n.decided(OrbitL10n.Projects.criteriaConfirmedByYou, OrbitL10n.Projects.criteriaConfirmedByMember, by: name)
            met = true
            if let said = current.note {
                note = current.confirmerKind == "AGENT_CHECK" ? words.criterionPassNote(said) : "“\(said)”"
            }
        } else if state == "CHECK_FAILED", let current {
            sentence = words.criterionCheckFailed
            note = current.note.map { words.criterionFailNote($0) }
        } else if state == "STALE", let current {
            sentence = words.criterionStale
            let who = current.confirmerKind == "OWNER"
                ? name.map { $0.prefix(1).uppercased() + $0.dropFirst() } ?? words.criterionWhoYou
                : current.confirmerKind == "COORDINATOR" ? words.criterionWhoCoordinator : words.criterionWhoCheck
            note = words.criterionStaleDetail(who: who, revision: current.revision,
                                              date: date(current.at, timeZone: timeZone, l10n: l10n) ?? "")
        } else {
            sentence = running != nil ? words.criterionCheckRunning : words.criterionWaitsConfirmation
        }
        let shown = running != nil && state != "CONFIRMED" ? running : current
        let when: String?
        if let shown, let running, shown == running {
            when = words.criterionCheckStarted(RelativeTime.ago(running.at, now: now).map(l10n.agoWords) ?? "")
        } else {
            when = shown.flatMap { dateTime($0.at, timeZone: timeZone, l10n: l10n) }
        }
        return ConfirmationRow(
            sentence: sentence, met: met, stale: state == "STALE", failed: state == "CHECK_FAILED",
            running: running != nil, when: when, note: note,
            viewRun: shown?.confirmerKind == "AGENT_CHECK" ? shown?.sessionId : nil,
            openConversation: shown?.confirmerKind == "COORDINATOR" ? shown?.sessionId : nil,
            staleConfirmation: state == "STALE" ? current : nil,
            screenshots: current?.attachmentIds ?? [])
    }

    /// The press that starts an Agent check: again, after a failed one.
    static func runCheckLabel(_ standing: CriterionConfirmationStanding?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        standing?.state == "CHECK_FAILED" ? Words(l10n).criterionRunCheckAgain : Words(l10n).criterionRunCheck
    }

    /// The acceptance criteria's standing line when some are met by confirmation.
    static func acceptanceStanding(total: Int, confirmed: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        Words(l10n).acceptanceStanding(total: total, confirmed: confirmed)
    }

    /// "Met by: its tasks" — the mode menu's label.
    static func metByLabel(_ mode: CriterionSatisfiedBy, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = Words(l10n)
        return "\(words.criterionMetBy): \(mode == .confirmation ? words.criterionMetByConfirmation : words.criterionMetByTasks)"
    }

    /// "Confirmed · revision 2" / "Now · revision 3": the two sides of What changed.
    static func criterionWordingConfirmed(_ revision: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        Words(l10n).criterionWordingConfirmed(revision)
    }
    static func criterionWordingNow(_ revision: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        Words(l10n).criterionWordingNow(revision)
    }

    // MARK: Move to a follow-up…

    /// "and its 1 open task", "and its 3 open tasks".
    static func moveTasksPhrase(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        Words(l10n).moveTasksPhrase(count)
    }

    /// "12 tasks" — an existing project's row in the picker.
    static func moveProjectTasks(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        Words(l10n).moveProjectTasks(count)
    }

    /// The follow-up a new project is called by default: "<title> · follow-up".
    static func moveFollowUpTitle(_ title: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.criteriaMoveFollowUpTitle, ["title": .text(title)])
    }

    static func moveFollowUpGoal(_ title: String, ordinal: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.criteriaMoveFollowUpGoal, ["title": .text(title), "n": .text(String(ordinal))])
    }

    /// "This project keeps 3 criteria, all met." — under Moves; and the confirm step's own line.
    static func moveKeepsLine(_ keeps: Int, allMet: Bool, confirming: Bool = false,
                              l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let key = allMet
            ? (confirming ? OrbitL10n.Projects.criteriaMoveConfirmThisAllMet : OrbitL10n.Projects.criteriaMoveKeepsAllMet)
            : OrbitL10n.Projects.criteriaMoveKeeps
        return l10n.t(key, ["n": .text(String(keeps))])
    }

    static func moveConfirmTitle(_ ordinal: Int, project: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.criteriaMoveConfirmTitle, ["n": .text(String(ordinal)), "project": .text(project)])
    }

    /// What the destination becomes: "<project> is created, not started, and gets criterion 4 and
    /// its 1 open task."
    static func moveConfirmDestination(_ project: String, ordinal: Int, openTasks: Int, newProject: Bool,
                                       l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(newProject ? OrbitL10n.Projects.criteriaMoveConfirmNew : OrbitL10n.Projects.criteriaMoveConfirmExisting,
               ["project": .text(project), "n": .text(String(ordinal)), "count": .number(max(0, openTasks))])
    }

    static func moveConfirmAction(_ ordinal: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.criteriaMoveConfirmAction, ["n": .text(String(ordinal))])
    }
}

/// The fields of a project document the follow-ups read — the criteria moved out —
/// decoded off the same document as whichever read carries them (the project page's, the
/// coordinator conversation's). A shape this build cannot read is none of them.
public struct ProjectDoneFollowUpFields: Decodable, Equatable, Sendable {
    public let criteriaMovedOut: [CriterionMovedOut]

    public init(criteriaMovedOut: [CriterionMovedOut] = []) {
        self.criteriaMovedOut = criteriaMovedOut
    }

    private enum CodingKeys: String, CodingKey {
        case criteriaMovedOut
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        criteriaMovedOut = ((try? c.decodeIfPresent([CriterionMovedOut].self, forKey: .criteriaMovedOut)) ?? nil) ?? []
    }

    /// Put back on an encoded document, so a round trip keeps them.
    func encode(into encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if !criteriaMovedOut.isEmpty { try c.encode(criteriaMovedOut, forKey: .criteriaMovedOut) }
    }
}

/// `PATCH /projects/:id` restating the criteria with one criterion's mode changed — the browser's
/// `CriterionModeMenu` write.
public struct CriteriaModeBody: Encodable, Equatable, Sendable {
    public struct Item: Encodable, Equatable, Sendable {
        public let id: String
        public let text: String
        public let verificationMethod: String
        public let completionCriterionOverrideReason: String?
        public let satisfiedBy: CriterionSatisfiedBy
    }
    public let acceptanceCriteriaItems: [Item]

    /// The set as it stands, with `criterionID`'s mode set to `mode`.
    public init(criteria: [ProjectCriterion], criterionID: String, mode: CriterionSatisfiedBy) {
        acceptanceCriteriaItems = criteria.map { item in
            Item(id: item.id, text: item.text, verificationMethod: item.verificationMethod ?? "",
                 completionCriterionOverrideReason: item.completionCriterionOverrideReason?.isEmpty == false
                    ? item.completionCriterionOverrideReason : nil,
                 satisfiedBy: item.id == criterionID ? mode : item.satisfiedBy)
        }
    }
}

/// What a change of mode answers: the server's notice when it held the change for a decision.
public struct CriteriaModeAnswer: Decodable, Equatable, Sendable {
    public struct Hold: Decodable, Equatable, Sendable { public let notice: String? }
    public let acceptanceCriteriaHold: Hold?
}
