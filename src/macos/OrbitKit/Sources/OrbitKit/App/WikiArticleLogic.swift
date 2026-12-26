import Foundation

// The Wiki's articles on the native pages (criterion 10, mocks 12, 14, 16) — the Swift half of the
// web's `src/web/src/lib/wikiArticles.ts`: the category directory, a topic's article with its
// footnotes and entries, Browse by category and the A–Z index.
//
// Every sentence is a constant here, not a literal in a view, because `WikiArticlesCopyParityTests`
// looks each one up in the web source; every reading is proved against the cases in
// `src/shared/src/wiki-articles.fixture.json`, which the web's `lib/wikiArticles.test.ts` reads too.
//
// Pure, with no SwiftUI, so it is tested on Linux like the rest of this directory.

/// Every sentence the article pages say. The web's constant each one mirrors is named beside it.
public enum WikiArticleCopy {
    public static func contents(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.contents) }
    public static var contents: String { contents(OrbitL10n(.en)) }                                        // WIKI_CONTENTS
    public static func home(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.directoryHome) }
    public static var home: String { home(OrbitL10n(.en)) }                                                // WIKI_DIRECTORY_HOME
    public static func browse(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.browse) }
    public static var browse: String { browse(OrbitL10n(.en)) }                                            // WIKI_BROWSE
    public static func azIndex(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.azIndex) }
    public static var azIndex: String { azIndex(OrbitL10n(.en)) }                                          // WIKI_AZ_INDEX
    /// The heading over topics no category has been given.
    public static func other(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.otherTopics) }
    public static var other: String { other(OrbitL10n(.en)) }                                              // WIKI_OTHER_TOPICS
    public static func footnotes(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.footnotes) }
    public static var footnotes: String { footnotes(OrbitL10n(.en)) }                                      // WIKI_FOOTNOTES
    public static func entries(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.articleEntries) }
    public static var entries: String { entries(OrbitL10n(.en)) }                                          // WIKI_ARTICLE_ENTRIES
    public static func footnoteGone(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.footnoteGone) }
    public static var footnoteGone: String { footnoteGone(OrbitL10n(.en)) }                                // WIKI_FOOTNOTE_GONE
    public static func openEntry(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.actionOpen) }
    public static var openEntry: String { openEntry(OrbitL10n(.en)) }                                      // WIKI_ACTION_OPEN
    public static func topicOverview(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.topicOverview) }
    public static var topicOverview: String { topicOverview(OrbitL10n(.en)) }                              // WIKI_TOPIC_OVERVIEW
    public static func noArticleYet(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noArticleYet) }
    public static var noArticleYet: String { noArticleYet(OrbitL10n(.en)) }
    public static func noArticles(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noArticles) }
    public static var noArticles: String { noArticles(OrbitL10n(.en)) }
    /// A topic nothing files itself under yet (`WIKI_TOPIC_MISSING`).
    public static func noTopicEntries(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.topicMissing) }
    public static var noTopicEntries: String { noTopicEntries(OrbitL10n(.en)) }

    /// The topic page's kind groups (`WIKI_TOPIC_GROUPS`), which an article's entries are drawn in.
    public static func groupPrinciples(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.groupPrinciples) }
    public static var groupPrinciples: String { groupPrinciples(OrbitL10n(.en)) }                          // WIKI_GROUP_PRINCIPLES
    public static func groupDecisions(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.groupDecisions) }
    public static var groupDecisions: String { groupDecisions(OrbitL10n(.en)) }                            // WIKI_GROUP_DECISIONS
    public static func groupPitfalls(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.groupPitfalls) }
    public static var groupPitfalls: String { groupPitfalls(OrbitL10n(.en)) }                              // WIKI_GROUP_PITFALLS
    public static func groupRecipes(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.groupRecipes) }
    public static var groupRecipes: String { groupRecipes(OrbitL10n(.en)) }                                // WIKI_GROUP_RECIPES
    public static func groupConcepts(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.groupConcepts) }
    public static var groupConcepts: String { groupConcepts(OrbitL10n(.en)) }                              // WIKI_GROUP_CONCEPTS
    public static func notePrinciples(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.groupNotePrinciples) }
    public static var notePrinciples: String { notePrinciples(OrbitL10n(.en)) }
    public static func noteDecisions(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.groupNoteDecisions) }
    public static var noteDecisions: String { noteDecisions(OrbitL10n(.en)) }
    public static func notePitfalls(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.groupNotePitfalls) }
    public static var notePitfalls: String { notePitfalls(OrbitL10n(.en)) }
    public static func noteRecipes(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.groupNoteRecipes) }
    public static var noteRecipes: String { noteRecipes(OrbitL10n(.en)) }
    public static func noteConcepts(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.groupNoteConcepts) }
    public static var noteConcepts: String { noteConcepts(OrbitL10n(.en)) }
    public static func showMore(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.showMore, ["count": .number(count)])
    }
    public static func showLess(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.showLess) }
    public static var showLess: String { showLess(OrbitL10n(.en)) }                                        // WIKI_SHOW_LESS

    /// A count as the pages print it: `11,689` (`wikiCount`).
    public static func count(_ value: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let digits = String(abs(value))
        var out = ""
        for (i, digit) in digits.enumerated() {
            if i > 0 && (digits.count - i) % 3 == 0 { out.append(",") }
            out.append(digit)
        }
        return value < 0 ? "-" + out : out
    }

    public static func entriesCited(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.entriesCited, ["count": .number(count)])
    }
    /// What the list under an article is, in mock 13's words: the entries its read says it was written
    /// from (`entryIds`), by kind (`wikiArticleEntriesHint`).
    public static func entriesHint(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.articleEntriesHint, ["count": .text(count(n, l10n: l10n))])
    }
    public static func articleCount(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.articleCount, ["count": .number(n), "formatted": .text(count(n, l10n: l10n))])
    }
    public static func entryCount(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.entryCount, ["count": .number(n), "formatted": .text(count(n, l10n: l10n))])
    }
    public static func topicCount(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.topicCount, ["count": .number(n), "formatted": .text(count(n, l10n: l10n))])
    }

    /// The entry card's last line: what backs it (`wikiSourcesLine`).
    public static func sourcesLine(sources: Int, sessions: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts = [l10n.t(OrbitL10n.Wiki.sourceCount, ["count": .number(sources)])]
        if sessions > 0 { parts.append(l10n.t(OrbitL10n.Wiki.sessionCount, ["count": .number(sessions)])) }
        return parts.joined(separator: " · ")
    }

    /// A footnote marker as the text carries it: `[7]` (`wikiNoteLabel`).
    public static func noteLabel(_ n: Int) -> String { "[\(n)]" }

    /// Browse's lines (`wikiBrowseSummary`, `wikiCategorySummary`, `wikiBrowseTopicLine`, `wikiMoreArticles`).
    public static func browseSummary(articles: Int, topics: Int, entries: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(articleCount(articles, l10n: l10n)) · \(topicCount(topics, l10n: l10n)) · \(entryCount(entries, l10n: l10n))"
    }
    public static func categorySummary(topics: Int, articles: Int, entries: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(topicCount(topics, l10n: l10n)) · \(articleCount(articles, l10n: l10n)) · \(entryCount(entries, l10n: l10n))"
    }
    public static func browseTopicLine(entries: Int, articles: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(entryCount(entries, l10n: l10n)) · \(articleCount(articles, l10n: l10n))"
    }
    public static func moreArticles(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.moreArticles, ["count": .number(n)])
    }

    /// The index's line under its title (`wikiIndexSummary`).
    public static func indexSummary(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.indexSummary, ["articles": .text(articleCount(n, l10n: l10n))])
    }

    /// An article's head line (`wikiArticleUpdated`): the day it was written, the ref it was written
    /// at, and how many entries it was written from.
    public static func updated(generatedAt: String?, ref: String?, entryCount n: Int, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let day = generatedAt.flatMap { WikiModeLogic.monthDay($0, timeZone: timeZone, l10n: l10n) } ?? ""
        let by = WikiCopy.historyMaintenance(l10n)
        let entries = entryCount(n, l10n: l10n)
        if let ref {
            return l10n.t(OrbitL10n.Wiki.articleUpdatedAt, ["day": .text(day), "ref": .text(WikiLogic.shortSha(ref)), "by": .text(by), "entries": .text(entries)])
        }
        return l10n.t(OrbitL10n.Wiki.articleUpdated, ["day": .text(day), "by": .text(by), "entries": .text(entries)])
    }
}

