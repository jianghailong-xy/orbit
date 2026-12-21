import Foundation

/// The objects a successful Orbit create wrote, as the links its receipt names
/// (`src/runner-go/tool_receipt.go`: `link`, and each batch item's `link`).
///
/// A "Create task" row draws the card of what it filed under itself (docs/mocks/task-create-card,
/// A), and only once the receipt says `ok: true, outcome: "written"`: a card still waiting on the
/// owner, a declined one or a refusal wrote nothing, so there is nothing to show.
///
/// Hand copy of @orbit/shared `toolReceiptLinks.ts`; `src/shared/src/tool-receipt-links.fixture.json`
/// is the contract all clients are proved against.
public enum ToolReceiptLinks {
    /// Orbit's creates, whose row draws what they wrote under it.
    public static let createTools: Set<String> = [
        "mcp__orbit__task_create", "mcp__orbit__task_create_batch", "mcp__orbit__project_create",
    ]

    /// The `orbit-<kind>:<id>` links a written receipt names, in input order; empty for anything else.
    public static func written(_ result: String?) -> [String] {
        guard let result else { return [] }
        let trimmed = result.drop { $0.isWhitespace || $0.isNewline }
        guard trimmed.first == "{", trimmed.contains("\"receiptVersion\"") else { return [] }
        guard let root = try? JSONDecoder().decode(JSONValue.self, from: Data(trimmed.utf8)),
              case .object = root else { return [] }

        let doc: JSONValue
        if root["receiptVersion"]?.intValue != nil {
            doc = root
        } else if let structured = root["structuredContent"], case .object = structured,
                  structured["receiptVersion"]?.intValue != nil {
            doc = structured
        } else {
            return []
        }
        guard doc["ok"]?.boolValue == true, doc["outcome"]?.stringValue == "written" else { return [] }

        if let own = link(doc["link"]) { return [own] }
        guard case .array(let items)? = doc["items"] else { return [] }
        return items.compactMap { link($0["link"]) }
    }

    /// The links a create's result names, as the refs its cards are drawn from.
    public static func refs(_ result: String?) -> [OrbitLinkRef] {
        written(result).compactMap { reference in
            OrbitLinkParser.target(forReference: reference).map { OrbitLinkRef(target: $0, source: .reference(reference)) }
        }
    }

    /// The objects a transcript's create rows draw as cards, by `OrbitLinkTarget.key`: what a reply's
    /// own link to one of them is not drawn as a second card for (`OrbitLinkPlacement.place`'s `shown`).
    public static func createdKeys(in items: [TranscriptItem]) -> Set<String> {
        var out = Set<String>()
        for item in items {
            guard case .toolCall(let card) = item, createTools.contains(card.name), card.status == .ok else { continue }
            for ref in refs(card.result) { out.insert(ref.target.key) }
        }
        return out
    }

    private static func link(_ value: JSONValue?) -> String? {
        guard let text = value?.stringValue,
              text.range(of: #"^orbit-[a-z]+:\S+$"#, options: .regularExpression) != nil else { return nil }
        return text
    }
}
