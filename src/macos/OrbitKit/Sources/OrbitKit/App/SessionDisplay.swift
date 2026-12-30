import Foundation

/// The session facts the two display functions read (contracts/session-state.contract.json), from
/// whichever payload a surface holds. `phase` and `released` absent is an older server.
public struct SessionDisplayFacts: Equatable, Sendable {
    public var phase: SessionPhase?
    public var released: Bool?
    public var lastTurnOutcome: SessionTurnOutcome?
    public var waitingOn: SessionWaitingOn?
    /// Why a HOLD is held: a paused account says Account paused where any other hold says On hold.
    public var holdReason: SessionHoldReason?
    public var endReason: String?
    public var workFinished: Bool?
    public var activity: String?
    public var pendingApprovals: Int?
    public var runningBgCount: Int?
    /// A conversation whose turn runs but whose runner is not answering (`Session.runnerUnreachable`).
    public var runnerUnreachable: Bool?
    public var sandboxQueued: Bool?
    /// Why the last turn failed, as the server classed it (contracts/session-state failureFields);
    /// nil when it did not, or from an older control plane.
    public var failureReason: SessionFailureReason?

    public init(phase: SessionPhase?, released: Bool?, lastTurnOutcome: SessionTurnOutcome? = nil,
                waitingOn: SessionWaitingOn? = nil, endReason: String? = nil, workFinished: Bool? = nil,
                activity: String? = nil, pendingApprovals: Int? = nil, runningBgCount: Int? = nil,
                runnerUnreachable: Bool? = nil, holdReason: SessionHoldReason? = nil, sandboxQueued: Bool? = nil,
                failureReason: SessionFailureReason? = nil) {
        self.phase = phase
        self.released = released
        self.lastTurnOutcome = lastTurnOutcome
        self.waitingOn = waitingOn
        self.holdReason = holdReason
        self.endReason = endReason
        self.workFinished = workFinished
        self.activity = activity
        self.runnerUnreachable = runnerUnreachable
        self.sandboxQueued = sandboxQueued
        self.pendingApprovals = pendingApprovals
        self.runningBgCount = runningBgCount
        self.failureReason = failureReason
    }
}

/// A session's displayed state, including the queued sandbox treatment for a parked session.
public enum SessionDisplayState: String, Equatable, Sendable, CaseIterable {
    case queued, running, idle, sandboxQueued

    public var word: String {
        switch self {
        case .queued:  return "Queued"
        case .running: return "Running"
        case .idle:    return "Idle"
        case .sandboxQueued: return "Sandbox waiting for room"
        }
    }

    /// The state icon: a clock, the spinner, a speech bubble. Only Running carries a colour.
    public var glyph: SessionStatusGlyph {
        switch self {
        case .queued, .sandboxQueued: return .init(shape: .symbol("clock"), tone: .neutral, label: word)
        case .running: return .init(shape: .spinner, tone: .brand, label: word)
        case .idle:    return .init(shape: .symbol("message"), tone: .neutral, label: word)
        }
    }
}

/// One fact that is not activity, drawn as its own mark after the state word, never in place of the
/// state icon. Declared in drawing order. The nine failure marks (docs/mocks/session-failure-cards)
/// are a failed session's class said in place of Failed; their words, tones and icons are the shared
/// copy table's (`SessionFailureCopy.marks`), which the golden file pins.
public enum SessionMark: String, Equatable, Sendable, CaseIterable {
    case needsYou, failed, retrying, onHold, accountPaused, runnerUnreachable
    case orbitError = "ORBIT_ERROR"
    case limitReached = "LIMIT_REACHED"
    case providerUnavailable = "PROVIDER_UNAVAILABLE"
    case signInNeeded = "SIGN_IN_NEEDED"
    case accountNeedsAction = "ACCOUNT_NEEDS_ACTION"
    case setupNeeded = "SETUP_NEEDED"
    case messageRefused = "MESSAGE_REFUSED"
    case checkFailed = "CHECK_FAILED"
    case waitingForPrerequisite = "WAITING_FOR_PREREQUISITE"

