import Foundation

/// The iPhone's rule for settled owner items (board docs/mocks/owner-card-ios-text, D1 = A, decided
/// 2026-11-17): settled cards directly above an open one fold into one row — "✓ 2 marked as handled ·
/// Show" — which opens in place. Nothing settled is drawn at full card size above an item that still
/// needs the reader. iOS first (D3 = A), so the words are this client's own.
public enum SettledExceptionFold {
    public static let show = "Show"
    public static let hide = "Hide"
    public static let settledWord = "settled"
    public static let noLongerOpenWord = "no longer open"

    /// Where one exception card stands, as the transcript asks it.
    public enum Standing: Equatable, Sendable {
        /// Still waiting on the reader.
        case open
        /// Ended: by a press here (its receipt, e.g. "Marked as handled"), or elsewhere
        /// (nil — the read no longer lists it).
        case settled(receipt: String?)
        /// Not read yet, or not an exception card at all.
        case other
    }

    /// One run of settled cards, folded under the row its first card's slot draws.
    public struct Run: Equatable, Sendable {
        /// The row id of the run's first card: where the fold row is drawn.
        public let headID: String
        /// Every card in the run, first to last.
        public let memberIDs: [String]
        /// "2 marked as handled".
        public let line: String

        public var count: Int { memberIDs.count }
    }

    /// The exception card a row draws, by its item id.
    static func itemID(_ row: TranscriptRow) -> String? {
        guard case .decisionCard(let card) = row else { return nil }
        switch card.kind {
        case .escalatedItem(let itemID), .fusePause(let itemID): return itemID
        default: return nil
        }
    }

    /// The runs to fold: settled exception cards one after another, with an open one directly
    /// under the last of them. Settled cards with nothing open under them stay as they are.
    public static func runs(_ rows: [TranscriptRow],
                            standing: (String) -> Standing) -> [Run] {
        var runs: [Run] = []
        var pending: [(id: String, receipt: String?)] = []
        for row in rows {
            guard let item = itemID(row) else { pending = []; continue }
            switch standing(item) {
            case .settled(let receipt):
                pending.append((row.id, receipt))
            case .open:
                if !pending.isEmpty {
                    runs.append(Run(headID: pending[0].id, memberIDs: pending.map(\.id),
                                    line: line(receipts: pending.map(\.receipt))))
                }
                pending = []
            case .other:
                pending = []
            }
        }
        return runs
    }

    /// "2 marked as handled" when every card ended the same way here; "1 no longer
    /// open" for cards that ended elsewhere; "3 settled" for a mix.
    public static func line(receipts: [String?]) -> String {
        let words = Set(receipts.map { $0.map(lowercasedFirst) ?? noLongerOpenWord })
        let word = words.count == 1 ? words.first! : settledWord
        return "\(receipts.count) \(word)"
    }

    /// The rows drawn: a folded run keeps its first card's row (which draws the fold row) and
    /// drops the rest; an open run keeps every card.
    public static func fold(_ rows: [TranscriptRow], runs: [Run],
                            expanded: Set<String>) -> [TranscriptRow] {
        let hidden = Set(runs.filter { !expanded.contains($0.headID) }.flatMap { $0.memberIDs.dropFirst() })
        guard !hidden.isEmpty else { return rows }
        return rows.filter { !hidden.contains($0.id) }
    }

    private static func lowercasedFirst(_ s: String) -> String {
        guard let first = s.first else { return s }
        return first.lowercased() + s.dropFirst()
    }
}
