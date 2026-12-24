import Foundation

/* ─────────────────────────────────────────────────────────────────────────────────────────────
   THE TWO CARDS A PROJECT'S RULER IS MOVED FROM — THE OTHER HALF OF WEB'S
   `CriteriaDecisionCard.tsx` AND OF `AcceptanceConfirmationCard.tsx`
   ─────────────────────────────────────────────────────────────────────────────────────────────

   WHAT THESE TWO QUESTIONS ARE, AND WHY THEY ARE NOT APPROVALS
   ------------------------------------------------------------
   A project's acceptance criteria may only walk toward strictness on their own. A LOOSENING edit
   does not take effect: it is held as one proposal for the account owner to decide (the weakening
   card), and a project is not settled until the same person has confirmed that the set as it
   stands is what "done" means here (the confirmation card).

   Neither is an `Approval` row, so neither arrives through `PendingApproval` and neither stops a
   turn. They are STANDING QUESTIONS derived from the server on every read — which is the whole
   design and the reason this file exists at all:

     * `GET /projects/:id/acceptance/criteria-decisions/pending` publishes the proposals still
       waiting, each carrying the one-time `commitToken` that answers it. The token reaches the
       account owner's client and nothing else: the session that filed the proposal is never given
       it, which is what makes the button an authorisation rather than a claim.
     * `GET /projects/:id/acceptance/confirmation` publishes which version of the standard set was
       confirmed, and whether that is still the version in force.

   NOTHING IS FROZEN INTO THE CARD EXCEPT THE ADDRESS
   --------------------------------------------------
   A delivered card lives in a transcript for as long as the conversation does, and the question it
   was about can be answered in the browser, displaced by a newer proposal, or stranded by a ruler
   that moved underneath it. So a card keeps ONE thing across renders — the proposal's id — and
   re-derives everything else from the read. `CriteriaDecisions.standing` is the whole of that: the
   ways a card goes stale are conclusions about the derived read rather than local state somebody
   has to remember to clear. A consequence worth stating because it looks like a bug: a stale card
   shows NO diff. The read stops publishing a settled or displaced proposal and this card kept no
   copy, which is the property being bought. What the read does publish about an answered proposal
   is the answer (`settled`: the outcome and its two seals), so a card answered at another end says
   which answer it was given — still keeping nothing but the address.

   ONE SOURCE FOR TWO CLIENTS
   --------------------------
   The derivation, the standings and every visible word are here so macOS, iOS and the browser
   cannot come apart on them, and so they can be tested on Linux where no SwiftUI exists. The
   mirror is `src/web/src/components/CriteriaDecisionCard.tsx` (filed under the same project
   criterion as this file) — the strings below are copied from it deliberately, the way
   `EvidenceDecisions` copies `EvidenceDecisionCard`'s. That file is on main now, so the copy is no
   longer on trust: `CriteriaDecisionCopyParityTests` reads it and compares the headings, the two
   actions, the paragraphs — what a card answered at another end says among them — and the two
   refusal codes, and a counterpart it cannot find is a FAILURE rather than a skip. What it does not
   compare is the title, the badge and the spelling of the provenance mark: those differ by end on
   purpose, for the reason the next section gives.

   WHAT THE PHONE SAYS DIFFERENTLY, AND WHY
   ----------------------------------------
   Two things, both about width rather than about meaning. The card's TITLE is a short question
   ("Weaken this ruler?") where the browser's heading is a sentence: an iOS card header is one line
   beside a badge, and the sentence is on the card either way — as the state line under it. And the
   provenance mark rides the META line rather than the badge slot: the badge is what truncates when
   a header runs long (`ApprovalHeader` gives the title `layoutPriority(1)`, and truncates the
   badge in the MIDDLE), so `FROM ORBIT` would arrive as `FR…IT`, which says nothing at all.
   ───────────────────────────────────────────────────────────────────────────────────────────── */

// MARK: - the wire: held weakening proposals

/// One criterion as the proposal states it. `id` is null for one the proposal is ADDING.
///
/// This is the material the proposal's `actionDigest` is taken over, so it is the request VERBATIM
/// and has to stay recomputable from it — which is exactly why it cannot say what changed. The
/// answer to that question is `PendingCriteriaDecisionRow.diff` below.
public struct ProposedCriterion: Codable, Equatable, Sendable, Identifiable {
    public let id: String?
    public let ordinal: Int
    public var text: String
    public var verificationMethod: String
    /// The reason the proposer gave, when the edit carried one. Null far more often than not.
    public let completionCriterionOverrideReason: String?

    public init(id: String?, ordinal: Int, text: String, verificationMethod: String,
                completionCriterionOverrideReason: String? = nil) {
        self.id = id
        self.ordinal = ordinal
        self.text = text
        self.verificationMethod = verificationMethod
        self.completionCriterionOverrideReason = completionCriterionOverrideReason
    }
}

/// WHAT A PROPOSAL DOES TO ONE CRITERION — THE SERVER'S COMPARISON, NOT THIS CLIENT'S
///
/// A criteria edit is a whole-collection replacement, so a proposal that reworded three criteria
/// out of eight arrives stating all eight, and five of them are the words already on record. This
/// card used to lay out all eight; the three that moved were buried in the other five, and the
/// account owner's words after reading the first real one were "it should only show what changed".
///
/// The comparison is taken by `readPendingCriteriaDecisions`, inside the transaction that decided
/// which proposals are pending, against the definition rows the seal is computed from. A client
/// that fetched the criteria in force and diffed them itself would be making the card's central
/// claim a conclusion IT reached, from two reads taken at two moments, in every client separately.
public enum CriteriaProposalChange: String, Codable, Equatable, Sendable {
    case same = "SAME"
    case changed = "CHANGED"
    case new = "NEW"
    case removed = "REMOVED"
}

/// The fields a rewrite can move: all three a criterion carries, not just the assertion. An edit
/// that leaves `text` alone and rewrites `verificationMethod` has still changed what the project
/// has to prove.
public enum CriteriaProposalField: String, Codable, Equatable, Sendable {
    case text
    case verificationMethod
    case completionCriterionOverrideReason
}

/// One criterion's words, on either side of the comparison.
public struct CriterionWording: Codable, Equatable, Sendable {
    public var text: String
    public var verificationMethod: String?
    public let completionCriterionOverrideReason: String?

    public init(text: String, verificationMethod: String? = nil,
                completionCriterionOverrideReason: String? = nil) {
        self.text = text
        self.verificationMethod = verificationMethod
        self.completionCriterionOverrideReason = completionCriterionOverrideReason
    }
}

/// What a rewrite does with one run of a field it moved — the SERVER's cut of the two versions.
///
/// Saying which criteria moved was only half of it: a rewrite still arrived as two whole
/// paragraphs, and finding the clause that changed inside ninety characters of Chinese was left to
/// the reader. So the comparison is taken down to the level the change happened at, and it is
/// taken on the server for the same reason the criterion-level one is — a client cutting the two
/// texts itself would be reaching the card's central claim on its own, twice, in two languages.
///
/// The runs are in reading order and one merged sequence: the words ON RECORD are the `.kept` and
/// `.removed` runs, the words PROPOSED are the `.kept` and `.added` ones. One line renders both.
public enum CriterionSegmentSide: String, Codable, Equatable, Sendable {
    case kept = "KEPT"
    case removed = "REMOVED"
    case added = "ADDED"
}

public struct CriterionSegment: Codable, Equatable, Sendable {
    public let side: CriterionSegmentSide
    public let text: String

    public init(side: CriterionSegmentSide, text: String) {
        self.side = side
        self.text = text
    }
}

/// One field of a rewrite, cut up. One per entry in `changed`, in that same order.
public struct CriterionFieldRewrite: Codable, Equatable, Sendable {
    public let field: CriteriaProposalField
    public let segments: [CriterionSegment]

    public init(field: CriteriaProposalField, segments: [CriterionSegment]) {
        self.field = field
        self.segments = segments
    }
}

/// What this proposal does to one criterion: which one, which way, and both sets of words.
public struct CriteriaProposalChangeEntry: Codable, Equatable, Sendable {
    public let change: CriteriaProposalChange
    /// The definition this is about; nil for one the proposal is adding, which names none.
    public let definitionId: String?
    /// Its place in the proposed set — or, for one being dropped, in the set on record.
    public let ordinal: Int
    /// The proposal's words. Nil for `.removed`: the proposal states none.
    public var proposed: CriterionWording?
    /// THE WORDS IT REPLACES, off the definition in force. Nil for `.new`: it replaces nothing.
    public let onRecord: CriterionWording?
    /// Which fields differ. Empty except on `.changed`.
    public let changed: [CriteriaProposalField]
    /// Each of those fields cut into what the rewrite keeps, drops and adds, in `changed` order.
    public var rewrites: [CriterionFieldRewrite]

    public init(change: CriteriaProposalChange, definitionId: String? = nil, ordinal: Int,
                proposed: CriterionWording? = nil, onRecord: CriterionWording? = nil,
                changed: [CriteriaProposalField] = [],
                rewrites: [CriterionFieldRewrite] = []) {
        self.change = change
        self.definitionId = definitionId
        self.ordinal = ordinal
        self.proposed = proposed
        self.onRecord = onRecord
        self.changed = changed
        self.rewrites = rewrites
    }

    /// Decoded by hand for one field, so that a server WITHOUT the cut is an entry without one
    /// rather than a queue that fails to decode.
    ///
    /// This client and the API do not ship together — an App Store build outlives several
    /// deployments — so `rewrites` is absent from every response an apiserver older than it gives.
    /// A synthesised default is what keeps that a card drawn at coarse resolution
    /// (`changeRows` falls back to the two versions whole) instead of no card at all.
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        change = try values.decode(CriteriaProposalChange.self, forKey: .change)
        definitionId = try values.decodeIfPresent(String.self, forKey: .definitionId)
        ordinal = try values.decode(Int.self, forKey: .ordinal)
        proposed = try values.decodeIfPresent(CriterionWording.self, forKey: .proposed)
        onRecord = try values.decodeIfPresent(CriterionWording.self, forKey: .onRecord)
        changed = try values.decodeIfPresent([CriteriaProposalField].self, forKey: .changed) ?? []
        rewrites = try values.decodeIfPresent(
            [CriterionFieldRewrite].self, forKey: .rewrites) ?? []
    }
}

/// The whole of what a proposal would do to the ruler, and how much of it it leaves alone.
///
/// `sameCount` is what licenses a card to fold the untouched ones away, and it is a number the
/// SERVER said rather than one a collapsed list implies — otherwise "5 unchanged" would be a claim
/// about how many rows this client chose not to draw.
public struct CriteriaProposalDiff: Codable, Equatable, Sendable {
    public var entries: [CriteriaProposalChangeEntry]
    public let sameCount: Int
    public let changedCount: Int
    public let newCount: Int
    public let removedCount: Int

    public init(entries: [CriteriaProposalChangeEntry] = [], sameCount: Int = 0,
                changedCount: Int = 0, newCount: Int = 0, removedCount: Int = 0) {
        self.entries = entries
        self.sameCount = sameCount
        self.changedCount = changedCount
        self.newCount = newCount
        self.removedCount = removedCount
    }

    /// What a proposal nothing could be read out of carries: no entries, and so no counts.
    public static let unreadable = CriteriaProposalDiff()
}

