import Foundation

// Orbit Wiki's articles — the Swift mirror of `@orbit/shared`'s `wikiArticles.ts`, which transcribes
// `contracts/wiki.contract.json` `articles` (criterion 9). `WikiArticlesContractTests` holds the closed
// sets to that file. A topic's category is not one: it is the server's key, drawn under the server's title.
//
// An article is the view a person reads: a topic's text, written by the local model from the topic's
// entries, every sentence footnoted to one of them. As in `Wiki.swift`, a closed set decodes a value it
// has never heard of as `.unknown`, and the fields a page draws are optional, so a server one release
// apart fills fewer rows instead of failing the read.

// MARK: - closed sets

/// `article` is a topic's one article; a split topic has an `overview` (part 0) and `subtopic` parts.
public enum WikiArticleKind: String, Codable, Sendable, CaseIterable {
    case article, overview, subtopic
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiArticleKind(rawValue: raw) ?? .unknown
    }
}

// MARK: - the three reads

/// One part as the directory and the index name it.
public struct WikiArticlePartRef: Codable, Equatable, Sendable {
    public let part: Int
    public let kind: WikiArticleKind?
    public let title: String?
    /// The entries it was written from.
    public let entryCount: Int?
    /// When it was written; the directory carries it for part 0.
    public let generatedAt: String?
}

/// `GET /api/wiki/spaces/:id/articles`: categories → topics → the article and its subtopic parts.
public struct WikiArticleDirectory: Codable, Equatable, Sendable {
    public struct Topic: Codable, Equatable, Sendable {
        public let slug: String
        /// The topic's display name.
        public let title: String?
        public let description: String?
        public let category: String?
        /// Part 0, when the topic has articles.
        public let article: WikiArticlePartRef?
        public let parts: [WikiArticlePartRef]?
    }

    public struct Category: Codable, Equatable, Sendable {
        public let key: String
        public let title: String?
        public let topics: [Topic]?
    }

    public let spaceId: String?
    public let categories: [Category]?
    /// Topics nothing has filed under a category.
    public let uncategorized: [Topic]?
}

/// One sentence, and the footnote numbers it carries (1-based, into `footnotes`).
public struct WikiArticleSentence: Codable, Equatable, Sendable {
    public let text: String
    public let notes: [Int]
}

/// A run of sentences under one heading; the lead has none.
public struct WikiArticleBlock: Codable, Equatable, Sendable {
    public let heading: String?
    public let sentences: [WikiArticleSentence]
}

/// A footnote: the entry it names, at the revision the article was written from, and that entry as it
/// stands now (nil when it no longer exists).
public struct WikiArticleFootnote: Codable, Equatable, Sendable {
    public struct Entry: Codable, Equatable, Sendable {
        public let id: String
        public let kind: WikiEntryKind?
        public let title: String?
        public let summary: String?
        public let status: WikiEntryStatus?
        public let trust: WikiTrust?
        public let currentRevision: Int?
    }

    public let n: Int
    public let entryId: String
    public let revision: Int?
    public let entry: Entry?
}

/// `GET /api/wiki/spaces/:id/articles/:slug[/:part]`.
public struct WikiArticle: Codable, Equatable, Sendable {
    public struct Topic: Codable, Equatable, Sendable {
        public let slug: String
        public let title: String?
        public let category: String?
        public let categoryTitle: String?
    }

    public let spaceId: String?
    public let topic: Topic
    public let part: Int
    public let kind: WikiArticleKind?
    public let title: String?
    public let blocks: [WikiArticleBlock]
    public let footnotes: [WikiArticleFootnote]
    public let entryCount: Int?
    /// Every entry it was written from: the pool its generation stored (contract `articles.reads.article`).
    public let entryIds: [String]?
    /// Those entries as they stand now, the cited ones first — what the list under the article is drawn from.
    public let entries: [WikiEntry]?
    public let chars: Int?
    public let generatedAt: String?
    /// The git ref it was generated at, when the run knew one.
    public let ref: String?
    public let model: String?
    /// The overview a subtopic article belongs to.
    public let overview: WikiArticlePartRef?
    /// The subtopic articles of this topic, whichever part this is.
    public let parts: [WikiArticlePartRef]?
}

/// `GET /api/wiki/spaces/:id/article-index`: every article, A to Z.
public struct WikiArticleIndex: Codable, Equatable, Sendable {
    public struct Item: Codable, Equatable, Sendable {
        public struct Topic: Codable, Equatable, Sendable {
            public let slug: String
            public let title: String?
        }

        public let part: Int
        public let kind: WikiArticleKind?
        public let title: String?
        public let entryCount: Int?
        /// A to Z, or `#` for a title that does not start with a Latin letter.
        public let initial: String?
        public let topic: Topic
    }

    public let spaceId: String?
    public let items: [Item]
}

/// `GET /api/wiki/spaces/:id/topics/:slug`: the entries that file themselves under a topic, newest
/// change first — what an article's page lists under the text (the article read names the entries it
/// cites, not every one it was written from).
public struct WikiTopicView: Decodable, Equatable, Sendable {
    public let slug: String
    /// The name the space declared, or the slug read as words.
    public let title: String?
    public let description: String?
    public let declared: Bool?
    public let entryCount: Int?
    public let entries: [WikiEntry]?
}
