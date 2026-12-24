import Foundation

// An exception item's DELIVERY to the coordinator, as the control plane recorded it beside the
// turn's echo (`openItemDelivery`, apiserver `runner-api/control-plane-note.ts`).
//
// The delivery itself is a paragraph of prose written for the AGENT: it names the tools to call and
// the ids to call them with, and it says out loud that the platform will not retry. Until the
// payload existed that paragraph was all the record held — the fields the item was opened with (its
// kind, its title, the files a merge conflicted on, the doors that exist) were rendered into the
// words and dropped — so a client had nothing to draw it from but the words, and drew the whole
// delivery as a message the reader had typed.
//
// The web reads the same payload with `parseOpenItemDelivery` (src/web/src/lib/openItemDelivery.ts)
// and draws it as `OpenItemDeliveryCard.tsx`. This is that rule for iOS and macOS, which share
// OrbitKit: the same fields, the same defaults, the same three keys that make a payload a card at
// all — and a payload that is not a card parses as NOTHING rather than as half a card, which is
// what leaves a delivery with no payload (every event stored before this existed) drawn exactly as
// it was before. Neither end compiles the other, so `OpenItemDeliveryCopyParityTests` is what holds
// the two to each other.
//
// Nothing here is derived from the prose. Nothing on this client identifies a delivery by the shape
// of its text — the web walked that road and came back (lib/deliveredMessage.ts), and a reader that
// half-recognised a paragraph would draw half a card.

/// Where the work an item is about has landed, as merge receipts answer it — the three-valued fold
/// of §2.7.
public enum OpenItemDeliveryLanding: String, Sendable, Equatable, Codable, CaseIterable {
    case onUpstream = "ON_UPSTREAM"
    case onIntegrationLine = "ON_INTEGRATION_LINE"
    /// No receipt is no EVIDENCE, never a denial: work lands by paths that leave no row behind.
    case notKnown = "NOT_KNOWN"
}

/// The task an item is about, and the attempt that opened it. Absent for a promotion's item, which
/// is about no task at all.
public struct OpenItemDeliveryTask: Sendable, Equatable, Codable {
    public let id: String
    public let title: String
    public let sessionId: String?

    public init(id: String, title: String, sessionId: String? = nil) {
        self.id = id
        self.title = title
        self.sessionId = sessionId
    }
}

/// The check that disagreed on the combined tree (`INTEGRATION_CHECK_FAILED`).
public struct OpenItemDeliveryCheck: Sendable, Equatable, Codable {
    public let name: String
    public let exitCode: Int?
    public let expectedExitCode: Int?

    public init(name: String, exitCode: Int? = nil, expectedExitCode: Int? = nil) {
        self.name = name
        self.exitCode = exitCode
        self.expectedExitCode = expectedExitCode
    }
}

/// Why an attempt failed, and where its chain stands (`TASK_FAILED`).
public struct OpenItemDeliveryFailure: Sendable, Equatable, Codable {
    public let how: String?
    public let exitCode: Int?
    public let expectedExitCode: Int?
    public let attempt: Int
    public let limit: Int

    public init(how: String? = nil, exitCode: Int? = nil, expectedExitCode: Int? = nil,
                attempt: Int, limit: Int) {
        self.how = how
        self.exitCode = exitCode
        self.expectedExitCode = expectedExitCode
        self.attempt = attempt
        self.limit = limit
    }
}

/// What the platform knew about the landing when it handed the item over.
public struct OpenItemDeliveryLandingFacts: Sendable, Equatable, Codable {
    /// Merge receipts the task has, of any result. Zero is "no evidence", never "not landed".
    public let receipts: Int
    public let state: OpenItemDeliveryLanding
    /// The branch "on main" means for this project, and the line its tasks land on (§1.4).
    public let upstream: String
    public let integration: String

    public init(receipts: Int, state: OpenItemDeliveryLanding, upstream: String, integration: String) {
        self.receipts = receipts
        self.state = state
        self.upstream = upstream
        self.integration = integration
    }
}

