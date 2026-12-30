import Foundation

/// Marker family returned by `GET /sessions/:id/events/page` (`markers[]`), matching
/// `TIMELINE_MARKER_KINDS` in `src/shared/src/timelineMarkers.ts`.
///
/// Unknown future kinds decode cleanly into `.unknown(raw)` so a newer server never breaks
/// page decoding on older Apple clients.
public enum TimelineMarkerKind: Equatable, Hashable, Sendable, Codable {
    case criteriaDecisionReceipt
    case evidenceDecisionReceipt
    case acceptanceConfirmationReceipt
    case ownerDecisionReceipt
    case reviewerReturn
    case promotionReceipt
    case promotionBlocked
    case closedQuestion
    case projectDoneReceipt
    case permissionModeChange
    case permissionModeRefusal
    case openItem
    case ownerRequest
    case crossingBatch
    case scheduleCard
    case scheduleRecord
    case scheduleRunReport
    case unknown(String)

    public var rawValue: String {
        switch self {
        case .criteriaDecisionReceipt:       return "criteria_decision_receipt"
        case .evidenceDecisionReceipt:       return "evidence_decision_receipt"
        case .acceptanceConfirmationReceipt: return "acceptance_confirmation_receipt"
        case .ownerDecisionReceipt:          return "owner_decision_receipt"
        case .reviewerReturn:                return "reviewer_return"
        case .promotionReceipt:              return "promotion_receipt"
        case .promotionBlocked:              return "promotion_blocked"
        case .closedQuestion:                return "closed_question"
        case .projectDoneReceipt:            return "project_done_receipt"
        case .permissionModeChange:          return "permission_mode_change"
        case .permissionModeRefusal:         return "permission_mode_refusal"
        case .openItem:                      return "open_item"
        case .ownerRequest:                  return "owner_request"
        case .crossingBatch:                 return "crossing_batch"
        case .scheduleCard:                  return "schedule_card"
        case .scheduleRecord:                return "schedule_record"
        case .scheduleRunReport:             return "schedule_run_report"
        case .unknown(let raw):              return raw
        }
    }

    public init(rawValue: String) {
        self = Self.known(rawValue) ?? .unknown(rawValue)
    }

    public static func known(_ raw: String) -> TimelineMarkerKind? {
        switch raw {
        case "criteria_decision_receipt":       return .criteriaDecisionReceipt
        case "evidence_decision_receipt":       return .evidenceDecisionReceipt
        case "acceptance_confirmation_receipt": return .acceptanceConfirmationReceipt
        case "owner_decision_receipt":          return .ownerDecisionReceipt
        case "reviewer_return":                 return .reviewerReturn
        case "promotion_receipt":               return .promotionReceipt
        case "promotion_blocked":               return .promotionBlocked
        case "closed_question":                 return .closedQuestion
        case "project_done_receipt":            return .projectDoneReceipt
        case "permission_mode_change":          return .permissionModeChange
        case "permission_mode_refusal":         return .permissionModeRefusal
        case "open_item":                       return .openItem
        case "owner_request":                   return .ownerRequest
        case "crossing_batch":                  return .crossingBatch
        case "schedule_card":                   return .scheduleCard
        case "schedule_record":                 return .scheduleRecord
        case "schedule_run_report":             return .scheduleRunReport
        default:                                return nil
        }
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        let raw = try c.decode(String.self)
        self.init(rawValue: raw)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }
}

/// Server-computed placement of a `TimelineMarker` within its page:
/// - `.head`: render before the first event of page 1 (emitted ONLY when `before == nil`)
/// - `.seq(Int)`: render immediately after the transcript item covering or preceding `seq`.
public enum TimelineMarkerPlacement: Equatable, Hashable, Sendable, Codable, Comparable {
    case head
    case seq(Int)

    public var seqValue: Int? {
        if case .seq(let n) = self { return n }
        return nil
    }

