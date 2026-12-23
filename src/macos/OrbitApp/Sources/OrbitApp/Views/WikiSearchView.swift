import SwiftUI
import OrbitKit

// The wiki search's results (docs/wiki-page-search-design.md): the documents' sections, then the entries. The phone's
// and the iPad's home lists them in place under its search line; the Mac, whose home has no line of its own, opens
// them in a panel from the directory column (`MacWikiSearchView`), as the web's column opens its palette.

/// One search as it is typed: the query, what answered it, and whether it failed — which is not finding nothing.
@MainActor
@Observable
final class WikiSearchRun {
    var query = ""
    /// Every section sent is on show, past the first five.
    var allDocs = false
    private(set) var answer: WikiSearchResponse?
    private(set) var failed = false
    /// The query the answer on show came from.
    private(set) var searched = ""
    private var attempt = 0

    var active: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty }
    /// What a `.task(id:)` runs on: another query, or the same one asked again.
    var key: String { "\(attempt) \(query)" }
    var foundNothing: Bool {
        active && !failed && searched == query && (answer?.hits ?? []).isEmpty && (answer?.docs?.hits ?? []).isEmpty
    }

    func retry() { attempt += 1 }

    /// The search after a pause in the typing. `.task(id:)` cancels the run a new key replaces.
    func run(_ search: (String) async -> WikiSearchResponse?) async {
        let text = query
        guard active else {
            answer = nil
            failed = false
            searched = ""
            return
        }
        try? await Task.sleep(nanoseconds: 250_000_000)
        guard !Task.isCancelled else { return }
        let found = await search(text)
        guard !Task.isCancelled else { return }
        answer = found
        failed = found == nil
        searched = text
        allDocs = false
    }
}

/// The results as a list's sections, for the home of a phone and an iPad.
struct WikiSearchResults: View {
    @Environment(\.l10n) private var l10n
    let run: WikiSearchRun
    let openEntry: (String) -> Void
    let openSection: (String, String) -> Void

    var body: some View {
        if run.failed {
            Section {
                WikiSearchFailed(retry: run.retry).listRowSeparator(.hidden)
            }
        } else if run.foundNothing {
            Section {
                ContentUnavailableView.search(text: run.query).listRowSeparator(.hidden)
            } footer: {
                note(WikiSearchLogic.entriesOnly(run.answer, query: run.searched, l10n: l10n))
            }
        } else {
            let docs = WikiSearchLogic.docRows(run.answer, all: run.allDocs)
            let entries = WikiSearchLogic.entryRows(run.answer)
            if !docs.isEmpty {
                Section {
                    ForEach(docs) { row in button(row) }
                } header: {
                    WikiSearchHeading(title: WikiSearchCopy.documents(l10n), count: run.answer?.docs?.total)
                } footer: {
                    note(WikiSearchLogic.capped(run.answer, all: run.allDocs, l10n: l10n))
                }
            }
            if !entries.isEmpty {
                Section {
                    ForEach(entries) { row in button(row) }
                } header: {
                    WikiSearchHeading(title: WikiSearchCopy.entries(l10n), count: entries.count)
                } footer: {
                    note(WikiSearchLogic.entriesOnly(run.answer, query: run.searched, l10n: l10n))
                }
            }
        }
    }

    private func button(_ row: WikiSearchLogic.Row) -> some View {
        Button {
            switch row {
            case .doc(let hit):   openSection(hit.docSlug, hit.sectionKey)
            case .more:           run.allDocs = true
            case .entry(let hit): openEntry(hit.id)
            }
        } label: {
            WikiSearchRowLabel(row: row, words: run.answer?.docs?.words)
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder private func note(_ text: String?) -> some View {
        if let text { Text(text).font(.orbitLabel).foregroundStyle(.secondary) }
    }
}

/// A group's name and how much it holds.
private struct WikiSearchHeading: View {
    let title: String
    let count: Int?

    var body: some View {
        HStack(spacing: 5) {
            Text(title).fontWeight(.semibold)
            if let count { Text("\(count)").monospacedDigit() }
        }
        .font(.orbitLabel)
        .foregroundStyle(.secondary)
        .textCase(nil)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

private struct WikiSearchFailed: View {
    @Environment(\.l10n) private var l10n
    let retry: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label(WikiSearchCopy.failed(l10n), systemImage: "exclamationmark.magnifyingglass")
        } actions: {
            Button(WikiSearchCopy.retry(l10n), action: retry)
        }
    }
}

/// A result: a section with the sentence that matched, the row that opens the rest, or an entry.
private struct WikiSearchRowLabel: View {
    @Environment(\.l10n) private var l10n
    let row: WikiSearchLogic.Row
    let words: [String]?

    var body: some View {
        switch row {
        case .doc(let hit):
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: "doc.text").foregroundStyle(.secondary).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    (Text(hit.docTitle) + Text(" › ").foregroundColor(.secondary) + Text(hit.sectionTitle))
                        .font(.orbitProse)
                        .lineLimit(2)
                    if let snippet = hit.snippet {
                        WikiSearchLogic.highlight(snippet, words: words).reduce(Text("")) { text, part in
                            text + (part.match ? Text(part.text).foregroundColor(.accentColor).fontWeight(.semibold)
                                               : Text(part.text).foregroundColor(.secondary))
                        }
                        .font(.orbitListSubtitle)
                        .lineLimit(2)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 2)
            .contentShape(Rectangle())
        case .more(let sent, let total):
            Label(WikiSearchCopy.showAll(sent: sent, total: total, l10n: l10n), systemImage: "chevron.down")
                .font(.orbitSubtext)
                .foregroundStyle(Color.accentColor)
                .padding(.vertical, 2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
        case .entry(let hit):
            WikiRowLabel(title: hit.title ?? hit.id,
                         detail: [hit.kind.map { WikiCopy.kindLabel($0, l10n: l10n) } ?? "", hit.summary ?? ""]
                            .filter { !$0.isEmpty }.joined(separator: " · "))
        }
    }
}

#if os(macOS)
/// The directory column's search line (`.wk-rail-top > .wk-search`): it opens the panel, where the typing happens.
struct MacWikiSearchButton: View {
    @Environment(\.l10n) private var l10n
    let open: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: open) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                Text(WikiCopy.searchPlaceholder(l10n))
                Spacer(minLength: 0)
            }
            .font(.orbitSubtext)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 10)
            .frame(height: 32)
            .background(Color.primary.opacity(hovering ? 0.08 : 0.05), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}

