import Foundation

// Compact and Start a new coordinator from the composer's context gauge
// (docs/mocks/coordinator-context-actions boards 01–03), and the handoff a coordinator goes through
// once Start a new coordinator is confirmed (docs/coordinator-handoff.md). UI-free, so the rules
// the macOS popover and the iOS sheet share are tested on Linux.

/// The context panel's action rows (boards 01 and 03). The same words on every client: `Words` in the
/// reader's language, the statics in English.
public enum CoordinatorContextCopy {
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var title: String { l10n.t(OrbitL10n.Sessions.composerContext) }
        public var compact: String { l10n.t(OrbitL10n.Sessions.composerCompact) }
        public var compactDetail: String { l10n.t(OrbitL10n.Sessions.composerCompactDetail) }
        /// Compact's detail while a turn runs, when the row is greyed out.
        public var compactWhileRunning: String { l10n.t(OrbitL10n.Sessions.composerCompactWhileRunning) }
        public var newCoordinator: String { l10n.t(OrbitL10n.Sessions.composerNewCoordinator) }
        public var newCoordinatorDetail: String { l10n.t(OrbitL10n.Sessions.composerNewCoordinatorDetail) }
        /// While a turn runs: still pressable, and the handoff waits for the turn to end.
        public var newCoordinatorWhileRunning: String { l10n.t(OrbitL10n.Sessions.composerNewCoordinatorWhileRunning) }

        /// The phone's system Alert body (board 03 iOS 2): the confirm's words, with the waits as a count
        /// only — and no count when there are none. `coordinatorHandoffPhoneConfirmBody` in
        /// src/shared/src/coordinator-handoff.ts, which Android's confirm says too.
        public func phoneConfirmBody(waits: Int, running: Bool) -> String {
            l10n.t(running ? OrbitL10n.Sessions.consoleHandoffPhoneBodyRunning : OrbitL10n.Sessions.consoleHandoffPhoneBody,
                   ["count": .number(waits)])
        }

        /// The phone's whole Alert message: the body, then — once any wait is more than a watch — each wait
        /// on its own line with its kind (handoff v2 §1). Waits that are all watches, or come from a server
        /// without `kind`, stay a count only, as board 03 draws them.
        public func phoneConfirmMessage(waits: [CoordinatorPendingWait], running: Bool) -> String {
            let body = phoneConfirmBody(waits: waits.count, running: running)
            guard waits.contains(where: { $0.kind != .watch }) else { return body }
            return body + "\n\n" + waits.map(CoordinatorHandoffCopy.Words(l10n).waitLine).joined(separator: "\n")
        }
    }
    private static let en = Words(OrbitL10n(.en))

    public static var title: String { en.title }
    public static var compact: String { en.compact }
    public static var compactDetail: String { en.compactDetail }
    public static var compactWhileRunning: String { en.compactWhileRunning }
    public static var newCoordinator: String { en.newCoordinator }
    public static var newCoordinatorDetail: String { en.newCoordinatorDetail }
    public static var newCoordinatorWhileRunning: String { en.newCoordinatorWhileRunning }
    public static func phoneConfirmBody(waits: Int, running: Bool) -> String {
        en.phoneConfirmBody(waits: waits, running: running)
    }
    public static func phoneConfirmMessage(waits: [CoordinatorPendingWait], running: Bool) -> String {
        en.phoneConfirmMessage(waits: waits, running: running)
    }
}