    public static func < (lhs: TimelineMarkerPlacement, rhs: TimelineMarkerPlacement) -> Bool {
        switch (lhs, rhs) {
        case (.head, .head):       return false
        case (.head, .seq):        return true
        case (.seq, .head):        return false
        case (.seq(let a), .seq(let b)): return a < b
        }
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let seq = try? c.decode(Int.self) {
            self = .seq(seq)
            return
        }
        let str = try c.decode(String.self)
        if str == "head" {
            self = .head
            return
        }
        if let seq = Int(str) {
            self = .seq(seq)
            return
        }
        throw DecodingError.dataCorruptedError(in: c, debugDescription: "Invalid TimelineMarkerPlacement: \(str)")
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .head:        try c.encode("head")
        case .seq(let n):  try c.encode(n)
        }
    }
}

/// Sanitized, read-only display metadata carried on a `TimelineMarker`.
/// Never carries `commitToken`, `crossingKey`, secret values, or owner-only action credentials.
public struct TimelineMarkerSummary: Equatable, Sendable, Codable {
    public let title: String
    public let outcome: String?
    public let detail: String?
    public let live: Bool?
    public let meta: [String: JSONValue]?

    public init(title: String, outcome: String? = nil, detail: String? = nil,
                live: Bool? = nil, meta: [String: JSONValue]? = nil) {
        self.title = title
        self.outcome = outcome
        self.detail = detail
        self.live = live
        self.meta = meta
    }
}

/// Server-projected timeline marker ("pointer-from-page, state-from-door", Tier 2 Option B2).
///
/// `GET /sessions/:id/events/page` returns `markers` for the page's time slice. Clients place
/// records and mid-stream cards strictly by `afterSeq` and hydrate live standing, actions, and
/// `commitToken`s from authenticated control-plane reads by `refId`.
public struct TimelineMarker: Identifiable, Equatable, Sendable, Codable {
    /// Stable marker identifier (`<kind>:<refId>`), usable directly in `?around=<markerId>`.
    public let id: String
    public let kind: TimelineMarkerKind
    public let refId: String
    /// ISO 8601 UTC timestamp of the moment this marker belongs to (tie-break ordering only).
    public let at: String
    public let afterSeq: TimelineMarkerPlacement
    public let summary: TimelineMarkerSummary?

    public init(id: String? = nil, kind: TimelineMarkerKind, refId: String, at: String,
                afterSeq: TimelineMarkerPlacement, summary: TimelineMarkerSummary? = nil) {
        self.id = id ?? Self.id(kind: kind, refId: refId)
        self.kind = kind
        self.refId = refId
        self.at = at
        self.afterSeq = afterSeq
        self.summary = summary
    }

    /// Build the canonical `<kind>:<refId>` marker id used across page responses and `?around=`.
    public static func id(kind: TimelineMarkerKind, refId: String) -> String {
        "\(kind.rawValue):\(refId)"
    }

    /// Parse `<kind>:<refId>` into its components, or nil when `value` is not a known marker id.
    public static func parseID(_ value: String) -> (kind: TimelineMarkerKind, refId: String)? {
        guard let sep = value.firstIndex(of: ":"),
              sep > value.startIndex else { return nil }
        let afterSep = value.index(after: sep)
        guard afterSep < value.endIndex else { return nil }
        let kindRaw = String(value[..<sep])
        guard let kind = TimelineMarkerKind.known(kindRaw) else { return nil }
        let refId = String(value[afterSep...])
        guard !refId.isEmpty, refId.trimmingCharacters(in: .whitespacesAndNewlines) == refId else {
            return nil
        }
        return (kind, refId)
    }

    /// Whether `value` is a valid ISO 8601 timestamp accepted by `GET /sessions/:id/events/page?around=`.
    public static func isIsoTimestamp(_ value: String) -> Bool {
        // Matches server ISO_TIMESTAMP_RE: YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)
        guard value.count >= 20, value.count <= 40,
              value.contains("T"),
              value.range(of: #"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$"#,
                          options: .regularExpression) != nil else { return false }
        return ThinkingSummary.date(value) != nil
    }