public enum WikiArticleLogic {
    // MARK: orders

    /// An article page's sections, top to bottom — the web phone's order (`WIKI_ARTICLE_SECTIONS`),
    /// and the one the native page iterates.
    public enum Section: String, CaseIterable, Sendable {
        case crumb, title, tags, updated, body, footnotes, entries
    }

    /// The index letter bar: A to Z, then `#` (`WIKI_INDEX_LETTERS`).
    public static let indexLetters: [String] = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".map(String.init) + ["#"]

    /// The subtopic articles Browse shows of a topic before `N more`, on the phone (`WIKI_BROWSE_SHOWN_PHONE`).
    public static let browseShown = 5

    // MARK: the directory

    /// One topic as the directory lists it (`WikiDirectoryTopic`).
    public struct DirectoryTopic: Equatable, Sendable, Identifiable {
        public struct Part: Equatable, Sendable, Identifiable {
            public let part: Int
            public let title: String
            public var id: Int { part }
        }

        public let slug: String
        public let title: String
        /// The entries its article was written from; nil before it has one.
        public let count: Int?
        public let parts: [Part]
        public var id: String { slug }
    }

    public struct DirectoryGroup: Equatable, Sendable, Identifiable {
        public let key: String
        public let title: String
        public let topics: [DirectoryTopic]
        public var id: String { key }
    }

