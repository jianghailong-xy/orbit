import Foundation

/// The message a Feishu reply was made to, quoted at the top of the reply's bubble so "Why?" says what it is about.
/// The server records its start on the turn (`repliedTo`, sessions/turn-cards.ts) and the web draws it with
/// `RepliedToQuote` (components/Transcript.tsx); its words are the web's.
public enum RepliedTo {
    public static func heading(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.repliedToHeading)
    }

    public static let heading: String = heading()

    /// The quote a payload carries; nil when it carries none, or only blanks.
    public static func parse(_ value: JSONValue?) -> String? {
        guard case .string(let text)? = value,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return text
    }

    /// The quote as it is drawn: plain text, as a session row previews a message.
    public static func shown(_ text: String) -> String {
        let plain = SessionLine.plainPreview(text)
        return plain.isEmpty ? text : plain
    }
}