/// One exception item's delivery, as the control plane recorded it — a SNAPSHOT of what the platform
/// knew when it handed the item over, and every field either a column of the item's row or `landing`,
/// read once from the merge receipts of the task it is about.
///
/// Mirrors `@orbit/shared`'s `OpenItemDeliveryCard`, the one declaration both clients read (§7.0).
public struct OpenItemDelivery: Sendable, Equatable, Codable {
    /// The item, in the uuid spelling every other read of one uses.
    public let itemId: String
    public let kind: ProjectOpenItemKind
    public let title: String
    public let task: OpenItemDeliveryTask?
    /// The files a conflicting merge reported. Empty for every other kind.
    public let files: [String]
    /// The branch an integration was moving work into, when the item recorded one.
    public let targetRef: String?
    public let check: OpenItemDeliveryCheck?
    /// The code an integration job ended with (`INTEGRATION_ERROR`).
    public let errorCode: String?
    public let failure: OpenItemDeliveryFailure?
    /// The doors that exist for this item, as the server decides them (§4.8) — the raw
    /// `OpenItemAction` values, kept here so a payload round-trips; the card no longer names them,
    /// because the doors are pressed on the item's own card.
    public let actions: [String]
    public let landing: OpenItemDeliveryLandingFacts?
    /// The landing session this failure came from (§2.9 LS1), if the network recorded one: the
    /// card's "Open the landing ↗". Nil for a payload an older server recorded.
    public let landingSessionId: String?

    public init(itemId: String, kind: ProjectOpenItemKind, title: String,
                task: OpenItemDeliveryTask? = nil, files: [String] = [], targetRef: String? = nil,
                check: OpenItemDeliveryCheck? = nil, errorCode: String? = nil,
                failure: OpenItemDeliveryFailure? = nil, actions: [String] = [],
                landing: OpenItemDeliveryLandingFacts? = nil,
                landingSessionId: String? = nil) {
        self.itemId = itemId
        self.kind = kind
        self.title = title
        self.task = task
        self.files = files
        self.targetRef = targetRef
        self.check = check
        self.errorCode = errorCode
        self.failure = failure
        self.actions = actions
        self.landing = landing
        self.landingSessionId = landingSessionId
    }

    /// The card a `user` event's payload carries, or nil for the ordinary case: a turn that is
    /// nobody's delivery (and every delivery stored before the payload existed) keeps its old
    /// reading, drawn as the message it has always been.
    ///
    /// A card names the item it is about, what kind it is and what it is called: those three are what
    /// makes it one, and a payload missing any of them is not drawn at all — never half a card. Every
    /// other field is optional and defaults, exactly as the web's reader defaults it.
    public static func parse(_ payload: JSONValue) -> OpenItemDelivery? {
        parseCard(payload["openItemDelivery"])
    }

    /// The same reading for the card itself rather than a payload that carries it: the queued-turn
    /// projection (`QueuedTurnInfo.openItemDelivery`) hands over the object the echo would have put
    /// under that key, and one function reads both so the card a client draws while the delivery
    /// waits is the very card the echo is drawn as. A value that is not an object, or one missing
    /// the three fields that make a card one, is nil — never half a card.
    public static func parseCard(_ value: JSONValue?) -> OpenItemDelivery? {
        guard case .object(let card)? = value,
              let itemId = nonEmptyString(card["itemId"]),
              let kind = card["kind"]?.stringValue,
              let title = nonEmptyString(card["title"]) else { return nil }
        return OpenItemDelivery(
            itemId: itemId,
            // A kind this build does not know is drawn under the card's generic header rather than
            // failing the read that carried it — the same way the web's label table degrades.
            kind: ProjectOpenItemKind(rawValue: kind) ?? .unknown,
            title: title,
            task: task(card["task"]),
            files: strings(card["files"]),
            targetRef: nonEmptyString(card["targetRef"]),
            check: check(card["check"]),
            errorCode: nonEmptyString(card["errorCode"]),
            failure: failure(card["failure"]),
            actions: strings(card["actions"]),
            landing: landing(card["landing"]),
            landingSessionId: nonEmptyString(card["landingSessionId"]))
    }

    private static func nonEmptyString(_ value: JSONValue?) -> String? {
        guard let text = value?.stringValue, !text.isEmpty else { return nil }
        return text
    }