    /// The failure mark a class draws, or nil for the classic marks.
    var failureMark: SessionFailureCopy.Mark? {
        let cls: SessionFailureCopy.Class?
        switch self {
        case .orbitError: cls = .harness
        case .limitReached: cls = .providerLimit
        case .providerUnavailable: cls = .providerUnavailable
        case .signInNeeded: cls = .auth
        case .accountNeedsAction: return SessionFailureCopy.accountNeedsAction
        case .setupNeeded: cls = .setup
        case .messageRefused: cls = .request
        case .checkFailed: cls = .taskCheck
        case .waitingForPrerequisite: cls = .policyGate
        default: cls = nil
        }
        return cls.flatMap { SessionFailureCopy.marks[$0] }
    }

    public var word: String {
        if let failureMark { return failureMark.word }
        switch self {
        case .needsYou:    return "Needs you"
        case .failed:      return "Failed"
        case .retrying:    return "Retrying"
        case .onHold:      return "On hold"
        case .accountPaused: return "Account paused"
        case .runnerUnreachable: return "Runner unreachable"
        default:           return ""
        }
    }

    public var symbol: String {
        if let failureMark {
            switch failureMark.icon {
            case .x:     return SessionMark.failed.symbol
            case .hand:  return SessionMark.needsYou.symbol
            case .clock: return "clock"
            }
        }
        switch self {
        case .needsYou:    return "hand.raised.fill"
        case .failed:      return "xmark"
        case .retrying:    return "arrow.clockwise"
        case .onHold:      return "pause"
        case .accountPaused: return "person.crop.circle.badge.clock"
        case .runnerUnreachable: return "wifi.slash"
        default:           return ""
        }
    }

    /// Amber: the person has to act (a paused account only they can switch or resume, too). Red: a failure
    /// nobody is retrying. Everything else is grey — a wait (a limit, an outage, a prerequisite) included.
    public var tone: SessionStatusGlyph.Tone {
        if let failureMark {
            switch failureMark.tone {
            case .red:   return .error
            case .amber: return .warning
            case .grey:  return .neutral
            }
        }
        switch self {
        case .needsYou, .accountPaused: return .warning
        case .failed:   return .error
        default:        return .neutral
        }
    }
}

/// A fact a list row draws as an icon at the end of its title line instead of a chip (the owner,
/// 2026-11-27; web `SessionRowIcon`): a held queued turn (On hold), which every other surface still
/// draws as a mark; and background work still running and a wake (a watch, a scheduled wake-up or an
/// armed retry) that will resume a held session, which no other surface draws. Failed and Retrying
/// are a project row's alone: a session row says a failure as a chip at the right end of its second
/// line, per failure class (docs/mocks/session-failure-cards; web `sessionRowMarks`). Interrupted,
/// Finished and Ended are not drawn at all.
public enum SessionRowIcon: String, Equatable, Sendable, CaseIterable {
    case failed, retrying, onHold, background, willResume

    public var symbol: String {
        switch self {
        case .failed:     return SessionMark.failed.symbol
        case .retrying:   return SessionMark.retrying.symbol
        case .onHold:     return SessionMark.onHold.symbol
        case .background: return "terminal"
        case .willResume: return "eye"
        }
    }

    /// The icon's tooltip and VoiceOver label.
    public var tip: String {
        switch self {
        case .failed:     return SessionMark.failed.word
        case .retrying:   return SessionMark.retrying.word
        case .onHold:     return SessionMark.onHold.word
        case .background: return "Background work running"
        case .willResume: return "Will resume"
        }
    }

    /// Red for Failed (a failure nobody is retrying), grey otherwise.
    public var tone: SessionStatusGlyph.Tone { self == .failed ? .error : .neutral }

