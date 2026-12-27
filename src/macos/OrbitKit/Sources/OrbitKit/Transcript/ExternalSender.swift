import Foundation

// Somebody outside Orbit who sent a turn: a member of a connected Feishu group whose words the bot
// handed to one of the owner's sessions (docs/feishu-bot-design.md §8.2). The control plane records it
// from the event Feishu delivered — on the `user` event's payload (`externalSender`) and on the session
// row beside `lastUserText` (`lastUserFromExternal`) — and a client draws it as `From Feishu · <name>`:
// over the words in the conversation, and in front of them on the row, where "You:" would put a group
// member's request in the owner's mouth. Somebody the owner invited to reply in the session
// (`ORBIT_GUEST`, docs/session-guests-design.md §3) is another Orbit account, recorded the same way and
// drawn as `From <name>` in the same two places. A connected DingTalk group's member (`DINGTALK`,
// docs/design/dingtalk-bot.md §5.1) is a Feishu one's twin, drawn as `From DingTalk · <name>`. The web reads the same fields with `parseExternalSender`
// (src/web/src/lib/externalSender.ts); `ExternalSenderParityTests` holds the two ends' words together.

/// Who outside Orbit sent a turn. Mirrors `@orbit/shared`'s `ExternalMessageFrom`.
public struct ExternalMessageFrom: Sendable, Equatable, Codable {
    /// Where the sender is: `FEISHU` or `DINGTALK`, a connected group's member there, or `ORBIT_GUEST`, an Orbit
    /// account the owner invited to reply in this session.
    public let source: String
    /// The sender's name when the turn was written: as Feishu or DingTalk gave it (nil when it did not),
    /// or the guest's Orbit account name, which a guest always has.
    public let name: String?

    public init(source: String = ExternalSender.feishuSource, name: String?) {
        self.source = source
        self.name = name
    }

    private enum CodingKeys: String, CodingKey { case source, name }

    /// Decodes only a sender this build knows (`ExternalSender.parse`'s rule), so a row from a newer
    /// control plane with another source reads as no sender rather than failing the list.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let source = try c.decode(String.self, forKey: .source)
        let name = ExternalSender.trimmedName(try? c.decodeIfPresent(String.self, forKey: .name))
        guard let known = ExternalSender.known(source: source, name: name) else {
            throw DecodingError.dataCorruptedError(forKey: .source, in: c, debugDescription: "unknown source \(source)")
        }
        self = known
    }
}

/// What the sender line says, in the web's own words (`lib/externalSender.ts`).
public enum ExternalSender {
    public static let feishuSource = "FEISHU"
    public static let dingtalkSource = "DINGTALK"
    public static let guestSource = "ORBIT_GUEST"
    /// `EXTERNAL_SENDER_FROM_FEISHU`.
    public static let fromFeishu = OrbitL10n(.en).t(OrbitL10n.Sessions.messageFromFeishu)
    /// `EXTERNAL_SENDER_NAME_SEPARATOR`.
    public static let nameSeparator = " · "
    /// Never sent by a server: the guest view marks the guest's OWN messages with it
    /// (`GuestTranscript.ownMessages`), so they are headed `You` on a page where the conversation is
    /// somebody else's — the web's `sentByReader` (Transcript.tsx).
    public static let readerSource = "ORBIT_READER"
    public static let you = OrbitL10n(.en).t(OrbitL10n.Sessions.lineYou)

    /// The sender a payload or a row carries, or nil. Anything that is not one — absent, from an older
    /// server, or of a source this build does not know — reads as nil, so the turn keeps the reading it
    /// has always had (web `parseExternalSender`).
    public static func parse(_ value: JSONValue?) -> ExternalMessageFrom? {
        guard case .object(let from)? = value, let source = from["source"]?.stringValue else { return nil }
        return known(source: source, name: trimmedName(from["name"]?.stringValue))
    }

    /// A sender of a source this build knows. A guest is an Orbit account, which always has a name:
    /// one without it is not a guest this build can name, and reads as no sender.
    static func known(source: String, name: String?) -> ExternalMessageFrom? {
        switch source {
        case feishuSource: return ExternalMessageFrom(source: feishuSource, name: name)
        case dingtalkSource: return ExternalMessageFrom(source: dingtalkSource, name: name)
        case guestSource: return name.map { ExternalMessageFrom(source: guestSource, name: $0) }
        case readerSource: return ExternalMessageFrom(source: readerSource, name: nil)
        default: return nil
        }
    }

    /// `From <name>` for a guest; `From Feishu · <name>`, or `From Feishu` when Feishu would not say
    /// the name; DingTalk's likewise (web `externalSenderLabel`).
    public static func label(_ from: ExternalMessageFrom) -> String { label(from, l10n: OrbitL10n(.en)) }

    /// The same line in one UI language.
    public static func label(_ from: ExternalMessageFrom, l10n: OrbitL10n) -> String {
        if from.source == readerSource { return l10n.t(OrbitL10n.Sessions.lineYou) }
        if from.source == dingtalkSource {
            guard let name = from.name else { return l10n.t(OrbitL10n.Sessions.messageFromDingTalk) }
            return l10n.t(OrbitL10n.Sessions.messageFromDingTalkNamed, ["name": .text(name)])
        }
        guard let name = from.name else { return l10n.t(OrbitL10n.Sessions.messageFromFeishu) }
        return l10n.t(from.source == guestSource ? OrbitL10n.Sessions.messageFromNamed : OrbitL10n.Sessions.messageFromFeishuNamed,
                      ["name": .text(name)])
    }

    static func trimmedName(_ raw: String?) -> String? {
        guard let name = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else { return nil }
        return name
    }
}