    /// Canonical chronological sort matching server `compareTimelineMarkers`:
    /// `afterSeq` ascending (`head` first), then `at` ascending, then `id` ascending.
    public static func compare(_ a: TimelineMarker, _ b: TimelineMarker) -> Bool {
        if a.afterSeq != b.afterSeq { return a.afterSeq < b.afterSeq }
        let aTime = ThinkingSummary.date(a.at)
        let bTime = ThinkingSummary.date(b.at)
        if let aTime, let bTime, aTime != bTime { return aTime < bTime }
        if a.at != b.at { return a.at < b.at }
        return a.id < b.id
    }

    /// Merge `incoming` page markers into `existing` across `tail`, `loadOlder`, `loadNewer`,
    /// `?around=`, and `trimOlder`.
    /// - Deduplicates by `id` (incoming wins on update).
    /// - Drops `.head` markers whenever `canPageOlder == true` (page 1 not loaded).
    /// - Optionally drops `.seq(s)` markers outside `[minSeq, maxSeq]` when trimming a window.
    public static func merge(_ existing: [TimelineMarker],
                             with incoming: [TimelineMarker],
                             canPageOlder: Bool,
                             minSeq: Int? = nil,
                             maxSeq: Int? = nil) -> [TimelineMarker] {
        var byID: [String: TimelineMarker] = [:]
        byID.reserveCapacity(existing.count + incoming.count)
        for marker in existing { byID[marker.id] = marker }
        for marker in incoming { byID[marker.id] = marker }
        var kept: [TimelineMarker] = []
        kept.reserveCapacity(byID.count)
        for marker in byID.values {
            switch marker.afterSeq {
            case .head:
                if canPageOlder { continue }
            case .seq(let s):
                if let minSeq, s < minSeq { continue }
                if let maxSeq, s > maxSeq { continue }
            }
            kept.append(marker)
        }
        kept.sort(by: compare)
        return kept
    }

    /// Project a `permission_mode_change` marker into `SessionPermissionModeChange` without
    /// hitting `GET /sessions/:id/permission-mode-changes`.
    public func toPermissionModeChange() -> SessionPermissionModeChange? {
        guard kind == .permissionModeChange else { return nil }
        let meta = summary?.meta
        let seq = meta?["seq"]?.intValue ?? Int(refId)
        guard let toMode = meta?["toMode"]?.stringValue ?? summary?.outcome, !toMode.isEmpty,
              let cause = meta?["cause"]?.stringValue, !cause.isEmpty else { return nil }
        return SessionPermissionModeChange(
            fromMode: meta?["fromMode"]?.stringValue,
            toMode: toMode,
            cause: cause,
            client: meta?["client"]?.stringValue,
            at: at,
            seq: seq,
            requestedMode: meta?["requestedMode"]?.stringValue,
            reason: meta?["reason"]?.stringValue
        )
    }

