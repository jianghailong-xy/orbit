import Foundation

// The turn a watch queues into its observer, read back out of the text the server sent.
//
// A RESUME_SESSION watch wakes its observer by queueing a message on it (apiserver's
// `watch-delivery.service.ts`: `watchTurnContent`, `watchExpiryTurnContent`, `watchEndTurnContent`).
// Nobody typed that message, so drawing it as the person's own bubble is a lie the screen tells:
// the head line carries a raw UUID, the body is the JSON payload the agent was handed, and one wake
// fills a phone — which is exactly what the account owner photographed on 2026-09-15.
//
// The web reads the same text with `parseWatchWake` (src/web/src/lib/watches.ts) and draws it as
// `WatchWakeCard.tsx`. This is that rule for iOS and macOS, which share OrbitKit. Neither end
// compiles the other, so `WatchWakeCopyParityTests` is what holds the two to each other.

/// How the watch came to queue this turn.
public enum WatchWakeKind: String, Equatable, Sendable, CaseIterable {
    /// Its condition held.
    case matched = "MATCHED"
    /// Its deadline passed with the condition never holding.
    case expired = "EXPIRED"
    /// This account lost read access to a target, so it reports nothing about them (contract §7).
    case revoked = "REVOKED"
    /// Every target it watched was deleted, so the condition can never be decided.
    case unresolvable = "UNRESOLVABLE"
}

/// One target the wake reports moved, as its JSON payload spells it.
public struct WatchWakeTarget: Equatable, Sendable {
    public let kind: WatchTargetKind
    public let id: String
    /// The target's own watch state (SATISFIED, GONE …), when the payload carries one.
    public let state: String?
    /// The status column that evaluation read, when the payload carries one.
    public let status: String?

    public init(kind: WatchTargetKind, id: String, state: String? = nil, status: String? = nil) {
        self.kind = kind
        self.id = id
        self.state = state
        self.status = status
    }
}

/// A turn a watch queued, as its card draws it.
public struct WatchWake: Equatable, Sendable {
    /// As the turn spells it: the server writes the watch's UUID into the message text, while the
    /// API serves public ids — so match it through `PublicID.storageKey`, as `WatchIndex.find` does.
    public let watchId: String
    public let kind: WatchWakeKind
    /// Which Match this was; nil on the three ends, none of which is a match.
    public let generation: Int?
    /// The evaluator's own account of the condition (`ALL TASK_DONE 2/2`); nil on the three ends.
    public let reason: String?
    public let changedTargets: [WatchWakeTarget]
}

/// Reading the message a watch queued, and nothing else.
public enum WatchWakeText {
    /// The sentence the server puts under every wake's head line. Required, so a person who pastes
    /// a head line into the composer still gets their own bubble.
    public static let mark = "This turn was queued by the watch, not typed by a person."

    /// The head line's three forms, anchored whole: a Match, the deadline passing, and the two ends
    /// that stop a watch mid-flight.
    static let headPattern =
        "^Orbit Watch (\\S+) (?:matched at generation (\\d+): (.+)"
        + "|EXPIRED at \\S+ without its condition ever holding\\."
        + "|ended (REVOKED|UNRESOLVABLE): .+)$"

    private static let head = try? NSRegularExpression(pattern: headPattern)
    private static let fence = try? NSRegularExpression(pattern: "```json\\n(.*?)\\n```",
                                                        options: [.dotMatchesLineSeparators])

    /// The wake `text` is, or nil for anything else. All three of its parts have to be there — the
    /// head line, the sentence saying a watch queued it, and a JSON payload naming the same watch —
    /// which is what keeps a person quoting one of them out of this card.
    public static func parse(_ text: String) -> WatchWake? {
        guard text.hasPrefix("Orbit Watch "), text.contains(mark) else { return nil }
        let firstLine = text.prefix { $0 != "\n" }
        guard let head, let fence,
              let headMatch = head.firstMatch(in: String(firstLine),
                                              range: NSRange(firstLine.startIndex..., in: firstLine)),
              let watchId = group(headMatch, 1, in: String(firstLine)),
              let fenceMatch = fence.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let json = group(fenceMatch, 1, in: text),
              let payload = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
              payload["watchId"] as? String == watchId else { return nil }
        let generation = group(headMatch, 2, in: String(firstLine))
        let kind: WatchWakeKind = generation != nil
            ? .matched
            : group(headMatch, 4, in: String(firstLine)).flatMap(WatchWakeKind.init(rawValue:)) ?? .expired
        return WatchWake(watchId: watchId,
                         kind: kind,
                         generation: generation.flatMap(Int.init),
                         reason: group(headMatch, 3, in: String(firstLine)),
                         changedTargets: targets(payload["changedTargets"]))
    }