/// Whether the decision door would record an answer about this proposal right now — the SERVER's
/// answer, carried on the row so a client never decides for itself whether a button would work.
public struct CriteriaDecisionDecidability: Codable, Equatable, Sendable {
    public let decidable: Bool
    /// The door's own refusal code, nil when decidable.
    public let refusal: String?
    /// What would clear it, in the vocabulary the refusal carries.
    public let requiredAction: String?

    public init(decidable: Bool, refusal: String? = nil, requiredAction: String? = nil) {
        self.decidable = decidable
        self.refusal = refusal
        self.requiredAction = requiredAction
    }
}

/// One held proposal as the ACCOUNT OWNER reads it.
///
/// `commitToken` is on the owner's read of this row and on no other: it is the proposal's one-time
/// key, and the session that filed the proposal is never handed it.
public struct PendingCriteriaDecisionRow: Codable, Equatable, Sendable, Identifiable {
    public let intentId: String
    public let projectId: String
    public let commitToken: String
    public let actionDigest: String
    /// ISO-8601, as JSON carries it. Never parsed here — `ageSeconds` is the server's clock.
    public let filedAt: String
    public let ageSeconds: Int
    /// The seal of the standard set this proposal was composed against.
    public let baselineSeal: String
    /// The seal standing NOW. Equal to `baselineSeal` exactly when the proposal is decidable.
    public let currentSeal: String
    public var proposed: [ProposedCriterion]
    /// The same restatement read against the criteria in force — what the card is drawn from.
    public var diff: CriteriaProposalDiff
    /// The proposal this one displaced, or nil when it displaced nothing.
    public let supersededIntentId: String?
    public let decidability: CriteriaDecisionDecidability
    /// `proposed[].text` and `verificationMethod` in the owner's language (Settings › Translation),
    /// index for index; nil until translated.
    public let translation: OwnerCardTranslation?

    public var id: String { intentId }

    public init(intentId: String, projectId: String, commitToken: String, actionDigest: String,
                filedAt: String, ageSeconds: Int, baselineSeal: String, currentSeal: String,
                proposed: [ProposedCriterion], diff: CriteriaProposalDiff = .unreadable,
                supersededIntentId: String? = nil,
                decidability: CriteriaDecisionDecidability,
                translation: OwnerCardTranslation? = nil) {
        self.intentId = intentId
        self.projectId = projectId
        self.commitToken = commitToken
        self.actionDigest = actionDigest
        self.filedAt = filedAt
        self.ageSeconds = ageSeconds
        self.baselineSeal = baselineSeal
        self.currentSeal = currentSeal
        self.proposed = proposed
        self.diff = diff
        self.supersededIntentId = supersededIntentId
        self.decidability = decidability
        self.translation = translation
    }
}

/// One proposal the read says WAS answered: which answer, and what it did to the seal.
///
/// Only the card whose button was pressed is handed the door's response. Every other card for the
/// same proposal went stale knowing only that somebody had answered — which is what the account
/// owner met on 2026-09-11, refusing in a browser and finding the phone's card dimmed with no way to
/// tell which answer it had been given. The answer is a committed row, so it arrives on the same
/// derived read as the rest of the card: the outcome and the two seals, and what the answer was
/// about (`proposal`, `diff`), which only the receipt's fold draws — a stale card still shows no diff.
public struct SettledCriteriaDecision: Codable, Equatable, Sendable {
    public let intentId: String
    public let decision: CriteriaDecisionAnswer
    /// ISO-8601, as JSON carries it. Never parsed here.
    public let decidedAt: String
    /// The seal the answer was given against.
    public let baseSeal: String
    /// The seal standing afterwards: `baseSeal` again for a refusal, moved by an approval.
    public let resultingSeal: String
    /// What the answer was about, the proposal's own side (web `SettledProposalMaterial`). Nil
    /// from a server older than this build and when the server could not say: the receipt then
    /// draws its line and no fold.
    public let proposal: SettledProposalMaterial?
    /// The diff the answer was given against, when the record kept it (web `SettledDecisionDiff`).
    public let diff: SettledDecisionDiff?

    public init(intentId: String, decision: CriteriaDecisionAnswer, decidedAt: String,
                baseSeal: String, resultingSeal: String,
                proposal: SettledProposalMaterial? = nil, diff: SettledDecisionDiff? = nil) {
        self.intentId = intentId
        self.decision = decision
        self.decidedAt = decidedAt
        self.baseSeal = baseSeal
        self.resultingSeal = resultingSeal
        self.proposal = proposal
        self.diff = diff
    }
}

/// What an answered proposal did to one criterion (web `SettledCriterionChange`).
public enum SettledCriterionChange: String, Codable, Equatable, Sendable {
    case reworded = "REWORDED"
    case added = "ADDED"
    case dropped = "DROPPED"
}

/// One criterion an answered proposal moved: the half of it the record still holds (web
/// `SettledCriterionEntry`). `ordinal` and `text` are nil on a dropped one.
public struct SettledCriterionEntry: Codable, Equatable, Sendable {
    public let change: SettledCriterionChange
    public let definitionId: String?
    public let ordinal: Int?
    public let text: String?

    public init(change: SettledCriterionChange, definitionId: String? = nil, ordinal: Int?,
                text: String?) {
        self.change = change
        self.definitionId = definitionId
        self.ordinal = ordinal
        self.text = text
    }
}

/// What one answered proposal asked for: what it moved, and how much it left alone (web
/// `SettledProposalMaterial`).
public struct SettledProposalMaterial: Codable, Equatable, Sendable {
    public let changed: [SettledCriterionEntry]
    public let rewordedCount: Int
    public let addedCount: Int
    public let droppedCount: Int
    /// How many criteria the proposal restated with the words already sealed.
    public let unchangedCount: Int

    public init(changed: [SettledCriterionEntry], rewordedCount: Int, addedCount: Int,
                droppedCount: Int, unchangedCount: Int) {
        self.changed = changed
        self.rewordedCount = rewordedCount
        self.addedCount = addedCount
        self.droppedCount = droppedCount
        self.unchangedCount = unchangedCount
    }
}

/// The diff one answer was given against, when the record still holds it (web
/// `SettledDecisionDiff`): `snapshot` for a decision recorded since 0279, `predatesSnapshot` for
/// one answered before the column existed. A state this build does not know is `unreadable`, so a
/// newer server costs the fold its diff rather than the queue its decode.
public enum SettledDecisionDiff: Codable, Equatable, Sendable {
    case snapshot(CriteriaProposalDiff)
    case predatesSnapshot
    case unreadable

    private enum CodingKeys: String, CodingKey { case state, diff }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        switch try values.decode(String.self, forKey: .state) {
        case "SNAPSHOT": self = .snapshot(try values.decode(CriteriaProposalDiff.self, forKey: .diff))
        case "PREDATES_SNAPSHOT": self = .predatesSnapshot
        default: self = .unreadable
        }
    }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .snapshot(let diff):
            try values.encode("SNAPSHOT", forKey: .state)
            try values.encode(diff, forKey: .diff)
        case .predatesSnapshot: try values.encode("PREDATES_SNAPSHOT", forKey: .state)
        case .unreadable: try values.encode("UNREADABLE", forKey: .state)
        }
    }
}

/// Every proposal of one project that is still a question, oldest first.
public struct PendingCriteriaDecisionQueue: Codable, Equatable, Sendable {
    public let readAt: String
    public let projectId: String
    public let count: Int
    public let oldestAgeSeconds: Int?
    /// How many of them a decision could actually be recorded on today.
    public let decidableCount: Int
    public let pending: [PendingCriteriaDecisionRow]
    /// The proposals most recently ANSWERED, newest first — what a card that stopped being a
    /// question says happened to it. Empty from a server older than this build.
    public let settled: [SettledCriteriaDecision]

    public init(readAt: String, projectId: String, count: Int, oldestAgeSeconds: Int? = nil,
                decidableCount: Int, pending: [PendingCriteriaDecisionRow],
                settled: [SettledCriteriaDecision] = []) {
        self.readAt = readAt
        self.projectId = projectId
        self.count = count
        self.oldestAgeSeconds = oldestAgeSeconds
        self.decidableCount = decidableCount
        self.pending = pending
        self.settled = settled
    }

    /// Decoded by hand for one field, for `CriteriaProposalChangeEntry`'s reason: this client and
    /// the API do not ship together, so `settled` is absent from every response an apiserver older
    /// than this build gives — and that is a card saying only that it was answered, never a queue
    /// that fails to decode.
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        readAt = try values.decode(String.self, forKey: .readAt)
        projectId = try values.decode(String.self, forKey: .projectId)
        count = try values.decode(Int.self, forKey: .count)
        oldestAgeSeconds = try values.decodeIfPresent(Int.self, forKey: .oldestAgeSeconds)
        decidableCount = try values.decode(Int.self, forKey: .decidableCount)
        pending = try values.decode([PendingCriteriaDecisionRow].self, forKey: .pending)
        settled = try values.decodeIfPresent([SettledCriteriaDecision].self, forKey: .settled) ?? []
    }
}

/// The two answers the door takes. There is deliberately no third that leaves it pending.
public enum CriteriaDecisionAnswer: String, Codable, Equatable, Sendable {
    case approve = "APPROVE"
    case reject = "REJECT"
}

/// The body one press sends. Three bindings and they are not the same kind of thing: `commitToken`
/// says WHAT is being decided, the credential the request carries says WHO decided, and `baseSeal`
/// says WHEN — the version this answer was composed against, which the door refuses separately.
public struct CriteriaDecisionRequest: Codable, Equatable, Sendable {
    public let commitToken: String
    public let decision: CriteriaDecisionAnswer
    public let baseSeal: String

    public init(commitToken: String, decision: CriteriaDecisionAnswer, baseSeal: String) {
        self.commitToken = commitToken
        self.decision = decision
        self.baseSeal = baseSeal
    }
}

/// What the door returns once it has answered one — read back, never recomputed by a client.
public struct CriteriaDecisionResult: Codable, Equatable, Sendable {
    public let intentId: String
    public let decision: CriteriaDecisionAnswer
    public let decidedAt: String
    public let baseSeal: String
    public let resultingSeal: String
    /// True for an APPROVE and only an APPROVE: whether any criterion actually moved.
    public let applied: Bool
    /// Where the answer went; nil when no session asked for the change, or from an older server.
    public let reply: CriteriaDecisionReply?

    public init(intentId: String, decision: CriteriaDecisionAnswer, decidedAt: String,
                baseSeal: String, resultingSeal: String, applied: Bool,
                reply: CriteriaDecisionReply? = nil) {
        self.intentId = intentId
        self.decision = decision
        self.decidedAt = decidedAt
        self.baseSeal = baseSeal
        self.resultingSeal = resultingSeal
        self.applied = applied
        self.reply = reply
    }
}

/// Where Orbit sent the answer to the session that asked for the change: `SESSION`, `TASK_COMMENT`
/// when that session had already ended, or `NOT_SENT` with the reason.
public struct CriteriaDecisionReply: Codable, Equatable, Sendable {
    public let channel: String
    public let sessionTitle: String?
    public let taskTitle: String?
    public let sentAt: String?
    public let reason: String?

    public init(channel: String, sessionTitle: String? = nil, taskTitle: String? = nil,
                sentAt: String? = nil, reason: String? = nil) {
        self.channel = channel
        self.sessionTitle = sessionTitle
        self.taskTitle = taskTitle
        self.sentAt = sentAt
        self.reason = reason
    }
}