    /// Project a `permission_mode_refusal` marker into `PermissionModeRefusal`.
    public func toPermissionModeRefusal() -> PermissionModeRefusal? {
        guard kind == .permissionModeRefusal else { return nil }
        let meta = summary?.meta
        guard let seq = meta?["seq"]?.intValue ?? Int(refId) ?? afterSeq.seqValue,
              let mode = meta?["mode"]?.stringValue, !mode.isEmpty else { return nil }
        let requested = meta?["requested"]?.stringValue ?? PermissionMode.auto.rawValue
        let reason = (summary?.detail ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return PermissionModeRefusal(seq: seq, at: at, mode: mode, requested: requested, reason: reason)
    }

    /// Build the canonical `?around=<markerId>` query value for a delivered decision card kind,
    /// or nil for live tail-only questions that have no server timeline marker.
    public static func markerID(for kind: DeliveredDecisionCard.Kind) -> String? {
        switch kind {
        case .criteriaDecisionReceipt(let settled):
            return id(kind: .criteriaDecisionReceipt, refId: PublicID.toPublic(settled.intentId))
        case .evidenceDecisionReceipt(let decided):
            return id(kind: .evidenceDecisionReceipt,
                      refId: "\(PublicID.toPublic(decided.taskId))@\(decided.evidenceRevision)")
        case .ownerDecisionReceipt(_, let decisionID):
            return id(kind: .ownerDecisionReceipt, refId: PublicID.toPublic(decisionID))
        case .promotionReceipt(let promotion):
            return id(kind: .promotionReceipt, refId: PublicID.toPublic(promotion.promotionId))
        case .promotionApproval(let promotionID):
            return id(kind: .promotionBlocked, refId: PublicID.toPublic(promotionID))
        case .coordinatorQuestionRecord(let record):
            return id(kind: .closedQuestion, refId: PublicID.toPublic(record.itemId))
        case .escalatedItem(let itemID), .fusePause(let itemID):
            return id(kind: .openItem, refId: PublicID.toPublic(itemID))
        case .ownerRequest(let requestID):
            return id(kind: .ownerRequest, refId: PublicID.toPublic(requestID))
        case .crossingBatch(let batchID):
            let normalized: String
            if batchID.hasPrefix(CrossingBatches.idPrefix) {
                let raw = String(batchID.dropFirst(CrossingBatches.idPrefix.count))
                normalized = CrossingBatches.idPrefix + PublicID.toPublic(raw)
            } else {
                normalized = CrossingBatches.idPrefix + PublicID.toPublic(batchID)
            }
            return id(kind: .crossingBatch, refId: normalized)
        case .scheduleCard(let requestID):
            return id(kind: .scheduleCard, refId: PublicID.toPublic(requestID))
        case .scheduleRecord(let scheduleID, let revision):
            return id(kind: .scheduleRecord, refId: "\(PublicID.toPublic(scheduleID)):\(revision)")
        case .scheduleRunReport(let runID):
            return id(kind: .scheduleRunReport, refId: PublicID.toPublic(runID))
        case .permissionModeLine(let line):
            if line.id.hasPrefix("permission-mode-seq-") {
                return id(kind: .permissionModeChange,
                          refId: String(line.id.dropFirst("permission-mode-seq-".count)))
            }
            if line.id.hasPrefix("permission-mode-refused-") {
                return id(kind: .permissionModeRefusal,
                          refId: String(line.id.dropFirst("permission-mode-refused-".count)))
            }
            return nil
        case .criteriaDecision, .acceptanceConfirmation, .startProject, .projectDone,
             .projectNotDone, .criteriaChange, .acceptanceConfirmationReceipt,
             .evidenceDecision, .ownerConfirmation, .coordinatorQuestion, .landingCandidate:
            return nil
        }
    }

    /// Canonical `DeliveredDecisionCard.id` that renders this marker, when deterministic from
    /// `(kind, refId, summary)` alone (used to scroll to a `?around=<markerId>` anchor).
    public var targetCardID: String? {
        switch kind {
        case .criteriaDecisionReceipt:
            return "criteria-decision-receipt-\(PublicID.toPublic(refId))"
        case .acceptanceConfirmationReceipt:
            return "acceptance-confirmation-receipt"
        case .promotionReceipt:
            return "promotion-receipt-\(PublicID.toPublic(refId))"
        case .promotionBlocked:
            return "promotion-\(PublicID.toPublic(refId))"
        case .closedQuestion:
            return "question-record-\(PublicID.toPublic(refId))"
        case .projectDoneReceipt:
            return "project-done"
        case .permissionModeChange:
            return "permission-mode-seq-\(refId)"
        case .permissionModeRefusal:
            return "permission-mode-refused-\(refId)"
        case .openItem:
            let itemID = PublicID.toPublic(refId)
            if summary?.meta?["itemKind"]?.stringValue == "FUSE_PAUSED" {
                return "fuse-\(itemID)"
            }
            return "open-item-\(itemID)"
        case .ownerRequest:
            return "owner-request-\(PublicID.storageKey(refId))"
        case .crossingBatch:
            if refId.hasPrefix(CrossingBatches.idPrefix) {
                let raw = String(refId.dropFirst(CrossingBatches.idPrefix.count))
                return CrossingBatches.idPrefix + PublicID.toPublic(raw)
            }
            return refId
        case .scheduleCard:
            return "schedule-card-\(PublicID.storageKey(refId))"
        case .scheduleRecord:
            let parts = refId.split(separator: ":", maxSplits: 1).map(String.init)
            guard parts.count == 2 else { return nil }
            return "schedule-record-\(PublicID.storageKey(parts[0]))@\(parts[1])"
        case .scheduleRunReport:
            return "schedule-run-report-\(PublicID.storageKey(refId))"
        case .evidenceDecisionReceipt, .ownerDecisionReceipt, .reviewerReturn, .unknown:
            return nil
        }
    }

    /// Normalize a marker's `refId` into a spelling-independent storage key for matching against
    /// control-plane reads (handles UUID vs Base62 public IDs and composite keys).
    public static func normalizedRefKey(kind: TimelineMarkerKind, refId: String) -> String {
        switch kind {
        case .evidenceDecisionReceipt:
            let parts = refId.split(separator: "@", maxSplits: 1).map(String.init)
            guard parts.count == 2 else { return refId }
            return "\(PublicID.storageKey(parts[0]))@\(parts[1])"
        case .scheduleRecord:
            let parts = refId.split(separator: ":", maxSplits: 1).map(String.init)
            guard parts.count == 2 else { return refId }
            return "\(PublicID.storageKey(parts[0])):\(parts[1])"
        case .crossingBatch:
            let raw = refId.hasPrefix(CrossingBatches.idPrefix)
                ? String(refId.dropFirst(CrossingBatches.idPrefix.count)) : refId
            return CrossingBatches.idPrefix + PublicID.storageKey(raw)
        case .permissionModeChange, .permissionModeRefusal:
            return refId
        default:
            return PublicID.storageKey(refId)
        }
    }
}

/// Fast lookup index over a window's merged `[TimelineMarker]` for "pointer-from-page,
/// state-from-door" hydration without timestamp matching.
public struct TimelineMarkerIndex: Equatable, Sendable {
    public let markers: [TimelineMarker]
    private let byLookupKey: [String: TimelineMarker]
    private let byID: [String: TimelineMarker]
    private let acceptanceMarker: TimelineMarker?
    private let projectDoneMarker: TimelineMarker?

