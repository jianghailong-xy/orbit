import SwiftUI
import OrbitKit

// The ⌘K session palette, shared by macOS and iOS (the iOS target compiles this file in place —
// see src/ios/project.yml). SwiftUI here is parse-checked only on Linux; verify on a Mac.
//
// A sheet, opened by ⌘K, the macOS menu command and the iOS drawer's magnifier. The iPhone/iPad
// session list runs this same search *inline* instead (see `AgentPanes`) — a sheet over the list
// you're already looking at is a detour on touch. It stays a sheet everywhere else because there's
// no list to search in place: the macOS window is a three-pane layout the palette floats over, and
// the drawer's entry point fires from whichever section you're in.
//
// Either way the results are their own view, never rows merged into a session list's sections: the
// search spans every agent, runner and lifecycle scope, so a hit carries the agent it belongs to,
// a Completed/Trash badge and the snippet it matched on — which is what stops a cross-scope result
// from reading as a session the list itself is claiming to hold.

/// How long a search waits after the last keystroke before firing. Matches the web palette, and
/// shared with the session list's inline search so both settle at the same rhythm.
let sessionSearchDebounce = Duration.milliseconds(200)

/// What the hit matched on, when it isn't the title (which the row already shows).
private func matchLabel(_ field: SessionSearchMatchField) -> String? {
    switch field {
    case .id:     return "ID"
    case .title, .recent: return nil
    case .prompt:  return "first message"
    case .reply:   return "last reply"
    case .message: return "message"
    case .branch:  return "branch"
    case .agent:   return "agent"
    case .task:    return "task"
    }
}

/// Where a hit lives, when that isn't the normal Open list — so a result the user can't find in
/// their session list explains itself instead of looking like a ghost.
private func scopeBadge(_ hit: SessionSearchHit) -> String? {
    switch hit.effectiveLifecycleState {
    case .open, .unknown: return nil
    case .completed: return "Completed"
    case .trash: return "Trash"
    }
}

/// The snippet with every occurrence of the query marked, built from the OrbitKit splitter so
/// macOS, iOS and web all mark the same runs.
private func highlightedSnippet(_ snippet: String, query: String) -> Text {
    SessionSearchHighlight.split(snippet, query: query).reduce(Text("")) { acc, seg in
        acc + (seg.match
               ? Text(seg.text).foregroundColor(.accentColor).fontWeight(.semibold)
               : Text(seg.text).foregroundColor(.secondary))
    }
}

