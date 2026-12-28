import Foundation

// A session opened from Feishu or DingTalk, as the web reads it (`src/shared/src/session-chat.ts`, board
// docs/mocks/session-chat-origin): its row's tag names the app, its header's badge the group or person, and a line
// above the message box says who besides the owner is sent the next answer.

/// A Feishu or DingTalk chat other people read. The owner's own direct chat is never one. Mirrors `SessionChatPlace`.
public struct SessionChatPlace: Codable, Sendable, Equatable {
    public enum Source: String, Codable, Sendable { case feishu = "FEISHU", dingtalk = "DINGTALK" }
    public enum Kind: String, Codable, Sendable { case group = "GROUP", person = "PERSON" }
    public let source: Source
    public let kind: Kind
    /// The group's or the person's name; nil when the chat app gave none.
    public let name: String?

    public init(source: Source, kind: Kind, name: String?) {
        self.source = source
        self.kind = kind
        self.name = name
    }
}

public enum SessionChat {
    /// The row's tag, `Feishu` or `DingTalk`; nil for a session opened anywhere else (`sessionOriginTag`).
    public static func originTag(_ chatOrigin: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch chatOrigin.flatMap(SessionChatPlace.Source.init(rawValue:)) {
        case .feishu: return l10n.t(OrbitL10n.Sessions.chatFeishu)
        case .dingtalk: return l10n.t(OrbitL10n.Sessions.chatDingTalk)
        case nil: return nil
        }
    }

    /// The header's badge (`sessionChatBadge`).
    public static func badge(_ chatOrigin: String?, place: SessionChatPlace?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let source = chatOrigin.flatMap(SessionChatPlace.Source.init(rawValue:)) else { return nil }
        if let name = place?.name {
            return l10n.t(source == .feishu ? OrbitL10n.Sessions.chatFeishuNamed : OrbitL10n.Sessions.chatDingTalkNamed,
                          ["name": .text(name)])
        }
        if place?.kind == .group {
            return l10n.t(source == .feishu ? OrbitL10n.Sessions.chatFeishuGroup : OrbitL10n.Sessions.chatDingTalkGroup)
        }
        return originTag(chatOrigin, l10n: l10n)
    }

    /// The line above the message box (`sessionAnswersToLine`).
    public static func answersToLine(_ place: SessionChatPlace, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let feishu = place.source == .feishu
        switch (place.kind, place.name) {
        case (.group, let name?):
            return l10n.t(feishu ? OrbitL10n.Sessions.answersToFeishuGroupNamed : OrbitL10n.Sessions.answersToDingTalkGroupNamed,
                          ["name": .text(name)])
        case (.group, nil):
            return l10n.t(feishu ? OrbitL10n.Sessions.answersToFeishuGroup : OrbitL10n.Sessions.answersToDingTalkGroup)
        case (.person, let name?):
            return l10n.t(feishu ? OrbitL10n.Sessions.answersToFeishuPersonNamed : OrbitL10n.Sessions.answersToDingTalkPersonNamed,
                          ["name": .text(name)])
        case (.person, nil):
            return l10n.t(feishu ? OrbitL10n.Sessions.answersToFeishuPerson : OrbitL10n.Sessions.answersToDingTalkPerson)
        }
    }
}
