import Foundation

// What the bar pinned to the top of a console says about the turn it points back at.
//
// The bar names the last turn that has scrolled above the fold, so a reader halfway down a long
// answer still knows what it is answering. It called every one of them "↑ Your question" and drew
// the turn's text beside it — which for a wake is the head line's raw UUID, under a label saying
// the person typed it. On the account owner's screenshot (2026-09-17) that label sat directly above
// the card reading "Queued by a watch, not typed by you": one screen saying both.
//
// A turn the control plane opened for a watch, a background job's news or a wakeup coming due is no
// round of its own at all: it is a line inside the answer the agent is still giving
// (`WatchWakeCard`, `BackgroundWakeCard`), so the bar does not point at it and keeps naming the
// question that answer belongs to (`isAnchor`). Named in its own words it took the bar for the rest
// of the answer — a watch's wake drew "↑ Watch triggered" over the reply to the person's question —
// and a run of them kept the question off the screen altogether.
//
// A round Orbit opened — evidence to review, a task's start, another session's message, a fact told
// to the coordinator — does head the answer under it, but it is nobody's question, and the owner ruled
// on 2026-11-14 that a machine's message never appears on the bar: over one the bar is hidden
// (`isOrbits`). So the bar only ever names the person's own words, labelled `yourQuestion`.
//
// This is the whole rule, and it is here rather than in the view so both clients can share it and
// Linux can test it: `recomputeStuck` skips what `isAnchor` refuses and `StickyQuestions` clears the
// bar after what `isOrbits` claims. The browser marks such a round's card with `data-orbit-round`
// for `WorkspaceView`'s scanner, and marks no wake's line. `WatchWakeCopyParityTests` /
// `BackgroundWakeCopyParityTests` hold the two ends to the same rule.

/// Which turns the sticky bar points at, and what it calls the one it names.
public enum StickySummary {
    /// The arrow every label opens with — the bar points up at the turn it names.
    public static let arrow = "↑ "

    /// Maximum character budget handed to the single-line sticky question capsule / jump-up pill so
    /// multi-hundred-KB pasted logs or diffs never force CoreText / `_UIHostingView` to lay out
    /// invisible off-screen characters in the navigation bar.
    public static let maxCapsuleCharacters = 240

    /// Single-line preview for the sticky question capsule and header jump-up pill: trims leading
    /// whitespace, collapses internal whitespace and newlines to single spaces (matching web's
    /// single-line pill), and stops in O(1) prefix time at `maxCharacters`.
    public static func capsuleText(_ text: String, maxCharacters: Int = maxCapsuleCharacters) -> String {
        guard maxCharacters > 0, !text.isEmpty else { return "" }
        var result = ""
        result.reserveCapacity(min(text.utf8.count, maxCharacters + 1))
        var count = 0
        var pendingSpace = false
        var scanned = 0
        let scanLimit = max(4096, maxCharacters * 64)
        for ch in text {
            scanned += 1
            if ch.isWhitespace || ch.isNewline {
                if count > 0 { pendingSpace = true }
                if scanned >= scanLimit {
                    if count > 0 { result.append("…") }
                    return result
                }
                continue
            }
            if pendingSpace {
                if count + 1 >= maxCharacters {
                    result.append("…")
                    return result
                }
                result.append(" ")
                count += 1
                pendingSpace = false
            }
            if count >= maxCharacters {
                result.append("…")
                return result
            }
            result.append(ch)
            count += 1
        }
        return result
    }

    /// The label over the person's question — the only turn the bar names.
    public static let yourQuestion = yourQuestionLabel(OrbitL10n(.en))
    /// The same label in one UI language.
    public static func yourQuestionLabel(_ l10n: OrbitL10n) -> String {
        arrow + l10n.t(OrbitL10n.Sessions.transcriptYourQuestion)
    }

    /// Whether the bar may point back at this turn at all — every turn may but a watch's wake, a
    /// background job's news, a wakeup coming due or the owner's answer handed to the coordinator,
    /// each a line inside the answer rather than the head of one (web: the line carries no
    /// `data-orbit-round`). Where somebody also typed words on a background wake's turn, those are a bubble
    /// under the line, and the bar names them the way it names any question; a watch's wake is the
    /// whole of its turn's words, so nobody's are there.
    ///
    /// A fact told to this session (`coordinatorDelivery`) is a line too, but it IS the head of a round:
    /// the reply under it answers it, as the browser's line carries `data-orbit-round` — so it ends
    /// the question's reach, and the bar is hidden over it (`isOrbits`).
    ///
    /// Read card by card first, so a turn a card claims is never taken for a wake here.
    public static func isAnchor(text: String, note: String? = nil,
                                itemCard: OpenItemDelivery? = nil,
                                taskStart: TaskStart? = nil,
                                startedCard: ProjectStarted? = nil,
                                sessionMessage: SessionMessage? = nil,
                                ownerAnswer: OwnerAnswer? = nil,
                                coordinatorDelivery: CoordinatorDelivery? = nil,
                                hasAttachments: Bool = false) -> Bool {
        if sessionMessage != nil || itemCard != nil || taskStart != nil || startedCard != nil { return true }
        if ownerAnswer != nil { return false }
        if coordinatorDelivery != nil { return true }
        if WatchWakeText.parse(text) != nil { return false }
        // A turn carrying only Orbit's blocks is a line in the answer too (`OrbitEvent`), whatever block.
        if OrbitEvent.draws(text: text, note: note, hasAttachments: hasAttachments) { return false }
        guard BackgroundWakeText.carriesWake(note) || SubagentFinishedText.carriesWake(note) else {
            // A turn that is only a note this client cannot read draws no bubble, so it heads no round
            // (`BackgroundWakeCard.drawsNoteAlone`; web: no `.chat-user` for the bar to find).
            return !BackgroundWakeCard.drawsNoteAlone(text: text, hasAttachments: hasAttachments, note: note,
                                                      queued: false)
        }
        return BackgroundWakeCard.drawsBubble(text: text)
    }