    public init(_ markers: [TimelineMarker]) {
        self.markers = markers
        var lookup: [String: TimelineMarker] = [:]
        var ids: [String: TimelineMarker] = [:]
        lookup.reserveCapacity(markers.count)
        ids.reserveCapacity(markers.count)
        var acceptance: TimelineMarker?
        var done: TimelineMarker?
        for marker in markers {
            ids[marker.id] = marker
            let key = Self.lookupKey(kind: marker.kind, refId: marker.refId)
            lookup[key] = marker
            if marker.kind == .acceptanceConfirmationReceipt { acceptance = marker }
            if marker.kind == .projectDoneReceipt { done = marker }
        }
        self.byLookupKey = lookup
        self.byID = ids
        self.acceptanceMarker = acceptance
        self.projectDoneMarker = done
    }

    private static func lookupKey(kind: TimelineMarkerKind, refId: String) -> String {
        "\(kind.rawValue)\u{0000}\(TimelineMarker.normalizedRefKey(kind: kind, refId: refId))"
    }

    public func marker(id: String) -> TimelineMarker? {
        if let direct = byID[id] { return direct }
        guard let parsed = TimelineMarker.parseID(id) else { return nil }
        return marker(kind: parsed.kind, refId: parsed.refId)
    }

    public func marker(kind: TimelineMarkerKind, refId: String) -> TimelineMarker? {
        byLookupKey[Self.lookupKey(kind: kind, refId: refId)]
    }

