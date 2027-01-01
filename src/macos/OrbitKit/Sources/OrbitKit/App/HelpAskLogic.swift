import Foundation

// How the Orbit Assistant reads: the Swift side of the web's lib/help/helpAsk.ts. The two are held to one set of cases,
// src/shared/src/help-ask-answer.fixture.json.

/// A numbered source under an answer.
public struct AskSource: Equatable, Sendable {
    public let n: Int
    public let title: String
    /// The article's path on the web, `/help/<category>/<slug>`.
    public let path: String
    public let slug: String
}

/// An in-app link collected under an answer.
public struct AskLinkButton: Equatable, Sendable {
    public let label: String
    /// The `orbit:/…` link as written; `HelpAskLogic.resolve` says where it goes.
    public let href: String
}

/// A citation in an answer's text, as the app's Markdown view draws it.
public struct AskCitation: Hashable, Sendable {
    public let n: Int
    /// What VoiceOver says for it.
    public let label: String
    /// The source's article, or nil while the answer is still being written: the list that names it comes last.
    public let url: URL?
}

public struct ParsedAnswer: Equatable, Sendable {
    /// The answer's Markdown without its source list, `[n]` turned into `[n](cite:n)` and app links into words.
    public let body: String
    public let sources: [AskSource]
    public let buttons: [AskLinkButton]
}

/// One question, and the answer it got or why there is none.
public struct AskExchange: Equatable, Sendable {
    public let question: String
    /// The images the question carries.
    public let images: [String]
    /// The question's place in the conversation's messages, which its answer's Yes / No is counted under.
    public let index: Int
    /// When it was asked: what happened before the next question is drawn under this one.
    public let at: String
    public internal(set) var answer = ""
    public internal(set) var error: String?
    public internal(set) var card: GuideCard?
}

/// What the account has, for resolving an `orbit:/` link.
public struct HelpLinkAccount: Equatable, Sendable {
    public struct Machine: Equatable, Sendable {
        public let id: String
        public let offline: Bool
        public init(id: String, offline: Bool) {
            self.id = id
            self.offline = offline
        }
    }

    public let admin: Bool
    public let machines: [Machine]
    /// Most recently used first.
    public let workspaceIDs: [String]

    public init(admin: Bool, machines: [Machine], workspaceIDs: [String]) {
        self.admin = admin
        self.machines = machines
        self.workspaceIDs = workspaceIDs
    }
}

public enum HelpAskLogic {
    /// The longest question, in UTF-16 units as the server counts them.
    public static let questionLimit = 4_000
    /// The longest reply on a report, counted the same way.
    public static let replyLimit = 1_000
    /// The most images one question carries.
    public static let maxImages = 4

    // MARK: the switch

    /// Whether to show the assistant's entrance: only once a server has said it has one. A failed or unfinished read,
    /// a server from before the field, and one that says no all read as no.
    public static func available(_ capabilities: ServerCapabilities?) -> Bool {
        capabilities?.helpAsk?.enabled == true
    }

    // MARK: when to read again

    /// While an answer is written: as often as the server saves it.
    public static let draftPoll: TimeInterval = 0.3
    /// While a machine collects checks.
    public static let checksPoll: TimeInterval = 1
    /// While a listed conversation is being answered.
    public static let listPoll: TimeInterval = 3

    /// How soon to read a conversation again, or nil when nothing in it is moving.
    public static func pollInterval(_ conversation: HelpAskConversation) -> TimeInterval? {
        if conversation.status == .working { return draftPoll }
        return conversation.checks.contains { $0.state == .collecting } ? checksPoll : nil
    }

    public static func pollInterval(_ rows: [HelpAskRow]) -> TimeInterval? {
        rows.contains { $0.outcome == .working } ? listPoll : nil
    }

    // MARK: an answer