    /// The directory's groups (`wikiDirectoryGroups`): the server's categories in its order, under its
    /// titles, with their topics, a category with no topic left out, and the uncategorized last under
    /// `Other` — keyed with the empty string, which no category of the server's is.
    public static func directoryGroups(_ directory: WikiArticleDirectory, l10n: OrbitL10n = OrbitL10n(.en)) -> [DirectoryGroup] {
        func row(_ topic: WikiArticleDirectory.Topic) -> DirectoryTopic {
            let title = topic.title.flatMap { $0.isEmpty ? nil : $0 } ?? topic.slug
            return DirectoryTopic(slug: topic.slug, title: title, count: topic.article.map { $0.entryCount ?? 0 },
                                  parts: (topic.parts ?? []).map { .init(part: $0.part, title: $0.title ?? "") })
        }
        var groups = (directory.categories ?? []).compactMap { category -> DirectoryGroup? in
            let topics = category.topics ?? []
            guard !topics.isEmpty else { return nil }
            let title = category.title.flatMap { $0.isEmpty ? nil : $0 } ?? category.key
            return DirectoryGroup(key: category.key, title: title, topics: topics.map(row))
        }
        let other = directory.uncategorized ?? []
        if !other.isEmpty {
            groups.append(DirectoryGroup(key: "", title: WikiArticleCopy.other(l10n), topics: other.map(row)))
        }
        return groups
    }

    // MARK: Browse by category

    public struct BrowseTopic: Equatable, Sendable, Identifiable {
        public let slug: String
        public let title: String
        public let description: String?
        public let entries: Int
        public let articles: Int
        public let parts: [WikiArticlePartRef]
        public let hasArticle: Bool
        public var id: String { slug }
    }

    public struct BrowseCategory: Equatable, Sendable, Identifiable {
        public let key: String
        public let title: String
        public let topics: Int
        public let articles: Int
        public let entries: Int
        public let rows: [BrowseTopic]
        public var id: String { key }
    }

    /// Browse by category (`wikiBrowseCategories`): every group of the directory with its topics'
    /// counts summed — a topic's articles are its own and its subtopic parts.
    public static func browseCategories(_ directory: WikiArticleDirectory, l10n: OrbitL10n = OrbitL10n(.en)) -> [BrowseCategory] {
        let all = (directory.categories ?? []).flatMap { $0.topics ?? [] } + (directory.uncategorized ?? [])
        let bySlug = Dictionary(all.map { ($0.slug, $0) }, uniquingKeysWith: { first, _ in first })
        return directoryGroups(directory, l10n: l10n).map { group in
            let rows = group.topics.compactMap { row -> BrowseTopic? in
                guard let topic = bySlug[row.slug] else { return nil }
                let parts = topic.parts ?? []
                return BrowseTopic(slug: topic.slug, title: row.title, description: topic.description,
                                   entries: topic.article?.entryCount ?? 0,
                                   articles: (topic.article == nil ? 0 : 1) + parts.count,
                                   parts: parts, hasArticle: topic.article != nil)
            }
            return BrowseCategory(key: group.key, title: group.title, topics: rows.count,
                                  articles: rows.reduce(0) { $0 + $1.articles },
                                  entries: rows.reduce(0) { $0 + $1.entries }, rows: rows)
        }
    }

    /// The whole space's line under Browse's title (`wikiBrowseTotals`).
    public static func browseTotals(_ categories: [BrowseCategory]) -> (articles: Int, topics: Int, entries: Int) {
        (categories.reduce(0) { $0 + $1.articles }, categories.reduce(0) { $0 + $1.topics },
         categories.reduce(0) { $0 + $1.entries })
    }