struct SessionSearchView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    @State private var query = ""
    @State private var hits: [SessionSearchHit] = []
    @State private var wikiHits: [WikiGlobalSearchHit] = []
    @State private var contentSearched = true
    @State private var loading = false
    /// Matches the server found, which is more than `hits` whenever the page was capped — the
    /// palette has no paging, so the count is the only sign the rest exists.
    @State private var total = 0
    /// The query the currently displayed `hits` came from — what the snippets are highlighted
    /// against, so highlighting can't run ahead of the results while typing.
    @State private var shownQuery = ""

    #if os(macOS)
    @FocusState private var searchFocused: Bool
    @State private var highlightedIndex: Int?
    @State private var hoveredID: String?
    @State private var hoveringClose = false
    #endif

    private var wikiOn: Bool { model.wiki?.shown == true }

    var body: some View {
        #if os(macOS)
        macBody
            .frame(width: 600, height: 540)
            .presentationBackground(.regularMaterial)
            .onExitCommand { dismiss() }
            .task {
                await Task.yield()
                searchFocused = true
            }
            // Fires on open (empty query -> recents) and again on every keystroke, cancelling the
            // previous run — which is what makes the debounce inside `runSearch` work.
            .task(id: query) { await runSearch() }
        #else
        iosBody
            // Fires on open (empty query -> recents) and again on every keystroke, cancelling the
            // previous run — which is what makes the debounce inside `runSearch` work.
            .task(id: query) { await runSearch() }
        #endif
    }

    #if os(macOS)
    /// Borderless frosted palette: one search field + top-right close button, a quiet top section
    /// label ("Recent" / search status), and dividerless single-line rows with trailing timestamps.
    private var macBody: some View {
        VStack(alignment: .leading, spacing: 0) {
            macSearchBar
            macSectionHeader
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        if !shownQuery.isEmpty && !wikiHits.isEmpty {
                            HStack(spacing: 6) {
                                Text(WikiCopy.title)
                                Text("\(wikiHits.count)").foregroundStyle(.tertiary)
                            }
                            .font(.orbitLabel.weight(.medium))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 10)
                            .padding(.top, 2)
                            .padding(.bottom, 4)

                            ForEach(Array(wikiHits.enumerated()), id: \.element.id) { index, hit in
                                let rowKey = "wiki:\(hit.id)"
                                let highlighted = highlightedIndex == index || hoveredID == rowKey
                                Button { openWiki(hit) } label: {
                                    WikiPaletteSearchRow(hit: hit)
                                        .padding(.horizontal, 10)
                                        .padding(.vertical, 6)
                                        .background(
                                            RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                                                .fill(highlighted ? Color.primary.opacity(0.07) : Color.clear)
                                        )
                                }
                                .buttonStyle(.plain)
                                .id(rowKey)
                                .onHover { inside in
                                    if inside { hoveredID = rowKey } else if hoveredID == rowKey { hoveredID = nil }
                                }
                            }

                            if !hits.isEmpty {
                                HStack(spacing: 6) {
                                    Text("Sessions")
                                    Text("\(hits.count)").foregroundStyle(.tertiary)
                                }
                                .font(.orbitLabel.weight(.medium))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 10)
                                .padding(.top, 10)
                                .padding(.bottom, 4)
                            }
                        }

                        ForEach(Array(hits.enumerated()), id: \.element.id) { index, hit in
                            let globalIndex = (shownQuery.isEmpty ? 0 : wikiHits.count) + index
                            let rowKey = "session:\(hit.id)"
                            let highlighted = highlightedIndex == globalIndex || hoveredID == rowKey
                            Button { open(hit) } label: {
                                MacSessionSearchRow(hit: hit, query: shownQuery, highlighted: highlighted)
                            }
                            .buttonStyle(.plain)
                            .id(rowKey)
                            .onHover { inside in
                                if inside {
                                    hoveredID = rowKey
                                } else if hoveredID == rowKey {
                                    hoveredID = nil
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.bottom, 12)
                }
                .onChange(of: highlightedIndex) { _, idx in
                    guard let idx else { return }
                    let wikiCount = shownQuery.isEmpty ? 0 : wikiHits.count
                    if idx < wikiCount {
                        proxy.scrollTo("wiki:\(wikiHits[idx].id)")
                    } else {
                        let sIdx = idx - wikiCount
                        if hits.indices.contains(sIdx) { proxy.scrollTo("session:\(hits[sIdx].id)") }
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .overlay { emptyState }
        }
    }

    private var macSearchBar: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .font(.orbitSidebarIcon)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            TextField(wikiOn ? "Search sessions and the wiki…" : "Search sessions", text: $query)
                .textFieldStyle(.plain)
                .font(.orbitComposer)
                .foregroundStyle(.primary)
                .focused($searchFocused)
                .onSubmit { openHighlighted() }
                .onKeyPress(.downArrow) { stepSelection(1) }
                .onKeyPress(.upArrow) { stepSelection(-1) }
            if loading {
                ProgressView()
                    .controlSize(.small)
            }
            if !query.isEmpty {
                Button { query = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.orbitListTitle)
                        .foregroundStyle(.tertiary)
                }
                .buttonStyle(.plain)
                .help("Clear search")
                .accessibilityLabel("Clear search")
            }
            Button { dismiss() } label: {
                Image(systemName: "xmark")
                    .font(.orbitBarGlyph)
                    .foregroundStyle(Color.primary.opacity(0.75))
                    .frame(width: 28, height: 28)
                    .background(
                        Circle().fill(hoveringClose ? Color.primary.opacity(0.08) : Color.clear)
                    )
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .onHover { hoveringClose = $0 }
            .keyboardShortcut(.cancelAction)
            .help("Close (Esc)")
            .accessibilityLabel("Close")
        }
        .padding(.leading, 20)
        .padding(.trailing, 14)
        .padding(.top, 16)
        .padding(.bottom, 12)
    }

    @ViewBuilder
    private var macSectionHeader: some View {
        if !contentSearched && !shownQuery.isEmpty {
            Label("Matching names only — type more to search message text.",
                  systemImage: "exclamationmark.triangle")
                .font(.orbitLabel)
                .foregroundStyle(OrbitTokens.Palette.warningSolid)
                .padding(.horizontal, 20)
                .padding(.top, 2)
                .padding(.bottom, 8)
        } else if !hits.isEmpty {
            Text(macSectionTitle)
                .font(.orbitLabel.weight(.medium))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 20)
                .padding(.top, 2)
                .padding(.bottom, 8)
        }
    }

    private var macSectionTitle: String {
        if shownQuery.isEmpty { return "Recent" }
        if total > hits.count { return "Top \(hits.count) of \(total) matching sessions" }
        return hits.count == 1 ? "1 result" : "\(hits.count) results"
    }

    private var macTotalRows: Int {
        (shownQuery.isEmpty ? 0 : wikiHits.count) + hits.count
    }

    private func stepSelection(_ delta: Int) -> KeyPress.Result {
        guard let next = SessionSearchSelection.step(current: highlightedIndex, delta: delta, count: macTotalRows) else {
            return .ignored
        }
        hoveredID = nil
        highlightedIndex = next
        return .handled
    }

    private func openHighlighted() {
        guard let idx = SessionSearchSelection.openIndex(current: highlightedIndex, count: macTotalRows) else { return }
        let wikiCount = shownQuery.isEmpty ? 0 : wikiHits.count
        if idx < wikiCount {
            openWiki(wikiHits[idx])
        } else {
            open(hits[idx - wikiCount])
        }
    }
    #else
    private var iosBody: some View {
        // NavigationStack so `.searchable` has a bar to live in — without one the field never
        // renders and the palette opens with no way to type into it.
        NavigationStack {
            VStack(spacing: 0) {
                List {
                    if !shownQuery.isEmpty && !wikiHits.isEmpty {
                        Section {
                            ForEach(wikiHits) { hit in
                                Button { openWiki(hit) } label: { WikiPaletteSearchRow(hit: hit) }
                                    .buttonStyle(.plain)
                            }
                        } header: {
                            HStack(spacing: 6) {
                                Text(WikiCopy.title)
                                Text("\(wikiHits.count)").foregroundStyle(.secondary)
                            }
                        }
                    }
                    if !hits.isEmpty {
                        Section {
                            ForEach(hits) { hit in
                                Button { open(hit) } label: { SessionSearchRow(hit: hit, query: shownQuery) }
                                    .buttonStyle(.plain)
                            }
                        } header: {
                            if !shownQuery.isEmpty && !wikiHits.isEmpty {
                                HStack(spacing: 6) {
                                    Text("Sessions")
                                    Text("\(hits.count)").foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }
                .overlay { emptyState }
                footer
            }
            .searchable(text: $query, prompt: wikiOn ? "Search sessions and the wiki…" : "Search sessions")
            .navigationTitle(wikiOn ? "Search" : "Search Sessions")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    // `.cancelAction` is what binds Esc — the placement above only decides where the
                    // button sits. Without it a sheet swallows Esc, and on hardware keyboards the
                    // search field would eat the key to clear itself instead of closing the palette.
                    Button("Done") { dismiss() }
                        .keyboardShortcut(.cancelAction)
                }
            }
        }
    }

    private var footer: some View {
        HStack {
            if !contentSearched && !shownQuery.isEmpty {
                Label("Matching names only — type more to search message text.",
                      systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.orange)
            } else if !shownQuery.isEmpty && total > hits.count {
                Text("Top \(hits.count) of \(total) matching sessions")
                    .foregroundStyle(.secondary)
            } else {
                Text(shownQuery.isEmpty ? "Recent sessions"
                                        : wikiOn ? "Wiki entries, session titles, messages, workspaces and tasks"
                                                 : "IDs, titles, messages, agents and tasks")
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if loading { ProgressView().controlSize(.small) }
        }
        .font(.orbitLabel)
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
    }
    #endif

    @ViewBuilder
    private var emptyState: some View {
        if hits.isEmpty && wikiHits.isEmpty && !loading {
            ContentUnavailableView(
                shownQuery.isEmpty ? "No sessions yet" : "No matches",
                systemImage: "magnifyingglass",
                description: Text(shownQuery.isEmpty
                                  ? "Recent sessions will appear here."
                                  : "Nothing matches \u{201C}\(shownQuery)\u{201D}."))
        }
    }

    /// Debounced search. `.task(id:)` already cancels the previous run on a new keystroke, so the
    /// sleep is the debounce: a cancelled task never reaches the request.
    private func runSearch() async {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if !q.isEmpty {
            try? await Task.sleep(for: sessionSearchDebounce)
            if Task.isCancelled { return }
        }
        loading = true
        defer { loading = false }
        let wikiTask: Task<[WikiGlobalSearchHit], Never>? = (!q.isEmpty && wikiOn)
            ? Task { await model.wiki?.searchAllSpaces(q) ?? [] }
            : nil
        defer { wikiTask?.cancel() }
        let res = await model.searchSessions(q)
        let foundWiki = await wikiTask?.value ?? []
        if Task.isCancelled { return }
        wikiHits = foundWiki
        if let res {
            hits = res.hits
            contentSearched = res.contentSearched
            total = res.effectiveTotal
            shownQuery = res.q
        } else {
            hits = []
            shownQuery = q
        }
        #if os(macOS)
        highlightedIndex = nil
        if let hovered = hoveredID {
            let valid = hits.contains { "session:\($0.id)" == hovered }
                || (!shownQuery.isEmpty && wikiHits.contains { "wiki:\($0.id)" == hovered })
            if !valid { hoveredID = nil }
        }
        #endif
    }

    private func open(_ hit: SessionSearchHit) {
        model.route(to: .session(hit.id))
        dismiss()
    }

    private func openWiki(_ hit: WikiGlobalSearchHit) {
        if let slug = hit.spaceSlug, !slug.isEmpty {
            model.wiki?.selectedSlug = slug
        }
        model.openWikiEntry(hit.id)
        dismiss()
    }
}

/// One wiki entry hit inside the ⌘K search palette, mirroring `WikiRow` in `SessionSearch.tsx`.
private struct WikiPaletteSearchRow: View {
    let hit: WikiGlobalSearchHit

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: WikiGlyph.kind(hit.kind))
                .font(.orbitSubtext)
                .foregroundStyle(WikiGlyph.kindTone(hit.kind))
                .frame(width: 18)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(hit.title ?? hit.id).lineLimit(1)
                    Spacer(minLength: 6)
                    if let trust = hit.trust, trust != .unknown {
                        WikiBadge(text: WikiCopy.trustLabel(trust), tone: WikiLogic.trustTone(trust))
                    }
                }
                let meta = [
                    hit.kind.map(WikiCopy.kindLabel),
                    hit.topics?.first,
                    hit.spaceSlug,
                ].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                if !meta.isEmpty {
                    Text(meta)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                if let summary = hit.summary, !summary.isEmpty {
                    Text(summary)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
        }
        .padding(.vertical, 3)
        .contentShape(Rectangle())
    }
}