    private static func group(_ match: NSTextCheckingResult, _ index: Int, in text: String) -> String? {
        guard index < match.numberOfRanges, let range = Range(match.range(at: index), in: text) else {
            return nil
        }
        return String(text[range])
    }

    /// The payload's `changedTargets`, keeping only the entries that name a kind and an id — the
    /// rest of a payload this build can't read is left to the folded-away original.
    private static func targets(_ raw: Any?) -> [WatchWakeTarget] {
        guard let entries = raw as? [[String: Any]] else { return [] }
        return entries.compactMap { entry in
            guard let kind = entry["kind"] as? String, let id = entry["id"] as? String else { return nil }
            let observed = entry["observed"] as? [String: Any]
            return WatchWakeTarget(kind: WatchTargetKind(rawValue: kind) ?? .unknown,
                                   id: id,
                                   state: entry["state"] as? String,
                                   status: observed?["status"] as? String)
        }
    }
}

/// What the wake reads as on screen: web's `WatchWakeCard.tsx`, in the same words and the same
/// order — one line in the agent's stream saying what happened, which target moved, how it came out
/// and when, the grammar `BackgroundWakeCard` draws a background job's news in; and folded under it
/// why, every target that moved, a way to the watch, and the text the agent actually received.
public enum WatchWakeCard {
    /// How many changed targets the card names before "+N more".
    public static let shownChanges = 5

    public static func title(_ kind: WatchWakeKind, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(titleKeys[kind]!)
    }

    /// The web's `TITLE` (`WatchWakeCard.tsx`).
    static let titleKeys: [WatchWakeKind: String] = [
        .matched: OrbitL10n.Projects.watchWakeTriggered,
        .expired: OrbitL10n.Projects.watchWakeExpired,
        .revoked: OrbitL10n.Projects.watchWakeRevoked,
        .unresolvable: OrbitL10n.Projects.watchWakeUnresolvable,
    ]

    /// The web's `WHY`, for the three ends.
    static let whyKeys: [WatchWakeKind: String] = [
        .expired: OrbitL10n.Projects.watchWakeWhyExpired,
        .revoked: OrbitL10n.Projects.watchWakeWhyRevoked,
        .unresolvable: OrbitL10n.Projects.watchWakeWhyUnresolvable,
    ]

    /// Why the watch queued this turn: a Match's reason in plain words, and for each of the three
    /// ends the sentence saying this session will not be woken by it again.
    public static func why(_ wake: WatchWake, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard wake.kind == .matched else { return l10n.t(whyKeys[wake.kind]!) }
        guard let reason = wake.reason, !reason.isEmpty else { return l10n.t(OrbitL10n.Projects.watchWakeWhyHeld) }
        return describeReason(reason, l10n: l10n)
    }

    /// A Match's `reason` in words. The server records it as `ALL TASK_DONE 2/2`, composed as
    /// `ANY_OF(…, …)`; this reads the counts back out — "2 of 2 done · 1 of 7 failed". A reason in
    /// any other shape, or naming a leaf this build doesn't have, is returned as it is rather than
    /// guessed at.
    public static func describeReason(_ reason: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let counts = try? NSRegularExpression(pattern: "\\b(?:ALL|ANY) ([A-Z_]+) (\\d+)/(\\d+)") else {
            return reason
        }
        let range = NSRange(reason.startIndex..., in: reason)
        var parts: [String] = []
        for match in counts.matches(in: reason, range: range) {
            guard let leaf = slice(match, 1, in: reason), let held = slice(match, 2, in: reason),
                  let total = slice(match, 3, in: reason),
                  let word = reasonWord(WatchLeaf(rawValue: leaf) ?? .unknown, l10n: l10n) else { return reason }
            parts.append(l10n.say(OrbitL10n.Projects.watchReasonPart, ["held": held, "total": total, "met": word]))
        }
        return parts.isEmpty ? reason : parts.joined(separator: ScheduleCopy.separator)
    }