/// Board 02's copy, from the keys `coordinatorHandoffCopy` in src/shared/src/coordinator-handoff.ts draws:
/// `Words` in the reader's language, the statics in English.
public enum CoordinatorHandoffCopy {
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var confirmTitle: String { l10n.t(OrbitL10n.Sessions.consoleHandoffConfirmTitle) }
        public func confirmBody(_ projectTitle: String) -> String {
            l10n.t(OrbitL10n.Sessions.consoleHandoffConfirmBody, ["project": .text(projectTitle)])
        }
        public func confirmBodyWhileRunning(_ projectTitle: String) -> String {
            l10n.t(OrbitL10n.Sessions.consoleHandoffConfirmBodyRunning, ["project": .text(projectTitle)])
        }
        public var noteRowTitle: String { l10n.t(OrbitL10n.Sessions.consoleHandoffNoteRow) }
        public var noteRowDetail: String { l10n.t(OrbitL10n.Sessions.consoleHandoffNoteRowDetail) }
        public func waitsRowTitle(_ count: Int) -> String {
            l10n.t(OrbitL10n.Sessions.consoleHandoffWaitsMoveOver, ["count": .number(count)])
        }
        /// A paused wait in the macOS confirm's list (the handoff task's note: phones show only the count).
        public var pausedSuffix: String { l10n.t(OrbitL10n.Sessions.consoleHandoffPausedSuffix) }
        /// The words after a wait's label naming its kind (`COORDINATOR_PENDING_WAIT_KIND_LABELS`); nil for a
        /// watch, whose label already says what it waits for.
        public func waitKind(_ kind: CoordinatorPendingWaitKind) -> String? {
            switch kind {
            case .watch: return nil
            case .subagent: return l10n.t(OrbitL10n.Sessions.consoleHandoffWaitSubAgent)
            case .job: return l10n.t(OrbitL10n.Sessions.consoleHandoffWaitJob)
            case .wakeup: return l10n.t(OrbitL10n.Sessions.consoleHandoffWaitWakeup)
            case .loop: return l10n.t(OrbitL10n.Sessions.consoleHandoffWaitLoop)
            }
        }
        /// One wait as the confirm and the moved-here list name it (`coordinatorPendingWaitLine`): its label,
        /// " (paused)" when paused, then " · <kind>" unless it is a watch.
        public func waitLine(_ wait: CoordinatorPendingWait) -> String {
            wait.label + (wait.paused ? pausedSuffix : "") + (waitKind(wait.kind).map { " · \($0)" } ?? "")
        }
        public var cancel: String { l10n.t(OrbitL10n.Common.cancel) }
        public var handOver: String { l10n.t(OrbitL10n.Sessions.consoleHandoffHandOver) }
        public var badgeHandingOver: String { l10n.t(OrbitL10n.Sessions.consoleHandoffBadge) }
        public var writing: String { l10n.t(OrbitL10n.Sessions.consoleHandoffWriting) }
        public var compacting: String { l10n.t(OrbitL10n.Sessions.consoleHandoffCompacting) }
        public var skipNote: String { l10n.t(OrbitL10n.Sessions.consoleHandoffSkipNote) }
        public var cancelHandover: String { l10n.t(OrbitL10n.Sessions.consoleHandoffCancel) }
        public var handingOver: String { l10n.t(OrbitL10n.Sessions.consoleHandoffHandingOver) }
        public var noteCardTitle: String { l10n.t(OrbitL10n.Sessions.consoleHandoffNoteCard) }
        public func waitsMovedHere(_ count: Int) -> String {
            l10n.t(OrbitL10n.Sessions.consoleHandoffWaitsMovedHere, ["count": .number(count)])
        }
        public func historyBefore(_ decisions: Int, _ merges: Int) -> String? {
            guard decisions != 0 || merges != 0 else { return nil }
            return l10n.t(OrbitL10n.Sessions.consoleHandoffHistoryBefore,
                          ["decisions": .number(decisions), "merges": .number(merges)])
        }
        public var openPrevious: String { l10n.t(OrbitL10n.Sessions.consoleHandoffOpenPrevious) }
        public var handedOver: String { l10n.t(OrbitL10n.Sessions.consoleHandoffHandedOver) }
        public var openIt: String { l10n.t(OrbitL10n.Sessions.consoleHandoffOpenIt) }
        public var tryAgain: String { l10n.t(OrbitL10n.Sessions.transcriptTryAgain) }
        public var handOverWithoutNote: String { l10n.t(OrbitL10n.Sessions.consoleHandoffWithoutNote) }
        public var keepThisCoordinator: String { l10n.t(OrbitL10n.Sessions.consoleHandoffKeep) }
        public var successorRowTitle: String { l10n.t(OrbitL10n.Sessions.consoleHandoffRunsOn) }
        public var successorKeep: String { l10n.t(OrbitL10n.Sessions.consoleHandoffSame) }
        public var successorRowDetail: String { l10n.t(OrbitL10n.Sessions.consoleHandoffRunsOnDetail) }
        /// A handoff press the server refused (`refused`): web's toast title, this line's lead.
        public var refused: String { l10n.t(OrbitL10n.Sessions.consoleHandoffRefused) }
        /// The line a refused press leaves, `reason` being `APIClient.failureReason` (a sentence's tail).
        public func refusal(_ reason: String) -> String {
            l10n.t(OrbitL10n.Sessions.consoleHandoffRefusedSentence, ["reason": .text(reason)])
        }