    // MARK: the A–Z index

    /// Whether a character is a CJK ideograph — the same blocks the web's index reads (`HAN`).
    public static func isHan(_ character: Character) -> Bool {
        guard character.unicodeScalars.count == 1, let value = character.unicodeScalars.first?.value else { return false }
        return (0x3400...0x4DBF).contains(value) || (0x4E00...0x9FFF).contains(value)
            || (0xF900...0xFAFF).contains(value) || (0x20000...0x2FFFF).contains(value)
    }

    /// The index letter a title is filed under (`wikiIndexInitial`): its first letter, a Chinese first
    /// character's pinyin initial — the system's `mandarinToLatin`, which the web's collation
    /// boundaries were derived against — or `#`.
    public static func indexInitial(_ title: String) -> String {
        guard let first = title.trimmingCharacters(in: .whitespacesAndNewlines).first else { return "#" }
        if first.isASCII && first.isLetter { return first.uppercased() }
        guard isHan(first) else { return "#" }
        let latin = String(first).applyingTransform(.mandarinToLatin, reverse: false)?
            .applyingTransform(.stripDiacritics, reverse: false) ?? ""
        guard let letter = latin.first, letter.isASCII, letter.isLetter else { return "#" }
        return letter.uppercased()
    }

    /// The index's order: Chinese by pinyin, the Latin letters after the Chinese of the same letter —
    /// the zh pinyin collation the web's `Intl.Collator('zh-u-co-pinyin')` is.
    public static func pinyinOrder(_ a: String, _ b: String) -> ComparisonResult {
        a.compare(b, options: [], range: nil, locale: Locale(identifier: "zh@collation=pinyin"))
    }

    public struct IndexGroup: Equatable, Sendable, Identifiable {
        public let letter: String
        public let items: [WikiArticleIndex.Item]
        public var id: String { letter }
    }

    /// Every article under its letter (`wikiIndexGroups`), the letters in the bar's order, each group
    /// by pinyin, a tie by topic and then by part.
    public static func indexGroups(_ items: [WikiArticleIndex.Item]) -> [IndexGroup] {
        let sorted = items.sorted { a, b in
            switch pinyinOrder(a.title ?? "", b.title ?? "") {
            case .orderedAscending: return true
            case .orderedDescending: return false
            case .orderedSame: return a.topic.slug != b.topic.slug ? a.topic.slug < b.topic.slug : a.part < b.part
            }
        }
        var byLetter: [String: [WikiArticleIndex.Item]] = [:]
        for item in sorted { byLetter[indexInitial(item.title ?? ""), default: []].append(item) }
        return indexLetters.compactMap { letter in byLetter[letter].map { IndexGroup(letter: letter, items: $0) } }
    }

    /// An index row's second line (`wikiIndexMeta`): its topic and entries, or `Topic overview`.
    public static func indexMeta(_ item: WikiArticleIndex.Item, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if item.part == 0 { return WikiArticleCopy.topicOverview(l10n) }
        return "\(item.topic.title ?? item.topic.slug) · \(WikiArticleCopy.entryCount(item.entryCount ?? 0, l10n: l10n))"
    }

    // MARK: one article

    /// A run of a sentence: plain words, inline code, or strong words (`WikiSentenceSegment`).
    public struct Segment: Equatable, Sendable {
        public enum Kind: String, Sendable { case text, code, strong }
        public let kind: Kind
        public let text: String

        public init(kind: Kind, text: String) {
            self.kind = kind
            self.text = text
        }
    }

    /// A sentence's runs (`wikiSentenceSegments`): backticked code and `**strong**` words, nothing
    /// else, and an unpaired mark stays the character it is.
    public static func segments(_ text: String) -> [Segment] {
        var segments: [Segment] = []
        func push(_ kind: Segment.Kind, _ value: String) {
            guard !value.isEmpty else { return }
            if kind == .text, let last = segments.last, last.kind == .text {
                segments[segments.count - 1] = Segment(kind: .text, text: last.text + value)
            } else {
                segments.append(Segment(kind: kind, text: value))
            }
        }
        let characters = Array(text)
        func find(_ mark: [Character], from start: Int) -> Int? {
            guard start + mark.count <= characters.count else { return nil }
            for at in start...(characters.count - mark.count) where Array(characters[at..<(at + mark.count)]) == mark {
                return at
            }
            return nil
        }
        var at = 0
        while at < characters.count {
            if characters[at] == "`", let end = find(["`"], from: at + 1), end > at + 1 {
                push(.code, String(characters[(at + 1)..<end]))
                at = end + 1
                continue
            }
            if at + 1 < characters.count, characters[at] == "*", characters[at + 1] == "*",
               let end = find(["*", "*"], from: at + 2), end > at + 2 {
                push(.strong, String(characters[(at + 2)..<end]))
                at = end + 2
                continue
            }
            push(.text, String(characters[at]))
            at += 1
        }
        return segments
    }