    /// The mark a session list row draws as this icon, if any: On hold alone. Failed and Retrying
    /// stay constructable for the project rows that draw them (`SessionProjectGrouping`).
    init?(mark: SessionMark) {
        switch mark {
        case .onHold:   self = .onHold
        default:        return nil
        }
    }
}

/// The two functions every Apple surface that draws a session's state calls: one for the state,
/// one for the marks. A port of the board's `capture/rules.mjs`, without the Disconnected mark (owner
/// 2026-11-25: a released failure whose runner went offline is Failed like any other). Both answer
/// nil from an older server, and the caller then draws what it always drew.
public enum SessionDisplay {
    public static func hasFacts(_ f: SessionDisplayFacts) -> Bool { f.phase != nil && f.released != nil }

    static func sandboxQueued(_ f: SessionDisplayFacts) -> Bool {
        f.phase == .idle && f.sandboxQueued == true
    }

    /// The state, with the clock override for a parked session waiting for sandbox room.
    public static func state(_ f: SessionDisplayFacts) -> SessionDisplayState? {
        guard hasFacts(f), let phase = f.phase else { return nil }
        if sandboxQueued(f) { return .sandboxQueued }
        switch phase {
        case .pending: return .queued
        case .running: return .running
        case .idle:    return .idle
        }
    }

    /// The end reason a move to another workspace releases a session with (`POST /sessions/:id/move`).
    public static let movedEndReason = "moved"

    /// Released by a move: the server let it go so its runner could commit what it left, which the
    /// person who moved it is not told. Drawn as a held idle session — no Ended mark, its idle word and
    /// glyph — and still resumed by the next message (board docs/mocks/session-move-released; web
    /// `sessionReleasedByMove`).
    public static func releasedByMove(_ f: SessionDisplayFacts) -> Bool {
        f.released == true && f.endReason == movedEndReason
    }

    /// A release the server counts as a failure (decision D9): released, the last turn failed, and
    /// nobody asked for an end.
    static func releasedByFailure(_ f: SessionDisplayFacts) -> Bool {
        f.released == true && (f.endReason ?? "").isEmpty && f.lastTurnOutcome == .failed
    }

    /// The failure class a mark says in place of Failed, as the shared copy table names it
    /// (`SessionFailureCopy`); nil keeps the plain red Failed — no class, an unknown one, an older
    /// server.
    static func failureMark(_ reason: SessionFailureReason?) -> SessionMark? {
        switch SessionFailureCopy.knownClass(reason?.class) {
        case .harness: return .orbitError
        case .providerLimit: return .limitReached
        case .providerUnavailable: return .providerUnavailable
        case .auth: return SessionFailureCopy.needsAccountAction(reason) ? .accountNeedsAction : .signInNeeded
        case .setup: return .setupNeeded
        case .request: return .messageRefused
        case .taskCheck: return .checkFailed
        case .policyGate: return .waitingForPrerequisite
        case nil: return nil
        }
    }

    /// The marks, in drawing order, each read from its own fact. A released failure is its class's
    /// mark, red Failed when the server names none this build knows, whatever its error says (no
    /// client matches error text); one the server will retry (`waitingOn` WAKE) is grey Retrying
    /// instead.
    public static func marks(_ f: SessionDisplayFacts) -> [SessionMark]? {
        guard hasFacts(f) else { return nil }
        var out: [SessionMark] = []
        if f.waitingOn == .person || (f.pendingApprovals ?? 0) > 0 { out.append(.needsYou) }
        if releasedByFailure(f) { out.append(f.waitingOn == .wake ? .retrying : (failureMark(f.failureReason) ?? .failed)) }
        if f.waitingOn == .hold { out.append(f.holdReason == .accountPaused ? .accountPaused : .onHold) }
        if f.runnerUnreachable == true { out.append(.runnerUnreachable) }
        return out
    }