// MARK: - the wire: the owner's confirmation of the standard set

/// One criterion as a confirmation names it: the three values the set's digest is taken over.
public struct ConfirmedCriterionVersion: Codable, Equatable, Sendable {
    public let definitionId: String
    public let revision: Int
    public let contentHash: String

    public init(definitionId: String, revision: Int, contentHash: String) {
        self.definitionId = definitionId
        self.revision = revision
        self.contentHash = contentHash
    }
}

/// A version of the whole stated set: `digest` answers "is it still this one", `material` answers
/// "which one was it".
public struct StandardSetVersion: Codable, Equatable, Sendable {
    public let digest: String
    public let material: [ConfirmedCriterionVersion]

    public init(digest: String, material: [ConfirmedCriterionVersion]) {
        self.digest = digest
        self.material = material
    }
}

/// One criterion of a RECORDED confirmation, as its receipt reads it: the words that were
/// confirmed, and whether the criterion has moved since. `@orbit/shared`'s
/// `ConfirmedCriterionReading`.
///
/// `text` and `verificationMethod` are the words stored with the confirmation. A confirmation
/// written before they were stored (`wordingRecorded == false`) gets today's words where the
/// criterion's content hash still matches the one confirmed — the same hash means the same words —
/// and null where it does not, because those words were never kept anywhere.
public struct ConfirmedCriterionReading: Codable, Equatable, Sendable, Identifiable {
    /// Whether it stands with the content confirmed, stands changed, or no longer stands.
    public enum Since: String, Codable, Equatable, Sendable {
        case unchanged = "UNCHANGED"
        case edited = "EDITED"
        case removed = "REMOVED"
    }

    public let key: String
    /// Its place in the set that was confirmed; on an older record, its place now, or null once
    /// it is gone.
    public let ordinal: Int?
    public let text: String?
    public let verificationMethod: String?
    public let since: Since

    public var id: String { key }

    public init(key: String, ordinal: Int? = nil, text: String? = nil,
                verificationMethod: String? = nil, since: Since = .unchanged) {
        self.key = key
        self.ordinal = ordinal
        self.text = text
        self.verificationMethod = verificationMethod
        self.since = since
    }

    /// Decoded by hand, for the receipt's rule: a row whose words were never kept is still a row,
    /// and a `since` this build cannot read is a criterion left untagged — never a confirmation
    /// read that fails to decode.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        key = try c.decode(String.self, forKey: .key)
        ordinal = (try? c.decodeIfPresent(Int.self, forKey: .ordinal)) ?? nil
        text = (try? c.decodeIfPresent(String.self, forKey: .text)) ?? nil
        verificationMethod = (try? c.decodeIfPresent(String.self, forKey: .verificationMethod)) ?? nil
        since = (try? c.decodeIfPresent(Since.self, forKey: .since)) ?? .unchanged
    }
}

/// One recorded exercise of `CONFIRM_ACCEPTANCE_CRITERIA`.
public struct RecordedStandardSetConfirmation: Codable, Equatable, Sendable {
    public let criteriaDigest: String
    public let criteriaMaterial: [ConfirmedCriterionVersion]
    public let confirmedAt: String
    public let confirmedById: String
    /// What the start this confirmation was part of left the project running with, or nil for one
    /// that started nothing — a re-confirmation, or one made before starts recorded their settings.
    /// The receipt reads it: a start says "started" and what with, anything else says "confirmed".
    public let startedWith: ProjectStartRecord?
    /// What this confirmation changed since the one before it, as the card that asked showed it —
    /// the receipt's headline and the fold's change rows read it. Nil when there was no
    /// confirmation before it or the record predates keeping it; absent from an older server.
    public let changes: CriteriaChangesSinceConfirmed?
    /// The confirmed set, criterion by criterion: the words confirmed and whether each moved
    /// since, for the receipt's fold. Empty on a record from a server that predates keeping them.
    public let criteria: [ConfirmedCriterionReading]
    /// Whether the words were kept with the confirmation; false on a record older than that, and
    /// on one from a server that predates the field.
    public let wordingRecorded: Bool

    public init(criteriaDigest: String, criteriaMaterial: [ConfirmedCriterionVersion],
                confirmedAt: String, confirmedById: String,
                startedWith: ProjectStartRecord? = nil,
                changes: CriteriaChangesSinceConfirmed? = nil,
                criteria: [ConfirmedCriterionReading] = [],
                wordingRecorded: Bool = false) {
        self.criteriaDigest = criteriaDigest
        self.criteriaMaterial = criteriaMaterial
        self.confirmedAt = confirmedAt
        self.confirmedById = confirmedById
        self.startedWith = startedWith
        self.changes = changes
        self.criteria = criteria
        self.wordingRecorded = wordingRecorded
    }

    /// Decoded by hand for the fields a server older than this build does not send: absent reads
    /// as no start, no changes, no words — the receipt still names the seal — and a shape this
    /// build cannot read is none of, rather than a confirmation read that fails to decode.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        criteriaDigest = try c.decode(String.self, forKey: .criteriaDigest)
        criteriaMaterial = try c.decode([ConfirmedCriterionVersion].self, forKey: .criteriaMaterial)
        confirmedAt = try c.decode(String.self, forKey: .confirmedAt)
        confirmedById = try c.decode(String.self, forKey: .confirmedById)
        startedWith = (try? c.decodeIfPresent(ProjectStartRecord.self, forKey: .startedWith)) ?? nil
        changes = (try? c.decodeIfPresent(CriteriaChangesSinceConfirmed.self, forKey: .changes)) ?? nil
        criteria = (try? c.decodeIfPresent([ConfirmedCriterionReading].self, forKey: .criteria)) ?? []
        wordingRecorded = (try? c.decodeIfPresent(Bool.self, forKey: .wordingRecorded)) ?? false
    }
}

/// `GET /projects/:id/acceptance/confirmation`, as the server reports it. Three states rather than
/// a boolean because "nobody ever said this" and "somebody said it about wording that has since
/// changed" are different things to show, and only the second has a version to print.
public struct StandardSetConfirmationStanding: Codable, Equatable, Sendable {
    public enum State: String, Codable, Equatable, Sendable {
        case unconfirmed = "UNCONFIRMED"
        case confirmed = "CONFIRMED"
        case stale = "STALE"
    }

    public let state: State
    public let confirmed: Bool
    public let currentVersion: StandardSetVersion
    public let confirmation: RecordedStandardSetConfirmation?
    /// What changed since the confirmation on record — the "Confirm the new criteria?" card's list,
    /// computed by the server off the material that confirmation stored (`CriteriaChange.swift`).
    /// Nil when nothing was ever confirmed, and absent from a server that predates it; all
    /// `unchanged` once the set that stands is the one confirmed.
    public let changesSinceConfirmed: CriteriaChangesSinceConfirmed?

    public init(state: State, confirmed: Bool, currentVersion: StandardSetVersion,
                confirmation: RecordedStandardSetConfirmation? = nil,
                changesSinceConfirmed: CriteriaChangesSinceConfirmed? = nil) {
        self.state = state
        self.confirmed = confirmed
        self.currentVersion = currentVersion
        self.confirmation = confirmation
        self.changesSinceConfirmed = changesSinceConfirmed
    }

    /// Decoded by hand for the list of changes, which a server older than this build does not send
    /// and a shape this build cannot read is none of — the older confirmation card asks instead.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        state = try c.decode(State.self, forKey: .state)
        confirmed = try c.decode(Bool.self, forKey: .confirmed)
        currentVersion = try c.decode(StandardSetVersion.self, forKey: .currentVersion)
        confirmation = try c.decodeIfPresent(RecordedStandardSetConfirmation.self,
                                             forKey: .confirmation)
        changesSinceConfirmed = (try? c.decodeIfPresent(CriteriaChangesSinceConfirmed.self,
                                                        forKey: .changesSinceConfirmed)) ?? nil
    }
}

/// The parts of `GET /projects/:id` the confirmation card reads: the criteria it is asking about.
/// A narrow view of a wide document on purpose — this client has no project screen, and the card
/// must not become a reason to grow one.
public struct ProjectCriteriaDocument: Codable, Equatable, Sendable {
    public struct Item: Codable, Equatable, Sendable, Identifiable {
        public let id: String
        public let ordinal: Int
        public let text: String
        /// Whether the WORK serving this criterion has met it. Absent when the read declined to
        /// answer, which is a third state and never merged with "no".
        public let satisfied: Bool?
        /// The criterion's `key`, which a gap names it by (`AcceptedGap.criterionKey`).
        public let key: String?
        /// Its text revision and how it is checked — what the done card's Confirm sheet names.
        public let revision: Int?
        public let verificationMethod: String?

        public init(id: String, ordinal: Int, text: String, satisfied: Bool? = nil,
                    key: String? = nil, revision: Int? = nil, verificationMethod: String? = nil) {
            self.id = id
            self.ordinal = ordinal
            self.text = text
            self.satisfied = satisfied
            self.key = key
            self.revision = revision
            self.verificationMethod = verificationMethod
        }
    }

    public let id: String
    public let acceptanceCriteriaItems: [Item]?
    /// What the confirmation card's meta line names this project by. Optional: a server older than
    /// this build answers the same read without it, and the id is then what the card says.
    public let title: String?
    /// The status the confirmation card's own condition turns on — a project that is not OPEN is
    /// not one anybody is about to start.
    public let status: String?
    /// When the project was started — the one write of the start card, or the backfill for a
    /// project that was running before starts were recorded — or nil for one nobody has started.
    /// What "started" means on all three settlement cards (`started`).
    public let startedAt: String?
    /// Whether the read carried `startedAt` at all, which is what separates "never started" (a
    /// null) from "this server did not say" (no key) — the two answers `started` must not merge.
    public let startedAtRead: Bool
    /// The endpoint's own `_count`, decoded under the name the other payloads give it.
    public let counts: ProjectTaskCounts?
    /// The projection of the project's committed facts, and its done record — what the settlement
    /// cards in a coordinator conversation are drawn from (`ProjectDone.swift`). Nil, nil, nil and
    /// empty from a server that predates them.
    public let derivedDone: ProjectDerivedDone?
    public let doneBy: ProjectDoneBy?
    public let doneAt: String?
    public let acceptedGaps: [AcceptedGap]
    /// The conversation that coordinates the project, if it has one — what the start card reads to
    /// say a start opens one — and how long a problem waits on it before it reaches
    /// the owner. Nil from a server that did not say.
    public let coordinatorSessionId: String?
    public let exceptionEscalationSeconds: Int?
    /// The settings half of the project's integration line, for the main branch the done cards name
    /// where its work landed. Nil from a server that did not say, and then they say main.
    public let integration: ProjectIntegrationSettings?
    /// The criteria moved out, for the done card (`ProjectDoneFollowUps.swift`).
    public let followUps: ProjectDoneFollowUpFields
    /// Settings › Translation: the title and criteria in the owner's language, which the done cards
    /// draw (`ProjectDoneSubject.shown`). Nil with translation off and from an older server.
    public var translation: ProjectTextTranslation? = nil
    /// The blockers still open, for the merge review's Blockers row. Empty from a server that did not say.
    public var openBlockers: [ProjectBlocker] = []