    private static func strings(_ value: JSONValue?) -> [String] {
        guard case .array(let elements)? = value else { return [] }
        return elements.compactMap { $0.stringValue }
    }

    private static func task(_ value: JSONValue?) -> OpenItemDeliveryTask? {
        guard case .object(let fields)? = value,
              let id = nonEmptyString(fields["id"]),
              // The title is required to BE a string; an empty one is a title the item did not have.
              let title = fields["title"]?.stringValue else { return nil }
        return OpenItemDeliveryTask(id: id, title: title,
                                    sessionId: nonEmptyString(fields["sessionId"]))
    }

    private static func check(_ value: JSONValue?) -> OpenItemDeliveryCheck? {
        guard case .object(let fields)? = value, let name = nonEmptyString(fields["name"]) else {
            return nil
        }
        return OpenItemDeliveryCheck(name: name, exitCode: fields["exitCode"]?.intValue,
                                     expectedExitCode: fields["expectedExitCode"]?.intValue)
    }

    private static func failure(_ value: JSONValue?) -> OpenItemDeliveryFailure? {
        guard case .object(let fields)? = value,
              let attempt = fields["attempt"]?.intValue,
              let limit = fields["limit"]?.intValue else { return nil }
        return OpenItemDeliveryFailure(how: nonEmptyString(fields["how"]),
                                       exitCode: fields["exitCode"]?.intValue,
                                       expectedExitCode: fields["expectedExitCode"]?.intValue,
                                       attempt: attempt, limit: limit)
    }

    private static func landing(_ value: JSONValue?) -> OpenItemDeliveryLandingFacts? {
        guard case .object(let fields)? = value,
              let receipts = fields["receipts"]?.intValue,
              let raw = fields["state"]?.stringValue,
              let state = OpenItemDeliveryLanding(rawValue: raw) else { return nil }
        // A branch the payload left out means "main", which is what the fold means by an upstream
        // nobody named — the web's reader defaults them the same way.
        return OpenItemDeliveryLandingFacts(
            receipts: receipts, state: state,
            upstream: fields["upstream"]?.stringValue ?? "main",
            integration: fields["integration"]?.stringValue ?? "main")
    }
}

/// What the card says, in the web's own words: `OpenItemDeliveryCard.tsx`, which
/// `OpenItemDeliveryCopyParityTests` holds the other end to. Nothing here is derived from the prose.
public enum OpenItemDeliveryCard {
    /// How many conflicting files the card lists before folding the rest away.
    public static let filesShown = 3

    /// The header every delivery is drawn under — what the turn is, before what it is about.
    public static let header = "Exception item"