    /// What a target that met a leaf did, after a count: "2 of 3 finished". Web's `LEAF_COPY.met`.
    ///
    /// Deliberately its own table and not `WatchProjection.metWord`: that one reads a LIVE card's
    /// progress, where two of the session leaves say something else on purpose ("completed or
    /// trashed", "need attention"). These words read a Match the server already recorded, and they
    /// are the ones the browser prints for the same string.
    static func reasonWord(_ leaf: WatchLeaf, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        WatchProjection.leafCopy(leaf).map { l10n.t($0.met) }
    }

    /// One changed target's row in the fold: "Task Land the redirect fix is now DONE" — by the title
    /// this client holds for it, since a name is the whole reason the row is worth reading on a phone,
    /// and by the last eight characters of its id where it holds none. Not the first eight: those of a
    /// UUIDv7 are its creation time, so every target created in the same minute shared them.
    public static func changedLine(_ target: WatchWakeTarget, name: String? = nil,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let shown = name.flatMap { $0.isEmpty ? nil : $0 } ?? String(target.id.suffix(8))
        guard let status = target.status, !status.isEmpty else { return "\(noun(target, l10n: l10n)) \(shown)" }
        return "\(noun(target, l10n: l10n)) \(shown) "
            + l10n.say(OrbitL10n.Projects.watchWakeIsNow, ["status": statusWord(status, l10n: l10n)])
    }

    /// The web's `STATUS`: a status the card knows, in `l10n`'s words; any other by its name.
    static let statusKeys: [String: String] = [
        "DONE": OrbitL10n.Projects.watchWakeStatusDone,
        "FAILED": OrbitL10n.Projects.watchWakeStatusFailed,
        "CANCELLED": OrbitL10n.Projects.watchWakeStatusCancelled,
        "SUCCEEDED": OrbitL10n.Projects.watchWakeStatusSucceeded,
        "ENDED": OrbitL10n.Projects.watchWakeStatusEnded,
        "INTERRUPTED": OrbitL10n.Projects.watchWakeStatusInterrupted,
        "AWAITING_INPUT": OrbitL10n.Projects.watchWakeStatusAwaitingInput,
        "RUNNING": OrbitL10n.Projects.watchWakeStatusRunning,
        "QUEUED": OrbitL10n.Projects.watchWakeStatusQueued,
        "IN_PROGRESS": OrbitL10n.Projects.watchWakeStatusInProgress,
        "OPEN": OrbitL10n.Projects.watchWakeStatusOpen,
    ]

    public static func statusWord(_ status: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        statusKeys[status].map { l10n.t($0) } ?? status
    }

    /// The targets this card names, and how many it leaves to `WatchProjection.moreTargets`.
    public static func changes(_ wake: WatchWake) -> (shown: [WatchWakeTarget], more: Int) {
        let shown = Array(wake.changedTargets.prefix(shownChanges))
        return (shown, wake.changedTargets.count - shown.count)
    }

    /// A target the line draws in its error tone: one the watch saw fail.
    public static func isFailed(_ target: WatchWakeTarget) -> Bool {
        target.status == "FAILED"
    }

    /// Whether the line takes the error tone, as a background job's does when it fails. A watch that
    /// ran out or lost its targets is not a failure: nothing it watched went wrong.
    public static func isFailed(_ wake: WatchWake) -> Bool {
        wake.changedTargets.contains(where: isFailed)
    }