    /// What the done cards read off this document.
    public var doneSubject: ProjectDoneSubject {
        ProjectDoneSubject(title: title ?? id, status: status,
                           criteria: (acceptanceCriteriaItems ?? []).map {
                               ProjectDoneSubject.Criterion(id: $0.id, key: $0.key, ordinal: $0.ordinal,
                                                            text: $0.text, revision: $0.revision,
                                                            verificationMethod: $0.verificationMethod)
                           },
                           derivedDone: derivedDone, doneBy: doneBy, doneAt: doneAt,
                           acceptedGaps: acceptedGaps, upstreamRef: integration?.upstreamRef,
                           projectID: id,
                           criteriaMovedOut: followUps.criteriaMovedOut, translation: translation)
    }
    /// How many tasks the project holds — what the confirmation card's condition asks before it
    /// offers to start anything, because "Start the project" is a verb and this is its object.
    /// `_count.tasks` is everything filed under the project, settled work included: whether any of
    /// it MAY run is the dispatcher's question, and the card's is whether there is any at all.
    ///
    /// A read that did not say is read as NONE, which is where this parts company with `started`
    /// below: that one LABELS the project and has a third word for a read that did not answer,
    /// while this one GATES an action — and a gate nobody can establish stays shut,
    /// the same rule `AcceptanceConfirmations.answerable` keeps for a standing it does not have.
    public var taskCount: Int { counts?.tasks ?? 0 }

    /// Whether the project has been started, read off `startedAt` and off nothing else. Nil for a read
    /// that did not carry the field: a third answer, which labels a project "start not read" rather
    /// than guessing, and which no condition reads as either of the other two. Web's
    /// `projectStarted`.
    public var started: Bool? {
        startedAtRead ? startedAt != nil : nil
    }

    public init(id: String, acceptanceCriteriaItems: [Item]? = nil,
                title: String? = nil, status: String? = nil,
                counts: ProjectTaskCounts? = nil,
                startedAt: String? = nil, startedAtRead: Bool = false,
                derivedDone: ProjectDerivedDone? = nil, doneBy: ProjectDoneBy? = nil,
                doneAt: String? = nil, acceptedGaps: [AcceptedGap] = [],
                coordinatorSessionId: String? = nil, exceptionEscalationSeconds: Int? = nil,
                integration: ProjectIntegrationSettings? = nil,
                followUps: ProjectDoneFollowUpFields = ProjectDoneFollowUpFields()) {
        self.id = id
        self.acceptanceCriteriaItems = acceptanceCriteriaItems
        self.title = title
        self.status = status
        self.counts = counts
        self.startedAt = startedAt
        self.startedAtRead = startedAtRead || startedAt != nil
        self.derivedDone = derivedDone
        self.doneBy = doneBy
        self.doneAt = doneAt
        self.acceptedGaps = acceptedGaps
        self.coordinatorSessionId = coordinatorSessionId
        self.exceptionEscalationSeconds = exceptionEscalationSeconds
        self.integration = integration
        self.followUps = followUps
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        acceptanceCriteriaItems = try c.decodeIfPresent([Item].self, forKey: .acceptanceCriteriaItems)
        title = try c.decodeIfPresent(String.self, forKey: .title)
        status = try c.decodeIfPresent(String.self, forKey: .status)
        counts = try c.decodeIfPresent(ProjectTaskCounts.self, forKey: .counts)
        startedAtRead = c.contains(.startedAt)
        startedAt = try c.decodeIfPresent(String.self, forKey: .startedAt)
        // Read with `try?`: a projection or a record this build cannot read draws no done card,
        // rather than failing the read the confirmation cards are drawn from too.
        derivedDone = try? c.decodeIfPresent(ProjectDerivedDone.self, forKey: .derivedDone)
        doneBy = try? c.decodeIfPresent(ProjectDoneBy.self, forKey: .doneBy)
        doneAt = try? c.decodeIfPresent(String.self, forKey: .doneAt)
        acceptedGaps = ((try? c.decodeIfPresent([AcceptedGap].self, forKey: .acceptedGaps)) ?? nil) ?? []
        coordinatorSessionId = try? c.decodeIfPresent(String.self, forKey: .coordinatorSessionId)
        exceptionEscalationSeconds = try? c.decodeIfPresent(Int.self, forKey: .exceptionEscalationSeconds)
        integration = try? c.decodeIfPresent(ProjectIntegrationSettings.self, forKey: .integration)
        followUps = (try? ProjectDoneFollowUpFields(from: decoder)) ?? ProjectDoneFollowUpFields()
        translation = (try? c.decodeIfPresent(ProjectTextTranslation.self, forKey: .translation)) ?? nil
        openBlockers = ((try? c.decodeIfPresent(ProjectBlockers.self, forKey: .blockers)) ?? nil)?.open ?? []
    }

    public func encode(to encoder: Encoder) throws {
        try followUps.encode(into: encoder)
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encodeIfPresent(acceptanceCriteriaItems, forKey: .acceptanceCriteriaItems)
        try c.encodeIfPresent(title, forKey: .title)
        try c.encodeIfPresent(status, forKey: .status)
        try c.encodeIfPresent(counts, forKey: .counts)
        if startedAtRead { try c.encode(startedAt, forKey: .startedAt) }
        try c.encodeIfPresent(derivedDone, forKey: .derivedDone)
        try c.encodeIfPresent(doneBy, forKey: .doneBy)
        try c.encodeIfPresent(doneAt, forKey: .doneAt)
        if !acceptedGaps.isEmpty { try c.encode(acceptedGaps, forKey: .acceptedGaps) }
        try c.encodeIfPresent(coordinatorSessionId, forKey: .coordinatorSessionId)
        try c.encodeIfPresent(exceptionEscalationSeconds, forKey: .exceptionEscalationSeconds)
        try c.encodeIfPresent(integration, forKey: .integration)
        try c.encodeIfPresent(translation, forKey: .translation)
        if !openBlockers.isEmpty { try c.encode(ProjectBlockers(open: openBlockers), forKey: .blockers) }
    }

    enum CodingKeys: String, CodingKey {
        case id, acceptanceCriteriaItems, title, status, startedAt, blockers
        case derivedDone, doneBy, doneAt, acceptedGaps
        case coordinatorSessionId, exceptionEscalationSeconds, integration, translation
        case counts = "_count"
    }
}

/// `_count` on the project document, decoded the way `TaskListSummary` decodes its own.
public struct ProjectTaskCounts: Codable, Equatable, Sendable {
    public let tasks: Int?

    public init(tasks: Int? = nil) {
        self.tasks = tasks
    }
}

// MARK: - where one delivered proposal stands right now

/// The five shapes a delivered proposal can be in. Four are states of the PROPOSAL, read off the
/// queue; `unread` is a state of this CLIENT and gets the same treatment for the same reason — a
/// card that cannot re-derive itself has no idea whether the door would accept anything.
public struct CriteriaDecisionStanding: Equatable, Sendable {
    public enum State: Equatable, Sendable {
        /// The row is in the read and the server says the door would take an answer.
        case decidable(PendingCriteriaDecisionRow)
        /// The row is in the read and the server says it would not: the ruler this proposal was
        /// composed against is not the one in force. Returned precisely so it can be explained.
        case baseSealMoved(PendingCriteriaDecisionRow)
        /// The row is gone AND a proposal still pending names it as the one it displaced. Read off
        /// the supersession link rather than off timestamps, for the same reason the server does:
        /// two proposals can share a moment.
        case superseded(replacement: PendingCriteriaDecisionRow)
        /// The row is gone and somebody answered it — with the answer when the read names it, and
        /// nil when it does not (a server older than this build, or an answer older than the ones
        /// the read carries), which is a card that can say only that it was answered.
        case alreadySettled(SettledCriteriaDecision?)
        /// The read has not come back.
        case unread
    }

    public let intentId: String
    public let state: State

    public init(intentId: String, state: State) {
        self.intentId = intentId
        self.state = state
    }

    /// The row this card is rendering, or nil when the read no longer publishes one. A stale card
    /// has no proposal to show: see the file header.
    public var row: PendingCriteriaDecisionRow? {
        switch state {
        case .decidable(let row), .baseSealMoved(let row): return row
        case .superseded, .alreadySettled, .unread: return nil
        }
    }

    /// Whether the door would take an answer to this card: true for exactly one of the five.
    public var answerable: Bool {
        if case .decidable = state { return true }
        return false
    }
}

// MARK: - the logic and the words

public enum CriteriaDecisions {

    // MARK: copy

    /// The mark, and the reason it exists. The whole security argument is that THIS CARD IS NOT
    /// THE AGENT'S TYPING: a transcript is where an agent's words appear, and an agent can write a
    /// paragraph that reads exactly like a decision card. On a phone this rides the meta line —
    /// see the file header for why it may not ride the badge.
    public static let provenanceLabel = "From Orbit"
    public static let provenanceNote = "not the requesting agent"

    /// The card's title: a question, in one line, beside the badge. The browser's longer heading is
    /// carried by `stateLine` below, so nothing it says is lost.
    public static let title = "Weaken this ruler?"

    /// The badge slot. Short by construction — `ApprovalHeader` truncates the badge and never the
    /// title — and it says which of the five states the reader is looking at, because a card that
    /// looks identical whether or not it can be answered is the trap the disabled buttons exist to
    /// close.
    public static let liveBadge = "criteria"

    /// Web's three headings, said here as the line under the title.
    public static let liveHeading = "A weakening change to this project’s ruler needs your decision"
    public static let staleHeading = "This decision is no longer yours to make"
    public static let unreadHeading = "This card could not be re-read just now"
    /// The two that stand in for `staleHeading` once the read names the answer given at another
    /// end — the verdict first, because "which was it?" is the question a dimmed card was left
    /// unable to answer.
    public static let refusedHeading = "Refused at another end — the ruler did not move"
    public static let approvedHeading = "Approved at another end — the ruler moved"

    public static let approveLabel = "Approve & re-seal"
    public static let refuseLabel = "Refuse"

    /// What is NOT at stake, said on the card because it is the thing readers get wrong. A held
    /// proposal changes nothing while it is held, so refusing stops the ruler from moving and stops
    /// nothing else — which is what makes `Refuse` an ordinary answer rather than a way of blocking
    /// somebody's work.
    public static let nothingIsOnHold =
        "Nothing is on hold. The criteria on record are the ones in force and the session that "
        + "proposed this was told to keep working against them, so refusing stops the ruler from "
        + "moving, not the work."

    /// What a stale card has instead of the proposal it was asking about.
    public static let goneBody =
        "This card holds the proposal’s address and nothing else — what it was asking about is no "
        + "longer published by the pending read."

    /// The door's refusal codes, in the door's spelling, so a card can say which one it would meet.
    public static let baseSealMovedRefusal = "PROJECT_CRITERIA_DECISION_BASE_SEAL_MOVED"
    public static let alreadySettledRefusal = "PROJECT_CRITERIA_DECISION_ALREADY_SETTLED"

    // MARK: copy — the diff

    /// One vocabulary for the three things a proposal can do to a criterion, so the badge on a row
    /// and the one-line summary above the list say the same word about the same thing. Compared
    /// against the browser's declarations by `CriteriaDecisionCopyParityTests`.
    public static let rewordedWord = "reworded"
    public static let droppedWord = "dropped"
    public static let addedWord = "added"