    /// Plain words with inline `code` and `**bold**` markers stripped (`wikiPlainWords`).
    public static func plainWords(_ text: String) -> String {
        segments(text).map(\.text).joined()
    }

    /// The kinds an article's tags count, in the registry's order (`wikiArticleKindTags`).
    private static let kindCountKeys: [(WikiEntryKind, String)] = [
        (.principle, OrbitL10n.Wiki.kindCountPrinciple), (.convention, OrbitL10n.Wiki.kindCountConvention),
        (.decision, OrbitL10n.Wiki.kindCountDecision), (.pitfall, OrbitL10n.Wiki.kindCountPitfall),
        (.recipe, OrbitL10n.Wiki.kindCountRecipe), (.concept, OrbitL10n.Wiki.kindCountConcept),
        (.assumption, OrbitL10n.Wiki.kindCountAssumption),
    ]

    /// The tags after the category and the topic: how many entries of each kind the list holds.
    public static func kindTags(_ kinds: [WikiEntryKind?], l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        kindCountKeys.compactMap { kind, key in
            let n = kinds.filter { $0 == kind }.count
            return n == 0 ? nil : l10n.t(key, ["count": .number(n), "formatted": .text(WikiArticleCopy.count(n, l10n: l10n))])
        }
    }

    /// One of the topic page's kind groups, with the entries it holds.
    public struct EntryGroup: Equatable, Sendable, Identifiable {
        public let title: String
        public let note: String
        public let entries: [WikiEntry]
        public var id: String { title }
    }

    /// The groups the entries under an article are drawn in (`WIKI_TOPIC_GROUPS`): principles and
    /// conventions together, then one kind each.
    public static func entryGroupKinds(_ l10n: OrbitL10n) -> [(title: String, note: String, kinds: [WikiEntryKind])] {
        [
            (WikiArticleCopy.groupPrinciples(l10n), WikiArticleCopy.notePrinciples(l10n), [.principle, .convention]),
            (WikiArticleCopy.groupDecisions(l10n), WikiArticleCopy.noteDecisions(l10n), [.decision]),
            (WikiArticleCopy.groupPitfalls(l10n), WikiArticleCopy.notePitfalls(l10n), [.pitfall]),
            (WikiArticleCopy.groupRecipes(l10n), WikiArticleCopy.noteRecipes(l10n), [.recipe]),
            (WikiArticleCopy.groupConcepts(l10n), WikiArticleCopy.noteConcepts(l10n), [.concept]),
        ]
    }
    public static var entryGroupKinds: [(title: String, note: String, kinds: [WikiEntryKind])] {
        entryGroupKinds(OrbitL10n(.en))
    }

    /// An article's entries by kind (`wikiArticleGroups`): each group leads with the entries the
    /// article cites, in footnote order, then the rest newest first; an empty group is left out.
    public static func entryGroups(_ entries: [WikiEntry], cited: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> [EntryGroup] {
        var rank: [String: Int] = [:]
        for (i, id) in cited.enumerated() where rank[PublicID.storageKey(id)] == nil { rank[PublicID.storageKey(id)] = i }
        return entryGroupKinds(l10n).compactMap { group in
            let held = entries.filter { $0.kind.map(group.kinds.contains) ?? false }
            let first = held.filter { rank[PublicID.storageKey($0.id)] != nil }
                .sorted { rank[PublicID.storageKey($0.id)]! < rank[PublicID.storageKey($1.id)]! }
            let rest = held.filter { rank[PublicID.storageKey($0.id)] == nil }.sorted(by: WikiLogic.changedFirst)
            let all = first + rest
            return all.isEmpty ? nil : EntryGroup(title: group.title, note: group.note, entries: all)
        }
    }

    /// How many sources back an entry, and how many sessions they are from (`wikiSourceCounts`): a
    /// turn cited from its session names that session.
    public static func sourceCounts(_ sources: [WikiSource]) -> (sources: Int, sessions: Int) {
        let sessions = Set(sources.filter { $0.kind == .turn && $0.locator?["turnId"]?.stringValue != nil }.compactMap(\.ref))
        return (sources.count, sessions.count)
    }
}