#if os(macOS)
/// One macOS palette row: leading status glyph, single-line title (+ scope badge / marks),
/// quiet trailing workspace + relative timestamp, and an optional second line only when a search
/// query matched content or a non-title field.
private struct MacSessionSearchRow: View {
    let hit: SessionSearchHit
    let query: String
    let highlighted: Bool

    var body: some View {
        let glyph = SessionDisplay.state(hit.displayFacts)?.glyph ?? SessionStatusGlyph.make(runState: hit.effectiveRunState)
        let marks = SessionDisplay.marks(hit.displayFacts) ?? []
        let workspace: String? = hit.agent?.name.flatMap { $0.isEmpty ? nil : $0 }
        let time = hit.activityTimestamp.flatMap { RelativeTime.format($0) }
        let hasSnippet = hit.snippet != nil && hit.matchField != .title && hit.matchField != .recent
        let match = matchLabel(hit.matchField)

        HStack(alignment: .top, spacing: 12) {
            StatusGlyphView(glyph: glyph)
                .padding(.top, 1)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 8) {
                    Text(hit.title)
                        .font(.orbitListTitle)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    if let badge = scopeBadge(hit) {
                        Text(badge)
                            .font(.orbitBadge)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 4))
                            .fixedSize()
                    }
                    if !marks.isEmpty {
                        SessionMarkPills(marks: marks)
                    }
                    Spacer(minLength: 12)
                    if let workspace {
                        Text(workspace)
                            .font(.orbitMeta)
                            .foregroundStyle(.tertiary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                    if workspace != nil && time != nil {
                        Text("·")
                            .font(.orbitMeta)
                            .foregroundStyle(.tertiary)
                            .fixedSize()
                    }
                    if let time {
                        Text(time)
                            .font(.orbitMeta)
                            .foregroundStyle(.secondary)
                            .monospacedDigit()
                            .fixedSize(horizontal: true, vertical: false)
                            .layoutPriority(1)
                    }
                }
                if let snippet = hit.snippet, hasSnippet {
                    HStack(spacing: 4) {
                        if let match {
                            Text("in \(match):")
                                .foregroundStyle(.tertiary)
                                .fixedSize(horizontal: true, vertical: false)
                        }
                        highlightedSnippet(snippet, query: query)
                    }
                    .font(.orbitMeta)
                    .lineLimit(1)
                } else if let match {
                    Text("in \(match)")
                        .font(.orbitMeta)
                        .foregroundStyle(.tertiary)
                        .lineLimit(1)
                }
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(highlighted ? Color.primary.opacity(0.06) : Color.clear)
        )
        .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityValue(glyph.label)
    }
}
#endif

