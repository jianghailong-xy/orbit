import Foundation

// Another Orbit session's message, as the control plane recorded who sent it beside the turn's echo
// (`sessionMessage`, apiserver `sessions/session-message.ts`).
//
// `session_send` and `project_send` write a turn into this conversation that the account owner did
// not type, and without this it was drawn as the owner's own bubble — the reader looking at another
// agent's words in their own name. The sender is the server's to record, from the caller's own
// identity, never from anything the caller sent. The web reads the same payload with
// `parseSessionMessage` (src/web/src/lib/sessionMessage.ts) and draws it as `SessionMessageCard.tsx`;
// this is that rule for iOS and macOS: the one field that makes a payload a card, the same defaults,
// and a payload that is not a card parses as NOTHING — which leaves every turn the owner typed, and
// every turn stored before the payload existed, drawn exactly as it was.
// `SessionMessageCopyParityTests` holds the two ends' words to each other. Nothing here is read out
// of the message's text.

/// Who sent one turn, when it was another Orbit session. Mirrors `@orbit/shared`'s
/// `SessionMessageCard`.
public struct SessionMessage: Sendable, Equatable, Codable {
    /// The sending session, in the uuid spelling every other read of one uses.
    public let fromSessionId: String
    public let fromTitle: String
    /// The sending session's workspace — the agent it runs as.
    public let fromAgentName: String
    /// The task the sending session runs; nil when it runs none.
    public let fromTaskId: String?
    /// The sending session's stored mode (`from-mode` in the block); nil on an event stored before the
    /// card carried it. Nothing draws it yet, here or on the web.
    public let fromMode: String?
    /// The sender runs narrower than the session it wrote to, by the server's own comparison; nil when
    /// it does not.
    public let fromModeNarrower: Bool?
    /// The request this message is, when its sender asked for a reply (`expectReply`) — the
    /// request's public id; nil on every message that asked for none. Its state is not here: the
    /// card reads it live (`SessionRequestView`), because the stored event never changes and the
    /// state does.
    public let requestId: String?

    public init(fromSessionId: String, fromTitle: String = "", fromAgentName: String = "",
                fromTaskId: String? = nil, fromMode: String? = nil, fromModeNarrower: Bool? = nil,
                requestId: String? = nil) {
        self.fromSessionId = fromSessionId
        self.fromTitle = fromTitle
        self.fromAgentName = fromAgentName
        self.fromTaskId = fromTaskId
        self.fromMode = fromMode
        self.fromModeNarrower = fromModeNarrower
        self.requestId = requestId
    }

    /// The card a `user` event's payload carries, or nil for the ordinary case — every turn the
    /// account owner, a headless credential or the platform itself wrote.
    public static func parse(_ payload: JSONValue) -> SessionMessage? {
        parseCard(payload["sessionMessage"])
    }

    /// A card names the session that sent it: that is what makes it one, and a value without it is
    /// not drawn at all — never half a card. Every other field defaults, exactly as the web's reader
    /// defaults it.
    public static func parseCard(_ value: JSONValue?) -> SessionMessage? {
        guard case .object(let card)? = value,
              let from = card["fromSessionId"]?.stringValue, !from.isEmpty else { return nil }
        let task = card["fromTaskId"]?.stringValue
        let mode = card["fromMode"]?.stringValue
        let request = card["requestId"]?.stringValue
        return SessionMessage(fromSessionId: from,
                              fromTitle: card["fromTitle"]?.stringValue ?? "",
                              fromAgentName: card["fromAgentName"]?.stringValue ?? "",
                              fromTaskId: task?.isEmpty == false ? task : nil,
                              fromMode: mode?.isEmpty == false ? mode : nil,
                              fromModeNarrower: card["fromModeNarrower"]?.boolValue == true ? true : nil,
                              requestId: request?.isEmpty == false ? request : nil)
    }
}