        /// `COORDINATOR_HANDOFF_FAILURE_REASONS`, and the sentence a failure shows when the server sent
        /// none (`coordinatorHandoffFailureSentence`).
        public func failureReason(_ code: CoordinatorHandoffFailureCode) -> String {
            switch code {
            case .turnFailed: return l10n.t(OrbitL10n.Sessions.consoleHandoffWhyTurnFailed)
            case .turnStopped: return l10n.t(OrbitL10n.Sessions.consoleHandoffWhyTurnStopped)
            case .timedOut: return l10n.t(OrbitL10n.Sessions.consoleHandoffWhyTimedOut)
            case .emptyNote: return l10n.t(OrbitL10n.Sessions.consoleHandoffWhyEmptyNote)
            case .replaceFailed: return l10n.t(OrbitL10n.Sessions.consoleHandoffWhyReplaceFailed)
            case .coordinatorCantRun: return l10n.t(OrbitL10n.Sessions.consoleHandoffWhyCantRun)
            }
        }
        public func failureSentence(_ code: CoordinatorHandoffFailureCode) -> String {
            l10n.t(OrbitL10n.Sessions.consoleHandoffNotWritten, ["reason": .text(failureReason(code))])
        }
    }
    private static let en = Words(OrbitL10n(.en))

    public static var confirmTitle: String { en.confirmTitle }
    public static func confirmBody(_ projectTitle: String) -> String { en.confirmBody(projectTitle) }
    public static func confirmBodyWhileRunning(_ projectTitle: String) -> String { en.confirmBodyWhileRunning(projectTitle) }
    public static var noteRowTitle: String { en.noteRowTitle }
    public static var noteRowDetail: String { en.noteRowDetail }
    public static func waitsRowTitle(_ count: Int) -> String { en.waitsRowTitle(count) }
    public static var pausedSuffix: String { en.pausedSuffix }
    public static func waitKind(_ kind: CoordinatorPendingWaitKind) -> String? { en.waitKind(kind) }
    public static func waitLine(_ wait: CoordinatorPendingWait) -> String { en.waitLine(wait) }
    public static var cancel: String { en.cancel }
    public static var handOver: String { en.handOver }
    public static var badgeHandingOver: String { en.badgeHandingOver }
    public static var writing: String { en.writing }
    public static var compacting: String { en.compacting }
    public static var skipNote: String { en.skipNote }
    public static var cancelHandover: String { en.cancelHandover }
    public static var handingOver: String { en.handingOver }
    public static var noteCardTitle: String { en.noteCardTitle }
    public static func waitsMovedHere(_ count: Int) -> String { en.waitsMovedHere(count) }
    public static func historyBefore(_ decisions: Int, _ merges: Int) -> String? { en.historyBefore(decisions, merges) }
    public static var openPrevious: String { en.openPrevious }
    public static var handedOver: String { en.handedOver }
    public static var openIt: String { en.openIt }
    public static var tryAgain: String { en.tryAgain }
    public static var handOverWithoutNote: String { en.handOverWithoutNote }
    public static var keepThisCoordinator: String { en.keepThisCoordinator }
    public static var successorRowTitle: String { en.successorRowTitle }
    public static var successorKeep: String { en.successorKeep }
    public static var successorRowDetail: String { en.successorRowDetail }
    public static var refused: String { en.refused }
    public static func refusal(_ reason: String) -> String { en.refusal(reason) }
    public static func failureSentence(_ code: CoordinatorHandoffFailureCode) -> String { en.failureSentence(code) }

    /// `COORDINATOR_HANDOFF_SECTIONS`: the note's four sections, in order. The headings the agent writes, so they
    /// stay English in every language.
    public static let sections = ["Where things stand", "Rulings not yet recorded", "Waiting on", "Next"]
}

