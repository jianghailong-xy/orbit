import Foundation

/// The find bar's words in the reader's language, for what `SessionFindLogic` counted and matched.
extension OrbitL10n {
    /// Beside the field: `3 / 14`, `14`, `3 / 200 of 312+`, `Searching…`, `No matches`.
    public func findStatus(query: String, isSearching: Bool, hitsCount: Int, total: Int, totalCapped: Bool,
                           cursor: Int?) -> String {
        if isSearching { return t(OrbitL10n.Sessions.transcriptFindSearching) }
        guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return "" }
        if total == 0 || hitsCount == 0 { return t(OrbitL10n.Sessions.listNoMatches) }
        let place = cursor.map { "\($0 + 1) / " } ?? ""
        guard total > hitsCount else { return "\(place)\(hitsCount)" }
        return place + t(OrbitL10n.Sessions.transcriptFindCountOf,
                         ["shown": .text("\(hitsCount)"), "total": .text(Self.findTotal(total, totalCapped))])
    }

    /// Over the list: `14 matches`, `1 match`, `200 of 312+ matches`.
    public func findSummary(hitsCount: Int, total: Int, totalCapped: Bool) -> String {
        if total == 0 || hitsCount == 0 { return t(OrbitL10n.Sessions.listNoMatches) }
        let all = Self.findTotal(total, totalCapped)
        guard total > hitsCount else {
            return t(OrbitL10n.Sessions.transcriptFindMatches, ["count": .number(total), "total": .text(all)])
        }
        return t(OrbitL10n.Sessions.transcriptFindShownOf, ["shown": .text("\(hitsCount)"), "total": .text(all)])
    }

    /// What kind of event matched. A tool's name and a kind this build does not know are themselves.
    public func findHitLabel(type: String, toolName: String?) -> String {
        if let toolName, !toolName.isEmpty { return toolName }
        switch type {
        case "user": return t(OrbitL10n.Sessions.lineYou)
        case "assistant": return t(OrbitL10n.Sessions.messageReply)
        case "thinking": return t(OrbitL10n.Sessions.transcriptFindThinking)
        case "error": return t(OrbitL10n.Sessions.transcriptFindError)
        case "tool_result": return t(OrbitL10n.Sessions.transcriptToolOutput)
        case "tool_use": return t(OrbitL10n.Sessions.transcriptToolCall)
        default: return type.isEmpty ? t(OrbitL10n.Sessions.exchangeMessage) : type
        }
    }

    private static func findTotal(_ total: Int, _ capped: Bool) -> String { "\(total)\(capped ? "+" : "")" }
}
