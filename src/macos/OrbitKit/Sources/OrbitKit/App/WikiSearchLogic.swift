import Foundation

// The wiki search's words and what of an answer is on show (docs/wiki-page-search-design.md): the documents'
// sections first, then the entries, as the web palette lists them (`SessionSearch.tsx`, wiki mode). Pure, with no
// SwiftUI, so it is tested on Linux; the views are `WikiSearchView.swift`'s.

/// The web's constant each one mirrors is named beside it.
public enum WikiSearchCopy {
    public static let documents = "Documents"        // WIKI_GROUP_DOCS
    public static let entries = "Entries"            // WIKI_GROUP_ENTRIES
    public static let failed = "Search failed"       // WIKI_SEARCH_FAILED
    public static let retry = "Retry"                // WIKI_SEARCH_RETRY
    /// The documents were left out of the search: a path, or a query too short for them.
    public static let pathOnly = "Entries only: a file path does not search documents."   // WIKI_FOOT_PATH
    public static let tooShort = "Entries only: type more to search documents."           // WIKI_FOOT_SHORT

    /// The row that opens the rest of the sections in place (`wikiShowAll`).
    public static func showAll(sent: Int, total: Int) -> String {
        sent < total ? "Show top \(sent) of \(total) sections" : "Show all \(total) sections"
    }

    /// Under the sections once all that were sent are shown and more matched (`wikiFootFound`).
    public static func top(sent: Int, total: Int) -> String { "Top \(sent) of \(total) sections" }
}

public enum WikiSearchLogic {
    /// How many sections show before "Show all" (`WIKI_DOCS_FIRST`).
    public static let docsFirst = 5

    /// One thing an answer lists, in the order it lists them.
    public enum Row: Equatable, Identifiable, Sendable {
        case doc(WikiDocSearchHit)
        case more(sent: Int, total: Int)
        case entry(WikiSearchHit)

        public var id: String {
            switch self {
            case .doc(let hit):   return "doc:\(hit.id)"
            case .more:           return "more"
            case .entry(let hit): return "entry:\(hit.id)"
            }
        }
    }

    /// The documents' rows: the first few sections and the row that opens the rest, or all of them.
    public static func docRows(_ answer: WikiSearchResponse?, all: Bool) -> [Row] {
        let hits = answer?.docs?.hits ?? []
        guard !all, hits.count > docsFirst else { return hits.map(Row.doc) }
        return hits.prefix(docsFirst).map(Row.doc) + [.more(sent: hits.count, total: max(answer?.docs?.total ?? 0, hits.count))]
    }

    public static func entryRows(_ answer: WikiSearchResponse?) -> [Row] { (answer?.hits ?? []).map(Row.entry) }

    /// What to say when only entries were searched; nil when the documents were too, or the server predates them.
    public static func entriesOnly(_ answer: WikiSearchResponse?, query: String) -> String? {
        guard answer?.docs?.searched == false else { return nil }
        return query.contains("/") ? WikiSearchCopy.pathOnly : WikiSearchCopy.tooShort
    }

    /// That more sections matched than were sent, once every one sent is on show.
    public static func capped(_ answer: WikiSearchResponse?, all: Bool) -> String? {
        guard let docs = answer?.docs, let sent = docs.hits?.count, let total = docs.total, sent < total,
              all || sent <= docsFirst else { return nil }
        return WikiSearchCopy.top(sent: sent, total: total)
    }

    /// The sentence with the words the server matched on marked, each on its own.
    public static func highlight(_ snippet: String, words: [String]?) -> [SessionSearchHighlight.Segment] {
        SessionFindLogic.splitHighlight(snippet, query: (words ?? []).joined(separator: " "))
    }
}