    private static let sourcesHeading = pattern(#"^\s*(?:#+\s*)?\**(?:sources|参考来源|来源)[:：]?\**\s*\z"#, [.caseInsensitive])
    private static let sourceLine = pattern(#"^\s*(?:[-*]\s*)?\[([0-9]{1,2})\]:?\s*\[([^\]]+)\]\((orbit:/help/[^)\s]+)\)"#)
    private static let appLink = pattern(#"\[([^\]]+)\]\((orbit:/(?!help/(?!questions(?:/|\))))[^)\s]*)\)"#)
    private static let linkSeparators = pattern(#"[\s·•|,\-]"#)
    private static let blankLines = pattern(#"\n{3,}"#)
    private static let adjacentCitation = pattern(#"\[([0-9]{1,2})\](?=\[[0-9]{1,2}\])"#)
    private static let citation = pattern(#"\[([0-9]{1,2})\](?![(:\[])"#)

    /// An answer as the panel draws it: the source list read into rows, `[n]` in the text made a link to source n, and
    /// every in-app `orbit:/…` link collected into the buttons under the answer, its words left in the sentence.
    public static func parseAnswer(_ text: String) -> ParsedAnswer {
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var end = lines.count
        var sourceLines: ArraySlice<String> = []
        if let heading = lines.firstIndex(where: { sourcesHeading.matches($0) }) {
            end = heading
            sourceLines = lines[(heading + 1)...]
        } else {
            // A list written with no heading still reads as one when it closes the answer.
            var start = lines.count
            while start > 0, isBlank(lines[start - 1]) || sourceLine.matches(lines[start - 1]) { start -= 1 }
            if lines[start...].contains(where: { sourceLine.matches($0) }) {
                end = start
                sourceLines = lines[start...]
            }
        }
        let sources = sourceLines.compactMap { line -> AskSource? in
            guard let m = sourceLine.groups(line).first, let n = Int(m[1]), let path = articlePath(m[3]) else { return nil }
            return AskSource(n: n, title: trimmed(m[2]), path: path, slug: path.components(separatedBy: "/").last ?? "")
        }

        var buttons: [AskLinkButton] = []
        func collect(_ m: [String]) {
            if !buttons.contains(where: { $0.href == m[2] }) { buttons.append(AskLinkButton(label: trimmed(m[1]), href: m[2])) }
        }
        // A line that is nothing but in-app links is said by the buttons below the answer, so it leaves the body.
        let kept = lines[..<end].filter { line in
            let links = appLink.groups(line)
            guard !links.isEmpty, linkSeparators.replace(appLink.replace(line) { _ in "" }, { _ in "" }).isEmpty else { return true }
            links.forEach(collect)
            return false
        }
        var body = blankLines.replace(kept.joined(separator: "\n")) { _ in "\n\n" }
        while let last = body.unicodeScalars.last, CharacterSet.whitespacesAndNewlines.contains(last) {
            body.unicodeScalars.removeLast()
        }
        body = appLink.replace(body) { m in
            collect(m)
            return m[1]
        }
        // `[1][2]` is two citations, not a reference-style link: set apart, each becomes its own.
        body = adjacentCitation.replace(body) { "[\($0[1])] " }
        let known = Set(sources.map(\.n))
        body = citation.replace(body) { m in
            Int(m[1]).map(known.contains) == true ? "[\(m[1])](cite:\(m[1]))" : m[0]
        }
        return ParsedAnswer(body: body, sources: sources, buttons: buttons)
    }

    /// A last line that may still become the "Sources:" heading, or a source under it.
    private static let sourceStarted = pattern(#"^\s*(?:[-*]\s*)?\[[0-9]{1,2}\]:?\s*(?:\[.*)?\z"#)
    private static let headingMarks = pattern(#"^[\s#*]+"#)
    private static let chineseHeadingStarted = pattern(#"^(?:参|参考|参考来|参考来源|来|来源)[:：]?\z"#)
    /// A link, or a citation, the text ends inside of.
    private static let linkStarted = pattern(#"\[[^\]\n]*(?:\](?:\([^)\n]*)?)?\z"#)

    private static func headingStarted(_ line: String) -> Bool {
        let words = headingMarks.replace(line) { _ in "" }.lowercased()
        return !isBlank(line) && (words.isEmpty || "sources:".hasPrefix(words) || chineseHeadingStarted.matches(words))
    }

    /// An answer still being written: `parseAnswer`'s body without what is only half there (a link, the source list) and
    /// with every `[n]` a citation already, since the list that names its source comes last. Sources and buttons wait
    /// for the whole answer.
    public static func parseDraft(_ text: String) -> ParsedAnswer {
        let text = text.replacingOccurrences(of: "\r\n", with: "\n")
        let lines = text.components(separatedBy: "\n")
        let last = lines.last ?? ""
        let shown = sourceStarted.matches(last) || headingStarted(last)
            ? lines.dropLast().map { $0 + "\n" }.joined()
            : linkStarted.replace(text) { _ in "" }
        let body = citation.replace(parseAnswer(shown).body) { "[\($0[1])](cite:\($0[1]))" }
        return ParsedAnswer(body: body, sources: [], buttons: [])
    }

    /// The source a link made by `parseAnswer` cites, or nil for any other link.
    public static func citation(of href: String) -> Int? {
        guard href.hasPrefix("cite:"), let n = Int(href.dropFirst("cite:".count)), n != 0 else { return nil }
        return n
    }

    /// What each `cite:n` link in an answer's body stands for, by its number.
    public static func citations(_ answer: ParsedAnswer, server: URL?, l10n: OrbitL10n) -> [Int: AskCitation] {
        var out: [Int: AskCitation] = [:]
        for n in citationLink.groups(answer.body).compactMap({ Int($0[1]) }) where out[n] == nil {
            let source = answer.sources.first { $0.n == n }
            let label = source.map { sourceLabel($0, l10n: l10n) }
                ?? l10n.t(OrbitL10n.Common.helpAskSourceNumber, ["n": .text(String(n))])
            out[n] = AskCitation(n: n, label: label, url: source.flatMap { webURL($0.path, server: server) })
        }
        return out
    }

    /// "Source 1: Add a second machine": a citation and its row in the list say the same.
    public static func sourceLabel(_ source: AskSource, l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Common.helpAskSourceTitled, ["n": .text(String(source.n)), "title": .text(source.title)])
    }

    private static let citationLink = pattern(#"\[[0-9]{1,2}\]\(cite:([0-9]{1,2})\)"#)

    /// A web path (`/help/<category>/<slug>`, or what `resolve` answers) on `server`.
    public static func webURL(_ path: String, server: URL?) -> URL? {
        server.flatMap { URL(string: path, relativeTo: $0)?.absoluteURL }
    }

    // MARK: where an answer's link goes

    private static let questionsLink = pattern(#"^orbit:/help/questions(?:/|\z)"#)

    /// An article's path, or nil for any other link: the person's own questions, under `/help/questions`, are none.
    /// Web parity: `helpArticleLink`.
    private static func articlePath(_ href: String) -> String? {
        href.hasPrefix("orbit:/help/") && !questionsLink.matches(href) ? String(href.dropFirst("orbit:".count)) : nil
    }

    /// The web path an `orbit:/…` link opens for this account, or nil when it has nothing to open: an administrator's
    /// page for a member, or a placeholder (`:id`) the account has nothing to put in. A machine placeholder takes the
    /// first offline machine, else the first; a workspace placeholder the most recently used one. Web parity:
    /// `resolveOrbitLink` in lib/help/helpContent.ts.
    public static func resolve(_ href: String, account: HelpLinkAccount) -> String? {
        guard href.hasPrefix("orbit:/") else { return nil }
        // `//host`, and `/\host` which some URL parsers read the same way, name another website rather than a page here.
        // By scalar: a combining mark after the slash makes one Character of the two, but not one to a URL parser.
        if let second = href.unicodeScalars.dropFirst("orbit:/".count).first, second == "/" || second == "\\" { return nil }
        if let article = articlePath(href) { return article }
        let parts = href.dropFirst("orbit:".count).components(separatedBy: "#")
        var segments = parts[0].components(separatedBy: "/")
        if segments.count > 1, segments[1] == "admin", !account.admin { return nil }
        for i in segments.indices where segments[i].hasPrefix(":") {
            let id: String?
            switch segments[i - 1] {
            case "machines", "runners": id = (account.machines.first(where: \.offline) ?? account.machines.first)?.id
            case "workspaces": id = account.workspaceIDs.first
            default: id = nil
            }
            guard let id else { return nil }
            segments[i] = id
        }
        let hash = parts.count > 1 ? parts[1] : ""
        return segments.joined(separator: "/") + (hash.isEmpty ? "" : "#\(hash)")
    }

    // MARK: a conversation

    public static func exchanges(_ messages: [HelpAskMessage]) -> [AskExchange] {
        var out: [AskExchange] = []
        for (index, message) in messages.enumerated() {
            switch message.role {
            case .user:
                out.append(AskExchange(question: message.text, images: message.attachmentIds, index: index, at: message.at))
            case .assistant:
                guard !out.isEmpty else { continue }
                if let error = message.error, !error.isEmpty {
                    out[out.count - 1].error = error
                } else {
                    out[out.count - 1].answer = message.text
                }
                out[out.count - 1].card = message.card
            case nil: continue
            }
        }
        return out
    }

    /// The change an answer proposed, with where it stands.
    public static func action(under exchange: AskExchange, in actions: [GuideActionCard]) -> GuideActionCard? {
        guard case .action(let id)? = exchange.card else { return nil }
        return actions.first { $0.id == id }
    }

    /// The report an answer drafted, with where it stands.
    public static func feedback(under exchange: AskExchange, in cards: [GuideFeedbackCard]) -> GuideFeedbackCard? {
        guard case .sendFeedback(let id)? = exchange.card else { return nil }
        return cards.first { $0.id == id }
    }

    /// The reply to a report an answer drafted, with where it stands.
    public static func reply(under exchange: AskExchange, in cards: [GuideReplyCard]) -> GuideReplyCard? {
        guard case .replyFeedback(let id)? = exchange.card else { return nil }
        return cards.first { $0.id == id }
    }

    /// Whether a drafted report folds to one line: the conversation has a later card, so that one problem is not sent
    /// twice, and the person has not `opened` this one again.
    public static func foldsDraft(_ card: GuideFeedbackCard, in cards: [GuideFeedbackCard], opened: Bool) -> Bool {
        card.state != .sent && !opened && cards.last?.id != card.id
    }

    /// The same for a drafted reply, so that one thing is not said twice.
    public static func foldsDraft(_ card: GuideReplyCard, in cards: [GuideReplyCard], opened: Bool) -> Bool {
        card.state != .sent && !opened && cards.last?.id != card.id
    }

    /// A reply's words, cut to what the server takes.
    public static func replyText(_ text: String) -> String {
        var text = String(text.prefix(replyLimit))
        while text.utf16.count > replyLimit { text.removeLast() }
        return text
    }

    /// A sent report's discussion as its card shows it, oldest first, and how many earlier entries it folds: from the
    /// first unread one, or else the newest, with the other side's words just before it. `fresh` are those that were
    /// unread when the card was drawn: a card on screen counts as read. Web parity: `GuideFeedbackView`.
    public static func updates(of card: GuideFeedbackCard, fresh: Set<String>, all: Bool) -> (shown: [FeedbackUpdate], earlier: Int) {
        let updates = card.updates
        let start = updates.firstIndex { $0.unread || fresh.contains($0.id) } ?? max(0, updates.count - 1)
        let answers = start > 0 && updates[start - 1].sender != updates[start].sender
        let earlier = all ? 0 : start - (answers ? 1 : 0)
        return (Array(updates[earlier...]), earlier)
    }

    /// The update that has to be on screen for the unread ones to count as read: the newest of them, which stands lowest.
    public static func updateToSee(on card: GuideFeedbackCard) -> FeedbackUpdate? { card.updates.last(where: \.unread) }

    /// Whether an answer is asked about ("Did this answer it?", and Still stuck after a No). Under a sent report or reply
    /// it would read as "is the bug fixed?".
    public static func asksVerdict(under exchange: AskExchange, in conversation: HelpAskConversation) -> Bool {
        !exchange.answer.isEmpty && feedback(under: exchange, in: conversation.feedback)?.state != .sent
            && reply(under: exchange, in: conversation.replies)?.state != .sent
    }

    /// The collections drawn under exchange `i`: those asked for after its question and before the next one. A discarded
    /// one is not drawn, as its output is gone.
    public static func checks(under i: Int, of exchanges: [AskExchange], in checks: [GuideCheck]) -> [GuideCheck] {
        let from = exchanges[i].at
        let until = i + 1 < exchanges.count ? exchanges[i + 1].at : nil
        return checks.filter { check in
            check.state != .discarded && check.askedAt >= from && (until.map { check.askedAt < $0 } ?? true)
        }
    }

    /// The offer to check a machine under exchange `i`: only the newest answer's, once it is complete, and only until
    /// something was collected from it.
    public static func checkOffer(under i: Int, of exchanges: [AskExchange], in conversation: HelpAskConversation) -> GuideCheckOffer? {
        guard i == exchanges.count - 1, conversation.status != .working, case .checkMachine(let offer)? = exchanges[i].card,
              checks(under: i, of: exchanges, in: conversation.checks).isEmpty else { return nil }
        return offer
    }

    /// An answer's id, which its Yes / No is counted under.
    public static func answerID(askID: String, exchange: AskExchange) -> String { "\(askID):\(exchange.index)" }

    /// A check's facts as the person reads them, one `name: value` each, in the order the server stores them (jsonb: the
    /// shorter name first), which is the order the web shows.
    public static func factLines(_ facts: [String: JSONValue]) -> [String] {
        facts.sorted { a, b in
            a.key.utf8.count != b.key.utf8.count ? a.key.utf8.count < b.key.utf8.count : a.key < b.key
        }.map { key, value in
            let name = camelStep.replace(key) { "\($0[1]) \($0[2])" }.lowercased()
            switch value {
            case .bool(let flag): return "\(name): \(flag ? "yes" : "no")"
            default: return "\(name): \(value.asString ?? "unknown")"
            }
        }
    }

    private static let camelStep = pattern("([a-z0-9])([A-Z])")

    /// How many updates the person has not read, over every report.
    public static func unreadCount(_ reports: [FeedbackUnread]) -> Int { reports.reduce(0) { $0 + $1.count } }

    // MARK: when

    /// A time on a card, with its day unless that is today.
    public static func time(_ iso: String?, now: Date = Date(), timeZone: TimeZone = .current, l10n: OrbitL10n) -> String {
        guard let at = iso.flatMap(RelativeTime.parse) else { return "" }
        return sameDay(at, now, timeZone) ? l10n.formatTime(at, timeZone: timeZone)
            : l10n.formatDate(at, template: "MMMdjm", timeZone: timeZone)
    }

    /// What a past conversation's row says at its end: the time, today, or the day; how it ended instead, unless it was
    /// simply answered. Web parity: `GuideHistory` in GuidePanel.tsx.
    public static func rowWhen(_ row: HelpAskRow, now: Date = Date(), timeZone: TimeZone = .current, l10n: OrbitL10n) -> String {
        if let outcome = row.outcome, outcome != .answered { return outcomeLabel(outcome, l10n: l10n) }
        guard let at = RelativeTime.parse(row.createdAt) else { return "" }
        if sameDay(at, now, timeZone) {
            return RelativeTime.formatDate(at, format: "HH:mm", locale: "en_US_POSIX", timeZone: timeZone)
        }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let thisYear = calendar.component(.year, from: at) == calendar.component(.year, from: now)
        return l10n.formatDate(at, template: thisYear ? "MMMd" : "yMMMd", timeZone: timeZone)
    }

    public static func outcomeLabel(_ outcome: HelpAskOutcome, l10n: OrbitL10n) -> String {
        switch outcome {
        case .working: return l10n.t(OrbitL10n.Common.helpOutcomeWorking)
        case .answered: return l10n.t(OrbitL10n.Common.helpOutcomeAnswered)
        case .failed: return l10n.t(OrbitL10n.Common.helpOutcomeFailed)
        case .withAdmin: return l10n.t(OrbitL10n.Common.helpOutcomeWithAdmin)
        }
    }

    private static func sameDay(_ a: Date, _ b: Date, _ timeZone: TimeZone) -> Bool {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar.isDate(a, inSameDayAs: b)
    }

    // MARK: suggested questions

    /// The articles about the page at `route`, in the library's order. A pattern's `:name` and `*` stand for one segment
    /// and `**` for any number. Web parity: `routeMatches` in lib/help/drawerArticles.ts.
    public static func articles(about route: String, in articles: [HelpArticleMeta]) -> [HelpArticleMeta] {
        let have = segments(route)
        return articles.filter { $0.routes.contains { matches(segments($0)[...], have[...]) } }
    }

    private static func segments(_ path: String) -> [String] {
        path.prefix { $0 != "?" && $0 != "#" }.split(separator: "/").map(String.init)
    }

    private static func matches(_ want: ArraySlice<String>, _ have: ArraySlice<String>) -> Bool {
        guard let segment = want.first else { return have.isEmpty }
        if segment == "**" { return matches(want.dropFirst(), have) || (!have.isEmpty && matches(want, have.dropFirst())) }
        guard let here = have.first, segment == "*" || segment.hasPrefix(":") || segment == here else { return false }
        return matches(want.dropFirst(), have.dropFirst())
    }

    private static let verbs: Set<String> = [
        "add", "connect", "open", "run", "set", "use", "create", "keep", "turn", "move", "pick", "sign", "start", "share",
        "stop", "install", "update", "invite", "review", "merge", "land", "write", "find", "change", "switch",
    ]

    private static func bareTitle(_ title: String) -> String {
        let title = trimmed(title)
        return title.hasSuffix(".") || title.hasSuffix("?") ? String(title.dropLast()) : title
    }

    /// An article's title as the question somebody asks to get to it, when it is an instruction ("Add a second machine");
    /// nil for one that is not ("A machine shows Offline").
    public static func question(forTitle title: String, l10n: OrbitL10n) -> String? {
        let title = bareTitle(title)
        let first = title.components(separatedBy: .whitespacesAndNewlines).first?.lowercased() ?? ""
        guard verbs.contains(first) else { return nil }
        return l10n.t(OrbitL10n.Common.helpAskHowDoIQ, ["action": .text(title.prefix(1).lowercased() + title.dropFirst())])
    }

    /// Three questions to start from: about an error the page shows (an offline machine by its name), then the page's own
    /// articles, then what anybody starts with.
    public static func suggestedQuestions(errors: [String] = [], articles: [HelpArticleMeta] = [],
                                          pageArticles: [HelpArticleMeta] = [], offlineMachine: String? = nil,
                                          l10n: OrbitL10n) -> [String] {
        var out: [String] = []
        func add(_ question: String?) {
            if let question, out.count < 3, !out.contains(question) { out.append(question) }
        }
        for error in errors {
            if error == "runner.offline", let offlineMachine, !offlineMachine.isEmpty {
                add(l10n.t(OrbitL10n.Common.helpAskOfflineMachineQ, ["name": .text(offlineMachine)]))
            } else if let article = articles.first(where: { $0.errors.contains(error) }) {
                add(l10n.t(OrbitL10n.Common.helpAskErrorMeanQ, ["title": .text(bareTitle(article.title))]))
            }
        }
        for article in pageArticles { add(question(forTitle: article.title, l10n: l10n)) }
        for key in [OrbitL10n.Common.helpAskFallbackQ1, OrbitL10n.Common.helpAskFallbackQ2, OrbitL10n.Common.helpAskFallbackQ3] {
            add(l10n.t(key))
        }
        return out
    }

    // MARK: text

    static func trimmed(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    private static func isBlank(_ text: String) -> Bool { trimmed(text).isEmpty }

    private static func pattern(_ source: String, _ options: NSRegularExpression.Options = []) -> NSRegularExpression {
        // Every pattern is a literal above, and the tests run each of them.
        try! NSRegularExpression(pattern: source, options: options)
    }
}

private extension NSRegularExpression {
    func matches(_ text: String) -> Bool {
        firstMatch(in: text, range: NSRange(location: 0, length: (text as NSString).length)) != nil
    }

    /// Every match's whole text and groups, an unmatched group as "".
    func groups(_ text: String) -> [[String]] { found(in: text as NSString).map(\.1) }

    func replace(_ text: String, _ replacement: ([String]) -> String) -> String {
        let source = text as NSString
        var out = ""
        var at = 0
        for (range, groups) in found(in: source) {
            out += source.substring(with: NSRange(location: at, length: range.location - at)) + replacement(groups)
            at = range.location + range.length
        }
        return out + source.substring(from: at)
    }

    private func found(in text: NSString) -> [(NSRange, [String])] {
        matches(in: text as String, range: NSRange(location: 0, length: text.length)).map { match in
            (match.range, (0..<match.numberOfRanges).map { i in
                let range = match.range(at: i)
                return range.location == NSNotFound ? "" : text.substring(with: range)
            })
        }
    }
}