/// Who sent the message a session row previews (`Session.lastUserText`), when another Orbit session
/// did — `session_send`, `project_send` or `session_interrupt` (docs/session-list-projects-design.md
/// §3.5). Mirrors `@orbit/shared`'s `SessionMessageFrom`: the same two facts the card names its sender
/// by, as they stood when the message was written. The rows carry it as `lastUserFrom`, nil when the
/// account owner wrote the message. Both fields default, as the card's do, so a value this build reads
/// only in part still says that someone other than the owner sent it.
public struct SessionMessageFrom: Sendable, Equatable, Codable {
    /// The sending session, in the uuid spelling every other read of one uses.
    public let sessionId: String
    public let title: String

    public init(sessionId: String, title: String = "") {
        self.sessionId = sessionId
        self.title = title
    }

    private enum CodingKeys: String, CodingKey { case sessionId, title }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = (try? values.decodeIfPresent(String.self, forKey: .sessionId)) ?? ""
        title = (try? values.decodeIfPresent(String.self, forKey: .title)) ?? ""
    }
}

/// That the message a session row previews (`Session.lastUserText`) is Orbit's own: a turn the control
/// plane wrote itself — a fact told to a coordinator, the answer to a criteria proposal, a watch's wake,
/// the owner's answer handed on, a task run's brief (docs/session-list-projects-design.md §3.5, owner
/// 2026-11-07). Mirrors `@orbit/shared`'s `OrbitMessageFrom`. The rows carry it as `lastUserFromOrbit`,
/// nil for anybody else's words, and the row says `Orbit: …` (`SessionLine.orbitLine`).
public struct OrbitMessageFrom: Sendable, Equatable, Codable {
    /// The card the conversation draws a coordinator's notification as, read by the conversation's own
    /// rule (`CoordinatorDelivery.parseCard`): the row says that line's sentence. Nil for every other
    /// message of Orbit's — and for a card this build cannot read — whose row says its first line.
    public let coordinatorDelivery: CoordinatorDelivery?

    public init(coordinatorDelivery: CoordinatorDelivery? = nil) {
        self.coordinatorDelivery = coordinatorDelivery
    }

    private enum CodingKeys: String, CodingKey { case coordinatorDelivery }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        coordinatorDelivery = CoordinatorDelivery.parseCard(try? values.decodeIfPresent(JSONValue.self, forKey: .coordinatorDelivery))
    }
}

/// What the card says, in the web's own words: `lib/sessionMessage.ts`, which
/// `SessionMessageCopyParityTests` holds this end to.
public enum SessionMessageCard {
    /// The card's fixed words in one UI language; the statics below are the English ones.
    public struct Words: Sendable {
        private let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        /// The word in front of the sending session's title, on the card's head.
        public var from: String { l10n.t(OrbitL10n.Sessions.messageFrom) }
        /// What a session with no title is called where its title would be.
        public var untitled: String { l10n.t(OrbitL10n.Sessions.listUntitled) }
        /// Who this is not: the help and the accessibility label of the line that names the sender
        /// (docs/mocks/session-message-bubble, owner 2026-11-12), no longer a sentence on screen.
        public var notYou: String { l10n.t(OrbitL10n.Sessions.messageFromSession) }
        public var openTask: String { l10n.t(OrbitL10n.Sessions.messageItsTask) }
        public var undelivered: String { l10n.t(OrbitL10n.Sessions.messageUndelivered) }
        public var showMore: String { l10n.t(OrbitL10n.Sessions.messageShowMore) }
        public var showLess: String { l10n.t(OrbitL10n.Common.showLess) }
    }
    private static let en = Words(OrbitL10n(.en))

    public static let from = en.from
    public static let untitled = en.untitled
    public static let notYou = en.notYou
    public static let openTask = en.openTask
    public static let undelivered = en.undelivered

    /// A long message folds by its rendered height, not its length (docs/mocks/session-message-clamp,
    /// approved 2026-11-11; 4 of 6 since docs/mocks/session-message-bubble, 2026-11-12): taller than
    /// `clampFrom` lines, it shows its first `clampLines` and `showMore`; opened, the whole text and
    /// `showLess`. Web: `SessionMessageCard.tsx`'s `SESSION_MESSAGE_CLAMP_*`.
    public static let clampLines = 4
    public static let clampFrom = 6
    public static let showMore = en.showMore
    public static let showLess = en.showLess