/// The Mac's search over the wiki on screen: the session palette's panel, with the arrows and Return on every row.
struct MacWikiSearchView: View {
    let wikiName: String
    let search: (String) async -> WikiSearchResponse?
    let openEntry: (String) -> Void
    let openSection: (String, String) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    @State private var run = WikiSearchRun()
    @State private var lit = 0
    @FocusState private var focused: Bool

    private var docs: [WikiSearchLogic.Row] { WikiSearchLogic.docRows(run.answer, all: run.allDocs) }
    private var entries: [WikiSearchLogic.Row] { WikiSearchLogic.entryRows(run.answer) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            field
            Divider()
            if run.failed {
                WikiSearchFailed(retry: run.retry).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if run.foundNothing {
                ContentUnavailableView.search(text: run.query).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                results
            }
            if let note = WikiSearchLogic.entriesOnly(run.answer, query: run.searched, l10n: l10n)
                ?? WikiSearchLogic.capped(run.answer, all: run.allDocs, l10n: l10n) {
                Divider()
                Text(note).font(.orbitLabel).foregroundStyle(.secondary).padding(.horizontal, 20).padding(.vertical, 8)
            }
        }
        .frame(width: 600, height: 540)
        .presentationBackground(.regularMaterial)
        .onExitCommand { dismiss() }
        .task {
            await Task.yield()
            focused = true
        }
        .task(id: run.key) {
            await run.run(search)
            if !Task.isCancelled { lit = 0 }
        }
    }

    private var field: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
            TextField(WikiCopy.searchPlaceholder(l10n), text: $run.query)
                .textFieldStyle(.plain)
                .font(.orbitComposer)
                .focused($focused)
                .onSubmit { press(lit) }
                .onKeyPress(.downArrow) { step(1) }
                .onKeyPress(.upArrow) { step(-1) }
            Text(wikiName).font(.orbitLabel).foregroundStyle(.secondary).lineLimit(1)
            Button { dismiss() } label: { Image(systemName: "xmark").contentShape(Rectangle()) }
                .buttonStyle(.plain)
                .keyboardShortcut(.cancelAction)
                .accessibilityLabel(l10n.t(OrbitL10n.Common.close))
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 14)
    }

    private var results: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if !docs.isEmpty {
                        heading(WikiSearchCopy.documents(l10n), run.answer?.docs?.total)
                        rows(docs, from: 0)
                    }
                    if !entries.isEmpty {
                        heading(WikiSearchCopy.entries(l10n), entries.count)
                        rows(entries, from: docs.count)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.bottom, 12)
            }
            .onChange(of: lit) { _, at in
                let all = docs + entries
                if all.indices.contains(at) { proxy.scrollTo(all[at].id) }
            }
        }
    }

    private func heading(_ title: String, _ count: Int?) -> some View {
        WikiSearchHeading(title: title, count: count).padding(.horizontal, 10).padding(.top, 12).padding(.bottom, 4)
    }

    private func rows(_ rows: [WikiSearchLogic.Row], from first: Int) -> some View {
        ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
            Button { press(first + index) } label: {
                WikiSearchRowLabel(row: row, words: run.answer?.docs?.words)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(lit == first + index ? Color.primary.opacity(0.06) : Color.clear))
            }
            .buttonStyle(.plain)
            .id(row.id)
            .onHover { if $0 { lit = first + index } }
        }
    }

    private func step(_ delta: Int) -> KeyPress.Result {
        let count = docs.count + entries.count
        guard count > 0 else { return .ignored }
        lit = min(max(lit + delta, 0), count - 1)
        return .handled
    }

    private func press(_ at: Int) {
        if run.failed { return run.retry() }
        // What is on show answers an older query while a new one is out.
        guard run.searched == run.query else { return }
        let all = docs + entries
        guard all.indices.contains(at) else { return }
        switch all[at] {
        case .doc(let hit):
            openSection(hit.docSlug, hit.sectionKey)
            dismiss()
        case .more:
            run.allDocs = true
        case .entry(let hit):
            openEntry(hit.id)
            dismiss()
        }
    }
}
#endif