    public static func header(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.openItemHeader) }
    public static func taskLabel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.openItemTaskLabel) }

    /// What opened the item, named the way the rest of the product names it.
    public static func kindLabel(_ kind: ProjectOpenItemKind, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch kind {
        case .integrationConflict:    return l10n.t(OrbitL10n.Sessions.openItemKindConflict)
        case .integrationCheckFailed: return l10n.t(OrbitL10n.Sessions.openItemKindCheckFailed)
        case .integrationError:       return l10n.t(OrbitL10n.Sessions.openItemKindIntegrationError)
        case .taskFailed:             return l10n.t(OrbitL10n.Sessions.openItemKindTaskFailed)
        case .checkUnavailable:       return l10n.t(OrbitL10n.Sessions.openItemKindCheckUnavailable)
        case .promotionApproval:      return l10n.t(OrbitL10n.Sessions.openItemKindPromotionApproval)
        case .coordinatorQuestion:    return l10n.t(OrbitL10n.Sessions.openItemKindCoordinatorQuestion)
        case .fusePaused:             return l10n.t(OrbitL10n.Sessions.openItemKindFusePaused)
        case .deliveryReview:         return header(l10n)
        case .landingLeaseExpired:    return header(l10n)
        case .landingUnobserved:      return header(l10n)
        case .landedWithoutConfirmation: return header(l10n)
        case .unknown:                return header(l10n)
        }
    }

    /// Why an attempt failed, in the words a reader acts on.
    public static func how(_ how: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch how {
        case "ACCEPTANCE_EXIT_MISMATCH":
            return l10n.t(OrbitL10n.Sessions.openItemHowExitMismatch)
        case "RUN_FAILED":
            return l10n.t(OrbitL10n.Sessions.openItemHowRunFailed)
        case "RUNNER_FINALIZED_FAILED":
            return l10n.t(OrbitL10n.Sessions.openItemHowRunnerFinalizedFailed)
        case "REAPED_API_ERROR":
            return l10n.t(OrbitL10n.Sessions.openItemHowReapedApiError)
        case "ATTEMPT_LOST_RUNNER_OFFLINE":
            return l10n.t(OrbitL10n.Sessions.openItemHowLostOffline)
        case "ATTEMPT_LOST_RUNTIME_NOT_INITIALIZED":
            return l10n.t(OrbitL10n.Sessions.openItemHowLostRuntime)
        case "ATTEMPT_LOST_CHECKOUT_NOT_PREPARED":
            return l10n.t(OrbitL10n.Sessions.openItemHowLostCheckout)
        case "REPORTED_FAILED":
            return l10n.t(OrbitL10n.Sessions.openItemHowReportedFailed)
        default:
            return l10n.t(OrbitL10n.Sessions.openItemHowTaskFailed)
        }
    }

    /// The one line that says what happened, out of the kind's own fields. Nil for a kind whose
    /// fields say nothing more than the title already did.
    public static func headline(_ card: OpenItemDelivery, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let target = card.targetRef.map { l10n.t(OrbitL10n.Sessions.openItemIntoTarget, ["target": .text($0)]) } ?? ""
        if card.kind == .taskFailed, let failure = card.failure {
            let exit = failure.exitCode.map {
                l10n.t(OrbitL10n.Sessions.openItemExitDetail,
                       ["exit": .text(String($0)), "expected": .text(String(failure.expectedExitCode ?? 0))])
            } ?? ""
            return l10n.t(OrbitL10n.Sessions.openItemTaskFailedHeadline, [
                "how": .text(how(failure.how, l10n: l10n)),
                "exit": .text(exit),
                "attempt": .text(String(failure.attempt)),
                "limit": .text(String(failure.limit)),
            ])
        }
        if card.kind == .integrationConflict {
            let raw = card.targetRef ?? ""
            let branch = raw.hasPrefix("refs/heads/")
                ? String(raw.dropFirst("refs/heads/".count)) : raw
            if !branch.isEmpty {
                return l10n.t(OrbitL10n.Sessions.openItemConflictBranch, ["branch": .text(branch)])
            }
            return l10n.t(OrbitL10n.Sessions.openItemConflictNoBranch)
        }
        if card.kind == .integrationCheckFailed, let check = card.check {
            return l10n.t(OrbitL10n.Sessions.openItemCheckFailedHeadline, [
                "name": .text(check.name),
                "exit": .text(check.exitCode.map(String.init) ?? "?"),
                "expected": .text(check.expectedExitCode.map(String.init) ?? "?"),
            ])
        }
        if card.kind == .integrationError {
            return l10n.t(OrbitL10n.Sessions.openItemIntegrationErrorHeadline, [
                "error": .text(card.errorCode ?? l10n.t(OrbitL10n.Sessions.openItemAnError)),
                "into": .text(target),
            ])
        }
        if card.kind == .deliveryReview {
            return l10n.t(OrbitL10n.Sessions.openItemDeliveryReviewHeadline)
        }
        return nil
    }

    public static func landingLine(_ card: OpenItemDelivery, l10n: OrbitL10n = OrbitL10n(.en)) -> (text: String, landed: Bool)? {
        guard let landing = card.landing else { return nil }
        switch landing.state {
        case .onUpstream:
            return (l10n.t(OrbitL10n.Sessions.openItemLandingOnUpstream, ["upstream": .text(landing.upstream)]), true)
        case .onIntegrationLine:
            return (l10n.t(OrbitL10n.Sessions.openItemLandingOnIntegration,
                           ["integration": .text(landing.integration), "upstream": .text(landing.upstream)]), true)
        case .notKnown:
            let receipts = landing.receipts
            let text = receipts == 0
                ? l10n.t(OrbitL10n.Sessions.openItemLandingNoReceipts)
                : l10n.t(OrbitL10n.Sessions.openItemLandingReceipts,
                         ["count": .number(receipts), "upstream": .text(landing.upstream)])
            return (text, false)
        }
    }

    /// The row's name on the card's head. A kind the payload did not put a state under still has a
    /// title, so the header alone names the turn.
    public static let openTask = "Open the task ↗"
    public static let openSession = "Open the failed session ↗"
    /// The third link, after the two main's card already had (board v4 06 b): the landing this
    /// attempt belongs to. A delivery whose item recorded no landing draws nothing.
    public static let openLanding = "Open the landing ↗"

    public static func openTask(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.openItemOpenTask) }
    public static func openSession(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.openItemOpenSession) }
    public static func goToItemCard(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.openItemGoToCard) }
    public static func itemCardNotHere(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.openItemCardNotHere) }
    public static func undelivered(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.ownerAnswerUndelivered) }
    public static func rawSummary(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.ownerAnswerTold) }

    /// The link to the item's own card, where its doors are pressed (board card-ui-polish ②): this
    /// card is the notice, that one is where the item is acted on. A conversation that does not hold
    /// that card says so instead.
    public static let goToItemCard = "Go to the item card ↑"
    public static let itemCardNotHere = "The item card is not in this conversation."

    /// Where `Open the landing ↗` goes, or nil for a payload an older server recorded.
    public static func landingLink(_ card: OpenItemDelivery) -> URL? {
        guard let id = card.landingSessionId, !id.isEmpty else { return nil }
        return URL(string: "orbit-session:\(PublicID.toPublic(id))")
    }
    /// The foot line: when the item was sent to the coordinator, in the person's own words.
    public static let sentToCoordinator = "Sent to the coordinator"
    public static let undelivered = "The session has not confirmed it received this."
    /// The fold the paragraph the agent read stays behind — and, since the agent is the only reader
    /// of the item's id, the id now lives inside it.
    public static let rawSummary = "What the coordinator was told"

    /// "Show 2 more files" / "Show fewer files". Nil when every file the item named is already on
    /// screen, which is also what keeps the button off a card that conflicted on none.
    public static func filesToggle(total: Int, expanded: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard total > filesShown else { return nil }
        return expanded
            ? l10n.t(OrbitL10n.Sessions.openItemShowFewerFiles)
            : l10n.t(OrbitL10n.Sessions.openItemShowMoreFiles, ["count": .number(total - filesShown)])
    }

    /// "Sent to the coordinator · 3m ago", or nil for a delivery with no clock — a line about when
    /// it was sent says nothing when nobody recorded when.
    public static func meta(_ card: OpenItemDelivery, ts: String? = nil, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let ts, let relative = RelativeTime.format(ts, now: now) else { return nil }
        return l10n.t(OrbitL10n.Sessions.ownerAnswerSent, ["time": .text(l10n.agoWords(relative))])
    }

    /// "Item 34ShSQc0zVFxWSokxZive", the id line inside the disclosure. The id is drawn in the public
    /// spelling the web draws it in, and is kept as it arrived when it is in neither spelling.
    public static func rawItemId(_ card: OpenItemDelivery, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.openItemItemId, ["id": .text(PublicID.toPublic(card.itemId))])
    }

    /// The task this item is about, as the app's own `orbit-task:` door — nil when the item is about
    /// no task (a promotion's), or when the id cannot name one.
    public static func taskLink(_ card: OpenItemDelivery) -> URL? {
        link(card.task?.id, scheme: "orbit-task")
    }

    /// The session that opened the item, for the reader who wants the run itself.
    public static func sessionLink(_ card: OpenItemDelivery) -> URL? {
        link(card.task?.sessionId, scheme: "orbit-session")
    }

    private static func link(_ id: String?, scheme: String) -> URL? {
        guard let id, PublicID.toUUID(id) != nil else { return nil }
        return URL(string: "\(scheme):\(id)")
    }
}