/// One of the handoff's presses, and the endpoint it goes to.
public enum CoordinatorHandoffAction: String, Equatable, Sendable, CaseIterable {
    case start, skip, cancel, retry

    var pathSuffix: String { self == .start ? "" : "/\(rawValue)" }
}

/// Who may see which action, and when (board 01's notes ①–④, board 03's ④).
public enum CoordinatorContextActions {
    /// What Compact sends: the engine's own command, as if typed.
    public static let compactCommand = "/compact"

    /// The note turn's `clientTurnId` prefix (`COORDINATOR_HANDOFF_TURN_PREFIX`). The turn is the
    /// platform's, not the owner's, so the transcript does not draw it as a message.
    public static let handoffTurnPrefix = "coordinator-handoff:v1:"

    public static func isHandoffTurn(clientTurnId: String?) -> Bool {
        clientTurnId?.hasPrefix(handoffTurnPrefix) == true
    }

    /// The note turn's first line (`COORDINATOR_HANDOFF_PROMPT_HEAD`). A listed turn carries no
    /// `clientTurnId`, so the queue tells the platform's prompt by this line and draws no row for it.
    public static let handoffPromptHead = "From Orbit · handoff note"

    public static func isHandoffPrompt(_ text: String?) -> Bool {
        text?.hasPrefix(handoffPromptHead) == true
    }

    /// Compact is offered only where the session's engine lists `compact` among its slash assets — so
    /// not on Codex (no registry) and not on Cursor, which lists none by that name.
    public static func offersCompact(slashItems: [SlashCommandInfo], engine: String?) -> Bool {
        ComposerSlash.forEngine(items: slashItems, engine: engine)
            .contains { $0.name == "compact" && $0.type != "local" }
    }

    /// Compact waits for the running turn to end (greyed out, "Available when this turn ends."), and
    /// for a handoff that has the composer locked.
    public static func compactEnabled(running: Bool, handoff: SessionCoordinatorHandoff? = nil) -> Bool {
        !running && !locksComposer(handoff)
    }

    /// Compact is drawn emphasised (accent icon, default focus) from 75% — where the ring turns orange.
    public static func emphasizesCompact(percent: Int) -> Bool { percent >= 75 }

    /// Start a new coordinator: only on the project's current coordinator (the session the project
    /// points at — `projectId`), only while it is not completed, and not while a handoff of it is
    /// already shown in the conversation (that row carries the presses that apply then).
    public static func offersNewCoordinator(_ session: Session?) -> Bool {
        guard let session, session.projectId != nil else { return false }
        guard session.effectiveLifecycleState == .open else { return false }
        return session.coordinatorHandoff == nil
    }

    /// The composer is disabled while the note is being written and while the replacement runs.
    public static func locksComposer(_ handoff: SessionCoordinatorHandoff?) -> Bool {
        handoff?.state == .writing || handoff?.state == .handingOver
    }
}

/// What the outgoing coordinator's conversation shows of its handoff (board 02 ②, ④, ⑤).
public enum CoordinatorHandoffRow: Equatable, Sendable {
    /// ② "Writing the handoff note 0:24", with Skip the note and Cancel handover — or "Compacting…"
    /// with the same clock while the engine compacts before it can write the note (⑥).
    case writing(startedAt: Date?, label: String)
    /// ② "Handing over to a new coordinator…" — the note is in and the replacement runs.
    case handingOver
    /// ⑤ The reason, and the presses that can still work.
    case failed(reason: String, actions: [CoordinatorHandoffAction])
    /// ④ "Handed over to a new coordinator." with Open it, in place of the composer.
    case completed(successorSessionID: String)