    /// The badge on one row of the diff.
    public static let rewordedLabel = "reworded by this proposal"
    public static let addedLabel = "new in this proposal"
    public static let droppedLabel = "dropped by this proposal"

    /// WHAT THE TWO MARKS ON A REWRITTEN LINE MEAN, SPELLED OUT ONCE.
    ///
    /// A rewrite used to be two paragraphs, the second labelled `on record now`, and that label
    /// was the whole of how a reader knew which half was which. It is one line now — the words
    /// that stayed, with the dropped run struck through and the new run underlined in place — so
    /// the label has nothing left to point at and this legend takes its job. Without it the marks
    /// are decoration, and on a phone they are the only thing telling the two apart.
    public static let inlineDiffLegend = "struck through is dropped · underlined is added"
    /// The second field, shown only when the proposal moved it.
    public static let methodLabel = "how it is judged"

    /// The line that says how much of the ruler this proposal leaves alone.
    ///
    /// IT IS WHY THE UNTOUCHED ONES ARE FOLDED AND NOT HIDDEN. The question this card answers is
    /// not only "what changed" but "how much of the ruler is being rewritten" — three rows and
    /// nothing else cannot tell a proposal that reworded three criteria from one that replaced the
    /// whole set with three.
    public static let unchangedSuffixOne = "criterion is unchanged by this proposal"
    public static let unchangedSuffixMany = "criteria are unchanged by this proposal"

    /// What a proposal nothing could be read out of says instead of a diff, and what a restatement
    /// that moved nothing says — every criterion came back word for word.
    public static let changeSummaryUnreadable = "nothing this reader could read"
    public static let changeSummaryNothingMoves = "nothing moves"

    // MARK: derivation

    /// A seal as a reader compares it: enough to tell two apart, never the whole 64 characters.
    public static func shortSeal(_ seal: String) -> String {
        seal.isEmpty ? "(unreadable)" : String(seal.prefix(12))
    }

    /// Where one delivered card stands RIGHT NOW, derived from the read and from nothing else.
    /// A nil queue is the read not having come back, which is `unread` and not "nothing pending".
    ///
    /// An answer on record is looked for BEFORE the supersession link: the door takes an answer
    /// from a card that had not re-read yet, so a displaced proposal can still have been answered —
    /// and then the answer, not the displacement, is what happened to it.
    public static func standing(queue: PendingCriteriaDecisionQueue?,
                                intentId: String) -> CriteriaDecisionStanding {
        guard let queue else { return CriteriaDecisionStanding(intentId: intentId, state: .unread) }
        if let row = queue.pending.first(where: { $0.intentId == intentId }) {
            return CriteriaDecisionStanding(
                intentId: intentId,
                state: row.decidability.decidable ? .decidable(row) : .baseSealMoved(row))
        }
        if let answer = queue.settled.first(where: { $0.intentId == intentId }) {
            return CriteriaDecisionStanding(intentId: intentId, state: .alreadySettled(answer))
        }
        if let replacement = queue.pending.first(where: { $0.supersededIntentId == intentId }) {
            return CriteriaDecisionStanding(intentId: intentId,
                                            state: .superseded(replacement: replacement))
        }
        return CriteriaDecisionStanding(intentId: intentId, state: .alreadySettled(nil))
    }

    /// The line under the title: which of three things the reader is looking at — and, for a
    /// proposal answered at another end whose answer the read names, which answer.
    public static func heading(_ standing: CriteriaDecisionStanding) -> String {
        switch standing.state {
        case .decidable:    return liveHeading
        case .unread:       return unreadHeading
        case .alreadySettled(let answer?):
            return answer.decision == .approve ? approvedHeading : refusedHeading
        default:            return staleHeading
        }
    }

    /// The badge: the live one, or the one word that says why this card is dead — which, for an
    /// answer the read names, is the answer.
    public static func badge(_ standing: CriteriaDecisionStanding) -> String {
        switch standing.state {
        case .decidable:     return liveBadge
        case .baseSealMoved: return "seal moved"
        case .superseded:    return "replaced"
        case .alreadySettled(let answer):
            switch answer?.decision {
            case .approve?: return "approved"
            case .reject?:  return "refused"
            case nil:       return "settled"
            }
        case .unread:        return "unread"
        }
    }

    /// The meta line: who composed this card, and against which ruler. The provenance is here
    /// rather than in the badge because the badge is what gets truncated.
    public static func meta(_ standing: CriteriaDecisionStanding) -> String {
        let mark = "\(provenanceLabel) — \(provenanceNote)."
        guard let row = standing.row else { return mark }
        var against = "Composed against seal \(shortSeal(row.baselineSeal))"
        if row.baselineSeal == row.currentSeal {
            against += ", unchanged since it was drafted."
        } else {
            against += "; the set in force is now \(shortSeal(row.currentSeal))."
        }
        return "\(mark) \(against)"
    }

    /// Why this card cannot be answered, addressed to the reader looking at its dead buttons. Each
    /// sentence names the refusal the door would give, because that is the fact — a reader told
    /// only "you cannot" has been told the button is broken.
    public static func staleExplanation(_ standing: CriteriaDecisionStanding) -> String? {
        switch standing.state {
        case .decidable:
            return nil
        case .baseSealMoved(let row):
            let refusal = row.decidability.refusal ?? baseSealMovedRefusal
            let remedy = row.decidability.requiredAction ?? "a proposal against the current standard set"
            var out = "The base seal moved. This proposal was composed against "
            out += "\(shortSeal(row.baselineSeal)) and the standard set in force is now "
            out += "\(shortSeal(row.currentSeal)), so the decision door refuses every answer to it "
            out += "with \(refusal). Nothing was applied. What clears it is \(remedy) — by the "
            out += "party that proposed it, which is not you."
            return out
        case .superseded(let replacement):
            var out = "Superseded. A later proposal against this project replaced this one, and a "
            out += "project holds at most one pending proposal at a time, so what you would be "
            out += "approving here is not what anybody is asking for any more. Nothing was applied. "
            out += "The replacement is the proposal now waiting for a decision, composed against "
            out += "\(shortSeal(replacement.baselineSeal))."
            return out
        case .alreadySettled(let answer?) where answer.decision == .reject:
            var out = "Refused at another end. Nothing was applied: the criteria on record stayed as "
            out += "they were, and the seal stayed \(shortSeal(answer.baseSeal)). A decision sent "
            out += "from this card now would be refused with \(alreadySettledRefusal)."
            return out
        case .alreadySettled(let answer?):
            var out = "Approved at another end. The weakening was applied: the ruler moved, and the "
            out += "seal went from \(shortSeal(answer.baseSeal)) to "
            out += "\(shortSeal(answer.resultingSeal)). A decision sent from this card now would be "
            out += "refused with \(alreadySettledRefusal)."
            return out
        case .alreadySettled:
            var out = "Already answered. This proposal is no longer one of the project’s pending "
            out += "ones — the answer was recorded at another end, and a decision sent from this "
            out += "card now would be refused with \(alreadySettledRefusal). Nothing on this card "
            out += "was applied by you, and nothing here can change what was."
            return out
        case .unread:
            var out = "This card could not be re-read just now, so what it is asking about cannot "
            out += "be shown. It holds no copy of the proposal: everything on it is derived on each "
            out += "render, and an action nobody can say the door would accept is not offered. The "
            out += "proposal itself is untouched by this."
            return out
        }
    }

    /// Whether this card is still a QUESTION — which is not the same as whether it can be answered.
    ///
    /// The bar above the transcript counts by this and the buttons are gated by `answerable`, and
    /// the two differ in exactly one case, deliberately: a card this device could not re-derive is
    /// unanswerable (nobody can say the door would take it) and still open (nobody can say it was
    /// closed either). Declaring it closed would be the app deciding, from a failed read, that
    /// somebody's question had gone away.
    public static func isOpen(_ standing: CriteriaDecisionStanding) -> Bool {
        switch standing.state {
        case .decidable, .unread:                        return true
        case .baseSealMoved, .superseded, .alreadySettled: return false
        }
    }

    /// Whether the card is drawn dimmed, whole — the account owner's call on 2026-09-11, made
    /// looking at a settled card on a phone. It is exactly "no longer a question": keyed on `isOpen`
    /// rather than `answerable`, so `unread` stays bright, for `isOpen`'s reason — a card this
    /// device failed to re-read is not known to be dead.
    public static func isDimmed(_ standing: CriteriaDecisionStanding) -> Bool {
        !isOpen(standing)
    }

    // MARK: the receipt an answered proposal leaves

    /// What a receipt says it is, where the card asked a question. Web's
    /// `CRITERIA_DECISION_RECORDED_HEADING`, word for word — the same tripwire the rest of this
    /// file's copy is held to (`CriteriaDecisionCopyParityTests`).
    public static let recordedHeading = "Decision recorded"

    /// The receipt's line: which way it was answered, and the clock the door recorded it at.
    ///
    /// Web's `criteriaVerdictReceipt`, word for word, minus its reply clause: where the answer went
    /// is handed to the window that pressed the button and to nobody else, so a record read back
    /// later — on a phone that never saw the card, or after the page was reloaded — says what was
    /// decided rather than claiming a destination it never learned.
    public static func receiptLine(_ settled: SettledCriteriaDecision, now: Date = Date()) -> String {
        let verdict = settled.decision == .approve ? "Approved" : "Refused"
        return "✓ \(verdict) by you at \(receiptClock(settled.decidedAt, now: now))"
    }

    public static let replySentToSession = "sent to the proposing session"
    public static let replyWrittenOnTask = "the proposing session had ended — written on its task"
    /// Web's `REPLY_NOT_SENT`, by the door's own code.
    public static let replyNotSent = [
        "SESSION_GONE": "not sent — the proposing session no longer exists",
        "SESSION_ENDED_WITHOUT_TASK": "not sent — the proposing session had ended and ran no task",
        "DELIVERY_FAILED": "not sent — the reply could not be delivered",
    ]

    /// Where the proposing session was told, after the receipt's line: the lead web draws bold, and
    /// the rest. Web's `ReplyReceipt`. Nil for a channel this client does not know.
    public static func replyClause(_ reply: CriteriaDecisionReply,
                                   now: Date = Date()) -> (lead: String, rest: String)? {
        func to(_ title: String?) -> String {
            " (\(title ?? "")) at \(receiptClock(reply.sentAt ?? "", now: now))"
        }
        switch reply.channel {
        case "SESSION": return (replySentToSession, to(reply.sessionTitle))
        case "TASK_COMMENT": return (replyWrittenOnTask, to(reply.taskTitle))
        case "NOT_SENT": return ("", replyNotSent[reply.reason ?? ""] ?? "not sent")
        default: return nil
        }
    }

    /// A receipt's moment: the reader's short clock when it is today, `M/D` before it otherwise —
    /// `OwnerConfirmations.receiptTime`, the rule every receipt keeps (decision D4 A; web
    /// `receiptClock`, src/shared/src/project-page-labels.fixture.json). An unparseable stamp is
    /// shown as it came rather than dropped: a record with no time on it is a record the reader
    /// cannot place.
    public static func receiptClock(_ decidedAt: String, now: Date = Date()) -> String {
        OwnerConfirmations.receiptTime(decidedAt, now: now) ?? decidedAt
    }

    /// One answer this console draws as a record.
    public struct Receipt: Equatable, Sendable, Identifiable {
        public let settled: SettledCriteriaDecision

