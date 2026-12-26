import Foundation

/// One row of the tray above the composer: a message the reader sent that nothing has read yet
/// (docs/mocks/steer-tray, decided 2026-10-16). Web parity: `PendingTray.tsx`'s `PendingTrayRow`.
public struct PendingTrayRow: Identifiable, Equatable, Sendable {
    /// Where the message is going: into the turn running now (a steer), or the next turn.
    public enum Heading: Equatable, Sendable { case currentTurn, nextTurn }

    public var id: String { bubble.id }
    /// The message, for the actions the row offers to act on.
    public let bubble: UserBubble
    public let heading: Heading
    /// How it stands.
    public let standing: Standing
    /// A press for it is out: the row dims and offers nothing to press twice.
    public let busy: Bool
    /// Withdraw: taken back, its words returned to the composer. Not where nothing can give it back
    /// (a Codex steer once Codex has it).
    public let offersWithdraw: Bool
    /// Steer: a queued message sent into the turn running now.
    public let offersSteer: Bool

    /// How a message stands: a press to take it back is out, it waits for the next turn, or how far a
    /// steer has got (`SteerDelivery.state`).
    public enum Standing: Equatable, Sendable {
        case withdrawing, queued, steer(delivery: String?)
    }

    /// What the row says: the reader's words, a `!cmd` as the command, or what a message of
    /// attachments alone carries ("1 image").
    public var text: String { words(OrbitL10n(.en)) }
    public func words(_ l10n: OrbitL10n) -> String { PendingTray.text(of: bubble, l10n: l10n) }

    /// How it stands, in words: Sending…, Waiting to be read, Withdrawing…, Queued for next turn.
    public var state: String { standingWords(OrbitL10n(.en)) }
    public func standingWords(_ l10n: OrbitL10n) -> String {
        switch standing {
        case .withdrawing: return l10n.t(OrbitL10n.Sessions.trayWithdrawing)
        case .queued: return l10n.t(OrbitL10n.Sessions.trayQueued)
        case .steer(let delivery): return SteerDelivery.state(delivery, l10n: l10n).label
        }
    }
}

public enum PendingTray {
    /// Whether a bubble on the queue waits in the tray rather than in the transcript's tail: the
    /// reader's own words still on their way — queued for the next turn, or a steer no runner has
    /// taken yet. What Orbit queued stays in the tail as its card, and a message whose delivery
    /// settled undelivered stays in the conversation with that outcome, and so does one held for its
    /// translation, with its chip or its failure (Settings › Translation, board frame 6): the tray only
    /// waits for the engine. A message the server has not taken yet (`UserBubble.isUntaken`) is not in
    /// the tray either: it waits in the transcript's tail as its `Sending…` bubble until the answer says
    /// where it went, or as its `Not sent` one when none came. Web parity: `WorkspaceView.tsx`'s
    /// `inPendingTray`.
    public static func holds(_ bubble: UserBubble) -> Bool {
        !bubble.isUntaken && !bubble.undelivered && !SteerDelivery.settles(bubble.delivery)
            && SteerDelivery.isReadersOwn(bubble)
            && bubble.translation?.held != true
    }

    /// The tray's rows, in the order they were sent: the reader's steers nothing has read
    /// (`TranscriptState.unreadSteers`) and their messages still on the queue (`holds`).
    /// `withdrawing` and `steering` are the turns a press is out for; `steerOffered` whether a turn
    /// is running on an engine that can take a message into one.
    public static func rows(state: TranscriptState, withdrawing: Set<String>, steering: Set<String>,
                            steerOffered: Bool) -> [PendingTrayRow] {
        func asked(_ set: Set<String>, _ bubble: UserBubble) -> Bool {
            bubble.turnId.map { set.contains($0) } ?? false
        }
        let unread = state.unreadSteers.map { bubble -> PendingTrayRow in
            // Missed the turn it was aimed at and handed back to run as the next one: queued now,
            // and shortly the message that opens that turn.
            let requeued = bubble.delivery == "requeued"
            let taking = asked(withdrawing, bubble)
            return PendingTrayRow(
                bubble: bubble, heading: requeued ? .nextTurn : .currentTurn,
                standing: taking ? .withdrawing : requeued ? .queued : .steer(delivery: bubble.delivery),
                busy: taking,
                offersWithdraw: !taking && !requeued && SteerDelivery.offersWithdraw(bubble),
                offersSteer: false)
        }
        let queued = state.queued.filter(holds).map { bubble -> PendingTrayRow in
            let steering = asked(steering, bubble)
            let intoTurn = bubble.steer || steering
            let taking = asked(withdrawing, bubble)
            let busy = taking || steering
            return PendingTrayRow(
                bubble: bubble, heading: intoTurn ? .currentTurn : .nextTurn,
                standing: taking ? .withdrawing : intoTurn ? .steer(delivery: nil) : .queued,
                busy: busy,
                // Not handed to a runner yet, either way: the server takes it back alone — once its
                // turn id, which the DELETE keys on, is known.
                offersWithdraw: !busy && bubble.turnId != nil && (!bubble.steer || SteerDelivery.offersWithdraw(bubble)),
                offersSteer: !busy && !intoTurn && !bubble.shell && bubble.turnId != nil && steerOffered)
        }
        // A row this end just sent has no receipt time yet: it is the newest. Stable for the rest.
        return (unread + queued).enumerated()
            .sorted { a, b in
                let x = a.element.bubble.ts ?? "\u{FFFF}", y = b.element.bubble.ts ?? "\u{FFFF}"
                return x == y ? a.offset < b.offset : x < y
            }
            .map(\.element)
    }

    /// What a row of pictures and files alone says instead of words: "1 image", "2 images, 1 file".
    public static func summary(images: Int, files: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let pictures = images > 0 ? l10n.t(OrbitL10n.Sessions.trayImages, ["count": .number(images)]) : ""
        let others = files > 0 ? l10n.t(OrbitL10n.Sessions.trayFiles, ["count": .number(files)]) : ""
        guard !pictures.isEmpty, !others.isEmpty else { return pictures + others }
        return l10n.t(OrbitL10n.Sessions.trayImagesAndFiles, ["images": .text(pictures), "files": .text(others)])
    }

    static func text(of bubble: UserBubble, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        // Translated (Settings › Translation): the words the reader wrote, not the English delivered
        // — as the bubble shows them unflipped (web parity: `queuedRow`'s `translation?.original`).
        let words = SessionTranslation.shownUserText(bubble.text, bubble.translation, flipped: false)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !words.isEmpty { return bubble.shell ? "!\(words)" : words }
        let images = bubble.attachments.filter(\.isImage).count
        return summary(images: images, files: bubble.attachments.count - images, l10n: l10n)
    }
}