    /// Look up the server-projected `TimelineMarker` corresponding to a `DeliveredDecisionCard.Kind`.
    public func marker(for kind: DeliveredDecisionCard.Kind) -> TimelineMarker? {
        switch kind {
        case .criteriaDecisionReceipt(let settled):
            return marker(kind: .criteriaDecisionReceipt, refId: settled.intentId)
        case .evidenceDecisionReceipt(let decided):
            return marker(kind: .evidenceDecisionReceipt,
                          refId: "\(decided.taskId)@\(decided.evidenceRevision)")
        case .acceptanceConfirmationReceipt:
            return acceptanceMarker
        case .ownerDecisionReceipt(_, let decisionID):
            return marker(kind: .ownerDecisionReceipt, refId: decisionID)
        case .promotionReceipt(let promotion):
            return marker(kind: .promotionReceipt, refId: promotion.promotionId)
        case .promotionApproval(let promotionID):
            return marker(kind: .promotionBlocked, refId: promotionID)
        case .coordinatorQuestionRecord(let record):
            return marker(kind: .closedQuestion, refId: record.itemId)
        case .projectDone:
            return projectDoneMarker
        case .escalatedItem(let itemID), .fusePause(let itemID):
            return marker(kind: .openItem, refId: itemID)
        case .ownerRequest(let requestID):
            return marker(kind: .ownerRequest, refId: requestID)
        case .crossingBatch(let batchID):
            return marker(kind: .crossingBatch, refId: batchID)
        case .scheduleCard(let requestID):
            return marker(kind: .scheduleCard, refId: requestID)
        case .scheduleRecord(let scheduleID, let revision):
            return marker(kind: .scheduleRecord, refId: "\(scheduleID):\(revision)")
        case .scheduleRunReport(let runID):
            return marker(kind: .scheduleRunReport, refId: runID)
        case .permissionModeLine(let line):
            if line.id.hasPrefix("permission-mode-seq-") {
                return marker(kind: .permissionModeChange,
                              refId: String(line.id.dropFirst("permission-mode-seq-".count)))
            }
            if line.id.hasPrefix("permission-mode-refused-") {
                return marker(kind: .permissionModeRefusal,
                              refId: String(line.id.dropFirst("permission-mode-refused-".count)))
            }
            return nil
        case .ownerConfirmation(_, let requestID):
            return marker(kind: .reviewerReturn, refId: requestID)
        case .criteriaDecision, .acceptanceConfirmation, .startProject, .projectNotDone,
             .criteriaChange, .evidenceDecision, .coordinatorQuestion, .landingCandidate:
            return nil
        }
    }

    /// Merge server-projected `permission_mode_change` markers from loaded pages with the newest
    /// changes on `session.permissionModeChanges`, retiring `/permission-mode-changes` side-pagination.
    public func permissionModeChanges(merging detailChanges: [SessionPermissionModeChange]) -> [SessionPermissionModeChange] {
        var bySeq: [Int: SessionPermissionModeChange] = [:]
        var unsequenced: [SessionPermissionModeChange] = []
        for marker in markers where marker.kind == .permissionModeChange {
            if let change = marker.toPermissionModeChange(), let seq = change.seq {
                bySeq[seq] = change
            }
        }
        // Session detail's word wins on the same seq (e.g. attributeEngineConfirmation updates).
        for change in detailChanges {
            if let seq = change.seq {
                bySeq[seq] = change
            } else {
                unsequenced.append(change)
            }
        }
        return bySeq.values.sorted { ($0.seq ?? 0) < ($1.seq ?? 0) } + unsequenced
    }

    /// Merge server-projected `permission_mode_refusal` markers with live event refusals by `seq`.
    public func permissionModeRefusals(merging loaded: [PermissionModeRefusal]) -> [PermissionModeRefusal] {
        var bySeq: [Int: PermissionModeRefusal] = [:]
        for marker in markers where marker.kind == .permissionModeRefusal {
            if let refusal = marker.toPermissionModeRefusal() {
                bySeq[refusal.seq] = refusal
            }
        }
        for refusal in loaded where refusal.seq >= 0 {
            bySeq[refusal.seq] = refusal
        }
        return bySeq.values.sorted { $0.seq < $1.seq }
    }
}