    /// `enginePhase` is the session's (`Session.enginePhase`): `compacting` turns the WRITING label.
    public static func resolve(_ handoff: SessionCoordinatorHandoff?, enginePhase: String? = nil,
                               l10n: OrbitL10n = OrbitL10n(.en)) -> CoordinatorHandoffRow? {
        guard let handoff else { return nil }
        let words = CoordinatorHandoffCopy.Words(l10n)
        switch handoff.state {
        case .writing:
            return .writing(startedAt: RelativeTime.parse(handoff.startedAt),
                            label: enginePhase == "compacting" ? words.compacting : words.writing)
        case .handingOver:
            return .handingOver
        case .failed:
            // The server stores a code's own sentence in English, so that one is said again from its code;
            // any other sentence it stored is shown as it is.
            let code = handoff.failureCode
            let stored = handoff.failureReason
            let own = stored == nil || stored == code.map(CoordinatorHandoffCopy.failureSentence)
            let reason = own ? words.failureSentence(code ?? .turnFailed) : stored ?? ""
            // The replacement threw after the outgoing coordinator was completed: there is nothing
            // to try again on and nothing to keep, so only the press that needs no note remains.
            let actions: [CoordinatorHandoffAction] = handoff.failureCode == .replaceFailed
                ? [.skip] : [.retry, .skip, .cancel]
            return .failed(reason: reason, actions: actions)
        case .completed:
            guard let successor = handoff.handedOverToSessionId else { return nil }
            return .completed(successorSessionID: successor)
        case .cancelled, .unknown:
            return nil
        }
    }

    /// The label each failure press carries.
    public static func label(_ action: CoordinatorHandoffAction, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = CoordinatorHandoffCopy.Words(l10n)
        switch action {
        case .start: return words.handOver
        case .retry: return words.tryAgain
        case .skip: return words.handOverWithoutNote
        case .cancel: return words.keepThisCoordinator
        }
    }

    /// "0:24" — the WRITING timer, minutes and seconds.
    public static func clock(since start: Date?, now: Date = Date()) -> String {
        guard let start else { return "0:00" }
        let whole = max(0, Int(now.timeIntervalSince(start)))
        return "\(whole / 60):" + String(format: "%02d", whole % 60)
    }
}

/// The successor's note card (board 02 ③): the note split into its sections.
public struct CoordinatorHandoffNote: Equatable, Sendable {
    public struct Section: Equatable, Sendable {
        public let title: String
        public let items: [String]
    }
    public let sections: [Section]
    /// Text before the first section heading, or a note with no headings at all.
    public let preamble: String

    /// Reads markdown headings (`#`…, or a line that is a bold section name) and `-`/`*` bullets.
    public static func parse(_ note: String) -> CoordinatorHandoffNote {
        var sections: [Section] = []
        var preamble: [String] = []
        var title: String?
        var items: [String] = []
        func flush() {
            if let title { sections.append(Section(title: title, items: items)) }
            items = []
        }
        for raw in note.components(separatedBy: .newlines) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty { continue }
            if let heading = headingText(line) {
                flush()
                title = heading
                continue
            }
            var item = line
            for marker in ["- ", "* ", "• "] where item.hasPrefix(marker) {
                item = String(item.dropFirst(marker.count))
            }
            if title == nil { preamble.append(item) } else { items.append(item) }
        }
        flush()
        return CoordinatorHandoffNote(sections: sections, preamble: preamble.joined(separator: "\n"))
    }

    private static func headingText(_ line: String) -> String? {
        var text = line
        if text.hasPrefix("#") {
            text = String(text.drop { $0 == "#" }).trimmingCharacters(in: .whitespaces)
            return text.isEmpty ? nil : text.trimmingCharacters(in: CharacterSet(charactersIn: "*:"))
        }
        let bare = text.trimmingCharacters(in: CharacterSet(charactersIn: "*_:"))
            .trimmingCharacters(in: .whitespaces)
        return CoordinatorHandoffCopy.sections.contains(bare) ? bare : nil
    }
}

/// Pure counts of readable records strictly before a conversation's creation.
public enum CoordinatorCleanStart {
    public struct Counts: Equatable, Sendable {
        public let decisions: Int
        public let merges: Int
    }

    public static func counts(createdAt: String?, decisions: [String], merges: [String]) -> Counts {
        guard let createdAt, let start = ThinkingSummary.date(createdAt) else {
            return Counts(decisions: 0, merges: 0)
        }
        func before(_ stamps: [String]) -> Int {
            stamps.filter { stamp in
                guard let at = ThinkingSummary.date(stamp) else { return false }
                return at < start
            }.count
        }
        return Counts(decisions: before(decisions), merges: before(merges))
    }
}