        public init(settled: SettledCriteriaDecision) {
            self.settled = settled
        }

        /// The door's own clock — what the record is placed by. Read off the answer rather than
        /// captured beside it, so the value the console hands `TranscriptRows.build` and the value
        /// the card prints cannot be two different moments.
        public var moment: String { settled.decidedAt }

        /// The row id, beside the live card's rather than the same as it: both can be on screen at
        /// once for one intent (a question answered elsewhere is drawn as its receipt while the
        /// question it answers is still being let go of), and two rows sharing an id would cost the
        /// List its diff.
        public var id: String { "criteria-decision-receipt-\(settled.intentId)" }
    }

    /// The receipts this console draws for the answers the project's read publishes.
    ///
    /// WHY THIS IS NOT THE PRESSING WINDOW'S
    /// -------------------------------------
    /// A receipt used to be written by the window that pressed the button (`appendDecisionLine`) and
    /// kept in memory, so closing the app or opening the console again took the decision out of the
    /// conversation altogether — the account owner's report, 2026-09-16, on the web client, whose
    /// receipt was state in the page for the same reason. The answer is a committed row the read
    /// publishes (`settled`), so it is derived here like the standing of every card, and a device
    /// that never saw the question still shows what was decided. Web draws the same receipts in the
    /// same place, from the same array (`criteriaDecisionReceiptRows`).
    ///
    /// An answer since conversation creation but older than everything loaded is still drawn: it carries the
    /// moment the door recorded (`decidedAt`), and `TranscriptRows.build` resolves that against the
    /// rows loaded at render time — inside the window it sits where the decision happened, above it
    /// it leads at the head (`ReceiptAnchor.Placement`). Nothing is captured here but the answer.
    public static func receipts(queue: PendingCriteriaDecisionQueue?) -> [Receipt] {
        guard let queue else { return [] }
        return queue.settled.map { Receipt(settled: $0) }
    }

    /// Whether the read says this proposal was answered — what makes its question card give way.
    public static func answered(_ queue: PendingCriteriaDecisionQueue?, intentID: String) -> Bool {
        queue?.settled.contains { $0.intentId == intentID } ?? false
    }

    // MARK: derivation — the diff

    /// The line that says how many criteria this proposal leaves alone.
    public static func unchangedLine(_ count: Int) -> String {
        "\(count) \(count == 1 ? unchangedSuffixOne : unchangedSuffixMany)"
    }

    /// The size of the decision in one line: what moves, and how much did not.
    public static func changeSummary(_ diff: CriteriaProposalDiff) -> String {
        if diff.entries.isEmpty { return changeSummaryUnreadable }
        var moved: [String] = []
        if diff.changedCount > 0 { moved.append("\(diff.changedCount) \(rewordedWord)") }
        if diff.removedCount > 0 { moved.append("\(diff.removedCount) \(droppedWord)") }
        if diff.newCount > 0 { moved.append("\(diff.newCount) \(addedWord)") }
        let head = moved.isEmpty ? changeSummaryNothingMoves : moved.joined(separator: ", ")
        return "\(head), \(diff.sameCount) unchanged"
    }

    /// The badge one row carries, or nil for the untouched ones, which carry none.
    public static func changeLabel(_ change: CriteriaProposalChange) -> String? {
        switch change {
        case .changed: return rewordedLabel
        case .new:     return addedLabel
        case .removed: return droppedLabel
        case .same:    return nil
        }
    }

    /// The entries a reader is shown by default: everything this proposal would move. Read off
    /// `change` rather than off the counts, so the list and the count cannot disagree about which
    /// rows they are talking about.
    public static func movedEntries(_ diff: CriteriaProposalDiff) -> [CriteriaProposalChangeEntry] {
        diff.entries.filter { $0.change != .same }
    }

    /// And the ones behind the fold.
    public static func unmovedEntries(_ diff: CriteriaProposalDiff) -> [CriteriaProposalChangeEntry] {
        diff.entries.filter { $0.change == .same }
    }

    /// One row of the diff, laid out for a view that only assembles.
    ///
    /// The numbering is the SERVER's ordinal and not this list's position, which is the whole point
    /// of showing three rows out of eight: `1.`, `2.`, `4.` tells a reader WHICH criteria moved,
    /// and a list renumbered `1. 2. 3.` would be inventing a set nobody proposed.
    ///
    /// A rewrite is ONE line here and not two. Laid out as the proposal's words followed by the
    /// record's, three rewrites of long Chinese criteria came to 483px of content in a card whose
    /// scroll box is 360px, and the clause that actually moved was still something a reader had to
    /// find by comparing two paragraphs. `words` is the server's cut of them, merged.
    public struct ChangeRow: Equatable, Sendable, Identifiable {
        public let id: String
        /// The number this row is drawn with: the server's ordinal.
        public let ordinal: Int
        /// The words this row is about, cut into what stayed, what goes and what arrives. For a
        /// criterion being added or dropped there is one version, so this is one `.kept` run.
        public let words: [CriterionSegment]
        public let badge: String
        /// The procedure, cut the same way. Nil unless the procedure is what moved.
        public let method: [CriterionSegment]?

        public init(id: String, ordinal: Int, words: [CriterionSegment], badge: String,
                    method: [CriterionSegment]? = nil) {
            self.id = id
            self.ordinal = ordinal
            self.words = words
            self.badge = badge
            self.method = method
        }
    }

    /// The runs one rewritten field is drawn from: the server's cut, or both versions whole.
    ///
    /// The fallback is not for a server that failed to cut — it is for one OLDER than this build,
    /// which is a shape that exists because the App Store release train outlives a deployment. An
    /// entry that says a field moved and carries no cut of it still has both versions on it, so it
    /// is drawn as one struck-through run and one added run: the same shape at the coarsest
    /// resolution, rather than a blank row or a second layout to keep working.
    public static func rewriteRuns(_ entry: CriteriaProposalChangeEntry,
                                   _ field: CriteriaProposalField) -> [CriterionSegment] {
        if let cut = entry.rewrites.first(where: { $0.field == field }), !cut.segments.isEmpty {
            return cut.segments
        }
        let dropped = wording(entry.onRecord, field)
        let added = wording(entry.proposed, field)
        return (dropped.isEmpty ? [] : [CriterionSegment(side: .removed, text: dropped)])
            + (added.isEmpty ? [] : [CriterionSegment(side: .added, text: added)])
    }

    private static func wording(_ words: CriterionWording?,
                                _ field: CriteriaProposalField) -> String {
        guard let words else { return "" }
        switch field {
        case .text: return words.text
        case .verificationMethod: return words.verificationMethod ?? ""
        case .completionCriterionOverrideReason:
            return words.completionCriterionOverrideReason ?? ""
        }
    }

    /// Every criterion this proposal would move, as rows. The untouched ones are not here — they
    /// are `unchangedRows` below, behind a fold, under a count that is always on screen.
    public static func changeRows(_ row: PendingCriteriaDecisionRow) -> [ChangeRow] {
        changeRows(row.diff)
    }

    /// The same rows off a diff alone — the live card's and the receipt's stored one.
    public static func changeRows(_ diff: CriteriaProposalDiff) -> [ChangeRow] {
        movedEntries(diff).enumerated().map { index, entry in
            let textMoved = entry.change == .changed && entry.changed.contains(.text)
            let plain = (entry.proposed ?? entry.onRecord)?.text ?? ""
            return ChangeRow(
                id: entry.definitionId ?? "added-\(index)-\(entry.ordinal)",
                ordinal: entry.ordinal,
                words: textMoved
                    ? rewriteRuns(entry, .text)
                    : [CriterionSegment(side: .kept, text: plain)],
                badge: changeLabel(entry.change) ?? "",
                method: entry.changed.contains(.verificationMethod)
                    ? rewriteRuns(entry, .verificationMethod) : nil
            )
        }
    }

    /// Whether anything on this card is drawn with the two marks, and so whether to explain them.
    /// A proposal that only adds and drops criteria has no struck-through words on it, and a
    /// legend for marks that are not there is a line of height spent on nothing.
    public static func hasRewrite(_ diff: CriteriaProposalDiff) -> Bool {
        diff.entries.contains { $0.change == .changed }
    }

    /// The criteria the proposal leaves word for word alone, numbered as the server numbers them.
    public static func unchangedRows(_ row: PendingCriteriaDecisionRow) -> [String] {
        unchangedRows(row.diff)
    }

    public static func unchangedRows(_ diff: CriteriaProposalDiff) -> [String] {
        unmovedEntries(diff).map { "\($0.ordinal). \($0.proposed?.text ?? "")" }
    }

    /// The request one press makes, as data, so what goes to the door can be asserted without a
    /// network — the same tactic the web card takes with `criteriaDecisionRequest`.
    // MARK: derivation — what a receipt says it was about

    /// The tones a receipt is drawn in (decision D1 A): the frame and head in the warning tone, like
    /// web's `.criteria-decision` (`--warning-border` / `--warning-bg`), because what was answered
    /// is a ruler getting looser; the verdict and its check mark in the success tone, like web's
    /// `.criteria-decision-verdict` (`--success`).
    public enum ReceiptTone: Equatable, Sendable { case warning, success }
    public static let receiptTone: ReceiptTone = .warning
    public static let receiptVerdictTone: ReceiptTone = .success

    /// The fold's lead, which is the whole of how a refusal reads differently: an approval and a
    /// refusal publish the same material, and only the answer says whether any of it took effect.
    /// Web's `SETTLED_APPROVED_LEAD` / `SETTLED_REFUSED_LEAD`, word for word.
    public static let settledApprovedLead = "What this approved"
    public static let settledRefusedLead = "What this refused"
    /// The tail of the proposal's line: how much of the ruler the decision left as it was.
    public static let settledUnchangedOne = "criterion unchanged"
    public static let settledUnchangedMany = "criteria unchanged"
    /// What keeps the proposal's side from being read as a before-and-after: the words a rewrite
    /// replaced were never stored for a decision older than the stored diff.
    public static let settledNoBeforeWords =
        "This is the proposal’s own wording. The words it replaced were never stored, so what is here is one side of the change and not a before-and-after."
    /// The half a refusal says first: these words are on record, and nothing else is.
    public static let settledNothingApplied =
        "None of this was applied — the criteria on record stayed exactly as they were."
    /// A dropped criterion's row, which has no words of its own to show.
    public static let settledDroppedWordsGone = "its words are not on record"

    public static func settledLead(_ decision: CriteriaDecisionAnswer) -> String {
        decision == .approve ? settledApprovedLead : settledRefusedLead
    }

    /// One entry's badge, in the three words the live card's summary counts them in.
    public static func settledChangeWord(_ change: SettledCriterionChange) -> String {
        switch change {
        case .reworded: return rewordedWord
        case .added:    return addedWord
        case .dropped:  return droppedWord
        }
    }