    /// Whether Orbit, not a person, opened this turn: one of the control plane's cards stands in for
    /// the bubble. Such a turn still heads the round under it (`isAnchor`), so the question above it no
    /// longer names what is on screen — but the bar never names a machine's message either (the owner,
    /// 2026-11-14: "↑ Evidence to review" over a coordinator's reply), so over it the bar is hidden
    /// (`StickyQuestions`). Web: a card carrying `data-orbit-round` hides `WorkspaceView`'s bar.
    /// A watch's wake, a job's news and the owner's answer are lines inside an answer, not rounds, and
    /// are left to `isAnchor`.
    public static func isOrbits(_ b: UserBubble) -> Bool {
        b.itemCard != nil || b.coordinatorDelivery != nil || b.taskStart != nil || b.startedCard != nil
            || b.sessionMessage != nil || !(b.sessionReplies ?? []).isEmpty
            || b.reviewRequest != nil || b.reviewReturn != nil || b.reviewAnswers != nil
            || b.evidenceReview != nil || b.evidenceSendBack != nil || b.runQuestion != nil
            || b.runNotice != nil || b.taskFailure != nil || b.sessionOpening != nil
            || b.scheduledRun != nil
    }
}

/// Which turn the sticky bar names for each place the reader can be, read off the items once.
///
/// The bar names the last question above the item under the viewport top (`recomputeStuck`), and
/// that item changes on every scroll — which walked the transcript from its head and read every
/// user turn's text (`isAnchor`, `WatchWakeText.parse`) again each time. Which turns are questions
/// changes only when the items do, so it is answered here once per published state and a scroll
/// is a lookup.
public struct StickyQuestions {
    /// Each item's position, by id — the first one, as the walk stopped at the first.
    private let position: [String: Int]
    /// `above[i]`: the last question before item `i` — nil where a round Orbit opened came after it;
    /// `above[items.count]`, the last of them all.
    private let above: [String?]

    /// `isQuestion` is the console's own test of one user turn (`namesAQuestion`).
    public init(_ items: [TranscriptItem], isQuestion: (UserBubble) -> Bool) {
        var position: [String: Int] = [:]
        var above: [String?] = []
        above.reserveCapacity(items.count + 1)
        var last: String?
        for (index, item) in items.enumerated() {
            if position[item.id] == nil { position[item.id] = index }
            above.append(last)
            // A round Orbit opened ends the question's reach without taking the bar (`isOrbits`).
            if case .user(let b) = item, isQuestion(b) { last = StickySummary.isOrbits(b) ? nil : b.id }
        }
        above.append(last)
        self.position = position
        self.above = above
    }

    /// Build the lookup over assembled `[TranscriptRow]` so scrolling across non-`.item` content
    /// rows (`.steps`, `.decisionCard`, `.exchanges`, `.approval`, `.recap`, …) resolves the sticky
    /// question cleanly instead of missing `state.items` and falling back to `last`.
    public init(rows: [TranscriptRow], isQuestion: (UserBubble) -> Bool) {
        var position: [String: Int] = [:]
        var above: [String?] = []
        above.reserveCapacity(rows.count + 1)
        var last: String?
        for (index, row) in rows.enumerated() {
            if position[row.id] == nil { position[row.id] = index }
            above.append(last)
            switch row {
            case .item(.user(let b)):
                if isQuestion(b) { last = StickySummary.isOrbits(b) ? nil : b.id }
            case .exchanges(let turns):
                for turn in turns {
                    for inner in turn.rows {
                        if case .item(.user(let b)) = inner, isQuestion(b) {
                            last = StickySummary.isOrbits(b) ? nil : b.id
                        }
                    }
                }
            default:
                break
            }
        }
        above.append(last)
        self.position = position
        self.above = above
    }

    /// The last question above the item `anchor` names — every question, when no item has that id.
    public func above(_ anchor: String) -> String? {
        above[position[anchor] ?? above.count - 1]
    }

    /// The last question in the transcript.
    public var last: String? { above[above.count - 1] }
}
