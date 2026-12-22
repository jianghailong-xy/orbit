import Foundation

// Where a card goes in a conversation, and what is left of the text around it.
//
// One more pass over `parseMarkdownBlocks`' output — the block model both app shells already render
// — so nothing here has to know how markdown is parsed, and the transcript keeps rendering the
// blocks it always did once a card is spliced in. `OrbitRenderBlock` is deliberately a wrapper and
// not new cases on `MarkdownBlock`: `OrbitApp` switches over that enum exhaustively, and it compiles
// only in CI, so a new case there would leave every open branch of that app unbuildable.
//
// What becomes a card:
//   * a bare page URL of this deployment, anywhere in a paragraph — the card takes the URL's place
//     and the words either side become paragraphs of their own. Empty fragments are dropped, so a
//     paragraph that was nothing but the URL is nothing but the card.
//   * a paragraph that is nothing but `[名字](orbit-task:<id>)` — the way an agent is instructed to
//     reference work, and the only way a wiki entry is referenced (`orbit-wiki:<id>`). In a sentence, a list item or a table cell the same reference stays the name
//     link it is today: 69% of them are written mid-sentence, and a paragraph of them would be a
//     wall of cards.
//
// What does not: every other link (another site, `[名字](https://…)`, `<https://…>` to somewhere
// else), every other block type, and every path this deployment does not serve pages for.

/// A block of a rendered conversation: markdown as it always was, or a card standing where a link
/// used to be.
public enum OrbitRenderBlock: Equatable, Sendable {
    case markdown(MarkdownBlock)
    case card(OrbitLinkRef)
    /// An `orbit-settings:` link on a line of its own: the Open in Settings row (design §6).
    case settings(SettingPlace)
}

public enum OrbitLinkPlacement {
    /// The paragraph that is nothing but a reference link, and the destination it points at.
    private static let loneReference = Pattern("^\\[([^\\]]*)\\]\\((orbit-(?:task|session|project|list|wiki):[^)\\s]+)\\)$")

    /// The paragraph that is nothing but a link to a row of Settings.
    private static let loneSettings = Pattern("^\\[([^\\]]*)\\]\\(([oO][rR][bB][iI][tT]-[sS][eE][tT][tT][iI][nN][gG][sS]:[^)\\s]+)\\)$")

    /// Rewrite a parsed conversation so every link a card can stand for is one.
    ///
    /// `host` is the server this client is signed in to; a page URL naming any other host is left
    /// alone, whatever its path says.
    ///
    /// `shown` is the objects (by `OrbitLinkTarget.key`) a "Create task" row above already draws as a
    /// card: a reference to one of them on a line of its own stays the link it is, so the reply does
    /// not draw the same task twice (docs/mocks/task-create-card, A).
    public static func place(_ blocks: [MarkdownBlock], host: String, shown: Set<String> = []) -> [OrbitRenderBlock] {
        blocks.flatMap { place($0, host: host, shown: shown) }
    }

    private static func place(_ block: MarkdownBlock, host: String, shown: Set<String>) -> [OrbitRenderBlock] {
        guard case .paragraph(let text) = block else { return [.markdown(block)] }

        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let place = loneSettingsPlace(trimmed) {
            return [.settings(place)]
        }
        if let groups = loneReference.groups(trimmed), groups.count > 2,
           let destination = groups[2],
           let target = OrbitLinkParser.target(forReference: destination) {
            if shown.contains(target.key) { return [.markdown(block)] }
            return [.card(OrbitLinkRef(target: target, source: .reference(destination)))]
        }

        let matches = OrbitLinkScanner.pageURLs(in: text, host: host)
        guard !matches.isEmpty else { return [.markdown(block)] }

        var out: [OrbitRenderBlock] = []
        var cursor = text.startIndex
        for match in matches {
            append(&out, .paragraph(text: String(text[cursor..<match.range.lowerBound])))
            out.append(.card(match.ref))
            cursor = match.range.upperBound
        }
        append(&out, .paragraph(text: String(text[cursor...])))
        return out
    }

    /// The Settings row a block names when it is nothing but `[title](orbit-settings:<name>)`:
    /// what a paragraph of its own draws as a `SettingsLinkCardView`. Nil for anything else, or
    /// for a name with no row in Settings.
    public static func loneSettingsPlace(_ text: String) -> SettingPlace? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let groups = loneSettings.groups(trimmed), groups.count > 2,
              let destination = groups[2],
              let url = URL(string: destination) else { return nil }
        return SettingsFromConversation.place(for: url)
    }

    /// The task a block names when it is nothing but `[名字](orbit-task:<id>)`: what a paragraph of
    /// its own draws as a card. Nil for anything else, and for a reference to another kind.
    /// A task in `shown` (see `place`) is nil: its card is already under its "Create task" row.
    public static func loneTaskReference(_ text: String, shown: Set<String> = []) -> OrbitLinkRef? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let groups = loneReference.groups(trimmed), groups.count > 2, let destination = groups[2],
              let target = OrbitLinkParser.target(forReference: destination), target.kind == .task,
              !shown.contains(target.key) else { return nil }
        return OrbitLinkRef(target: target, source: .reference(destination))
    }

    /// Two or more task cards in a row become one task list (docs/mocks/task-link-card/board.png, B);
    /// every other item, and a task card alone, stays as it was. Only drawing changes: which links
    /// become cards, and where they stand, is still `place`'s rule and the fixture the clients share.
    /// `task` says which items are task cards, and the task each one names.
    public static func taskRuns<Item>(_ items: [Item], task: (Item) -> OrbitLinkRef?) -> [OrbitTaskRun<Item>] {
        var out: [OrbitTaskRun<Item>] = []
        var run: [(Item, OrbitLinkRef)] = []
        func flush() {
            if run.count >= 2 { out.append(.tasks(run.map(\.1))) }
            else { out.append(contentsOf: run.map { .item($0.0) }) }
            run = []
        }
        for item in items {
            if let ref = task(item) { run.append((item, ref)); continue }
            flush()
            out.append(.item(item))
        }
        flush()
        return out
    }

    /// The text either side of a card, as a paragraph — unless there is nothing left of it.
    private static func append(_ out: inout [OrbitRenderBlock], _ block: MarkdownBlock) {
        guard case .paragraph(let text) = block else { return }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !isOnlyPunctuation(trimmed) else { return }
        out.append(.markdown(.paragraph(text: trimmed)))
    }

    /// Whether a fragment is nothing but the sentence's own punctuation.
    ///
    /// The full stop that ended `见 https://…/abc。` is not part of the URL — it is what made the
    /// link a sentence, and it is left behind when the link becomes a card. Drawn as a paragraph of
    /// its own it would be a line containing one full stop under the card, so it goes with the words
    /// it belonged to, which the card has already replaced.
    private static func isOnlyPunctuation(_ text: String) -> Bool {
        let punctuation = ".,;:!?…·、。，；：！？'\"“”‘’()[]{}<>「」『』（）【】《》"
        return text.allSatisfy { $0.isWhitespace || punctuation.contains($0) }
    }
}

/// An item of a rendered conversation after `OrbitLinkPlacement.taskRuns`: as it was, or two or more
/// task cards in a row as one task list.
public enum OrbitTaskRun<Item> {
    case item(Item)
    case tasks([OrbitLinkRef])
}