    /// The chips a list row draws after its line: the marks less On hold, its title-line icon (web
    /// `sessionRowMarks`). Nil from an older server.
    public static func rowMarks(_ f: SessionDisplayFacts) -> [SessionMark]? {
        marks(f)?.filter { SessionRowIcon(mark: $0) == nil }
    }

    /// The title-line icons of a list row, in drawing order (web `sessionRowIcons`): On hold (the
    /// mark of that name), then Background and Will resume for a held session.
    public static func rowIcons(_ f: SessionDisplayFacts) -> [SessionRowIcon] {
        var out = (marks(f) ?? []).compactMap(SessionRowIcon.init(mark:))
        guard hasFacts(f), f.released != true else { return out }
        if f.activity == "BACKGROUND_JOB" || (f.runningBgCount ?? 0) > 0 { out.append(.background) }
        if f.waitingOn == .wake { out.append(.willResume) }
        return out
    }

    /// A phone row draws at most two marks; the rest are counted as "+N".
    public static let phoneRowMarkLimit = 2

    public static func phoneRowMarks(_ marks: [SessionMark]) -> (shown: [SessionMark], more: String?) {
        let shown = Array(marks.prefix(phoneRowMarkLimit))
        let rest = marks.count - shown.count
        return (shown, rest > 0 ? "+\(rest)" : nil)
    }

    /// The state word and the marks as one sentence, separated as shared Markdown writes them:
    /// "Idle · Needs you".
    public static func written(_ state: SessionDisplayState, _ marks: [SessionMark]) -> String {
        ([state.word] + marks.map(\.word)).joined(separator: " · ")
    }

    /// The same, as a row's VoiceOver value: "Idle, Needs you".
    public static func spoken(_ state: SessionDisplayState, _ marks: [SessionMark]) -> String {
        ([state.word] + marks.map(\.word)).joined(separator: ", ")
    }
}

extension Session {
    public var displayFacts: SessionDisplayFacts {
        // In a team, a person it waits on is not the reader where another member is in charge.
        let waitingOn = asksAnother && waitingOn == .person ? nil : waitingOn
        return SessionDisplayFacts(phase: phase, released: released, lastTurnOutcome: lastTurnOutcome,
                            waitingOn: waitingOn, endReason: endReason, workFinished: workFinished,
                            activity: activity, pendingApprovals: pendingApprovals,
                            runningBgCount: runningBgCount, runnerUnreachable: runnerUnreachable,
                            holdReason: holdReason, sandboxQueued: sandboxQueued,
                            failureReason: failureReason)
    }
}

extension SessionRef {
    public var displayFacts: SessionDisplayFacts { displayFacts(asksAnother: false) }

    /// A run says nothing of who is in charge; its task does. `asksAnother`: another member is, so a person it waits on
    /// is not the reader.
    public func displayFacts(asksAnother: Bool) -> SessionDisplayFacts {
        SessionDisplayFacts(phase: phase, released: released, lastTurnOutcome: lastTurnOutcome,
                            waitingOn: asksAnother && waitingOn == .person ? nil : waitingOn, endReason: endReason, workFinished: workFinished,
                            activity: activity, runningBgCount: runningBgCount, holdReason: holdReason)
    }
}

extension LinkPreviewSession {
    public var displayFacts: SessionDisplayFacts {
        SessionDisplayFacts(phase: phase, released: released, lastTurnOutcome: lastTurnOutcome,
                            waitingOn: waitingOn, endReason: endReason, workFinished: workFinished,
                            activity: activity, pendingApprovals: pendingApprovals,
                            runningBgCount: runningBgCount, holdReason: holdReason)
    }
}

extension SessionSearchHit {
    public var displayFacts: SessionDisplayFacts {
        SessionDisplayFacts(phase: phase, released: released, lastTurnOutcome: lastTurnOutcome,
                            waitingOn: waitingOn, endReason: endReason, workFinished: workFinished,
                            activity: activity, runningBgCount: runningBgCount, holdReason: holdReason)
    }
}