/// One result row: status glyph, title (+ scope badge), agent · status · what matched, and the
/// snippet with the query marked. Mirrors the web palette's row (used on iOS and inline search).
struct SessionSearchRow: View {
    let hit: SessionSearchHit
    let query: String

    var body: some View {
        // The state from `phase` (`SessionDisplay`), else, from an older server, the run state's glyph.
        let glyph = SessionDisplay.state(hit.displayFacts)?.glyph ?? SessionStatusGlyph.make(runState: hit.effectiveRunState)
        let marks = SessionDisplay.marks(hit.displayFacts) ?? []
        HStack(alignment: .top, spacing: 10) {
            StatusGlyphView(glyph: glyph)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(hit.title).lineLimit(1)
                    if let badge = scopeBadge(hit) {
                        Text(badge)
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(.quaternary, in: RoundedRectangle(cornerRadius: 4))
                    }
                }
                HStack(spacing: 5) {
                    if let name = hit.agent?.name { Text(name) }
                    Text(glyph.label)
                    if !marks.isEmpty { SessionMarkPills(marks: marks) }
                    if let what = matchLabel(hit.matchField) { Text("in \(what)") }
                }
                .font(.orbitListSubtitle)
                .foregroundStyle(.secondary)
                .lineLimit(1)

                if let snippet = hit.snippet, hit.matchField != .title, hit.matchField != .recent {
                    highlightedSnippet(snippet, query: query).font(.orbitListSubtitle).lineLimit(1)
                }
            }
        }
        .padding(.vertical, 3)
        .contentShape(Rectangle())
    }
}

extension View {
    /// Hosts the ⌘K palette. Applied at each platform's signed-in root — macOS `RootView`
    /// (OrbitApp.swift) and iOS `RootView` (OrbitiOSApp.swift) — rather than inside a shell,
    /// because iPhone and iPad use different shells (`CompactShell` / `MainView`) and the palette
    /// has to open from the menu command, the drawer button and a hardware ⌘K alike.
    func sessionSearchSheet(_ model: AppModel) -> some View {
        @Bindable var model = model
        return sheet(isPresented: $model.searchOpen) { SessionSearchView() }
    }
}