    /// The proposal's closed line (web `settledSummary`): which answer, what it moved — by name
    /// when it moved exactly one criterion — and how much it left alone.
    public static func settledSummary(_ settled: SettledCriteriaDecision) -> String {
        let lead = settledLead(settled.decision)
        guard let proposal = settled.proposal else { return lead }
        var counts: [String] = []
        if proposal.rewordedCount > 0 { counts.append("\(proposal.rewordedCount) \(rewordedWord)") }
        if proposal.droppedCount > 0 { counts.append("\(proposal.droppedCount) \(droppedWord)") }
        if proposal.addedCount > 0 { counts.append("\(proposal.addedCount) \(addedWord)") }
        let moved: String
        if proposal.changed.count == 1, let only = proposal.changed.first, let ordinal = only.ordinal {
            moved = "criterion \(ordinal) \(settledChangeWord(only.change))"
        } else {
            moved = counts.isEmpty ? changeSummaryNothingMoves : counts.joined(separator: ", ")
        }
        let unchanged = proposal.unchangedCount == 1 ? settledUnchangedOne : settledUnchangedMany
        return "\(lead) · \(moved) · \(proposal.unchangedCount) \(unchanged)"
    }

    /// The receipt's fold "What this approved · …", laid out for a view that only assembles: web's
    /// `SettledDiff` when the record kept the diff the answer was given against, `SettledProposal`
    /// from the proposal's own side otherwise, and nil when there is neither — an empty disclosure
    /// promises something behind it.
    public struct SettledFold: Equatable, Sendable {
        public struct Row: Equatable, Sendable, Identifiable {
            public let id: String
            /// The server's ordinal; nil for a dropped criterion, which has no place in the set.
            public let ordinal: Int?
            public let words: [CriterionSegment]
            /// Empty on an untouched criterion, which carries none.
            public let badge: String
            public let method: [CriterionSegment]?

            public init(id: String, ordinal: Int?, words: [CriterionSegment], badge: String,
                        method: [CriterionSegment]? = nil) {
                self.id = id
                self.ordinal = ordinal
                self.words = words
                self.badge = badge
                self.method = method
            }

            /// Every run of the words, joined — struck-through ones included, as a page's text is.
            public var text: String { words.map(\.text).joined() }
        }

        /// The closed line.
        public let summary: String
        /// What the two marks mean, when a row carries them.
        public let legend: String?
        /// The criteria the decision moved, in order; dropped ones (no ordinal) last.
        public let rows: [Row]
        /// The fold over the untouched criteria (the stored diff only): its line and its rows.
        public let unchangedLine: String?
        public let unchanged: [Row]
        /// The quiet line under the rows.
        public let note: String?
    }

    public static func settledFold(_ settled: SettledCriteriaDecision) -> SettledFold? {
        if case .snapshot(let diff) = settled.diff {
            let rows = changeRows(diff).map {
                SettledFold.Row(id: $0.id, ordinal: $0.ordinal, words: $0.words, badge: $0.badge,
                                method: $0.method)
            }
            let same = unmovedEntries(diff).enumerated().map { index, entry in
                SettledFold.Row(id: entry.definitionId ?? "same-\(index)", ordinal: entry.ordinal,
                                words: [CriterionSegment(side: .kept, text: entry.proposed?.text ?? "")],
                                badge: "")
            }
            return SettledFold(
                summary: "\(settledLead(settled.decision)) · \(changeSummary(diff))",
                legend: hasRewrite(diff) ? inlineDiffLegend : nil,
                rows: rows,
                unchangedLine: same.isEmpty ? nil : unchangedLine(same.count),
                unchanged: same,
                note: settled.decision == .reject ? settledNothingApplied : nil)
        }
        guard let proposal = settled.proposal else { return nil }
        let placed = proposal.changed.enumerated().filter { $0.element.ordinal != nil }.map { index, entry in
            SettledFold.Row(id: entry.definitionId ?? "placed-\(index)", ordinal: entry.ordinal,
                            words: [CriterionSegment(side: .kept, text: entry.text ?? "")],
                            badge: settledChangeWord(entry.change))
        }
        let dropped = proposal.changed.enumerated().filter { $0.element.ordinal == nil }.map { index, entry in
            SettledFold.Row(id: entry.definitionId ?? "dropped-\(index)", ordinal: nil,
                            words: [CriterionSegment(side: .kept, text: settledDroppedWordsGone)],
                            badge: settledChangeWord(entry.change))
        }
        return SettledFold(
            summary: settledSummary(settled),
            legend: nil,
            rows: placed + dropped,
            unchangedLine: nil,
            unchanged: [],
            note: (settled.decision == .reject ? "\(settledNothingApplied) " : "") + settledNoBeforeWords)
    }

    public static func request(row: PendingCriteriaDecisionRow,
                               decision: CriteriaDecisionAnswer) -> CriteriaDecisionRequest {
        CriteriaDecisionRequest(commitToken: row.commitToken, decision: decision,
                                baseSeal: row.baselineSeal)
    }

}

// MARK: - the settlement confirmation

/// The confirmation card's words and states — this client's half of the card the browser draws as
/// `AcceptanceConfirmationCard.tsx`. Both ends draw it in the same place: the coordinator
/// conversation, which is where the question was delivered.
///
/// The question is asked BEFORE the work rather than after it: confirming the set is what starts
/// the project, so the one press says "this is what done means" and "go". Asked at the end — the
/// moment every criterion was already met — answering "no" annulled work already done, so the card
/// could only ever be agreed with.
public enum AcceptanceConfirmations {

    public static let title = "When is this project done?"
    /// The primary action for the project this card is normally asked about: one that is not
    /// running yet. One press records the confirmation AND starts it, because saying what would
    /// settle a project is what authorises work on it.
    public static let startLabel = "Start the project"
    /// …and what the SAME control says when the project is already handing work out. Two different
    /// facts are being answered, and the verb has to follow the fact: a project already running on
    /// an older version of its plan is not being started by this press, it is being re-confirmed —
    /// "start" would name an act that is not available and a state the project is not in. Web's
    /// `ACCEPTANCE_CONFIRM_LABEL`, word for word.
    public static let confirmLabel = "Confirm the criteria"
    /// The reading toggle once the criteria are shown whole.
    public static let showLessLabel = "Show less"

    /// What the primary action says, for the project the card is actually about: `started`, read
    /// off `startedAt` (`ProjectCriteriaDocument.started`) and never inferred from the standing. A
    /// nil — a project document that did not answer — keeps the card's own word rather than
    /// guessing a tense for a project nobody has read, which is the rule the meta line's third
    /// field is under.
    public static func actionLabel(started: Bool?) -> String {
        started == true ? confirmLabel : startLabel
    }

    /// The reading toggle's label. It carries the count because the count is the thing confirmed: a
    /// person is agreeing that THESE N conditions, together, express the goal.
    public static func readLabel(count: Int) -> String {
        "Read all \(count) in full"
    }

    /// Where the project stands, as the meta line's third field says it: read off the project's own
    /// `startedAt` — the fact a start writes, backfilled for the projects that were running before
    /// starts were recorded — and off nothing else.
    public static let notStarted = "not started"
    public static let started = "started"
    /// …and what that field says when the project itself could not be read. A failed read is not an
    /// answer, and guessing "not started" at a project that is handing work out is the one thing
    /// this field was taken off the standing to stop saying.
    public static let startNotRead = "start not read"

    /// Where the CONFIRMATION stands, as the meta line's fourth field says it. The other question
    /// entirely, and the only one the standing answers: whether anybody has said what done means
    /// here, and whether that is still the plan.
    public static let confirmed = "confirmed"
    public static let changedSinceConfirmed = "changed since it was confirmed"
    public static let nobodySaidDone = "nobody has said what done means"

    /// Which project, how many conditions, whether it has been started, whether anybody has said
    /// what done means, and which version of them — in that order. The seal is last because it
    /// answers a question nobody has until they have read the rest: it names the version a press
    /// binds, and proves nothing about having read it.
    ///
    /// TWO FIELDS BECAUSE THEY ARE TWO FACTS
    /// -------------------------------------
    /// One field used to answer both, off the standing alone: unconfirmed was printed "not
    /// started". That holds only for a project created since confirming became the press that
    /// starts one — for the projects that were already here it is simply a different question, and
    /// on 2026-09-18 seven OPEN projects were handing work out with no confirmation ever recorded.
    /// The card said "not started" about every one of them. So `started` is read off the project
    /// and `asked` off the standing, and neither is inferred from the other.
    public static func meta(_ standing: StandardSetConfirmationStanding?,
                            started: Bool?,
                            projectTitle: String) -> String {
        guard let standing else {
            return "\(projectTitle) — the standing could not be read just now."
        }
        let count = standing.currentVersion.material.count
        let seal = CriteriaDecisions.shortSeal(standing.currentVersion.digest)
        let stands: String
        switch started {
        case .some(true): stands = Self.started
        case .some(false): stands = notStarted
        case .none: stands = startNotRead
        }
        let asked: String
        switch standing.state {
        case .confirmed: asked = Self.confirmed
        case .stale: asked = changedSinceConfirmed
        case .unconfirmed: asked = nobodySaidDone
        }
        return "\(projectTitle) · \(count) criteria · \(stands) · \(asked) · seal \(seal)"
    }

    /// How a stale standing's first line opens.
    public static let changedSince =
        "The criteria changed after they were confirmed, so that confirmation no longer stands."
    public static let editEndsIt =
        "Editing any criterion ends this confirmation and Orbit will ask again."

    /// The one paragraph the card keeps: what a confirmation binds the project to, and what ends it.
    /// It is never dropped — it is the mechanism, and the reason this card is asked before the work
    /// rather than after it. A stale standing says first why it is being asked a second time.
    ///
    /// AND A PROJECT ALREADY RUNNING IS TOLD IT IN ITS OWN TENSE. "Once this starts" is the sentence
    /// for the project this card was written for — the plan is written and nothing has run. Said to
    /// one that is already handing work out it describes a beginning that happened some other day,
    /// which is the same defect as offering it a `Start` button: the card would be narrating a state
    /// the reader is not in. Which of the two it says is `started` — the same fact the meta line's
    /// third field and the action's label are read off, so all three agree by construction. Web's
    /// `acceptanceStartExplanation`, and `AcceptanceConfirmationCopyParityTests` reads both back out
    /// of it.
    public static func startExplanation(count: Int,
                                        standing: StandardSetConfirmationStanding?,
                                        started: Bool? = false) -> String {
        let again = standing?.state == .stale ? "\(changedSince) " : ""
        guard started == true else {
            return "\(again)Once this starts, Orbit derives done from these \(count) and from "
                + "nothing else. " + editEndsIt
        }
        return "\(again)Once this is confirmed, Orbit derives done from these \(count) and from "
            + "nothing else. " + editEndsIt
    }

    /// Whether the confirm button may be pressed. Both un-confirmed states offer it and it always
    /// sends the version standing NOW — never the one that was confirmed before. A standing that
    /// could not be read offers nothing, for the reason the weakening card's `unread` does.
    public static func answerable(_ standing: StandardSetConfirmationStanding?) -> Bool {
        guard let standing else { return false }
        return standing.state != .confirmed
    }

    /// Whether this card is still asking something — what the needs-you bar counts. The standing is
    /// the whole of it, and deliberately: what is open is the QUESTION, and only a confirmation
    /// answers that. Whether the project has been started is the other fact the meta line carries,
    /// and a project already running has this question open all the same. A standing that could not
    /// be read leaves it open, because a failed read is this device's problem and not an answer.
    public static func isOpen(_ standing: StandardSetConfirmationStanding?) -> Bool {
        guard let standing else { return true }
        return standing.state != .confirmed
    }

    /// Whether the card is drawn dimmed, whole: once the set is confirmed, and never for a standing
    /// that could not be read — the weakening card's rule (`CriteriaDecisions.isDimmed`).
    public static func isDimmed(_ standing: StandardSetConfirmationStanding?) -> Bool {
        !isOpen(standing)
    }

