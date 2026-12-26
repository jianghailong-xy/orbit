import Foundation

/// Human-readable failure reason extracted from a failed Orbit v1 tool receipt
/// (`src/runner-go/tool_receipt.go`).
///
/// A failed receipt is pretty-printed JSON whose metadata lines (`receiptVersion`, `ok`,
/// `outcome`, `operation`, …, `approval`, `idempotency`) fill the first ~18 lines before
/// `error` even starts, so a 16-line folded preview hides the actual reason behind
/// "Show N more lines". Native clients surface `message` (and `code`) directly and leave
/// the raw receipt behind a toggle.
///
/// Hand copy of @orbit/shared `toolReceiptError.ts`; `src/shared/src/tool-receipt-error.fixture.json`
/// is the contract all clients are proved against.
public struct ToolReceiptError: Equatable, Sendable {
    public let message: String
    public let code: String?
    public let outcome: String?

    public init(message: String, code: String?, outcome: String?) {
        self.message = message
        self.code = code
        self.outcome = outcome
    }

    /// Extracts the failure reason from a failed Orbit tool receipt (`receiptVersion` + `ok: false`,
    /// excluding `outcome: "chat"` which is an owner reply handled by `OwnerChatReply`).
    /// Returns nil for non-receipt output, successful receipts, chat replies, and unparseable JSON.
    public static func parse(_ result: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> ToolReceiptError? {
        guard let result else { return nil }
        let trimmed = result.drop { $0.isWhitespace || $0.isNewline }
        guard trimmed.first == "{", trimmed.contains("\"receiptVersion\"") else { return nil }

        guard let root = try? JSONDecoder().decode(JSONValue.self, from: Data(trimmed.utf8)),
              case .object = root else { return nil }

        let doc: JSONValue
        if root["receiptVersion"]?.intValue != nil {
            doc = root
        } else if let structured = root["structuredContent"],
                  case .object = structured,
                  structured["receiptVersion"]?.intValue != nil {
            doc = structured
        } else {
            return nil
        }

        guard doc["ok"]?.boolValue == false else { return nil }

        let outcome = nonEmptyString(doc["outcome"])
        if outcome == "chat" { return nil }

        let error = doc["error"]
        let code = nonEmptyString(error?["code"])
        let message =
            nonEmptyString(error?["message"]) ??
            violationMessage(error?["violations"]) ??
            nonEmptyString(doc["approval"]?["message"]) ??
            nonEmptyString(doc["recovery"]?["error"]?["message"]) ??
            nonEmptyString(doc["text"]) ??
            firstNote(doc["notes"]) ??
            (outcome.map(capitalizeFirst) ?? l10n.t(OrbitL10n.Sessions.transcriptToolCallFailed))

        return ToolReceiptError(message: message, code: code, outcome: outcome)
    }

    private static func nonEmptyString(_ value: JSONValue?) -> String? {
        guard let raw = value?.stringValue else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    private static func violationMessage(_ value: JSONValue?) -> String? {
        guard case .array(let items)? = value else { return nil }
        var parts: [String] = []
        for item in items {
            if let msg = nonEmptyString(item["message"]) {
                parts.append(msg)
                continue
            }
            let path = nonEmptyString(item["path"])
            let problem = nonEmptyString(item["problem"])
            if let path, let problem {
                parts.append("\(path): \(problem)")
            } else if let problem {
                parts.append(problem)
            }
        }
        return parts.isEmpty ? nil : parts.joined(separator: "; ")
    }

    private static func firstNote(_ value: JSONValue?) -> String? {
        guard case .array(let items)? = value else { return nil }
        for item in items {
            if let note = nonEmptyString(item) { return note }
        }
        return nil
    }

    private static func capitalizeFirst(_ value: String) -> String {
        guard let first = value.first else { return value }
        return String(first).uppercased() + value.dropFirst()
    }
}