    /// What the line names after its title: the one target that moved — by its title alone, or by
    /// its kind and short id where this client holds no title — or how many moved, in the noun the
    /// Watching strip counts in (`WatchProjection.targetNoun`). Nil when none did: the three ends, and
    /// a Match whose payload names none.
    public static func lineName(_ wake: WatchWake, name: String? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let changed = wake.changedTargets
        if changed.count == 1, let only = changed.first {
            return name.flatMap { $0.isEmpty ? nil : $0 } ?? "\(noun(only, l10n: l10n)) \(String(only.id.suffix(8)))"
        }
        guard !changed.isEmpty else { return nil }
        let kinds = Set(changed.map(\.kind))
        typealias P = OrbitL10n.Projects
        let counted = kinds.count != 1 ? P.watchNounTarget : kinds.contains(.landingHold) ? P.watchNounLandingHold
            : kinds.contains(.task) ? P.watchNounTask : P.watchNounSession
        return l10n.say(P.watchTargetCount, ["count": "\(changed.count)",
                                             "noun": l10n.t(counted, ["count": .number(changed.count)])])
    }

    /// The word the line closes on: the one target's status, or how many of several failed.
    public static func lineStatus(_ wake: WatchWake, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let changed = wake.changedTargets
        if changed.count == 1, let status = changed.first?.status {
            return status.isEmpty ? nil : statusWord(status, l10n: l10n)
        }
        let failed = changed.filter(isFailed)
        return failed.isEmpty ? nil : l10n.say(OrbitL10n.Projects.watchReasonPart,
                                               ["held": "\(failed.count)", "total": "\(changed.count)",
                                                "met": l10n.t(OrbitL10n.Projects.watchLeafTaskFailedMet)])
    }

    /// The failures that stay out of the fold, as a failed background job's output tail does: each
    /// failed target where several moved — a lone one is the line itself — up to `shownChanges`, with
    /// how many more `WatchProjection.moreTargets` counts.
    public static func failures(_ wake: WatchWake) -> (shown: [WatchWakeTarget], more: Int) {
        guard wake.changedTargets.count > 1 else { return ([], 0) }
        let failed = wake.changedTargets.filter(isFailed)
        let shown = Array(failed.prefix(shownChanges))
        return (shown, failed.count - shown.count)
    }

    /// What the line's chevron is labelled: the background line's word for a fold that holds no job.
    public static let details = OrbitL10n.Sessions.transcriptDetails

    private static func noun(_ target: WatchWakeTarget, l10n: OrbitL10n) -> String {
        if target.kind == .landingHold { return l10n.t(OrbitL10n.Projects.watchNounLandingHold, ["count": .number(1)]) }
        return l10n.t(target.kind == .session ? OrbitL10n.Sessions.listSession : OrbitL10n.Sessions.ownerRequestTask)
    }

    /// "Queued by a watch, not typed by you · generation 1" — who queued the turn, said in the fold.
    /// When is on the line itself.
    public static func meta(_ wake: WatchWake, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var line = l10n.t(OrbitL10n.Projects.watchWakeQueuedBy)
        if let generation = wake.generation {
            line += ScheduleCopy.separator + l10n.say(OrbitL10n.Projects.watchWakeGeneration, ["number": "\(generation)"])
        }
        return line
    }

    /// The runner never confirmed the engine received the turn.
    public static let undelivered = OrbitL10n.Sessions.messageUndelivered

    /// The fold the original text stays behind.
    public static let rawSummary = OrbitL10n.Projects.watchWakeReceived
}

/// A wake still waiting behind the running turn. The line is the same one, dashed, with the queue's
/// status and its action under it.
///
/// Withdrawing it is not Cancel: nobody typed these words, so nothing folds back into the composer,
/// and the server dead-letters the watch's delivery (`WAKE_WITHDRAWN`) rather than holding it — this
/// session is not woken this time and the watch does not send it again. That is why it asks first,
/// and `consequence` is what the asking says.
public enum WatchWakeQueue {
    // Catalog keys, resolved with `OrbitL10n.t`.
    public static let status = OrbitL10n.Sessions.trayQueued
    public static let withdraw = OrbitL10n.Sessions.consoleWithdrawWake
    public static let consequence = OrbitL10n.Sessions.consoleWithdrawWakeDetail
    public static let confirmTitle = OrbitL10n.Sessions.consoleWithdrawWakeTitle
    public static let keep = OrbitL10n.Sessions.consoleKeepQueued
}

private func slice(_ match: NSTextCheckingResult, _ index: Int, in text: String) -> String? {
    guard index < match.numberOfRanges, let range = Range(match.range(at: index), in: text) else {
        return nil
    }
    return String(text[range])
}