    /// Why the button is dead, or nil while it is live. Same rule as the other card: a reader
    /// looking at a disabled action is told which fact made it so.
    public static func staleExplanation(_ standing: StandardSetConfirmationStanding?) -> String? {
        guard let standing else {
            var out = "This card could not be re-read just now, so the version it would confirm "
            out += "cannot be named — and a confirmation that names no version is not one. The "
            out += "criteria themselves are untouched by this."
            return out
        }
        guard standing.state == .confirmed, let confirmation = standing.confirmation else {
            return nil
        }
        let seal = CriteriaDecisions.shortSeal(confirmation.criteriaDigest)
        var out = "Already confirmed, at another end, for seal \(seal) — the version standing now. "
        out += "There is nothing left to answer here; editing any criterion ends that confirmation "
        out += "and Orbit will ask again."
        return out
    }

    /// What a START records: how many criteria the project was started on.
    ///
    /// Read off the RECORD and never off the version standing now. Those are the same version
    /// exactly while the confirmation counts, and the whole point of the record is what it says when
    /// they are not: after an edit the standing names the new seal, and this line still has to name
    /// the one somebody actually signed. The seal it locked is in the fold (`receiptSeal`), where it
    /// is proof rather than the headline. Web's `acceptanceConfirmedLine`, word for word — one
    /// sentence, whether it is drawn the second the door answers or a week later on another device.
    public static func confirmedLine(_ confirmation: RecordedStandardSetConfirmation) -> String {
        let count = confirmation.criteriaMaterial.count
        return "You started the project on \(count) criteria"
    }

    /// …and what every other confirmation records: the project was running already, and the press
    /// confirmed a version of its criteria rather than starting it — with what that version changed
    /// since the confirmation before it, which the record now keeps (`changes`), so every device
    /// and every reload says the same. A record older than that keeps no changes and says the count
    /// alone. Web's `acceptanceReconfirmedLine`.
    public static func reconfirmedLine(_ confirmation: RecordedStandardSetConfirmation) -> String {
        let count = confirmation.criteriaMaterial.count
        let line = "You confirmed \(count) criteria"
        guard let changes = confirmation.changes else { return line }
        let moved = CriteriaChanges.summary(added: changes.added.count,
                                            stricter: changes.stricter.count,
                                            revised: changes.revised.count,
                                            removed: changes.removed.count)
        let unchanged = changes.unchanged.isEmpty ? "" : "\(changes.unchanged.count) unchanged"
        let summary = [moved, unchanged].filter { !$0.isEmpty }.joined(separator: ", ")
        return summary.isEmpty ? line : "\(line) · \(summary)"
    }

    /// Which of the two a record says: a confirmation that started the project carries what the
    /// start left it with (`startedWith`), and one that started nothing does not. Web's
    /// `acceptanceReceiptLine`.
    public static func receiptLine(_ confirmation: RecordedStandardSetConfirmation) -> String {
        confirmation.startedWith != nil
            ? confirmedLine(confirmation)
            : reconfirmedLine(confirmation)
    }

    // MARK: the fold — what this confirmation was about (docs/mocks/acceptance-receipt-fold)

    /// The fold's toggle, closed: what it opens and how much of it there is. Web's
    /// `acceptanceReceiptOpenLabel`.
    public static func receiptOpenLabel(count: Int) -> String {
        "What this confirmed · \(count) \(count == 1 ? "criterion" : "criteria")"
    }

    /// …and open. Web's `ACCEPTANCE_RECEIPT_CLOSE_LABEL`.
    public static let receiptCloseLabel = "Hide what this confirmed"

    /// A criterion whose confirmed words nothing kept: a record older than keeping them, about a
    /// criterion that has changed since. Web's `ACCEPTANCE_RECEIPT_WORDS_GONE`.
    public static let receiptWordsGone = "Its words are not on record"

    /// The tags after a criterion's words. Web's `ACCEPTANCE_RECEIPT_TAG_*`.
    public static let receiptTagNew = "new"
    public static let receiptTagEdited = "edited since"
    public static let receiptTagRemoved = "removed since"

    /// Under a record older than keeping the words. Web's `ACCEPTANCE_RECEIPT_WORDING_NOT_KEPT`.
    public static let receiptWordingNotKept =
        "This confirmation was recorded before Orbit kept the wording. Criteria that still match "
        + "it show their words today, which are the same words."

    /// …and, after it, how many of those criteria have changed and lost the words that were
    /// confirmed. Web's `acceptanceReceiptWordsGone`, leading space included.
    public static func receiptWordsGoneSentence(_ count: Int) -> String {
        count == 1
            ? " One criterion has changed since and its old words are gone."
            : " \(count) criteria have changed since and their old words are gone."
    }

    /// Under a record whose words were kept, once some of them have moved: which, by number.
    /// Web's `acceptanceReceiptMovedNote`.
    public static func receiptMovedNote(_ ordinals: [Int]) -> String {
        let sorted = ordinals.sorted()
        let who: String
        if sorted.count == 1 {
            who = "Criterion \(sorted[0]) has"
        } else {
            let rest = sorted.dropLast().map(String.init).joined(separator: ", ")
            who = "Criteria \(rest) and \(sorted[sorted.count - 1]) have"
        }
        return "These are the words you confirmed. \(who) changed since; Orbit asks about the "
            + "criteria standing now on its own card."
    }

    /// The last line of the fold: the version this record names, as proof. Web's
    /// `acceptanceReceiptSeal`.
    public static func receiptSeal(_ confirmation: RecordedStandardSetConfirmation) -> String {
        "Seal \(CriteriaDecisions.shortSeal(confirmation.criteriaDigest))"
    }

    /// The note under the fold's list, or nil when there is nothing to say. Web's
    /// `acceptanceReceiptNote`.
    public static func receiptNote(_ confirmation: RecordedStandardSetConfirmation) -> String? {
        let criteria = confirmation.criteria
        if !confirmation.wordingRecorded {
            let gone = criteria.filter { $0.text == nil }.count
            return receiptWordingNotKept + (gone > 0 ? receiptWordsGoneSentence(gone) : "")
        }
        let moved = criteria.filter { $0.since != .unchanged }.compactMap(\.ordinal)
        return moved.isEmpty ? nil : receiptMovedNote(moved)
    }

    /// The record's heading: the two words the receipts Orbit already draws into a conversation use
    /// (`CriteriaDecisions.recordedHeading`), because it is the same thing — an answer to a question
    /// this conversation asked. Web's `ACCEPTANCE_RECEIPT_HEADING`.
    public static let receiptHeading = "Decision recorded"

    /// Who signed it, under the line above: the browser's own words for the same two facts
    /// (`acceptanceReceiptStamp`). The time is passed in, for `OwnerConfirmations.receiptLine`'s
    /// reason — formatting a clock is the platform's business and not a contract between the two
    /// ends — and a moment this client cannot read is left off rather than rendered as a dangling
    /// preposition.
    public static func receiptStamp(_ time: String?) -> String {
        guard let time else { return "by you" }
        return "by you at \(time)"
    }

    /// One confirmation this console draws as a record.
    public struct Receipt: Equatable, Sendable, Identifiable {
        public let confirmation: RecordedStandardSetConfirmation

        public init(confirmation: RecordedStandardSetConfirmation) {
            self.confirmation = confirmation
        }

        /// The door's own clock — see `CriteriaDecisions.Receipt.moment`.
        public var moment: String { confirmation.confirmedAt }

        /// The row this record is drawn in — the card's own address rather than a second spelling of
        /// it, so the id the console dedupes on and the id the transcript draws cannot drift.
        public var id: String {
            DeliveredDecisionCard(kind: .acceptanceConfirmationReceipt(confirmed: confirmation)).id
        }
    }

    /// The record this conversation draws, or nothing: a confirmation on record — current or
    /// superseded by an edit, both of which happened. A moment older than every loaded row is not
    /// dropped here: the record carries its own `confirmedAt`, and `TranscriptRows.build` puts it at
    /// the head of the window when that moment is since conversation creation but above it (`ReceiptAnchor.Placement`).
    ///
    /// Drawn from the READ and not from the window that pressed. A press kept as this window's own
    /// state lasted exactly as long as the console did: the record of it was gone on the next open,
    /// on the device that made it and on every device that did not.
    public static func receipt(standing: StandardSetConfirmationStanding?) -> Receipt? {
        guard let confirmation = standing?.confirmation else { return nil }
        return Receipt(confirmation: confirmation)
    }

    // MARK: talking about the plan before starting it

    /// What the composer's bar says it is about to talk about, ahead of the project's own title.
    public static let planChangePrefix = "Talking about this plan: "
    /// What the armed composer asks for. A message, not an answer: no door is waiting on it.
    public static let planChangePlaceholder = "What should done mean instead?"

    /// What the armed composer asks for, by the card that armed it: the start card asks what should
    /// change before the project starts, the change card what should change about the new criteria,
    /// and this card what done should mean instead. Web's `acceptancePlanChangePlaceholder`.
    public static func planChangePlaceholder(for question: SettlementQuestion) -> String {
        switch question {
        case .start:          return StartProject.chatPlaceholder
        case .criteriaChange: return CriteriaChanges.chatPlaceholder
        case .confirmation:   return planChangePlaceholder
        }
    }

    /// What the next send carries ahead of the typed message: the plan as it stands, named by its
    /// seal.
    ///
    /// The other three armed replies answer a call that is blocking on them, so their door already
    /// knows what the reply is about. This one starts an ordinary turn at an idle agent, which knows
    /// none of it — so the version being discussed rides with the message rather than being looked
    /// up, and the seal is in it so a reply about a set that has since moved can be told apart from
    /// one about this one.
    ///
    /// A started project's criteria are being worked against while the change card asks about them,
    /// so ITS context does not say that no work has started — it says the project keeps running.
    public static func planChangeContext(projectTitle: String, criteriaDigest: String,
                                         criteria: [String],
                                         question: SettlementQuestion = .confirmation) -> String {
        let numbered = criteria.enumerated()
            .map { "\($0.offset + 1). \($0.element)" }
            .joined(separator: "\n")
        let seal = CriteriaDecisions.shortSeal(criteriaDigest)
        var out = "About the acceptance criteria of “\(projectTitle)” — the \(criteria.count) that "
        if question == .criteriaChange {
            out += "stand now, at seal \(seal), which changed after the owner "
            out += "confirmed them while the project keeps running:\n\n\(numbered)"
            return out
        }
        out += "stand now, at seal \(seal), which nobody has confirmed and which "
        out += "no work has started against:\n\n\(numbered)"
        return out
    }
}

/// Which of the three questions a coordinator conversation's settlement card is asking: start this
/// project, confirm the criteria that changed since it started, or — for a started project nobody
/// ever confirmed — confirm them at all. Web's `SettlementQuestion`.
public enum SettlementQuestion: String, Equatable, Sendable {
    case start = "START"
    case criteriaChange = "CRITERIA_CHANGE"
    case confirmation = "CONFIRMATION"
}

/// The confirmation door's body: the version being confirmed, and nothing else.
public struct ConfirmAcceptanceCriteriaRequest: Codable, Equatable, Sendable {
    public let criteriaDigest: String

    public init(criteriaDigest: String) {
        self.criteriaDigest = criteriaDigest
    }
}