    /// Whether a body `height` tall, at `lineHeight` per line, is long enough to fold. Nothing
    /// measured yet (a zero line height) folds nothing.
    public static func folds(height: Double, lineHeight: Double) -> Bool {
        lineHeight > 0 && height > lineHeight * Double(clampFrom)
    }

    /// The sending session as the card names it: its title, or what an untitled one is called.
    public static func title(_ card: SessionMessage, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let title = card.fromTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        return title.isEmpty ? Words(l10n).untitled : title
    }

    /// The foot line's first item, when the message was sent: "2m ago". Nil with no time to say;
    /// the task, the request and the attached note follow it on the same line, each after " · ".
    public static func meta(ts: String? = nil, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let ts else { return nil }
        return RelativeTime.format(ts, now: now).map(l10n.agoWords)
    }

    /// The card's line for a sender that runs narrower than this session, each mode as the mode
    /// picker names it (web `sessionMessageNarrower`; board session-message-attached-line ③).
    public static func narrower(from: String, to: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.messageNarrower,
               ["from": .text(modeLabel(from, l10n)), "to": .text(modeLabel(to, l10n))])
    }

    /// The card's line when a session message's recorded block says the sender runs narrower than
    /// this session; nil otherwise. Nothing else in the note is drawn (owner, 2026-11-18).
    public static func narrowerLine(_ note: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let note else { return nil }
        let range = NSRange(note.startIndex..., in: note)
        let blocks = blockPattern.matches(in: note, range: range).compactMap { Range($0.range, in: note).map { String(note[$0]) } }
        return blocks.lazy.compactMap { block -> String? in
            guard let m = narrowerPattern.firstMatch(in: block, range: NSRange(block.startIndex..., in: block)),
                  let from = Range(m.range(at: 1), in: block), let to = Range(m.range(at: 2), in: block) else { return nil }
            return Self.narrower(from: String(block[from]), to: String(block[to]), l10n: l10n)
        }.first
    }

    /// The block delivery appends after another session's message (apiserver `sessionMessageBlock`).
    private static let blockPattern = try! NSRegularExpression(pattern: "<orbit-session-message\\b[^>]*>[\\s\\S]*?</orbit-session-message>")
    /// The block's sentence for a sender that may do less than this session (apiserver `narrowerSenderNote`).
    private static let narrowerPattern = try! NSRegularExpression(pattern: "The sender runs in (\\S+), which is narrower than this session's (\\S+)\\.")

    private static func modeLabel(_ mode: String, _ l10n: OrbitL10n) -> String {
        guard let known = PermissionMode(rawValue: mode) else { return mode }
        switch known {
        case .default:     return l10n.t(OrbitL10n.Sessions.pickerModeDefault)
        case .acceptEdits: return l10n.t(OrbitL10n.Sessions.pickerModeAcceptEdits)
        case .plan:        return l10n.t(OrbitL10n.Sessions.pickerModePlan)
        case .auto:        return l10n.t(OrbitL10n.Sessions.pickerModeAuto)
        case .dontAsk:     return l10n.t(OrbitL10n.Sessions.pickerModeDontAsk)
        case .bypass:      return l10n.t(OrbitL10n.Sessions.pickerModeBypass)
        }
    }

    /// The session that sent the message, as the app's own `orbit-session:` door.
    public static func sessionLink(_ card: SessionMessage) -> URL? {
        link(card.fromSessionId, scheme: "orbit-session")
    }

    /// The task the sending session runs, as the app's own `orbit-task:` door.
    public static func taskLink(_ card: SessionMessage) -> URL? {
        link(card.fromTaskId, scheme: "orbit-task")
    }

    private static func link(_ id: String?, scheme: String) -> URL? {
        guard let id, PublicID.toUUID(id) != nil else { return nil }
        return URL(string: "\(scheme):\(id)")
    }
}
